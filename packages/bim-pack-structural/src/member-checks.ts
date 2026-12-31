import { extendChain, PLATE_REACH_MM, sameStructureAs } from "./support-chain";
import { elementsOfKind, fineLengthText, hasBeamEndCuts, isAnalyticalStandIn, lengthText, memberSectionOutline, organizationOf, phaseCoversOverlap, unitSystemOf, wallBaseAtMm, wallSpan, type UnitSystem } from "@permitzip/bim-kernel";
import type { BimElement, Wall } from "@permitzip/bim-kernel/types";
import { infer, nearly, reaches, reachTo, WALL_LAP_MM, type AnalyticalSupport, type Reach } from "./analytical";
import { aabbOfPoints, aabbOverlap, deepestOverlap, distance, effectiveRuleParams, elementPlacementOf, elementShape, elementTypeReadIssue, elementTypeValue, engagedInterval, fitInStudSpace, frameBox, framePoint, frameStations, growAabb, memberFrame, penetration, piecesTouch, solidInWallOpening, stationRange, studOverrunWords, type BodyRecord, type Convex, type MemberAxis, type MemberFrame, type MemberRanges, type MissedWallOpening, type RuleContext, type RuleDef, type StudOverrun } from "@permitzip/bim-pack/runtime";
import { memberSectionOf, type FrameSupportColumn } from "./frame";
import { isPrecastSection } from "./sections";
import { beamEndColumn, beamEndColumnFit, beamEndSupports, conflictingPlateStuds, BEARING_SLACK_MM, type ColumnFit } from "./load-path";
import { beamSeatShapeOf, DEFAULT_POST_SEAT_TOLERANCES, hasResolvedBeamDimensions, isEligiblePostCarrierBeam, meetsBeamTop, postContactPiecesOf, seatTouchesSimpleSpan, type BeamTopShape } from "./post-seat";
import { endPieces, supportsThroughParts } from "./part-support";
import { memberMaterial, type MemberMaterial } from "./member-material";
import { openingsOf } from "./wood-framing/wall-framing-from-model";
import { plateOf, plateSupportAt, WIDE_SPACING_MM, type PlateBody, type PlateSupport } from "./plate-support";

/**
 * Structure against structure (#1226): the coordination check's clash rules
 * start only from services, so two members overlapping were never reported,
 * and nothing measured how far a beam end sits on what carries it.
 *
 * - `struct.member_clash`: beams, columns and walls whose solids overlap
 *   deeper than the clash tolerance away from a joint, and a beam that rises
 *   above the top of a slab it crosses.
 * - `struct.bearing_length`: each precast beam end (and a steel end said to
 *   be seated) on a support (the support's
 *   solid directly under the member's bottom face, within a seat gap for a
 *   bearing pad), measured along the member and compared with the larger of
 *   the clear span / 180 and 3 in. (ACI 318-19 §16.2.6.2 and Table 16.2.6.2:
 *   minimum bearing for beams and stemmed members such as double tees); and a
 *   beam end apart from the column at it, or from one tied to its level.
 * - `struct.beam_end_unsupported`: a beam end with no verified support (no seat,
 *   no member it frames into, no column under it). A warning under its own
 *   id, never the bearing rule's: the end may be a cantilever, and a person
 *   who accepts that warning must not also hide a later short seat there.
 * - `struct.steel_connectivity`: a steel beam end is not a seat. Its analytical
 *   line must reach a support's centerline (`analytical.ts`), or its solid must
 *   meet one through framing parts (`part-support.ts`); this reports one
 *   that nearly does, one with rival supports, and a material conflict. A steel
 *   end with no support near it is `struct.beam_end_unsupported`'s, so each end
 *   has one finding.
 *   The three rules read one measurement per beam per check run, made with
 *   struct.bearing_length's seat settings and struct.steel_connectivity's
 *   tolerance.
 *
 * Members whose phases never overlap (an existing wall demolished in the
 * phase that builds the new framing) never clash: the kernel's
 * `phasesCoexist`, the same test the services' clash rules use.
 *
 * Joints are read from geometry, never from names. An overlap is a joint when
 * it reaches one end of either member along that member's axis: a beam seated
 * on or framed into a column, beam, ledge or wall; a column standing on a
 * beam or carrying one over its top; a wall ending in a column; a continuous
 * beam over a column or wall. A beam embedded in a slab from below (a slab
 * cast over or resting on its beams) and a column or wall passing through a
 * slab are not clashes. Nor is a beam or column whose solid, inside the
 * wall's thickness, lies wholly in an opening nothing fills in that wall (a
 * girder through a beam pocket, a column standing in one): the services'
 * clash rules read the same `solidInWallOpening`. One that clips the
 * pocket's rim still clashes, and the finding says the opening is too small
 * or off-centre. Nor is a post, header or other member that stands wholly in
 * the studs of a wall that states its layers (`fitInStudSpace`, the services'
 * rules again); one too deep for them clashes, and the finding says into which
 * layer. The seat a beam end finds on the wall below a pocket's sill
 * is unchanged: the bearing rules read the wall's solid. The measuring (`memberFrame`, `engagedInterval`) is
 * trade-neutral lint geometry; which engagement is a joint and what seat is
 * enough is this add-on's policy, in typed rule parameters.
 */

export const MEMBER_CLASH_RULE_ID = "struct.member_clash";
export const BEARING_LENGTH_RULE_ID = "struct.bearing_length";
export const BEAM_END_UNSUPPORTED_RULE_ID = "struct.beam_end_unsupported";
export const STEEL_CONNECTIVITY_RULE_ID = "struct.steel_connectivity";

/** Explicit statements about a beam end or member; instance or type values. */
export const END_CONDITION_KEYS = { start: "struct.end_condition_start", end: "struct.end_condition_end" } as const;
/** The explicit support for a beam end: the value the gravity load path reads too (`STRUCT_KEYS.startSupport`, `endSupport`). */
export const END_LINK_KEYS = { start: "struct.start_support", end: "struct.end_support" } as const;
export { SEPARATION_GROUP_KEY } from "./support-chain";

const MM_PER_IN = 25.4;
const MM_PER_FT = 304.8;
/** Overlap below this is contact, not engagement (numerical noise on touching faces). */
const EPS_MM = 0.05;
/** A probe stops this short of a member's end face, so a face that only butts the end is not read as a seat. */
const END_INSET_MM = 1;
/** A support this close along or above an end that misses it is named; an explicit link reaches this far too. */
const NEAR_MM = 24 * MM_PER_IN;
/** A line passing this far beside a support was still probably meant for it. */
const NEAR_BESIDE_MM = 12 * MM_PER_IN;
const MAX_TOLERANCE_IN = 24;

type MemberKind = "beam" | "column" | "wall" | "slab";

interface Member {
  readonly id: string;
  readonly kind: MemberKind;
  readonly body: BodyRecord;
  readonly pieces: readonly Convex[];
  /** Null for a slab: a plate, not a member with ends. */
  readonly frame: MemberFrame | null;
  /** The axes whose ends are joints: along a beam or column; along a wall and up it. */
  readonly endAxes: readonly MemberAxis[];
  /** The wall itself, whose top can slope or step along it. */
  readonly wall?: Wall;
  /** A wall as it would stand without its recesses. Ends are judged against this: what a recess opens beside a member makes no joint of it. */
  readonly uncut?: Pick<Member, "pieces" | "frame">;
}

const ft = (mm: number) => Math.round((mm / MM_PER_FT) * 10) / 10;

/** A member by its mark when it has one (DT-2, IT-1), else as the lint names it. */
export function nameOf(ctx: RuleContext, id: string): string {
  const el = ctx.model.elements[id] as { readonly values?: Readonly<Record<string, unknown>> } | undefined;
  const mark = el?.values?.["mark"];
  return typeof mark === "string" && mark.trim() ? mark.trim() : ctx.name(id);
}
const clip = (s: string, n = 160) => (s.length <= n ? s : `${s.slice(0, n - 1)}…`);

function memberKind(el: BimElement | undefined): MemberKind | null {
  return el?.kind === "beam" || el?.kind === "column" || el?.kind === "wall" || el?.kind === "slab" ? el.kind : null;
}

/** The member a structural element is, read once per check run. */
function memberOf(ctx: RuleContext, id: string): Member | null {
  const cache = ctx.once("struct.members", () => new Map<string, Member | null>());
  if (cache.has(id)) return cache.get(id) ?? null;
  const el = ctx.model.elements[id];
  const kind = memberKind(el);
  // A linked wall or slab copied for analysis provides no physical obstacle or beam seat.
  const body = kind && !isAnalyticalStandIn(el) ? ctx.body(id) : undefined;
  let member: Member | null = null;
  if (el && kind && body) {
    const pieces = body.pieces();
    let frame: MemberFrame | null = null;
    let endAxes: readonly MemberAxis[] = [0];
    if (el.kind === "beam") {
      const p = el.placement?.kind === "line" ? el.placement : null;
      const rise = p ? p.endOffsetMm - p.startOffsetMm : 0;
      frame = memberFrame(pieces, { x: el.end.x - el.start.x, y: el.end.y - el.start.y, z: rise }, undefined, (p?.rollDeg ?? 0) % 360 !== 0 ? "rolled" : "plumb");
    } else if (el.kind === "column") {
      const deg = el.placement?.kind === "point" ? (el.placement.rotationDeg ?? 0) : 0;
      const r = (deg * Math.PI) / 180;
      frame = memberFrame(pieces, { x: 0, y: 0, z: 1 }, { x: Math.cos(r), y: Math.sin(r), z: 0 });
    } else if (el.kind === "wall") {
      frame = memberFrame(pieces, { x: el.end.x - el.start.x, y: el.end.y - el.start.y, z: 0 });
      endAxes = [0, 2];
    }
    if (pieces.length > 0 && (frame || kind === "slab")) member = { id, kind, body, pieces, frame, endAxes, ...(el.kind === "wall" ? { wall: el, ...uncutWall(ctx, el, body) } : {}) };
  }
  cache.set(id, member);
  return member;
}

function uncutWall(ctx: RuleContext, wall: Wall, body: BodyRecord): Pick<Member, "uncut"> {
  if (!wall.cuts) return {};
  const { cuts: _recesses, ...whole } = wall;
  const shape = elementShape(ctx.model.elements, whole, () => 0);
  if (!shape) return {};
  // A recess leaves the wall's box as it is, so the two boxes say how high the wall's level is.
  const lift = body.box.min.z - shape.box.min.z;
  const pieces = shape.pieces().map((piece) => ({ ...piece, points: piece.points.map((q) => ({ ...q, z: q.z + lift })) }));
  return { uncut: { pieces, frame: memberFrame(pieces, { x: wall.end.x - wall.start.x, y: wall.end.y - wall.start.y, z: 0 }) } };
}

/** Bodies whose height is assumed from different level names can't be compared. */
const comparable = (a: BodyRecord, b: BodyRecord) => a.layer === null || b.layer === null || a.layer === b.layer;

function deepest(a: readonly Convex[], b: readonly Convex[]): number {
  let best = -Infinity;
  for (const p of a) {
    const s = deepestOverlap(p, b);
    if (s > best) best = s;
  }
  return best;
}

/** A wall's own base and top where `other` meets it, on its frame's height axis: under a sloped roof, or past a step, its top is lower than its highest point. */
function heightsWhere(f: MemberFrame, wall: Wall, other: Member): readonly [number, number] {
  const [floor, ceiling] = f.ranges[2];
  const whole = wallSpan(wall);
  const [from, to] = stationRange(f, 0, other.pieces);
  const s0 = Math.max(from, f.ranges[0][0]) + END_INSET_MM, s1 = Math.min(to, f.ranges[0][1]) - END_INSET_MM;
  let base = floor, top = ceiling;
  for (const s of [s0, (s0 + s1) / 2, s1]) {
    const here = wallSpan(wall, framePoint(f, s, 0, 0));
    base = Math.max(base, floor + here.base - whole.base);
    top = Math.min(top, floor + here.top - whole.base);
  }
  return top > base ? [base, top] : [floor, ceiling];
}

