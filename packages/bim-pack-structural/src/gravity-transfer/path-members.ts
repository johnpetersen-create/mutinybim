// SPDX-License-Identifier: Apache-2.0
import { beamSquareDepthMm, hasSolidRectangularSection, type BimElement, type UnitSystem } from "@permitzip/bim-kernel";
import { framingSetsByWall } from "../wall-material";
import { wallFramingOf } from "../wood-framing/wall-framing-from-model";
import { isFloorFraming } from "../wood-floor/floor-framing-settings";
import { beamSectionBox, floorFramingOf } from "../wood-floor/floor-framing-from-model";
import { isRoofFraming } from "../wood-roof/roof-framing-settings";
import { roofFramingOf } from "../wood-roof/roof-framing-from-model";
import { readFramingSettings } from "../wood-framing/wall-framing-settings";
import type { LoadCase } from "../wood-member/load-combinations";
import { addForces, NO_FORCE, scaleForces, TRANSFER_CASES, type CaseForces, type SpanNode, type Target, type TransferCase, type WallResult } from "./transfer-engine";
import { gravityTransferOf, type GravityTransferRead } from "./transfer-from-model";

/**
 * The members a gravity path puts load on, as design inputs: what the model
 * says about each (size, length, supports) and the load the path gives it, by
 * case. The engineer states the rest. Nothing here is a design.
 *
 * A member is named by what it is:
 *   pack:<wall>/<pack>            a stud pack under a concentrated load
 *   jack:<wall>/<opening>/<end>   the jacks at one jamb (start or end)
 *   king:<wall>/<opening>/<end>   the kings at one jamb
 *   stud:<wall>                   the wall's most loaded common stud
 *   post:<id>                     a framing post or modeled timber column
 *   beam:<id>                     a joist, header, girder, rafter, hip, valley, purlin, ridge beam or modeled carrying beam
 *
 * A sloped member is given along its own axis: each plan distance over cos θ, a line load w per plan foot as w cos² θ
 * and a point load as P cos θ, square to the member. Its moments are then those of the plan span under the plumb load.
 */

const LBF = 4.4482216152605;
const IN = 25.4;
const FT = 304.8;
/** Half a bearing on a 12 in. wall: load closer to a bearing's centre than this is on the bearing, not on an overhang. */
const BEARING_REACH_MM = 152.4;
const r3 = (n: number) => Math.round(n * 1000) / 1000;
const r1 = (n: number) => Math.round(n * 10) / 10;

/** The path's cases as the member calcs name them. Lifting wind is its own case there, never added to the downward one. */
export const PATH_CASE: Readonly<Record<TransferCase, LoadCase>> = { dead: "D", floor_live: "L", roof_live: "Lr", snow: "S", wind_down: "W", wind_up: "Wu" };

type PathAxial = readonly { readonly case: LoadCase; readonly lb: number }[];
export interface ColumnGeometry {
  readonly kind: "column";
  readonly geometry: { readonly mark: string; readonly nominal?: string; readonly thickness_in?: number; readonly depth_in?: number; readonly plies: number; readonly length_in: number; readonly axial: PathAxial; readonly axial_windows?: readonly PathAxial[] };
  /** Width of wall whose side pressure it takes, ft. Null for a post, which stands clear of the wall. */
  readonly sideWidthFt: number | null;
  readonly offsetIn: number;
  readonly notes: readonly string[];
}
export interface BeamPathGeometry {
  readonly kind: "beam";
  readonly geometry: {
    readonly mark: string; readonly length_ft: number; readonly plies: number; readonly thickness_in: number; readonly depth_in: number;
    readonly supports: readonly { readonly at_ft: number; readonly name: string }[];
    readonly loads: readonly ({ readonly kind: "line"; readonly case: LoadCase; readonly from_ft: number; readonly to_ft: number; readonly plf: number } | { readonly kind: "point"; readonly case: LoadCase; readonly at_ft: number; readonly lb: number; readonly reaction_range_lb?: [number, number] })[];
  };
  readonly notes: readonly string[];
}
export type PathMemberGeometry = ColumnGeometry | BeamPathGeometry;
type Refused = { readonly refused: string };
type Elements = Readonly<Record<string, BimElement>>;

const axialOf = (f: CaseForces) => TRANSFER_CASES.filter((c) => Math.abs(f[c]) > 0.5).map((c) => ({ case: PATH_CASE[c], lb: r1(f[c] / LBF) }));
const on = (t: Target) => (t.kind === "missing" ? "nothing" : t.id);

