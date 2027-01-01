// SPDX-License-Identifier: Apache-2.0
import { lengthText, quantityText, type BimElement, type UnitSystem, type Vec2 } from "@permitzip/bim-kernel";
import { structuralLoadingStandardOfRecord } from "../governing-loading-standard";
import { NO_FORCE, type AppliedLoad, type CaseForces, type PostNode, type SpanNode, type Target, type TransferResult, type WallNode } from "../gravity-transfer/transfer-engine";
import { gravityTransferOf, type TransferPath } from "../gravity-transfer/transfer-from-model";
import { roofFramingOf, type RoofTrussFit } from "../wood-roof";
import { isRoofFraming } from "../wood-roof/roof-framing-settings";
import { isRoofUplift, readRoofUpliftSettings, type RoofUpliftSettings } from "./roof-uplift-settings";
import { tornadoLoads, windUplift } from "./wind-pressure";

/**
 * Roof uplift down the load path.
 *
 * The path is the gravity transfer's: the same members, walls, posts and
 * supports, solved again with other loads. Three are carried apart: W, the
 * wind uplift the engineer states; N, the net uplift a truss supplier states
 * at a bearing; and D, the dead load the engineer allows against it. At each
 * joint they are combined: 0.6W + N - 0.6D (ASD) or 1.0W + N - 0.9D
 * (strength). N is already net of the truss's own dead load, so it is taken
 * as given and only what is below it counts against it.
 *
 * Loads go straight down where they land and are not spread along a wall, so
 * dead load at one stud line does not hold down another. That is the safe
 * side. Over an opening the header takes both to the jambs.
 *
 * It sizes nothing. Connectors are checked by a connector set that names
 * this one; overturning, members bent up and footings by uplift-checks.ts.
 */

type Elements = Readonly<Record<string, BimElement>>;
/** 1 psf in N/mm², and 1 plf in N/mm. */
const PSF = 47.88025898033584e-6;
const PLF = 4.4482216152605 / 304.8;
/** Forces under this are nothing, N (about half a pound). */
const LEAST_N = 2.2;

/** Which slot of the solver's cases each load rides in: it adds them apart and knows nothing of their sign. */
const W = "snow", N = "roof_live", D = "dead";
const force = (w: number, n: number, d: number): CaseForces => ({ ...NO_FORCE, [W]: w, [N]: n, [D]: d });

export const ROOF_UPLIFT_NOT_CHECKED = "Whether the stated pressures, coefficients and nominal values are the right ones; tornado loads (ASCE 7-22 Chapter 32), which are only said to apply or not; strength across the grain of a bottom plate, which has no design value and is only detailed against; seats under straps, members, shear walls and footings that this set does not name.";

