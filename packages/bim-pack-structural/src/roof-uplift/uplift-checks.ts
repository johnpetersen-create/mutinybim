// SPDX-License-Identifier: Apache-2.0
import { fineLengthText, quantityText, type BimElement, type UnitSystem, type Vec2 } from "@permitzip/bim-kernel";
import { footingThicknessMm } from "../bodies";
import { codeRecordFor, codeRecordIds } from "../code-record";
import { toWorld } from "../footing-outline";
import { frameSupportsOf, type FrameFooting } from "../frame";
import type { CaseForces, SpanNode, SpanResult } from "../gravity-transfer/transfer-engine";
import { lateralSystemOf, type LateralSegment, type LateralSystemRead } from "../lateral/lateral-from-model";
import { isLateralSystem } from "../lateral/lateral-settings";
import { SDPWS_RULE, SDPWS_RULES } from "../lateral/sdpws";
import { pedestalFootings } from "../load-path";
import { ndsCodeOfRecord, ndsCodeOfRecordIds } from "../wood-design/nds-edition";
import { floorFramingOf } from "../wood-floor/floor-framing-from-model";
import { isFloorFraming } from "../wood-floor/floor-framing-settings";
import { roofFramingOf } from "../wood-roof/roof-framing-from-model";
import { isRoofFraming } from "../wood-roof/roof-framing-settings";
import { bodySections, bodySoil, footingBody, jointForces, meetingPoint, type BodyForce, type BodyPart } from "./footing-body";
import { REACH, roofUpliftOf, type RoofUpliftRead, type UpliftFinding, type UpliftJoint } from "./roof-uplift-from-model";
import { isRoofUplift, type FootingJoint, type RoofUpliftSettings, type UpliftMemberCheck } from "./roof-uplift-settings";
import { sheathingUplift } from "./sheathing-uplift";
import { solePlateIssues } from "./sole-plate-detail";
import { made, missing, upActions, upBearing, upBending, upContinuous, upJoist, upPlate, upPlies, upTension, type UpActions, type UpCheck, type UpSection } from "./uplift-member";

/**
 * What a roof uplift does along with the rest of the building.
 *
 * Overturning. The engineer pairs an uplift case with the lateral system's
 * wind in one direction, because only they know the two are the same wind;
 * or states each main-system case's own direction, and the pairs follow.
 * Nothing else is added together: not seismic, not components and cladding,
 * not another direction. A counted segment is one rigid body on its two
 * chords. On it act the couple the lateral system finds (its own dead load
 * taken out) and what the uplift path brings to that length of wall: 0.6W +
 * N - 0.6D, or 1.0W + N - 0.9D, with the dead load stated here and counted
 * once. The lateral system adds each story's couple to the one below, so a
 * chord's is the whole height's. By `hold_downs` all of the uplift goes to
 * the chords by the lever rule. By `ties`, and in a wall whose panels carry
 * it down (SDPWS 4.4), each stud line's net uplift goes straight down and
 * only a stud line that is pressed down helps the chords.
 *
 * A lateral system stated at strength level is brought to allowable stress by
 * 0.6 on wind. The other way is refused: 0.6W can't be told from W.
 *
 * Members, walls, seats, footings: see `membersUp`, `wallsUp`, `seatsUp` and
 * `footingsUp` below.
 */

type Elements = Readonly<Record<string, BimElement>>;
const LB_N = 4.4482216152605, IN = 25.4, FT = 304.8;
const LEAST_N = 2.2;
const W = "snow", N = "roof_live", D = "dead";

export type CheckStatus = "ok" | "over" | "unresolved";
export interface ChordUpliftForce {
  /** "W1 with x-wind", "x-seismic". */
  readonly name: string;
  readonly kind: "wind" | "seismic";
  /** N, up positive: the overturning's part, the roof uplift's less the dead load, and both. A seismic force is the lateral system's own, whole. */
  readonly overturning: number; readonly uplift: number; readonly net: number;
}
export interface ChordUplift {
  /** The lateral system's own name for it: "segment:start". */
  readonly chord: string;
  readonly segmentId: string; readonly wallId: string; readonly at: Vec2; readonly z: number;
  /** What it lands on: the segment, wall or foundation below. */
  readonly to: { readonly kind: "segment" | "through_wall" | "foundation" | "missing"; readonly id: string };
  readonly forces: readonly ChordUpliftForce[];
  readonly worst: ChordUpliftForce;
  /** The wall type's stated hold-down, N, when it is at this set's level. */
  readonly holdDown: { readonly n: number; readonly source: string } | null;
  readonly status: CheckStatus;
}
export interface UpliftItem extends UpCheck { readonly status: CheckStatus; /** The member or place, and the case, it is worst at. */ readonly on: string; readonly case: string }
export interface MemberUplift { readonly id: string; readonly on: string; /** Members looked at, and those the uplift bends or pulls. */ readonly count: number; readonly turned: number; readonly items: readonly UpliftItem[]; readonly status: CheckStatus }
export interface FootingUplift { readonly id: string; readonly label: string; readonly items: readonly UpliftItem[]; readonly contact: number | null; readonly status: CheckStatus }
/** A wall's panels, bottom plate and bolts under uplift. `holds`: the ends of its stud lines the panels take in place of a connector (not at openings). */
export interface WallUplift { readonly id: string; readonly label: string; readonly items: readonly UpliftItem[]; readonly holds: readonly ("top" | "base")[]; readonly status: CheckStatus }
export interface PairBalance { readonly name: string; /** N, up positive: put on, found at the foundations, and what is left. */ readonly applied: number; readonly atFoundations: number; readonly residual: number }
export interface UpliftChecksRead {
  readonly id: string;
  readonly uplift: RoofUpliftRead;
  readonly lateral: LateralSystemRead | null;
  readonly chords: readonly ChordUplift[];
  readonly balance: readonly PairBalance[];
  readonly members: readonly MemberUplift[];
  readonly walls: readonly WallUplift[];
  /** Wood under the straps and washers that hold it down. */
  readonly seats: readonly MemberUplift[];
  readonly footings: readonly FootingUplift[];
  readonly findings: readonly UpliftFinding[];
  /** What the uplift reaches and nothing here checks, in words. */
  readonly open: readonly string[];
  /** What the checks take for granted, in words. */
  readonly notes: readonly string[];
  readonly dependsOn: readonly string[];
}

const cache = new WeakMap<Elements, Map<string, UpliftChecksRead>>();
export function upliftChecksOf(elements: Elements, el: BimElement, units: UnitSystem = "imperial"): UpliftChecksRead | null {
  if (!isRoofUplift(el)) return null;
  const by = cache.get(elements) ?? new Map<string, UpliftChecksRead>();
  cache.set(elements, by);
  const key = `${el.id}|${units}`, hit = by.get(key);
  if (hit) return hit;
  const uplift = roofUpliftOf(elements, el, units);
  if (!uplift) return null;
  const read = readChecks(elements, uplift, units);
  by.set(key, read);
  return read;
}

const statusOf = (c: UpCheck): CheckStatus => (c.ratio === null ? "unresolved" : c.ratio > 1 + 1e-9 ? "over" : "ok");
const together = (l: readonly CheckStatus[]): CheckStatus => (l.includes("over") ? "over" : l.includes("unresolved") ? "unresolved" : "ok");
/** The worst of each kind of check. */
class Worst {
  readonly by = new Map<string, UpliftItem>();
  put(c: UpCheck, on: string, name: string) { const had = this.by.get(c.what); if (!had || (c.ratio ?? Infinity) > (had.ratio ?? Infinity)) this.by.set(c.what, { ...c, status: statusOf(c), on, case: name }); }
  list = (): UpliftItem[] => [...this.by.values()];
}

