// SPDX-License-Identifier: Apache-2.0
import { elementPlacementOf, elementsOfKind, hostedIds, lengthText, levelOf, measuredValue, pathLength, planHostHoles, pointAtStation, profileElevationAt, quantityText, surfaceFaceRow, wallBodyProfile, type BimElement, type UnitSystem, type Vec2 } from "@permitzip/bim-kernel";
import { resolveStructuralEdition } from "@permitzip/bim-pack/runtime";
import { codeRecordFor, codeRecordIds, type CodeRecordRead } from "../code-record";
import { frameSupportsOf, type FrameFooting } from "../frame";
import { structuralLoadingStandardOfRecord, type StructuralLoadingStandardRead } from "../governing-loading-standard";
import { gravityTransferOf } from "../gravity-transfer/transfer-from-model";
import type { WallLeaving } from "../gravity-transfer/transfer-engine";
import { isGravityTransfer } from "../gravity-transfer/transfer-settings";
import { foundationsUnder } from "../load-path";
import { storyDesign, type StoryDriftRead } from "./lateral-stories";
import { ftaoGoverning, ftaoWall, perforatedWall, type FtaoWall, type WallOpening } from "./shear-wall-methods";
import { openingsOf } from "../wood-framing/wall-framing-from-model";
import { LB_N, PLF_N_PER_MM, PSF_N_PER_MM2, segmentDead, segmentOverturning, type SegmentDead } from "./lateral-demand";
import { diaphragmOpenings, type DiaphragmOpeningDemand } from "./diaphragm-openings";
import { collectorAlong, OUTER_SLACK_MM, solveStoryCase, type DiaphragmSection, type DiaphragmSpan, type PointLoad, type StoryCaseInput, type StoryLine } from "./lateral-engine";
import { lineShares, sdpwsDesign, usesSdpws, type DiaphragmDeflectionRead, type SegmentDeflection } from "./lateral-design";
import { alongOf, extentAlong, fullHeightPieces, perpOf, perpRange, type DiaphragmShape, type LateralDirection } from "./lateral-geometry";
import { storyForces, wallCarriers, withStoryForces, type StoryForce } from "./story-forces";
import { distributionIn, isLateralSystem, LATERAL_SYSTEM_CLASS, readLateralSettings, type LateralDiaphragmSpec, type LateralSettings, type LateralWallType } from "./lateral-settings";
import { SDPWS_RULE, SDPWS_RULES, wallAspectOf, wallBlocked } from "./sdpws";

/**
 * A lateral system read from the model: the diaphragms, lines and segments
 * found from the elements it names, each load case worked down the building,
 * and the demands, capacity checks and findings.
 *
 * Geometry (what is where), demand (statics on the stated forces) and capacity
 * (stated allowables compared with the demands) are worked out in that order
 * and kept apart in the read.
 *
 * Rules, each a documented assumption:
 *
 * - A segment is a full-height piece of a listed wall between its openings
 *   (the segmented method), or the whole wall where the engineer states that
 *   it is perforated or transfers force around its openings
 *   (`shear-wall-methods.ts`): such a wall is one segment, alone in its line,
 *   and its unit shear is its force over an effective length. A segment
 *   steeper than its type's stated greatest aspect ratio (height over length)
 *   is not counted; with no ratio stated every piece counts, and that is
 *   reported.
 * - A line's walls must run in its direction (within 5°). The line is where
 *   its walls are, weighted by length; a wall off it is treated as on it.
 * - A line's force is shared by its counted segments by length (the same
 *   construction is assumed along a line; a line mixing types is reported). A
 *   line whose walls are all SDPWS assemblies is shared in proportion to their
 *   capacities instead (SDPWS 4.3.5.5.1, exception 1).
 * - A rigid diaphragm's lines are springs as stiff as their counted length:
 *   an assumption the engineer elects with `rigid`.
 * - A segment holds up its line's diaphragm only where it is under it in plan.
 *   One wholly past the diaphragm's edge, or under a hole, is not counted: it
 *   would need a drag strut the model doesn't show, and its share goes to the
 *   line's other segments. One partly under it is counted whole (its own top
 *   plate drags the force along it) and the length past the edge is reported.
 *   With none under it, the line takes nothing from that diaphragm.
 * - Each segment's base stands on the listed diaphragm at its level (within
 *   the floor zone) where it is over it: its shear is a load on that
 *   diaphragm, where the line is. Where it is not over one, its shear goes to
 *   the footing under it; a segment partly over each splits by length (the
 *   sill's shear is even along it). With neither, that shear reaches nothing.
 * - A segment's dead load is its stated wall weight and the gravity transfer's
 *   dead load that leaves the wall within it, each where it leaves (a load
 *   over an opening at the opening's jambs). Its chords carry the factored
 *   dead load with the overturning, so a load a counted segment above has
 *   taken comes down in the chords and is not taken again below: each load is
 *   counted once. A load above in a piece that is not counted comes down as
 *   the transfer carries it.
 * - Each segment end's chord force goes down: to the end of a segment of the
 *   storey below within 150 mm, the nearest (added to its own), else through a wall below
 *   (a post and a tie are needed in it; reported), else to the footing under
 *   it, else to nothing (a discontinuity).
 * - Force cases are each direction's wind and seismic as stated; a rigid
 *   diaphragm with a stated eccentricity adds accidental torsion both ways,
 *   as two cases. No case is combined with another, and nothing is factored
 *   but the resisting dead load, by the factor the engineer states.
 */

type Elements = Readonly<Record<string, BimElement>>;

/** A line's base or top this far from a diaphragm's level is on it. */
export const LATERAL_FLOOR_ZONE_MM = 600;
/** A chord this close in plan to a segment end below lands on it. */
export const CHORD_ALIGN_MM = 150;
const PLAN_SLACK_MM = 25;
const PARALLEL_COS = Math.cos((5 * Math.PI) / 180);

export type ForceKind = "wind" | "seismic";

export interface LateralCase {
  /** "x-wind", "y-seismic+e", "y-seismic-e". */
  readonly id: string;
  readonly dir: LateralDirection;
  readonly kind: ForceKind;
  /** +1 or -1 for accidental torsion; 0 for none. */
  readonly torsion: -1 | 0 | 1;
  /** How this case takes each semi-rigid diaphragm: its id ends /f, /r or one letter for each. */
  readonly taken?: Readonly<Record<string, "flexible" | "rigid">>;
}

export interface LateralSegment {
  readonly id: string;
  readonly lineId: string;
  readonly wallId: string;
  readonly typeId: string;
  readonly a: Vec2;
  readonly b: Vec2;
  /** Along the line's direction. */
  readonly t0: number;
  readonly t1: number;
  readonly lengthMm: number;
  readonly heightMm: number;
  readonly baseZ: number;
  readonly topZ: number;
  readonly aspect: number;
  readonly counted: boolean;
  readonly why: string | null;
  /** Its dead load, unfactored: its stated wall weight, and the gravity transfer's dead load no segment above has taken. */
  readonly dead: SegmentDead;
  /** Its share of its line's force: by length, or by capacity in a line of SDPWS walls. Zero when it is not counted. */
  readonly share: number;
  /** What its base shear goes to, by share of its length (shares add to 1); empty when it is not counted. */
  readonly base: readonly SegmentBase[];
  /** Its force over this is the unit shear its sheathing is checked for, mm: its length, less for a wall taken whole. */
  readonly effectiveMm: number;
  /** A wall with openings taken as one shear wall; absent for a full-height piece. */
  readonly whole?: WholeWall;
}

export type WholeWall =
  | { readonly method: "perforated"; readonly openingAreaMm2: number; readonly pieces: readonly { readonly t0: number; readonly t1: number; readonly counts: number }[]; readonly co: number; readonly sumBMm: number }
  | { readonly method: "ftao"; readonly openingAreaMm2: number; readonly pieces: readonly { readonly t0: number; readonly t1: number; readonly counts: number; /** Its unit shear for a unit force on the wall, per foot. */ readonly shearPerUnit?: number }[]; readonly sillMm: number; readonly governs: string; readonly strapMost: number; readonly straps: FtaoWall["straps"] };

export interface SegmentBase {
  readonly share: number;
  readonly on: { readonly kind: "diaphragm"; readonly id: string } | { readonly kind: "foundation"; readonly at: Vec2 } | { readonly kind: "nothing"; readonly at: Vec2 };
}

export interface LateralLine {
  readonly id: string;
  readonly dir: LateralDirection;
  readonly diaphragmId: string;
  readonly position: number;
  readonly walls: readonly string[];
  readonly segments: readonly LateralSegment[];
  readonly countedLengthMm: number;
  readonly baseZ: number;
  readonly topZ: number;
  /** What it stands on: a diaphragm, the footings, both (each segment's `base` says which), or why nothing. */
  readonly standsOn: { readonly kind: "diaphragm"; readonly id: string } | { readonly kind: "foundation" } | { readonly kind: "mixed"; readonly on: readonly string[] } | { readonly kind: "nothing"; readonly why: string };
}

export interface LateralDiaphragm {
  readonly id: string;
  readonly kind: "floor" | "roof";
  readonly levelId: string | null;
  readonly z: number;
  readonly distribution: LateralDiaphragmSpec["distribution"];
  readonly shape: DiaphragmShape;
  readonly areaMm2: number;
  /** A sloped roof: the greatest slope (rise over run) of its edge chords for load in each direction. */
  readonly chordSlope?: { readonly x: number; readonly y: number };
}

export interface SegmentDemand {
  readonly segmentId: string;
  readonly caseId: string;
  /** N, magnitude. */
  readonly shear: number;
  /** N/mm. */
  readonly unitShear: number;
  readonly tension: number;
  readonly compression: number;
  /** Chord forces arriving from the storey above at each end, already in `tension`/`compression` totals. */
  readonly fromAbove: { readonly tension: number; readonly compression: number };
  readonly overturning: number;
  /** The segment's own factored dead load's moment about the chord it rocks onto, the less of the two ways, N·mm. */
  readonly resisting: number;
  /** The segment's own factored dead load, N, shared by its chords. */
  readonly dead: number;
}