export interface UpliftForce {
  readonly case: string;
  /** W as stated (strength level), the truss supplier's net uplift, and the resisting dead load: N, all positive. */
  readonly wind: number;
  readonly stated: number;
  readonly dead: number;
  /** Combined, N: up is positive. At or under zero the joint stays down. */
  readonly net: number;
}
export interface UpliftJoint {
  readonly id: string;
  /** member_end: a rafter or beam on its support. truss: a truss on its support. wall_top, wall_base: into and out of a wall's studs. */
  readonly kind: "member_end" | "truss" | "wall_top" | "wall_base" | "post_top" | "post_base";
  /** The framing set, or the wall. */
  readonly in: string;
  readonly label: string;
  readonly at: Vec2;
  readonly z: number;
  /** In plan, along the member or the wall, away from the opening at a jamb. */
  readonly dir: Vec2;
  /** At the side of an opening in a wall, with the header's share. */
  readonly jamb: boolean;
  readonly to: { readonly kind: string; readonly id: string };
  readonly forces: readonly UpliftForce[];
  readonly worst: UpliftForce;
}
export interface UpliftFinding {
  readonly code: string;
  readonly severity: "error" | "warning" | "info";
  readonly message: string;
  readonly ids: readonly string[];
  readonly at?: Vec2;
  readonly z?: number;
}
export interface UpliftBalance {
  readonly case: string;
  /** Before any factor, N: W and N up, D down. What is put on, and where it is found again. */
  readonly rows: readonly { readonly what: "applied" | "foundations" | "other" | "nothing" | "residual"; readonly wind: number; readonly stated: number; readonly dead: number }[];
}
/** Where one stated uplift pressure came from. */
export interface UpliftPressure { readonly case: string; /** Which wind it is: the main system's by either method, or components and cladding; null when the case doesn't say. */ readonly method: "directional" | "envelope" | "components" | null; /** The lateral axis it blows along, "x reversed", or null. */ readonly direction: string | null; readonly zone: string | null; readonly coefficient: number | null; readonly framing: string; readonly members: readonly string[] | null; readonly psf: number; /** How it was worked out; null when it was typed. */ readonly how: string | null; readonly source: string }
export interface RoofUpliftRead {
  readonly id: string;
  readonly settings: RoofUpliftSettings | null;
  /** "0.6W - 0.6D", as a demand's name says it; null without a confirmed ASCE 7. */
  readonly combination: string | null;
  readonly standard: string;
  readonly joints: readonly UpliftJoint[];
  readonly foundations: readonly { readonly id: string; readonly worst: UpliftForce }[];
  readonly trusses: readonly RoofTrussFit[];
  readonly balance: readonly UpliftBalance[];
  readonly pressures: readonly UpliftPressure[];
  /** Whether tornado loads apply; null before the loading standard is known. */
  readonly tornado: ReturnType<typeof tornadoLoads> | null;
  /** Each case as carried down the path, with W, N and D apart: for what is checked with it. */
  readonly solved: readonly { readonly name: string; readonly method: "directional" | "envelope" | "components" | null; readonly spans: readonly SpanNode[]; readonly result: TransferResult }[];
  /** The path's members and posts, and its walls. */
  readonly nodes: readonly (SpanNode | PostNode)[];
  readonly wall: (id: string) => WallNode | null;
  readonly findings: readonly UpliftFinding[];
  readonly complete: boolean;
  readonly dependsOn: readonly string[];
}

const cache = new WeakMap<Elements, Map<string, RoofUpliftRead>>();
export function roofUpliftOf(elements: Elements, el: BimElement, units: UnitSystem = "imperial"): RoofUpliftRead | null {
  if (!isRoofUplift(el)) return null;
  let by = cache.get(elements);
  if (!by) cache.set(elements, (by = new Map<string, RoofUpliftRead>()));
  const key = `${el.id}|${units}`;
  const hit = by.get(key);
  if (hit) return hit;
  const read = readSet(elements, el, units);
  by.set(key, read);
  return read;
}

const lerp = (w: WallNode, s: number): Vec2 => { const l = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y) || 1; return { x: w.a.x + ((w.b.x - w.a.x) * s) / l, y: w.a.y + ((w.b.y - w.a.y) * s) / l }; };
const unit = (a: Vec2, b: Vec2): Vec2 => { const l = Math.hypot(b.x - a.x, b.y - a.y) || 1; return { x: (b.x - a.x) / l, y: (b.y - a.y) / l }; };
const near = (a: Vec2, b: Vec2) => Math.hypot(a.x - b.x, a.y - b.y) < 2;