/** A load, and the heaviest it can be where that differs. */
const either = (load: CaseForces, heaviest: CaseForces | undefined): readonly CaseForces[] => (heaviest ? [load, heaviest] : [load]);

export function axialWindows(loads: readonly CaseForces[]) {
  const seen = new Set<string>();
  const [axial = [], ...windows] = loads.map(axialOf).filter((rows) => { const key = JSON.stringify(rows); return rows.length > 0 && !seen.has(key) && seen.add(key); });
  return { axial, ...(windows.length ? { axial_windows: windows } : {}) };
}

function wallColumn(elements: Elements, read: GravityTransferRead, kind: "pack" | "jack" | "king" | "stud", rest: string, units?: UnitSystem): ColumnGeometry | Refused {
  const [wallId = "", second = "", end = ""] = rest.split("/");
  const wall = read.result.walls.find((w) => w.id === wallId);
  // The same wall with live load off the spans that would take weight off it: a second load for each column here.
  const heavy = read.heaviest === read.result ? undefined : read.heaviest.walls.find((w) => w.id === wallId);
  if (!wall) return { refused: `Wall ${wallId} carries nothing on this path.` };
  const set = framingSetsByWall(elements).get(wallId)?.[0];
  const framed = set ? wallFramingOf(elements, set, units) : null;
  const stud = framed?.settings.settings.studSize;
  if (!framed || !stud) return { refused: `Wall ${wallId} is not framed with a stated stud size: frame it with structural.frameWall.` };
  const spacing = framed.settings.settings.studSpacingMm;
  if (!spacing) return { refused: `Wall ${wallId}'s framing states no stud spacing.` };
  const column = (members: typeof framed.members, loads: readonly CaseForces[], sideMm: number, offsetMm: number, notes: readonly string[]): ColumnGeometry | Refused => {
    const forces = axialWindows(loads);
    if (members.length === 0) return { refused: `The framing of wall ${wallId} has no ${kind === "pack" ? `stud pack ${second}` : kind === "stud" ? "common studs" : `${kind}s at the ${end} of opening ${second}`}.` };
    if (forces.axial.length === 0) return { refused: `The path puts no load on ${kind}:${rest}.` };
    return { kind: "column", geometry: { mark: `${kind}:${rest}`.slice(0, 80), nominal: stud.label, plies: members.length, length_in: r3(Math.max(...members.map((m) => m.lengthMm)) / IN), ...forces }, sideWidthFt: r3(sideMm / FT), offsetIn: r3(offsetMm / IN), notes };
  };
  const studs = [...studLoads(wall, spacing), ...(heavy ? studLoads(heavy, spacing) : [])];
  if (kind === "pack") {
    const pack = wall.packs.find((p) => p.packId === second);
    const members = framed.members.filter(m => (m.role === "pack_stud" && m.key.startsWith(`pack-${second}-`))
      || (m.role === "pocket_stud" && m.key.startsWith(`${second}-`) && /-\d+$/.test(m.key)));
    if (!pack) return { refused: members.length ? `Stud pack ${second} in wall ${wallId} is under no concentrated load on this path.` : `Wall ${wallId}'s framing has no stud pack ${second}.` };
    return column(members, either(pack.load, heavy?.packs.find((p) => p.packId === second)?.load), spacing, pack.offsetMm, [`Load from ${pack.from.join(", ")}`]);
  }
  if (kind === "stud") return column(framed.members.filter((m) => m.role === "stud").slice(0, 1).map((m) => ({ ...m, lengthMm: Math.max(...framed.members.filter((x) => x.role === "stud").map((x) => x.lengthMm)) })), studs, spacing, 0, [`Each distinct load any ${r1(spacing / IN)} in. of the wall takes, away from openings and stud packs`]);
  if (end !== "start" && end !== "end") return { refused: `Say which jamb: ${kind}:${wallId}/${second}/start or /end.` };
  const header = wall.headers.find((h) => h.openingId === second);
  if (!header) return { refused: `Opening ${second} carries no header load in wall ${wallId} on this path.` };
  const side = framed.members.filter((m) => m.role === (kind === "jack" ? "jack_stud" : "king_stud") && m.openingId === second && new RegExp(`-${kind}-${end === "start" ? "l" : "r"}\\d+$`).test(m.key));
  if (kind === "jack") return column(side, either(header.reactions[end === "start" ? 0 : 1], heavy?.headers.find((h) => h.openingId === second)?.reactions[end === "start" ? 0 : 1]), 0, 0, ["The header's reaction at this jamb, shared by its jacks. The kings take the wind on the opening."]);
  return column(side, studs, header.spanMm / 2 + spacing / 2, 0, ["Axial load as a common stud beside the opening; side load from half the opening and half a stud space."]);
}

