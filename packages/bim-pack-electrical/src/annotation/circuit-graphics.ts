import { parseConductorSize, sizeLabel } from "@permitzip/bim-calc";
import { isPlanSwitchLoad } from "../controls/plan-switch-load";
import { electricalLinkDesign, linkConstruction } from "../catalog/feeder-types";
import { readBranchWireSettings, DEFAULT_BRANCH_WIRE_SETTINGS } from "../circuiting/wire-settings";
import {
  drawingCaps,
  estimateTextWidthMm,
  peerReads,
  VIEW_LINK_SWEEP_FEATURE,
  rotatePlanVector,
  siteOf,
  viewRotationDeg,
  isWallFaceMountable,
  clipSegment,
  copyPoint,
  copyText,
  drawPartSymbol,
  geometryAt,
  organizationOf,
  PartLabelIndex,
  partPlanOutline,
  partToWorld,
  pushTo,
  resolveConnectors,
  resolveTextStyle,
  resolveViewElement,
  serviceLinkName,
  type DetailLevel,
  type GroupEntry,
  type ModelState,
  type PartInstance,
  type PartLabelBox,
  type PlanOutline,
  type Primitive,
  type ServiceLink,
  type TypicalCopy,
  type TypicalSpec,
  type Vec2,
  type ViewElement,
  type ViewGraphicsRow,
} from "@permitzip/bim-kernel";
import { roundWireCorners } from "./wire-corners";
import { crossesThrough, drawControlLine, wireHalfGap, type WireSegment } from "./wire-strokes";
import { categoryLook, hiddenById } from "@permitzip/bim-kernel/categories";
import { DEFAULT_TYP_LABEL_TEMPLATE, typLabelFrom, typLabelTemplateOf } from "../catalog/drafting-standard";
import { distributionKindOf, distributionOf, distributionSupplyLink, electricalConnectorOf } from "../connections/systems";
import { isLightingController, isLowVoltageControl, switchGroups } from "../controls/switch-groups";
import { readSwitchLeg, switchedLegOf } from "../controls/values";
import {
  HASH_MARK_LOCATIONS,
  HASH_MARK_STYLES,
  circuitGraphicsRefusal,
  circuitGraphicsSchema,
  type CircuitGraphicHint,
  type CircuitGraphicStyle,
  type CircuitGraphicsProps,
  type HashMarkLocation,
  type HashMarkStyle,
  type HomeRunHint,
} from "./circuit-graphics-settings";

export * from "./circuit-graphics-settings";

/**
 * Circuit lines on plans (moved from the kernel's `annotation/connection-graphics.ts`
 * in round 12; same model, same primitives), drawn through the kernel's view
 * graphics point (`CIRCUIT_GRAPHICS_ROW`, hints under `ViewProps.circuitGraphics`).
 *
 * Connection graphics (G8): how served-from links draw on a plan. Nothing
 * here is stored line work. Every draw derives the lines from the model, so
 * moving a device moves its circuit line and home run with it, and a person's
 * adjustments (pinned bends, which line breaks at a crossing) are small hints
 * on the view (`ViewProps.circuitGraphics`).
 *
 * - Lines end exactly where they leave the device's plan symbol, measured
 *   from its connection point (the connector's plan position), so nothing
 *   overhangs into or past the symbol.
 * - The home run is an arrow on the member nearest the source, tagged with
 *   the link's name ("L1-1,3"). Members are joined nearest-neighbour from
 *   there. Both are display only: who is on the circuit is the engineer's
 *   choice (WS-C), never computed (internal design note, US 8,738,332).
 * - Where two lines cross, the lower-priority one gets a gap.
 * - Switch legs: dashed from each switch to the fixtures sharing its switch
 *   leg letter.
 * - Typicals: copies draw their circuiting when the view asks, else the
 *   original's home run reads "TYP.".
 *
 * General across trades: any link with members draws the same way.
 */

/**
 * Wire hash marks on a home run (round 12): off; hots long and the neutral
 * short; or the same plus the ground (a long mark with a foot). Kept in the
 * view's `circuitGraphics.hashMarks`.
 */
export const CIRCUIT_HASH_MARK_STYLES = HASH_MARK_STYLES;
export type CircuitHashMarkStyle = HashMarkStyle;

export interface ResolvedCircuitGraphics {
  readonly style: CircuitGraphicStyle;
  readonly chamferRadiusMm?: number;
  readonly showCircuits: boolean;
  readonly showSwitchedFixturePower: boolean;
  readonly homeRuns: boolean;
  readonly curvedHomeRuns: boolean;
  readonly switchLegs: boolean;
  readonly switchLegLabels: boolean;
  readonly allCopies: boolean;
  readonly hashMarks: CircuitHashMarkStyle;
  readonly hashMarksOn: HashMarkLocation;
  readonly hints: Readonly<Record<string, CircuitGraphicHint>>;
  /** With copies drawn: a repeated home run is labelled once, "(3) TYP.", on the original. */
  readonly typLabelsOnce: boolean;
}

const isHashMarkStyle = (v: unknown): v is CircuitHashMarkStyle => typeof v === "string" && (CIRCUIT_HASH_MARK_STYLES as readonly string[]).includes(v);
const isHashMarkLocation = (v: unknown): v is HashMarkLocation => typeof v === "string" && (HASH_MARK_LOCATIONS as readonly string[]).includes(v);

/** The view's settings with defaults: arcs on electrical plans, nothing on other plans and views; no hash marks. */
export function resolveCircuitGraphics(view: ViewElement): ResolvedCircuitGraphics {
  const p: CircuitGraphicsProps = view.props?.circuitGraphics ?? {};
  const plan = view.viewType === "floor_plan" || view.viewType === "ceiling_plan";
  const style: CircuitGraphicStyle = !plan ? "off" : (p.style ?? (view.props?.discipline === "electrical" ? "arcs" : "off"));
  // Read tolerantly: a record without it (or with a word a newer build wrote) reads as off.
  const marks: unknown = p.hashMarks;
  const marksOn: unknown = p.hashMarksOn;
  return {
    style,
    ...(style === "chamfered" && p.chamferRadiusMm !== undefined && Number.isFinite(p.chamferRadiusMm) && p.chamferRadiusMm > 0
      ? { chamferRadiusMm: p.chamferRadiusMm } : {}),
    showCircuits: p.showCircuits ?? true,
    showSwitchedFixturePower: p.showSwitchedFixturePower === true,
    homeRuns: p.homeRuns ?? p.showCircuits ?? true,
    curvedHomeRuns: p.curvedHomeRuns === true,
    switchLegs: p.switchLegs ?? true,
    switchLegLabels: p.switchLegLabels ?? true,
    allCopies: p.allCopies ?? false,
    hashMarks: isHashMarkStyle(marks) ? marks : "off",
    hashMarksOn: isHashMarkLocation(marksOn) ? marksOn : "home_runs",
    hints: p.hints ?? {},
    typLabelsOnce: p.typLabelsOnce !== false,
  };
}

function linkHotConductors(elements: ModelState["elements"], link: ServiceLink): number {
  if (link.source.positions.length > 0) return link.source.positions.length;
  let maxPoles = 0;
  for (const m of link.members) {
    const member = elements[m.elementId];
    if (member?.kind === "part") {
      const p = electricalConnectorOf(elements, member, m.connector)?.poles ?? 1;
      if (p > maxPoles) maxPoles = p;
    }
  }
  return Math.max(1, maxPoles);
}

/** The conductors a circuit's home run marks, in order: one per hot, the neutral on a single-pole or a circuit that states one, then the ground. */
export function circuitConductorMarks(model: Pick<ModelState, "elements">, linkId: string | null, style: CircuitHashMarkStyle): ReadonlyArray<"hot" | "neutral" | "ground"> {
  if (style === "off" || !linkId) return [];
  const raw = model.elements[linkId];
  if (raw?.kind !== "service_link") return [];
  const rawSrc = model.elements[raw.source.elementId];
  const upstream = rawSrc?.kind === "part" && isLocalDisconnectPart(model, rawSrc) ? upstreamLinkOfPart(model, rawSrc.id) : null;
  const link = upstream ?? raw;
  const hots = linkHotConductors(model.elements, link);
  const neutralSize: unknown = linkConstruction(model.elements, link).conductors?.neutralSize;
  const neutral = hots === 1 || (typeof neutralSize === "string" && neutralSize.trim() !== "");
  return [...Array.from({ length: hots }, () => "hot" as const), ...(neutral ? ["neutral" as const] : []), ...(style === "hots_neutral_ground" ? ["ground" as const] : [])];
}

/** Conductor hash marks for a dashed switch leg or low-voltage control run. */
export function switchLegConductorMarks(lowVolt: boolean, multiController: boolean, style: CircuitHashMarkStyle): ReadonlyArray<"hot" | "neutral" | "ground"> {
  if (style === "off") return [];
  if (lowVolt) return ["hot", "hot"];
  const hots = multiController ? 3 : 2;
  return [...Array.from({ length: hots }, () => "hot" as const), "neutral", ...(style === "hots_neutral_ground" ? ["ground" as const] : [])];
}

/** Paper mm: ANSI/NECA 100 slanted conductor hash marks across a wire or home run. */
const HASH_LONG_MM = 2.2;
const HASH_SHORT_MM = 1.3;
const HASH_PITCH_MM = 0.85;
const HASH_FOOT_MM = 0.75;
/** Slant factor along wire direction (~60 deg standard NECA 100 conductor slash). */
const HASH_SLANT = 0.36;

/** `geometryAt` without its own-property check, which slowed busy plans when run for every point of every line. */
function pointAt(points: readonly Vec2[], index: number): Vec2 {
  const point = points[index];
  if (point === undefined) throw new RangeError(`Point ${index + 1} of ${points.length} on this circuit line is missing.`);
  return point;
}

/** Evaluate position + unit tangent at fractional arc length `frac` (0..1) along a polyline. */
function samplePolylineAt(pts: readonly Vec2[], frac: number): { readonly at: Vec2; readonly u: Vec2 } | null {
  if (pts.length < 2) return null;
  const total = pathLength(pts);
  if (total < 1e-6) return null;
  const target = total * Math.max(0, Math.min(1, frac));
  let acc = 0;
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pointAt(pts, i);
    const b = pointAt(pts, i + 1);
    const seg = dist(a, b);
    if (seg < 1e-6) continue;
    if (acc + seg >= target || i === pts.length - 2) {
      const t = Math.max(0, Math.min(1, (target - acc) / seg));
      return { at: lerp(a, b, t), u: { x: (b.x - a.x) / seg, y: (b.y - a.y) / seg } };
    }
    acc += seg;
  }
  return null;
}

/** Slanted ANSI/NECA 100 hash marks across a wire polyline at `frac` along its length (paper mm). */
function hashMarkLinesAlongPath(pts: readonly Vec2[], marks: ReadonlyArray<"hot" | "neutral" | "ground">, frac = 0.44): Array<readonly [Vec2, Vec2]> {
  if (marks.length === 0) return [];
  const sample = samplePolylineAt(pts, frac);
  if (!sample) return [];
  const { at: centre, u } = sample;
  const n = { x: -u.y, y: u.x };
  const out: Array<readonly [Vec2, Vec2]> = [];
  marks.forEach((m, i) => {
    const along = (i - (marks.length - 1) / 2) * HASH_PITCH_MM;
    const c = { x: centre.x + u.x * along, y: centre.y + u.y * along };
    const half = (m === "neutral" ? HASH_SHORT_MM : HASH_LONG_MM) / 2;
    const sx = n.x * half + u.x * half * HASH_SLANT;
    const sy = n.y * half + u.y * half * HASH_SLANT;
    const a = { x: c.x - sx, y: c.y - sy };
    const b = { x: c.x + sx, y: c.y + sy };
    out.push([a, b]);
    if (m === "ground") out.push([b, { x: b.x + u.x * HASH_FOOT_MM, y: b.y + u.y * HASH_FOOT_MM }]);
  });
  return out;
}

/** The key a pinned bend or waypoint list is stored under: the two devices' ids, sorted. */
export function bendKey(a: string, b: string): string {
  return a < b ? `${a}|${b}` : `${b}|${a}`;
}

function cleanHint(hint: CircuitGraphicHint): CircuitGraphicHint | null {
  const chamferRadiiMm = hint.chamferRadiiMm && Object.keys(hint.chamferRadiiMm).length > 0 ? hint.chamferRadiiMm : undefined;
  const bends = hint.bends && Object.keys(hint.bends).length > 0 ? hint.bends : undefined;
  const waypoints = hint.waypoints && Object.keys(hint.waypoints).length > 0 ? hint.waypoints : undefined;
  const flipArc = hint.flipArc && Object.keys(hint.flipArc).length > 0 ? hint.flipArc : undefined;
  const homeRun =
    hint.homeRun &&
    (hint.homeRun.memberId !== undefined ||
      hint.homeRun.tipOffset !== undefined ||
      hint.homeRun.bendOffset !== undefined ||
      hint.homeRun.labelOffset !== undefined ||
      hint.homeRun.note !== undefined)
      ? hint.homeRun
      : undefined;
  const memberLabelOffsets = hint.memberLabelOffsets && Object.keys(hint.memberLabelOffsets).length > 0 ? hint.memberLabelOffsets : undefined;
  const mwbcGroup = hint.mwbcGroup && hint.mwbcGroup.trim() !== "" ? hint.mwbcGroup.trim() : undefined;
  if (!chamferRadiiMm && !bends && !waypoints && !flipArc && !homeRun && !memberLabelOffsets && !mwbcGroup && hint.priority === undefined) return null;
  return {
    ...(chamferRadiiMm ? { chamferRadiiMm } : {}),
    ...(bends ? { bends } : {}),
    ...(waypoints ? { waypoints } : {}),
    ...(flipArc ? { flipArc } : {}),
    ...(homeRun ? { homeRun } : {}),
    ...(memberLabelOffsets ? { memberLabelOffsets } : {}),
    ...(mwbcGroup ? { mwbcGroup } : {}),
    ...(hint.priority !== undefined ? { priority: hint.priority } : {}),
  };
}

/** The view's circuit settings with one bend pinned (or cleared with null): what `set_view_properties` takes as `circuitGraphics`. */
export function withCircuitBend(view: ViewElement, linkId: string, a: string, b: string, point: Vec2 | null): CircuitGraphicsProps {
  const props = view.props?.circuitGraphics ?? {};
  const hint = props.hints?.[linkId] ?? {};
  const key = bendKey(a, b);
  const bends = { ...(hint.bends ?? {}) };
  const waypoints = { ...(hint.waypoints ?? {}) };
  delete waypoints[key];
  if (point) bends[key] = { x: Math.round(point.x), y: Math.round(point.y) };
  else delete bends[key];
  const nextHints = { ...(props.hints ?? {}) };
  const cleaned = cleanHint({ ...hint, bends, waypoints });
  if (cleaned) nextHints[linkId] = cleaned;
  else delete nextHints[linkId];
  return { ...props, hints: nextHints };
}

/**
 * Set multi-vertex spline/orthogonal waypoints on one wire span (circuit link or `"switch:<leg>"`).
 * `waypoints` is stored in canonical `a < b` order (when `a > b`, points are reversed so endpoints stay aligned).
 * Pass `null` or `[]` to clear back to automatic routing.
 */
export function withCircuitWaypoints(view: ViewElement, hintKey: string, a: string, b: string, points: readonly Vec2[] | null): CircuitGraphicsProps {
  const props = view.props?.circuitGraphics ?? {};
  const hint = props.hints?.[hintKey] ?? {};
  const key = bendKey(a, b);
  const bends = { ...(hint.bends ?? {}) };
  delete bends[key];
  const waypoints = { ...(hint.waypoints ?? {}) };
  if (points && points.length > 0) {
    const ordered = a < b ? points : [...points].reverse();
    waypoints[key] = ordered.map((pt) => ({ x: Math.round(pt.x), y: Math.round(pt.y) }));
  } else {
    delete waypoints[key];
  }
  const nextHints = { ...(props.hints ?? {}) };
  const cleaned = cleanHint({ ...hint, bends, waypoints });
  if (cleaned) nextHints[hintKey] = cleaned;
  else delete nextHints[hintKey];
  return { ...props, hints: nextHints };
}