/** The most wall a stud line's pull is spread over, or can call on for weight, each side: half of 24 in., the widest stud spacing. One post on a long wall has nothing to pick the rest of it up with. */
export const REACH = 304.8;
/** A wall's weight, where it is: at each loaded station its solid length half way to the next one each side and no further than `REACH`; what is left, in lengths no longer than that, each at its middle. */
function weightAt(w: WallNode, stations: readonly number[]): readonly { readonly station: number; readonly lengthMm: number }[] {
  const long = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y), solid: [number, number][] = [];
  // Kept as they are: a jamb's station moved by a hair would fall in the opening.
  const at = [...new Map(stations.map((x) => [Math.round(x), x])).values()].sort((a, b) => a - b);
  let from = 0;
  for (const o of [...w.openings].sort((a, b) => a.u0 - b.u0)) { if (o.u0 - from > 1) solid.push([from, o.u0]); from = Math.max(from, o.u1); }
  if (long - from > 1) solid.push([from, long]);
  const spans = at.map((s, i) => [Math.max(s - REACH, i ? (s + (at[i - 1] ?? 0)) / 2 : 0), Math.min(s + REACH, i + 1 < at.length ? (s + (at[i + 1] ?? long)) / 2 : long)] as const);
  const out = at.map((station, i) => { const [a, b] = spans[i] ?? [0, 0]; return { station, lengthMm: solid.reduce((n, [u, v]) => n + Math.max(0, Math.min(b, v) - Math.max(a, u)), 0) }; }).filter((x) => x.lengthMm > 0);
  for (const [u, v] of solid) {
    let to = u;
    for (const [a, b] of [...spans, [v, v] as const]) {
      const gap = Math.min(a, v) - to, n = Math.ceil(gap / (2 * REACH));
      if (gap > 1) for (let i = 0; i < n; i++) out.push({ station: to + ((i + 0.5) * gap) / n, lengthMm: gap / n });
      to = Math.max(to, b);
    }
  }
  return out;
}