/**
 * A vertical force at a chord or footing in one load case, N, compression positive and uplift negative: as the case is
 * stated (`asStated`) and with the case reversed (`reversed`). Each is simultaneous: every chord's force in it acts at
 * once, so forces landing on one footing add with their signs. The case's envelope is the worse of the two. Each is
 * gravity plus lateral under the stated resisting dead load factor; `dead` is the factored dead load in both, so
 * `asStated - dead` is the lateral part, and `reversed - dead` its negative.
 */
export interface SignedVertical { readonly asStated: number; readonly reversed: number; readonly dead: number }

export interface ChordPath {
  readonly from: string;
  readonly caseId: string;
  readonly at: Vec2;
  readonly z: number;
  /** Envelope over the case both ways: the greatest uplift and compression at this chord, N, magnitudes. */
  readonly tension: number;
  readonly compression: number;
  readonly vertical: SignedVertical;
  /** Where it went. */
  readonly to: { readonly kind: "segment"; readonly id: string } | { readonly kind: "through_wall"; readonly id: string } | { readonly kind: "foundation"; readonly id: string } | { readonly kind: "missing"; readonly why: string };
}

export interface FoundationReaction {
  readonly id: string;
  readonly caseId: string;
  /** N, signed in each direction, as the case is stated: reversed, both change sign. Simultaneous with `vertical`. */
  readonly shearX: number;
  readonly shearY: number;
  /** The net vertical force from every chord landing on it at once, each way. */
  readonly vertical: SignedVertical;
  /** Envelope over the case both ways, N, magnitudes: max(0, -vertical) and max(0, vertical). */
  readonly uplift: number;
  readonly compression: number;
  readonly from: readonly string[];
}

export interface LineCaseResult {
  readonly lineId: string;
  readonly caseId: string;
  /** N, signed along the line. */
  readonly force: number;
  /** Diaphragm unit shear at the line, N/mm. */
  readonly diaphragmShear: number;
  /** Collector force, N, factored by the stated collector factor; null where not worked out. */
  readonly collector: { readonly force: number; readonly at: number } | null;
}

export interface CaseEquilibrium {
  readonly caseId: string;
  /** Total stated force in the case's direction, N. */
  readonly applied: number;
  /** Base shear reaching footings, in the case's direction. */
  readonly atFoundations: number;
  /** Shear that reaches nothing. */
  readonly unresolved: number;
  readonly residual: number;
  /** Net shear across, at the footings (torsion's couples cancel): should be 0. */
  readonly across: number;
  readonly vertical: VerticalEquilibrium;
}

/** Vertical statics of a case, N, down positive: each counted segment's factored dead load, found again at the footings. */
export interface VerticalEquilibrium {
  /** The factored dead load in the counted segments, each load once. The overturning couples add nothing to it. */
  readonly dead: number;
  /** Every footing's net vertical added, each way. */
  readonly atFoundations: { readonly asStated: number; readonly reversed: number };
  readonly unresolved: { readonly asStated: number; readonly reversed: number };
  /** dead less the other two: zero to rounding. */
  readonly residual: { readonly asStated: number; readonly reversed: number };
}

export interface CapacityCheck {
  readonly what: "unit_shear" | "hold_down" | "sill_anchorage" | "diaphragm" | "aspect" | "chord" | "collector" | "diaphragm_aspect" | "diaphragm_deflection" | "drift"
    | "plate_uplift" | "opening_strap" | "toe_nail" | "cantilever_aspect" | "cantilever_length" | "torsional_aspect" | "story_strength" | "story_drift" | "diaphragm_opening" | "opening_tie";
  readonly subject: string;
  /** The wall or diaphragm it is about, where the subject is not itself an element. */
  readonly elementId?: string;
  readonly kind: ForceKind | "any";
  readonly demand: number;
  /** The stated allowable in the same units, or null when not stated. */
  readonly capacity: number | null;
  readonly unit: "plf" | "lb" | "ratio" | "in" | "ft";
  readonly ratio: number | null;
  readonly status: "ok" | "over" | "not_stated" | "refused";
  readonly source: string | null;
  /** How a capacity or a deflection was worked out from what is stated, factor by factor; or why it was not. */
  readonly how?: string | null;
}

export interface LateralFinding {
  readonly code: string;
  readonly severity: "error" | "warning" | "info";
  readonly message: string;
  readonly ids: readonly string[];
  readonly at?: Vec2;
  readonly z?: number;
}

export interface LateralSystemRead {
  readonly id: string;
  readonly settings: LateralSettings;
  readonly codeOfRecord: { readonly ok: boolean; readonly text: string };
  readonly cases: readonly LateralCase[];
  readonly diaphragms: readonly LateralDiaphragm[];
  readonly lines: readonly LateralLine[];
  readonly segments: readonly LateralSegment[];
  readonly demands: readonly SegmentDemand[];
  readonly lineResults: readonly LineCaseResult[];
  readonly spans: readonly (DiaphragmSpan & { readonly diaphragmId: string; readonly caseId: string })[];
  /** Where each diaphragm's shear over its depth is greatest, away from openings, case by case. */
  readonly sections: readonly (DiaphragmSection & { readonly diaphragmId: string; readonly caseId: string })[];
  /** The sheathing beside each opening through a diaphragm, and the tie along its edge, case by case. */
  readonly openings: readonly (DiaphragmOpeningDemand & { readonly diaphragmId: string; readonly caseId: string })[];
  readonly chords: readonly ChordPath[];
  readonly foundations: readonly FoundationReaction[];
  readonly equilibrium: readonly CaseEquilibrium[];
  readonly torsion: readonly { readonly diaphragmId: string; readonly caseId: string; readonly rigidity: { readonly x: number | null; readonly y: number | null } | null; readonly moment: number }[];
  readonly capacity: readonly CapacityCheck[];
  /** The SDPWS Code of Record, when a wall type or diaphragm is designed by it; null when none is. */
  readonly sdpws: CodeRecordRead | null;
  readonly deflections: readonly SegmentDeflection[];
  readonly diaphragmDeflections: readonly DiaphragmDeflectionRead[];
  /** Each story's drift, with its walls' and its diaphragm's parts apart, and its torsional irregularity. */
  readonly storyDrifts: readonly StoryDriftRead[];
  readonly findings: readonly LateralFinding[];
  readonly signatures: { readonly geometry: string; readonly forces: string; readonly capacities: string };
  readonly review: { readonly state: "none" | "current" | "stale"; readonly changed: readonly ("geometry" | "forces" | "capacities")[]; readonly by: string | null; readonly date: string | null; readonly source: string | null };
  /** No error and no check refused: every force reaches a footing, nothing unreadable, the code of record confirmed. */
  readonly complete: boolean;
  readonly dependsOn: readonly string[];
}

function digest(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}
const r1 = (v: number) => Math.round(v * 10) / 10;

export function lateralReviewSignatures(
  { settings, diaphragms, lines, segments, chords }: Pick<LateralSystemRead, "settings" | "diaphragms" | "lines" | "segments" | "chords">,
  standard: Pick<StructuralLoadingStandardRead, "status" | "edition" | "sourceReference" | "adoptedAs">,
  supports?: { readonly byBase: ReadonlyMap<SegmentBase, readonly FrameFooting[]>; readonly pads: ReadonlyMap<string, FrameFooting> },
  sdpws?: CodeRecordRead | null,
): LateralSystemRead["signatures"] {
  // A footing can move without losing the reaction. Record only receiving pads, independent of labels and model order.
  const point = (p: Vec2) => [r1(p.x), r1(p.y)];
  const pads = supports ? [...supports.pads.entries()].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([id, pad]) => {
    // Match the same receiver order regardless of the order elements were loaded.
    const angle = ((pad.rotationDeg % 360) + 360) % 360;
    return [id, point(pad.position), r1(pad.topZMm), angle, pad.outline?.map(point) ?? point(pad.size)];
  }) : [];
  const geometry = digest(JSON.stringify([
    diaphragms.map((d) => [d.id, d.distribution, d.shape.outline.map((p) => [r1(p.x), r1(p.y)]), d.shape.holes.map((hole) => hole.map((p) => [r1(p.x), r1(p.y)])), r1(d.z)]),
    lines.map((l) => [l.id, l.dir, l.diaphragmId, r1(l.position), l.standsOn.kind, l.standsOn.kind === "diaphragm" ? l.standsOn.id : null, l.segments.map((s) => [s.id, r1(s.t0), r1(s.t1), r1(s.baseZ), r1(s.topZ), s.counted, s.base.map((b) => [b.on.kind, b.on.kind === "diaphragm" ? b.on.id : supports?.byBase.get(b)?.map((p) => p.id).sort() ?? null, Math.round(b.share * 1000)])])]),
    // A reversal swaps start and end connections without changing sorted extents.
    segments.map((s) => [s.id, r1(s.a.x), r1(s.a.y), r1(s.b.x), r1(s.b.y)]),
    // Only what a system has: a review recorded before these existed keeps its digest.
    ...(segments.some((s) => s.whole) ? [segments.flatMap((s) => (s.whole ? [[s.id, s.whole.method, r1(s.effectiveMm), s.whole.pieces.map((p) => [r1(p.t0), r1(p.t1)])]] : []))] : []),
    ...(diaphragms.some((d) => d.chordSlope) ? [diaphragms.map((d) => d.chordSlope ?? null)] : []),
    chords.map((c) => [c.from, c.to.kind, "id" in c.to ? c.to.id : ""]).filter((_, i, a) => a.findIndex((x) => x[0] === _[0] && x[1] === _[1]) === i),
    ...(pads.length ? [pads] : []),
  ]));
  const forcesSig = digest(JSON.stringify([standard.status, standard.edition, standard.sourceReference, standard.adoptedAs, settings.basis, settings.diaphragms.map((d) => [d.id, d.forces, d.eccentricity ?? null]), settings.options, segments.map((s) => [r1(s.dead.force), Math.round(s.dead.moment / 1000)])]));
  const capSig = digest(JSON.stringify([settings.wallTypes, segments.map((s) => [s.id, s.typeId]), settings.diaphragms.map((d) => d.allowable ?? null),
    // Only what a system states: a review recorded before these existed keeps its digest.
    ...(sdpws || settings.diaphragms.some((d) => d.chordCapacity || d.collectorCapacity) ? [settings.diaphragms.map((d) => [d.sdpws ?? null, d.chordCapacity ?? null, d.collectorCapacity ?? null]), sdpws?.ok ? [sdpws.record.edition, sdpws.record.source] : null] : []),
    ...(settings.diaphragms.some((d) => d.openingTie) ? [settings.diaphragms.map((d) => d.openingTie ?? null)] : [])]));
  return { geometry, forces: forcesSig, capacities: capSig };
}