/** True when the overlap with `other` reaches exactly one end of `m` along one of its end axes: a joint at that end. */
function jointAtEnd(m: Member, other: Member, endZoneMm: number): boolean {
  if (!m.frame) return false;
  for (const axis of m.endAxes) {
    const [lo, hi] = axis === 2 && m.wall ? heightsWhere(m.frame, m.wall, other) : m.frame.ranges[axis];
    // The other solid can only reach an end it comes near.
    const [olo, ohi] = stationRange(m.frame, axis, other.pieces);
    if (olo > lo + endZoneMm && ohi < hi - endZoneMm) continue;
    // Two separating-axis tests, not the whole interval: does the overlap reach into each end's zone?
    const zone = Math.max(endZoneMm, EPS_MM);
    const atLo = olo <= lo + endZoneMm && deepestOverlap(frameBox(m.frame, withRange(m.frame.ranges, axis, lo, lo + zone)), other.pieces) > EPS_MM;
    const atHi = ohi >= hi - endZoneMm && deepestOverlap(frameBox(m.frame, withRange(m.frame.ranges, axis, hi - zone, hi)), other.pieces) > EPS_MM;
    if (atLo !== atHi) return true;
  }
  return false;
}

/** The slab's pieces lifted to start `liftMm` above its top: what a beam must not reach into. */
function aboveSlab(slab: Member, liftMm: number): Convex[] {
  const top = slab.body.box.max.z;
  return slab.pieces.map((piece) => ({
    ...piece,
    points: piece.points.map((q) => ({ x: q.x, y: q.y, z: q.z >= top - 1e-6 ? top + 100_000 : top + liftMm })),
  }));
}

type PairVerdict =
  /** `missed`: the wall opening the member crosses the wall at but does not fit. `studs`: the member stands in the wall's studs but does not fit them. */
  | { readonly kind: "through"; readonly depthMm: number; readonly missed?: MissedWallOpening; readonly studs?: { readonly memberId: string; readonly wallId: string; readonly over: StudOverrun } }
  | { readonly kind: "above_slab"; readonly beamId: string; readonly slabId: string; readonly riseMm: number }
  | null;

/** Whether two members clash, measured once per pair per check run, the same from either side. */
function pairVerdict(ctx: RuleContext, a: Member, b: Member, tolMm: number, endZoneMm: number, checkSlabs: boolean): PairVerdict {
  const cache = ctx.once("struct.member_pairs", () => new Map<string, PairVerdict>());
  const key = a.id < b.id ? `${a.id}|${b.id}` : `${b.id}|${a.id}`;
  if (cache.has(key)) return cache.get(key) ?? null;
  const verdict = measurePair(ctx, a, b, tolMm, endZoneMm, checkSlabs);
  cache.set(key, verdict);
  return verdict;
}

function measurePair(ctx: RuleContext, a: Member, b: Member, tolMm: number, endZoneMm: number, checkSlabs: boolean): PairVerdict {
  if (a.kind === "wall" && b.kind === "wall") return null; // wall junction rules own these
  if (a.kind === "slab" || b.kind === "slab") {
    const [beam, slab] = a.kind === "slab" ? [b, a] : [a, b];
    // A column or wall through a slab, and slab against slab, are not member clashes.
    if (!checkSlabs || beam.kind !== "beam" || slab.kind !== "slab") return null;
    if (deepest(beam.pieces, slab.pieces) <= tolMm) return null;
    // Embedded from below is a slab resting on or cast over its beam. Rising through the top is not.
    if (deepest(beam.pieces, aboveSlab(slab, tolMm)) <= EPS_MM) return null;
    return { kind: "above_slab", beamId: beam.id, slabId: slab.id, riseMm: beam.body.box.max.z - slab.body.box.max.z };
  }
  const depthMm = deepest(a.pieces, b.pieces);
  if (depthMm <= tolMm) return null;
  const [wholeA, wholeB] = [{ ...a, ...a.uncut }, { ...b, ...b.uncut }];
  if (jointAtEnd(wholeA, wholeB, endZoneMm) || jointAtEnd(wholeB, wholeA, endZoneMm)) return null;
  if (a.kind !== "wall" && b.kind !== "wall") return { kind: "through", depthMm };
  // A beam or column through an opening nothing fills (a beam pocket) never meets the wall's material.
  const [wall, member] = a.kind === "wall" ? [a, b] : [b, a];
  const wallEl = ctx.model.elements[wall.id];
  const memberEl = ctx.model.elements[member.id];
  const opening = wallEl?.kind === "wall" && memberEl ? solidInWallOpening(ctx.model, member.pieces, wallEl, wall.body.box, memberEl) : null;
  if (opening) return "fit" in opening ? null : { kind: "through", depthMm, missed: opening.missed };
  const inStuds = wallEl?.kind === "wall" && memberEl ? fitInStudSpace(ctx.model, memberEl, member.pieces, wallEl, wall.body.box) : null;
  if (!inStuds || "leaves" in inStuds) return { kind: "through", depthMm };
  return "fits" in inStuds ? null : { kind: "through", depthMm, studs: { memberId: member.id, wallId: wall.id, over: inStuds.over } };
}

/** A short length as a detailer says it (3", 3.875", 76 mm), to a sixteenth of an inch or a millimetre (`up` for a requirement); feet and inches past a foot. */
function depthText(mm: number, units: UnitSystem, round: "nearest" | "up" = "nearest"): string {
  if (mm >= MM_PER_FT) return lengthText(mm, units, { round });
  const step = units === "imperial" ? MM_PER_IN / 16 : 1;
  const n = mm / step;
  return fineLengthText((round === "up" ? Math.ceil(n - 1e-6) : Math.round(n)) * step, units);
}

function markerOf(a: BodyRecord, b: BodyRecord): { x: number; y: number; z: number } {
  const mid = (lo0: number, hi0: number, lo1: number, hi1: number) => (Math.max(lo0, lo1) + Math.min(hi0, hi1)) / 2;
  return { x: mid(a.box.min.x, a.box.max.x, b.box.min.x, b.box.max.x), y: mid(a.box.min.y, a.box.max.y, b.box.min.y, b.box.max.y), z: mid(a.box.min.z, a.box.max.z, b.box.min.z, b.box.max.z) };
}

const numberParam = (ctx: RuleContext, key: string, fallback: number): number => {
  const v = ctx.params[key];
  return typeof v === "number" && Number.isFinite(v) ? v : fallback;
};
const boolParam = (ctx: RuleContext, key: string, fallback: boolean): boolean => {
  const v = ctx.params[key];
  return typeof v === "boolean" ? v : fallback;
};

function runMemberClash(ctx: RuleContext, el: BimElement): void {
  if (el.kind !== "beam" && el.kind !== "column") return;
  const me = memberOf(ctx, el.id);
  if (!me) return;
  const tolMm = ctx.config.tolerance_in * MM_PER_IN;
  const endZoneMm = numberParam(ctx, "end_zone_in", 1) * MM_PER_IN;
  const checkSlabs = boolParam(ctx, "check_slabs", true);
  const units = unitSystemOf(ctx.model);
  for (const near of ctx.obstaclesNear(me.body.box)) {
    const otherId = near.elementId;
    if (!otherId || otherId === el.id || !comparable(me.body, near)) continue;
    const other = memberOf(ctx, otherId);
    // Joined by design, or never standing together (one demolished before the other is built).
    if (!other || ctx.joined(el.id, otherId) || !ctx.coexists(el.id, otherId)) continue;
    const verdict = pairVerdict(ctx, me, other, tolMm, endZoneMm, checkSlabs);
    if (!verdict) continue;
    const c = markerOf(me.body, other.body);
    const at = { level: ctx.levelNameOf(el), x_ft: ft(c.x), y_ft: ft(c.y), z_ft: ft(c.z) };
    if (verdict.kind === "above_slab") {
      const beam = nameOf(ctx, verdict.beamId);
      const rise = depthText(verdict.riseMm, units);
      ctx.emit({
        rule: MEMBER_CLASH_RULE_ID, severity: "error", elementIds: [verdict.beamId, verdict.slabId], at,
        message: clip(`${beam} rises ${rise} above the top of ${nameOf(ctx, verdict.slabId)}`),
        fix: { tool: "bim_run_script", hint: clip(`lower ${beam} by at least ${lengthText(verdict.riseMm, units, { round: "up" })}, or set the slab on top of it`, 120) },
      });
      continue;
    }
    // Worded the same from either side, so the finding is one finding.
    const [first, second] = el.id < otherId ? [el.id, otherId] : [otherId, el.id];
    const depth = depthText(verdict.depthMm, units);
    if (verdict.missed) {
      const missed = openingMiss(ctx, verdict.missed, el.id, units);
      ctx.emit({
        rule: MEMBER_CLASH_RULE_ID, severity: "error", elementIds: [first, second], at,
        message: clip(`${nameOf(ctx, first)} and ${nameOf(ctx, second)} overlap ${depth}: ${missed.why}`),
        fix: { tool: "bim_run_script", hint: clip(missed.hint, 120) },
      });
      continue;
    }
    if (verdict.studs) {
      const { message, hint } = studOverrunWords(verdict.studs.over, nameOf(ctx, verdict.studs.memberId), nameOf(ctx, verdict.studs.wallId), units);
      ctx.emit({ rule: MEMBER_CLASH_RULE_ID, severity: "error", elementIds: [first, second], at, message: clip(message), fix: { tool: "bim_run_script", hint: clip(hint, 120) } });
      continue;
    }
    ctx.emit({
      rule: MEMBER_CLASH_RULE_ID, severity: "error", elementIds: [first, second], at,
      message: clip(`${nameOf(ctx, first)} and ${nameOf(ctx, second)} overlap ${depth}, away from either one's end: not a joint`),
      fix: { tool: "bim_run_script", hint: clip(`move one by at least ${lengthText(verdict.depthMm + tolMm, units, { round: "up" })}, or end it at the other (a seat or a framed end)`, 120) },
    });
  }
}

/** Why a member through a wall misses the opening there, and how to fix it: the services' clash wording for the same miss. */
function openingMiss(ctx: RuleContext, missed: MissedWallOpening, memberId: string, units: UnitSystem): { readonly why: string; readonly hint: string } {
  const opening = nameOf(ctx, missed.void.elementId);
  const member = nameOf(ctx, memberId);
  const len = (mm: number) => lengthText(mm, units, { round: "up" });
  if (missed.profileMismatch) {
    return { why: `${opening} does not clear ${member}'s section even when centred`, hint: `reshape ${opening} to clear the whole section of ${member}` };
  }
  if (missed.tooSmall) {
    const size = `${len(missed.needs.width)} x ${len(missed.needs.height)}`;
    return { why: `${opening} is too small for ${member} (needs ${size} clear)`, hint: `enlarge ${opening} to at least ${size}, centred on ${member}` };
  }
  // Name only the direction it misses in: a pocket cut full height is never off in height.
  const xs = missed.void.profile.map((p) => p.x), ys = missed.void.profile.map((p) => p.y);
  const spare = { along: (Math.max(...xs) - Math.min(...xs) - missed.needs.width) / 2, up: (Math.max(...ys) - Math.min(...ys) - missed.needs.height) / 2 };
  const off = [
    ...(Math.abs(missed.off.along) > spare.along ? [`${depthText(Math.abs(missed.off.along), units)} along the wall`] : []),
    ...(Math.abs(missed.off.up) > spare.up ? [`${depthText(Math.abs(missed.off.up), units)} in height`] : []),
  ];
  const offBy = off.length ? off.join(" and ") : depthText(Math.hypot(missed.off.along, missed.off.up), units);
  return { why: `${opening} is off ${member}'s centre by ${offBy}`, hint: `re-centre ${opening} on ${member}, or move ${member} into it` };
}