/** Set the paper radius for one span, or pass null to inherit the plan radius. */
export function withCircuitChamferRadius(view: ViewElement, linkId: string, fromId: string, toId: string, radiusMm: number | null): CircuitGraphicsProps {
  const props = view.props?.circuitGraphics ?? {};
  const hints = { ...props.hints };
  const hint = hints[linkId] ?? {};
  const key = bendKey(fromId, toId);
  const chamferRadiiMm = { ...hint.chamferRadiiMm };
  if (radiusMm === null) delete chamferRadiiMm[key];
  else chamferRadiiMm[key] = radiusMm;
  const cleaned = cleanHint({ ...hint, chamferRadiiMm });
  if (cleaned) hints[linkId] = cleaned;
  else delete hints[linkId];
  return { ...props, hints };
}

function spanRadiusOverride(settings: ResolvedCircuitGraphics, hint: CircuitGraphicHint | undefined, key: string): number | undefined {
  const value = hint?.chamferRadiiMm?.[key];
  return settings.style === "chamfered" && value !== undefined && Number.isFinite(value) && value > 0 ? value : undefined;
}

/** Flip (or set) the automatic arc bulge direction on one wire span. */
export function withCircuitFlipArc(view: ViewElement, hintKey: string, a: string, b: string, flipped?: boolean): CircuitGraphicsProps {
  const props = view.props?.circuitGraphics ?? {};
  const hint = props.hints?.[hintKey] ?? {};
  const key = bendKey(a, b);
  const bends = { ...(hint.bends ?? {}) };
  const waypoints = { ...(hint.waypoints ?? {}) };
  delete bends[key];
  delete waypoints[key];
  const flipArc = { ...(hint.flipArc ?? {}) };
  const next = flipped ?? !flipArc[key];
  if (next) flipArc[key] = true;
  else delete flipArc[key];
  const nextHints = { ...(props.hints ?? {}) };
  const cleaned = cleanHint({ ...hint, bends, waypoints, flipArc });
  if (cleaned) nextHints[hintKey] = cleaned;
  else delete nextHints[hintKey];
  return { ...props, hints: nextHints };
}

/** Set or clear movable home-run overrides (host member, arrow tip offset, shaft curve offset, label offset) for one circuit. */
export function withCircuitHomeRun(view: ViewElement, linkId: string, homeRun: HomeRunHint | null): CircuitGraphicsProps {
  const props = view.props?.circuitGraphics ?? {};
  const hint = props.hints?.[linkId] ?? {};
  const roundPt = (pt: Vec2 | undefined) => (pt ? { x: Math.round(pt.x), y: Math.round(pt.y) } : undefined);
  const nextHr: HomeRunHint | undefined = homeRun
    ? {
        ...(homeRun.memberId !== undefined ? { memberId: homeRun.memberId } : {}),
        ...(homeRun.note !== undefined ? { note: homeRun.note } : {}),
        ...(homeRun.tipOffset !== undefined ? { tipOffset: roundPt(homeRun.tipOffset) } : {}),
        ...(homeRun.bendOffset !== undefined ? { bendOffset: roundPt(homeRun.bendOffset) } : {}),
        ...(homeRun.labelOffset !== undefined ? { labelOffset: roundPt(homeRun.labelOffset) } : {}),
      }
    : undefined;
  const nextHints = { ...(props.hints ?? {}) };
  const cleaned = cleanHint({ ...hint, homeRun: nextHr });
  if (cleaned) nextHints[linkId] = cleaned;
  else delete nextHints[linkId];
  return { ...props, hints: nextHints };
}

/** Reposition (or reset with null) one switch-leg designation ("a", "b") relative to its member anchor in model mm. */
export function withSwitchLegLabelOffset(view: ViewElement, hintKey: string, memberId: string, offsetModel: Vec2 | null): CircuitGraphicsProps {
  const props = view.props?.circuitGraphics ?? {};
  const hint = props.hints?.[hintKey] ?? {};
  const memberLabelOffsets = { ...(hint.memberLabelOffsets ?? {}) };
  if (offsetModel) memberLabelOffsets[memberId] = { x: Math.round(offsetModel.x), y: Math.round(offsetModel.y) };
  else delete memberLabelOffsets[memberId];
  const nextHints = { ...(props.hints ?? {}) };
  const cleaned = cleanHint({ ...hint, memberLabelOffsets });
  if (cleaned) nextHints[hintKey] = cleaned;
  else delete nextHints[hintKey];
  return { ...props, hints: nextHints };
}

/** Group (or ungroup with null) branch circuits into a shared-neutral Multi-Wire Branch Circuit (MWBC, NEC 210.4) combined home run. */
export function withCircuitMwbcGroup(view: ViewElement, linkIds: readonly string[], groupName: string | null): CircuitGraphicsProps {
  const props = view.props?.circuitGraphics ?? {};
  const nextHints = { ...(props.hints ?? {}) };
  const trimmed = groupName?.trim() || undefined;
  for (const id of linkIds) {
    const hint = nextHints[id] ?? {};
    const cleaned = cleanHint({ ...hint, mwbcGroup: trimmed });
    if (cleaned) nextHints[id] = cleaned;
    else delete nextHints[id];
  }
  return { ...props, hints: nextHints };
}

/** One drawn connection, in model mm. */
export interface CircuitGraphic {
  /** The actual storage key when a single controller uses a pre-existing switch-letter hint. */
  readonly hintKey?: string;
  /** Link id (and `@copy` for a typical's copy), or `switch:<leg>`. */
  readonly key: string;
  readonly linkId: string | null;
  readonly kind: "circuit" | "switch_leg";
  readonly priority: number;
  readonly dashed: boolean;
  /** Optional explicit dash pattern (paper mm), e.g. dash-dot for 0-10V / low-voltage control wiring. */
  readonly dashPattern?: readonly number[];
  /** True when a switch leg carries low-voltage control wiring (0-10V / DALI / low_voltage). */
  readonly lowVoltage?: boolean;
  /** True when a switch leg has 2+ controllers (3-way/4-way travelers). */
  readonly multiController?: boolean;
  /** Joining lines, member to member, in drawing order. */
  readonly paths: readonly (readonly Vec2[])[];
  /** Member pairs each path joins (same order as `paths`). */
  readonly joins: readonly (readonly [string, string])[];
  readonly homeRun: {
    readonly memberId: string;
    readonly from: Vec2;
    readonly tip: Vec2;
    /** Automatic sweep with a centered label beyond its arrowhead. */
    readonly sweep?: boolean;
    /** Curved home-run shaft polyline in model mm (omitted when straight `[from, tip]`). */
    readonly path?: readonly Vec2[];
    readonly label: string;
    /** Explicit model-mm label position when repositioned by the user or script. */
    readonly labelAt?: Vec2;
    /** Stacked arrowheads on a combined Multi-Wire Branch Circuit (MWBC) home run (absent / 1 for single circuit). */
    readonly arrows?: number;
    /** Total hot conductors on a combined MWBC home run (absent for single-link circuits). */
    readonly mwbcHots?: number;
  } | null;
  readonly numbers: readonly {
    readonly memberId: string;
    readonly at: Vec2;
    readonly text: string;
    /** A letter-keyed label can be stored separately from its controller's wire path. */
    readonly labelHintKey?: string;
  }[];
}

/** Paper mm: home-run arrow length, label size, the gap each side of a crossing. */
const HOME_RUN_MM = 8;
const ARROW_HEAD_MM = 1.6;
const LABEL_MM = 2.2;
const NUMBER_MM = 2;
const CROSSING_GAP_MM = 1;
/** Arc bulge as a share of the chord. */
const ARC_SAG = 0.15;
const ARC_PIECES = 12;
const SWITCH_LEG_DASH: readonly number[] = [1.5, 1];
const CONTROL_LEG_DASH: readonly number[] = [2.2, 0.8, 0.45, 0.8];
/** Paper mm between two square runs that would otherwise sit on each other; runs closer than half this count as stacked. */
const SQUARE_RUN_OFFSET_MM = 1.5;
/** How many offsets either side a square run may step before it accepts some overlap. */
const SQUARE_OFFSETS = 3;
/** Paper mm grid the drawn-runs index buckets on. */
const RUN_CELL_MM = 20;

const dist = (a: Vec2, b: Vec2) => Math.hypot(a.x - b.x, a.y - b.y);
const lerp = (a: Vec2, b: Vec2, t: number): Vec2 => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });

type Outline = PlanOutline;

/** A placed part's rendered plan boundary in world mm (symbol, schema-2 detail symbol, class symbol, or 3D body footprint). */
function symbolOutline(model: ModelState, part: PartInstance, scale: number, detail: DetailLevel = "medium", symbolScale = 1): { readonly outline: Outline[]; readonly bounds: { readonly min: Vec2; readonly max: Vec2 } | null } {
  return partPlanOutline(model, part, { detail, scale, symbolScale });
}

/** First/last crossing parameter t in (0, 1] of segment `from -> to` against `outline`, or null when it doesn't cross. Zero-allocation hot path. */
function lastCrossT(outline: readonly Outline[], from: Vec2, to: Vec2): number | null {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  let best = -1;
  for (const o of outline) {
    if (o.kind === "seg") {
      const ex = o.b.x - o.a.x;
      const ey = o.b.y - o.a.y;
      const den = dx * ey - dy * ex;
      if (den > -1e-12 && den < 1e-12) continue;
      const wx = o.a.x - from.x;
      const wy = o.a.y - from.y;
      const t = (wx * ey - wy * ex) / den;
      if (t <= best || t <= 1e-6 || t > 1) continue;
      const u = (wx * dy - wy * dx) / den;
      if (u >= -1e-9 && u <= 1 + 1e-9) best = t;
    } else {
      const fx = from.x - o.c.x;
      const fy = from.y - o.c.y;
      const a = dx * dx + dy * dy;
      if (a < 1e-12) continue;
      const b = 2 * (fx * dx + fy * dy);
      const c = fx * fx + fy * fy - o.r * o.r;
      const disc = b * b - 4 * a * c;
      if (disc < 0) continue;
      const root = Math.sqrt(disc);
      const inv2a = 1 / (2 * a);
      const t1 = (-b - root) * inv2a;
      if (t1 > best && t1 > 1e-6 && t1 <= 1) best = t1;
      const t2 = (-b + root) * inv2a;
      if (t2 > best && t2 > 1e-6 && t2 <= 1) best = t2;
    }
  }
  return best > 0 ? best : null;
}

/** Trim both ends of a polyline (curved arc or straight run) against its start and end symbol outlines without intermediate copies. */
function trimPolylineEnds(pts: readonly Vec2[], startOutline: readonly Outline[], endOutline: readonly Outline[]): Vec2[] {
  const n = pts.length;
  if (n < 2) return [...pts];
  // Start trim: last crossing going forward from pts[0] toward pts[n - 1].
  let startIdx = 0;
  let startPt: Vec2 | null = null;
  if (startOutline.length > 0) {
    let bestSeg = -1;
    let bestT = 0;
    let bestFrom: Vec2 | null = null;
    let bestTo: Vec2 | null = null;
    for (let i = 0; i + 1 < n; i++) {
      const from = pointAt(pts, i);
      const to = pointAt(pts, i + 1);
      const t = lastCrossT(startOutline, from, to);
      if (t !== null) {
        bestSeg = i;
        bestT = t;
        bestFrom = from;
        bestTo = to;
      }
    }
    if (bestFrom && bestTo) {
      const exit = lerp(bestFrom, bestTo, bestT);
      if (dist(exit, bestTo) < 0.5) {
        startIdx = bestSeg + 1;
      } else {
        startIdx = bestSeg + 1;
        startPt = exit;
      }
    }
  }
  // End trim: last crossing going backward over ONLY the start-trimmed path (including startPt).
  let endIdx = n - 1;
  let endPt: Vec2 | null = null;
  if (endOutline.length > 0) {
    let bestSeg = -1;
    let bestT = 0;
    let bestFrom: Vec2 | null = null;
    let bestTo: Vec2 | null = null;
    for (let i = n - 1; i > startIdx; i--) {
      const from = pointAt(pts, i);
      const to = pointAt(pts, i - 1);
      const t = lastCrossT(endOutline, from, to);
      if (t !== null) {
        bestSeg = i;
        bestT = t;
        bestFrom = from;
        bestTo = to;
      }
    }
    if (startPt && startIdx < n) {
      const from = pointAt(pts, startIdx);
      const t = lastCrossT(endOutline, from, startPt);
      if (t !== null) {
        bestSeg = startIdx;
        bestT = t;
        bestFrom = from;
        bestTo = startPt;
      }
    }
    if (bestSeg >= 0 && bestFrom && bestTo) {
      const exit = lerp(bestFrom, bestTo, bestT);
      if (bestSeg === startIdx && startPt) {
        // Crossing happened on the final [startPt, pts[startIdx]] segment.
        return dist(startPt, exit) >= 0.5 ? [startPt, exit] : [...pts];
      }
      if (dist(exit, bestTo) < 0.5) {
        endIdx = bestSeg - 1;
      } else {
        endIdx = bestSeg - 1;
        endPt = exit;
      }
    }
  }
  const out: Vec2[] = [];
  if (startPt) out.push(startPt);
  for (let i = startIdx; i <= endIdx; i++) out.push(pointAt(pts, i));
  if (endPt) out.push(endPt);
  return out.length >= 2 ? out : [...pts];
}

/** The connector's plan position, the symbol's connection point (the insertion point when the part has none). */
export function connectionPoint(model: ModelState, part: PartInstance, connector: string): Vec2 {
  const type = model.elements[part.typeId];
  if (type?.kind !== "part_type") return part.position;
  const c = resolveConnectors(type.definition, part.values).find((x) => x.id === connector);
  return c ? partToWorld(part, { x: c.position[0], y: c.position[1] }) : part.position;
}

/** Where a line from `from` toward `to` leaves the symbol: the last crossing of its outline before `to`, else `from`. */
export function exitPoint(outline: readonly Outline[], from: Vec2, to: Vec2): Vec2 {
  const d = { x: to.x - from.x, y: to.y - from.y };
  let best = 0;
  for (const o of outline) {
    if (o.kind === "seg") {
      const e = { x: o.b.x - o.a.x, y: o.b.y - o.a.y };
      const den = d.x * e.y - d.y * e.x;
      if (Math.abs(den) < 1e-12) continue;
      const w = { x: o.a.x - from.x, y: o.a.y - from.y };
      const t = (w.x * e.y - w.y * e.x) / den;
      const u = (w.x * d.y - w.y * d.x) / den;
      if (t > best && t <= 1 && u >= -1e-9 && u <= 1 + 1e-9) best = t;
    } else {
      const f = { x: from.x - o.c.x, y: from.y - o.c.y };
      const a = d.x * d.x + d.y * d.y;
      const b = 2 * (f.x * d.x + f.y * d.y);
      const c = f.x * f.x + f.y * f.y - o.r * o.r;
      const disc = b * b - 4 * a * c;
      if (a < 1e-12 || disc < 0) continue;
      const t = (-b + Math.sqrt(disc)) / (2 * a);
      if (t > best && t <= 1) best = t;
    }
  }
  return lerp(from, to, best);
}

/** Sample a cubic Bezier segment `p0 -> p1 -> p2 -> p3` excluding `p0` (so chained segments don't duplicate vertices). */
function cubicPoints(p0: Vec2, p1: Vec2, p2: Vec2, p3: Vec2, pieces: number): Vec2[] {
  const out: Vec2[] = [];
  for (let i = 1; i <= pieces; i++) {
    const t = i / pieces;
    const u = 1 - t;
    out.push(
      i === pieces
        ? p3
        : {
            x: u * u * u * p0.x + 3 * u * u * t * p1.x + 3 * u * t * t * p2.x + t * t * t * p3.x,
            y: u * u * u * p0.y + 3 * u * u * t * p1.y + 3 * u * t * t * p2.y + t * t * t * p3.y,
          },
    );
  }
  return out;
}

/**
 * Bounded C1 smooth curve passing strictly through `a -> m -> b` without the >180°
 * major-arc circumcircle blow-up that happens when `m` sits past `a` or `b` (or when
 * one endpoint moves close to the other while a bend stays behind).
 */
function smoothThroughThree(a: Vec2, m: Vec2, b: Vec2, halfPieces = 10): Vec2[] {
  const d1 = dist(a, m);
  const d2 = dist(m, b);
  if (d1 < 1e-3 || d2 < 1e-3) return [a, b];
  const u1 = { x: (m.x - a.x) / d1, y: (m.y - a.y) / d1 };
  const u2 = { x: (b.x - m.x) / d2, y: (b.y - m.y) / d2 };
  let tx = u1.x + u2.x;
  let ty = u1.y + u2.y;
  const tl = Math.hypot(tx, ty);
  let tm: Vec2;
  if (tl > 1e-3) {
    tm = { x: tx / tl, y: ty / tl };
  } else {
    // Tight hairpin U-turn: orient tangent perpendicular to `a -> m` toward `b` so the loop turns smoothly around `m`.
    const perp = { x: -u1.y, y: u1.x };
    const sign = (b.x - a.x) * perp.x + (b.y - a.y) * perp.y >= 0 ? 1 : -1;
    tm = { x: perp.x * sign, y: perp.y * sign };
  }
  const handle = Math.min(d1, d2) * 0.35;
  const p1 = lerp(a, m, 0.35);
  const p2 = { x: m.x - tm.x * handle, y: m.y - tm.y * handle };
  const q1 = { x: m.x + tm.x * handle, y: m.y + tm.y * handle };
  const q2 = lerp(b, m, 0.35);
  return [a, ...cubicPoints(a, p1, p2, m, halfPieces), ...cubicPoints(m, q1, q2, b, halfPieces)];
}