/** Steps along a roof edge: fine enough that a ridge between two of them can't hide the slope either side. */
const EDGE_STEPS = 24;
/** The greatest slope of a roof's edges that run along an axis: what its diaphragm chords there climb. Zero where its faces can't be read. */
function edgeSlope(elements: Elements, roof: BimElement, outline: readonly Vec2[], along: LateralDirection): number {
  const row = surfaceFaceRow(roof.kind);
  let most = 0;
  outline.forEach((p, i) => {
    const q = outline[(i + 1) % outline.length] as Vec2;
    const len = Math.hypot(q.x - p.x, q.y - p.y);
    if (len < 1 || Math.abs(along === "x" ? q.x - p.x : q.y - p.y) < 0.7 * len) return;
    let before: number | null = null;
    for (let k = 0; k <= EDGE_STEPS; k++) {
      const t = k / EDGE_STEPS;
      const z = row?.faceAt(roof, elements, { x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t })?.underside ?? null;
      if (z !== null && before !== null) most = Math.max(most, (Math.abs(z - before) * EDGE_STEPS) / len);
      before = z;
    }
  });
  return Math.round(most * 1e4) / 1e4;
}

const readCache = new WeakMap<Elements, Map<string, LateralSystemRead | null>>();

export function lateralSystemOf(elements: Elements, el: BimElement, units: UnitSystem = "imperial"): LateralSystemRead | null {
  if (!isLateralSystem(el)) return null;
  let byEl = readCache.get(elements);
  if (!byEl) readCache.set(elements, (byEl = new Map<string, LateralSystemRead | null>()));
  const key = `${el.id}|${units}`;
  if (byEl.has(key)) return byEl.get(key) ?? null;
  const read = readSystem(elements, el, units);
  byEl.set(key, read);
  return read;
}

/** Every lateral system in the model, by id. */
export function lateralSystems(elements: Elements): BimElement[] {
  return elementsOfKind(elements, "component").filter((c) => c.kind === "component" && c.classId === LATERAL_SYSTEM_CLASS).sort((a, b) => a.id.localeCompare(b.id));
}

function diaphragmOf(elements: Elements, id: string, distribution: LateralDiaphragmSpec["distribution"]): LateralDiaphragm | string {
  const el = elements[id];
  if (!el) return `diaphragm ${id} is not in the model`;
  const level = levelOf(elements, el);
  const z0 = level?.elevationMm ?? 0;
  if (el.kind === "slab") {
    // Its own holes and the voids hosted in it (an add-on's shaft or slab opening), as its plan reads them.
    const shape = { outline: el.outline, holes: planHostHoles(elements, el) };
    return { id, kind: "floor", levelId: level?.id ?? null, z: z0, distribution, shape, areaMm2: 0 };
  }
  const face = surfaceFaceRow(el.kind);
  if (face?.role === "roof") {
    const outline = face.footprint(el, elements) ?? [];
    if (outline.length < 3) return `roof ${id} has no plan outline to read`;
    const raw = "values" in el ? (el as { values?: Record<string, unknown> }).values?.["architecture.base_offset_mm"] : undefined;
    const base = typeof raw === "number" && Number.isFinite(raw) ? raw : 0;
    const chordSlope = { x: edgeSlope(elements, el, outline, "y"), y: edgeSlope(elements, el, outline, "x") };
    return { id, kind: "roof", levelId: level?.id ?? null, z: z0 + base, distribution, shape: { outline, holes: planHostHoles(elements, el) }, areaMm2: 0, ...(chordSlope.x > 0.001 || chordSlope.y > 0.001 ? { chordSlope } : {}) };
  }
  return `${id} is a ${el.kind}, not a floor slab or a roof: it can't be a diaphragm`;
}

function wallGeom(elements: Elements, w: BimElement & { kind: "wall" }) {
  const level = levelOf(elements, w);
  const z0 = level?.elevationMm ?? 0;
  const profile = wallBodyProfile(w);
  const base = profile ? Math.max(...profile.map((p) => p.baseMm)) : 0;
  const top = profile ? Math.min(...profile.map((p) => p.topMm)) : w.height;
  return { baseZ: z0 + base, topZ: z0 + top, length: Math.hypot(w.end.x - w.start.x, w.end.y - w.start.y) };
}

/** The story forces `options.loads` asks for, from the listed diaphragms and the walls standing between them. */
function workedForces(elements: Elements, settings: LateralSettings, dependsOn: Set<string>): { readonly forces: readonly StoryForce[]; readonly findings: readonly LateralFinding[] } {
  const loads = settings.options.loads;
  if (!loads) return { forces: [], findings: [] };
  const diaphragms = settings.diaphragms.flatMap((d) => {
    const read = diaphragmOf(elements, d.id, d.distribution);
    if (typeof read === "string") return [];
    const el = elements[d.id];
    const row = el && read.kind === "roof" ? surfaceFaceRow(el.kind) : undefined;
    return [{ id: read.id, kind: read.kind, z: read.z, shape: read.shape, ...(el && row ? { topAt: (p: Vec2) => row.faceAt(el, elements, p)?.top ?? null } : {}) }];
  });
  const listed = new Set(settings.lines.flatMap((l) => l.walls.map((w) => w.wall)));
  const weighs = loads.seismic?.wallPsf !== undefined;
  const bases: number[] = [];
  const unmeasured: string[] = [];
  const walls = elementsOfKind(elements, "wall").flatMap((w) => {
    if (w.kind !== "wall") return [];
    const g = wallGeom(elements, w);
    if (listed.has(w.id) && (!w.placement || w.placement.kind === "line")) bases.push(g.baseZ);
    if (!weighs) return [];
    // A curved wall still weighs on the diaphragm, even though only straight walls resist.
    // Locate its carrier halfway along the actual path, including any station origin.
    const path = w.placement?.kind === "path" ? elementPlacementOf(elements, w)?.placement : undefined;
    let at = { x: (w.start.x + w.end.x) / 2, y: (w.start.y + w.end.y) / 2 };
    if (path?.kind === "path") {
      const station = (path.startStationMm ?? 0) + pathLength(path) / 2;
      at = pointAtStation(path, station)?.point ?? at;
      const offset = profileElevationAt(path, station);
      g.baseZ += offset;
      g.topZ += offset;
    }
    // Another building's walls weigh nothing here, and a change to one is no change to these forces.
    if (wallCarriers(diaphragms, { at, ...g }).length === 0) return [];
    dependsOn.add(w.id);
    for (const h of hostedIds(elements, w.id)) dependsOn.add(h);
    // The common panel height locates the carriers. Weight follows the whole
    // face, including rakes and base steps, less the clipped union of its voids.
    const netM2 = measuredValue(elements, w.id, "qto.area_net");
    if (netM2 === null) {
      unmeasured.push(w.id);
      return [];
    }
    return [{ id: w.id, at, baseZ: g.baseZ, topZ: g.topZ, areaMm2: netM2 * 1e6 }];
  });
  if (!bases.length) return { forces: [], findings: [] };
  const result = storyForces({ loads: unmeasured.length ? { wind: loads.wind } : loads, diaphragms, walls, baseZ: Math.min(...bases) });
  if (!unmeasured.length) return result;
  return { forces: result.forces, findings: [...result.findings, {
    code: "loads-wall-unmeasured", severity: "error", ids: unmeasured,
    message: "The net area of these walls could not be measured. Check their profiles and openings before calculating seismic forces.",
  }] };
}

interface WallHit { readonly id: string; readonly a: Vec2; readonly b: Vec2; readonly baseZ: number; readonly topZ: number; readonly half: number }