/**
 * Advice only. A short seat on a steel end that is measured as a seat (said to be seated, or check_steel) is for connection
 * review: the precast minimum cannot size it. A member whose type a partial read left out asks for the type first.
 */
function seatReview(ctx: RuleContext, el: Extract<BimElement, { kind: "beam" }>, material: MemberMaterial): "steel" | "type" | "conflict" | null {
  if (material === "precast") return null;
  // A partial script read can omit the type that supplies the section or material.
  if (el.typeId && !ctx.model.elements[el.typeId]) return "type";
  if (material === "conflict") return "conflict";
  return material === "steel" ? "steel" : null;
}

/** `ranges` with one axis set to [a, b]. */
function withRange(ranges: MemberRanges, axis: MemberAxis, a: number, b: number): MemberRanges {
  return [axis === 0 ? [a, b] : ranges[0], axis === 1 ? [a, b] : ranges[1], axis === 2 ? [a, b] : ranges[2]];
}

/** Each support's station range on the probe under the beam's bottom face, when it reaches that end. */
function seatAt(f: MemberFrame, end: "start" | "end", support: Member, seatGapMm: number, endZoneMm: number): { lengthMm: number; reachMm: number } | null {
  const [lo0, hi0] = f.ranges[0];
  const [lo1, hi1] = f.ranges[1];
  const [lo2] = f.ranges[2];
  const [olo, ohi] = stationRange(f, 0, support.pieces);
  if (end === "start" ? olo > lo0 + endZoneMm : ohi < hi0 - endZoneMm) return null;
  // A thin box just under the bottom face, the whole length, a hair inside the end faces and the sides.
  const probe: MemberRanges = [[lo0 + END_INSET_MM, hi0 - END_INSET_MM], [lo1 + END_INSET_MM, hi1 - END_INSET_MM], [lo2 - seatGapMm, lo2 + END_INSET_MM]];
  // Keep the inset when testing for a seat. A flush face alone must never count.
  const zone = Math.max(endZoneMm, 2 * END_INSET_MM);
  const [p0, p1] = probe[0];
  const zoneRanges = end === "start" ? withRange(probe, 0, p0, lo0 + zone) : withRange(probe, 0, hi0 - zone, p1);
  if (deepestOverlap(frameBox(f, zoneRanges), support.pieces) <= EPS_MM) return null;
  // End-zone tolerance allows a setback. Only measured contact counts as bearing,
  // while the support's inner edge (including any setback) sets the clear span.
  const contact = engagedInterval(f, 0, support.pieces, [f.ranges[0], probe[1], probe[2]]);
  if (!contact) return null;
  return { lengthMm: contact[1] - contact[0], reachMm: end === "start" ? contact[1] - lo0 : hi0 - contact[0] };
}

/**
 * A support the end frames into: it touches the end and reaches at least down to the beam's bottom. The end's region
 * stops a hair inside the member's sides, so a member that only touches its side (the next double tee, flange edge to
 * flange edge) is not one it frames into.
 */
function framedInto(f: MemberFrame, end: "start" | "end", support: Member, tolMm: number, endZoneMm: number): boolean {
  const [lo0, hi0] = f.ranges[0];
  const [lo1, hi1] = f.ranges[1];
  const along = end === "start" ? withRange(f.ranges, 0, lo0 - tolMm, lo0 + endZoneMm) : withRange(f.ranges, 0, hi0 - endZoneMm, hi0 + tolMm);
  const region = hi1 - lo1 > 2 * END_INSET_MM ? withRange(along, 1, lo1 + END_INSET_MM, hi1 - END_INSET_MM) : along;
  // The support must reach the bottom here. A distant corner on the far
  // side of a girder has a different station height under a sloping beam.
  const [bottom, top] = region[2];
  const lower = frameBox(f, [region[0], region[1], [bottom, Math.min(top, bottom + tolMm + 2 * EPS_MM)]]);
  return deepestOverlap(lower, support.pieces) > EPS_MM;
}

function gapTo(f: MemberFrame, end: "start" | "end", pieces: readonly Convex[], endZoneMm: number): number {
  const [lo0, hi0] = f.ranges[0];
  const box = frameBox(f, end === "start" ? withRange(f.ranges, 0, lo0, lo0 + endZoneMm) : withRange(f.ranges, 0, hi0 - endZoneMm, hi0));
  let best = Infinity;
  for (const p of pieces) best = Math.min(best, penetration(box, p) > 0 ? 0 : distance(box, p));
  return best;
}

/** What carries one beam end, as both bearing rules read it. */
type EndSupport =
  /** Seated on a support's solid under the member's bottom face, this long along the member. */
  | { readonly kind: "seat"; readonly supportId: string; readonly lengthMm: number; readonly reachMm: number }
  /** Framed into a member that reaches down to its bottom face. */
  | { readonly kind: "framed" }
  /** On a wood plate it only touches along an edge, as a sloped rafter does. `BeamEnd.plate` says what carries the plate. */
  | { readonly kind: "plate"; readonly supportId: string }
  /**
   * No seat and no framed end, but a column at it, this far from it. The load path takes it as the support only when it `bears`.
   * When it bears the end through the plates between them, `supportId` is the plate the end meets, else the column itself.
   */
  | { readonly kind: "column"; readonly supportId: string; readonly fit: ColumnFit; readonly gapMm: number; /** How far straight up the end is from it, when it is over it. */ readonly aboveMm?: number }
  /**
   * Nothing: no seat, no member it frames into, no column. A structural part near its underside, and what touches the
   * end, are review leads only: they cannot establish a seat or carry a reaction here. `missed` is the column in the load
   * path's reach, or the plate over it, this far off, when something touches the end: a brace nailed to a truss isn't said
   * to be short of a stud. `takenAt` says whether the load path takes it as the end's support. A steel end that touches a
   * framing part is followed through it to a support first (`supportsThroughParts`).
   */
  | { readonly kind: "none"; readonly nearbyPartId?: string; readonly touches?: Touch; readonly missed?: { readonly id: string; readonly gapMm: number } }
  /** A steel end whose analytical line reaches this support, or that meets it through framing parts. Contact, never a capacity. */
  | { readonly kind: "connected"; readonly supportId: string; readonly overlapMm?: number }
  | { readonly kind: "ambiguous"; readonly supportIds: readonly string[] }
  /** A steel end that misses a support it was evidently meant for; `why` finishes "B-1's start ...". */
  | { readonly kind: "disconnected"; readonly supportId: string | null; readonly why: string; readonly nearbyPartId?: string }
  /** Said to be free: a cantilever or an end left open on purpose. */
  | { readonly kind: "free" };

/** What a beam end touches other than from below. */
interface Touch {
  readonly id: string;
  readonly where: "face" | "side";
}

interface BeamEnd {
  readonly end: "start" | "end";
  /** A steel end measured as a seat: said to be seated, or check_steel. */
  readonly seated: boolean;
  readonly support: EndSupport;
  /** The wood plate the end rests on, and what carries that plate there. */
  readonly plate?: { readonly id: string; readonly support: PlateSupport };
  readonly at: { readonly level: string; readonly x_ft: number; readonly y_ft: number; readonly z_ft: number };
}

interface BeamEnds {
  readonly material: MemberMaterial;
  /** The statements that disagree, when the material is a conflict. */
  readonly statements: readonly string[];
  /** The member's length along its axis. */
  readonly lengthMm: number;
  readonly ends: readonly [BeamEnd, BeamEnd];
}

/** What counts as a seat: struct.bearing_length's own settings, so its sibling rule reads each end the same. */
const SEAT_PARAMS = {
  seat_gap_in: { type: "number", default: 1, unit: "in", min: 0, max: 6, description: "A support this far below the member's bottom face still counts as its seat (a bearing pad between them)." },
  end_zone_in: { type: "number", default: 1, unit: "in", min: 0, max: 12, description: "A seat must reach within this distance of the member's end to bear that end." },
  check_steel: { type: "boolean", default: false, description: "Measure every steel beam end as a seat. Off, only an end whose struct.end_condition_start or _end is 'seated' is; other steel ends connect on their centerlines (struct.steel_connectivity)." },
} as const satisfies NonNullable<RuleDef["params"]>;

const BEARING_PARAMS = {
  min_bearing_in: { type: "number", default: 3, unit: "in", min: 0, max: 24, description: "Minimum precast seat length along the member. Use 3 in. for beams and stemmed members (double tees), 2 in. for solid or hollow-core slabs. For a steel end said to be seated, a short seat triggers connection review (subject steel_connection:start or steel_connection:end)." },
  span_ratio: { type: "number", default: 180, unit: "ratio", min: 0, max: 1000, description: "Divide clear span by this ratio and use the larger of that length and the fixed minimum. For a seated steel end this only screens for review. It does not establish capacity. Set 0 to turn off the span test." },
  unstated_material: { type: "string", default: "check", options: ["check", "skip"], description: "A beam that states no material (or only 'concrete'): 'check' holds it to this minimum, 'skip' doesn't. Steel, timber and cast-in-place beams are never held to it." },
  ...SEAT_PARAMS,
} as const satisfies NonNullable<RuleDef["params"]>;

const CONNECTIVITY_PARAMS = {
  connection_tolerance_in: { type: "number", default: 2, unit: "in", min: 0, max: MAX_TOLERANCE_IN, description: "How far a steel beam end may stop short of its support's face, pass beside it, or clear it in height and still connect. A connection's setback, not a bearing length." },
} as const satisfies NonNullable<RuleDef["params"]>;

interface SeatSettings {
  readonly tolMm: number;
  readonly seatGapMm: number;
  readonly endZoneMm: number;
  readonly checkSteel: boolean;
  readonly connectionMm: number;
}

/** The seat settings in force on struct.bearing_length (defaults, then the firm's, the project's and the session's), whichever rule asks. */
function seatSettings(ctx: RuleContext): SeatSettings {
  const p = effectiveRuleParams({ params: SEAT_PARAMS }, ctx.config.rule_overrides?.[BEARING_LENGTH_RULE_ID]?.params);
  const num = (v: unknown, fallback: number) => (typeof v === "number" && Number.isFinite(v) ? v : fallback);
  return {
    tolMm: ctx.config.tolerance_in * MM_PER_IN,
    seatGapMm: num(p["seat_gap_in"], 1) * MM_PER_IN,
    endZoneMm: num(p["end_zone_in"], 1) * MM_PER_IN,
    checkSteel: p["check_steel"] === true,
    connectionMm: num(effectiveRuleParams({ params: CONNECTIVITY_PARAMS }, ctx.config.rule_overrides?.[STEEL_CONNECTIVITY_RULE_ID]?.params)["connection_tolerance_in"], 2) * MM_PER_IN,
  };
}

/** What carries each end of a beam, measured once per check run however many rules read it. */
function beamEnds(ctx: RuleContext, el: Extract<BimElement, { kind: "beam" }>): BeamEnds | null {
  const s = seatSettings(ctx);
  const cache = ctx.once("struct.beam_ends", () => new Map<string, BeamEnds | null>());
  const key = `${el.id}|${s.tolMm}|${s.seatGapMm}|${s.endZoneMm}|${s.checkSteel}|${s.connectionMm}`;
  if (cache.has(key)) return cache.get(key) ?? null;
  const measured = measureBeamEnds(ctx, el, s);
  cache.set(key, measured);
  return measured;
}

/** Intersect the seat zone with structural part solids in the member's own
 * frame. A rotated part's world box can cover a completely empty corner.
 * Keep one stable reference for review. No part enters the support list. */