interface Ctx { readonly elements: Elements; readonly units: UnitSystem; readonly read: RoofUpliftRead; readonly s: RoofUpliftSettings; /** One case's forces as one net, N, up positive. */ readonly net: (f: CaseForces) => number; /** `floorDepth`, of the lateral system the pairs are with. */ floor: ReadonlyMap<string, number>; readonly fw: number; readonly fd: number; readonly find: (f: UpliftFinding) => void; readonly deps: Set<string>; readonly open: string[]; readonly notes: string[] }
type Solved = RoofUpliftRead["solved"][number];
/** One wind, whole: an uplift case, with the lateral system's wind where it is paired with it. */
interface Wind { readonly name: string; readonly solved: Solved; readonly lateral: { readonly caseId: string; readonly sense: "asStated" | "reversed"; readonly k: number } | null }

function readChecks(elements: Elements, read: RoofUpliftRead, units: UnitSystem): UpliftChecksRead {
  const findings: UpliftFinding[] = [], open: string[] = [], notes: string[] = [], deps = new Set<string>(read.dependsOn);
  const s = read.settings;
  const empty = { id: read.id, uplift: read, lateral: null, chords: [], balance: [], members: [], walls: [], seats: [], footings: [], findings, open, notes, dependsOn: [...deps] };
  if (!s || !read.solved.length) return empty;
  const f = s.basis === "asd" ? { w: 0.6, d: 0.6 } : { w: 1, d: 0.9 };
  const seen = new Set<string>();
  const ctx: Ctx = {
    elements, units, read, s, fw: f.w, fd: f.d, deps, open, notes, floor: new Map(), net: (v) => f.w * v[W] + v[N] - f.d * v[D],
    find: (x) => { const k = `${x.code}|${x.message}`; if (!seen.has(k)) { seen.add(k); findings.push(x); } },
  };
  const { lateral, winds } = pairsOf(ctx);
  if (lateral) ctx.floor = floorDepth(lateral);
  if ([...ctx.floor.values()].some((v) => Math.abs(v) > LEAST_N)) notes.push("A story's shear acts at its deck, so the depth of the floor is added to the lateral system's overturning at the chords below it.");
  if (!s.bearing?.length) notes.push("Where a strap bears across a member's grain is checked only where its seat is stated (bearing), and none is.");
  const { chords, balance } = lateral ? overturning(ctx, lateral, winds) : { chords: [], balance: [] };
  const members = membersUp(ctx, chords), walls = wallsUp(ctx), seats = seatsUp(ctx);
  const footings = footingsUp(ctx, lateral, winds);
  if (!s.lateral) open.push("Shear walls' overturning: no lateral system is paired with this uplift.");
  if (read.tornado?.state === "required" || read.tornado?.state === "unknown") open.push(`Tornado loads (ASCE 7-22 Chapter 32) ${read.tornado.state === "required" ? "apply" : "may apply"} and are not worked out here: ${read.tornado.why}.`);
  // Rafters and what holds them are components; footings and shear walls are the main system's.
  const kinds = new Set(read.solved.map((c) => c.method));
  if (kinds.has(null)) open.push(`${read.solved.filter((c) => !c.method).map((c) => c.name).join(", ")}: the case doesn't say if it is the main wind system's or components and cladding.`);
  else if (!s.trusses) {
    if (!kinds.has("components")) open.push("No components and cladding case is stated: the roof's members and their connectors see the main system's wind only.");
    if (kinds.size === 1 && kinds.has("components")) open.push("No main wind system case is stated: the footings and shear walls see none.");
  }
  if (s.trusses && !s.trusses.method) open.push("The trusses' uplift: their supplier's wind is not said to be the main system's or components and cladding (trusses.method).");
  const rank = { error: 0, warning: 1, info: 2 };
  findings.sort((a, b) => rank[a.severity] - rank[b.severity]);
  return { id: read.id, uplift: read, lateral, chords, balance, members, walls, seats, footings, findings, open, notes, dependsOn: [...deps].filter((d) => d !== read.id && elements[d]).sort() };
}

/* ---------- which winds act together ---------- */
function pairsOf(ctx: Ctx): { readonly lateral: LateralSystemRead | null; readonly winds: Wind[] } {
  const { s, read, elements, find } = ctx, said = s.lateral;
  // A footing or a shear wall takes the main system's wind; a case that doesn't say which it is counts, and is asked about where it matters.
  const main = read.solved.filter((c) => c.method !== "components");
  const alone = (c: Solved): Wind => ({ name: c.name, solved: c, lateral: null });
  if (!said) return { lateral: null, winds: main.map(alone) };
  const el = elements[said.system], lateral = el && isLateralSystem(el) ? lateralSystemOf(elements, el, ctx.units) : null;
  ctx.deps.add(said.system);
  const bad = (code: string, message: string) => { find({ code, severity: "error", ids: [read.id, said.system], message }); return { lateral: null, winds: main.map(alone) }; };
  if (!lateral) return bad("lateral-lost", `${said.system} is not a lateral system in the model, so no overturning is added to the uplift.`);
  for (const d of lateral.dependsOn) ctx.deps.add(d);
  const level = lateral.settings.basis?.basis;
  if (!level) return bad("lateral-basis", `Lateral system ${lateral.id} doesn't say whether its forces are allowable stress or strength: they are not added to the uplift.`);
  if (level === "asd" && s.basis === "strength") return bad("lateral-basis", `Lateral system ${lateral.id} is at allowable stress and this uplift at strength: state both at one level.`);
  const k = level === s.basis ? 1 : 0.6, winds: Wind[] = [], paired = new Set<string>(), ways = new Set<string>();
  const told = s.cases.filter((c) => c.method !== "components"), mute = told.filter((c) => !c.method || !c.direction);
  if (!said.pairs && (mute.length || !told.length)) return bad("pair-underived", `No pairs are stated with ${lateral.id}'s wind, and ${mute.length ? `${mute.map((c) => c.name).join(", ")} ${mute.length === 1 ? "doesn't" : "don't"} say ${mute.some((c) => !c.method) ? "the method and " : ""}the direction` : "no main wind system case is stated"}: which uplift blows with which force is not guessed.`);
  for (const p of said.pairs ?? told.flatMap((c) => (c.direction ? [{ case: c.name, direction: c.direction, sense: c.sense }] : []))) {
    const solved = read.solved.find((c) => c.name === p.case), own = s.cases.find((c) => c.name === p.case);
    if ((own?.direction && own.direction !== p.direction) || (own?.sense && own.sense !== p.sense)) { find({ code: "pair-conflict", severity: "error", ids: [read.id], message: `Case ${p.case} is said to blow in ${own.direction ?? p.direction}${own.sense ? ` as ${own.sense}` : ""}, and is paired with ${lateral.id}'s wind in ${p.direction}${p.sense ? ` as ${p.sense}` : ", both ways"}.` }); continue; }
    if (!solved) { find({ code: "pair-lost", severity: "error", ids: [read.id], message: `There is no uplift case ${p.case} to pair with ${lateral.id}'s wind.` }); continue; }
    if (solved.method === "components") { find({ code: "pair-components", severity: "error", ids: [read.id], message: `Case ${p.case} is a components pressure: it doesn't act with the shear walls' forces, so it is not added to them. Pair the main system's.` }); continue; }
    if (!solved.method) { find({ code: "pair-method", severity: "error", ids: [read.id], message: `Case ${p.case} doesn't say its method. Say directional or envelope if it is the main wind system's, so that it may be added to overturning.` }); continue; }
    const cases = lateral.cases.filter((c) => c.kind === "wind" && c.dir === p.direction);
    if (!cases.length) { find({ code: "pair-lost", severity: "error", ids: [read.id, lateral.id], message: `${lateral.id} states no wind in ${p.direction} to pair with case ${p.case}.` }); continue; }
    paired.add(p.case); for (const v of p.sense ? [p.sense] : ["stated", "reversed"]) ways.add(`${p.direction} ${v}`);
    for (const c of cases) for (const sense of ["asStated", "reversed"] as const) if (!p.sense || (p.sense === "stated") === (sense === "asStated")) winds.push({ name: `${p.case} with ${c.id}${sense === "reversed" ? " reversed" : ""}`, solved, lateral: { caseId: c.id, sense, k } });
  }
  for (const dir of new Set(lateral.cases.filter((c) => c.kind === "wind").map((c) => c.dir))) {
    const left = ["stated", "reversed"].filter((v) => !ways.has(`${dir} ${v}`));
    if (!left.length) continue;
    const what = `${lateral.id}'s wind in ${dir}${left.length === 1 ? `, ${left[0] === "stated" ? "as stated" : "reversed"},` : ""} is paired with no uplift case`;
    find({ code: "pair-missing", severity: "warning", ids: [read.id, lateral.id], message: `${what}: chords that lift in it are not checked with the roof's uplift.` });
    ctx.open.push(`${what}.`);
  }
  for (const c of main) if (c.method && !paired.has(c.name)) ctx.open.push(`Case ${c.name} is the main system's wind and is paired with none of ${lateral.id}'s: its overturning is not added.`);
  if (!lateral.complete) find({ code: "lateral-incomplete", severity: "warning", ids: [read.id, lateral.id], message: `Lateral system ${lateral.id} has errors of its own: the overturning added here is only as good as it is.` });
  if (!lateral.complete) ctx.open.push(`Lateral system ${lateral.id} has errors of its own.`);
  if (s.trusses) find({ code: "truss-wind", severity: "info", ids: [read.id], message: "The trusses' uplift is added to overturning as their supplier states it. Ask whether it is the main wind system's: a components value is larger and doesn't act with the shear walls." });
  return { lateral, winds: [...winds, ...main.filter((c) => !paired.has(c.name)).map(alone)] };
}