function readSystem(elements: Elements, el: BimElement, units: UnitSystem): LateralSystemRead {
  const { settings: stated, problems } = readLateralSettings(el);
  const findings: LateralFinding[] = [];
  const dependsOn = new Set<string>();
  const worked = workedForces(elements, stated, dependsOn);
  findings.push(...worked.findings);
  const settings = withStoryForces(stated, worked.forces);
  for (const p of problems) findings.push({ code: "unreadable", severity: "error", ids: [el.id], message: `${el.id}: ${p}. Restate it.` });
  if (!settings.basis) findings.push({ code: "no-basis", severity: "error", ids: [el.id], message: "No force basis is stated (ASD or strength): forces and capacities can't be compared. State the basis with its source." });

  // The code of record: the forces, or the pressures and weights they are worked out from, are stated under it.
  const std = structuralLoadingStandardOfRecord({ elements });
  // The record it reads, so editing or withdrawing it reruns the checks and the sheet.
  for (const r of elementsOfKind(elements, "determination")) if (r.kind === "determination" && r.determination.key === std.determinationKey) dependsOn.add(r.id);
  const resolved = std.status === "recorded" ? resolveStructuralEdition("asce7", { instrument: "ASCE 7", edition: std.edition ?? "", confirmed: true, ...(std.sourceReference ? { sourceReference: std.sourceReference } : {}) }) : null;
  const codeOk = resolved?.ok === true;
  const codeText = resolved?.ok ? `ASCE 7-${resolved.edition.slice(2)} recorded (${resolved.source}); the forces, or the pressures and weights behind them, are the engineer's under it` : (resolved && !resolved.ok ? resolved.reason : std.message);
  if (!codeOk) findings.push({ code: "code-of-record", severity: "error", ids: [el.id], message: `${codeText} Capacities are not compared until the ASCE 7 Code of Record is confirmed.` });

  // The SDPWS edition, only where a wall or a diaphragm is designed by it.
  const sdpws = usesSdpws(settings) ? codeRecordFor(elements, "sdpws", SDPWS_RULE, SDPWS_RULES) : null;
  if (sdpws) for (const id of codeRecordIds(elements, "sdpws")) dependsOn.add(id);
  if (sdpws && !sdpws.ok) findings.push({ code: "sdpws-record", severity: "error", ids: [el.id], message: `${sdpws.reason} The SDPWS shear walls and diaphragms are not checked, and no other edition is used in its place.` });

  // Geometry: diaphragms.
  const diaphragms: LateralDiaphragm[] = [];
  for (const d of settings.diaphragms) {
    const read = diaphragmOf(elements, d.id, d.distribution);
    dependsOn.add(d.id);
    for (const h of hostedIds(elements, d.id)) dependsOn.add(h);
    if (typeof read === "string") {
      findings.push({ code: "diaphragm-unread", severity: "error", ids: [el.id, d.id], message: `${read}: its force reaches nothing.` });
      continue;
    }
    diaphragms.push(read);
  }
  const byDiaphragm = new Map(diaphragms.map((d) => [d.id, d]));

  // Geometry: lines and segments.
  const gravity = settings.options.gravityTransfer ? elements[settings.options.gravityTransfer] : undefined;
  let leaving: readonly { readonly wallId: string; readonly loads: readonly WallLeaving[] }[] = [];
  if (settings.options.gravityTransfer) {
    dependsOn.add(settings.options.gravityTransfer);
    if (!gravity || !isGravityTransfer(gravity)) findings.push({ code: "gravity-unread", severity: "warning", ids: [el.id, settings.options.gravityTransfer], message: `${settings.options.gravityTransfer} is not a gravity transfer set: no framing dead load resists overturning.` });
    else {
      const g = gravityTransferOf(elements, gravity);
      for (const dep of g?.dependsOn ?? []) dependsOn.add(dep);
      leaving = (g?.result.walls ?? []).map((w) => ({ wallId: w.id, loads: w.leaving }));
    }
  }
  const wallUsed = new Map<string, string>();
  const lines: LateralLine[] = [];
  const segments: LateralSegment[] = [];
  const typeOf = (id: string): LateralWallType | undefined => settings.wallTypes[id];
  for (const spec of settings.lines) {
    const dir = spec.direction;
    const segs: LateralSegment[] = [];
    let wsum = 0;
    let psum = 0;
    let base = Infinity;
    let top = -Infinity;
    const walls: string[] = [];
    const types = new Set<string>();
    for (const { wall: wid, type, method } of spec.walls) {
      dependsOn.add(wid);
      const w = elements[wid];
      if (w?.kind !== "wall" || (w.placement && w.placement.kind !== "line")) {
        findings.push({ code: "wall-unread", severity: "error", ids: [el.id, wid], message: `Line ${spec.id} lists ${wid}, which is not a straight wall: it resists nothing.` });
        continue;
      }
      if (wallUsed.has(wid)) {
        findings.push({ code: "wall-twice", severity: "error", ids: [el.id, wid], message: `Wall ${wid} is in line ${wallUsed.get(wid)} and line ${spec.id}: its resistance would be counted twice. List it in one line.` });
        continue;
      }
      wallUsed.set(wid, spec.id);
      const g = wallGeom(elements, w);
      const d = { x: (w.end.x - w.start.x) / (g.length || 1), y: (w.end.y - w.start.y) / (g.length || 1) };
      const cos = Math.abs(dir === "x" ? d.x : d.y);
      if (cos < PARALLEL_COS) {
        findings.push({ code: "not-parallel", severity: "error", ids: [el.id, wid], message: `Wall ${wid} in line ${spec.id} does not run in ${dir} (it is ${Math.round((Math.acos(Math.min(1, cos)) * 180) / Math.PI)}° off): skewed shear walls are not handled. Take it out of the line.` });
        continue;
      }
      const t = typeOf(type);
      types.add(type);
      walls.push(wid);
      const mid = { x: (w.start.x + w.end.x) / 2, y: (w.start.y + w.end.y) / 2 };
      wsum += g.length;
      psum += g.length * perpOf(dir, mid);
      base = Math.min(base, g.baseZ);
      top = Math.max(top, g.topZ);
      const openings = openingsOf(elements, w);
      for (const o of openings) dependsOn.add(o.id);
      const height = g.topZ - g.baseZ;
      if (method) {
        const s = wholeWall({ line: spec.id, wallId: wid, type, method, dir, start: w.start, d, length: g.length, baseZ: g.baseZ, topZ: g.topZ, blocked: t?.sdpws && !t.sdpws.gypsum ? wallBlocked(t.sdpws) : null, gypsum: !!t?.sdpws?.gypsum, openings: openings.map((o) => ({ u0: o.centerMm - o.widthMm / 2, u1: o.centerMm + o.widthMm / 2, z0: o.sillMm, z1: o.sillMm + o.heightMm })) , levelZ: levelOf(elements, w)?.elevationMm ?? 0 });
        segs.push(s);
        continue;
      }
      fullHeightPieces(g.length, openings.map((o) => ({ u0: o.centerMm - o.widthMm / 2, u1: o.centerMm + o.widthMm / 2 }))).forEach((p, k) => {
        const a = { x: w.start.x + d.x * p.s0, y: w.start.y + d.y * p.s0 };
        const b = { x: w.start.x + d.x * p.s1, y: w.start.y + d.y * p.s1 };
        const len = p.s1 - p.s0;
        const aspect = height / len;
        const table = t?.sdpws ? wallAspectOf(t.sdpws) : undefined;
        const stated = t?.maxAspect?.ratio;
        const limit = table === undefined ? stated : Math.min(table, stated ?? table);
        const counted = limit === undefined || aspect <= limit + 1e-9;
        const ta = alongOf(dir, a);
        const tb = alongOf(dir, b);
        segs.push({
          id: `${spec.id}-${wid}-${k + 1}`, lineId: spec.id, wallId: wid, typeId: type, a, b, t0: Math.min(ta, tb), t1: Math.max(ta, tb),
          lengthMm: len, heightMm: height, baseZ: g.baseZ, topZ: g.topZ, aspect, counted,
          why: counted ? null : limit === stated ? `its aspect ratio ${aspect.toFixed(2)} exceeds the ${limit} stated for type ${type} (${t?.maxAspect?.source})` : `its aspect ratio ${aspect.toFixed(2)} exceeds ${limit}, the most SDPWS Table 4.3.3 allows ${t?.sdpws?.blocked ? "a blocked" : "an unblocked"} wall (type ${type})`,
          dead: segmentDead([]), share: 0, base: [], effectiveMm: len,
        });
      });
    }
    if (types.size > 1 && ![...types].every((ty) => typeOf(ty)?.sdpws)) findings.push({ code: "mixed-types", severity: "warning", ids: [el.id, ...walls], message: `Line ${spec.id} mixes shear wall types ${[...types].join(", ")}: its force is shared by length, which assumes one construction. Check the distribution by stiffness.` });
    const position = wsum > 0 ? psum / wsum : 0;
    for (const wid of walls) {
      const w = elements[wid] as BimElement & { kind: "wall" };
      const off = Math.abs(perpOf(dir, { x: (w.start.x + w.end.x) / 2, y: (w.start.y + w.end.y) / 2 }) - position);
      if (off > w.thickness) findings.push({ code: "line-offset", severity: "warning", ids: [el.id, wid], message: `Wall ${wid} is ${lengthText(off, units)} off line ${spec.id}: it is treated as on the line. Check the offset (and any limit the code of record puts on it).` });
    }
    const counted = segs.filter((s) => s.counted).reduce((t, s) => t + s.effectiveMm, 0);
    for (const s of segs) if (!s.counted) findings.push({ code: "segment-not-counted", severity: "warning", ids: [el.id, s.wallId], message: `Segment ${s.id} is not counted: ${s.why}.` });
    const unlimited = [...types].filter((ty) => !typeOf(ty)?.maxAspect && !typeOf(ty)?.sdpws);
    if (unlimited.length) findings.push({ code: "aspect-unstated", severity: "info", ids: [el.id], message: `No greatest aspect ratio is stated for type ${unlimited.join(", ")}: every full-height piece of line ${spec.id} is counted, however narrow.` });
    if (walls.length && counted <= 0) findings.push({ code: "line-no-segments", severity: "error", ids: [el.id, ...walls], message: `Line ${spec.id} has no counted full-height segment: it resists nothing, so its share reaches nothing.` });
    if (!byDiaphragm.has(spec.supports)) findings.push({ code: "line-supports-unread", severity: "error", ids: [el.id], message: `Line ${spec.id} supports ${spec.supports}, which is not a readable listed diaphragm.` });
    lines.push({ id: spec.id, dir, diaphragmId: spec.supports, position, walls, segments: segs, countedLengthMm: counted, baseZ: Number.isFinite(base) ? base : 0, topZ: Number.isFinite(top) ? top : 0, standsOn: { kind: "nothing", why: "not read" } });
  }

  const offsetMm = (settings.options.holdDownOffsetIn?.in ?? 0) * 25.4;
  if (!settings.options.holdDownOffsetIn) findings.push({ code: "offset-unset", severity: "info", ids: [el.id], message: "No hold-down offset is stated: each chord is taken at its segment's end (the longest arm, the least tension). State the offset to the hold-down's centroid." });
  const deadFactor = settings.options.deadFactor?.factor ?? 0;
  if (!settings.options.deadFactor) findings.push({ code: "dead-unset", severity: "info", ids: [el.id], message: "No dead load factor is stated: no dead load resists overturning (the hold-downs take it all)." });

  // Whether each line's top meets what it supports, in elevation and in plan, and what each segment's base stands on.
  const supports = frameSupportsOf({ elements });
  const footingAt = (p: Vec2, z: number) => foundationsUnder(supports.footings, p, z);
  const detached = new Set<string>();
  for (let i = 0; i < lines.length; i++) {
    let l = lines[i] as LateralLine;
    const up = byDiaphragm.get(l.diaphragmId);
    const counted = l.segments.filter((s) => s.counted);
    const under = new Map(counted.map((s) => [s.id, up ? lengthOf(coveredBy(l, s, up)) : s.lengthMm]));
    const clear = counted.filter((s) => (under.get(s.id) ?? 0) <= CLEAR_MM);
    if (up && counted.length && clear.length === counted.length) {
      detached.add(l.id);
      findings.push({ code: "line-off-diaphragm", severity: "error", ids: [el.id, ...l.walls], message: `Line ${l.id} is listed as holding up diaphragm ${l.diaphragmId}, but none of its counted segments is under it in plan (it is outside the diaphragm's outline, or under a hole in it): it takes none of ${l.diaphragmId}'s force. Put the line under the diaphragm, or list it with the one it is under.` });
    } else if (up) {
      for (const s of clear) findings.push({ code: "segment-off-diaphragm", severity: "warning", ids: [el.id, s.wallId, up.id], message: `Segment ${s.id} is not counted: none of it is under diaphragm ${up.id} in plan, so it would need a drag strut out to it, which is not worked out. Line ${l.id}'s other segments take its share.` });
      const off = new Set(clear.map((s) => s.id));
      l = { ...l, segments: l.segments.map((s) => (off.has(s.id) ? { ...s, counted: false, why: `none of it is under diaphragm ${up.id} in plan` } : s)), countedLengthMm: l.countedLengthMm - clear.reduce((t, s) => t + s.effectiveMm, 0) };
      for (const s of l.segments) {
        const past = s.lengthMm - (under.get(s.id) ?? s.lengthMm);
        if (s.counted && past > CLEAR_MM) findings.push({ code: "segment-past-diaphragm", severity: "warning", ids: [el.id, s.wallId, up.id], message: `${lengthText(past, units)} of segment ${s.id} (${lengthText(s.lengthMm, units)} long) is not under diaphragm ${up.id}: it is counted whole, so its top plate must drag its force along it from the part that is. Check that plate and its splices.` });
      }
    }
    if (up && up.kind === "floor" && Math.abs(l.topZ - up.z) > LATERAL_FLOOR_ZONE_MM) findings.push({ code: "line-top", severity: "warning", ids: [el.id, ...l.walls], message: `Line ${l.id}'s walls top out ${lengthText(Math.abs(l.topZ - up.z), units)} from diaphragm ${l.diaphragmId}: check that they reach it.` });
    const below = [...diaphragms].filter((d) => d.id !== l.diaphragmId && (!up || d.z < up.z)).sort((a, b) => b.z - a.z);
    l = { ...l, segments: l.segments.map((s) => (s.counted ? { ...s, base: baseOf(l, s, below, (p) => footingAt(p, s.baseZ).length > 0) } : s)) };
    const bases = l.segments.flatMap((s) => s.base);
    const held = [...new Set(bases.flatMap((b) => (b.on.kind === "diaphragm" ? [b.on.id] : b.on.kind === "foundation" ? ["footings"] : [])))].sort();
    const only = bases.find((b) => b.on.kind === "diaphragm")?.on;
    const standsOn: LateralLine["standsOn"] = held.length === 0 ? { kind: "nothing", why: `line ${l.id} stands on no listed diaphragm and no footing` } : held.length > 1 ? { kind: "mixed", on: held } : only?.kind === "diaphragm" ? { kind: "diaphragm", id: only.id } : { kind: "foundation" };
    if (standsOn.kind === "nothing" && l.walls.length) findings.push({ code: "line-on-nothing", severity: "error", ids: [el.id, ...l.walls], message: `${standsOn.why}: its shear reaches nothing. List the floor it stands on, or put it on footings.` });
    if (standsOn.kind === "mixed") findings.push({ code: "line-base-mixed", severity: "info", ids: [el.id, ...l.walls], message: `Line ${l.id} stands partly on ${standsOn.on.join(" and ")}: each segment's shear goes to what is under it, by length.` });
    const shares = lineShares(l, typeOf, sdpws?.ok === true);
    lines[i] = { ...l, segments: l.segments.map((s) => ({ ...s, share: shares.get(s.id) ?? 0 })), standsOn };
  }

  // The segments whose chords are worked out: counted, on a line that holds its diaphragm, with an arm between them.
  const live = new Map<string, LateralSegment[]>();
  for (const l of lines) {
    if (detached.has(l.id) || !byDiaphragm.has(l.diaphragmId)) continue;
    for (const s of l.segments) if (s.counted && s.lengthMm - 2 * offsetMm > 0) (live.get(s.wallId) ?? live.set(s.wallId, []).get(s.wallId) as LateralSegment[]).push(s);
  }
  // Their dead load: each once. A load a live segment above has taken comes down in that segment's chords instead.
  const startOf = (s: LateralSegment) => { const w = elements[s.wallId]; return w?.kind === "wall" ? Math.hypot(s.a.x - w.start.x, s.a.y - w.start.y) : 0; };
  const liveAt = (wallId: string, station: number) => live.get(wallId)?.find((s) => { const at = station - startOf(s); return at >= -1 && at <= s.lengthMm + 1; });
  const loads = new Map<string, { force: number; atMm: number }[]>();
  for (const { wallId, loads: ls } of leaving) for (const p of ls) {
    const s = liveAt(wallId, p.station);
    if (!s || p.load.dead === 0 || p.through.some((t) => liveAt(t.wallId, t.station))) continue;
    (loads.get(s.id) ?? loads.set(s.id, []).get(s.id) as { force: number; atMm: number }[]).push({ force: p.load.dead, atMm: p.station - startOf(s) });
  }
  const liveIds = new Set([...live.values()].flat().map((s) => s.id));
  segments.length = 0;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i] as LateralLine;
    const segs = l.segments.map((s) => {
      const own = typeOf(s.typeId)?.wallDead;
      return s.counted ? { ...s, dead: segmentDead([...(own ? [{ force: own.psf * PSF_N_PER_MM2 * (s.heightMm * s.lengthMm - (s.whole?.openingAreaMm2 ?? 0)), atMm: s.lengthMm / 2 }] : []), ...(loads.get(s.id) ?? [])]) } : s;
    });
    lines[i] = { ...l, segments: segs };
    segments.push(...segs);
  }

  // Demand: the cases.
  const cases: LateralCase[] = [];
  for (const dir of ["x", "y"] as const) {
    for (const kind of ["wind", "seismic"] as const) {
      if (!settings.diaphragms.some((d) => d.forces[dir]?.[kind])) continue;
      // Every mix of the semi-rigid diaphragms, each taken as flexible and as rigid.
      const semi = settings.diaphragms.filter((d) => d.distribution === "semi_rigid");
      for (let mix = 0; mix < 2 ** semi.length; mix++) {
        const taken = Object.fromEntries(semi.map((d, k) => [d.id, (mix >> k) & 1 ? "rigid" as const : "flexible" as const]));
        const as = semi.length ? { taken } : {};
        const tag = semi.length ? `/${semi.map((d) => (taken[d.id] === "rigid" ? "r" : "f")).join("")}` : "";
        const torsional = settings.diaphragms.some((d) => distributionIn(d, as) === "rigid" && d.eccentricity && d.forces[dir]?.[kind]);
        if (torsional) cases.push({ id: `${dir}-${kind}+e${tag}`, dir, kind, torsion: 1, ...as }, { id: `${dir}-${kind}-e${tag}`, dir, kind, torsion: -1, ...as });
        else cases.push({ id: `${dir}-${kind}${tag}`, dir, kind, torsion: 0, ...as });
      }
    }
  }
  if (!cases.length && settings.diaphragms.length) findings.push({ code: "no-forces", severity: "error", ids: [el.id], message: "No story force is stated at any diaphragm: nothing is carried. State each diaphragm's wind and seismic force in each direction, with its source, or options.loads to work them out." });
  for (const d of settings.diaphragms) {
    for (const dir of ["x", "y"] as const) for (const kind of ["wind", "seismic"] as const) {
      if (cases.some((c) => c.dir === dir && c.kind === kind) && !d.forces[dir]?.[kind]) findings.push({ code: "force-unset", severity: "info", ids: [el.id, d.id], message: `${kind} in ${dir} at ${d.id} is not stated, so it is carried as nothing (not as zero by default). State it, even as 0 lb, to say so.` });
    }
    if (d.eccentricity && d.distribution === "flexible") findings.push({ code: "torsion-flexible", severity: "info", ids: [el.id, d.id], message: `Diaphragm ${d.id} is flexible: its stated eccentricity is not used.` });
  }

  const collectorFactor = settings.options.collectorFactor?.factor ?? 1;
  const ordered = [...diaphragms].sort((a, b) => b.z - a.z);

  const demands: SegmentDemand[] = [];
  const lineResults: LineCaseResult[] = [];
  const spans: (DiaphragmSpan & { diaphragmId: string; caseId: string })[] = [];
  const sections: (DiaphragmSection & { diaphragmId: string; caseId: string })[] = [];
  const besides: (DiaphragmOpeningDemand & { diaphragmId: string; caseId: string })[] = [];
  const chords: ChordPath[] = [];
  const foundationsMap = new Map<string, { id: string; caseId: string; shearX: number; shearY: number; asStated: number; reversed: number; dead: number; from: Set<string> }>();
  const equilibrium: CaseEquilibrium[] = [];
  const torsion: { diaphragmId: string; caseId: string; rigidity: { x: number | null; y: number | null } | null; moment: number }[] = [];
  const reported = new Set<string>();
  const once = (f: LateralFinding) => {
    const k = `${f.code}|${f.message}`;
    if (reported.has(k)) return;
    reported.add(k);
    findings.push(f);
  };
  const toN = (v: { lb: number } | undefined) => (v ? v.lb * LB_N : 0);
  const byBase = new Map<SegmentBase, readonly FrameFooting[]>();
  const receiving = new Map<string, FrameFooting>();
  const foundation = (pad: FrameFooting, caseId: string) => {
    const id = pad.id;
    receiving.set(id, pad);
    const k = `${id}|${caseId}`;
    let f = foundationsMap.get(k);
    if (!f) foundationsMap.set(k, (f = { id, caseId, shearX: 0, shearY: 0, asStated: 0, reversed: 0, dead: 0, from: new Set() }));
    return f;
  };
  // Every live segment's ends, for chords landing from above.
  const ends = segments.filter((s) => liveIds.has(s.id)).flatMap((s) => [{ s, end: 0 as const, at: s.a }, { s, end: 1 as const, at: s.b }]);
  const wallHits: WallHit[] = elementsOfKind(elements, "wall").flatMap((w) => (w.kind === "wall" && (!w.placement || w.placement.kind === "line") ? [{ id: w.id, a: w.start, b: w.end, ...wallGeom(elements, w), half: w.thickness / 2 }] : []));

  for (const c of cases) {
    let applied = 0;
    let unresolved = 0;
    let deadIn = 0;
    const lost = { asStated: 0, reversed: 0 };
    const lineForce = new Map<string, number>();
    // Chord forces arriving at each segment end from above, this case.
    const arriving = new Map<string, SignedVertical>();
    for (const d of ordered) {
      const spec = settings.diaphragms.find((x) => x.id === d.id);
      const force = toN(spec?.forces[c.dir]?.[c.kind]);
      applied += force;
      const own = lines.filter((l) => l.diaphragmId === d.id && !detached.has(l.id));
      const storyLines: StoryLine[] = own.map((l) => ({ id: l.id, dir: l.dir, position: l.position, stiffness: l.countedLengthMm }));
      const points: PointLoad[] = lines.map((l) => ({ dir: l.dir, position: l.position, force: (lineForce.get(l.id) ?? 0) * shareOn(l, d.id), from: `line ${l.id} above` })).filter((p) => p.force !== 0);
      const [lo, hi] = perpRange(d.shape, c.dir);
      const as = distributionIn(d, c);
      const accidental = as === "rigid" && spec?.eccentricity && c.torsion !== 0 ? c.torsion * spec.eccentricity.ratio * (hi - lo) * force * (c.dir === "x" ? -1 : 1) : 0;
      const story: StoryCaseInput = { diaphragmId: d.id, shape: d.shape, distribution: as, lines: storyLines, stated: force ? { dir: c.dir, force } : null, accidentalMoment: accidental, points };
      const r = solveStoryCase(story);
      if (d.shape.holes.length && !r.unresolved.length) for (const dir of ["x", "y"] as const) for (const o of diaphragmOpenings(story, r.lineForces, dir)) besides.push({ ...o, diaphragmId: d.id, caseId: c.id });
      for (const f of r.findings) once({ ...f, ids: [el.id, ...f.ids] });
      for (const u of r.unresolved) {
        if (u.dir === c.dir) unresolved += Math.abs(u.force);
        once({ code: "force-unresolved", severity: "error", ids: [el.id, d.id], message: `${u.why}: ${Math.round(Math.abs(u.force) / LB_N)} lb reaches nothing (${c.id}).` });
      }
      if (as === "rigid") torsion.push({ diaphragmId: d.id, caseId: c.id, rigidity: r.rigidity, moment: r.applied.moment });
      for (const s of r.spans) spans.push({ ...s, diaphragmId: d.id, caseId: c.id });
      for (const s of r.sections) sections.push({ ...s, diaphragmId: d.id, caseId: c.id });
      for (const l of own) {
        const f = r.lineForces.get(l.id) ?? 0;
        lineForce.set(l.id, f);
        const ext = r.extents.get(l.id) ?? [];
        const col = collectorAlong(Math.abs(f), ext, l.segments.filter((s) => s.counted).flatMap(collectedBy));
        if (col && ext.length > 1 && Math.abs(f) > 0) once({ code: "collector-across", severity: "warning", ids: [el.id, ...l.walls], message: `Diaphragm ${d.id} crosses line ${l.id} in ${ext.length} pieces: its collector is worked out as one continuous strut across the ${ext.length > 2 ? "gaps" : "gap"} between them. Carry the strut and its splices through, or list the pieces as diaphragms of their own.` });
        if (!col && Math.abs(f) > 0) once({ code: "collector-unread", severity: "warning", ids: [el.id, ...l.walls], message: `Diaphragm ${d.id} crosses line ${l.id} in ${ext.length || "no"} piece${ext.length === 1 ? "" : "s"}: its collector is not worked out. Check the drag struts by hand.` });
        lineResults.push({ lineId: l.id, caseId: c.id, force: f, diaphragmShear: r.unitShear.get(l.id) ?? 0, collector: col ? { force: col.force * collectorFactor, at: col.at } : null });
        // Segments: shear by length, overturning, chords down.
        for (const s of l.segments) {
          if (!s.counted) continue;
          const v = Math.abs(f) * s.share;
          // The base: shear to the footings under it, where it does not stand on a diaphragm (which takes it as a load above).
          for (const b of s.base) {
            if (b.on.kind === "diaphragm") continue;
            const signed = Math.sign(f) * v * b.share;
            // The bearing is the same for every load case. Keep the actual split for the review.
            let pads = byBase.get(b);
            if (!pads) {
              pads = b.on.kind === "foundation" ? footingAt(b.on.at, s.baseZ) : [];
              if (pads.length) byBase.set(b, pads);
            }
            if (!pads.length) {
              unresolved += l.dir === c.dir ? v * b.share : 0;
              if (l.standsOn.kind !== "nothing") once({ code: "base-unsupported", severity: "error", ids: [el.id, s.wallId], message: `Segment ${s.id} has no footing under it: its base shear reaches nothing.`, at: b.on.at, z: s.baseZ });
            }
            for (const pad of pads) {
              const fr = foundation(pad, c.id);
              if (l.dir === "x") fr.shearX += signed / pads.length;
              else fr.shearY += signed / pads.length;
              fr.from.add(s.id);
              dependsOn.add(pad.id);
            }
          }
          const ot = segmentOverturning({ shear: v, heightMm: s.heightMm, lengthMm: s.lengthMm, offsetMm, dead: s.dead, deadFactor, ...(s.whole?.method === "perforated" ? { coupleArmMm: s.effectiveMm } : {}) });
          if (!ot.ok) {
            once({ code: "overturning-refused", severity: "error", ids: [el.id, s.wallId], message: `Segment ${s.id}: ${ot.why}. Its overturning is not worked out.` });
            continue;
          }
          // Which end lifts: the shear at the top pushes the wall along sign(f), each way, so it rocks onto its far end. The dead load stays put.
          const lowEnd = alongOf(l.dir, s.a) <= alongOf(l.dir, s.b) ? 0 : 1;
          const ownAt = (end: 0 | 1, sense: 1 | -1) => ot.deadAt[end] + (((f >= 0 ? 1 : -1) * sense > 0) === (end === lowEnd) ? -ot.couple : ot.couple);
          const above = [arriving.get(`${s.id}:0`) ?? NO_VERTICAL, arriving.get(`${s.id}:1`) ?? NO_VERTICAL] as const;
          const net = ([0, 1] as const).map((end) => addVertical({ asStated: ownAt(end, 1), reversed: ownAt(end, -1), dead: ot.deadAt[end] }, above[end]));
          deadIn += ot.deadAt[0] + ot.deadAt[1];
          // A perforated wall is not a rigid body on its two end posts, so no dead load is counted against its uplift.
          const kept = s.whole?.method === "perforated" ? 1 : 0;
          const lift = (v: SignedVertical) => Math.max(0, kept * v.dead - v.asStated, kept * v.dead - v.reversed);
          const push = (v: SignedVertical) => Math.max(0, v.asStated, v.reversed);
          const fromAbove = { tension: Math.max(lift(above[0]), lift(above[1])), compression: Math.max(push(above[0]), push(above[1])) };
          demands.push({ segmentId: s.id, caseId: c.id, shear: v, unitShear: v / s.effectiveMm, tension: Math.max(...net.map(lift)), compression: Math.max(...net.map(push)), fromAbove, overturning: ot.moment, resisting: ot.resisting, dead: ot.deadAt[0] + ot.deadAt[1] });
          // Each end's net force goes down, both ways at once.
          for (const end of [0, 1] as const) {
            const at = end === 0 ? s.a : s.b;
            const vertical = net[end] as SignedVertical;
            const tension = lift(vertical);
            const compression = push(vertical);
            let z = s.baseZ;
            let p = at;
            const from = `${s.id}:${end === 0 ? "start" : "end"}`;
            for (let hop = 0; hop < 6; hop++) {
              // The nearest end: at a corner the crossing wall's end is within reach too, and the chord stands on its own wall's.
              const reach = (e: (typeof ends)[number]) => Math.hypot(e.at.x - p.x, e.at.y - p.y);
              const below = ends.filter((e) => e.s.id !== s.id && reach(e) <= CHORD_ALIGN_MM && z - e.s.topZ >= -PLAN_SLACK_MM && z - e.s.topZ <= LATERAL_FLOOR_ZONE_MM).reduce<(typeof ends)[number] | null>((best, e) => (best && reach(best) <= reach(e) ? best : e), null);
              if (below) {
                const k = `${below.s.id}:${below.end}`;
                arriving.set(k, addVertical(arriving.get(k) ?? NO_VERTICAL, vertical));
                chords.push({ from, caseId: c.id, at: p, z, tension, compression, vertical, to: { kind: "segment", id: below.s.id } });
                break;
              }
              const wall = wallHits.find((w) => {
                if (w.id === s.wallId) return false;
                const dx = w.b.x - w.a.x;
                const dy = w.b.y - w.a.y;
                const len = Math.hypot(dx, dy) || 1;
                const u = ((p.x - w.a.x) * dx + (p.y - w.a.y) * dy) / len;
                const off = Math.abs(((p.x - w.a.x) * dy - (p.y - w.a.y) * dx) / len);
                return off <= w.half + PLAN_SLACK_MM && u >= -PLAN_SLACK_MM && u <= len + PLAN_SLACK_MM && z - w.topZ >= -PLAN_SLACK_MM && z - w.topZ <= LATERAL_FLOOR_ZONE_MM;
              });
              if (wall && hop < 5) {
                chords.push({ from, caseId: c.id, at: p, z, tension, compression, vertical, to: { kind: "through_wall", id: wall.id } });
                dependsOn.add(wall.id);
                once({ code: "chord-through-wall", severity: "warning", ids: [el.id, s.wallId, wall.id], message: `The chord at ${from} lands on wall ${wall.id} below, not on a shear wall segment's end: a post and a continuous tie are needed down through ${wall.id} (not designed).`, at: p, z });
                z = wall.baseZ;
                continue;
              }
              const pads = footingAt(p, z);
              if (pads.length) {
                for (const pad of pads) {
                  const fr = foundation(pad, c.id);
                  fr.asStated += vertical.asStated / pads.length;
                  fr.reversed += vertical.reversed / pads.length;
                  fr.dead += vertical.dead / pads.length;
                  fr.from.add(from);
                  dependsOn.add(pad.id);
                }
                chords.push({ from, caseId: c.id, at: p, z, tension, compression, vertical, to: { kind: "foundation", id: pads.map((x) => x.id).join("/") } });
                break;
              }
              chords.push({ from, caseId: c.id, at: p, z, tension, compression, vertical, to: { kind: "missing", why: "nothing under the chord" } });
              lost.asStated += vertical.asStated;
              lost.reversed += vertical.reversed;
              if (tension > 0 || compression > 0) once({ code: "chord-discontinuous", severity: "error", ids: [el.id, s.wallId], message: `The chord at ${from} lands on nothing below (no segment end, wall or footing): its force reaches nothing. Stack the shear walls, or add a post and a beam to carry it.`, at: p, z });
              break;
            }
          }
        }
      }
    }
    const fs = [...foundationsMap.values()].filter((f) => f.caseId === c.id);
    const at = fs.reduce((s, f) => s + (c.dir === "x" ? f.shearX : f.shearY), 0);
    const across = fs.reduce((s, f) => s + (c.dir === "x" ? f.shearY : f.shearX), 0);
    const down = { asStated: fs.reduce((t, f) => t + f.asStated, 0), reversed: fs.reduce((t, f) => t + f.reversed, 0) };
    const vertical: VerticalEquilibrium = { dead: deadIn, atFoundations: down, unresolved: lost, residual: { asStated: deadIn - down.asStated - lost.asStated, reversed: deadIn - down.reversed - lost.reversed } };
    equilibrium.push({ caseId: c.id, applied, atFoundations: at, unresolved, residual: applied - at - unresolved, across, vertical });
    if (Math.max(Math.abs(vertical.residual.asStated), Math.abs(vertical.residual.reversed)) > LB_N) once({ code: "vertical-unbalanced", severity: "error", ids: [el.id], message: `The vertical forces don't add up in ${c.id}: ${Math.round(Math.abs(vertical.residual.asStated) / LB_N)} lb of the chords' force is lost on the way down. Two stories of the lateral system overlap in elevation: check the listed levels and walls.` });
  }

  // Capacity: the stated allowables against the demands. Refused without a basis or a confirmed code of record.
  const capacity: CapacityCheck[] = [];
  const refused = !codeOk || !settings.basis;
  const check = (what: CapacityCheck["what"], subject: string, kind: CapacityCheck["kind"], demand: number, stated: { value: number; source: string } | undefined, unit: CapacityCheck["unit"]) => {
    const status = refused ? "refused" : !stated ? "not_stated" : demand <= stated.value * (1 + 1e-9) ? "ok" : "over";
    capacity.push({ what, subject, kind, demand, capacity: stated?.value ?? null, unit, ratio: stated && stated.value > 0 ? demand / stated.value : null, status, source: stated?.source ?? null });
  };
  for (const s of segments) {
    const t = typeOf(s.typeId);
    if (!s.counted) continue;
    for (const kind of ["wind", "seismic"] as const) {
      const ds = demands.filter((d) => d.segmentId === s.id && cases.find((c) => c.id === d.caseId)?.kind === kind);
      if (!ds.length) continue;
      const v = Math.max(...ds.map((d) => d.unitShear)) / PLF_N_PER_MM;
      const us = t?.unitShear?.[kind];
      if (!t?.sdpws) check("unit_shear", s.id, kind, v, us ? { value: us.plf, source: us.source } : undefined, "plf");
      if (s.base.some((b) => b.on.kind === "foundation")) check("sill_anchorage", s.id, kind, v, t?.sillAnchorage ? { value: t.sillAnchorage.plf, source: t.sillAnchorage.source } : undefined, "plf");
    }
    const ts = demands.filter((d) => d.segmentId === s.id);
    const tension = ts.length ? Math.max(...ts.map((d) => d.tension)) / LB_N : 0;
    if (tension > 0) {
      check("hold_down", s.id, "any", tension, t?.holdDown ? { value: t.holdDown.lb, source: t.holdDown.source } : undefined, "lb");
      if (!t?.holdDown) once({ code: "hold-down-missing", severity: "warning", ids: [el.id, s.wallId], message: `Segment ${s.id} needs a hold-down for ${Math.round(tension)} lb of uplift, and type ${s.typeId} states none: the connection is missing.` });
    }
  }
  for (const d of settings.diaphragms) {
    if (d.sdpws) continue;
    for (const kind of ["wind", "seismic"] as const) {
      const rs = lineResults.filter((r) => lines.find((l) => l.id === r.lineId)?.diaphragmId === d.id && cases.find((c) => c.id === r.caseId)?.kind === kind);
      if (!rs.length) continue;
      const v = Math.max(...rs.map((r) => r.diaphragmShear), ...sections.filter((s) => s.diaphragmId === d.id && cases.find((c) => c.id === s.caseId)?.kind === kind).map((s) => s.unitShear)) / PLF_N_PER_MM;
      const a = d.allowable?.[kind];
      check("diaphragm", d.id, kind, v, a ? { value: a.plf, source: a.source } : undefined, "plf");
      const beside = besides.filter((o) => o.diaphragmId === d.id && cases.find((c) => c.id === o.caseId)?.kind === kind);
      for (const n of new Set(beside.map((o) => o.opening))) check("diaphragm_opening", `${d.id} opening ${n}`, kind, Math.max(...beside.filter((o) => o.opening === n).map((o) => o.shear)) / PLF_N_PER_MM, a ? { value: a.plf, source: a.source } : undefined, "plf");
    }
  }
  // Said where a line's own shear would have hidden it: the section, and how far it is from the nearest line.
  for (const d of diaphragms) {
    const worst = sections.filter((s) => s.diaphragmId === d.id).reduce<(typeof sections)[number] | null>((m, s) => (s.unitShear > (m?.unitShear ?? 0) ? s : m), null);
    const own = lines.filter((l) => l.diaphragmId === d.id);
    const atLine = Math.max(0, ...lineResults.filter((r) => own.some((l) => l.id === r.lineId)).map((r) => r.diaphragmShear));
    const near = worst ? own.filter((l) => l.dir === worst.dir).sort((a, b) => Math.abs(a.position - worst.at) - Math.abs(b.position - worst.at))[0] : undefined;
    if (!worst || !near || worst.unitShear <= atLine * 1.01) continue;
    findings.push({ code: "diaphragm-section", severity: "info", ids: [el.id, d.id], message: `Diaphragm ${d.id}'s shear is greatest ${lengthText(Math.abs(worst.at - near.position), units)} from line ${near.id}, where it is ${lengthText(worst.depth, units)} deep: ${quantityText(units, "line_load", worst.unitShear * 1000)} (${worst.caseId}). At its lines it is ${quantityText(units, "line_load", atLine * 1000)} at most.` });
  }
  const shared = { id: el.id, settings, cases, diaphragms, lines, segments, demands, lineResults, spans, sections, openings: besides, refusal: refused ? "no confirmed ASCE 7 record or basis" : null, sdpwsRefusal: sdpws && !sdpws.ok ? sdpws.reason : null };
  const design = sdpwsDesign(shared);
  const stories = storyDesign(shared);
  capacity.push(...design.capacity);
  capacity.push(...stories.capacity);
  for (const f of [...design.findings, ...stories.findings]) once(f);
  for (const c of capacity) {
    if (c.status === "over") findings.push({ code: "over-capacity", severity: "error", ids: [el.id, c.elementId ?? c.subject], message: `${c.what.replaceAll("_", " ")} at ${c.subject}${c.kind === "any" ? "" : ` (${c.kind})`}: ${capacityNumber(c.demand, c.unit)} ${c.unit} exceeds the ${c.how ? "" : "stated "}${capacityNumber(c.capacity ?? 0, c.unit, !c.how)} ${c.unit} (${c.source}).` });
  }
  if (!refused && capacity.some((c) => c.status === "not_stated")) findings.push({ code: "capacity-unstated", severity: "warning", ids: [el.id], message: `${capacity.filter((c) => c.status === "not_stated").length} demands have no stated capacity to compare: they are not checked.` });

  // Review.
  const { geometry, forces: forcesSig, capacities: capSig } = lateralReviewSignatures({ settings, diaphragms, lines, segments, chords }, std, { byBase, pads: receiving }, sdpws);
  const rv = settings.review;
  const changed = rv ? ([["geometry", rv.geometry !== geometry], ["forces", rv.forces !== forcesSig], ["capacities", rv.capacities !== capSig]] as const).filter(([, x]) => x).map(([k]) => k) : [];
  const state = !rv ? "none" : changed.length ? "stale" : "current";
  if (state === "stale") findings.push({ code: "review-stale", severity: "warning", ids: [el.id], message: `The engineer's review (${rv?.by}, ${rv?.date}) is stale: the ${changed.join(", ")} changed since. Its verified connections read as unverified until it is reviewed again.` });

  const rank = (s: LateralFinding["severity"]) => (s === "error" ? 0 : s === "warning" ? 1 : 2);
  findings.sort((a, b) => rank(a.severity) - rank(b.severity));
  return {
    id: el.id, settings, codeOfRecord: { ok: codeOk, text: codeText }, cases,
    diaphragms: diaphragms.map((d) => ({ ...d, areaMm2: Math.round(solveArea(d.shape)) })),
    lines, segments, demands, lineResults, spans, sections, openings: besides, chords,
    foundations: [...foundationsMap.values()].map(({ asStated, reversed, dead, from, ...f }) => ({ ...f, vertical: { asStated, reversed, dead }, uplift: Math.max(0, -asStated, -reversed), compression: Math.max(0, asStated, reversed), from: [...from].sort() })).sort((a, b) => a.id.localeCompare(b.id) || a.caseId.localeCompare(b.caseId)),
    equilibrium, torsion, capacity, sdpws, deflections: design.deflections, diaphragmDeflections: design.diaphragmDeflections, storyDrifts: stories.drifts, findings,
    signatures: { geometry, forces: forcesSig, capacities: capSig },
    review: { state, changed, by: rv?.by ?? null, date: rv?.date ?? null, source: rv?.source ?? null },
    complete: !findings.some((f) => f.severity === "error") && !capacity.some((c) => c.status === "refused"),
    dependsOn: [...dependsOn].filter((id) => id !== el.id && elements[id]).sort(),
  };
}