function nearbyFramePart(f: MemberFrame, end: "start" | "end", parts: readonly BodyRecord[], s: SeatSettings): string | undefined {
  if (!parts.length) return undefined;
  const [[lo, hi], width, [bottom]] = f.ranges;
  const zone = Math.min(hi - lo, Math.max(s.endZoneMm, END_INSET_MM));
  const probe = frameBox(f, [end === "start" ? [lo, lo + zone] : [hi - zone, hi], width, [bottom - s.seatGapMm - EPS_MM * 2, bottom + EPS_MM * 2]]);
  let found: string | undefined;
  for (const part of parts) {
    const id = part.elementId;
    if (id && (!found || id < found) && deepestOverlap(probe, part.pieces()) > EPS_MM) found = id;
  }
  return found;
}

/**
 * What the end's face or side meets within the clash tolerance: a brace cut between two trusses, a block nailed to the
 * side of one, a scab lapped on a beam. A review lead, like `nearbyFramePart`. Another ply of the beam ends where this
 * one does and is held no better, so it doesn't count. Nor does `except`, what the end is said to miss.
 */
function touchAtEnd(f: MemberFrame, end: "start" | "end", parts: readonly BodyRecord[], members: readonly Member[], s: SeatSettings, except?: string): Touch | undefined {
  if (!parts.length && !members.length) return undefined;
  const [[lo, hi], [left, right], [bottom, top]] = f.ranges;
  const reach = s.tolMm + EPS_MM * 2;
  const tip = end === "start" ? lo : hi;
  // Inside its sides, top and bottom, so a truss it only passes under or over isn't one it runs into.
  const inset = (a: number, b: number): [number, number] => (b - a > 2 * END_INSET_MM ? [a + END_INSET_MM, b - END_INSET_MM] : [a, b]);
  const height = inset(bottom, top);
  const zone = Math.min(hi - lo, Math.max(s.endZoneMm, END_INSET_MM));
  const along: [number, number] = end === "start" ? [lo, lo + zone] : [hi - zone, hi];
  const probes = [
    { where: "face", box: frameBox(f, [end === "start" ? [lo - reach, lo + END_INSET_MM] : [hi - END_INSET_MM, hi + reach], inset(left, right), height]) },
    { where: "side", box: frameBox(f, [along, [left - reach, left + END_INSET_MM], height]) },
    { where: "side", box: frameBox(f, [along, [right - END_INSET_MM, right + reach], height]) },
  ] as const;
  const endsHere = (m: Member): boolean => {
    if (!m.frame) return false;
    const [a, b] = [f.axes[0], m.frame.axes[0]];
    if (Math.abs(a.x * b.x + a.y * b.y + a.z * b.z) < 0.98) return false;
    return stationRange(f, 0, m.pieces).some((at) => Math.abs(at - tip) <= reach);
  };
  // A part first, then by id, so the answer doesn't change with the order they are read in.
  const byId = (a: { readonly id: string }, b: { readonly id: string }) => (a.id < b.id ? -1 : 1);
  const bodies = [
    ...parts.flatMap((p) => (p.elementId ? [{ id: p.elementId, bounds: p.box, pieces: () => p.pieces(), counts: () => true }] : [])).sort(byId),
    ...members.map((m) => ({ id: m.id, bounds: m.body.box, pieces: () => m.pieces, counts: () => m.id !== except && !endsHere(m) })).sort(byId),
  ];
  for (const { where, box } of probes) {
    const bounds = aabbOfPoints(box.points);
    const met = bodies.find((b) => aabbOverlap(bounds, b.bounds) && deepestOverlap(box, b.pieces()) > EPS_MM && b.counts());
    if (met) return { id: met.id, where };
  }
  return undefined;
}

/** How far straight up `on` would have to go to meet `body`, within `withinMm`; null when it never does, being beside it. */
function gapAbove(body: readonly Convex[], on: readonly Convex[], withinMm: number): number | null {
  const meets = (up: number) => {
    const raised = on.map((c) => ({ ...c, points: c.points.map((p) => ({ x: p.x, y: p.y, z: p.z + up })) }));
    return body.some((piece) => deepestOverlap(piece, raised) > EPS_MM);
  };
  if (!meets(withinMm)) return null;
  let [lo, hi] = [0, withinMm];
  while (hi - lo > 0.01) {
    const mid = (lo + hi) / 2;
    if (meets(mid)) hi = mid;
    else lo = mid;
  }
  return hi;
}

/** How far a member's body clears another's, anywhere along it; 0 where they touch. */
function clearance(a: readonly Convex[], b: readonly Convex[]): number {
  let best = Infinity;
  for (const p of a) for (const q of b) best = Math.min(best, penetration(p, q) > 0 ? 0 : distance(p, q));
  return best;
}

const textOf = (ctx: RuleContext, el: BimElement | undefined, key: string): string => {
  const v = el ? elementTypeValue(ctx.model.elements, el, key) : undefined;
  return typeof v === "string" ? v.trim() : "";
};

/** A beam's two ends at the top of the beam, mm; null when it has no line placement with a level. */
function beamLine(ctx: RuleContext, id: string): { readonly start: { x: number; y: number; z: number }; readonly end: { x: number; y: number; z: number } } | null {
  const el = ctx.model.elements[id];
  if (el?.kind !== "beam") return null;
  const view = elementPlacementOf(ctx.model.elements, el);
  const p = view?.placement;
  const level = p ? ctx.model.elements[p.levelId] : undefined;
  if (p?.kind !== "line" || level?.kind !== "level") return null;
  return { start: { ...el.start, z: level.elevationMm + p.startOffsetMm }, end: { ...el.end, z: level.elevationMm + p.endOffsetMm } };
}

/** A member as the analytical geometry reads it. */
function analyticalSupport(ctx: RuleContext, m: Member): AnalyticalSupport | null {
  const el = ctx.model.elements[m.id];
  if (!el || m.kind === "slab") return null;
  const points = m.pieces.flatMap((p) => p.points);
  const depthMm = m.frame ? m.frame.ranges[2][1] - m.frame.ranges[2][0] : 0;
  if (el.kind === "column") return { id: m.id, kind: "column", points, depthMm, centre: el.position };
  if (el.kind === "beam") {
    const axis = beamLine(ctx, m.id);
    return axis ? { id: m.id, kind: "beam", points, depthMm, axis } : null;
  }
  return el.kind === "wall" ? { id: m.id, kind: "wall", points, depthMm, axis: { start: { ...el.start, z: 0 }, end: { ...el.end, z: 0 } } } : null;
}

/** Never connect members that don't stand together, or that are said to belong to separate structures. */
function sameStructure(ctx: RuleContext, a: string, b: string): boolean {
  return sameStructureAs(ctx.model, a, b);
}

/** How a near miss misses, finishing "B-1's start ...". */
function missText(ctx: RuleContext, r: Reach, toleranceMm: number, units: UnitSystem): string {
  const to = nameOf(ctx, r.id);
  if (r.riseMm > toleranceMm) return `passes ${depthText(r.riseMm, units)} clear of ${to} in height`;
  if (r.faceGapMm > toleranceMm) return `stops ${depthText(r.faceGapMm, units)} from the face of ${to}`;
  return `passes ${depthText(r.besideMm, units)} beside ${to}`;
}

/**
 * Whether a wall that a member runs along can hold its end. Along its top or against its face it can: the member is
 * outside the wall. A member inside the wall (a girt in its own wall) is only enclosed, so there it must be the lintel
 * of an opening that stands at the same time, its end past the jamb.
 */
function wallHoldsEnd(ctx: RuleContext, beamId: string, f: MemberFrame, end: "start" | "end", wall: Member, s: SeatSettings): boolean {
  const [[lo, hi], [left, right], [bottom, top]] = f.ranges;
  const lap = Math.min(WALL_LAP_MM, (hi - lo) / 3);
  const at = end === "start" ? [lo, lo + lap] as const : [hi - lap, hi] as const;
  if (deepestOverlap(frameBox(f, [at, [left, right], [bottom, top]]), wall.pieces) <= s.tolMm) return true;
  const el = ctx.model.elements[wall.id];
  if (el?.kind !== "wall") return false;
  const own = extendChain(ctx.model, beamId);
  const inWall = own && extendChain(ctx.model, wall.id, own);
  if (!inWall) return false;
  const run = Math.hypot(el.end.x - el.start.x, el.end.y - el.start.y);
  if (run <= 0) return false;
  const ux = (el.end.x - el.start.x) / run, uy = (el.end.y - el.start.y) / run;
  const tip = framePoint(f, end === "start" ? lo : hi, (left + right) / 2, bottom), other = framePoint(f, end === "start" ? hi : lo, (left + right) / 2, bottom);
  const along = (p: { readonly x: number; readonly y: number }) => (p.x - el.start.x) * ux + (p.y - el.start.y) * uy;
  const from = along(tip), toward = Math.sign(along(other) - from);
  return openingsOf(ctx.model.elements, el).some((o) => {
    // One filled in before the member is placed has no lintel.
    if (!extendChain(ctx.model, o.id, inWall)) return false;
    const head = wall.body.box.min.z + wallBaseAtMm(el, o.centerMm) - wallSpan(el).base + o.sillMm + o.heightMm;
    const nearJamb = (o.centerMm - from) * toward - o.widthMm / 2, farJamb = nearJamb + o.widthMm;
    return Math.abs(tip.z - head) <= s.seatGapMm && nearJamb > 0 && nearJamb <= WALL_LAP_MM && farJamb < (along(other) - from) * toward;
  });
}