/* ---------- overturning with uplift ---------- */
const along = (s: LateralSegment, p: Vec2) => ((p.x - s.a.x) * (s.b.x - s.a.x) + (p.y - s.a.y) * (s.b.y - s.a.y)) / (Math.hypot(s.b.x - s.a.x, s.b.y - s.a.y) || 1);
type Lifted = Pick<LateralSystemRead["chords"][number], "from" | "caseId" | "vertical">;
/**
 * What the depth of each floor adds at the chords below it, N, up positive in the wind as stated. A story's shear goes
 * in at its deck, over the top of the wall that takes it: the lateral system turns the wall about its base by its own
 * height, and this is the rest, shear by that gap over the same arm. It goes on down with the chord it lands on.
 */
function floorDepth(lateral: LateralSystemRead): ReadonlyMap<string, number> {
  const e = (lateral.settings.options.holdDownOffsetIn?.in ?? 0) * IN, out = new Map<string, number>(), seg = new Map(lateral.segments.map((x) => [x.id, x]));
  for (const c of lateral.cases) for (const s of [...lateral.segments].filter((x) => x.counted).sort((a, b) => b.baseZ - a.baseZ)) {
    const line = lateral.lines.find((l) => l.id === s.lineId), over = lateral.segments.filter((x) => x.counted && x.base.some((b) => b.on.kind === "diaphragm" && b.on.id === line?.diaphragmId)), arm = s.lengthMm - 2 * e;
    const f = lateral.lineResults.find((x) => x.lineId === s.lineId && x.caseId === c.id)?.force ?? 0, v = lateral.demands.find((x) => x.segmentId === s.id && x.caseId === c.id)?.shear ?? 0;
    const gap = over.length ? Math.max(0, Math.min(...over.map((x) => x.baseZ)) - s.topZ) : 0, at = (p: Vec2) => (line?.dir === "y" ? p.y : p.x), low = at(s.a) <= at(s.b);
    for (const start of [true, false]) {
      const from = `${s.id}:${start ? "start" : "end"}`, key = `${from}|${c.id}`, lifts = (f >= 0) === (start === low);
      const all = (out.get(key) ?? 0) + (arm > 0 ? ((lifts ? v : -v) * gap) / arm : 0);
      out.set(key, all);
      const down = lateral.chords.find((x) => x.from === from && x.caseId === c.id && x.to.kind === "segment"), to = down?.to.kind === "segment" ? seg.get(down.to.id) : undefined;
      if (!down || !to) continue;
      const near = Math.hypot(to.a.x - down.at.x, to.a.y - down.at.y) <= Math.hypot(to.b.x - down.at.x, to.b.y - down.at.y), under = `${to.id}:${near ? "start" : "end"}|${c.id}`;
      out.set(under, (out.get(under) ?? 0) + all);
    }
  }
  return out;
}
/** The overturning's own part at a chord in one wind, N, up positive. */
const couple = (ctx: Ctx, c: Lifted, w: Wind): number => (w.lateral ? (c.vertical.dead - c.vertical[w.lateral.sense] + (w.lateral.sense === "asStated" ? 1 : -1) * (ctx.floor.get(`${c.from}|${c.caseId}`) ?? 0)) * w.lateral.k : 0);

function overturning(ctx: Ctx, lateral: LateralSystemRead, winds: readonly Wind[]): { readonly chords: ChordUplift[]; readonly balance: PairBalance[] } {
  const { s, read } = ctx, e = (lateral.settings.options.holdDownOffsetIn?.in ?? 0) * IN, chords: ChordUplift[] = [], paired = winds.filter((w) => w.lateral);
  const level = lateral.settings.basis?.basis, panels = new Set((s.sheathing ?? []).flatMap((x) => x.walls)), gathered = new Set<string>();
  for (const seg of lateral.segments) {
    if (!seg.counted) continue;
    const arm = seg.lengthMm - 2 * e, wall = read.wall(seg.wallId);
    if (arm <= 0) continue;
    // What the path brings to this length of wall, at its base.
    const share = new Map<string, readonly [number, number]>();
    for (const c of read.solved) {
      let [start, end] = [0, 0];
      // By stud line, as the joints have it: the wall's own weight there is taken against that line's pull first, and only what is left holds a chord down.
      const lines = new Map<number, number>();
      for (const l of c.result.walls.find((x) => x.id === seg.wallId)?.leaving ?? []) { const k = Math.round(l.station); lines.set(k, (lines.get(k) ?? 0) + ctx.net(l.load)); }
      for (const [station, up] of lines) {
        if (!wall) continue;
        const len = Math.hypot(wall.b.x - wall.a.x, wall.b.y - wall.a.y) || 1, x = along(seg, { x: wall.a.x + ((wall.b.x - wall.a.x) * station) / len, y: wall.a.y + ((wall.b.y - wall.a.y) * station) / len });
        if (x < -2 || x > seg.lengthMm + 2) continue;
        const straight = s.lateral?.upliftBy === "ties" || panels.has(seg.wallId), taken = straight ? Math.min(0, up) : up;
        if (!straight && up > LEAST_N) gathered.add(seg.wallId);
        end += (taken * (x - e)) / arm; start += (taken * (seg.lengthMm - e - x)) / arm;
      }
      share.set(c.name, [start, end]);
    }
    for (const which of ["start", "end"] as const) {
      const own = lateral.chords.filter((c) => c.from === `${seg.id}:${which}`), first = own[0];
      if (!first) continue;
      const forces: ChordUpliftForce[] = [];
      for (const w of paired) {
        // Wind across this wall doesn't tip it: that uplift is its studs' alone, and the joints have it.
        const c = own.find((x) => x.caseId === w.lateral?.caseId);
        if (!c || Math.abs(couple(ctx, c, w)) < LEAST_N) continue;
        const o = couple(ctx, c, w), u = share.get(w.solved.name)?.[which === "start" ? 0 : 1] ?? 0;
        forces.push({ name: w.name, kind: "wind", overturning: o, uplift: u, net: o + u });
      }
      // Seismic stands on its own, with the lateral system's own dead load, and only at the same level.
      if (level === s.basis) for (const id of new Set(own.filter((c) => /seismic/.test(c.caseId)).map((c) => c.caseId))) { const v = own.find((c) => c.caseId === id)?.vertical, more = ctx.floor.get(`${seg.id}:${which}|${id}`) ?? 0, t = v ? Math.max(0, more - v.asStated, -more - v.reversed) : 0; forces.push({ name: id, kind: "seismic", overturning: t, uplift: 0, net: t }); }
      const worst = forces.reduce<ChordUpliftForce | null>((a, b) => (!a || b.net > a.net ? b : a), null);
      if (!worst) continue;
      const hd = lateral.settings.wallTypes[seg.typeId]?.holdDown, holdDown = hd && level === s.basis ? { n: hd.lb * LB_N, source: hd.source } : null;
      const status: CheckStatus = worst.net <= LEAST_N ? "ok" : !holdDown ? "unresolved" : worst.net > holdDown.n * (1 + 1e-9) ? "over" : "ok";
      chords.push({ chord: `${seg.id}:${which}`, segmentId: seg.id, wallId: seg.wallId, at: first.at, z: first.z, to: { kind: first.to.kind, id: "id" in first.to ? first.to.id : "" }, forces, worst, holdDown, status });
      if (worst.net > LEAST_N && first.to.kind === "through_wall") ctx.open.push(`The chord at ${seg.id}:${which} lands on wall ${first.to.id}, not on a shear wall's end: the post and tie down through it are not checked.`);
    }
  }
  const lb = (n: number) => quantityText(ctx.units, "force", n);
  const over = chords.filter((c) => c.status === "over").sort((a, b) => b.worst.net - a.worst.net), top = over[0];
  if (top) ctx.find({ code: "chord-over", severity: "warning", ids: [read.id, top.wallId], at: top.at, z: top.z, message: `${over.length} hold-down${over.length === 1 ? "" : "s"} short once the roof's uplift is added: ${top.chord} lifts ${lb(top.worst.net)} against ${lb(top.holdDown?.n ?? 0)} (${top.worst.name}).` });
  if (level !== s.basis) ctx.open.push("Seismic hold-down forces and the wall types' stated hold-downs: the lateral system is at strength level and this uplift at allowable stress, so they are not compared here.");
  if (gathered.size) ctx.open.push(`${[...gathered].join(", ")}: the panels and nails that gather the studs' uplift to the hold-downs while they carry shear. SDPWS 4.4 carries it straight down to the plate's bolts instead: state sheathing for these walls, or ties.`);
  const balance = paired.map((w): PairBalance => {
    const applied = ctx.net(w.solved.result.equilibrium.applied) - ctx.net(w.solved.result.equilibrium.missing) - ctx.net(w.solved.result.equilibrium.handedOff);
    const at = pullsAt(ctx, lateral, w).reduce((t, p) => t + p.up, 0);
    return { name: w.name, applied, atFoundations: at, residual: applied - at };
  });
  return { chords, balance };
}