/**
 * Points along the circular arc through `a, m, b` from `a` to `b` when the sweep is gentle
 * (≤ 135°), falling back to a bounded C1 curve through `a -> m -> b` whenever `m` sits outside
 * the shallow-arc zone so dragged wires and moved devices never explode into a 300°+ loop.
 */
function arcThrough(a: Vec2, m: Vec2, b: Vec2): Vec2[] {
  const d = 2 * (a.x * (m.y - b.y) + m.x * (b.y - a.y) + b.x * (a.y - m.y));
  if (Math.abs(d) < 1e-9 * Math.max(1, dist(a, b) ** 2)) {
    // Collinear: if m lies past a or b, still pass through m smoothly instead of jumping past it.
    const ab = dist(a, b);
    if (dist(a, m) + dist(m, b) > ab + 1) return smoothThroughThree(a, m, b);
    return [a, b];
  }
  const sq = (p: Vec2) => p.x * p.x + p.y * p.y;
  const c = { x: (sq(a) * (m.y - b.y) + sq(m) * (b.y - a.y) + sq(b) * (a.y - m.y)) / d, y: (sq(a) * (b.x - m.x) + sq(m) * (a.x - b.x) + sq(b) * (m.x - a.x)) / d };
  const r = dist(c, a);
  const ang = (p: Vec2) => Math.atan2(p.y - c.y, p.x - c.x);
  const a0 = ang(a);
  const norm = (x: number) => ((x % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
  const toB = norm(ang(b) - a0);
  const toM = norm(ang(m) - a0);
  // Counter-clockwise from a reaches m before b, or the arc runs clockwise.
  const sweep = toM <= toB ? toB : toB - 2 * Math.PI;
  // Guard against >135° major arcs (when m is pulled past an endpoint or devices move close together).
  if (Math.abs(sweep) > (3 * Math.PI) / 4) return smoothThroughThree(a, m, b);
  const pieces = Math.max(ARC_PIECES, Math.ceil(Math.abs(sweep) / (Math.PI / 18)));
  const out: Vec2[] = [];
  for (let i = 0; i <= pieces; i++) {
    const t = a0 + (sweep * i) / pieces;
    out.push(i === 0 ? a : i === pieces ? b : { x: c.x + r * Math.cos(t), y: c.y + r * Math.sin(t) });
  }
  return out;
}

/**
 * Paper-space preview polyline for an interactive wire or home-run drag (matches committed geometry):
 * - `"orthogonal"`: crisp 90° orthogonal path through the dragged waypoint(s).
 * - `"chamfered"`: orthogonal path with rounded corner fillets (paper mm).
 * - `"arcs"` (default): smooth arc / Catmull-Rom spline.
 */
export function previewWireCurve(
  start: Vec2,
  waypoints: readonly Vec2[],
  end: Vec2,
  style: CircuitGraphicStyle = "arcs",
  chamferRadiusMm?: number,
): Vec2[] {
  if (waypoints.length === 0) return [start, end];
  const firstWaypoint = pointAt(waypoints, 0);
  if (style === "orthogonal" || style === "chamfered") {
    const corners: Vec2[] = [];
    if (waypoints.length === 1) {
      const bend = firstWaypoint;
      // Choose the axis aligned with how the drag displaced the midpoint (vertical bar at bend.x vs horizontal bar at bend.y).
      const dxSpan = Math.abs(end.x - start.x);
      const dySpan = Math.abs(end.y - start.y);
      const midY = (start.y + end.y) / 2;
      const midX = (start.x + end.x) / 2;
      const preferHorizontalBar = dySpan > dxSpan ? Math.abs(bend.y - midY) > Math.abs(bend.x - midX) : Math.abs(bend.y - midY) >= Math.abs(bend.x - midX) * 0.45;
      if (preferHorizontalBar) {
        corners.push({ x: start.x, y: bend.y }, { x: end.x, y: bend.y });
      } else {
        corners.push({ x: bend.x, y: start.y }, { x: bend.x, y: end.y });
      }
    } else {
      let prev = start;
      for (const wp of waypoints) {
        if (Math.abs(wp.x - prev.x) > 0.2 && Math.abs(wp.y - prev.y) > 0.2) corners.push({ x: wp.x, y: prev.y });
        corners.push(wp);
        prev = wp;
      }
      if (Math.abs(end.x - prev.x) > 0.2 && Math.abs(end.y - prev.y) > 0.2) corners.push({ x: prev.x, y: end.y });
    }
    const raw = [start, ...corners, end].filter((q, i, arr) => i === 0 || dist(q, arr[i - 1] ?? q) > 0.15);
    if (style !== "chamfered") return raw;
    return chamferRadiusMm === undefined ? chamferOrthogonalPath(raw, 3.2, 0.5) : roundWireCorners(raw, chamferRadiusMm);
  }
  if (waypoints.length === 1) return arcThrough(start, firstWaypoint, end);
  return splineThrough([start, ...waypoints, end]);
}

/** Centripetal Catmull-Rom smooth spline passing through every control point in `pts`. */
function splineThrough(pts: readonly Vec2[], segPieces = 10): Vec2[] {
  if (pts.length <= 2) return [...pts];
  if (pts.length === 3) return arcThrough(pointAt(pts, 0), pointAt(pts, 1), pointAt(pts, 2));
  const out: Vec2[] = [pointAt(pts, 0)];
  const n = pts.length;
  const knot = (a: Vec2, b: Vec2) => Math.max(1e-3, Math.sqrt(dist(a, b)));
  for (let i = 0; i < n - 1; i++) {
    const p0 = pointAt(pts, Math.max(0, i - 1));
    const p1 = pointAt(pts, i);
    const p2 = pointAt(pts, i + 1);
    const p3 = pointAt(pts, Math.min(n - 1, i + 2));
    const t0 = 0;
    const t1 = t0 + knot(p0, p1);
    const t2 = t1 + knot(p1, p2);
    const t3 = t2 + knot(p2, p3);
    const mix = (u: Vec2, v: Vec2, w: number): Vec2 => ({ x: u.x + (v.x - u.x) * w, y: u.y + (v.y - u.y) * w });
    for (let s = 1; s <= segPieces; s++) {
      const t = t1 + ((t2 - t1) * s) / segPieces;
      const a1 = i === 0 ? mix(p1, p2, (t - t1) / (t2 - t1)) : mix(p0, p1, (t - t0) / (t1 - t0));
      const a2 = mix(p1, p2, (t - t1) / (t2 - t1));
      const a3 = i === n - 2 ? mix(p1, p2, (t - t1) / (t2 - t1)) : mix(p2, p3, (t - t2) / (t3 - t2));
      const b1 = t2 - t0 > 1e-6 ? mix(a1, a2, (t - t0) / (t2 - t0)) : a2;
      const b2 = t3 - t1 > 1e-6 ? mix(a2, a3, (t - t1) / (t3 - t1)) : a2;
      out.push(s === segPieces ? p2 : mix(b1, b2, (t - t1) / (t2 - t1)));
    }
  }
  return out;
}

/** Resolve ordered waypoints for span `a -> b` from a hint (checking `waypoints` first, then legacy single `bends`). */
function spanWaypoints(hint: CircuitGraphicHint | undefined, aId: string, bId: string): readonly Vec2[] | undefined {
  const key = bendKey(aId, bId);
  const wps = hint?.waypoints?.[key];
  if (wps && wps.length > 0) return aId < bId ? wps : [...wps].reverse();
  const bend = hint?.bends?.[key];
  return bend ? [bend] : undefined;
}

interface Node {
  readonly id: string;
  readonly part: PartInstance;
  readonly point: Vec2;
  readonly outline: readonly Outline[];
}

/** A square line through `corners`, its ends where it leaves each symbol. */
function squarePath(a: Node, b: Node, corners: readonly Vec2[]): Vec2[] {
  const first = corners[0] ?? b.point;
  const last = corners[corners.length - 1] ?? a.point;
  const pts = [exitPoint(a.outline, a.point, first), ...corners, exitPoint(b.outline, b.point, last)];
  return pts.filter((q, i) => i === 0 || dist(q, pts[i - 1] ?? q) > 0.5);
}

/** Outward room unit normal for a wall-hosted part (`+Y` in part local space), or null for free-standing parts. */
function wallRoomNormal(node: Node): Vec2 | null {
  if (node.part.host?.kind !== "wall_face" && node.part.host?.kind !== "linked_wall_face") return null;
  const rad = (node.part.rotationDeg * Math.PI) / 180;
  return { x: -Math.sin(rad), y: Math.cos(rad) };
}

/** Furthest extent (model mm) of `node`'s rendered symbol outline along unit vector `dir` from `node.point`. */
function symbolExtentAlong(node: Node, dir: Vec2): number {
  let max = 0;
  for (const o of node.outline) {
    if (o.kind === "circle") {
      const proj = (o.c.x - node.point.x) * dir.x + (o.c.y - node.point.y) * dir.y + o.r;
      if (proj > max) max = proj;
    } else {
      const p1 = (o.a.x - node.point.x) * dir.x + (o.a.y - node.point.y) * dir.y;
      const p2 = (o.b.x - node.point.x) * dir.x + (o.b.y - node.point.y) * dir.y;
      if (p1 > max) max = p1;
      if (p2 > max) max = p2;
    }
  }
  return max;
}

/**
 * Square routes from a to b, shortest first: the two L corners (or the
 * straight run when they line up), then the same shapes with one run pushed
 * sideways by 1, 2, 3 offsets either way, so a run that would sit on top of
 * another can step beside it instead.
 * When both endpoints are wall-mounted facing the same room along an aligned
 * wall, stepping outward into the room comes first so wires don't slice through
 * adjacent receptacles along the wall face.
 */
function squareCandidates(a: Node, b: Node, step: number, chamfer = false): Vec2[][] {
  const ap = a.point;
  const bp = b.point;
  const aligned = Math.abs(ap.x - bp.x) < 1 || Math.abs(ap.y - bp.y) < 1;
  const horizontal = Math.abs(ap.y - bp.y) < 1;
  const out: Vec2[][] = [];
  const na = wallRoomNormal(a);
  const nb = wallRoomNormal(b);
  if (aligned) {
    const sameWallFace = na && nb && na.x * nb.x + na.y * nb.y > 0.7;
    const perpWall = sameWallFace && (horizontal ? Math.abs(na.y) > 0.7 : Math.abs(na.x) > 0.7);
    if (perpWall && na && nb) {
      const sign = horizontal ? (na.y >= 0 ? 1 : -1) : (na.x >= 0 ? 1 : -1);
      // Clear both symbol graphics plus enough leg length for a clean rounded fillet off the wall.
      // Stay strictly on the room side so wires never slice along the wall face or loop behind the wall.
      const clearOut = Math.max(symbolExtentAlong(a, na), symbolExtentAlong(b, nb)) + Math.max(step * 2.5, 220);
      for (let k = 0; k <= SQUARE_OFFSETS; k++) {
        const o = sign * (clearOut + k * step);
        out.push(horizontal ? [{ x: ap.x, y: ap.y + o }, { x: bp.x, y: ap.y + o }] : [{ x: ap.x + o, y: ap.y }, { x: ap.x + o, y: bp.y }]);
      }
      return out;
    }
    out.push([]);
  } else {
    // In chamfered mode (`chamfer`), wall-hosted endpoints on perpendicular or opposite walls first
    // step cleanly out perpendicular into the room before turning, so wires never cut diagonally
    // across a wall or behind a partition.
    if (chamfer && (na || nb)) {
      const stubOf = (n: Node, norm: Vec2 | null): Vec2 => {
        if (!norm) return n.point;
        const clear = symbolExtentAlong(n, norm) + Math.max(step * 1.5, 180);
        return { x: n.point.x + norm.x * clear, y: n.point.y + norm.y * clear };
      };
      const as = stubOf(a, na);
      const bs = stubOf(b, nb);
      const c1: Vec2[] = [];
      if (na) c1.push(as);
      c1.push({ x: bs.x, y: as.y });
      if (nb) c1.push(bs);
      const c2: Vec2[] = [];
      if (na) c2.push(as);
      c2.push({ x: as.x, y: bs.y });
      if (nb) c2.push(bs);
      out.push(c1, c2);
    }
    out.push([{ x: bp.x, y: ap.y }], [{ x: ap.x, y: bp.y }]);
  }
  for (let k = 1; k <= SQUARE_OFFSETS; k++) {
    for (const o of [k * step, -k * step]) {
      if (aligned) {
        out.push(horizontal ? [{ x: ap.x, y: ap.y + o }, { x: bp.x, y: ap.y + o }] : [{ x: ap.x + o, y: ap.y }, { x: ap.x + o, y: bp.y }]);
        continue;
      }
      out.push([{ x: ap.x, y: ap.y + o }, { x: bp.x, y: ap.y + o }]);
      out.push([{ x: ap.x + o, y: ap.y }, { x: ap.x + o, y: bp.y }]);
      out.push([{ x: bp.x + o, y: ap.y }, { x: bp.x + o, y: bp.y }]);
      out.push([{ x: ap.x, y: bp.y + o }, { x: bp.x, y: bp.y + o }]);
    }
  }
  return out;
}

interface FixtureBox extends PartLabelBox {
  readonly partId: string;
}

/**
 * Lines already drawn on a plan, bucketed on a model grid so a new line only
 * compares against its neighbours: what keeps square runs from stacking.
 */
export class DrawnRuns {
  private readonly cells = new Map<string, Array<readonly [Vec2, Vec2]>>();
  private readonly fixtures = new Map<string, FixtureBox[]>();
  private readonly wideFixtures: FixtureBox[] = [];

  /** `tolerance`: runs closer than this (model mm) side by side count as on top of each other. */
  constructor(
    private readonly cell: number,
    readonly tolerance: number,
  ) {}

  private keys(a: Vec2, b: Vec2, pad: number): string[] {
    const x0 = Math.floor((Math.min(a.x, b.x) - pad) / this.cell);
    const x1 = Math.floor((Math.max(a.x, b.x) + pad) / this.cell);
    const y0 = Math.floor((Math.min(a.y, b.y) - pad) / this.cell);
    const y1 = Math.floor((Math.max(a.y, b.y) + pad) / this.cell);
    const out: string[] = [];
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) out.push(`${x},${y}`);
    return out;
  }

  /** Use the printed symbol, including its rotation and view scale. Only
   * visible fixtures are obstacles, regardless of their branch membership. */
  addFixture(partId: string, bounds: PartLabelBox): void {
    const { min, max } = bounds;
    const pad = this.tolerance;
    const box = { partId, min: { x: min.x - pad, y: min.y - pad }, max: { x: max.x + pad, y: max.y + pad } };
    if (box.max.x - box.min.x > 8 * this.cell || box.max.y - box.min.y > 8 * this.cell) {
      this.wideFixtures.push(box);
      return;
    }
    for (const k of this.keys(box.min, box.max, 0)) pushTo(this.fixtures, k, box);
  }

  /** One hit per unrelated fixture, even around a rounded corner. */
  blocked(path: readonly Vec2[], from: string, to: string): readonly FixtureBox[] {
    if (!this.fixtures.size && !this.wideFixtures.length) return [];
    const hits = new Set<FixtureBox>();
    for (let i = 1; i < path.length; i++) {
      const a = pointAt(path, i - 1), b = pointAt(path, i);
      const visit = (box: FixtureBox) => {
        if (box.partId !== from && box.partId !== to && !hits.has(box) && clipSegment(a, b, box.min, box.max)) hits.add(box);
      };
      for (const box of this.wideFixtures) visit(box);
      for (const k of this.keys(a, b, 0)) this.fixtures.get(k)?.forEach(visit);
    }
    return [...hits];
  }

  add(path: readonly Vec2[]): void {
    for (let i = 0; i + 1 < path.length; i++) {
      const s = [pointAt(path, i), pointAt(path, i + 1)] as const;
      for (const k of this.keys(s[0], s[1], 0)) pushTo(this.cells, k, s);
    }
  }

  /** Length of `path` (model mm) lying along a drawn run, within the tolerance. */
  overlap(path: readonly Vec2[]): number {
    return this.interference(path).overlap;
  }

  /** Prefer the other elbow when the first crosses a run. Shared
   * terminals and lines that only touch at a bend are not crossings. */
  interference(path: readonly Vec2[]): { overlap: number; crossings: number } {
    let total = 0, crossings = 0;
    for (let i = 0; i + 1 < path.length; i++) {
      const a = pointAt(path, i);
      const b = pointAt(path, i + 1);
      const seen = new Set<readonly [Vec2, Vec2]>();
      for (const k of this.keys(a, b, this.tolerance)) {
        for (const s of this.cells.get(k) ?? []) {
          if (seen.has(s)) continue;
          seen.add(s);
          const cut = cross({ a, b }, { a: s[0], b: s[1] });
          if (cut && cut.t > 0 && cut.t < 1 && cut.u > 0 && cut.u < 1) crossings++;
          total += collinearOverlap(a, b, s[0], s[1], this.tolerance);
        }
      }
    }
    return { overlap: total, crossings };
  }
}

/** How far segment p..q runs along r..s (parallel and within `tolerance` of it), in mm; 0 when they only touch or cross. */
export function collinearOverlap(p: Vec2, q: Vec2, r: Vec2, s: Vec2, tolerance: number): number {
  const len = dist(p, q);
  const other = dist(r, s);
  if (len < 1e-6 || other < 1e-6) return 0;
  const u = { x: (q.x - p.x) / len, y: (q.y - p.y) / len };
  if (Math.abs(u.x * (s.y - r.y) - u.y * (s.x - r.x)) / other > 1e-6) return 0;
  if (Math.abs(u.x * (r.y - p.y) - u.y * (r.x - p.x)) > tolerance) return 0;
  const t0 = u.x * (r.x - p.x) + u.y * (r.y - p.y);
  const t1 = u.x * (s.x - p.x) + u.y * (s.y - p.y);
  const lo = Math.max(0, Math.min(t0, t1));
  const hi = Math.min(len, Math.max(t0, t1));
  return hi - lo > tolerance ? hi - lo : 0;
}

function pathLength(path: readonly Vec2[]): number {
  let total = 0;
  let prev: Vec2 | undefined;
  for (const p of path) {
    if (prev) total += dist(prev, p);
    prev = p;
  }
  return total;
}

/** Round 90° corners of an orthogonal polyline with smooth circular arc fillets. */
function chamferOrthogonalPath(pts: readonly Vec2[], radiusMm: number, minRadiusMm = 20): Vec2[] {
  if (pts.length < 3 || radiusMm < minRadiusMm) return [...pts];
  const ARC_STEPS = 6;
  const out: Vec2[] = [pointAt(pts, 0)];
  for (let i = 1; i < pts.length - 1; i++) {
    const prev = pointAt(pts, i - 1);
    const curr = pointAt(pts, i);
    const next = pointAt(pts, i + 1);
    const d1 = dist(prev, curr);
    const d2 = dist(curr, next);
    if (d1 < 0.2 || d2 < 0.2) {
      out.push(curr);
      continue;
    }
    const u1x = (curr.x - prev.x) / d1;
    const u1y = (curr.y - prev.y) / d1;
    const u2x = (next.x - curr.x) / d2;
    const u2y = (next.y - curr.y) / d2;
    const dot = u1x * u2x + u1y * u2y;
    // Only fillet near-orthogonal bends (skip collinear or sharp reverse points).
    if (Math.abs(dot) > 0.25) {
      out.push(curr);
      continue;
    }
    const r = Math.min(radiusMm, d1 * 0.45, d2 * 0.45);
    if (r < minRadiusMm) {
      out.push(curr);
      continue;
    }
    // Tangent start & end points; quadratic Bezier with control point at `curr` closely matches a quarter-circle fillet.
    const p0x = curr.x - u1x * r;
    const p0y = curr.y - u1y * r;
    const p2x = curr.x + u2x * r;
    const p2y = curr.y + u2y * r;
    for (let s = 0; s <= ARC_STEPS; s++) {
      const t = s / ARC_STEPS;
      const omt = 1 - t;
      out.push({
        x: omt * omt * p0x + 2 * omt * t * curr.x + t * t * p2x,
        y: omt * omt * p0y + 2 * omt * t * curr.y + t * t * p2y,
      });
    }
  }
  out.push(pointAt(pts, pts.length - 1));
  return out;
}

/** A wide fixture can occupy every normal parallel lane. Try the near
 * edges of those fixtures too, staying on the room side of aligned walls.
 * A bounded local bend is preferable to a detour across the building. */
function fixtureBypasses(a: Node, b: Node, blocked: readonly FixtureBox[], step: number): Vec2[][] {
  const paths: Vec2[][] = [];
  const na = wallRoomNormal(a), nb = wallRoomNormal(b);
  for (const axis of ["x", "y"] as const) {
    const along = axis === "x" ? "y" : "x";
    if (Math.abs(a.point[along] - b.point[along]) < 1) continue;
    let min = Infinity, max = -Infinity;
    for (const box of blocked) {
      min = Math.min(min, box.min[axis]);
      max = Math.max(max, box.max[axis]);
    }
    for (const at of [min - step, max + step]) {
      const da = at - a.point[axis], db = at - b.point[axis];
      if (Math.min(Math.abs(da), Math.abs(db)) > Math.max(1000, step * 8)) continue;
      if ((na && Math.abs(na[axis]) > 0.7 && da * na[axis] < 0) ||
          (nb && Math.abs(nb[axis]) > 0.7 && db * nb[axis] < 0)) continue;
      paths.push([{ ...a.point, [axis]: at }, { ...b.point, [axis]: at }]);
    }
  }
  return paths;
}

/** Pinned paths win. For automatic runs prefer clear fixtures, unstacked wires and simple bends. */
function squareJoin(a: Node, b: Node, waypoints: readonly Vec2[] | undefined, drawn: DrawnRuns, step: number, chamfer: boolean, radiusMm?: number): Vec2[] {
  const finish = (pts: Vec2[]) => {
    if (!chamfer) return pts;
    return radiusMm === undefined ? chamferOrthogonalPath(pts, Math.max(220, step * 1.35)) : roundWireCorners(pts, radiusMm);
  };
  if (waypoints && waypoints.length === 1) {
    const bend = pointAt(waypoints, 0);
    const dxSpan = Math.abs(b.point.x - a.point.x);
    const dySpan = Math.abs(b.point.y - a.point.y);
    const midY = (a.point.y + b.point.y) / 2;
    const midX = (a.point.x + b.point.x) / 2;
    const preferHorizontalBar = dySpan > dxSpan ? Math.abs(bend.y - midY) > Math.abs(bend.x - midX) : Math.abs(bend.y - midY) >= Math.abs(bend.x - midX) * 0.45;
    const corners = preferHorizontalBar
      ? [{ x: a.point.x, y: bend.y }, { x: b.point.x, y: bend.y }]
      : [{ x: bend.x, y: a.point.y }, { x: bend.x, y: b.point.y }];
    return finish(squarePath(a, b, corners));
  }
  if (waypoints && waypoints.length > 1) {
    const corners: Vec2[] = [];
    let prev = a.point;
    for (const wp of waypoints) {
      if (Math.abs(wp.x - prev.x) > 1 && Math.abs(wp.y - prev.y) > 1) corners.push({ x: wp.x, y: prev.y });
      corners.push(wp);
      prev = wp;
    }
    if (Math.abs(b.point.x - prev.x) > 1 && Math.abs(b.point.y - prev.y) > 1) corners.push({ x: prev.x, y: b.point.y });
    return finish(squarePath(a, b, corners));
  }
  let best: Vec2[] | null = null;
  let bestOverlap = Infinity;
  let bestLength = Infinity;
  let bestHits = Infinity;
  let bestCrossings = Infinity;
  let bestCorners = Infinity;
  const candidates = squareCandidates(a, b, step, chamfer);
  let triedBypass = false;
  for (const corners of candidates) {
    const path = squarePath(a, b, corners);
    // An L between wall stubs can double back over either stub. Try the other
    // turn before scoring against other wires, even when the plan is empty.
    if (chamfer && path.some((p, i) => {
      const prev = path[i - 1];
      const next = path[i + 1];
      return prev && next && collinearOverlap(prev, p, p, next, 1e-6) > 0;
    })) continue;
    const finished = finish(path);
    const hits = drawn.blocked(finished, a.id, b.id);
    if (hits.length && !triedBypass) {
      candidates.push(...fixtureBypasses(a, b, hits, step));
      triedBypass = true;
    }
    if (hits.length > bestHits) continue;
    const { overlap: over, crossings } = drawn.interference(path);
    const length = pathLength(path);
    // Prefer a clear alternate elbow. Do not introduce extra jogs just
    // to dodge a crossing when a simple elbow can use the paper gap.
    const fewerCrossings = crossings < bestCrossings || (crossings === bestCrossings && length < bestLength - 1e-6);
    const simpler = corners.length < bestCorners || (corners.length === bestCorners && fewerCrossings);
    if (hits.length < bestHits || over < bestOverlap - 1e-6 || (Math.abs(over - bestOverlap) <= 1e-6 && simpler)) {
      best = finished;
      bestHits = hits.length;
      bestCrossings = crossings;
      bestCorners = corners.length;
      bestOverlap = over;
      bestLength = length;
    }
    // Candidates come shortest first, so the first clear one is the answer.
    if (!hits.length && over === 0 && !crossings) break;
  }
  return best ?? finish(squarePath(a, b, []));
}

/** The joining line between two members in the view's style, trimmed cleanly at each symbol's rendered boundary. */
function joinPath(style: CircuitGraphicStyle, a: Node, b: Node, waypoints: readonly Vec2[] | undefined, flip: boolean, drawn: DrawnRuns, scale: number, chamferRadiusMm?: number, powerArc?: readonly Vec2[]): Vec2[] {
  const step = SQUARE_RUN_OFFSET_MM * scale;
  if (style === "orthogonal" || style === "chamfered") {
    return squareJoin(a, b, waypoints, drawn, step, style === "chamfered", chamferRadiusMm === undefined ? undefined : chamferRadiusMm * scale);
  }
  if (waypoints && waypoints.length === 1) return trimPolylineEnds(arcThrough(a.point, pointAt(waypoints, 0), b.point), a.outline, b.outline);
  if (waypoints && waypoints.length > 1) return trimPolylineEnds(splineThrough([a.point, ...waypoints, b.point]), a.outline, b.outline);
  const pa = exitPoint(a.outline, a.point, b.point);
  const pb = exitPoint(b.outline, b.point, a.point);
  const chord = dist(a.point, b.point);
  if (chord < 1) return [pa, pb];
  const visibleSpan = dist(pa, pb);
  let nx = -(b.point.y - a.point.y) / chord;
  let ny = (b.point.x - a.point.x) / chord;
  // When devices are mounted on a wall face (local +Y points into the room), bow the arc
  // toward the room side so wiring never loops backward into the wall thickness or outside a corner.
  let roomX = 0;
  let roomY = 0;
  for (const node of [a, b]) {
    if (node.part.host?.kind !== "wall_face" && node.part.host?.kind !== "linked_wall_face") continue;
    const rad = (node.part.rotationDeg * Math.PI) / 180;
    roomX += -Math.sin(rad);
    roomY += Math.cos(rad);
  }
  if (roomX * nx + roomY * ny < -1e-6) {
    nx = -nx;
    ny = -ny;
  }
  if (flip) {
    nx = -nx;
    ny = -ny;
  }
  const mid = lerp(a.point, b.point, 0.5);
  const arc = (sag: number) => trimPolylineEnds(
    arcThrough(a.point, { x: mid.x + nx * sag, y: mid.y + ny * sag }, b.point), a.outline, b.outline,
  );
  const sag = visibleSpan * ARC_SAG;
  const path = arc(sag);
  if (!powerArc || flip || powerArc.length !== path.length) return path;
  // The two trees can traverse the same pair in either direction. Keep
  // already distinct routes, and keep a wall-mounted arc on the room side.
  const stacked = (reverse: boolean) => path.every((point, i) => {
    const other = powerArc[reverse ? powerArc.length - 1 - i : i];
    return other && dist(point, other) < drawn.tolerance;
  });
  return stacked(false) || stacked(true) ? arc(sag + Math.min(step, sag)) : path;
}

/** Members joined nearest-neighbour from `start` (ties: the order they were added). Display only. */
function chain(start: Node, rest: readonly Node[]): [Node, ...Node[]] {
  const out: [Node, ...Node[]] = [start];
  const left = [...rest];
  let at = start;
  for (let next = left[0]; next; next = left[0]) {
    let nearest = dist(at.point, next.point);
    for (const n of left) {
      const d = dist(at.point, n.point);
      if (d < nearest) {
        nearest = d;
        next = n;
      }
    }
    left.splice(left.indexOf(next), 1);
    out.push(next);
    at = next;
  }
  return out;
}

/** Keep edited pairs eligible before automatic routing. Home-run and label hints don't pin spans. */
function editedSpans(hint: CircuitGraphicHint | undefined): ReadonlySet<string> | undefined {
  if (!hint) return undefined;
  const pairs = new Set([
    ...Object.keys(hint.bends ?? {}), ...Object.keys(hint.waypoints ?? {}),
    ...Object.keys(hint.chamferRadiiMm ?? {}),
  ]);
  // A stored false is the automatic arc, just as clearing the flip in the editor is.
  if (hint.flipArc) for (const key of Object.keys(hint.flipArc)) if (hint.flipArc[key]) pairs.add(key);
  return pairs.size ? pairs : undefined;
}

/**
 * Prim's tree in drawing order. The home run, or all controllers already
 * joined by travelers, are the initial tree. Keep edited spans ahead of
 * automatic ones. Each new member updates the remaining distances once.
 */
function joinPairs(style: CircuitGraphicStyle, start: Node, rest: readonly Node[], otherRoots: readonly Node[] = [], pinned?: ReadonlySet<string>): Array<readonly [Node, Node]> {
  const metric = style === "orthogonal" ? (p: Vec2, q: Vec2) => Math.abs(p.x - q.x) + Math.abs(p.y - q.y) : dist;
  const cost = (a: Node, b: Node) => pinned?.has(bendKey(a.id, b.id)) ? -1 : metric(a.point, b.point);
  const left = rest.map((node) => ({ node, parent: start, cost: cost(start, node) }));
  const consider = (next: Node) => {
    for (const l of left) {
      const d = cost(next, l.node);
      if (d < l.cost) {
        l.cost = d;
        l.parent = next;
      }
    }
  };
  otherRoots.forEach(consider);
  const out: Array<readonly [Node, Node]> = [];
  for (let next = left[0]; next; next = left[0]) {
    for (const l of left) if (l.cost < next.cost) next = l;
    left.splice(left.indexOf(next), 1);
    out.push([next.parent, next.node]);
    consider(next.node);
  }
  return out;
}

/**
 * For wall-mounted paper symbols whose insertion point `(0, 0)` sits on the
 * wall finish face while the symbol body sits out in the room (`+Y`), wire arcs
 * and home runs should radiate from the symbol's circle / body center rather
 * than the wall-face prong tip so trimmed wires stop cleanly at the symbol rim.
 */
function wireAnchorPoint(model: ModelState, base: Vec2, part: PartInstance, outline: readonly Outline[], bounds: { readonly min: Vec2; readonly max: Vec2 } | null): Vec2 {
  let circleCount = 0;
  let allOutside = true;
  let sx = 0;
  let sy = 0;
  for (const o of outline) {
    if (o.kind !== "circle") continue;
    circleCount++;
    const dx = base.x - o.c.x;
    const dy = base.y - o.c.y;
    const lim = o.r + 1e-3;
    if (dx * dx + dy * dy <= lim * lim) {
      allOutside = false;
      break;
    }
    sx += o.c.x;
    sy += o.c.y;
  }
  if (circleCount > 0 && allOutside) {
    return { x: sx / circleCount, y: sy / circleCount };
  }
  const type = model.elements[part.typeId];
  if (bounds && (part.host?.kind === "wall_face" || part.host?.kind === "linked_wall_face" ||
      (type?.kind === "part_type" && isWallFaceMountable(type.definition)))) {
    const cx = (bounds.min.x + bounds.max.x) * 0.5;
    const cy = (bounds.min.y + bounds.max.y) * 0.5;
    if (
      base.x < bounds.min.x - 1e-3 ||
      base.x > bounds.max.x + 1e-3 ||
      base.y < bounds.min.y - 1e-3 ||
      base.y > bounds.max.y + 1e-3 ||
      (cx - base.x) * (cx - base.x) + (cy - base.y) * (cy - base.y) > 1
    ) {
      return { x: cx, y: cy };
    }
  }
  return base;
}

function nodeOf(model: ModelState, part: PartInstance, connector: string, scale: number, detail: DetailLevel = "medium", symbolScale = 1): Node {
  const base = connectionPoint(model, part, connector);
  const { outline, bounds } = symbolOutline(model, part, scale, detail, symbolScale);
  return { id: part.id, part, point: wireAnchorPoint(model, base, part, outline, bounds), outline };
}

export function isLocalDisconnectPart(model: Pick<ModelState, "elements">, part: PartInstance): boolean {
  const type = model.elements[part.typeId];
  return type?.kind === "part_type" && distributionKindOf(type, part) === "disconnect";
}

/** Find the upstream feeder/branch link feeding a local disconnect switch so plan wiring runs `equipment -> disconnect -> home run (upstream panel circuit)`. */
export function upstreamLinkOfPart(model: Pick<ModelState, "elements">, partId: string): ServiceLink | null {
  const part = model.elements[partId];
  if (part?.kind !== "part") return null;
  const info = distributionOf(model.elements, part);
  return info ? distributionSupplyLink(model.elements, part, info) : null;
}

/** A paper-sized sweep starting at the actual symbol boundary. Mirror near a crop edge. */
function sweptHomeRun(home: Node, scale: number, view: ViewElement, turn: number) {
  const step = (origin: Vec2, x: number, y: number) => {
    const d = rotatePlanVector({ x: x * scale, y: y * scale }, -turn);
    return { x: origin.x + d.x, y: origin.y + d.y };
  };
  const sweep = (x: number, y: number) => {
    const from = exitPoint(home.outline, home.point, step(home.point, x * 1e4, 0));
    const tip = step(from, x * 2.35, y * 6.72);
    const hrPath = [from, ...cubicPoints(from, step(from, x * 2.9, y * 0.65), step(from, x * 3.86, y * 4.1), tip, 16)];
    return { from, tip, hrPath };
  };
  const fits = (p: Vec2) => p.x >= view.cropMin.x && p.x <= view.cropMax.x && p.y >= view.cropMin.y && p.y <= view.cropMax.y;
  const first = sweep(-1, 1);
  let visible: typeof first | undefined;
  for (const y of [1, -1]) {
    for (const x of [-1, 1]) {
      const candidate = x === -1 && y === 1 ? first : sweep(x, y);
      if (!fits(candidate.tip)) continue;
      visible ??= candidate;
      if (fits(step(candidate.tip, x * 5, y * 3.5))) return candidate;
    }
  }
  // A narrow crop may fit the arrow but need an alternate label position.
  return visible ?? first;
}

/** The circuit drawing for one link in model mm, or null when none of its members is shown. */
function linkGraphic(model: ModelState, view: ViewElement, link: ServiceLink, shown: ReadonlyMap<string, PartInstance>, settings: ResolvedCircuitGraphics, scale: number, typ: boolean, drawn: DrawnRuns, detail: DetailLevel = "medium", symbolScale = 1): CircuitGraphic | null {
  const hint = settings.hints[link.id];
  const hrHint = hint?.homeRun;
  // A control on another branch (or outside the view) cannot replace a visible feed.
  // Index only this branch's visible wall controls, using the same leg reader as the dashed paths.
  const stations = new Map<string, string>();
  if (settings.switchLegs && !settings.showSwitchedFixturePower && settings.style !== "numbers") {
    for (const m of link.members) {
      const part = shown.get(m.elementId);
      if (!part || !legOf(part)) continue;
      const type = model.elements[part.typeId];
      if (type?.kind === "part_type" && isLightingController(part, type) && isWallFaceMountable(type.definition)) stations.set(part.id, legOf(part));
    }
  }
  const legs = new Set(stations.values());
  const switched = new Set<string>();
  const nodes: Node[] = [];
  let pinned: Node | undefined;
  for (const m of link.members) {
    const part = shown.get(m.elementId);
    if (!part) continue;
    const type = model.elements[part.typeId];
    const leg = legs.size && type?.kind === "part_type" ? switchedLegOf(part, type) : "";
    if (legs.has(leg) && type?.kind === "part_type" && type.definition.category === "lighting_fixture" &&
        m.connector !== "unswitched") {
      switched.add(leg);
      // Honor a manually placed arrow without reintroducing solid spans to that fixture.
      if (hrHint?.memberId === part.id) pinned = nodeOf(model, part, m.connector, scale, detail, symbolScale);
      continue;
    }
    nodes.push(nodeOf(model, part, m.connector, scale, detail, symbolScale));
  }
  if (nodes.length === 0) return null;
  const rawSource = model.elements[link.source.elementId];
  // When a branch link is fed from a local disconnect switch (e.g. HP-1-1,3,5 -> SD-RTU-1 -> RTU-1),
  // connect equipment -> disconnect with a real branch wire and draw the home-run arrow OUT OF the
  // disconnect pointing toward the upstream panel with the panel circuit designation (never "SD-RTU-1 to RTU-1").
  const localDisconnect = rawSource?.kind === "part" && isLocalDisconnectPart(model, rawSource) ? rawSource : null;
  const upstreamLink = localDisconnect ? upstreamLinkOfPart(model, localDisconnect.id) : null;
  const effectiveLink = upstreamLink ?? link;
  const source = model.elements[effectiveLink.source.elementId] ?? rawSource;
  const sourceAt = source?.kind === "part" ? source.position : null;
  let discNode: Node | null = null;
  if (localDisconnect) {
    const shownDisc = shown.get(localDisconnect.id);
    if (shownDisc && !nodes.some((n) => n.id === shownDisc.id)) {
      const discConn = model.elements[shownDisc.typeId]?.kind === "part_type"
        ? (model.elements[shownDisc.typeId] as { definition: { connectors: readonly { id: string }[] } }).definition.connectors[0]?.id ?? "line"
        : "line";
      discNode = nodeOf(model, shownDisc, discConn, scale, detail, symbolScale);
      nodes.push(discNode);
    }
  }
  const roots = switched.size ? nodes.filter(n => switched.has(stations.get(n.id) ?? "")) : nodes;
  const explicit = hrHint?.memberId ? nodes.find(n => n.id === hrHint.memberId) : undefined;
  let root = explicit ?? discNode ?? roots[0];
  if (!root) throw new Error(`Circuit ${link.id} has no device on this plan to start its home run from.`);
  if (!explicit && !discNode && sourceAt) {
    for (const n of roots) if (dist(n.part.position, sourceAt) < dist(root.part.position, sourceAt)) root = n;
  }
  const home = pinned ?? root;
  const paths: Vec2[][] = [];
  const joins: Array<[string, string]> = [];
  const name = serviceLinkName(model.elements, effectiveLink);
  let homeRun: CircuitGraphic["homeRun"] = null;
  if (settings.homeRuns) {
    let tip: Vec2;
    let hrPath: Vec2[];
    let from: Vec2;
    const autoCurve = settings.curvedHomeRuns && !hrHint?.tipOffset && !hrHint?.bendOffset;
    if (autoCurve) {
      ({ from, tip, hrPath } = sweptHomeRun(home, scale, view, viewRotationDeg(siteOf(model), view)));
    } else if (hrHint?.tipOffset && dist({ x: 0, y: 0 }, hrHint.tipOffset) > 1) {
      tip = { x: home.point.x + hrHint.tipOffset.x, y: home.point.y + hrHint.tipOffset.y };
      if (hrHint.bendOffset) {
        const bend = { x: home.point.x + hrHint.bendOffset.x, y: home.point.y + hrHint.bendOffset.y };
        hrPath = trimPolylineEnds(arcThrough(home.point, bend, tip), home.outline, []);
        from = hrPath[0] ?? home.point;
      } else {
        from = exitPoint(home.outline, home.point, tip);
        hrPath = [from, tip];
      }
    } else {
      const toward = sourceAt && dist(sourceAt, home.point) > 1 ? sourceAt : { x: home.point.x + 1, y: home.point.y };
      const len = dist(home.point, toward);
      from = exitPoint(home.outline, home.point, { x: home.point.x + (toward.x - home.point.x) * 1e6, y: home.point.y + (toward.y - home.point.y) * 1e6 });
      tip = { x: from.x + ((toward.x - home.point.x) / len) * HOME_RUN_MM * scale, y: from.y + ((toward.y - home.point.y) / len) * HOME_RUN_MM * scale };
      if (hrHint?.bendOffset) {
        const bend = { x: home.point.x + hrHint.bendOffset.x, y: home.point.y + hrHint.bendOffset.y };
        hrPath = trimPolylineEnds(arcThrough(home.point, bend, tip), home.outline, []);
        from = hrPath[0] ?? from;
      } else {
        hrPath = [from, tip];
      }
    }
    const buildHomeRunLabel = (l: ServiceLink, baseName: string, isTyp: boolean, explicitNote?: string): string => {
      const parts: string[] = [isTyp ? `${baseName} TYP.` : baseName];
      const note = explicitNote?.trim();
      if (note) {
        parts.push(drawingCaps(note));
      } else {
        const desc = (l.description ?? "").toUpperCase();
        const designRec = (l.design?.electrical ?? l.electrical) as Record<string, unknown> | undefined;
        const tags: string[] = [];
        if (designRec?.breaker_lock === true || designRec?.breakerLock === true || /\bBREAKER\s+LOCK\b|\[BL\]/.test(desc)) {
          tags.push("BL");
        }
        if (designRec?.shunt_trip === true || designRec?.shuntTrip === true || /\bSHUNT\s+TRIP\b/.test(desc)) {
          tags.push("SHUNT TRIP");
        }
        const viaMatch = desc.match(/\bVIA\s+(?:TIME\s*CLOCK|CONTACTOR|RELAY|PHOTOCELL|EM\s*TRANSFER|UPS)\b/);
        if (viaMatch) tags.push(viaMatch[0]);
        const design = electricalLinkDesign(l);
        const rating = design?.ratingA;
        if (settings.style === "chamfered" && (rating === 15 || rating === 20 || rating === 30)) {
          const cond = design?.conductors;
          const stated = cond?.phaseSize ?? readBranchWireSettings(model.elements).copper[rating];
          const size = parseConductorSize(stated);
          const material = cond?.material ?? "cu";
          if (size !== DEFAULT_BRANCH_WIRE_SETTINGS.copper[rating] || material !== "cu") {
            tags.push(`${size ? sizeLabel(size) : stated} ${material.toUpperCase()}`);
          }
        }
        if (tags.length > 0) parts.push(`(${tags.join(", ")})`);
      }
      return parts.join(" ");
    };

    const labelAt = hrHint?.labelOffset ? { x: tip.x + hrHint.labelOffset.x, y: tip.y + hrHint.labelOffset.y } : undefined;
    homeRun = {
      memberId: home.id,
      ...(autoCurve ? { sweep: true } : {}),
      from,
      tip,
      ...(hrPath.length > 2 ? { path: hrPath } : {}),
      label: buildHomeRunLabel(effectiveLink, name, typ, hrHint?.note),
      ...(labelAt ? { labelAt } : {}),
    };
    drawn.add(hrPath);
  }
  if (settings.showCircuits && (settings.style === "arcs" || settings.style === "orthogonal" || settings.style === "chamfered")) {
    for (const [a, b] of joinPairs(settings.style, root, nodes.filter((n) => n !== root), [], editedSpans(hint))) {
      const k = bendKey(a.id, b.id);
      const path = joinPath(settings.style, a, b, spanWaypoints(hint, a.id, b.id), hint?.flipArc?.[k] === true, drawn, scale, spanRadiusOverride(settings, hint, k) ?? settings.chamferRadiusMm);
      if (settings.style === "orthogonal" || settings.style === "chamfered") drawn.add(path);
      paths.push(path);
      joins.push([a.id, b.id]);
    }
  }
  const numbers =
    settings.showCircuits && settings.style === "numbers" && link.source.positions.length > 0
      ? nodes.map((n) => {
          const r = n.outline.reduce((m, o) => Math.max(m, o.kind === "circle" ? o.r + dist(o.c, n.point) : Math.max(dist(o.a, n.point), dist(o.b, n.point))), 0);
          const off = r + 1.2 * scale;
          return { memberId: n.id, at: { x: n.point.x + off * Math.SQRT1_2, y: n.point.y + off * Math.SQRT1_2 }, text: [...link.source.positions].sort((x, y) => x - y).join(",") };
        })
      : [];
  return { key: link.id, linkId: link.id, kind: "circuit", priority: hint?.priority ?? (link.role === "feeder" ? 3 : 2), dashed: false, paths, joins, homeRun, numbers };
}

function legOf(part: PartInstance): string {
  return readSwitchLeg(part);
}

function switchLegLabelPoint(model: ModelState, node: Node, scale: number, symbolScale: number, detail: DetailLevel, offset?: Vec2): Vec2 {
  if (offset) return { x: node.point.x + offset.x, y: node.point.y + offset.y };
  // Compute full visual outline radius around `node.point` and clear subscripts like `$3`, `$4`, `$D` on switches (which sit at +1.55 mm right, -0.7 mm down).
  let maxX = node.point.x;
  let maxY = node.point.y;
  let minY = node.point.y;
  for (const o of node.outline) {
    if (o.kind === "circle") {
      maxX = Math.max(maxX, o.c.x + o.r);
      maxY = Math.max(maxY, o.c.y + o.r);
      minY = Math.min(minY, o.c.y - o.r);
    } else {
      maxX = Math.max(maxX, o.a.x, o.b.x);
      maxY = Math.max(maxY, o.a.y, o.b.y);
      minY = Math.min(minY, o.a.y, o.b.y);
    }
  }
  const s = scale * symbolScale;
  const hasSubscript = hasSymbolSubscript(model, node.part);
  const r = Math.max(maxX - node.point.x, (maxY - minY) / 2);
  let x = (hasSubscript ? Math.max(maxX, node.point.x + 1.6 * s) : node.point.x + r) + 1.15 * s;
  const y = hasSubscript ? maxY + 0.5 * s : node.point.y - (maxY - minY) * 0.15;
  // The wire outline excludes text. Use the renderer's padded, rotated
  // word boxes without expanding the outline where wires terminate.
  const boxes: PartLabelBox[] = [];
  drawPartSymbol(model, node.part, () => {}, () => {}, null, detail, {
    scale, symbolScale, takenBoxes: boxes, showMark: false, skipClearances: true, circle: () => {},
  });
  for (const box of boxes) if (box.words) x = Math.max(x, box.max.x);
  return { x, y };
}

function hasSymbolSubscript(model: ModelState, part: PartInstance): boolean {
  const type = model.elements[part.typeId];
  if (type?.kind !== "part_type") return false;
  return type.definition.symbol.some((p) => p.kind === "text" && p.uprightOffset !== undefined);
}

const switchLetterSize = (labelSize: number) => Math.max(1.7, Math.min(labelSize * 0.85, 2.2));

// Reserve the printed cap width even while picking outside the sheet draw pass.
const switchLetterWidth = (text: string, size: number, bold?: boolean) => estimateTextWidthMm(drawingCaps(text), size, bold);

/** Reserve explicit offsets first, even when their devices come last in the chain.
 * Both picking and drawing consume these same model anchors. */
function spaceSwitchLetters(model: ModelState, view: ViewElement, legs: CircuitGraphic[], shown: ReadonlyMap<string, PartInstance>, settings: ResolvedCircuitGraphics, scale: number, detail: DetailLevel, symbolScale: number): CircuitGraphic[] {
  if (!settings.switchLegLabels || legs.length === 0) return legs;
  const taken = new PartLabelIndex(scale, viewRotationDeg(siteOf(model), view));
  const style = resolveTextStyle(model, "link_label");
  const size = switchLetterSize(style?.textSizeMm ?? LABEL_MM) * scale;
  // Page coordinates are y-up and the anchor is the text baseline.
  const box = (at: Vec2, width: number) => ({
    min: { x: at.x, y: at.y - size * 0.25 },
    max: { x: at.x + width, y: at.y + size },
  });
  const moved = new Set<CircuitGraphic["numbers"][number]>();
  for (const pinned of [true, false]) {
    for (const leg of legs) {
      for (const n of leg.numbers) {
        const offsets = settings.hints[n.labelHintKey ?? leg.hintKey ?? leg.key]?.memberLabelOffsets;
        if ((offsets?.[n.memberId] !== undefined) !== pinned) continue;
        const bounds = box(taken.page.to(n.at), switchLetterWidth(n.text, size, style?.bold));
        if (!pinned && taken.overlaps(bounds)) moved.add(n);
        else taken.add(bounds);
      }
    }
  }
  if (!moved.size) return legs;
  // Only a crowded plan needs the symbol obstacles for the alternative positions.
  for (const leg of legs) for (const n of leg.numbers) {
    const part = shown.get(n.memberId);
    if (part) drawPartSymbol(model, part, () => {}, () => {}, null, detail, {
      scale, symbolScale, takenBoxes: taken, showMark: false, skipClearances: true, circle: () => {},
    });
  }
  return legs.map(leg => ({
    ...leg,
    numbers: leg.numbers.map(n => {
      if (!moved.has(n)) return n;
      const at = taken.page.to(n.at);
      const width = switchLetterWidth(n.text, size, style?.bold);
      const dy = size * 1.5;
      for (const candidate of [{ x: at.x, y: at.y + dy }, { x: at.x, y: at.y - dy }, { x: at.x + width + size * 0.25, y: at.y }]) {
        const bounds = box(candidate, width);
        if (taken.overlaps(bounds)) continue;
        taken.add(bounds);
        return { ...n, at: taken.page.from(candidate) };
      }
      taken.add(box(at, width));
      return n;
    }),
  }));
}

/** Dashed switch legs and low-voltage control loops retain the printed letter
 * and chain multi-way controls within their own branch. */
function switchLegs(model: ModelState, shown: ReadonlyMap<string, PartInstance>, settings: ResolvedCircuitGraphics, scale: number, drawn: DrawnRuns, circuits: readonly CircuitGraphic[], detail: DetailLevel = "medium", symbolScale = 1): CircuitGraphic[] {
  const controllersByLeg = new Map<string, PartInstance[]>();
  const loadsByLeg = new Map<string, PartInstance[]>();
  for (const part of shown.values()) {
    const type = model.elements[part.typeId];
    if (type?.kind !== "part_type") continue;
    const leg = switchedLegOf(part, type);
    if (!leg) continue;
    if (isLightingController(part, type)) {
      pushTo(controllersByLeg, leg, part);
    } else if (isPlanSwitchLoad(model.elements, part, type)) {
      pushTo(loadsByLeg, leg, part);
    }
  }
  const out: CircuitGraphic[] = [];
  const style: CircuitGraphicStyle =
    settings.style === "chamfered" ? "chamfered" : settings.style === "orthogonal" ? "orthogonal" : "arcs";
  // Only original circuits own the endpoint ids. Typical copies use those
  // same ids but draw elsewhere, so they cannot replace the original path.
  const powerArcs = new Map<string, readonly Vec2[]>();
  if (style === "arcs" && controllersByLeg.size) {
    for (const circuit of circuits) {
      if (circuit.key !== circuit.linkId) continue;
      circuit.joins.forEach(([a, b], i) => {
        const path = circuit.paths[i];
        if (path) powerArcs.set(bendKey(a, b), path);
      });
    }
  }
  // Index cropped letters only for possible cross-supply signal groups,
  // once per relevant link even when many letters share the same feed.
  const hiddenLegs = new Map<string, Set<string>>();
  const hiddenOn = (branch: string, leg: string) => {
    let letters = hiddenLegs.get(branch);
    if (!letters) {
      letters = new Set<string>();
      const link = model.elements[branch];
      if (link?.kind === "service_link") for (const m of link.members) {
        const p = model.elements[m.elementId];
        if (p?.kind !== "part" || shown.has(p.id)) continue;
        const type = model.elements[p.typeId];
        if (type?.kind === "part_type") letters.add(switchedLegOf(p, type));
      }
      hiddenLegs.set(branch, letters);
    }
    return letters.has(leg);
  };
  const groups = [...controllersByLeg.keys()].sort().flatMap(leg =>
    switchGroups(model.elements, controllersByLeg.get(leg) ?? [], loadsByLeg.get(leg) ?? [], branch => hiddenOn(branch, leg))
      .map(g => ({ ...g, leg })));
  for (const { leg, ctrls, loads, split } of groups) {
    if (!loads.length) continue;
    ctrls.sort((a, b) => (a.id < b.id ? -1 : 1));
    const [firstCtrl] = ctrls;
    if (!firstCtrl) continue;
    loads.sort((a, b) => (a.id < b.id ? -1 : 1));
    const key = split || ctrls.length === 1 ? `switch:${firstCtrl.id}` : `switch:${leg}`;
    const byLetter = `switch:${leg}`;
    let hintKey = key;
    if (!split && !settings.hints[key]) {
      if (settings.hints[byLetter]) hintKey = byLetter;
      else if (ctrls.length > 1) {
        // A crop can reveal additional controllers after a path was edited.
        // Keep the original editing key only when a single owner is clear.
        const owners = ctrls.filter(c => settings.hints[`switch:${c.id}`]);
        if (owners.length === 1 && owners[0]) hintKey = `switch:${owners[0].id}`;
      }
    }
    const hint = settings.hints[hintKey];
    const ctrlNodes = ctrls.map((c) => nodeOf(model, c, "power", scale, detail, symbolScale));
    const loadNodes = loads.map((f) => nodeOf(model, f, "power", scale, detail, symbolScale));
    const paths: Vec2[][] = [];
    const joins: Array<[string, string]> = [];
    const join = (a: Node, b: Node) => {
      const k = bendKey(a.id, b.id);
      const path = joinPath(style, a, b, spanWaypoints(hint, a.id, b.id), hint?.flipArc?.[k] === true, drawn, scale, spanRadiusOverride(settings, hint, k) ?? settings.chamferRadiusMm, powerArcs.get(k));
      if (style === "orthogonal" || style === "chamfered") drawn.add(path);
      paths.push(path);
      joins.push([a.id, b.id]);
    };
    // Start the traveler chain at a physical end. IDs only break spatial ties.
    const spatial = [...ctrlNodes].sort((a, b) => a.point.x - b.point.x || a.point.y - b.point.y);
    let orderedCtrls = chain(geometryAt(spatial, 0), spatial.slice(1));
    const pinned = editedSpans(hint);
    const firstById = ctrlNodes[0];
    if (ctrlNodes.length > 1 && pinned?.size && firstById) {
      // Older plans began at the first ID. Keep that order if changing it
      // would drop an edited traveler between two controllers.
      const travelerKeys = (nodes: readonly Node[]) => nodes.flatMap((node, i) => {
        const prev = nodes[i - 1];
        return prev ? [bendKey(prev.id, node.id)] : [];
      });
      const automatic = new Set(travelerKeys(orderedCtrls));
      const legacy = chain(firstById, ctrlNodes.slice(1));
      if (travelerKeys(legacy).some(pair => pinned.has(pair) && !automatic.has(pair))) orderedCtrls = legacy;
    }
    const [chainStart, ...laterCtrls] = orderedCtrls;
    let prevCtrl = chainStart;
    for (const ctrl of laterCtrls) {
      join(prevCtrl, ctrl);
      prevCtrl = ctrl;
    }
    for (const [a, b] of joinPairs(style, chainStart, loadNodes, laterCtrls, pinned)) join(a, b);
    const lowVolt = ctrls.some(part => isLowVoltageControl(model.elements, part));
    const numbers = settings.switchLegLabels
      ? [...orderedCtrls, ...loadNodes].map((n) => {
          const own = hint?.memberLabelOffsets?.[n.id];
          // A script may position a letter even when the editor has pinned a wire by controller ID.
          const fallback = !split && ctrls.length === 1 && hintKey !== byLetter && !own
            ? settings.hints[byLetter]?.memberLabelOffsets?.[n.id] : undefined;
          return {
            memberId: n.id,
            at: switchLegLabelPoint(model, n, scale, symbolScale, detail, own ?? fallback),
            text: leg,
            ...(fallback ? { labelHintKey: byLetter } : {}),
          };
        })
      : [];
    out.push({
      key,
      ...(hintKey !== key ? { hintKey } : {}),
      linkId: null,
      kind: "switch_leg",
      priority: hint?.priority ?? 0,
      dashed: true,
      dashPattern: lowVolt ? CONTROL_LEG_DASH : SWITCH_LEG_DASH,
      lowVoltage: lowVolt,
      multiController: ctrls.length > 1,
      paths,
      joins,
      homeRun: null,
      numbers,
    });
  }
  return out;
}

function moved(g: CircuitGraphic, spec: TypicalSpec, copy: TypicalCopy): CircuitGraphic {
  const T = (p: Vec2) => copyPoint(spec, copy, p);
  return {
    ...g,
    key: `${g.key}@${copy.id}`,
    paths: g.paths.map((path) => path.map(T)),
    homeRun: g.homeRun
      ? {
          ...g.homeRun,
          from: T(g.homeRun.from),
          tip: T(g.homeRun.tip),
          ...(g.homeRun.path ? { path: g.homeRun.path.map(T) } : {}),
          label: copyText(spec, copy, g.homeRun.label),
          ...(g.homeRun.labelAt ? { labelAt: T(g.homeRun.labelAt) } : {}),
        }
      : null,
    numbers: g.numbers.map((n) => ({ ...n, at: T(n.at) })),
  };
}

function withHomeRunLabel(g: CircuitGraphic, label: string): CircuitGraphic {
  return g.homeRun ? { ...g, homeRun: { ...g.homeRun, label } } : g;
}

/** The original's home-run label with how many units carry the circuit, through the project's template ("L1-1 (3) TYP." by default). */
export function typLabel(g: CircuitGraphic, spec: TypicalSpec, template: string = DEFAULT_TYP_LABEL_TEMPLATE): string {
  return typLabelFrom(template, g.homeRun?.label ?? "", spec.copies.length + 1);
}

/**
 * Every connection graphic a plan draws, in model mm, before crossing gaps:
 * the links serving the parts shown (`shown`, what the plan drew), switch
 * legs, and the copies of typicals.
 */
export function deriveCircuitGraphics(model: ModelState, view: ViewElement, shown: ReadonlyMap<string, PartInstance>, scale: number, detail: DetailLevel = view.props?.detailLevel ?? "medium"): CircuitGraphic[] {
  const settings = resolveCircuitGraphics(view);
  // The editor derives drag targets directly, outside the drawing pass that checks category visibility.
  if (settings.style === "off" || !categoryLook(view, CIRCUIT_GRAPHICS_CATEGORY).visible) return [];
  const links = new Map<string, ServiceLink>();
  for (const part of shown.values()) {
    for (const id of Object.values(part.served ?? {})) {
      // A plan can keep the devices and switch legs but hide their power circuit.
      if (hiddenById(view.props, id)) continue;
      const link = model.elements[id];
      if (link?.kind !== "service_link") continue;
      if (link.role === "branch" || (link.role === "feeder" && link.trade === "electrical" && settings.hints[id])) links.set(id, link);
    }
  }
  const typicals = new Map<string, TypicalSpec>();
  for (const g of organizationOf(model).groups) {
    const spec = (g.entry as GroupEntry).typical;
    if (spec && spec.copies.length > 0) typicals.set(g.id, spec);
  }
  const out: CircuitGraphic[] = [];
  const symbolScale = view.props?.symbolScale ?? 1;
  // Every circuit on the plan shares one index, so a second circuit's square run steps beside the first's.
  const drawn = new DrawnRuns(RUN_CELL_MM * scale, (SQUARE_RUN_OFFSET_MM / 2) * scale);
  if ((settings.style === "orthogonal" || settings.style === "chamfered") && (settings.showCircuits || settings.switchLegs)) {
    for (const part of shown.values()) {
      const type = model.elements[part.typeId];
      if (type?.kind !== "part_type" || type.definition.category !== "lighting_fixture") continue;
      const { bounds } = symbolOutline(model, part, scale, detail, symbolScale);
      if (bounds) drawn.addFixture(part.id, bounds);
    }
  }
  if (settings.showCircuits || settings.homeRuns) {
    for (const link of [...links.values()].sort((a, b) => (a.id < b.id ? -1 : 1))) {
      // A feeder has a real source and destination. Only draw explicitly routed spans
      // between visible endpoints. Never infer a tree, a home run or typical copies.
      if (link.role === "feeder") {
        if (!settings.showCircuits || settings.style === "numbers") continue;
        const source = shown.get(link.source.elementId);
        const hint = settings.hints[link.id];
        if (!source || !hint) continue;
        const paths: Vec2[][] = [];
        const joins: Array<[string, string]> = [];
        for (const member of link.members) {
          const load = shown.get(member.elementId);
          if (!load || load.id === source.id) continue;
          const pins = spanWaypoints(hint, source.id, load.id);
          if (!pins) continue;
          const a = nodeOf(model, source, link.source.port, scale, detail, symbolScale);
          const b = nodeOf(model, load, member.connector, scale, detail, symbolScale);
          const radius = spanRadiusOverride(settings, hint, bendKey(a.id, b.id)) ?? settings.chamferRadiusMm;
          const path = joinPath(settings.style, a, b, pins, false, drawn, scale, radius);
          if (settings.style !== "arcs") drawn.add(path);
          paths.push(path);
          joins.push([a.id, b.id]);
        }
        if (paths.length) out.push({ key: link.id, linkId: link.id, kind: "circuit", priority: hint.priority ?? 3, dashed: false, paths, joins, homeRun: null, numbers: [] });
        continue;
      }
      // A circuit wholly inside one typical repeats with it.
      const groups = new Set(link.members.map((m) => model.elements[m.elementId]?.groupId));
      const only = groups.size === 1 ? [...groups][0] : undefined;
      const spec = only ? typicals.get(only) : undefined;
      const g = linkGraphic(model, view, link, shown, settings, scale, spec !== undefined && !settings.allCopies, drawn, detail, symbolScale);
      if (!g) continue;
      if (!spec || !settings.allCopies) {
        out.push(g);
        continue;
      }
      const copies = spec.copies.map((copy) => moved(g, spec, copy));
      // Copies whose home runs read the same panel and circuit as the original (a shared panel, not each unit's own) are labelled once, with the count.
      const once = settings.typLabelsOnce && g.homeRun !== null && copies.every((c) => c.homeRun?.label === g.homeRun?.label);
      out.push(once ? withHomeRunLabel(g, typLabel(g, spec, typLabelTemplateOf(model))) : g);
      for (const c of copies) out.push(once ? withHomeRunLabel(c, "") : c);
    }
    // Combine Multi-Wire Branch Circuits (MWBC, NEC 210.4) sharing a panel + `mwbcGroup` into one multi-arrowhead home run.
    const mwbcBuckets = new Map<string, { readonly idx: number; readonly g: CircuitGraphic; readonly link: ServiceLink }[]>();
    out.forEach((g, idx) => {
      if (g.kind !== "circuit" || !g.linkId || g.key !== g.linkId || !g.homeRun) return;
      const grp = settings.hints[g.linkId]?.mwbcGroup?.trim();
      const link = model.elements[g.linkId];
      if (!grp || link?.kind !== "service_link") return;
      // Both the panel ID and the group name can contain colons.
      pushTo(mwbcBuckets, JSON.stringify([link.source.elementId, grp]), { idx, g, link });
    });
    for (const linksInGroup of mwbcBuckets.values()) {
      linksInGroup.sort((a, b) => (a.link.source.positions[0] ?? 0) - (b.link.source.positions[0] ?? 0));
      const [leader, ...others] = linksInGroup;
      if (!leader || others.length === 0) continue;
      const slots = linksInGroup.flatMap((x) => x.link.source.positions).sort((a, b) => a - b);
      const totalHots = linksInGroup.reduce((s, x) => s + linkHotConductors(model.elements, x.link), 0);
      const combinedLabel = serviceLinkName(model.elements, {
        ...leader.link,
        source: { ...leader.link.source, positions: slots },
      });
      out[leader.idx] = {
        ...leader.g,
        homeRun: leader.g.homeRun
          ? { ...leader.g.homeRun, label: combinedLabel, arrows: linksInGroup.length, mwbcHots: totalHots }
          : null,
      };
      for (const sub of others) {
        out[sub.idx] = { ...sub.g, homeRun: null };
      }
    }
  }
  if (settings.switchLegs) {
    const legs = switchLegs(model, shown, settings, scale, drawn, out, detail, symbolScale);
    out.push(...spaceSwitchLetters(model, view, legs, shown, settings, scale, detail, symbolScale));
  }
  return out;
}

/** A graphic on paper, its lines split where a higher-priority line crosses. */
export interface PaperGraphic {
  readonly source: CircuitGraphic;
  /** Polylines on paper after gaps. */
  readonly lines: readonly (readonly Vec2[])[];
}

interface Seg extends WireSegment {
  /** Arc length along that polyline where the segment starts. */
  readonly s0: number;
}

function cross(p: Pick<Seg, "a" | "b">, q: Pick<Seg, "a" | "b">): { t: number; u: number } | null {
  const d = { x: p.b.x - p.a.x, y: p.b.y - p.a.y };
  const e = { x: q.b.x - q.a.x, y: q.b.y - q.a.y };
  const den = d.x * e.y - d.y * e.x;
  if (Math.abs(den) < 1e-12) return null;
  const w = { x: q.a.x - p.a.x, y: q.a.y - p.a.y };
  const t = (w.x * e.y - w.y * e.x) / den;
  const u = (w.x * d.y - w.y * d.x) / den;
  return t >= 0 && t <= 1 && u >= 0 && u <= 1 ? { t, u } : null;
}

/** Split a polyline, leaving out the arc-length intervals in `cuts`. */
function cutPolyline(line: readonly Vec2[], cuts: ReadonlyArray<readonly [number, number]>): Vec2[][] {
  if (cuts.length === 0) return [[...line]];
  const sorted = [...cuts].sort((x, y) => x[0] - y[0]);
  const out: Vec2[][] = [];
  let cur: Vec2[] = [];
  let s = 0;
  const inCut = (at: number) => sorted.some(([lo, hi]) => at > lo && at < hi);
  for (let i = 0; i + 1 < line.length; i++) {
    const a = pointAt(line, i);
    const b = pointAt(line, i + 1);
    const l = dist(a, b);
    // Break points inside this piece, in order.
    const marks = [0, ...sorted.flatMap(([lo, hi]) => [lo - s, hi - s]).filter((m) => m > 0 && m < l), l].sort((x, y) => x - y);
    for (let k = 0; k + 1 < marks.length; k++) {
      const m0 = geometryAt(marks, k);
      const m1 = geometryAt(marks, k + 1);
      if (m1 - m0 < 1e-9) continue;
      const mid = s + (m0 + m1) / 2;
      const p0 = lerp(a, b, m0 / l);
      const p1 = lerp(a, b, m1 / l);
      if (inCut(mid)) {
        if (cur.length > 1) out.push(cur);
        cur = [];
        continue;
      }
      if (cur.length === 0) cur.push(p0);
      cur.push(p1);
    }
    s += l;
  }
  if (cur.length > 1) out.push(cur);
  return out;
}

function missingLine(index: number, count: number): Error {
  return new RangeError(`Circuit line ${index + 1} of ${count} is missing from this part of the plan.`);
}

/**
 * Graphics on paper with gaps at crossings: where two spans
 * cross (not where they meet at a device), the lower-priority one breaks
 * at least `CROSSING_GAP_MM` either side. Equal priorities break the one whose key
 * sorts later, so the result is the same every time. Pieces are bucketed on
 * a paper grid so a busy plan doesn't compare every pair.
 */
export function layoutCircuitGraphics(graphics: readonly CircuitGraphic[], toPaper: (p: Vec2) => Vec2, gapMm = CROSSING_GAP_MM): PaperGraphic[] {
  const polylines = graphics.map((g) => [...g.paths, ...(g.homeRun ? [g.homeRun.path ?? [g.homeRun.from, g.homeRun.tip]] : [])].map((path) => path.map(toPaper)));
  const segs: Seg[] = [];
  polylines.forEach((lines, g) =>
    lines.forEach((line, path) => {
      let s0 = 0;
      let a: Vec2 | undefined;
      for (const b of line) {
        if (a && (a.x !== b.x || a.y !== b.y)) {
          segs.push({ i: segs.length, g, path, a, b, s0 });
          s0 += dist(a, b);
        }
        a = b;
      }
    }),
  );
  const CELL = 20;
  const grid = new Map<string, Seg[]>();
  segs.forEach((sg) => {
    const x0 = Math.floor(Math.min(sg.a.x, sg.b.x) / CELL);
    const x1 = Math.floor(Math.max(sg.a.x, sg.b.x) / CELL);
    const y0 = Math.floor(Math.min(sg.a.y, sg.b.y) / CELL);
    const y1 = Math.floor(Math.max(sg.a.y, sg.b.y) / CELL);
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) pushTo(grid, `${x},${y}`, sg);
  });
  const cuts = new Map<string, Array<[number, number]>>();
  const seen = new Set<string>();
  for (const bucket of grid.values()) {
    for (let x = 0; x < bucket.length; x++) {
      const p = bucket[x];
      if (p === undefined) throw missingLine(x, bucket.length);
      for (let y = x + 1; y < bucket.length; y++) {
        const q = bucket[y];
        if (q === undefined) throw missingLine(y, bucket.length);
        if (p.g === q.g && p.path === q.path && Math.abs(p.i - q.i) <= 1) continue;
        const pair = p.i < q.i ? `${p.i}:${q.i}` : `${q.i}:${p.i}`;
        if (seen.has(pair)) continue;
        seen.add(pair);
        const hit = cross(p, q);
        if (!hit) continue;
        const at = lerp(p.a, p.b, hit.t);
        if (!crossesThrough(segs, p, q, hit.t, hit.u, at)) continue;
        const gp = geometryAt(graphics, p.g);
        const gq = geometryAt(graphics, q.g);
        // On the same link keep its arrow shaft continuous across other
        // spans. Otherwise break the later path in drawing order.
        const pLoses = p.g === q.g
          ? q.path === gp.paths.length && p.path !== q.path
          : gp.priority < gq.priority || (gp.priority === gq.priority && gp.key > gq.key);
        const loser = pLoses ? p : q;
        const s = loser.s0 + dist(loser.a, at);
        const key = `${loser.g}:${loser.path}`;
        const halfGap = wireHalfGap(p, q, gapMm);
        pushTo(cuts, key, [s - halfGap, s + halfGap]);
      }
    }
  }
  return graphics.map((source, g) => ({ source, lines: (polylines[g] ?? []).flatMap((line, path) => cutPolyline(line, cuts.get(`${g}:${path}`) ?? [])) }));
}