/** What a steel beam end's analytical line reaches: its explicit link, else what the geometry says. */
function analyticalEnd(ctx: RuleContext, el: Extract<BimElement, { kind: "beam" }>, end: "start" | "end", depthMm: number, supports: readonly Member[], frameParts: readonly BodyRecord[], s: SeatSettings): EndSupport {
  const line = beamLine(ctx, el.id);
  if (!line) return { kind: "none" };
  const point = line[end];
  const other = line[end === "start" ? "end" : "start"];
  const run = Math.hypot(point.x - other.x, point.y - other.y);
  if (run <= 0) return { kind: "none" };
  const at = { point, ux: (point.x - other.x) / run, uy: (point.y - other.y) / run, depthMm, runMm: run };
  const units = unitSystemOf(ctx.model);
  const me = memberOf(ctx, el.id);
  const mine = me?.frame;
  const contactMm = s.connectionMm + EPS_MM;
  /** Whether the end's own solid is within the tolerance of a column's. The real section is cut only where one is near. */
  const besideColumn = (m: Member): boolean => {
    if (!me || !mine || m.kind !== "column") return false;
    const [stations, across, up] = mine.ranges;
    const mid = framePoint(mine, end === "start" ? stations[0] : stations[1], (across[0] + across[1]) / 2, (up[0] + up[1]) / 2);
    const around = growAabb({ min: mid, max: mid }, Math.hypot(across[1] - across[0], up[1] - up[0]) / 2 + END_INSET_MM + contactMm);
    return aabbOverlap(around, m.body.box) && piecesTouch(endPieces({ frame: mine, pieces: me.pieces }, end, END_INSET_MM), m.pieces, contactMm);
  };
  // One contact test for a support a link names and one the geometry finds. A girt bolted past the outside of its column
  // misses the column's centerline by the depths of both; its solid doesn't.
  const reachOf = (m: Member): Reach | null => {
    const support = analyticalSupport(ctx, m);
    const reach = support && reachTo(at, support, s.connectionMm);
    if (!reach || reaches(reach, s.connectionMm) || !besideColumn(m)) return reach;
    return { ...reach, faceGapMm: 0, besideMm: 0, riseMm: 0 };
  };
  const isFree = (id: string, at2: "start" | "end") => textOf(ctx, ctx.model.elements[id], END_CONDITION_KEYS[at2]) === "free";
  const throughParts = () => (me && mine ? supportsThroughParts(ctx, {
    beam: { id: el.id, frame: mine, pieces: me.pieces }, end, endZoneMm: Math.max(s.connectionMm, s.endZoneMm), seatGapMm: s.seatGapMm, parts: frameParts,
    member: (id) => {
      const m = memberOf(ctx, id);
      return m?.frame && (m.kind === "beam" || m.kind === "column") ? { id, kind: m.kind, frame: m.frame, pieces: m.pieces } : null;
    },
    freeTip: isFree,
  }) : []);
  const linkId = textOf(ctx, el, END_LINK_KEYS[end]);
  if (linkId) {
    const target = linkId === el.id ? null : memberOf(ctx, linkId);
    if (!target || target.kind === "slab") return { kind: "disconnected", supportId: null, why: `is linked to "${linkId}", which isn't a beam, column or wall in this check` };
    if (!sameStructure(ctx, el.id, linkId)) return { kind: "disconnected", supportId: linkId, why: `is linked to ${nameOf(ctx, linkId)}, which is in another structure or phase` };
    // A reference resolves competing candidates, but stores no offset or connection detail.
    const reach = reachOf(target);
    if (throughParts().some((p) => p.supportId === linkId)) return { kind: "connected", supportId: linkId };
    if (!reach) return { kind: "disconnected", supportId: linkId, why: `is linked to ${nameOf(ctx, linkId)} without a matching support axis` };
    if (!reaches(reach, s.connectionMm)) return { kind: "disconnected", supportId: linkId, why: missText(ctx, reach, s.connectionMm, units) };
    return { kind: "connected", supportId: linkId };
  }
  const near: Reach[] = [];
  const alongside: Member[] = [];
  for (const m of supports) {
    const r = reachOf(m);
    if (r?.alongside) {
      if (reaches(r, s.connectionMm)) alongside.push(m);
      continue;
    }
    if (r && nearly(r, Math.max(NEAR_MM, s.connectionMm), Math.max(NEAR_BESIDE_MM, s.connectionMm))) near.push(r);
  }
  const found = infer(near.filter((r) => reaches(r, s.connectionMm)), s.connectionMm, isFree);
  if (found.kind === "connected" && mine) {
    // Distinguish a setback at a web from actual contact on a top face.
    // A beam resting short of the axis still needs its detail reviewed.
    const support = supports.find((m) => m.id === found.supportId);
    const reach = near.find((r) => r.id === found.supportId);
    if (support && reach && (reach.node.x - point.x) * at.ux + (reach.node.y - point.y) * at.uy > EPS_MM &&
        Math.abs(stationRange(mine, 2, support.pieces)[1] - mine.ranges[2][0]) <= EPS_MM) {
      const contact = seatAt(mine, end, support, s.seatGapMm, s.endZoneMm);
      if (contact) return { ...found, overlapMm: contact.lengthMm };
    }
  }
  if (found.kind !== "none") return found;
  const wall = mine && alongside.find((m) => wallHoldsEnd(ctx, el.id, mine, end, m, s));
  if (wall) return { kind: "connected", supportId: wall.id };
  const [held] = throughParts();
  if (held) return { kind: "connected", supportId: held.supportId };
  const miss = near.filter((r) => !reaches(r, s.connectionMm)).sort((a, b) => Math.max(a.faceGapMm, a.besideMm, a.riseMm) - Math.max(b.faceGapMm, b.besideMm, b.riseMm) || a.id.localeCompare(b.id))[0];
  // An inferred miss may be beside an unrelated wall. Keep the error and its
  // pair, but retain underside evidence for review. Explicit links return above.
  if (miss) return {
    kind: "disconnected", supportId: miss.id, why: missText(ctx, miss, s.connectionMm, units),
    nearbyPartId: mine ? nearbyFramePart(mine, end, frameParts, s) : undefined,
  };
  // A column tied to this end by its top level can stop below it or start above it.
  // The load path gives it nothing, and for steel that stays an error.
  const tied = beamEndColumn(ctx.model, el.id, end);
  const post = tied ? memberOf(ctx, tied.id) : null;
  if (!post || !mine || !sameStructure(ctx, el.id, post.id)) return { kind: "none" };
  if (gapTo(mine, end, post.pieces, s.endZoneMm) <= s.tolMm) return { kind: "connected", supportId: post.id };
  const short = reachOf(post);
  return { kind: "disconnected", supportId: post.id, why: short && !reaches(short, s.connectionMm) ? missText(ctx, short, s.connectionMm, units) : `isn't carried by ${nameOf(ctx, post.id)}, which is tied to its level` };
}

/** The members a beam end lies over and meets without a seat on them, nearest first: a rafter whose slope lifts its end off a plate touches only the plate's inner edge. */
function platesAtEdge(me: Member, tip: { readonly x: number; readonly y: number }, supports: readonly Member[], tolMm: number): readonly Member[] {
  const met: { readonly on: Member; readonly gapMm: number }[] = [];
  for (const on of supports) {
    if (on.kind !== "beam" || !on.frame) continue;
    const [station, offset] = frameStations(on.frame, { ...tip, z: on.body.box.min.z });
    const within = ([lo, hi]: readonly [number, number], v: number) => v >= lo - BEARING_SLACK_MM && v <= hi + BEARING_SLACK_MM;
    if (!within(on.frame.ranges[0], station) || !within(on.frame.ranges[1], offset) || on.body.box.min.z >= me.body.box.max.z) continue;
    const gapMm = clearance(me.pieces, on.pieces);
    if (gapMm <= tolMm) met.push({ on, gapMm });
  }
  return met.sort((a, b) => a.gapMm - b.gapMm).map((m) => m.on);
}

function measureBeamEnds(ctx: RuleContext, el: Extract<BimElement, { kind: "beam" }>, s: SeatSettings): BeamEnds | null {
  const me = memberOf(ctx, el.id);
  const f = me?.frame;
  if (!me || !f) return null;
  const { material, statements } = memberMaterial(ctx.model, el);
  const supports: Member[] = [];
  const frameParts: BodyRecord[] = [];
  // This measurement can be requested by either rule first. Use the same
  // session/firm/project settings in both, without changing a body's role.
  const candidates = ctx.once("struct.beam_end_candidate_parts", () => {
    const ids = ctx.config.rule_overrides?.[BEAM_END_UNSUPPORTED_RULE_ID]?.params?.["candidate_part_ids"];
    return new Set<string>(Array.isArray(ids) ? ids : []);
  });
  const searchMm = material === "steel" ? Math.max(NEAR_MM, s.connectionMm) + s.connectionMm : s.seatGapMm + s.tolMm;
  for (const near of ctx.obstaclesNear(growAabb(me.body.box, searchMm))) {
    const id = near.elementId;
    if (!id || id === el.id || !comparable(me.body, near)) continue;
    const item = ctx.model.elements[id];
    if (item?.kind === "part") {
      const type = candidates.has(id) ? ctx.model.elements[item.typeId] : undefined;
      if ((near.kind === "structure" || (type?.kind === "part_type" && type.definition.category === "generic")) && ctx.coexists(el.id, id)) frameParts.push(near);
      continue;
    }
    const m = memberOf(ctx, id);
    if (m && m.kind !== "slab" && sameStructure(ctx, el.id, id)) supports.push(m);
  }
  const [lo0, hi0] = f.ranges[0];
  const level = ctx.levelNameOf(el);
  const endOf = (end: "start" | "end"): BeamEnd => {
    const mark = framePoint(f, end === "start" ? lo0 : hi0, (f.ranges[1][0] + f.ranges[1][1]) / 2, f.ranges[2][0]);
    const at = { level, x_ft: ft(mark.x), y_ft: ft(mark.y), z_ft: ft(mark.z) };
    const condition = textOf(ctx, el, END_CONDITION_KEYS[end]);
    const seated = material === "steel" && (s.checkSteel || condition === "seated");
    const made = (support: EndSupport, plate?: BeamEnd["plate"]): BeamEnd => ({ end, at, seated, support, ...(plate ? { plate } : {}) });
    if (condition === "free") return made({ kind: "free" });
    if (material === "steel" && !seated) {
      const reach = analyticalEnd(ctx, el, end, f.ranges[2][1] - f.ranges[2][0], supports, frameParts, s);
      const nearbyPartId = reach.kind === "none" ? nearbyFramePart(f, end, frameParts, s) : undefined;
      return made(nearbyPartId ? { kind: "none", nearbyPartId } : reach);
    }
    let seat: { supportId: string; lengthMm: number; reachMm: number } | null = null;
    for (const support of supports) {
      const contact = seatAt(f, end, support, s.seatGapMm, s.endZoneMm);
      if (contact && (!seat || contact.lengthMm > seat.lengthMm)) seat = { supportId: support.id, ...contact };
    }
    const tip = end === "start" ? el.start : el.end;
    const run = Math.hypot(el.end.x - el.start.x, el.end.y - el.start.y) || 1;
    const plateUnder = (support: Member, meets: () => readonly Member[]): NonNullable<BeamEnd["plate"]> | null => {
      const asPlate = (m: Member) => plateOf(ctx.model, ctx.model.elements[m.id], m.body);
      const plate = asPlate(support);
      if (!plate) return null;
      // A stud beside the end but within the load path's reach still takes it.
      const beside = beamEndColumnFit(ctx.model, el.id, end);
      const stud = beside?.fit === "bears" && !beside.ambiguous ? ctx.model.elements[beside.column.id] : undefined;
      const under = plateSupportAt(ctx, {
        beamId: el.id, at: tip, run: { x: (el.end.x - el.start.x) / run, y: (el.end.y - el.start.y) / run }, widthMm: f.ranges[1][1] - f.ranges[1][0],
        ...(stud ? { beside: { id: stud.id, direct: beside?.through === undefined, lasts: phaseCoversOverlap(organizationOf(ctx.model), stud, el) } } : {}),
        others: () => {
          const plates: PlateBody[] = [], beams: string[] = [];
          for (const m of meets()) {
            if (m.id === plate.id || m.kind !== "beam") continue;
            const other = asPlate(m);
            if (other) plates.push(other);
            else beams.push(m.id);
          }
          return { plates, beams };
        },
      }, plate);
      if (!stud || (under.support.kind !== "loose" && under.support.kind !== "incompatible") || under.support.phase !== undefined) return under;
      // One stud must carry this end for the full lifetime of the beam.
      return phaseCoversOverlap(organizationOf(ctx.model), stud, el) ? null : under;
    };
    if (seat) {
      const { supportId } = seat;
      const on = supports.find((m) => m.id === supportId);
      const seats = () => supports.filter((m) => seatAt(f, end, m, s.seatGapMm, s.endZoneMm) !== null);
      return made({ kind: "seat", ...seat }, (on && plateUnder(on, seats)) ?? undefined);
    }
    if (supports.some((support) => framedInto(f, end, support, s.tolMm, s.endZoneMm))) return made({ kind: "framed" });
    const found = beamEndColumnFit(ctx.model, el.id, end);
    const column = found && sameStructure(ctx, el.id, found.column.id) ? found.column : null;
    const stud = found?.fit === "bears" && !found.ambiguous && column ? ctx.model.elements[column.id] : undefined;
    // The load path names a stud that stands with the end in any phase. When it, or a plate between, doesn't last as
    // long as the beam, the plate is read too.
    const always = stud !== undefined && found?.steady === true;
    if (!always) {
      const edges = platesAtEdge(me, tip, supports, s.tolMm);
      const [on] = edges;
      const plate = on && plateUnder(on, () => edges);
      const kind = plate?.support.kind;
      if (on && plate && (stud ? kind !== "under" && kind !== "between" && kind !== "unknown" : kind !== "unknown")) return made({ kind: "plate", supportId: on.id }, plate);
    }
    const nearbyPartId = found?.fit === "bears" && column ? undefined : nearbyFramePart(f, end, frameParts, s);
    const touch = found?.fit === "bears" && column ? undefined : touchAtEnd(f, end, frameParts, supports, s, column?.id);
    if (!found || !column || touch) return made({ kind: "none", ...(nearbyPartId ? { nearbyPartId } : {}), ...(touch ? { touches: touch } : {}) });
    // Carried through a plate: what matters is whether the beam meets that plate, not how far down the stud's top is.
    let met: { supportId: string; gapMm: number } | null = null;
    for (const id of found.through ?? []) {
      const plate = sameStructure(ctx, el.id, id) ? memberOf(ctx, id) : null;
      const gapMm = plate ? clearance(me.pieces, plate.pieces) : Infinity;
      if (gapMm < (met?.gapMm ?? Infinity)) met = { supportId: id, gapMm };
    }
    const columnMember = memberOf(ctx, column.id);
    const at1 = met ?? { supportId: column.id, gapMm: columnMember ? gapTo(f, end, columnMember.pieces, s.endZoneMm) : 0 };
    if (found.fit !== "bears" || at1.gapMm <= s.tolMm) return made({ kind: "column", fit: found.fit, ...at1 });
    // It isn't short of a stud that something else at the end makes no matter: a block nailed to a truss, over a low wall.
    const held = touchAtEnd(f, end, frameParts, supports, s, at1.supportId);
    if (held) return made({ kind: "none", touches: held, missed: { id: at1.supportId, gapMm: at1.gapMm } });
    const on = memberOf(ctx, at1.supportId);
    // On a slope the shortest way to it isn't straight down, and is no more than 1.5 times shorter at 45 degrees.
    const aboveMm = on && gapAbove(me.pieces, on.pieces, at1.gapMm * 1.5 + 1);
    return made({ kind: "column", fit: "bears", ...at1, ...(aboveMm ? { aboveMm } : {}) });
  };
  return { material, statements, lengthMm: hi0 - lo0, ends: [endOf("start"), endOf("end")] };
}