/* ---------- foundations ---------- */
interface Pull { readonly id: string; readonly at: Vec2; readonly z: number; /** N, up positive. */ readonly up: number }
/** Everything that pulls on the foundations in one wind, where it lands. */
function pullsAt(ctx: Ctx, lateral: LateralSystemRead | null, w: Wind): Pull[] {
  const out = w.solved.result.edges.filter((e) => e.toKind === "foundation").map((e): Pull => ({ id: e.to, at: e.at, z: e.z, up: ctx.net(e.load) }));
  if (lateral && w.lateral) for (const c of lateral.chords) if (c.caseId === w.lateral.caseId && c.to.kind === "foundation") {
    const ids = c.to.id.split("/");
    for (const id of ids) out.push({ id, at: c.at, z: c.z, up: couple(ctx, c, w) / ids.length });
  }
  return out;
}

/**
 * Each footing under each wind, as one rigid body of its own outline
 * (footing-body.ts): it must weigh more than what pulls it up, stay on its
 * soil, and not slide. Every post, wall and pedestal that stands on it is on
 * it at once. The dead load that came down the path is already in the pulls,
 * at the same factor as the footing's own weight, so each pound is counted
 * once. Two footings are one body only where the engineer states the steel
 * through their joint and what it carries, and that is then checked; else
 * each stands alone.
 */