/** One drawn line between two devices of a circuit or switch leg, on paper: what a drag or right-click edits. */
export interface CircuitJoinOnPaper {
  /** Key in `ViewProps.circuitGraphics.hints` (the link id for a circuit, or `"switch:<leg>"` for a switch leg). */
  readonly linkId: string;
  readonly kind: "circuit" | "switch_leg";
  /** Active drawing style for this wire span (`"arcs"`, `"orthogonal"`, or `"chamfered"`) so interactive drag previews match committed geometry. */
  readonly style: CircuitGraphicStyle;
  /** Effective radius in paper mm. Absent when rounding is automatic. */
  readonly chamferRadiusMm?: number;
  /** Present only when this span overrides the view radius. */
  readonly chamferRadiusOverrideMm?: number;
  /** The circuit or switch leg as drawings name it ("L1-1", "Switch leg a"). */
  readonly name: string;
  readonly a: string;
  readonly b: string;
  readonly points: readonly Vec2[];
  /** Currently pinned control vertices in model mm (in `a -> b` order; empty when automatic). */
  readonly waypointsModel: readonly Vec2[];
  /** Currently pinned control vertices on paper mm (in `a -> b` order). */
  readonly waypointsPaper: readonly Vec2[];
  /** True when `flipArc` is active on this span. */
  readonly flipped: boolean;
}