/** Each distinct stud-width window, with its own dead, live and wind loads kept
 * together. Dead load that stabilizes one stud must not cancel another's uplift.
 * Visit both edges of a sliding window, moving coincident reactions together. */
export function studLoads(wall: Pick<WallResult, "packs" | "pointLoads">, spacing: number): readonly CaseForces[] {
  if (!(spacing > 0) || !Number.isFinite(spacing)) return [];
  const packed = new Set(wall.packs.flatMap((p) => p.from));
  const loads = wall.pointLoads.filter((p) => !packed.has(p.from)).sort((a, b) => a.station - b.station);
  const windows = new Map<string, CaseForces>();
  let sum = NO_FORCE;
  let lo = 0, hi = 0;
  for (let first = loads[lo]; first; first = loads[lo]) {
    const enter = loads[hi]?.station ?? Infinity;
    const leave = first.station + spacing;
    // A reaction on the far boundary belongs to the next stud.
    if (leave <= enter) {
      for (let p = loads[lo]; lo < hi && p?.station === first.station; p = loads[lo]) {
        sum = addForces(sum, scaleForces(p.load, -1));
        lo++;
      }
    }
    if (enter <= leave) {
      for (let p = loads[hi]; p && p.station === enter; p = loads[hi]) {
        sum = addForces(sum, p.load);
        hi++;
      }
    }
    if (hi > lo) windows.set(JSON.stringify(axialOf(sum)), sum);
  }
  const down = (f: CaseForces) => f.dead + f.floor_live + Math.max(f.roof_live, f.snow, f.wind_down);
  return [...windows.values()].sort((a, b) => down(b) - down(a));
}

function sectionOf(elements: Elements, n: SpanNode, units?: UnitSystem): { readonly plies: number; readonly thicknessMm: number; readonly depthMm: number; readonly slope?: number } | Refused {
  const member = elements[n.id];
  if (n.role === "carrying_beam" && member?.kind === "beam" && member.placement?.kind === "line") {
    if (!hasSolidRectangularSection(member)) return { refused: `Beam ${n.label} requires a solid rectangular section for this sizing method.` };
    const box = beamSectionBox(member);
    const depthMm = box && beamSquareDepthMm(member, box.depth);
    const run = Math.hypot(member.end.x - member.start.x, member.end.y - member.start.y);
    if (!box || !depthMm || !run) return { refused: `Check the length and section of beam ${n.label}.` };
    const slope = Math.abs(member.placement.endOffsetMm - member.placement.startOffsetMm) / run;
    return { plies: 1, thicknessMm: box.width, depthMm, slope };
  }
  const set = elements[n.setId];
  const key = n.keys?.[0] ?? "";
  if (set && isRoofFraming(set)) {
    const m = roofFramingOf(elements, set, units)?.members.find((x) => x.key === key);
    if (!m) return { refused: `${n.label} is not in roof framing ${n.setId} now.` };
    if (m.role === "valley_plate") return { refused: `${n.label} lies flat on the rafters it crosses: it spreads load to them and is not designed as a beam.` };
    // A hip or valley is one member in the framing, whatever its plies.
    const built = m.assembly && !m.ply ? Number(/^(\d+)-/.exec(m.assembly)?.[1] ?? 1) : 1;
    return { plies: (n.keys?.length ?? 1) * built, thicknessMm: m.widthMm / built, depthMm: m.depthMm, slope: Math.abs(m.slope) };
  }
  if (set && isFloorFraming(set)) {
    const m = floorFramingOf(elements, set)?.members.find((x) => x.key === key);
    if (!m) return { refused: `${n.label} is not in floor framing ${n.setId} now.` };
    return { plies: n.keys?.length ?? 1, thicknessMm: Math.min(m.u1 - m.u0, m.v1 - m.v0), depthMm: m.z1 - m.z0 };
  }
  return { refused: `Framing ${n.setId} is gone.` };
}