function footingsUp(ctx: Ctx, lateral: LateralSystemRead | null, winds: readonly Wind[]): FootingUplift[] {
  const { s, elements, find, read } = ctx, said = s.footings, by = new Map<string, Map<Wind, Pull[]>>();
  const supports = frameSupportsOf({ elements }).footings, frames = new Map(supports.map((f) => [f.id, f])), pads = pedestalFootings(supports), out: FootingUplift[] = [];
  // What lands on a pedestal is on the pad under it.
  for (const w of winds) for (const p of pullsAt(ctx, lateral, w)) { const id = pads.get(p.id) ?? p.id, at = by.get(id) ?? new Map<Wind, Pull[]>(); by.set(id, at); (at.get(w) ?? at.set(w, []).get(w) as Pull[]).push({ ...p, id }); }
  const joints: FootingJoint[] = [];
  for (const j of s.footingJoints ?? []) { const lost = [j.a, j.b].filter((x) => !frames.has(x)); if (lost.length) find({ code: "joint-lost", severity: "error", ids: [read.id], message: `The footing joint from ${j.a} to ${j.b} names ${lost.join(", ")}, not a footing in the model.` }); else joints.push(j); }
  const reach = (from: string, without?: FootingJoint) => { const got = new Set([from]); for (let more = true; more;) { more = false; for (const j of joints) if (j !== without && got.has(j.a) !== got.has(j.b)) { got.add(j.a).add(j.b); more = true; } } return got; };
  const done = new Set<string>(), alone: string[] = [];
  for (const id of by.keys()) {
    if (done.has(id)) continue;
    const ids = [...reach(id)], mine = joints.filter((j) => ids.includes(j.a)), label = ids.map((x) => frames.get(x)?.label || x).join(" + ");
    for (const x of ids) done.add(x);
    const cases = new Map<Wind, Pull[]>();
    for (const x of ids) for (const [w, l] of by.get(x) ?? []) cases.set(w, [...(cases.get(w) ?? []), ...l]);
    if (![...cases.values()].some((l) => l.some((p) => p.up > LEAST_N))) continue;
    if (!said) { out.push({ id, label, items: [], contact: null, status: "unresolved" }); continue; }
    const refuse = (why: string) => { out.push({ id, label, items: [{ ...missing("held_down", "Held down", "statics", why), status: "unresolved", on: label, case: "" }], contact: null, status: "unresolved" }); };
    const parts = ids.flatMap((x) => { const el = elements[x], f = frames.get(x); return el && f && !f.pedestal ? [{ id: x, f, thick: footingThicknessMm(elements, el) }] : []; }), first = parts[0];
    if (parts.length < ids.length || !first) { refuse(ids.some((x) => frames.get(x)?.pedestal) ? "it is a pedestal with no footing under it" : "it is not a footing this can read"); continue; }
    if (mine.length !== ids.length - 1) { refuse("its joints close a ring, and how the force splits between two ways round is not worked out"); continue; }
    const bottom = first.f.topZMm - first.thick;
    if (parts.some((p) => Math.abs(p.f.topZMm - p.thick - bottom) > 25)) { refuse("the footings joined are at different depths: a step is not taken as one body"); continue; }
    for (const x of ids) ctx.deps.add(x);
    // Near its own origin, so that a building far from the model's loses no digits.
    const o = first.f.position, local = (p: Vec2): Vec2 => ({ x: (p.x - o.x) / FT, y: (p.y - o.y) / FT }), psfOf = (thick: number) => (thick / FT) * said.concretePcf + (said.soilDepthFt ?? 0) * (said.soilPcf ?? 0);
    const shapes = parts.map((p): BodyPart => ({ id: p.id, outline: outlineOf(p.f).map(local), psf: psfOf(p.thick) })), body = footingBody(shapes);
    if ("refused" in body) { refuse(body.refused); continue; }
    // A pedestal's concrete stands where the soil over the footing would be.
    const stands: (BodyForce & { readonly part: string })[] = supports.flatMap((f) => { const on = f.pedestal ? pads.get(f.id) : undefined; if (!f.pedestal || !on || !ids.includes(on)) return []; ctx.deps.add(f.id); const high = (f.topZMm - f.pedestal.baseZMm) / FT, plan = f.pedestal.round ? (Math.PI * (f.size.x / FT) ** 2) / 4 : (f.size.x * f.size.y) / FT ** 2; return [{ part: on, ...local(f.position), up: -plan * (high * said.concretePcf - Math.min(high, said.soilDepthFt ?? 0) * (said.soilPcf ?? 0)) }]; });
    const weight = body.weight - stands.reduce((t, p) => t + p.up, 0), turn = (first.f.rotationDeg * Math.PI) / 180, axes = [{ x: Math.cos(turn), y: Math.sin(turn) }, { x: -Math.sin(turn), y: Math.cos(turn) }] as const;
    const own = s.footingStrength?.find((x) => x.footings.some((y) => ids.includes(y))), square = parts.length === 1 && !first.f.outline;
    const worst = new Worst();
    let contact: number | null = 1;
    for (const [w, pulls] of cases) {
      const way = w.lateral ? (w.lateral.sense === "asStated" ? 1 : -1) * w.lateral.k : 0;
      const push = parts.map((p) => {
        const r = w.lateral ? lateral?.foundations.find((x) => x.caseId === w.lateral?.caseId && x.id === p.id) : undefined;
        return { part: p.id, x: ((r?.shearX ?? 0) * way) / LB_N, y: ((r?.shearY ?? 0) * way) / LB_N, lever: (Math.max(p.f.topZMm, ...pulls.filter((q) => q.id === p.id).map((q) => q.z)) - bottom) / FT };
      });
      const h = { x: push.reduce((t, p) => t + p.x, 0), y: push.reduce((t, p) => t + p.y, 0) }, tip = { x: push.reduce((t, p) => t + p.x * p.lever, 0), y: push.reduce((t, p) => t + p.y * p.lever, 0) };
      const forces = [...pulls.map((p) => ({ part: p.id, ...local(p.at), up: p.up / LB_N })), ...stands.map((p) => ({ ...p, up: p.up * ctx.fd }))];
      const up = pulls.reduce((n, p) => n + Math.max(0, p.up), 0) / LB_N, down = ctx.fd * weight + pulls.reduce((n, p) => n + Math.max(0, -p.up), 0) / LB_N, left = down - up;
      if (down > 0) worst.put(made("held_down", "Held down", up, down, "lb", `statics, ${ctx.fd} of the footing's weight`), label, w.name);
      if (left <= 0) { contact = 0; continue; }
      const at = { x: (ctx.fd * body.weight * body.weightAt.x - forces.reduce((t, p) => t + p.up * p.x, 0) + tip.x) / left, y: (ctx.fd * body.weight * body.weightAt.y - forces.reduce((t, p) => t + p.up * p.y, 0) + tip.y) / left };
      const soil = bodySoil(body, left, at);
      // The load's distance from the middle against the way to the edge: 1 is on it.
      worst.put(soil ? made("stands", "Stands on its soil", soil.out, 1, "ratio", "rigid footing: the load stays over it") : missing("stands", "Stands on its soil", "rigid footing", "its pressure did not settle"), label, w.name);
      if (contact !== null) contact = soil ? Math.min(contact, soil.contact) : null;
      if (s.basis === "asd" && soil?.stands !== false) worst.put(soil && said.allowablePsf ? made("soil", "Soil pressure", soil.max, said.allowablePsf, "psf", `the stated allowable, ${said.source}`) : missing("soil", "Soil pressure", "rigid footing", soil ? "state the allowable bearing pressure" : "its pressure did not settle"), label, w.name);
      const slide = Math.hypot(h.x, h.y);
      if (slide > 0.5) worst.put(said.friction && said.slidingFactor ? made("sliding", "Sliding", slide * said.slidingFactor, said.friction * left, "lb", `stated friction, factor ${said.slidingFactor}`) : missing("sliding", "Sliding", "friction", "state the friction and the factor sliding must reach"), label, w.name);
      if (!soil?.stands) continue;
      if (own && square) for (const [i, d] of axes.entries()) {
        const wide = (i ? first.f.size.x : first.f.size.y) / FT, got = bodySections(body, soil, forces, d, ctx.fd, tip.x * d.x + tip.y * d.y), by_ = `statics of the rigid footing; the section's strength as stated, ${own.source}`;
        for (const [what, name, n, cap, unit] of [["hogging", "Its own bending, top pulled", got.hog, own.hogLbFt, "lb-ft"], ["sagging", "Its own bending, bottom pulled", got.sag, own.sagLbFt, "lb-ft"], ["footing_shear", "Its own shear", got.shear, own.shearLb, "lb"]] as const)
          worst.put(own.basis === s.basis ? { ...made(what, name, n / wide, cap, unit, `${by_}, a foot of width`) } : missing(what, name, by_, `its strength is stated as ${own.basis}, and this set is ${s.basis}`), label, w.name);
      }
      for (const j of mine) {
        const how = "statics of the joined body", side = reach(j.a, j), here = meetingPoint(shapes.find((x) => x.id === j.a)?.outline ?? [], shapes.find((x) => x.id === j.b)?.outline ?? []), name = `${frames.get(j.a)?.label || j.a} to ${frames.get(j.b)?.label || j.b}`;
        if (!here || j.basis !== s.basis) { worst.put(missing("joint", "The joint between them", how, here ? `its strength is stated as ${j.basis}, and this set is ${s.basis}` : "the two footings don't touch"), name, w.name); continue; }
        const got = jointForces(body, soil, side, forces, push, here, left, ctx.fd, Math.max(...parts.map((p) => p.thick)) / FT / 2);
        const bend = got.moment / j.momentLbFt, shear = got.shear / j.shearLb;
        worst.put(made("joint", bend >= shear ? "The joint between them, bent" : "The joint between them, sheared", Math.max(bend, shear), 1, "ratio", `${how}; its strength as stated, ${j.source}`), name, w.name);
      }
    }
    if (!own || !square) alone.push(square ? label : `${label} (${parts.length > 1 ? "joined" : "not a rectangle"}: not worked out here)`);
    const items = worst.list();
    out.push({ id, label, items, contact, status: together(items.map((i) => i.status)) });
  }
  if (!said && out.length) ctx.open.push(`Footings: ${out.length} pulled up, and no weight or soil values are stated to hold them.`);
  if (alone.length) ctx.open.push(`A footing's own bending as it gathers its weight to where it is pulled: ${alone.slice(0, 6).join(", ")}${alone.length > 6 ? ` and ${alone.length - 6} more` : ""} (footingStrength).`);
  if (out.length) ctx.notes.push(`Each footing is one rigid body${s.footingJoints?.length ? ", with those joined to it by a stated joint" : ""}: others it runs into, a slab and the soil at its side are not counted. A cut through it is taken across its whole width.`);
  if (said && s.basis === "strength" && out.length) ctx.open.push("Soil pressure under the footings: an allowable pressure is compared at allowable stress, not at strength level.");
  for (const x of out) { const bad = x.items.find((i) => i.status === "over"); if (bad) find({ code: "footing-short", severity: "warning", ids: [read.id, x.id], message: `${x.label}: ${bad.label.toLowerCase()} is not met, ${(bad.ratio ?? 0).toFixed(2)} of what it has (${bad.case}).` }); }
  return out;
}
/** A footing's plan outline, world mm. */
const outlineOf = (f: FrameFooting): readonly Vec2[] => { const [x, y] = [f.size.x / 2, f.size.y / 2]; return (f.outline ?? [{ x: -x, y: -y }, { x, y: -y }, { x, y }, { x: -x, y }]).map((p) => toWorld(p, f.position, f.rotationDeg)); };