/** The plan's editable wire spans (original circuits and switch legs, not typical copies), on paper. */
export function circuitJoinsOnPaper(model: ModelState, rawView: ViewElement, shown: ReadonlyMap<string, PartInstance>, scale: number, toPaper: (p: Vec2) => Vec2): CircuitJoinOnPaper[] {
  const view = resolveViewElement(model.elements, rawView);
  const settings = resolveCircuitGraphics(view);
  const out: CircuitJoinOnPaper[] = [];
  for (const g of deriveCircuitGraphics(model, view, shown, scale)) {
    // Only a repeated circuit has a different drawing key. Original link and switch ids may contain @.
    if (g.kind === "circuit" && g.key !== g.linkId) continue;
    const hintKey = g.hintKey ?? g.linkId ?? g.key;
    const hint = settings.hints[hintKey];
    const link = g.linkId ? model.elements[g.linkId] : undefined;
    const name =
      g.kind === "switch_leg"
        ? `Switch leg ${g.key.replace(/^switch:/, "")}`
        : link?.kind === "service_link"
          ? serviceLinkName(model.elements, link)
          : hintKey;
    g.paths.forEach((path, i) => {
      const [a, b] = g.joins[i] ?? [];
      if (!a || !b) return;
      const wps = spanWaypoints(hint, a, b) ?? [];
      const k = bendKey(a, b);
      const chamferRadiusOverrideMm = spanRadiusOverride(settings, hint, k);
      const chamferRadiusMm = chamferRadiusOverrideMm ?? settings.chamferRadiusMm;
      out.push({
        linkId: hintKey,
        kind: g.kind,
        style: settings.style === "chamfered" ? "chamfered" : settings.style === "orthogonal" ? "orthogonal" : "arcs",
        ...(chamferRadiusMm !== undefined ? { chamferRadiusMm } : {}),
        ...(chamferRadiusOverrideMm !== undefined ? { chamferRadiusOverrideMm } : {}),
        name,
        a,
        b,
        points: path.map(toPaper),
        waypointsModel: wps,
        waypointsPaper: wps.map(toPaper),
        flipped: hint?.flipArc?.[k] === true,
      });
    });
  }
  return out;
}