/**
 * The support the load path picks for a beam end, in words: the one at the end (`atId`, called `at`), the studs under it
 * when it is a plate, or a girder the beam names. Null when it picks none, as when several studs could take the end and
 * none is clearly the one. `there` when it is that support or what carries it, `many` when two studs share the end. It
 * never says load gets there: the load path may still leave the beam out, as it does girders that name each other in a loop.
 */
function takenAt(ctx: RuleContext, beamId: string, end: "start" | "end", atId: string, at: string): { readonly what: string; readonly there: boolean; readonly many: boolean } | null {
  const picked = beamEndSupports(ctx.model, beamId, end);
  if (picked.length === 0) return null;
  if (picked.includes(atId)) return { what: at, there: true, many: false };
  const names = picked.map((id) => clip(nameOf(ctx, id), 20)).join(" and ");
  const under = ctx.model.elements[atId]?.kind === "beam" && picked.every((id) => ctx.model.elements[id]?.kind === "column");
  return { what: under ? `${names} under ${at}` : names, there: under, many: picked.length > 1 };
}

/**
 * What keeps a beam end off the column or plate at it, and what to do: over it (`above`), beside it, or above or below
 * its reach. `taken` is what the load path takes as the end's support, null for nothing.
 */
function columnGapWords(fit: ColumnFit, beam: string, column: string, gap: string, end: "start" | "end", taken: ReturnType<typeof takenAt>, above?: string): { readonly message: string; readonly hint: string } {
  const carries = taken === null ? "nothing carries it" : `the load path takes ${taken.what} as the support${taken.many ? "s" : ""}, but nothing carries it`;
  switch (fit) {
    case "bears": if (above) return { message: `${beam} is ${above} above ${column} at its ${end}: ${carries}`, hint: `lower ${beam} onto ${column}, with a seat cut or a beveled plate if it slopes, or fill the gap` };
      return { message: `${beam} stops ${gap} short of ${column} at its ${end}: ${carries}`, hint: `extend ${beam} onto ${column}, or add a corbel or seat under it` };
    case "too_low": return { message: `${column} is ${gap} from ${beam} at its ${end} but stops too low to carry it: the load path gives it no load`, hint: `raise ${column} to ${beam}, or add a support under ${beam}` };
    case "too_high": return { message: `${column} is ${gap} from ${beam} at its ${end} but starts too high to carry it: the load path gives it no load`, hint: `add a support under ${beam}, or check ${column}'s base height` };
  }
}

/**
 * One note per plate that carries beam ends between its studs, where the studs are wide apart or there is one plate only.
 * The check knows where the ends are, never whether the plate can span there, so it says so instead of passing it.
 */
function notePlateSpans(ctx: RuleContext, el: Extract<BimElement, { kind: "beam" }>): void {
  const body = memberOf(ctx, el.id)?.body;
  const plate = plateOf(ctx.model, el, body);
  if (!plate || !body) return;
  let count = 0, widestMm = 0, fewest = Infinity;
  for (const near of ctx.obstaclesNear(growAabb(body.box, BEARING_SLACK_MM))) {
    const on = near.elementId ? ctx.model.elements[near.elementId] : undefined;
    if (on?.kind !== "beam" || on.id === el.id) continue;
    for (const end of beamEnds(ctx, on)?.ends ?? []) {
      if (end.plate?.id !== el.id || end.plate.support.kind !== "between") continue;
      const { spacingMm, plates } = end.plate.support;
      if (spacingMm <= WIDE_SPACING_MM && plates > 1) continue;
      count++;
      widestMm = Math.max(widestMm, spacingMm);
      fewest = Math.min(fewest, plates);
    }
  }
  if (!count) return;
  const f = memberOf(ctx, el.id)?.frame;
  const mark = f ? framePoint(f, (f.ranges[0][0] + f.ranges[0][1]) / 2, (f.ranges[1][0] + f.ranges[1][1]) / 2, f.ranges[2][0]) : body.box.min;
  const name = nameOf(ctx, el.id);
  ctx.emit({
    rule: BEARING_LENGTH_RULE_ID, severity: "info", elementIds: [el.id], at: { level: ctx.levelNameOf(el), x_ft: ft(mark.x), y_ft: ft(mark.y), z_ft: ft(mark.z) }, subject: "plate_span",
    message: clip(`${count === 1 ? "1 beam end rests" : `${count} beam ends rest`} on ${name} between supports up to ${depthText(widestMm, unitSystemOf(ctx.model))} apart${fewest === 1 ? ", on one plate" : ""}. Plate bending isn't checked`),
    fix: { tool: "bim_run_script", hint: clip(`have the engineer confirm ${name} can span there, or put a stud under each end`, 120) },
  });
}

function runBearingLength(ctx: RuleContext, el: BimElement): void {
  if (el.kind !== "beam") return;
  notePlateSpans(ctx, el);
  const measured = beamEnds(ctx, el);
  if (!measured) return;
  const { tolMm } = seatSettings(ctx);
  const minMm = numberParam(ctx, "min_bearing_in", 3) * MM_PER_IN;
  const ratio = numberParam(ctx, "span_ratio", 180);
  const units = unitSystemOf(ctx.model);
  const reachOf = (e: BeamEnd) => (e.support.kind === "seat" ? e.support.reachMm : 0);
  const clearSpan = Math.max(0, measured.lengthMm - reachOf(measured.ends[0]) - reachOf(measured.ends[1]));
  const required = Math.max(minMm, ratio > 0 ? clearSpan / ratio : 0);
  const name = nameOf(ctx, el.id);
  const { material } = measured;
  // A conflict is held to the stricter rule and reported, never excused.
  const precast = material === "precast" || material === "conflict" || (material === "unstated" && ctx.params["unstated_material"] !== "skip");
  for (const { end, support, plate, at, seated } of measured.ends) {
    // A steel end that is not a seat is struct.steel_connectivity's.
    if (material === "steel" && !seated) continue;
    if (plate?.support.kind === "gap") {
      const { plateId, belowId, gapMm } = plate.support;
      const [above, below, gap] = [nameOf(ctx, plateId), nameOf(ctx, belowId), depthText(gapMm, units)];
      // One 1 1/2 in. plate is thinner than the load path's own allowance at the end, which can still take the stud as the support.
      const picked = beamEndSupports(ctx.model, el.id, end);
      const effect = picked.includes(belowId) ? `the load path takes it as ${picked.length > 1 ? "a" : "the"} support, but nothing carries the plate there` : "it doesn't carry that end";
      ctx.emit({
        rule: BEARING_LENGTH_RULE_ID, severity: "error", elementIds: [el.id, plateId, belowId], at, subject: `support_gap:${end}`,
        message: clip(`${below} stops ${gap} short of ${above}, the plate under ${name} at its ${end}: ${effect}${inPhase(plate.support)}`),
        fix: { tool: "bim_run_script", hint: clip(`close the gap between ${above} and ${below}`, 120) },
      });
    }
    if (support.kind === "seat") {
      if ((!precast && !seated) || support.lengthMm >= required - EPS_MM) continue;
      const review = seatReview(ctx, el, material);
      // Bare end keys used to cover seats, steel connections and even gaps.
      // Existing acceptances cannot tell which was reviewed. Give each a
      // separate subject so an old decision cannot silence a new condition.
      const basisId = review === "steel" ? "steel_connection" : review === "type" ? "beam_type" : review === "conflict" ? "material_review" : "bearing_seat";
      const subject = `${basisId}:${end}`;
      const supportName = nameOf(ctx, support.supportId);
      // Bound the names, keeping the measured contact and next action visible.
      const contact = `${review ? clip(name, 24) : name} bears ${depthText(support.lengthMm, units)} on ${review ? clip(supportName, 24) : supportName} at its ${end}`;
      const threshold = depthText(required, units, "up");
      const short = lengthText(required - support.lengthMm, units, { round: "up" });
      const basis = ratio > 0 ? ` (clear span/${ratio}, at least ${depthText(minMm, units)})` : "";
      ctx.emit({
        rule: BEARING_LENGTH_RULE_ID, severity: "error", elementIds: [el.id, support.supportId], at, subject,
        message: clip(review
          ? `${contact}. Below screening threshold ${threshold}. ${review === "steel" ? "Review the steel connection." : review === "conflict" ? "Resolve the material conflict." : "Verify the beam type."}`
          : `${contact}; it needs ${threshold}${basis}`),
        fix: { tool: "bim_run_script", hint: review === "steel"
          ? "Verify the steel connection and load path against its detail. The precast criterion cannot size this seat."
          : review === "conflict" ? "Confirm the member material and connection detail before sizing its seat."
          : review === "type" ? "Check the beam type before changing its seat. Include element_type in reads.kinds."
          : clip(`lengthen ${name} or widen its seat by at least ${short}`, 120) },
      });
      continue;
    }
    // An end on nothing at all is struct.beam_end_unsupported's warning, under its own id.
    if (support.kind !== "column" || support.gapMm <= tolMm) continue;
    const words = columnGapWords(support.fit, name, nameOf(ctx, support.supportId), depthText(support.gapMm, units), end,
      support.fit === "bears" ? takenAt(ctx, el.id, end, support.supportId, "it") : null, support.aboveMm === undefined ? undefined : depthText(support.aboveMm, units));
    ctx.emit({
      rule: BEARING_LENGTH_RULE_ID, severity: "error", elementIds: [el.id, support.supportId], at, subject: `support_gap:${end}`,
      message: clip(words.message),
      fix: { tool: "bim_run_script", hint: clip(words.hint, 120) },
    });
  }
}

/** " in New construction", where one phase leaves an end open that another carries. */
const inPhase = (support: PlateSupport): string => (support.phase === undefined ? "" : ` in ${support.phase}`);