/* ---------- walls: panels, bottom plates and their bolts ---------- */
/** Uplift along a wall, plf: each stud line's over the solid wall half way to the next one each side, and no further than `REACH`. Opening jambs are apart: ties take those round the opening (4.4.1.4). */
function perFoot(read: RoofUpliftRead, wall: string, kind: "wall_top" | "wall_base"): { readonly plf: number; readonly joint: UpliftJoint } | null {
  const w = read.wall(wall);
  if (!w) return null;
  const long = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y) || 1, all = read.joints.filter((j) => j.in === wall && j.kind === kind).map((j) => ({ j, at: ((j.at.x - w.a.x) * (w.b.x - w.a.x) + (j.at.y - w.a.y) * (w.b.y - w.a.y)) / long })).sort((a, b) => a.at - b.at);
  let most: { readonly plf: number; readonly joint: UpliftJoint } | null = null;
  all.forEach(({ j, at }, i) => {
    if (j.jamb || j.worst.net <= LEAST_N) return;
    const from = Math.max(at - REACH, i ? (at + (all[i - 1]?.at ?? 0)) / 2 : 0), to = Math.min(at + REACH, i + 1 < all.length ? (at + (all[i + 1]?.at ?? long)) / 2 : long), plf = j.worst.net / LB_N / (Math.max(to - from, IN) / FT);
    if (plf > (most?.plf ?? 0)) most = { plf, joint: j };
  });
  return most;
}
function wallsUp(ctx: Ctx): WallUplift[] {
  const { s, read, elements, find } = ctx, out: WallUplift[] = [], panels = new Map((s.sheathing ?? []).flatMap((x) => x.walls.map((w) => [w, x] as const))), plates = new Map((s.solePlates ?? []).flatMap((x) => x.walls.map((w) => [w, x] as const)));
  const lifted = new Set(read.joints.filter((j) => (j.kind === "wall_top" || j.kind === "wall_base") && j.worst.net > LEAST_N).map((j) => j.in)), code = panels.size ? codeRecordFor(elements, "sdpws", SDPWS_RULE, SDPWS_RULES) : null;
  if (code) for (const id of codeRecordIds(elements, "sdpws")) ctx.deps.add(id);
  if (code && !code.ok) find({ code: "sheathing-record", severity: "error", ids: [read.id], message: `${code.reason} The panels' uplift is not checked.` });
  for (const [what, of] of [["Sheathing", panels], ["A bottom plate", plates]] as const) for (const id of of.keys()) if (!read.wall(id)) find({ code: "wall-check-lost", severity: "error", ids: [read.id, id], message: `${what} is stated for ${id}, which is not a wall on the uplift's path.` });
  for (const id of lifted) {
    const wall = read.wall(id), sheet = panels.get(id), plate = plates.get(id), worst = new Worst(), holds: ("top" | "base")[] = [], label = wall?.label ?? id;
    const top = perFoot(read, id, "wall_top"), base = perFoot(read, id, "wall_base"), bases = read.joints.filter((j) => j.in === id && j.kind === "wall_base" && j.worst.net > LEAST_N);
    if (sheet && top) {
      const r = sheathingUplift(sheet, s.basis, plate), unmet = [...r.unmet], on = top.joint.label;
      if (sheet.base.to === "common_member") {
        const below = bases.find((j) => j.to.kind === "wall")?.to.id, less = (sheet.base.rows * 12) / sheet.base.spacingIn < (sheet.rows * 12) / sheet.rowSpacingIn - 1e-9;
        if (bases.length && (!below || !panels.has(below))) unmet.push("the panels of the wall below, on the same member, are not stated (SDPWS 2021 4.4.1.7)");
        if (less) unmet.push("fewer nails are in the member both stories' panels meet on than its nominal uplift is for (SDPWS 2021 4.4.1.7)");
      }
      if (sheet.base.to === "foundation" && bases.some((j) => j.to.kind !== "foundation")) unmet.push("its bottom plate is said to be bolted to a foundation, and it stands on something else");
      const bad = code && !code.ok ? "the project records no SDPWS 2021" : unmet.length ? unmet.join("; ") : null;
      worst.put(bad || r.plf === null ? missing("sheathing", "Panels carrying uplift with shear", r.how, bad ?? r.how) : made("sheathing", "Panels carrying uplift with shear", top.plf, r.plf, "plf", r.how), on, top.joint.worst.case);
      if (!bad) { holds.push("top"); if (sheet.base.to !== "connectors") holds.push("base"); }
    }
    if (bases.length && sheet?.base.to !== "common_member") {
      const how = "NDS 2018 3.8.2 gives no strength across the grain: a detail, not a stress", first = bases.reduce((a, b) => (b.worst.net > a.worst.net ? b : a));
      const issues = plate ? solePlateIssues(plate) : ["state what keeps it from bending across its grain (solePlates)"];
      if (issues.length) worst.put(missing("sole_plate", "Bottom plate across its grain", how, issues.join("; ")), first.label, first.worst.case);
      else worst.by.set("sole_plate", { what: "sole_plate", label: "Bottom plate across its grain", demand: 0, capacity: null, unit: "ratio", ratio: null, basis: `${how}; ${plate?.load === "past_plate" ? "the straps go past it" : "plate washers by SDPWS 2021 4.3.6.4.3"}, ${plate?.source ?? ""}`, status: "ok", on: first.label, case: first.worst.case });
      if (plate?.load === "through_plate") {
        // A jamb's pull is on one bolt, unless the panels' rule sends it by ties to the foundation.
        const b = plate.bolt, jamb = sheet ? null : bases.filter((j) => j.jamb).reduce<UpliftJoint | null>((a, j) => (!a || j.worst.net > a.worst.net ? j : a), null), even = base && b ? (base.plf * b.spacingIn) / 12 : 0, one = (jamb?.worst.net ?? 0) / LB_N, lb = Math.max(even, one), at = one > even && jamb ? jamb : base?.joint ?? first;
        const ways = "statics: the wall's uplift over one bolt's spacing, or a jamb's whole";
        worst.put(!b || b.basis !== s.basis ? missing("plate_bolt", "Bolts through the bottom plate", ways, b ? `their strength is stated as ${b.basis}, and this set is ${s.basis}` : "state the bolts and what one holds, pulled up") : made("plate_bolt", "Bolts through the bottom plate", lb, b.upLb, "lb", `${ways}; ${b.source}`), at.label, at.worst.case);
        const f = plate.fcPerp, wa = plate.washer, why = s.basis !== "asd" ? "it is checked at allowable stress only" : !f ? "state the plate's Fc-perp" : !wa || !b ? "state its washers and bolts" : null;
        worst.put(why || !f || !wa || !b ? missing("bearing", "Bearing under the washers", "NDS 2018 3.10.2", why ?? "") : upBearing(lb, { lengthIn: wa.lengthIn, widthIn: wa.widthIn, holeIn: b.diaIn + 1 / 16, /* A plate's last bolt is too near its end for Cb. */ endIn: 0, seats: 1, fcPerp: f.psi, factor: f.factor, kind: "washers" }), at.label, at.worst.case);
      }
    }
    const items = worst.list();
    if (!items.length) continue;
    const status = together(items.map((i) => i.status)), over = items.find((i) => i.status === "over");
    out.push({ id, label, items, holds, status });
    if (over) find({ code: "wall-over", severity: "warning", ids: [read.id, id], message: `${label}: ${over.label.toLowerCase()} ${over.label.startsWith("Bolts") ? "have" : "has"} ${(over.ratio ?? 0).toFixed(2)} of what ${over.label.startsWith("Bearing") ? "the wood" : "is stated"} can take, by ${over.case}.` });
  }
  return out;
}

/** Wood squeezed where a strap or washer holds it down, at the joints the engineer names. */
function seatsUp(ctx: Ctx): MemberUplift[] {
  const { s, read, find } = ctx, nds = ndsCodeOfRecord(ctx.elements);
  const stop = s.basis !== "asd" ? "it is checked at allowable stress only" : !nds.ok || nds.record.edition !== "2018" ? "the project records no NDS 2018" : null;
  return (s.bearing ?? []).map((b) => {
    const on = b.on, worst = new Worst();
    const mine = read.joints.filter((j) => ("walls" in on ? on.walls.includes(j.in) && j.kind === (on.end === "top" ? "wall_top" : "wall_base") && (on.jambs === undefined || on.jambs === j.jamb) : j.in === on.framing && ("posts" in on ? j.kind === (on.posts === "top" ? "post_top" : "post_base") : j.kind === "member_end" && (on.members === "all" || on.members.some((k) => { const m = j.id.split("/")[1] ?? ""; return m === k || (m.startsWith(k) && /^[-:]/.test(m.slice(k.length))); })))));
    if (!mine.length) find({ code: "seat-lost", severity: "error", ids: [read.id], message: `Seat ${b.id} names nothing on the uplift's path.` });
    const up = mine.filter((j) => j.worst.net > LEAST_N);
    for (const j of up) worst.put(stop ? missing("bearing", `Bearing under the ${b.kind}`, "NDS 2018 3.10.2", stop) : upBearing(j.worst.net / LB_N, b), j.label, j.worst.case);
    const items = worst.list(), over = items.find((i) => i.status === "over");
    if (over) find({ code: "seat-over", severity: "warning", ids: [read.id], message: `Seat ${b.id}: the wood under it at ${over.on} is at ${(over.ratio ?? 0).toFixed(2)} of its bearing (${over.case}).` });
    return { id: b.id, on: "walls" in on ? `${on.end} of ${on.walls.join(", ")}` : "posts" in on ? `post ${on.posts}s of ${on.framing}` : `member ends of ${on.framing}`, count: mine.length, turned: up.length, items, status: mine.length ? together(items.map((i) => i.status)) : "unresolved" };
  });
}