/** One drawn home run on paper: interactive tip, mid-curve, and label handles. */
export interface CircuitHomeRunOnPaper {
  readonly linkId: string;
  readonly name: string;
  readonly memberId: string;
  /** Host member anchor in model mm (origin for relative tipOffset / bendOffset). */
  readonly anchorModel: Vec2;
  readonly fromPaper: Vec2;
  readonly tipPaper: Vec2;
  readonly tipModel: Vec2;
  /** Dragging the shaft takes over the automatic sweep, including its tip. */
  readonly sweep?: boolean;
  /** Current mid-shaft point on paper (for curving the home run). */
  readonly midPaper: Vec2;
  readonly pathPaper: readonly Vec2[];
  readonly label: string;
  readonly labelAtPaper: Vec2;
  readonly labelBoxPaper: { readonly min: Vec2; readonly max: Vec2 };
  readonly hasCustom: boolean;
}

/** Every original circuit's home run on paper so the editor can drag its tip, curve, or label. */
export function circuitHomeRunsOnPaper(model: ModelState, rawView: ViewElement, shown: ReadonlyMap<string, PartInstance>, scale: number, toPaper: (p: Vec2) => Vec2): CircuitHomeRunOnPaper[] {
  const view = resolveViewElement(model.elements, rawView);
  const settings = resolveCircuitGraphics(view);
  const textLook = resolveTextStyle(model, "link_label");
  const labelSize = textLook?.textSizeMm ?? LABEL_MM;
  const symbolScale = view.props?.symbolScale ?? 1;
  const out: CircuitHomeRunOnPaper[] = [];
  for (const g of deriveCircuitGraphics(model, view, shown, scale)) {
    if (g.kind !== "circuit" || !g.linkId || g.key !== g.linkId || !g.homeRun) continue;
    const hr = g.homeRun;
    const pathModel = hr.path ?? [hr.from, hr.tip];
    const pathPaper = pathModel.map(toPaper);
    const fromPaper = pathPaper[0] ?? toPaper(hr.from);
    const tipPaper = pathPaper[pathPaper.length - 1] ?? toPaper(hr.tip);
    const mid = samplePolylineAt(pathPaper, 0.5)?.at ?? lerp(fromPaper, tipPaper, 0.5);
    const lastSegFrom = pathPaper[pathPaper.length - 2] ?? fromPaper;
    const segLen = Math.max(1e-6, dist(lastSegFrom, tipPaper));
    const u = { x: (tipPaper.x - lastSegFrom.x) / segLen, y: (tipPaper.y - lastSegFrom.y) / segLen };
    const n = { x: -u.y, y: u.x };
    const text = textLook?.uppercase ? drawingCaps(hr.label) : hr.label;
    const w = Math.max(labelSize, text.length * labelSize * 0.62);
    const defaultPos = homeRunLabel(fromPaper, tipPaper, u, n, w, labelSize, hr.sweep)[0];
    const rawLabelAt = hr.labelAt ? toPaper(hr.labelAt) : defaultPos.at;
    const anchor: TextAnchor = hr.labelAt ? "middle" : defaultPos.anchor;
    const labelBoxPaper = textBox(rawLabelAt, w + 0.8, labelSize + 0.6, anchor);
    // Report the exact visual center so dragging a homerun label (which switches anchor to "middle") never jumps sideways on click.
    const labelAtPaper = { x: (labelBoxPaper.min.x + labelBoxPaper.max.x) / 2, y: rawLabelAt.y };
    const link = model.elements[g.linkId];
    const name = link?.kind === "service_link" ? serviceLinkName(model.elements, link) : g.linkId;
    const member = shown.get(hr.memberId);
    const memberConn = link?.kind === "service_link" ? (link.members.find((m) => m.elementId === hr.memberId)?.connector ?? "power") : "power";
    const anchorModel = member ? nodeOf(model, member, memberConn, scale, "medium", symbolScale).point : hr.from;
    const hint = settings.hints[g.linkId]?.homeRun;
    out.push({
      linkId: g.linkId,
      name,
      memberId: hr.memberId,
      anchorModel,
      fromPaper,
      tipPaper,
      tipModel: hr.tip,
      ...(hr.sweep ? { sweep: true } : {}),
      midPaper: mid,
      pathPaper,
      label: text,
      labelAtPaper,
      labelBoxPaper,
      hasCustom: hint !== undefined,
    });
  }
  return out;
}