function runBeamEndUnsupported(ctx: RuleContext, el: BimElement): void {
  if (el.kind !== "beam") return;
  const measured = beamEnds(ctx, el);
  if (!measured) return;
  const name = nameOf(ctx, el.id);
  // With the connectivity rule turned off, its near misses are still ends on nothing.
  const misses = ctx.config.disabled_rules.includes(STEEL_CONNECTIVITY_RULE_ID) || ctx.config.rule_overrides?.[STEEL_CONNECTIVITY_RULE_ID]?.enabled === false;
  const bare = (s: EndSupport) => s.kind === "none" || (misses && s.kind === "disconnected");
  // A member said to be a cantilever has one end that is meant to be free.
  const bothFree = measured.ends.every((e) => e.support.kind === "free");
  const supported = measured.ends.some(({ support }) => support.kind === "seat" || support.kind === "framed" || support.kind === "plate" || support.kind === "connected");
  const cantilever = textOf(ctx, el, "struct.boundary_condition") === "Cantilever" && supported;
  for (const { end, support, plate, at } of measured.ends) {
    if ((plate?.support.kind === "under" || plate?.support.kind === "between") && !cantilever && !textOf(ctx, el, END_LINK_KEYS[end])) {
      const studs = conflictingPlateStuds(ctx.model, el, end);
      if (studs.length) {
        ctx.emit({
          rule: BEAM_END_UNSUPPORTED_RULE_ID, severity: "warning", elementIds: [el.id, plate.id, ...studs], at, subject: end,
          message: clip(`${name}'s ${end} rests on ${nameOf(ctx, plate.id)}, but multiple studs could carry it. The load path assigns its reaction to none of them.`),
          fix: { tool: "bim_run_script", hint: "check the member position and which studs carry the plate" },
        });
        continue;
      }
    }
    if (plate?.support.kind === "incompatible" && !cantilever) {
      const { left, right } = plate.support;
      ctx.emit({
        rule: BEAM_END_UNSUPPORTED_RULE_ID, severity: "warning", elementIds: [el.id, plate.id, left, right], at, subject: end,
        message: clip(`${name}'s ${end} rests on ${nameOf(ctx, plate.id)}, but no pair of supports stands together in the same phase and structure${inPhase(plate.support)}`),
        fix: { tool: "bim_run_script", hint: "check the supports' construction and demolition phases and separation groups" },
      });
      continue;
    }
    if (plate?.support.kind === "absent" && !cantilever) {
      const on = nameOf(ctx, plate.id);
      ctx.emit({
        rule: BEAM_END_UNSUPPORTED_RULE_ID, severity: "warning", elementIds: [el.id, plate.id], at, subject: end,
        message: clip(`${name}'s ${end} rests on ${on}, but ${on} isn't there${inPhase(plate.support)} and nothing else carries that end then`),
        fix: { tool: "bim_run_script", hint: clip(`add a support under ${name} for that phase, or check the phases of ${name} and ${on}`, 120) },
      });
      continue;
    }
    if (plate?.support.kind === "loose" && !cantilever) {
      const { carriedBy } = plate.support;
      const on = nameOf(ctx, plate.id);
      const reach = depthText(PLATE_REACH_MM, unitSystemOf(ctx.model));
      ctx.emit({
        rule: BEAM_END_UNSUPPORTED_RULE_ID, severity: "warning", elementIds: [el.id, plate.id, ...(carriedBy ? [carriedBy] : [])], at, subject: end,
        message: clip(carriedBy
          ? `${name}'s ${end} rests on ${on}, which only ${nameOf(ctx, carriedBy)} carries${inPhase(plate.support)}: nothing is under it on the other side within ${reach}`
          : `${name}'s ${end} rests on ${on}, but nothing carries ${on} within ${reach} of it${inPhase(plate.support)}`),
        fix: { tool: "bim_run_script", hint: clip(`add a stud under ${on} at ${name}, or on the open side`, 120) },
      });
      continue;
    }
    if ((!bothFree && !bare(support)) || cantilever) continue;
    const under = support.kind === "none" ? support.nearbyPartId : undefined;
    const touch = support.kind === "none" ? support.touches : undefined;
    const missed = support.kind === "none" ? support.missed : undefined;
    const lead = under ?? touch?.id;
    const taken = missed && takenAt(ctx, el.id, end, missed.id, clip(nameOf(ctx, missed.id), 20));
    const loadPath = !missed ? "Verify the connection and load path."
      : !taken ? "The load path couldn't choose one support for it."
        : `The load path takes ${taken.what}${taken.there ? `, ${depthText(missed.gapMm, unitSystemOf(ctx.model))} away,` : ""} as its support${taken.many ? "s" : ""}.`;
    const what = lead === undefined || ctx.model.elements[lead]?.kind === "part" ? "part" : "member";
    const issue = `${clip(name, 20)} has no verified support at its ${end}.`;
    ctx.emit({
      rule: BEAM_END_UNSUPPORTED_RULE_ID, severity: "warning", elementIds: [el.id], at, subject: end,
      message: lead
        ? `${issue} Candidate ${what} ${clip(nameOf(ctx, lead), 20)} is ${under ? "near the underside" : touch?.where === "side" ? "at its side" : "at its end face"}. ${loadPath}`
        : `${issue} Check for a missing seat, connection or cantilever.`,
      fix: { tool: "bim_run_script", hint: lead
        ? "Check the connection detail and reaction capacity. Proximity alone does not establish bearing."
        : measured.material === "steel"
          ? clip(`Verify ${name}'s supports and connection detail. A cantilever needs a supported root.`, 120)
          : "Verify the seat or framing connection. Accept this warning only for a confirmed cantilever." },
    });
  }
}

/** Missing type data must never revive a stale section from the beam itself. */
export function beamTypeReadIssue(rule: string): NonNullable<RuleDef["partialReadIssue"]> {
  return elementTypeReadIssue(rule, "beam");
}

function runSteelConnectivity(ctx: RuleContext, el: BimElement): void {
  if (el.kind !== "beam") return;
  const measured = beamEnds(ctx, el);
  // A missing section suppresses geometry checks, but cannot resolve conflicting
  // declarations. Pin that finding to the modelled line without inventing a body.
  const reading = measured ?? memberMaterial(ctx.model, el);
  const name = nameOf(ctx, el.id);
  if (reading.material === "conflict") {
    const point = measured ? null : beamLine(ctx, el.id)?.start;
    const at = measured?.ends[0].at ?? (point && { level: ctx.levelNameOf(el), x_ft: ft(point.x), y_ft: ft(point.y), z_ft: ft(point.z) });
    if (!at) return;
    const effect = measured ? "it is held to the precast bearing minimum until they agree" : "resolve the section before checking its ends";
    ctx.emit({
      rule: STEEL_CONNECTIVITY_RULE_ID, severity: "warning", elementIds: [el.id], at, subject: "material",
      message: clip(`${name}'s material conflicts (${reading.statements.join("; ")}): ${effect}`),
      fix: { tool: "bim_run_script", hint: clip(`set ${name}'s class, section and material to one material`, 120) },
    });
    return;
  }
  if (!measured) return;
  for (const { end, support, at } of measured.ends) {
    if (support.kind === "connected" && support.overlapMm !== undefined) {
      const measuredLength = depthText(support.overlapMm, unitSystemOf(ctx.model));
      ctx.emit({
        rule: STEEL_CONNECTIVITY_RULE_ID, severity: "warning", elementIds: [el.id, support.supportId], at, subject: `steel_connection:${end}`,
        message: clip(`${clip(name, 24)} bears ${measuredLength} on ${clip(nameOf(ctx, support.supportId), 24)} at its ${end}. Review the steel connection.`),
        fix: { tool: "bim_run_script", hint: "Verify the steel connection and load path against its detail. This overlap establishes no capacity." },
      });
    } else if (support.kind === "disconnected") {
      const candidate = support.nearbyPartId
        ? `. Candidate part ${clip(nameOf(ctx, support.nearbyPartId), 20)} below. Verify load path.`
        : "";
      const gap = `${name}'s ${end} ${support.why}: its centerline connects to nothing`;
      ctx.emit({
        rule: STEEL_CONNECTIVITY_RULE_ID, severity: "error", elementIds: support.supportId ? [el.id, support.supportId] : [el.id], at, subject: end,
        message: clip(gap, 160 - candidate.length) + candidate,
        fix: { tool: "bim_run_script", hint: clip(`Verify the ${end} connection, offset and support in ${END_LINK_KEYS[end]}. Naming it cannot close a gap.`, 120) },
      });
    } else if (support.kind === "ambiguous") {
      ctx.emit({
        rule: STEEL_CONNECTIVITY_RULE_ID, severity: "warning", elementIds: [el.id, ...support.supportIds], at, subject: `${end}-ambiguous`,
        message: clip(`${name}'s ${end} could connect to ${support.supportIds.map((id) => nameOf(ctx, id)).join(" or ")}`),
        fix: { tool: "bim_run_script", hint: clip(`name the one that carries it in ${END_LINK_KEYS[end]}`, 120) },
      });
    }
  }
}

/**
 * The beams a post stands on, by name order; empty when there is none. For a column with no footing or lower column
 * under its base (`supportBearings`): shares `meetsBeamTop` with the gravity load path's column-on-beam transfer.
 *
 * - In plan, the post's centre is on the beam or within the load path's bearing slack of it, and never past the
 *   post's own edge, so a small post clear of the beam does not count. The two outlines must also overlap in plan:
 *   a turned post off a beam's corner can be within the slack both ways and still touch no part of it.
 * - The post's base meets the beam's top within the overlap: at most struct.bearing_length's seat gap above it (a
 *   bearing pad) and the clash tolerance below it. The load path's 600 mm between bearing heights is for a beam's
 *   depth between two columns; here it would call a post a foot above a beam one that stands on it.
 * - On a sloped beam the post may be cut to the high or the low side of that overlap.
 */
function isPlainBeamWithBeamSection(elements: RuleContext["model"]["elements"], beam: Extract<BimElement, { kind: "beam" }>): boolean {
  if ((beam.classId && beam.classId !== "struct.beam") || memberSectionOutline(beam) || hasBeamEndCuts(beam)) return false;
  const sec = memberSectionOf(elements, beam);
  return sec !== null && (!isPrecastSection(sec) || sec.member === "beam");
}

function plainNamedBeamSeatOf(ctx: RuleContext, beam: Extract<BimElement, { kind: "beam" }>): BeamTopShape | null {
  if (!isPlainBeamWithBeamSection(ctx.model.elements, beam)) return null;
  const cache = ctx.once("struct.plain_named_beam_seats", () => {
    const byName = new Map<string, number>();
    for (const lvl of elementsOfKind(ctx.model.elements, "level")) {
      if (!byName.has(lvl.name)) byName.set(lvl.name, lvl.elevationMm);
    }
    return { levelByName: (name: string) => byName.get(name) ?? null, shapes: new Map<string, BeamTopShape | null>() };
  });
  if (cache.shapes.has(beam.id)) return cache.shapes.get(beam.id) ?? null;
  const built = beamSeatShapeOf(ctx.model.elements, beam, cache.levelByName);
  cache.shapes.set(beam.id, built);
  return built;
}

function postSeatGeometryOf(ctx: RuleContext, beam: Extract<BimElement, { kind: "beam" }>): { readonly pieces: readonly Convex[]; readonly frame: MemberFrame } | null {
  const plain = plainNamedBeamSeatOf(ctx, beam);
  if (plain) return plain;
  const member = memberOf(ctx, beam.id);
  return member?.frame ? { pieces: member.pieces, frame: member.frame } : null;
}