/* ---------- members bent and pulled the other way ---------- */
/** A member by its key, or by the name its pieces share: "RB1" for RB1-1p1 to RB1-2p3. */
const named = (n: SpanNode, name: string) => n.keys?.some((k) => k === name || (k.startsWith(name) && /^[-:]/.test(k.slice(name.length)))) ?? false;
const sectionText = (x: UpSection, u: UnitSystem) => `${x.plies > 1 ? `${x.plies} plies ` : ""}${fineLengthText(x.thicknessIn * IN, u)} x ${fineLengthText(x.depthIn * IN, u)}`;
/**
 * The members the uplift turns round, with the engineer's design values.
 * Every case counts here, components and cladding included: a rafter is a
 * component. A rafter's wind is square to it, over its sloped length; its
 * dead load is plumb.
 */
function membersUp(ctx: Ctx, chords: readonly ChordUplift[]): MemberUplift[] {
  const { s, read, elements, units, find } = ctx, out: MemberUplift[] = [], covered = new Set<string>();
  const nds = ndsCodeOfRecord(elements);
  for (const id of ndsCodeOfRecordIds(elements)) ctx.deps.add(id);
  const spans = read.nodes.filter((n): n is SpanNode => n.kind === "span");
  const stop = !s.members?.length ? null : s.basis !== "asd" ? "Members are checked at allowable stress: state this uplift as asd." : !nds.ok ? nds.reason : nds.record.edition !== "2018" ? `Members bent up are checked to NDS 2018, and the project records NDS ${nds.record.edition}.` : null;
  if (stop) find({ code: "members-refused", severity: "error", ids: [read.id], message: stop });
  const say = (m: UpliftMemberCheck) => ("walls" in m.on ? `${m.on.part.replace("_", " ")} of ${m.on.walls.join(", ")}` : "posts" in m.on ? `posts of ${m.on.framing}` : `${m.on.members === "all" ? (m.on.role ?? "member").replace("_", " ") + "s" : m.on.members.join(", ")} of ${m.on.framing}`);
  for (const m of s.members ?? []) {
    const on = m.on, worst = new Worst();
    let count = 0;
    const turned = new Set<string>();
    if (stop) { out.push({ id: m.id, on: say(m), count: 0, turned: 0, items: [], status: "unresolved" }); continue; }
    // Glued laminated: its other Fb, never the ordinary one. Glued laminated and composite: their volume factor, and no size factor.
    const glued = m.family === "scl" || m.family === "glulam", unfit = m.family === "glulam" && m.fbNeg === undefined ? "state Fbx- (fbNeg): uplift puts its top in tension, and its ordinary Fb is for the bottom" : glued && m.cv === undefined ? "state its volume factor (cv)" : glued && (m.cf !== undefined || m.cft !== undefined) ? "a glued member takes a volume factor, not a size factor: leave cf and cft out" : null;
    const vals = m.family === "glulam" ? { ...m, fb: m.fbNeg } : m, brace = m.bottomBraceFt === undefined ? undefined : m.bottomBraceFt * 12;
    const bent = (label: string, actions: ReturnType<typeof upActions>, spanIn: number, sec: UpSection, endLb: number, name: string) => {
      if (unfit) { worst.put(missing("bending_up", "Bending up", "NDS 2018 5 and 8", unfit), label, name); return; }
      for (const c of upBending(actions, spanIn, sec, vals, brace, m.deflection)) worst.put(c, label, name);
      if (sec.plies > 1 && endLb > 0) worst.put(upPlies(endLb, sec.plies, m.pliesLb), label, name);
    };
    const needSection = () => { worst.put(missing("section", "Section", "", "state its section"), say(m), ""); };
    if ("members" in on) {
      const set = elements[on.framing], mine = spans.filter((n) => n.setId === on.framing && (!on.role || n.role === on.role) && (on.members === "all" || on.members.some((k) => named(n, k))));
      const roof = set && isRoofFraming(set) ? roofFramingOf(elements, set, units) : null, floor = set && isFloorFraming(set) ? floorFramingOf(elements, set, units) : null;
      const lost = on.members === "all" ? [] : on.members.filter((k) => !mine.some((n) => named(n, k)));
      if (!mine.length || lost.length) find({ code: "member-check-lost", severity: "error", ids: [read.id, on.framing], message: `Member check ${m.id}: ${lost.length ? lost.slice(0, 4).join(", ") : "nothing"} on ${on.framing}'s path, so ${lost.length ? "it is" : "nothing is"} not checked.` });
      for (const n of mine) {
        count += 1;
        covered.add(n.id);
        const r = roof?.members.find((x) => x.id === n.id), fl = floor?.members.find((x) => x.id === n.id), plies = n.keys?.length ?? 1, size = r?.size ?? fl?.size ?? "";
        const depth = r ? r.depthMm : fl ? fl.z1 - fl.z0 : null;
        const sec: UpSection | null = m.section ?? (/^\d+x\d+$/.test(size) && depth && n.widthMm ? { thicknessIn: n.widthMm / plies / IN, depthIn: depth / IN, plies } : null);
        for (const c of read.solved) {
          const got = c.result.spans.find((x) => x.id === n.id), loaded = c.spans.find((x) => x.id === n.id);
          if (!got || !loaded) continue;
          const cos = 1 / Math.hypot(1, r?.slope ?? 0), { actions: a, lengthIn } = upSpanOf(ctx, loaded, got, cos);
          if (!a) { turned.add(n.id); worst.put(missing("bending_up", "Bending up", "statics", "its supports can't be worked out as a continuous member's"), n.label, c.name); continue; }
          if (a.moment <= 0 && a.overhangMoment <= 0) continue;
          turned.add(n.id);
          const endLb = Math.max(ctx.net(got.reactionA), ctx.net(got.reactionB), ...got.between.map((x) => ctx.net(x.reaction))) / LB_N;
          if (m.family === "i_joist") { for (const k of upJoist(a, endLb, lengthIn, m.reversed, brace, m.deflection)) worst.put(k, n.label, c.name); continue; }
          // Not a sawn size, and nobody says what it is: steel, or an engineered product.
          if (size && !/^\d+x\d+$/.test(size) && !m.family) { worst.put(missing("section", "Section", "", `it is ${size}: state its family. Steel is not checked here`), n.label, c.name); continue; }
          if (!sec) { needSection(); continue; }
          bent(`${n.label}, ${sectionText(sec, units)}`, a, lengthIn, sec, endLb, c.name);
        }
      }
    } else if ("posts" in on) {
      const mine = read.joints.filter((j) => j.kind === "post_top" && j.in === on.framing && (on.posts === "all" || on.posts.some((p) => j.id === `${on.framing}/${p}/top`)));
      if (!mine.length) find({ code: "member-check-lost", severity: "error", ids: [read.id, on.framing], message: `Member check ${m.id}: no such post of ${on.framing} is on the uplift's path.` });
      for (const j of mine) {
        count += 1; covered.add(j.id);
        if (j.worst.net <= LEAST_N) continue;
        turned.add(j.id);
        if (!m.section) { needSection(); continue; }
        for (const c of upTension(j.worst.net / LB_N, 1, m.section, m, 0, m.holeIn)) worst.put(c, j.label, j.worst.case);
      }
    } else if (m.family === "i_joist" && on.part !== "headers") worst.put(missing("section", "Section", "NDS 2018 7", "an I-joist is not a stud, post or plate"), say(m), "");
    else if (on.part === "chords") for (const id of on.walls) {
      covered.add(`${id}|chords`);
      const mine = chords.filter((c) => c.wallId === id);
      if (!mine.length) find({ code: "member-check-lost", severity: "error", ids: [read.id, id], message: `Member check ${m.id}: no shear wall chord of ${id} is on the uplift's path.` });
      for (const c of mine) {
        count += 1;
        if (c.worst.net <= LEAST_N) continue;
        turned.add(c.chord);
        if (!m.section) { needSection(); continue; }
        for (const k of upTension(c.worst.net / LB_N, 1, m.section, m, 0, m.holeIn)) worst.put(k, c.chord, c.worst.name);
      }
    }
    else for (const id of on.walls) {
      covered.add(`${id}|${on.part}`);
      const wall = read.wall(id);
      if (!wall) { find({ code: "member-check-lost", severity: "error", ids: [read.id, id], message: `Member check ${m.id}: ${id} is not a wall on the uplift's path.` }); continue; }
      if (on.part === "headers") for (const c of read.solved) for (const h of c.result.walls.find((x) => x.id === id)?.headers ?? []) {
        const a = upActions({ lengthIn: h.spanMm / IN, pli: 0, points: h.pointLoads.map((p) => ({ atIn: p.station / IN, lb: ctx.net(p.load) / LB_N })) });
        if (c === read.solved[0]) count += 1;
        if (a.moment <= 0) continue;
        turned.add(h.openingId);
        if (m.family === "i_joist") { for (const k of upJoist(a, Math.max(ctx.net(h.reactions[0]), ctx.net(h.reactions[1])) / LB_N, h.spanMm / IN, m.reversed, brace, m.deflection)) worst.put(k, h.label, c.name); continue; }
        if (!m.section) { needSection(); continue; }
        bent(`${h.label}, ${sectionText(m.section, units)}`, a, h.spanMm / IN, m.section, Math.max(ctx.net(h.reactions[0]), ctx.net(h.reactions[1])) / LB_N, c.name);
      }
      else for (const j of read.joints.filter((x) => x.in === id && x.kind === "wall_top" && (on.part === "top_plate" ? !x.jamb : x.jamb === (on.part === "jambs")))) {
        count += 1;
        if (j.worst.net <= LEAST_N) continue;
        turned.add(j.id);
        if (!m.section) { needSection(); continue; }
        const lb = j.worst.net / LB_N;
        if (on.part === "top_plate") { if (m.studSpacingIn) for (const c of upPlate(lb, m.studSpacingIn, m.section, m)) worst.put(c, j.label, j.worst.case); else worst.put(missing("plate_bending", "Plate bent between studs", "NDS 2018 3.3", "state the studs' spacing"), j.label, j.worst.case); continue; }
        const face = ((m.facePsf ?? 0) * ctx.fw * (m.studSpacingIn ?? 0)) / 144;
        if (m.facePsf && !m.studSpacingIn) worst.put(missing("tension_and_bending", "Tension with bending", "NDS 2018 3.9.1", "state the width of wall each stud holds (studSpacingIn)"), j.label, j.worst.case);
        for (const c of upTension(lb, (wall.topZ - wall.baseZ) / IN, m.section, m, face, m.holeIn)) worst.put(c, j.label, j.worst.case);
      }
      if (/studs|jambs/.test(on.part) && m.facePsf === undefined) ctx.open.push(`Wind on the face of ${id}'s ${on.part} with their tension: none is stated.`);
    }
    const items = worst.list();
    out.push({ id: m.id, on: say(m), count, turned: turned.size, items, status: together(items.map((i) => i.status)) });
    const bad = items.filter((i) => i.status === "over").sort((a, b) => (b.ratio ?? 0) - (a.ratio ?? 0))[0];
    if (bad) find({ code: "member-over", severity: "warning", ids: [read.id, ...("walls" in on ? on.walls : [on.framing])], message: `Member check ${m.id}: ${bad.label.toLowerCase()} is ${(bad.ratio ?? 0).toFixed(2)} of what ${bad.on} can take, pulled up by ${bad.case}.` });
  }
  // What bends or is pulled up and nobody asked about.
  const left = new Map<string, number>(), add = (k: string) => left.set(k, (left.get(k) ?? 0) + 1);
  for (const n of spans) if (!covered.has(n.id) && read.solved.some((c) => { const g = c.result.spans.find((x) => x.id === n.id), on = c.spans.find((x) => x.id === n.id); if (!g || !on) return false; const a = upSpanOf(ctx, on, g, 1).actions; return !a || a.moment > 12 || (a.continuous && a.overhangMoment > 12); })) add(`members of ${n.setId} bent up`);
  for (const c of read.solved) for (const w of c.result.walls) for (const h of w.headers) if (!covered.has(`${w.id}|headers`) && Math.max(ctx.net(h.reactions[0]), ctx.net(h.reactions[1])) > LEAST_N && !covered.has(h.openingId)) { covered.add(h.openingId); add(`headers in ${w.id} bent up`); }
  for (const j of read.joints) if (j.worst.net > LEAST_N) {
    if (j.kind === "wall_top" && !covered.has(`${j.in}|${j.jamb ? "jambs" : "studs"}`)) add(`${j.jamb ? "jambs" : "stud lines"} of ${j.in} pulled up`);
    if (j.kind === "wall_top" && !j.jamb && !covered.has(`${j.in}|top_plate`)) add(`places on the top plate of ${j.in} pulled up`);
    if (j.kind === "post_top" && !covered.has(j.id)) add(`posts of ${j.in} pulled up`);
  }
  for (const c of chords) if (c.worst.net > LEAST_N && !covered.has(`${c.wallId}|chords`)) add(`chord posts of ${c.wallId} pulled up`);
  for (const [what, n] of left) ctx.open.push(`${n} ${what}, with no member check.`);
  return out;
}