/** A demand or capacity in words: whole pounds, and enough places for an inch or a ratio. `exact` keeps a stated value as it was typed. */
export function capacityNumber(v: number, unit: CapacityCheck["unit"], exact = false): string {
  return exact ? String(v) : unit === "in" ? v.toFixed(3) : unit === "ratio" ? v.toFixed(2) : unit === "ft" ? v.toFixed(1) : String(Math.round(v));
}

/** Where a segment takes the force out of the collector: along its length, or a perforated wall's along its full-height pieces. */
const collectedBy = (s: LateralSegment) => (s.whole?.method === "perforated" ? s.whole.pieces.map((p) => ({ t0: p.t0, t1: p.t1, share: (s.share * p.counts) / ((s.whole as { sumBMm: number }).sumBMm || 1) })) : [{ t0: s.t0, t1: s.t1, share: s.share }]);

/** A wall with openings taken whole, as the engineer states: one segment, not counted (with the reason) where its method can't be used. */
function wholeWall(i: {
  readonly line: string; readonly wallId: string; readonly type: string; readonly method: "perforated" | "ftao"; readonly dir: LateralDirection; readonly start: Vec2; readonly d: Vec2;
  readonly length: number; readonly baseZ: number; readonly topZ: number; readonly levelZ: number; readonly blocked: boolean | null; readonly gypsum: boolean;
  readonly openings: readonly { readonly u0: number; readonly u1: number; readonly z0: number; readonly z1: number }[];
}): LateralSegment {
  const FT = 304.8;
  const height = i.topZ - i.baseZ;
  const openings: WallOpening[] = i.openings.map((o) => ({
    u0: Math.max(0, o.u0) / FT, u1: Math.min(i.length, o.u1) / FT,
    sill: Math.max(0, i.levelZ + o.z0 - i.baseZ) / FT, head: Math.min(height, i.levelZ + o.z1 - i.baseZ) / FT,
  }));
  const at = (u: number): Vec2 => ({ x: i.start.x + i.d.x * u, y: i.start.y + i.d.y * u });
  const along = (u0: number, u1: number) => { const [p, q] = [alongOf(i.dir, at(u0 * FT)), alongOf(i.dir, at(u1 * FT))]; return { t0: Math.min(p, q), t1: Math.max(p, q) }; };
  const openingAreaMm2 = openings.reduce((t, o) => t + (o.u1 - o.u0) * (o.head - o.sill), 0) * FT * FT;
  let effectiveMm = i.length;
  let why: string | null = i.gypsum ? `type ${i.type} is gypsum board, and SDPWS 4.3.2.2 and 4.3.2.3 are for wood structural panels` : i.blocked === null ? `type ${i.type} states no SDPWS assembly, which a ${i.method} wall needs` : null;
  let whole: WholeWall | undefined;
  if (i.blocked !== null && i.method === "perforated") {
    const r = perforatedWall(i.length / FT, height / FT, openings, i.blocked);
    if (r.ok) {
      effectiveMm = r.effectiveFt * FT;
      whole = { method: "perforated", openingAreaMm2, co: r.co, sumBMm: r.sumB * FT, pieces: r.pieces.map((p) => ({ ...along(p.u0, p.u1), counts: p.counts * FT })) };
    } else why = r.why;
  } else if (i.blocked !== null) {
    const r = ftaoWall(i.length / FT, height / FT, openings, i.blocked);
    if (r.ok) {
      const g = ftaoGoverning(r);
      effectiveMm = FT / g.shear;
      whole = { method: "ftao", openingAreaMm2, governs: g.where, straps: r.straps, strapMost: r.straps.reduce((m, s) => Math.max(m, s.force), 0), pieces: r.piers.map((p) => ({ ...along(p.u0, p.u1), counts: (p.u1 - p.u0) * FT, shearPerUnit: p.shear })), sillMm: (openings[0]?.sill ?? 0) * FT };
    } else why = r.why;
  }
  return {
    id: `${i.line}-${i.wallId}-${i.method}`, lineId: i.line, wallId: i.wallId, typeId: i.type, a: at(0), b: at(i.length), ...along(0, i.length / FT),
    lengthMm: i.length, heightMm: height, baseZ: i.baseZ, topZ: i.topZ, aspect: height / i.length, counted: why === null, why: why === null ? null : `as a ${i.method === "ftao" ? "force transfer" : "perforated"} wall, ${why}`,
    dead: segmentDead([]), share: 0, base: [], effectiveMm, ...(whole ? { whole } : {}),
  };
}