export type HomeRunHitPart = "tip" | "shaft" | "label";

/** Hit-test home runs on paper: tight arrow tip > label box > looser tip > shaft. */
export function circuitHomeRunNear(
  homeRuns: readonly CircuitHomeRunOnPaper[],
  p: Vec2,
  tolerance: number,
): { readonly homeRun: CircuitHomeRunOnPaper; readonly part: HomeRunHitPart } | null {
  const tightTipTol = Math.min(Math.max(tolerance * 0.75, 1.4), 2.0);
  for (const hr of homeRuns) {
    if (dist(p, hr.tipPaper) <= tightTipTol) return { homeRun: hr, part: "tip" };
  }
  const pad = Math.min(tolerance * 0.35, 0.8);
  for (const hr of homeRuns) {
    const b = hr.labelBoxPaper;
    if (hr.label && p.x >= b.min.x - pad && p.x <= b.max.x + pad && p.y >= b.min.y - pad && p.y <= b.max.y + pad) {
      return { homeRun: hr, part: "label" };
    }
  }
  const looseTipTol = Math.max(tolerance, 2.2);
  for (const hr of homeRuns) {
    if (dist(p, hr.tipPaper) <= looseTipTol) return { homeRun: hr, part: "tip" };
  }
  let best: CircuitHomeRunOnPaper | null = null;
  let bestD = tolerance;
  for (const hr of homeRuns) {
    for (let i = 0; i + 1 < hr.pathPaper.length; i++) {
      const a = pointAt(hr.pathPaper, i);
      const b = pointAt(hr.pathPaper, i + 1);
      const l2 = (b.x - a.x) ** 2 + (b.y - a.y) ** 2;
      const t = l2 < 1e-12 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y)) / l2));
      const d = dist(p, lerp(a, b, t));
      if (d <= bestD) {
        bestD = d;
        best = hr;
      }
    }
  }
  return best ? { homeRun: best, part: "shaft" } : null;
}

/** One drawn switch-leg designation ("a", "b") on paper: draggable relative to its device. */
export interface CircuitSwitchLegLabelOnPaper {
  readonly hintKey: string;
  readonly memberId: string;
  readonly text: string;
  readonly memberAnchorModel: Vec2;
  readonly atPaper: Vec2;
  readonly custom: boolean;
}

/** Every editable switch-leg label on a plan, on paper. */
export function circuitSwitchLegLabelsOnPaper(
  model: ModelState,
  rawView: ViewElement,
  shown: ReadonlyMap<string, PartInstance>,
  scale: number,
  toPaper: (p: Vec2) => Vec2,
): CircuitSwitchLegLabelOnPaper[] {
  const view = resolveViewElement(model.elements, rawView);
  const settings = resolveCircuitGraphics(view);
  const symbolScale = view.props?.symbolScale ?? 1;
  const out: CircuitSwitchLegLabelOnPaper[] = [];
  for (const g of deriveCircuitGraphics(model, view, shown, scale, view.props?.detailLevel ?? "medium")) {
    if (g.kind !== "switch_leg") continue;
    for (const num of g.numbers) {
      const hintKey = num.labelHintKey ?? g.hintKey ?? g.key;
      const hint = settings.hints[hintKey];
      const part = shown.get(num.memberId);
      if (!part) continue;
      const node = nodeOf(model, part, "power", scale, view.props?.detailLevel ?? "medium", symbolScale);
      out.push({
        hintKey,
        memberId: num.memberId,
        text: num.text,
        memberAnchorModel: node.point,
        atPaper: toPaper(num.at),
        custom: hint?.memberLabelOffsets?.[num.memberId] !== undefined,
      });
    }
  }
  return out;
}