/** One member's load in one case, square to it, and what it does to it; null where a continuous member's supports can't be solved. */
function upSpanOf(ctx: Ctx, n: SpanNode, got: SpanResult, cos: number): { readonly lengthIn: number; readonly actions: UpActions | null } {
  const plan = got.spanMm, along = (mm: number) => mm / cos / IN, square = (l: CaseForces, long: number) => (((ctx.fw * l[W] + l[N] - ctx.fd * l[D] * cos * cos) / long) / LB_N) * IN;
  const points = got.pointLoads.map((p) => ({ atIn: along(p.station), lb: (ctx.net(p.load) * cos) / LB_N }));
  if (n.continuous) {
    const stops = [0, ...n.continuous.between.map((b) => b.station), plan];
    // Between two supports the longest is what its bracing is measured by. Its deflection is checked bay by bay.
    return { lengthIn: along(Math.max(...stops.slice(1).map((x, i) => x - (stops[i] ?? 0)))), actions: upContinuous({ supportsIn: stops.map(along), lines: n.continuous.pieces.map((p) => ({ fromIn: along(p.from), toIn: along(p.to), pli: square(p.load, p.to - p.from) })), points }) };
  }
  const from = Math.min(0, ...(n.ownPieces ?? []).map((p) => p.from)), to = Math.max(from, ...(n.ownPieces ?? []).map((p) => p.to)), loaded = Math.max(plan, to - from);
  return { lengthIn: along(plan), actions: upActions({ lengthIn: along(plan), pli: square(got.applied, loaded), overhangIn: along(-from), points }) };
}

/** The combined forces a connector set checks a chord for, when this set works with its lateral system. */
export function chordUpliftOf(elements: Elements, el: BimElement | undefined, lateralId: string, units: UnitSystem = "imperial"): readonly ChordUplift[] | null {
  const r = el ? upliftChecksOf(elements, el, units) : null;
  return r?.lateral?.id === lateralId ? r.chords : null;
}