const NO_VERTICAL: SignedVertical = { asStated: 0, reversed: 0, dead: 0 };
const addVertical = (a: SignedVertical, b: SignedVertical): SignedVertical => ({ asStated: a.asStated + b.asStated, reversed: a.reversed + b.reversed, dead: a.dead + b.dead });

/** Less than this of a segment over a diaphragm is none of it: the reading's own slack at each end. */
const CLEAR_MM = 2 * PLAN_SLACK_MM;
type Interval = readonly [number, number];
const lengthOf = (xs: readonly Interval[]) => xs.reduce((t, [a, b]) => t + b - a, 0);

/**
 * The parts of a segment over (or under) a diaphragm in plan, as along-coordinates: the diaphragm's extent along the
 * line (its outline less its holes), read at the line and OUTER_SLACK_MM each side of it, so a wall whose centreline is
 * just past the slab's edge still counts, and the read with the most taken.
 */
function coveredBy(line: Pick<LateralLine, "dir" | "position">, s: Pick<LateralSegment, "t0" | "t1">, d: Pick<LateralDiaphragm, "shape">): readonly Interval[] {
  const reads = [0, -OUTER_SLACK_MM, OUTER_SLACK_MM].map((dc) => extentAlong(d.shape, line.dir, line.position + dc).map(([e0, e1]): Interval => [Math.max(s.t0, e0 - PLAN_SLACK_MM), Math.min(s.t1, e1 + PLAN_SLACK_MM)]).filter(([a, b]) => b > a));
  return reads.reduce((best, r) => (lengthOf(r) > lengthOf(best) ? r : best));
}