export function beamsUnderPost(ctx: RuleContext, post: FrameSupportColumn): string[] {
  const body = ctx.body(post.id);
  const el = ctx.model.elements[post.id];
  if (!body || el?.kind !== "column") return [];
  const postPieces = postContactPiecesOf(ctx.model.elements, el, body.pieces());
  if (postPieces.length === 0) return [];
  const settings = seatSettings(ctx);
  const { seatGapMm, tolMm } = settings;
  const slack = Math.min(BEARING_SLACK_MM, el.size.x / 2, el.size.y / 2);
  const { position: at, baseZMm: z } = post;
  // The slack is along and across each beam, so a beam running diagonally can be up to its diagonal away in x or y.
  const far = slack * Math.SQRT2 + EPS_MM;
  const reach = { min: { x: at.x - far, y: at.y - far, z: z - seatGapMm - EPS_MM }, max: { x: at.x + far, y: at.y + far, z: z + tolMm + EPS_MM } };
  const found = new Set<string>();
  const plainNamedIds = ctx.once("struct.plain_named_beam_ids", () =>
    elementsOfKind(ctx.model.elements, "beam")
      .filter((b) => isPlainBeamWithBeamSection(ctx.model.elements, b))
      .map((b) => b.id),
  );
  const candidateIds = new Set<string>();
  for (const near of ctx.obstaclesNear(reach)) {
    if (near.elementId && comparable(body, near)) candidateIds.add(near.elementId);
  }
  for (const id of plainNamedIds) {
    const near = ctx.body(id);
    if (!near || comparable(body, near)) candidateIds.add(id);
  }
  for (const id of candidateIds) {
    const beam = ctx.model.elements[id];
    if (!isEligiblePostCarrierBeam(ctx.model, post.id, beam) || !ctx.coexists(post.id, id)) continue;
    const seatGeom = postSeatGeometryOf(ctx, beam);
    if (!seatGeom) continue;
    if (meetsBeamTop(postPieces, z, seatGeom.pieces, seatGeom.frame, at, slack, settings)) found.add(id);
  }
  return [...found].sort();
}

/**
 * O(1) local check across `candidateBeamIds`: true iff exactly one measured beam among the post's
 * local candidates satisfies the gravity load path's default seat tolerances within its supported simple span.
 */
export function solverTransfersAmong(ctx: RuleContext, post: FrameSupportColumn, candidateBeamIds: readonly string[]): boolean {
  const body = ctx.body(post.id);
  const el = ctx.model.elements[post.id];
  if (!body || el?.kind !== "column") return false;
  const slack = Math.min(BEARING_SLACK_MM, el.size.x / 2, el.size.y / 2);
  const pieces = postContactPiecesOf(ctx.model.elements, el, body.pieces());
  if (pieces.length === 0) return false;
  let inSpanMatches = 0;
  let overhangingMatches = 0;
  for (const id of candidateBeamIds) {
    const beam = ctx.model.elements[id];
    const near = ctx.body(id);
    if ((near && !comparable(body, near)) || !isEligiblePostCarrierBeam(ctx.model, post.id, beam) || !ctx.coexists(post.id, id)) continue;
    if (!hasResolvedBeamDimensions(ctx.model.elements, beam)) continue;
    const seatGeom = postSeatGeometryOf(ctx, beam);
    if (!seatGeom) continue;
    if (meetsBeamTop(pieces, post.baseZMm, seatGeom.pieces, seatGeom.frame, post.position, slack, DEFAULT_POST_SEAT_TOLERANCES)) {
      if (seatTouchesSimpleSpan(pieces, post.baseZMm, seatGeom.pieces, seatGeom.frame, beam.start, beam.end, post.position, slack, DEFAULT_POST_SEAT_TOLERANCES)) {
        inSpanMatches++;
      } else {
        overhangingMatches++;
      }
      if (inSpanMatches + overhangingMatches > 1) return false;
    }
  }
  return inSpanMatches === 1 && overhangingMatches === 0;
}

/** Whether a single measured beam under `post` carries it only on a projecting overhang beyond the simple-beam span. */
export function postOverhangsSingleBeam(ctx: RuleContext, post: FrameSupportColumn, beamId: string): boolean {
  const body = ctx.body(post.id);
  const el = ctx.model.elements[post.id];
  const beam = ctx.model.elements[beamId];
  if (!body || el?.kind !== "column" || beam?.kind !== "beam") return false;
  const slack = Math.min(BEARING_SLACK_MM, el.size.x / 2, el.size.y / 2);
  const pieces = postContactPiecesOf(ctx.model.elements, el, body.pieces());
  const seatGeom = postSeatGeometryOf(ctx, beam);
  if (pieces.length === 0 || !seatGeom) return false;
  const settings = seatSettings(ctx);
  return meetsBeamTop(pieces, post.baseZMm, seatGeom.pieces, seatGeom.frame, post.position, slack, settings)
    && !seatTouchesSimpleSpan(pieces, post.baseZMm, seatGeom.pieces, seatGeom.frame, beam.start, beam.end, post.position, slack, settings);
}

/** A partial script read must hold every member kind a seat or a clash could be with. */
function membersReadIssue(rule: string): RuleDef["partialReadIssue"] {
  const checkType = beamTypeReadIssue(rule);
  return (model, subject, scope) => {
    const missing = (["beam", "column", "wall", "slab"] as const).filter((k) => !scope.holdsAll(k));
    if (missing.length) return `To run ${rule}, include ${missing.join(", ")} in reads.kinds or set reads.all to true.`;
    return checkType(model, subject, scope);
  };
}

// Both checks read adjacent solids. Cover the entire configurable seat gap
// when a support moves, including edits that remove the previous seat.
const MEMBER_OBSTACLES = { kinds: ["beam", "column", "wall", "slab"], paddingMm: SEAT_PARAMS.seat_gap_in.max * MM_PER_IN } as const;
// A steel end names a support it misses by up to NEAR_MM, or by twice the largest tolerance.
const CONNECTION_PADDING_MM = Math.max(NEAR_MM, MAX_TOLERANCE_IN * MM_PER_IN) + MAX_TOLERANCE_IN * MM_PER_IN;

// The load path also associates a column by its top level, even when its
// physical top is far below a beam. A moved or deleted column can therefore
// change a gap error to a free-end warning anywhere in the edit scope.
const SUPPORT_OBSTACLES = { ...MEMBER_OBSTACLES, paddingMm: CONNECTION_PADDING_MM, fullScopeOn: ["column"] } as const;

export function memberClashRule(pack: string): RuleDef {
  return {
    id: MEMBER_CLASH_RULE_ID,
    version: 3,
    pack,
    coordinationGroup: "structure",
    hardClash: true,
    pairsOnly: true,
    pairObstacles: MEMBER_OBSTACLES,
    severity: "error",
    title: "Structural members overlap away from a joint: a beam through a column, wall or another beam, or a beam rising above its slab",
    scope: "element",
    kinds: ["beam", "column"],
    params: {
      end_zone_in: { type: "number", default: 1, unit: "in", min: 0, max: 12, description: "An overlap that reaches within this distance of a member's end is a joint at that end (a seat or a framed end), not a clash." },
      check_slabs: { type: "boolean", default: true, description: "Report a beam that rises above the top of a slab it crosses. A beam embedded in a slab from below is never reported." },
    },
    limits: "The overlap depth is the check's clash tolerance (checks.clashReport `tolerance`, default 1/2 in.). A beam or column through a wall opening nothing fills (a beam pocket) meets no wall; a script sees the pocket only when its reads include opening. A beam or column wholly in the studs of a wall isn't a clash either, when a layer of the wall's layer set says it is stud space (rendering.defineLayerSet `studSpace`, or a material of category framing); a script sees a wall type's layers only when its reads include element_type. Boring, notching and nailing of the studs and plates aren't checked.",
    run: runMemberClash,
  };
}

export function bearingLengthRule(pack: string): RuleDef {
  return {
    id: BEARING_LENGTH_RULE_ID,
    version: 5,
    pack,
    coordinationGroup: "structure",
    pairsOnly: true,
    pairObstacles: SUPPORT_OBSTACLES,
    severity: "error",
    title: "Precast beam end (or a steel end said to be seated) on less than its minimum bearing (ACI 318-19 16.2.6.2: clear span/180, at least 3 in.), or a non-steel end apart from the column, or the plate on it, that should carry it",
    scope: "element",
    kinds: ["beam"],
    reads: ["element_type", "service_catalog"],
    params: BEARING_PARAMS,
    limits: "The ACI criterion is for precast seats. An explicitly seated steel end or check_steel uses the threshold only to request a connection review. It establishes no connection capacity. Other steel ends are struct.steel_connectivity's. An end on a plate, itself a beam, needs only to meet it: the length of a timber seat, a birdsmouth and a tie are not checked. A level wood plate up to 4 in. thick is followed down to what carries it: a stud, wall, slab or beam under the end, or one within 4 ft on each side. An end between two supports is accepted by position alone. Plate bending is never checked, and no code limit is applied: studs over 16 in. apart, or a single plate, get a note for the engineer. A sloped plate, or one on parts, is not followed. A column more than 12 in. below the member and not tied to its level is not read as its support.",
    partialReadIssue: membersReadIssue(BEARING_LENGTH_RULE_ID),
    run: runBearingLength,
  };
}

/** A beam end with no seat, no member it frames into and no column, or on a wood plate that nothing carries on one side of it: a warning under its own id, since it may be a cantilever. */
export function beamEndUnsupportedRule(pack: string): RuleDef {
  return {
    id: BEAM_END_UNSUPPORTED_RULE_ID,
    version: 7,
    pack,
    coordinationGroup: "structure",
    pairsOnly: true,
    pairObstacles: SUPPORT_OBSTACLES,
    severity: "warning",
    title: "Beam end with no verified support, or on a wood plate that nothing carries on one side. Check the seat, framing connection or cantilever",
    scope: "element",
    kinds: ["beam"],
    reads: ["element_type", "service_catalog"],
    params: {
      candidate_part_ids: {
        type: "string_list", default: [],
        description: "Also review these generic part instance IDs at unresolved beam ends. No change to classes, clash roles, support or capacity.",
      },
    },
    limits: `What counts as a seat or a framed end is set on ${BEARING_LENGTH_RULE_ID} (seat_gap_in, end_zone_in, check_steel) with the check's clash tolerance, and a steel end's reach on ${STEEL_CONNECTIVITY_RULE_ID}, so the rules read each beam end alike. An end said to be free (struct.end_condition_start or _end), or one tip of a Cantilever with a supported root, is not reported. Declaring both ends free does not establish support. Include part and part_type in script reads to follow a steel end through clips and framing parts, and to identify structural parts or selected generic instances near the underside, or against the end face or side of a member that is not steel. Another member that touches the end there is named too, unless it ends at the same place, as another ply does. An end that touches something isn't said to stop short of a stud below it. Proximity does not establish bearing or capacity. Turn this rule off to stop reporting free ends.`,
    partialReadIssue: membersReadIssue(BEAM_END_UNSUPPORTED_RULE_ID),
    run: runBeamEndUnsupported,
  };
}

/** A steel beam end whose analytical centerline misses its support, or could reach more than one. */
export function steelConnectivityRule(pack: string): RuleDef {
  return {
    id: STEEL_CONNECTIVITY_RULE_ID,
    version: 2,
    pack,
    coordinationGroup: "structure",
    pairsOnly: true,
    pairObstacles: SUPPORT_OBSTACLES,
    severity: "error",
    title: "Steel beam end whose analytical centerline misses the support it runs to (error), or has a partial overlap on top, rival supports or conflicting materials (warnings)",
    scope: "element",
    kinds: ["beam"],
    reads: ["element_type", "service_catalog"],
    params: CONNECTIVITY_PARAMS,
    limits: `Geometric inference from member centerlines and solids, or an explicit struct.start_support or struct.end_support. Naming a support does not waive the geometric tolerance. An end may also meet its support through parts classed struct.framing_part that touch it: a clip up to 24 in. long to a column or along a beam, or a frame part that leads by contact to a column, footing, pedestal, anchor assembly or floor, or that stands on its own level at least 4 ft tall. Touching means the solids are within 1 mm (about 1/32 in.). Everything on the way must stand at the same time as the beam. A part known only by an outline is not followed. A wall that a member runs along holds its end only on its top, against its face, or as the bearing of a lintel. Include part, part_type and opening in script reads for these. Contact proves no bolt, weld or strength. It checks no moment restraint, capacity, connection design or whether the support itself is carried. Members with different struct.separation_group values never connect. An end with no support near it is ${BEAM_END_UNSUPPORTED_RULE_ID}'s.`,
    partialReadIssue: membersReadIssue(STEEL_CONNECTIVITY_RULE_ID),
    run: runSteelConnectivity,
  };
}