function beam(elements: Elements, read: GravityTransferRead, id: string, units?: UnitSystem): BeamPathGeometry | Refused {
  const n = read.nodes.find((x): x is SpanNode => x.kind === "span" && x.id === id);
  const res = read.result.spans.find((s) => s.id === id);
  if (!n || !res) return { refused: `${id} is not a member on this path.` };
  if (n.allToA) return { refused: `${n.label} leans on a ridge board: it is not a beam on two supports. structural.designRafterTies gives the tie force of its pair.` };
  if (res.between.some(m => m.target.kind === "missing")) return { refused: `${n.label} has a missing intermediate bearing.` };
  if (res.supports.some((t) => t.kind === "missing")) return { refused: `${n.label} has an end on nothing, so it is not designed.` };
  const size = sectionOf(elements, n, units);
  if ("refused" in size) return size;
  const stations = [0, ...res.between.map((b) => b.station), res.spanMm];
  const names = [on(res.supports[0]), ...res.between.map((b) => on(b.target)), on(res.supports[1])];
  const pieces = n.ownPieces ?? [];
  // The member's own ends, from its framing: the load can run past them onto a rim or a tail, and is kept at the end.
  // Inside the bearing itself there is no overhang: that load goes straight into the support.
  const reach = (past: number) => (n.role === "carrying_beam" || past > BEARING_REACH_MM ? past : 0);
  // A cantilever's own length is the framing's: a wall can stand past the last of its area load.
  const [before, past] = n.overhang ?? [0, 0];
  const start = -reach(Math.max(before, -Math.min(0, ...pieces.map((p) => p.from))));
  const end = res.spanMm + reach(Math.max(past, Math.max(res.spanMm, ...pieces.map((p) => p.to)) - res.spanMm));
  // 1 / cos θ.
  const k = Math.sqrt(1 + (size.slope ?? 0) ** 2);
  const ft = (mm: number) => r3(((mm - start) * k) / FT);
  const loads: BeamPathGeometry["geometry"]["loads"][number][] = [];
  const onBearing = [{ station: start, load: NO_FORCE }, { station: end, load: NO_FORCE }];
  for (const p of pieces) {
    const length = p.to - p.from;
    if (length < 1e-6) continue;
    const [from, to] = [Math.max(p.from, start), Math.min(p.to, end)];
    onBearing.forEach((b, i) => { b.load = addForces(b.load, scaleForces(p.load, Math.max(0, Math.min(length, i === 0 ? start - p.from : p.to - end)) / length)); });
    if (to - from > 1) for (const c of TRANSFER_CASES) if (Math.abs(p.load[c]) > 0.5) loads.push({ kind: "line", case: PATH_CASE[c], from_ft: ft(from), to_ft: ft(to), plf: r3(p.load[c] / LBF / (length / FT) / (k * k)) });
  }
  for (const b of onBearing) for (const c of TRANSFER_CASES) if (Math.abs(b.load[c]) > 0.5) loads.push({ kind: "point", case: PATH_CASE[c], at_ft: ft(b.station), lb: r1(b.load[c] / LBF / k) });
  // Loads at one station have the same influence. Sum at that station in
  // each pass: a reaction can vanish completely in one of the two ledgers.
  // Preserve the all-loaded value for designs with patterns switched off.
  const upper = read.heaviest !== read.result ? read.heaviest.spans.find((s) => s.id === id) : undefined;
  const pounds = (force: number) => r1(force / LBF / k);
  const where = (station: number) => ft(Math.max(start, Math.min(end, station)));
  if (!upper || !upper.pointLoads.some((p) => p.least)) {
    for (const p of res.pointLoads) for (const c of TRANSFER_CASES) if (Math.abs(p.load[c]) > 0.5) loads.push({ kind: "point", case: PATH_CASE[c], at_ft: where(p.station), lb: pounds(p.load[c]) });
  } else {
    const totals = new Map<number, { full: CaseForces; high: CaseForces; low: CaseForces }>();
    const at = (station: number) => {
      const row = totals.get(station) ?? { full: NO_FORCE, high: NO_FORCE, low: NO_FORCE };
      totals.set(station, row);
      return row;
    };
    for (const p of res.pointLoads) {
      const row = at(p.station);
      row.full = addForces(row.full, p.load);
    }
    for (const p of upper.pointLoads) {
      const row = at(p.station);
      row.high = addForces(row.high, p.load);
      // Ordinary incoming live loads may be absent; snow still has its
      // half-load floor unless a more specific reaction bound arrived.
      row.low = addForces(row.low, p.least ?? { ...p.load, floor_live: 0, roof_live: 0, snow: p.load.snow / 2 });
    }
    for (const [station, row] of totals) for (const c of TRANSFER_CASES) {
      if (Math.max(Math.abs(row.full[c]), Math.abs(row.high[c]), Math.abs(row.low[c])) <= 0.5) continue;
      const point = { kind: "point" as const, case: PATH_CASE[c], at_ft: where(station), lb: pounds(row.full[c]) };
      if (c === "floor_live" || c === "roof_live" || c === "snow") {
        loads.push({ ...point, reaction_range_lb: [pounds(Math.min(row.low[c], row.full[c])), pounds(Math.max(row.high[c], row.full[c]))] });
      } else loads.push(point);
    }
  }
  if (loads.length === 0) return { refused: `The path puts no load on ${n.label}.` };
  return {
    kind: "beam",
    geometry: { mark: n.label.slice(0, 80), length_ft: ft(end), plies: size.plies, thickness_in: r3(size.thicknessMm / IN), depth_in: r3(size.depthMm / IN), supports: stations.map((s, i) => ({ at_ft: ft(s), name: (names[i] ?? "support").slice(0, 80) })), loads },
    notes: [
      ...(n.overhang ? ["Cantilevered: the load past the last bearing acts on the overhang, which the framing draws."] : start < -1 || end > res.spanMm + 1 ? ["Loads past the end bearings are taken as an overhang of this member: check that the framing really runs that far."] : []),
      ...(k > 1.0001 ? [`Lengths and loads are along the slope and square to the member. State bearing_length_in as each level seat times ${r3(1 / k)}, which gives the plumb reaction over the seat. The force along the slope is not checked.`] : []),
    ],
  };
}