/** How much of a line's counted length is under a diaphragm in plan, mm. Zero when the line is clear of the diaphragm or under a hole. */
export function lineUnder(line: Pick<LateralLine, "dir" | "position" | "segments">, d: Pick<LateralDiaphragm, "shape">): number {
  return line.segments.reduce((t, s) => t + (s.counted ? lengthOf(coveredBy(line, s, d)) : 0), 0);
}

/**
 * What a counted segment's base stands on: the highest of the diaphragms `below` at its level that it is over. The
 * parts of it past that diaphragm stand on a footing where one is under their middle, and split off by length; else
 * the sill carries their shear back to the diaphragm. Over no diaphragm, all of it stands on the footing under its
 * middle, or on nothing.
 */
function baseOf(line: LateralLine, s: LateralSegment, below: readonly LateralDiaphragm[], onFooting: (p: Vec2) => boolean): readonly SegmentBase[] {
  const at = (t: number): Vec2 => { const k = (t - alongOf(line.dir, s.a)) / (alongOf(line.dir, s.b) - alongOf(line.dir, s.a)); return { x: s.a.x + (s.b.x - s.a.x) * k, y: s.a.y + (s.b.y - s.a.y) * k }; };
  for (const d of below) {
    if (d.z > s.baseZ + PLAN_SLACK_MM || s.baseZ - d.z > LATERAL_FLOOR_ZONE_MM) continue;
    const over = coveredBy(line, s, d);
    if (lengthOf(over) <= CLEAR_MM) continue;
    const past: SegmentBase[] = [];
    let t = s.t0;
    for (const [a, b] of [...over, [s.t1, s.t1] as const]) {
      if (a - t > CLEAR_MM && onFooting(at((t + a) / 2))) past.push({ share: (a - t) / (s.t1 - s.t0), on: { kind: "foundation", at: at((t + a) / 2) } });
      t = b;
    }
    return [{ share: 1 - past.reduce((x, p) => x + p.share, 0), on: { kind: "diaphragm", id: d.id } }, ...past];
  }
  const mid = at((s.t0 + s.t1) / 2);
  return [{ share: 1, on: { kind: onFooting(mid) ? "foundation" : "nothing", at: mid } }];
}