/** Hit-test movable switch-leg labels ("a", "b") on paper; returns nearest within tolerance. */
export function circuitSwitchLegLabelNear(labels: readonly CircuitSwitchLegLabelOnPaper[], p: Vec2, tolerance: number): CircuitSwitchLegLabelOnPaper | null {
  let best: CircuitSwitchLegLabelOnPaper | null = null;
  let bestD = tolerance;
  for (const l of labels) {
    const cx = l.atPaper.x + Math.max(0.8, l.text.length * 0.65);
    const cy = l.atPaper.y - 0.9;
    const d = dist(p, { x: cx, y: cy });
    if (d <= bestD) {
      bestD = d;
      best = l;
    }
  }
  return best;
}

/** The circuit or switch-leg line within `tolerance` paper mm of `p`, nearest first (preferring power circuits over overlapping switch legs on close ties); null when none is. */
export function circuitJoinNear(joins: readonly CircuitJoinOnPaper[], p: Vec2, tolerance: number): CircuitJoinOnPaper | null {
  let best: CircuitJoinOnPaper | null = null;
  let bestD = tolerance;
  for (const j of joins) {
    let minD = Infinity;
    for (let i = 0; i + 1 < j.points.length; i++) {
      const a = pointAt(j.points, i);
      const b = pointAt(j.points, i + 1);
      const l2 = (b.x - a.x) ** 2 + (b.y - a.y) ** 2;
      const t = l2 < 1e-12 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y)) / l2));
      const d = dist(p, lerp(a, b, t));
      if (d < minD) minD = d;
    }
    if (minD > tolerance) continue;
    const circuitTieWin = best !== null && best.kind === "switch_leg" && j.kind === "circuit" && minD <= bestD + 0.6;
    const switchTieLoss = best !== null && best.kind === "circuit" && j.kind === "switch_leg" && minD >= bestD - 0.6;
    if (!switchTieLoss && (best === null || minD < bestD - 1e-4 || circuitTieWin)) {
      bestD = minD;
      best = j;
    }
  }
  return best;
}

type TextAnchor = "start" | "middle" | "end";
interface Box {
  readonly min: Vec2;
  readonly max: Vec2;
}

/** The paper box a line of text covers (baseline at `at.y`, cap height `size`, width `w`). */
function textBox(at: Vec2, w: number, size: number, anchor: TextAnchor): Box {
  const x0 = anchor === "start" ? at.x : anchor === "end" ? at.x - w : at.x - w / 2;
  return { min: { x: x0, y: at.y - size }, max: { x: x0 + w, y: at.y + size * 0.25 } };
}

const boxesMeet = (p: Box, q: Box) => p.min.x < q.max.x && q.min.x < p.max.x && p.min.y < q.max.y && q.min.y < p.max.y;

interface LabelSpot {
  readonly at: Vec2;
  readonly anchor: TextAnchor;
}

/**
 * Where a home run's label may go, in order: past the arrow tip (where it
 * always went), then beside the shaft on either side, then beside the tip.
 * The first one clear of other text wins, so "L1-1" never prints over the
 * panel's own "P1".
 */
function homeRunLabel(from: Vec2, tip: Vec2, u: Vec2, n: Vec2, w: number, labelSize = LABEL_MM, sweep = false): readonly [LabelSpot, ...LabelSpot[]] {
  const anchor: TextAnchor = u.x >= -1e-9 ? "start" : "end";
  const mid = lerp(from, tip, 0.5);
  const side = labelSize * 0.9;
  const beside = (p: Vec2, s: number) => ({ x: p.x + n.x * s * (side + Math.abs(n.x) * w * 0.5), y: p.y + n.y * s * side + labelSize * 0.35 });
  return [
    sweep
      ? { at: { x: tip.x, y: tip.y + (tip.y < from.y ? -0.95 : labelSize + 0.95) }, anchor: "middle" }
      : { at: { x: tip.x + u.x * 1.2 + (anchor === "start" ? 0.6 : -0.6), y: tip.y + u.y * 1.2 + labelSize * 0.35 }, anchor },
    { at: beside(mid, -1), anchor: "middle" },
    { at: beside(mid, 1), anchor: "middle" },
    { at: beside(tip, -1), anchor: "middle" },
    { at: beside(tip, 1), anchor: "middle" },
  ];
}

export interface CircuitDrawContext {
  readonly toPaper: (p: Vec2) => Vec2;
  readonly scale: number;
  readonly detail?: DetailLevel;
  /** Paper rectangle the view prints inside: lines clip to it, text must fit in it. */
  readonly window: { readonly min: Vec2; readonly max: Vec2 };
  readonly prims: Primitive[];
}

/** The category circuits, feeders and switch legs show, hide and halftone by in Visibility/Graphics (the class `mep.service_link`). */
export const CIRCUIT_GRAPHICS_CATEGORY = "mep.service_link";

/** Draw a plan's connection graphics (lines, arrows, tags, numbers) onto paper, as the view's circuit category shows them. */
export function drawCircuitGraphics(ctx: CircuitDrawContext, model: ModelState, view: ViewElement, shown: ReadonlyMap<string, PartInstance>): PaperGraphic[] {
  const look = categoryLook(view, CIRCUIT_GRAPHICS_CATEGORY);
  if (!look.visible) return [];
  const from = ctx.prims.length;
  const laid = drawCircuitGraphicsInk(ctx, model, view, shown, "all");
  if (look.halftone === true) {
    for (let i = from; i < ctx.prims.length; i++) {
      const prim = ctx.prims[i];
      if (prim && (prim.kind === "line" || prim.kind === "text")) ctx.prims[i] = { ...prim, tone: "halftone" };
    }
  }
  return laid;
}

/**
 * Circuit lines, home runs and switch legs on plans, through the kernel's view
 * graphics point. Wire arcs, switch legs and home-run shafts draw on
 * `layer: "under_parts"` (behind light fixtures and device symbols), while
 * home-run labels and circuit numbers draw on `drawOver` so text stays above
 * symbol masks and avoids every placed part mark.
 */
export const CIRCUIT_GRAPHICS_ROW: ViewGraphicsRow = {
  newViewHints: ({ viewType, discipline }) =>
    (viewType === "floor_plan" || viewType === "ceiling_plan") && discipline === "electrical" && peerReads(VIEW_LINK_SWEEP_FEATURE) ? { curvedHomeRuns: true } : null,
  id: "circuit_lines",
  label: "Circuit lines",
  hintsKey: "circuitGraphics",
  category: CIRCUIT_GRAPHICS_CATEGORY,
  order: 100,
  layer: "under_parts",
  draw: (ctx) => {
    drawCircuitGraphicsInk(ctx, ctx.model, ctx.view, ctx.shown, "lines");
  },
  drawOver: (ctx) => {
    drawCircuitGraphicsInk(ctx, ctx.model, ctx.view, ctx.shown, "labels");
  },
  hintsSchema: circuitGraphicsSchema,
  hintsRefusal: circuitGraphicsRefusal,
};

/** Per-render cache keyed by `ctx.shown` so `draw` ("lines") and `drawOver` ("labels") share one derive+layout pass. */
const LAST_LAID = new WeakMap<
  ReadonlyMap<string, PartInstance>,
  { readonly model: ModelState; readonly view: ViewElement; readonly scale: number; readonly detail: DetailLevel; readonly laid: PaperGraphic[] }
>();

function drawCircuitGraphicsInk(
  ctx: CircuitDrawContext,
  model: ModelState,
  view: ViewElement,
  shown: ReadonlyMap<string, PartInstance>,
  pass: "all" | "lines" | "labels" = "all",
): PaperGraphic[] {
  const detail: DetailLevel = ctx.detail ?? view.props?.detailLevel ?? "medium";
  // Only reuse the cached layout on the paired "labels" pass so every "lines" or standalone "all" render recomputes with its own `ctx.toPaper`.
  const cached = pass === "labels" ? LAST_LAID.get(shown) : undefined;
  const hit = cached && cached.model === model && cached.view === view && cached.scale === ctx.scale && cached.detail === detail;
  const laid = hit ? cached.laid : layoutCircuitGraphics(deriveCircuitGraphics(model, view, shown, ctx.scale, detail), ctx.toPaper);
  if (pass === "lines") LAST_LAID.set(shown, { model, view, scale: ctx.scale, detail, laid });
  else if (hit) LAST_LAID.delete(shown);
  const resolvedSettings = resolveCircuitGraphics(view);
  const marks = resolvedSettings.hashMarks;
  const marksOn = resolvedSettings.hashMarksOn;
  const textLook = resolveTextStyle(model, "link_label");
  const labelSize = textLook?.textSizeMm ?? LABEL_MM;
  const switchLabelSize = switchLetterSize(labelSize);
  const numberSize = Math.min(labelSize, NUMBER_MM);
  const { min, max } = ctx.window;
  const fits = (p: Vec2, w: number, anchor: TextAnchor, sz = labelSize) => {
    const b = textBox(p, w, sz, anchor);
    return b.min.x >= min.x && b.max.x <= max.x && p.y - sz >= min.y && p.y <= max.y;
  };
  const drawLines = pass === "all" || pass === "lines";
  const drawLabels = pass === "all" || pass === "labels";
  // Text already on the plan (part marks such as the panel's "P1", tags): home-run labels keep clear of it.
  const taken: Box[] = [];
  if (drawLabels) {
    for (const prim of ctx.prims) if (prim.kind === "text") taken.push(textBox(prim.at, prim.text.length * prim.size * 0.6, prim.size, prim.anchor));
  }
  const textExtras = textLook
    ? {
        ...(textLook.mask ? { mask: true } : {}),
        ...(textLook.bold ? { bold: true } : {}),
        ...(textLook.italic ? { italic: true } : {}),
        ...(textLook.fontFamily ? { fontFamily: textLook.fontFamily } : {}),
        ...(textLook.color ? { color: textLook.color } : {}),
      }
    : {};
  for (const { source, lines } of laid) {
    const pen = source.kind === "switch_leg" ? "thin" : "medium";
    const dash = source.dashed ? (source.dashPattern ?? SWITCH_LEG_DASH) : undefined;
    const conductorMarks =
      drawLines && marks !== "off"
        ? source.kind === "circuit"
          ? source.homeRun?.mwbcHots
            ? [
                ...Array.from({ length: source.homeRun.mwbcHots }, () => "hot" as const),
                "neutral" as const,
                ...(marks === "hots_neutral_ground" ? (["ground"] as const) : []),
              ]
            : circuitConductorMarks(model, source.linkId, marks)
          : switchLegConductorMarks(source.lowVoltage === true, source.multiController === true, marks)
        : [];
    const branchSpanMarks =
      drawLines && marks !== "off" && source.kind === "circuit" ? circuitConductorMarks(model, source.linkId, marks) : conductorMarks;
    if (drawLines) {
      for (const line of lines) {
        if (dash) {
          drawControlLine(ctx.prims, line, dash, min, max);
          continue;
        }
        for (let i = 0; i + 1 < line.length; i++) {
          const c = clipSegment(pointAt(line, i), pointAt(line, i + 1), min, max);
          if (c) ctx.prims.push({ kind: "line", a: c[0], b: c[1], pen });
        }
      }
      const drawSpanHashes =
        (source.kind === "circuit" && marksOn === "all_runs") ||
        (source.kind === "switch_leg" && (marksOn === "all_runs" || marksOn === "home_runs_and_switch_legs"));
      if (drawSpanHashes && branchSpanMarks.length > 0) {
        for (const rawPath of source.paths) {
          const pPaper = rawPath.map(ctx.toPaper);
          for (const [a, b] of hashMarkLinesAlongPath(pPaper, branchSpanMarks, 0.5)) {
            const c = clipSegment(a, b, min, max);
            if (c) ctx.prims.push({ kind: "line", a: c[0], b: c[1], pen: "thin" });
          }
        }
      }
    }
    if (source.homeRun) {
      const hrPaper = (source.homeRun.path ?? [source.homeRun.from, source.homeRun.tip]).map(ctx.toPaper);
      const from = hrPaper[0] ?? ctx.toPaper(source.homeRun.from);
      const tip = hrPaper[hrPaper.length - 1] ?? ctx.toPaper(source.homeRun.tip);
      const tailFrom = hrPaper[hrPaper.length - 2] ?? from;
      const tailLen = dist(tailFrom, tip);
      if (tailLen > 1e-6 && tip.x >= min.x && tip.x <= max.x && tip.y >= min.y && tip.y <= max.y) {
        const u = { x: (tip.x - tailFrom.x) / tailLen, y: (tip.y - tailFrom.y) / tailLen };
        const n = { x: -u.y, y: u.x };
        if (drawLines) {
          const arrowCount = Math.max(1, source.homeRun.arrows ?? 1);
          const arrowPitch = ARROW_HEAD_MM * 0.9;
          for (let k = 0; k < arrowCount; k++) {
            const head = { x: tip.x - u.x * (k * arrowPitch), y: tip.y - u.y * (k * arrowPitch) };
            const back = { x: head.x - u.x * ARROW_HEAD_MM, y: head.y - u.y * ARROW_HEAD_MM };
            const wingA = clipSegment(head, { x: back.x + n.x * ARROW_HEAD_MM * 0.4, y: back.y + n.y * ARROW_HEAD_MM * 0.4 }, min, max);
            if (wingA) ctx.prims.push({ kind: "line", a: wingA[0], b: wingA[1], pen: "medium" });
            const wingB = clipSegment(head, { x: back.x - n.x * ARROW_HEAD_MM * 0.4, y: back.y - n.y * ARROW_HEAD_MM * 0.4 }, min, max);
            if (wingB) ctx.prims.push({ kind: "line", a: wingB[0], b: wingB[1], pen: "medium" });
          }
          for (const [a, b] of hashMarkLinesAlongPath(hrPaper, conductorMarks, arrowCount > 1 ? 0.36 : 0.44)) {
            const c = clipSegment(a, b, min, max);
            if (c) ctx.prims.push({ kind: "line", a: c[0], b: c[1], pen: "thin" });
          }
        }
        if (drawLabels) {
          const rawText = source.homeRun.label;
          const text = textLook?.uppercase ? drawingCaps(rawText) : rawText;
          const w = text.length * labelSize * 0.6;
          if (text !== "") {
            if (source.homeRun.labelAt) {
              const at = ctx.toPaper(source.homeRun.labelAt);
              if (fits(at, w, "middle", labelSize)) {
                ctx.prims.push({ kind: "text", at, text, size: labelSize, anchor: "middle", mask: true, ...textExtras });
                taken.push(textBox(at, w, labelSize, "middle"));
              }
            } else {
              const candidates = homeRunLabel(from, tip, u, n, w, labelSize, source.homeRun.sweep);
              const label = candidates.find((c) => fits(c.at, w, c.anchor, labelSize) && !taken.some((t) => boxesMeet(t, textBox(c.at, w, labelSize, c.anchor))));
              const [fallback] = candidates;
              const place = label ?? (fits(fallback.at, w, fallback.anchor, labelSize) ? fallback : null);
              if (place) {
                ctx.prims.push({ kind: "text", at: place.at, text, size: labelSize, anchor: place.anchor, mask: true, ...textExtras });
                taken.push(textBox(place.at, w, labelSize, place.anchor));
              }
            }
          }
        }
      }
    }
    if (drawLabels) {
      const sz = source.kind === "switch_leg" ? switchLabelSize : numberSize;
      for (const n of source.numbers) {
        const at = ctx.toPaper(n.at);
        const w = source.kind === "switch_leg" ? switchLetterWidth(n.text, sz, textLook?.bold) : n.text.length * sz * 0.6;
        if (fits(at, w, "start", sz)) {
          ctx.prims.push({
            kind: "text",
            at,
            text: n.text,
            size: sz,
            anchor: "start",
            mask: true,
            ...(source.kind === "switch_leg" ? { italic: true } : {}),
            ...textExtras,
          });
          taken.push(textBox(at, w, sz, "start"));
        }
      }
    }
  }
  return laid;
}