function readSet(elements: Elements, el: BimElement, units: UnitSystem): RoofUpliftRead {
  const { settings: s, problems } = readRoofUpliftSettings(el);
  const findings: UpliftFinding[] = [];
  const seen = new Set<string>();
  const find = (f: UpliftFinding) => { const k = `${f.code}|${f.message}`; if (!seen.has(k)) { seen.add(k); findings.push(f); } };
  const std = structuralLoadingStandardOfRecord({ elements });
  const ok = std.status === "recorded" && (std.edition === "2016" || std.edition === "2022");
  const deps = new Set<string>();
  const done = (over: Partial<RoofUpliftRead> = {}): RoofUpliftRead => {
    const rank = (x: UpliftFinding["severity"]) => (x === "error" ? 0 : x === "warning" ? 1 : 2);
    findings.sort((a, b) => rank(a.severity) - rank(b.severity));
    return {
      id: el.id, settings: s, combination: null, standard: ok ? `ASCE 7-${std.edition === "2022" ? "22" : "16"}` : "not confirmed", joints: [], foundations: [], trusses: [], balance: [], pressures: [], tornado: null, solved: [], nodes: [], wall: () => null, ...over, findings,
      complete: !findings.some((f) => f.severity === "error"), dependsOn: [...deps].filter((d) => d !== el.id && elements[d]).sort(),
    };
  };
  for (const p of problems) find({ code: "unreadable", severity: "error", ids: [el.id], message: `${el.id}: ${p}. State it again.` });
  if (!s) { if (!problems.length) find({ code: "unstated", severity: "error", ids: [el.id], message: `${el.id} states no uplift.` }); return done(); }
  deps.add(s.gravityTransfer);
  const at = elements[s.gravityTransfer];
  const gravity = at ? gravityTransferOf(elements, at, units) : null;
  if (!gravity) { find({ code: "path-lost", severity: "error", ids: [el.id], message: `${s.gravityTransfer} is not a gravity load transfer in the model, so there is no path to carry uplift down.` }); return done(); }
  for (const d of gravity.dependsOn) deps.add(d);
  if (!ok) { find({ code: "no-loading-standard", severity: "error", ids: [el.id], message: "Uplift is combined only under a confirmed ASCE 7-16 or ASCE 7-22 Code of Record, and the project has none." }); return done(); }
  const f = s.basis === "asd" ? { w: 0.6, d: 0.6, text: "0.6W - 0.6D" } : { w: 1, d: 0.9, text: "1.0W - 0.9D" };

  // What is stated against what is there.
  const kindOf = new Map(gravity.framing.map((x) => [x.id, x]));
  const spans = gravity.nodes.filter((n): n is SpanNode => n.kind === "span");
  const beamIds = new Set(spans.map(n => n.id));
  const trussRoofs = new Set(s.trusses?.framing ?? []);
  const named = (framing: string, what: string) => {
    const g = kindOf.get(framing);
    if (g?.carried) return;
    find({ code: "framing-lost", severity: "error", ids: [el.id, framing], message: `${what} is stated on ${framing}, which gravity transfer ${gravity.id} doesn't carry: it is not in these forces.` });
  };
  for (const c of s.cases) {
    for (const r of c.roofs) {
      named(r.framing, `Uplift in case ${c.name}`);
      if (kindOf.get(r.framing)?.kind === "floor") find({ code: "floor-uplift", severity: "error", ids: [el.id, r.framing], message: `Case ${c.name} states roof uplift on ${r.framing}, which is floor framing.` });
      const lost = (r.members ?? []).filter((m) => !spans.some((n) => n.setId === r.framing && n.keys?.includes(m)));
      if (lost.length) find({ code: "member-lost", severity: "error", ids: [el.id, r.framing], message: `Case ${c.name}: ${r.framing} has no ${lost.slice(0, 4).join(", ")}, so the uplift stated there is on nothing.` });
    }
    for (const g of gravity.framing) if (g.kind === "roof" && g.carried && !trussRoofs.has(g.id) && !c.roofs.some((r) => r.framing === g.id && !r.members)) find({ code: "uplift-unstated", severity: "error", ids: [el.id, g.id], message: `Case ${c.name} states no uplift for all of roof framing ${g.id}. It is carried as nothing, which is not the same as none: state it, even as 0 psf.` });
  }
  for (const d of s.resistingDead) named(d.framing, "Resisting dead load");
  if (!s.resistingDead.length && !s.wallWeight.length) find({ code: "no-resisting-dead", severity: "info", ids: [el.id], message: "No resisting dead load is stated, so none is taken against the uplift." });
  // A part of a roof that could not be framed brings none of its uplift: that is never a finished answer.
  for (const f of gravity.findings) if (f.code === "framing-incomplete") for (const id of f.ids) { const g = gravity.framing.find((x) => x.id === id && x.kind === "roof"); if (g) find({ code: "roof-not-framed", severity: "error", ids: [el.id, id], message: `Roof framing ${id} is not complete, so the uplift on what it could not frame is missing here. Fix the framing's own findings first.` }); }
  if (!gravity.complete) find({ code: "path-incomplete", severity: "warning", ids: [el.id, gravity.id], message: `Gravity transfer ${gravity.id} has errors of its own: the uplift path is only as good as it is.` });
  for (const g of gravity.framing) if (g.kind === "roof" && spans.some((n) => n.setId === g.id && n.allToA)) find({ code: "ridge-tie", severity: "warning", ids: [el.id, g.id], message: `Rafters of ${g.id} meet at a ridge board: uplift pulls them apart there. Give the ridge a strap or tie; it is not in these forces.` });

  // The suppliers' reactions.
  const trusses: RoofTrussFit[] = [];
  const reactions: AppliedLoad[] = [];
  if (s.trusses) {
    const same = s.trusses.basis === s.basis;
    if (!same) find({ code: "basis-mismatch", severity: "error", ids: [el.id], message: `The trusses' uplift is stated as ${s.trusses.basis} and this set combines ${s.basis}: it is not converted, and not carried. Work in the supplier's basis.` });
    for (const id of s.trusses.framing) {
      deps.add(id);
      const set = elements[id];
      const roof = set && isRoofFraming(set) ? roofFramingOf(elements, set, units) : null;
      if (!roof || roof.system !== "trusses" || roof.duplicateOf) { find({ code: "truss-roof-lost", severity: "error", ids: [el.id, id], message: `${id} is not a roof framed with trusses in the model, so it brings no uplift.` }); continue; }
      for (const d of roof.dependsOn) deps.add(d);
      trusses.push(...roof.trusses);
      const loose = roof.trusses.filter((t) => t.bearings.some((b) => !b.on));
      if (loose.length) find({ code: "truss-loose", severity: "error", ids: [el.id, id, ...loose.slice(0, 4).map((t) => t.partId)], message: `${loose.length} truss${loose.length === 1 ? "" : "es"} of ${id} (${loose[0]?.mark}) lack${loose.length === 1 ? "s" : ""} adequate bearing on a listed wall or beam. Uplift at those bearings goes nowhere here.` });
      const unstated = roof.trusses.filter((t) => t.bearings.some((b) => b.upliftN === null));
      if (unstated.length) find({ code: "truss-uplift-unstated", severity: "error", ids: [el.id, id, ...unstated.slice(0, 4).map((t) => t.partId)], message: `${unstated.length} truss${unstated.length === 1 ? "" : "es"} of ${id} (${unstated[0]?.mark}) state${unstated.length === 1 ? "s" : ""} no uplift at a bearing. Put the supplier's value on the truss, even as 0.` });
      if (same) for (const t of roof.trusses) {
        const truss = gravity.result.trusses.find(n => n.id === t.partId && n.setId === id);
        for (const b of t.bearings) if (b.on && b.upliftN) {
          const known = truss?.bearings.find(x => x.id === b.id)?.target;
          const to: Target = known ?? (elements[b.on]?.kind === "beam" && !beamIds.has(b.on)
            ? { kind: "handoff", id: b.on } : { kind: "node", id: b.on });
          reactions.push({ from: `${t.partId}@${b.id}`, to, at: b.at, z: b.zMm, load: force(0, b.upliftN, 0) });
        }
      }
    }
  }

  // The pressures, stated or worked out from the site.
  const pressures: UpliftPressure[] = [];
  const pressureOf = (c: RoofUpliftSettings["cases"][number], r: RoofUpliftSettings["cases"][number]["roofs"][number]): number => {
    const put = (v: number, how: string | null) => { pressures.push({ case: c.name, method: c.method ?? null, direction: c.direction ? `${c.direction}${c.sense === "reversed" ? " reversed" : ""}` : null, zone: r.coefficient?.zone ?? null, coefficient: r.coefficient?.value ?? null, framing: r.framing, members: r.members ?? null, psf: v, how, source: r.source }); return v; };
    if (r.coefficient === undefined) return put(r.psf ?? 0, null);
    const lack = !s.site ? "no site (wind speed, exposure, height, enclosure) is stated" : !c.method ? "the case doesn't say its method: directional, envelope or components" : null;
    const p = lack || !s.site || !c.method ? { refused: lack ?? "" } : windUplift(std.edition === "2022" ? "2022" : "2016", s.site, c.method, r.coefficient.value, r.coefficient.internal !== false);
    if ("refused" in p) { find({ code: "pressure-refused", severity: "error", ids: [el.id, r.framing], message: `Case ${c.name}: no pressure is worked out for ${r.framing}: ${p.refused}. It is carried as nothing.` }); return 0; }
    return put(p.psf, `Kz ${p.kz.toFixed(2)}, qh·Kd ${p.qKd.toFixed(1)} psf, coefficient ${r.coefficient.value} (${r.coefficient.zone}), internal ${p.gcpi.toFixed(2)}${p.least ? "; the 16 psf least governs" : ""}`);
  };
  const psfOf = new Map(s.cases.flatMap((c) => c.roofs.map((r) => [r, pressureOf(c, r)] as const)));
  const storm = tornadoLoads(std.edition === "2022" ? "2022" : "2016", s.site);
  if (s.site && (storm.state === "required" || storm.state === "unknown")) find({ code: "tornado", severity: "warning", ids: [el.id], message: `Tornado loads (ASCE 7-22 Chapter 32) ${storm.state === "required" ? "apply" : "may apply"} and are not worked out here: ${storm.why}.` });

  // Each case on its own. Trusses bring theirs into every one.
  const deadOf = new Map(s.resistingDead.map((d) => [d.framing, d.psf]));
  const cases: RoofUpliftSettings["cases"] = s.cases.length ? s.cases : [{ name: "truss supplier", roofs: [] }];
  // Wind-up loads the gravity path has by hand are uplift too: they are on in every case, whichever way it blows.
  const byHand = gravity.path.addedUplift.map((a): AppliedLoad => ({ from: a.id, to: a.target, at: a.at, z: a.z, load: force(-a.load.wind_up, 0, 0) }));
  if (byHand.length) find({ code: "added-uplift", severity: "info", ids: [el.id, gravity.id], message: `The wind-up loads added by hand to gravity transfer ${gravity.id} (${quantityText(units, "force", byHand.reduce((n, a) => n + a.load[W], 0))} in all) are carried in every case here.` });
  const solved = cases.map((c) => {
    const psf = (n: SpanNode) => c.roofs.reduce((v, r) => (r.framing === n.setId && (!r.members || r.members.some((m) => n.keys?.includes(m))) ? psfOf.get(r) ?? 0 : v), 0);
    const own = (n: SpanNode) => { const a = gravity.path.areas.get(n.id) ?? 0; return force(psf(n) * PSF * a, 0, (deadOf.get(n.setId) ?? 0) * PSF * a); };
    const { result, weights } = carry(gravity.path, own, [...reactions, ...byHand], s.wallWeight);
    return { name: c.name, method: c.method ?? null, spans: gravity.path.loaded(own), result, weights };
  });
  for (const d of gravity.path.dependsOn) deps.add(d);
  for (const w of s.wallWeight) if (!gravity.path.wall(w.wall)) find({ code: "wall-lost", severity: "error", ids: [el.id, w.wall], message: `Weight is stated for ${w.wall}, which is not a straight wall in the model.` });

  const net = (name: string, v: CaseForces): UpliftForce => ({ case: name, wind: v[W], stated: v[N], dead: v[D], net: f.w * v[W] + v[N] - f.d * v[D] });
  const joints = new Map<string, Omit<UpliftJoint, "worst"> & { forces: UpliftForce[] }>();
  const put = (j: Omit<UpliftJoint, "worst" | "forces">, name: string, v: CaseForces) => {
    if (Math.abs(v[W]) + Math.abs(v[N]) < LEAST_N) return;
    const had = joints.get(j.id) ?? { ...j, forces: [] };
    had.forces.push(net(name, v));
    joints.set(j.id, had);
  };
  const say = (t: Target) => ({ kind: t.kind === "node" ? (elements[t.id]?.kind === "wall" ? "wall" : "member") : t.kind === "handoff" ? "member" : t.kind, id: t.kind === "missing" ? t.why : t.id });
  const byId = new Map(gravity.nodes.map((n) => [n.id, n]));
  for (const { name, result, weights } of solved) {
    for (const r of result.spans) {
      const n = byId.get(r.id);
      if (n?.kind !== "span") continue;
      for (const end of ["a", "b"] as const) {
        const i = end === "a" ? 0 : 1;
        const p = n.seats?.[i].at ?? (end === "a" ? n.a : n.b);
        put({ id: `${n.setId}/${n.keys?.[0] ?? n.id}/${end}`, kind: "member_end", in: n.setId, label: `${n.label} ${end}`, at: p, z: n.seats?.[i].z ?? n.baseZ, dir: unit(p, end === "a" ? n.b : n.a), jamb: false, to: say(n.supports[i]) }, name, end === "a" ? r.reactionA : r.reactionB);
      }
      // A member that runs on over supports between its ends lifts off those too.
      const length = Math.hypot(n.b.x - n.a.x, n.b.y - n.a.y) || 1;
      r.between.forEach((m, i) => {
        const seat = n.continuous?.between[i];
        put({ id: `${n.setId}/${n.keys?.[0] ?? n.id}/m${i + 1}`, kind: "member_end", in: n.setId, label: `${n.label} over support ${i + 1}`, at: seat?.at ?? { x: n.a.x + ((n.b.x - n.a.x) * m.station) / length, y: n.a.y + ((n.b.y - n.a.y) * m.station) / length }, z: seat?.z ?? n.baseZ, dir: unit(n.a, n.b), jamb: false, to: say(m.target) }, name, m.reaction);
      });
    }
    for (const p of result.posts) {
      const n = byId.get(p.id);
      if (n?.kind !== "post") continue;
      const e = result.edges.find((x) => x.from === n.id);
      const base = { in: n.setId, at: n.at, dir: { x: 1, y: 0 }, jamb: false };
      put({ ...base, id: `${n.setId}/${n.label}/top`, kind: "post_top", label: `${n.label} top`, z: n.topZ, to: { kind: "member", id: "the member it carries" } }, name, p.load);
      put({ ...base, id: `${n.setId}/${n.label}/base`, kind: "post_base", label: `${n.label} base`, z: n.baseZ, to: e ? { kind: e.toKind, id: e.to } : { kind: "missing", id: "nothing" } }, name, p.load);
    }
    for (const w of result.walls) {
      const node = gravity.path.wall(w.id);
      if (!node) continue;
      const from = result.edges.filter((e) => e.from === w.id);
      const by = new Map<number, CaseForces>();
      for (const l of w.leaving) { const k = Math.round(l.station); const had = by.get(k) ?? NO_FORCE; by.set(k, force(had[W] + l.load[W], had[N] + l.load[N], had[D] + l.load[D])); }
      const dir = unit(node.a, node.b);
      for (const [station, v] of by) {
        const p = lerp(node, station);
        const own = weights.get(w.id)?.get(station) ?? 0;
        const e = from.find((x) => near(x.at, p));
        // Hardware extends from the station into the supporting stud, on opposite sides of an opening.
        const startJamb = node.openings.some((o) => Math.abs(o.u0 - station) < 2);
        const jamb = startJamb || node.openings.some((o) => Math.abs(o.u1 - station) < 2);
        const base = { in: w.id, at: p, dir: startJamb ? unit(node.b, node.a) : dir, jamb };
        put({ ...base, id: `${w.id}@${station}/top`, kind: "wall_top", label: `${node.label} at ${lengthText(station, units)}`, z: node.topZ, to: { kind: "studs", id: w.id } }, name, force(v[W], v[N], v[D] - own));
        put({ ...base, id: `${w.id}@${station}/base`, kind: "wall_base", label: `${node.label} at ${lengthText(station, units)}`, z: node.baseZ, to: e ? { kind: e.toKind === "span" ? "member" : e.toKind, id: e.to } : { kind: "missing", id: "nothing" } }, name, v);
      }
    }
    for (const t of reactions) {
      const [part = "", bearing = ""] = t.from.split("@");
      const fit = trusses.find((x) => x.partId === part);
      if (fit) put({ id: `${t.from}/seat`, kind: "truss", in: part, label: `${fit.mark} ${bearing}`, at: t.at, z: t.z, dir: fit.dir, jamb: false, to: say(t.to) }, name, t.load);
    }
    // Where it goes that this can't follow.
    for (const m of result.missing) if (m.load[W] + m.load[N] > LEAST_N) find({ code: "uplift-lost", severity: "error", ids: [el.id, m.from], at: m.at, z: m.z, message: `Case ${name}: uplift from ${m.from} has nothing under it to hold it down: ${m.why}.` });
    for (const e of result.edges) {
      if (e.load[W] + e.load[N] <= LEAST_N) continue;
      if (e.toKind === "handoff") find({ code: "uplift-handed-off", severity: "warning", ids: [el.id, e.from, e.to], at: e.at, z: e.z, message: `Uplift from ${e.from} goes into ${e.to}. Check that member and its supports in a separate analysis.` });
      if (e.toKind === "span" && elements[e.to]?.kind !== "beam" && elements[e.from]?.kind === "wall") find({ code: "uplift-on-floor", severity: "warning", ids: [el.id, e.from], at: e.at, z: e.z, message: `Wall ${e.from} stands on floor framing between its supports, so its uplift lifts the floor members. Their bending up and the ties at their ends need their own check.` });
    }
    if (result.findings.some((x) => x.code === "transfer-cycle")) find({ code: "path-loop", severity: "error", ids: [el.id, gravity.id], message: "The supports loop, so some uplift reaches no foundation. Fix the gravity path first." });
  }

  const worst = (l: readonly UpliftForce[]) => l.reduce((a, b) => (b.net > a.net ? b : a));
  const foundations = new Map<string, UpliftForce[]>();
  for (const { name, result } of solved) for (const x of result.foundations) if (x.load[W] + x.load[N] > LEAST_N) (foundations.get(x.id) ?? foundations.set(x.id, []).get(x.id) as UpliftForce[]).push(net(name, x.load));
  const row = (what: UpliftBalance["rows"][number]["what"], v: CaseForces) => ({ what, wind: v[W], stated: v[N], dead: v[D] });
  const held = [...foundations].map(([id, l]) => ({ id, worst: worst(l) }));
  // With the footings stated, their own check says it (uplift-checks.ts).
  if (!s.footings) for (const x of held) if (x.worst.net > LEAST_N) find({ code: "footing-lifts", severity: "warning", ids: [el.id, x.id], message: `${x.id} is pulled up by ${quantityText(units, "force", x.worst.net)} (${x.worst.case}) before its own weight. Check that the footing and what is on it stay down.` });
  return done({
    combination: f.text, trusses, foundations: held, pressures, tornado: storm, solved: solved.map(({ name, method, spans: on, result }) => ({ name, method, spans: on, result })), nodes: gravity.nodes, wall: gravity.path.wall,
    joints: [...joints.values()].map((j) => ({ ...j, worst: worst(j.forces) })),
    balance: solved.map(({ name, result: { equilibrium: q } }) => ({ case: name, rows: [row("applied", q.applied), row("foundations", q.atFoundations), row("other", q.handedOff), row("nothing", q.missing), row("residual", q.residual)] })),
  });
}

/** Solved once to find where each wall is loaded, then again with the walls' weight at those places. */
function carry(path: TransferPath, own: (n: SpanNode) => CaseForces, applied: readonly AppliedLoad[], walls: RoofUpliftSettings["wallWeight"]): { readonly result: TransferResult; readonly weights: ReadonlyMap<string, ReadonlyMap<number, number>> } {
  const first = path.solve(own, applied);
  const weights = new Map<string, Map<number, number>>();
  const extra: AppliedLoad[] = [];
  for (const { wall, plf } of walls) {
    const node = path.wall(wall);
    const loaded = first.walls.find((w) => w.id === wall)?.leaving ?? [];
    if (!node || plf <= 0) continue;
    const by = new Map<number, number>();
    for (const { station, lengthMm } of weightAt(node, loaded.map((l) => l.station))) {
      const weight = plf * PLF * lengthMm;
      by.set(Math.round(station), (by.get(Math.round(station)) ?? 0) + weight);
      extra.push({ from: `${wall} weight`, to: { kind: "node", id: wall }, at: lerp(node, station), z: node.baseZ, load: force(0, 0, weight) });
    }
    weights.set(wall, by);
  }
  return { result: extra.length ? path.solve(own, [...applied, ...extra]) : first, weights };
}