/** The share of a line's force its segments hand to a diaphragm they stand on. */
function shareOn(line: LateralLine, diaphragmId: string): number {
  return line.segments.reduce((t, s) => t + s.base.reduce((x, b) => x + (b.on.kind === "diaphragm" && b.on.id === diaphragmId ? b.share : 0), 0) * s.share, 0);
}

function solveArea(shape: DiaphragmShape): number {
  let a = 0;
  for (const [poly, sign] of [[shape.outline, 1], ...shape.holes.map((h) => [h, -1] as const)] as const) {
    let s = 0;
    for (let i = 0; i < poly.length; i++) {
      const p = poly[i] as Vec2;
      const q = poly[(i + 1) % poly.length] as Vec2;
      s += p.x * q.y - q.x * p.y;
    }
    a += sign * Math.abs(s) / 2;
  }
  return a;
}

/**
 * Where a new lateral system goes: on the lowest level of its lines' walls (the plan that draws the base shears and
 * hold-downs), at the first diaphragm's centroid. Null when no listed element has a level.
 */
export function lateralSystemPlacement(elements: Elements, wallIds: readonly string[]): { readonly levelId: string } | null {
  let lowest: { readonly id: string; readonly elevationMm: number } | null = null;
  for (const id of wallIds) {
    const el = elements[id];
    const level = el ? levelOf(elements, el) : null;
    if (level && (!lowest || level.elevationMm < lowest.elevationMm)) lowest = level;
  }
  return lowest ? { levelId: lowest.id } : null;
}