/** What the model and the path say about one member, for its design. */
export function pathMemberGeometry(elements: Elements, transfer: BimElement, key: string, units?: UnitSystem): PathMemberGeometry | Refused {
  const read = gravityTransferOf(elements, transfer, units);
  if (!read) return { refused: `${transfer.id} is not a gravity transfer set.` };
  const at = key.indexOf(":");
  const kind = key.slice(0, at);
  const rest = key.slice(at + 1);
  if (kind === "pack" || kind === "jack" || kind === "king" || kind === "stud") return wallColumn(elements, read, kind, rest, units);
  if (kind === "beam") return beam(elements, read, rest, units);
  if (kind === "post") {
    const node = read.nodes.find((x) => x.kind === "post" && x.id === rest);
    const load = read.result.posts.find((p) => p.id === rest);
    if (node?.kind !== "post" || !load) return { refused: `${rest} is not a post on this path.` };
    if (!node.widthMm || !node.depthMm) return { refused: `${node.label} has no stated size.` };
    const axial = axialWindows(either(load.load, read.heaviest.posts.find((p) => p.id === rest)?.load));
    if (axial.axial.length === 0) return { refused: `The path puts no load on post ${node.label}.` };
    const built = /^(\d+)-/.exec(node.size ?? "");
    const plies = built ? Number(built[1]) : 1;
    const across = Math.min(node.widthMm, node.depthMm);
    const deep = Math.max(node.widthMm, node.depthMm);
    // A built-up post's framing gives its whole width: one ply is that over the number of plies.
    const [thickness, depth] = plies > 1 ? [node.widthMm / plies, node.depthMm] : [across, deep];
    return { kind: "column", geometry: { mark: `post ${node.label}`.slice(0, 80), thickness_in: r3(thickness / IN), depth_in: r3(depth / IN), plies, length_in: r3((node.topZ - node.baseZ) / IN), ...axial }, sideWidthFt: null, offsetIn: 0, notes: [] };
  }
  return { refused: `${key} does not name a member: use pack:, jack:, king:, stud:, post: or beam:.` };
}

/** Every member of the path that can be designed here, by key. */
export function pathMemberKeys(elements: Elements, transfer: BimElement, units?: UnitSystem): readonly string[] {
  const read = gravityTransferOf(elements, transfer, units);
  if (!read) return [];
  const sets = framingSetsByWall(elements);
  const loaded = (f: CaseForces) => axialOf(f).length > 0;
  const studs = (w: WallResult) => {
    const set = sets.get(w.id)?.[0];
    const spacing = set ? readFramingSettings(set).settings.studSpacingMm : null;
    return !!spacing && studLoads(w, spacing).some(loaded);
  };
  const walls = read.result.walls.filter((w) => sets.has(w.id)).flatMap((w) => {
    const common = studs(w);
    return [
      ...(common ? [`stud:${w.id}`] : []), ...w.packs.filter((p) => loaded(p.load)).map((p) => `pack:${w.id}/${p.packId}`),
      ...w.headers.flatMap((h) => (["start", "end"] as const).flatMap((e, i) => (loaded(h.reactions[i] ?? NO_FORCE) ? [`jack:${w.id}/${h.openingId}/${e}`, ...(common ? [`king:${w.id}/${h.openingId}/${e}`] : [])] : []))),
    ];
  });
  return [...walls, ...read.result.posts.filter((p) => loaded(p.load)).map((p) => `post:${p.id}`), ...read.result.spans.filter((s) => loaded(s.applied) || s.pointLoads.length > 0).map((s) => `beam:${s.id}`)];
}
