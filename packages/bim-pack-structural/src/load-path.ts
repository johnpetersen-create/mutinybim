import { isSteelJoist } from "./steel-joist";
import { CONTACT_MM, extendChain, extendPhaseOnlyChain, lastsAsLongAs, mergeChains, momentsOf, NEAR_MISS_MM, phasesOverlap, restrictChainToPhases, sameStructureAs, type StructureModel, type SupportChain } from "./support-chain";
import { plateShares, type ColumnShare, type PlateShares } from "./plate-shares";
import { containsPoint, toLocal } from "./footing-outline";
import { activePackSet, elementPlacementOf, serviceNetworkTotals, type NetworkAdapter, type NetworkAdapterItem, type NetworkAggregation, type NetworkQuantities } from "@permitzip/bim-pack/runtime";
import { derivedZoneRule, derivedZonesOfHost } from "@permitzip/bim-kernel/spaces";
import { beamPlanOutline, clipPolygonToConvex, convexHullCcw, elementsOfKind, len3, lengthText, signedPolygonArea, unitSystemOf, type UnitSystem } from "@permitzip/bim-kernel";
import type { BimElement, ModelState, Vec2 } from "@permitzip/bim-kernel/types";
import { fromCanonical, qty, to, type Quantity } from "@permitzip/bim-units";
import { GRAVITY_LOAD_SERVICE_ID, LOAD_KEYS, LOAD_PATH_ADAPTER_ID, METAL_DECK_CLASS } from "./catalog";
import { deckOverhangs } from "./deck-check";
import { frameElementsOf, frameOf, frameSupportElementsOf, frameSupportsOf, linkedBeamOf, type BeamBody, type Frame, type FrameBeam, type FrameColumn, type FrameDeck, type FrameFooting, type FrameSupportColumn, type FrameSupports, type LinkedBeam } from "./frame";
import { liveLoadRate } from "./live-loads";
import { referencesProjectMaterial } from "./member-material";
import { beamCrossSectionReachMm, beamsUnderFrameColumn, clipPolygonByMaxLinear, columnPlanPolygonsOf, DEFAULT_POST_SEAT_TOLERANCES } from "./post-seat";
import { sectionKey } from "./sections-precast";
import type { StatedWideFlangeSection } from "./sections-stated";
import { simpleBeam, simpleBeamWithShear, SimpleBeamInputError, type PointLoad } from "./simple-beam";
import { stripSteps, type StripStep } from "./strip-steps";
import { carriesDeck, deckPointShares } from "./tributary";
import { deckConflictingBeams, TRIBUTARY_RULE_ID } from "./tributary-zone";

/** Shared by field invalidation and the script guard against incomplete frames. */
export const LOAD_PATH_READ_KINDS = ["level", "beam", "column", "slab", "component", "part", "part_type", "element_type", "organization", "service_catalog"] as const;

const PHASABLE_FRAME_KINDS = ["beam", "column", "component", "slab", "part"] as const;

/** Whether `elements` contains demolitions or multiple creation phases across `kinds`, requiring `organization` for phase ordering. */
export function needsPhaseOrganization(elements: ModelState["elements"], kinds: readonly (typeof PHASABLE_FRAME_KINDS)[number][]): boolean {
  const created = new Set<string>();
  for (const k of kinds) {
    for (const el of elementsOfKind(elements, k)) {
      if (el.phaseDemolished !== undefined) return true;
      created.add(el.phaseCreated ?? "");
      if (created.size > 1) return true;
    }
  }
  return false;
}

/**
 * Required model kinds missing from `scope` for a gravity-load-path or serviceability read.
 * `organization` is required whenever structural/equipment elements carry `phaseDemolished` or distinct `phaseCreated` values;
 * `service_catalog` is required whenever any beam references a non-builtin project material ID.
 */
export function missingLoadPathReadKinds(
  elements: ModelState["elements"],
  scope: { readonly holdsAll: (kind: string) => boolean },
  requiredKinds: readonly string[] = LOAD_PATH_READ_KINDS,
): string[] {
  const needsOrg = needsPhaseOrganization(elements, PHASABLE_FRAME_KINDS);
  const hasProjectMat = elementsOfKind(elements, "beam").some((el) => referencesProjectMaterial(elements, el));
  return requiredKinds.filter(
    (kind) => !scope.holdsAll(kind) && (kind !== "organization" || needsOrg) && (kind !== "service_catalog" || hasProjectMat),
  );
}

/**
 * The gravity load path (KERNEL-FOUNDATION §3.5): a `struct.gravity_load`
 * network whose nodes are members and supports. Each beam is a simple span:
 * its own weight, its deck load (self-weight and live load over its tributary strip, stepped where the strip steps) and
 * its point loads (equipment and incoming secondary-beam or transfer-column reactions) give two
 * end reactions. An end bears on a column or explicitly named girder; each
 * column bears on a footing, the column below, or a transfer beam's top face. The pack contributes that
 * network (`LOAD_PATH_ADAPTER`)
 * and the kernel totals it downward (`serviceNetworkTotals`: `networkTotals`
 * over `accumulateBelow`, each load-case key summed), the same core electrical
 * demand totals through.
 *
 * One service-level case: dead (member self-weight), live (by use, ASCE 7-22
 * Table 4.3-1, unreduced) and equipment (operating weights; ASCE 7 counts
 * fixed equipment as dead load, kept apart here so it can be traced). No load
 * factors or combinations: those are scenarios (round 6). A deck's stated
 * self-weight and superimposed dead load are counted as dead load; footing
 * self-weight is not.
 */

export const LOAD_CASES = ["dead", "live", "equipment"] as const;
export type LoadCase = (typeof LOAD_CASES)[number];

/** Newtons by case, inside the walk. */
type Vector = Readonly<Record<LoadCase, number>>;

const ZERO: Vector = { dead: 0, live: 0, equipment: 0 };

const addVectors = (a: Vector, b: Vector): Vector => ({ dead: a.dead + b.dead, live: a.live + b.live, equipment: a.equipment + b.equipment });

export interface CaseLoads {
  readonly dead: Quantity<"force">;
  readonly live: Quantity<"force">;
  readonly equipment: Quantity<"force">;
  /** The service-level total: dead + live + equipment, unfactored. */
  readonly total: Quantity<"force">;
}

function loads(v: Vector): CaseLoads {
  return {
    dead: fromCanonical("force", v.dead),
    live: fromCanonical("force", v.live),
    equipment: fromCanonical("force", v.equipment),
    total: fromCanonical("force", v.dead + v.live + v.equipment),
  };
}

/**
 * How far a beam's deflections can be read. "Live incomplete": part of its live
 * load is unknown, so no live deflection is given and the total covers only the
 * known loads.
 */
export const DEFLECTION_INPUT_STATUSES = ["Modeled", "Live incomplete", "Live unavailable", "Total unavailable", "Unavailable"] as const;
export type DeflectionInputStatus = (typeof DEFLECTION_INPUT_STATUSES)[number];

function deflectionInputStatus(total: boolean, live: boolean, liveIncomplete: boolean): DeflectionInputStatus {
  if (!total) return live ? "Total unavailable" : "Unavailable";
  if (liveIncomplete) return "Live incomplete";
  return live ? "Modeled" : "Live unavailable";
}

export interface BeamLoadResult {
  readonly id: string;
  readonly label: string;
  readonly span: Quantity<"length">;
  /** The member's own weight and deck load as an average over the span. `partialLoads` says where uneven load sits. */
  readonly uniformDead: Quantity<"line_load">;
  readonly uniformLive: Quantity<"line_load">;
  /** Deck load over part of the span, already counted in the averages above. Empty when it is even along the beam. */
  readonly partialLoads: readonly { readonly loadCase: "dead" | "live"; readonly load: Quantity<"line_load">; readonly from: Quantity<"length">; readonly to: Quantity<"length"> }[];
  /**
   * Whether the path counted any load on this beam: its section's weight, a deck's live load, equipment, or a beam
   * framing into it that was counted. False: its zero moment, shear and reactions were never calculated.
   */
  readonly loadCounted: boolean;
  readonly deflectionInputStatus: DeflectionInputStatus;
  /** Applied point actions, including the end, case and station of incoming beam reactions. */
  readonly pointLoads: readonly {
    readonly from: string;
    readonly load: Quantity<"force">;
    readonly at: Quantity<"length">;
    readonly loadCase: LoadCase;
    readonly sourceMemberId?: string;
    readonly sourceEnd?: "start" | "end";
  }[];
  readonly startSupport: MemberSupport | null;
  readonly endSupport: MemberSupport | null;
  readonly startColumnId: string | null;
  readonly endColumnId: string | null;
  readonly startReaction: CaseLoads;
  readonly endReaction: CaseLoads;
  readonly maxMoment: Quantity<"moment">;
  readonly maxMomentAt: Quantity<"length">;
  /** Largest absolute internal shear from simple-span equilibrium. */
  readonly maxShear: Quantity<"force">;
  /** Largest elastic bending deflection (positive down), present only when both explicit `E` and catalog `Ix` are available. */
  readonly maxDeflection?: Quantity<"length">;
  /** Distance from beam start to `maxDeflection`; present with `maxDeflection`. */
  readonly maxDeflectionAt?: Quantity<"length">;
  /** Largest elastic bending deflection under the modeled live load only. */
  readonly maxLiveDeflection?: Quantity<"length">;
  /** Distance from beam start to `maxLiveDeflection`; present with `maxLiveDeflection`. */
  readonly maxLiveDeflectionAt?: Quantity<"length">;
}

/**
 * Combine actions at their actual stations before finding the peak. Peaks of
 * different load cases can occur at different points along the same span.
 * Equipment includes reactions passed on by supported beams.
 */
export function combinedBeamDeflection(
  elements: ModelState["elements"],
  beam: BeamLoadResult,
  factors: Readonly<Record<LoadCase, number>>,
): Quantity<"length"> | undefined {
  if (!beam.loadCounted || beam.deflectionInputStatus !== "Modeled") return undefined;
  const member = frameOf({ elements }).byId.get(beam.id);
  if (!member || !("elasticModulus" in member) || !member.elasticModulus || !member.section?.ix) return undefined;
  if (LOAD_CASES.some((c) => !Number.isFinite(factors[c]) || factors[c] < 0)) return undefined;
  // The reported uniform rates already include the span average of each strip.
  let uniform = beam.uniformDead * factors.dead + beam.uniformLive * factors.live;
  const partialLoads = beam.partialLoads.map(({ loadCase, load, from, to }) => {
    const scaled = load * factors[loadCase];
    uniform -= scaled * (to - from) / beam.span;
    return { from, to, load: fromCanonical("line_load", scaled) };
  });
  const pointLoads = beam.pointLoads.map(({ at, load, loadCase, from }) => ({
    at, label: from, load: fromCanonical("force", load * factors[loadCase]),
  }));
  try {
    return simpleBeam({
      span: beam.span, uniform: fromCanonical("line_load", Math.max(0, uniform)), partialLoads, pointLoads,
      elasticModulus: member.elasticModulus, momentOfInertia: member.section.ix,
    }).maxDeflection;
  } catch (err) {
    if (!(err instanceof SimpleBeamInputError)) throw err;
    return undefined;
  }
}

export interface ColumnLoadResult {
  readonly id: string;
  readonly label: string;
  /** What it bears on: a footing, a pedestal on a footing, the column below, a transfer beam, or nothing. */
  readonly bearsOn: Bearing;
  /** Everything it carries down, its own weight included. */
  readonly load: CaseLoads;
  /** False when nothing it carries was counted (no section weight, no counted beam or column above): its zeros were never calculated. */
  readonly loadCounted: boolean;
}

export interface FootingLoadResult {
  readonly id: string;
  readonly label: string;
  readonly columnIds: readonly string[];
  readonly load: CaseLoads;
  /** False when no column on it carries a counted load. */
  readonly loadCounted: boolean;
}

/** An empty network sum gives zero even when no bearing was established or nothing on it was counted.
 * Keep zero components of an actual reaction and withhold a missing reaction. */
export function hasFootingReaction(footing: FootingLoadResult): boolean {
  return footing.columnIds.length > 0 && footing.loadCounted;
}

export interface LoadPathResult {
  readonly beams: readonly BeamLoadResult[];
  readonly columns: readonly ColumnLoadResult[];
  /** Foundation reactions only. Intermediate pedestal forces are reported separately. */
  readonly footings: readonly FootingLoadResult[];
  readonly pedestals: readonly FootingLoadResult[];
  /** Beam ends that bear on no column, and their reactions (they reach no footing). */
  readonly unsupportedBeamEnds: readonly { readonly beamId: string; readonly end: "start" | "end"; readonly load: CaseLoads }[];
  /** What the walk could not count, in plain words. */
  readonly problems: readonly string[];
  readonly basis: string;
}

/**
 * Whether the load path's dead load is the whole service dead load. It is
 * not: unstated loads and foundation weights are omitted (`LOAD_PATH_BASIS`). A check
 * that takes its dead load from here is preliminary, never a verified design.
 */
export const LOAD_PATH_DEAD_LOAD_COMPLETE: boolean = false;

/** What a preliminary check says about the load path's dead load. */
export const LOAD_PATH_DEAD_LOAD_GAP = "Dead load from the gravity load path is incomplete: deck self-weight and superimposed dead load count where stated. Verify missing loads and foundation weights.";

export const LOAD_PATH_BASIS = "One service-level case (dead + live + equipment, unfactored). Dead load includes member self-weight only for beams and columns with catalogue sections or sections given with their own weight. It also includes stated deck self-weight and superimposed dead load. Unstated loads are omitted. Open-web steel joist and joist girder envelopes and their specified loads are excluded. Footing and pedestal self-weight are excluded. Live load by use from ASCE 7-22 Table 4.3-1, unreduced. Only equipment with a modeled weight and a load path contributes. Load combinations are not applied. A beam end on a wood plate between two studs is shared between them by distance, with the plate as a simple span. Whether the plate can carry it is not checked. Check the loads and supports before using them in a design.";

/** A supported beam end and the exact receiving station when it frames into a girder. */
export type MemberSupport =
  | { readonly kind: "column"; readonly id: string }
  /**
   * On a wood plate between two studs, which share its reaction by distance, as the plate would as a simple span. The
   * shares add up to 1. The plate's bending isn't checked.
   */
  | { readonly kind: "plate"; readonly id: string; readonly columns: readonly ColumnShare[] }
  | {
      readonly kind: "girder";
      readonly id: string;
      /** Station used by the receiving girder analysis, clamped to its physical span. */
      readonly station: Quantity<"length">;
      /** Original projection when an endpoint within tolerance lies just beyond the girder span. */
      readonly projectedStation?: Quantity<"length">;
    };

/** A beam end this far beyond a column's half-size, in plan, still bears on it. */
export const BEARING_SLACK_MM = 50;
/** Heights this close are the same bearing elevation: a base plate, or a beam that states no depth. */
const BEARING_HEIGHT_MM = 600;
/**
 * A column carries a beam end only when its base is at least this far below the end's reference height, mm: 100 itself
 * counts. A modelling guard that tells a column under the beam from a post standing on or beside it. No code sets it,
 * and it says nothing of the connection.
 */
const COLUMN_BASE_BELOW_MM = 100;
/** Adding a level's height and an offset leaves an error far below this, mm. */
const HEIGHT_ROUNDOFF_MM = 1e-6;

const sub = (a: Vec2, b: Vec2) => ({ x: a.x - b.x, y: a.y - b.y });
const dist = (a: Vec2, b: Vec2) => Math.hypot(a.x - b.x, a.y - b.y);

/** Station along a beam (mm from its start) and distance off its line. */
function onBeam(beam: LinkedBeam, p: Vec2): { readonly station: number; readonly off: number; readonly length: number } {
  const d = sub(beam.end, beam.start);
  const length = Math.hypot(d.x, d.y);
  const q = sub(p, beam.start);
  const station = length > 0 ? (q.x * d.x + q.y * d.y) / length : 0;
  const off = length > 0 ? Math.abs(q.x * d.y - q.y * d.x) / length : Math.hypot(q.x, q.y);
  return { station, off, length };
}

const FOOTING_SLACK_MM = 25;
function onFooting(f: FrameFooting, p: Vec2): boolean {
  // A stated polygon footprint: the point is in it (25 mm of slack, as the rectangle has).
  if (f.outline) return containsPoint(f.outline, toLocal(p, f.position, f.rotationDeg), FOOTING_SLACK_MM);
  if (f.pedestal?.round) return dist(p, f.position) <= f.size.x / 2 + FOOTING_SLACK_MM;
  const r = (-f.rotationDeg * Math.PI) / 180;
  const q = sub(p, f.position);
  const x = q.x * Math.cos(r) - q.y * Math.sin(r);
  const y = q.x * Math.sin(r) + q.y * Math.cos(r);
  return Math.abs(x) <= f.size.x / 2 + FOOTING_SLACK_MM && Math.abs(y) <= f.size.y / 2 + FOOTING_SLACK_MM;
}

/** Plan buckets so a bearing search reads the few nearby supports, not all of them. */
class Buckets<T extends { readonly position: Vec2 }> {
  private readonly cells = new Map<string, T[]>();
  constructor(
    items: readonly T[],
    private readonly cellMm: number,
  ) {
    for (const it of items) {
      const k = this.key(it.position.x, it.position.y);
      const list = this.cells.get(k);
      if (list) list.push(it);
      else this.cells.set(k, [it]);
    }
  }
  private key(x: number, y: number): string {
    return `${Math.floor(x / this.cellMm)},${Math.floor(y / this.cellMm)}`;
  }
  near(p: Vec2): T[] {
    const cx = Math.floor(p.x / this.cellMm);
    const cy = Math.floor(p.y / this.cellMm);
    const out: T[] = [];
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) out.push(...(this.cells.get(`${cx + dx},${cy + dy}`) ?? []));
    return out;
  }
}

type FootingIndex = Pick<Buckets<FrameFooting>, "near"> & { readonly byId: ReadonlyMap<string, FrameFooting> };
const footingIndexes = new WeakMap<readonly FrameFooting[], FootingIndex>();

/**
 * A joined footing keeps its insertion point, which can be far from the bearing.
 * Group by reach so the nine-cell search covers every turned corner and one long
 * foundation does not enlarge the search for all the ordinary pads.
 */
function footingBuckets(footings: readonly FrameFooting[]): FootingIndex {
  const cached = footingIndexes.get(footings);
  if (cached) return cached;
  const groups = new Map<number, FrameFooting[]>();
  for (const f of footings) {
    const reach = f.outline
      ? f.outline.reduce((r, p) => Math.max(r, Math.hypot(p.x, p.y)), 0) + FOOTING_SLACK_MM
      : Math.hypot(f.size.x / 2 + FOOTING_SLACK_MM, f.size.y / 2 + FOOTING_SLACK_MM);
    const cell = reach <= 4000 ? 4000 : 4000 * 2 ** Math.ceil(Math.log2(reach / 4000));
    const group = groups.get(cell);
    if (group) group.push(f);
    else groups.set(cell, [f]);
  }
  const indexes = Array.from(groups, ([cell, items]) => new Buckets(items, cell));
  const [single] = indexes;
  const index: FootingIndex = {
    byId: new Map(footings.map(f => [f.id, f])),
    near: single && indexes.length === 1 ? p => single.near(p) : p => indexes.flatMap(group => group.near(p)),
  };
  footingIndexes.set(footings, index);
  return index;
}

/** Plan distance to a column that is close enough to this beam end, else null. Says nothing about height. */
function planDistanceMm(c: FrameSupportColumn, at: Vec2): number | null {
  const distance = dist(c.position, at);
  return distance <= c.radiusMm + BEARING_SLACK_MM ? distance : null;
}

/**
 * Plan distance for eccentric column-face bearing (e.g. a spandrel hung on a
 * column's face/corbel): null unless the beam has a solid face-bearing
 * half-width, its end aligns longitudinally within the column's footprint, and
 * its inner face reaches the column's outer face within `slackMm`.
 */
function columnFacePlanDistanceMm(c: FrameSupportColumn, beam: BeamBody, end: "start" | "end", slackMm = BEARING_SLACK_MM): number | null {
  const halfWidth = beam.faceBearingHalfWidthMm;
  if (halfWidth === null || !(halfWidth > 0)) return null;
  const bLen = dist(beam.start, beam.end);
  if (!(bLen > 0)) return null;
  const [at, other] = end === "start" ? [beam.start, beam.end] : [beam.end, beam.start];
  const run = { x: (other.x - at.x) / bLen, y: (other.y - at.y) / bLen };
  const beamLeft = { x: -run.y, y: run.x };
  const rad = (-c.rotationDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const rot = (v: Vec2): Vec2 => ({ x: v.x * cos - v.y * sin, y: v.x * sin + v.y * cos });
  const localAt = rot(sub(at, c.position));
  const localRun = rot(run);
  const localLeft = rot(beamLeft);
  const hx = c.sizeMm.x / 2;
  const hy = c.sizeMm.y / 2;
  const sLocal = localAt.x * localRun.x + localAt.y * localRun.y;
  const tLocal = Math.abs(localAt.x * localLeft.x + localAt.y * localLeft.y);
  const colHalfAlong = hx * Math.abs(localRun.x) + hy * Math.abs(localRun.y);
  const colHalfAcross = hx * Math.abs(localLeft.x) + hy * Math.abs(localLeft.y);
  if (Math.abs(sLocal) > colHalfAlong + CONTACT_MM) return null;
  if (tLocal > colHalfAcross + halfWidth + slackMm) return null;
  const rectGap = Math.hypot(Math.max(0, Math.abs(localAt.x) - hx), Math.max(0, Math.abs(localAt.y) - hy));
  if (rectGap > halfWidth + slackMm) return null;
  return dist(c.position, at);
}

/** Whether a column starts too high to carry a beam end at `z`, however close its top is. */
const startsTooHigh = (c: FrameSupportColumn, z: number): boolean => z - c.baseZMm < COLUMN_BASE_BELOW_MM - HEIGHT_ROUNDOFF_MM;

/**
 * The physical bearing test the gravity analysis transfers a reaction by: the
 * column's base is low enough (`COLUMN_BASE_BELOW_MM`), and its resolved top
 * (offsets included) reaches up to the beam's underside or runs on past it. A
 * shared level alone is not contact, and nor is a top somewhere below: it must
 * be within `BEARING_SLACK_MM` of the underside. Only a beam that states no
 * depth is given a bearing height instead.
 */
function columnBearingDistanceMm(c: FrameSupportColumn, dropMm: number | null, at: Vec2, z: number, slackMm = BEARING_SLACK_MM): number | null {
  if (startsTooHigh(c, z)) return null;
  const below = dropMm === null ? BEARING_HEIGHT_MM : dropMm + slackMm;
  return c.topZMm >= z - below ? planDistanceMm(c, at) : null;
}

/** Eccentric column-face bearing with the same base and top height rules as concentric column bearing. */
function columnFaceBearingDistanceMm(c: FrameSupportColumn, beam: BeamBody, end: "start" | "end", slackMm = BEARING_SLACK_MM): number | null {
  if (beam.dropMm === null) return null;
  const z = end === "start" ? beam.startZMm : beam.endZMm;
  if (startsTooHigh(c, z)) return null;
  if (c.topZMm < z - (beam.dropMm + slackMm)) return null;
  return columnFacePlanDistanceMm(c, beam, end, slackMm);
}

/** Minimum overlap along a carried beam onto a carrier's ledge to establish ledge bearing, mm. */
const LEDGE_OVERLAP_MIN_MM = 1;

interface LedgeSeat {
  readonly stationMm: number;
  readonly projectedMm: number;
  readonly gapMm: number;
}

/**
 * Where `beam`'s `end` bears on a side ledge of `carrier` (e.g. a double tee on an inverted-tee or
 * L-beam ledge), or null. Requires positive overlap onto an actual ledge side, station within the
 * carrier's span (`BEARING_SLACK_MM`), and underside matching the ledge top within `BEARING_SLACK_MM`.
 */
function ledgeSeat(carrier: BeamBody, beam: BeamBody, end: "start" | "end"): LedgeSeat | null {
  if (carrier.ledges.length === 0 || carrier.dropMm === null || beam.dropMm === null) return null;
  const cd = sub(carrier.end, carrier.start);
  const cLen = Math.hypot(cd.x, cd.y);
  const bLen = dist(beam.start, beam.end);
  if (!(cLen > 0) || !(bLen > 0)) return null;

  const [at, other, z, otherZ] = end === "start" ? [beam.start, beam.end, beam.startZMm, beam.endZMm] : [beam.end, beam.start, beam.endZMm, beam.startZMm];
  const cu = { x: cd.x / cLen, y: cd.y / cLen };
  const cLeft = { x: -cd.y / cLen, y: cd.x / cLen };
  const run = { x: (other.x - at.x) / bLen, y: (other.y - at.y) / bLen };

  const q = sub(at, carrier.start);
  const startStation = q.x * cu.x + q.y * cu.y;
  const signedLeft = q.x * cLeft.x + q.y * cLeft.y;
  const along = run.x * cu.x + run.y * cu.y;
  const across = run.x * cLeft.x + run.y * cLeft.y;

  const lineAt = (s: number) => carrier.startZMm + (carrier.endZMm - carrier.startZMm) * (Math.min(cLen, Math.max(0, s)) / cLen);
  const beamDrop = beam.dropMm;
  const carrierDrop = carrier.dropMm;
  const undersideAt = (d: number) => z + (otherZ - z) * (d / bLen) - beamDrop;

  let best: LedgeSeat | null = null;
  for (const ledge of carrier.ledges) {
    // The beam end must lie on the ledge or inside the carrier's web, never past the ledge outer edge or off the far side.
    const onLedgeOrWeb = ledge.side === 1
      ? signedLeft >= -ledge.webHalfMm - HEIGHT_ROUNDOFF_MM && signedLeft <= ledge.maxMm + HEIGHT_ROUNDOFF_MM
      : signedLeft >= ledge.minMm - HEIGHT_ROUNDOFF_MM && signedLeft <= ledge.webHalfMm + HEIGHT_ROUNDOFF_MM;
    if (!onLedgeOrWeb) continue;

    let dFrom = 0;
    let dTo = bLen;
    if (Math.abs(across) < 1e-6) {
      if (signedLeft < ledge.minMm - HEIGHT_ROUNDOFF_MM || signedLeft > ledge.maxMm + HEIGHT_ROUNDOFF_MM) continue;
      dTo = Math.min(bLen, BEARING_SLACK_MM);
    } else {
      const d0 = (ledge.minMm - signedLeft) / across;
      const d1 = (ledge.maxMm - signedLeft) / across;
      dFrom = Math.max(0, Math.min(d0, d1));
      dTo = Math.min(bLen, Math.max(d0, d1));
      if (dTo - dFrom <= LEDGE_OVERLAP_MIN_MM) continue;
    }

    const midD = (dFrom + dTo) / 2;
    const projectedMm = startStation + along * midD;
    if (projectedMm < -BEARING_SLACK_MM || projectedMm > cLen + BEARING_SLACK_MM) continue;
    const stationMm = Math.min(cLen, Math.max(0, projectedMm));

    const delta0 = undersideAt(dFrom) - (lineAt(startStation + along * dFrom) - carrierDrop + ledge.topAboveBottomMm);
    const delta1 = undersideAt(dTo) - (lineAt(startStation + along * dTo) - carrierDrop + ledge.topAboveBottomMm);
    const minDelta = Math.min(delta0, delta1);
    if (minDelta < -BEARING_SLACK_MM || minDelta > BEARING_SLACK_MM) continue;
    const gapMm = Math.abs(minDelta);
    if (!best || gapMm < best.gapMm) best = { stationMm, projectedMm, gapMm };
  }
  return best;
}

/** Whether a column that bears nothing here stops close enough under the end to have been meant for it. */
function nearlyBears(c: FrameSupportColumn, dropMm: number | null, z: number): boolean {
  if (dropMm === null || startsTooHigh(c, z)) return false;
  return c.topZMm >= z - Math.min(dropMm + NEAR_MISS_MM, Math.max(BEARING_HEIGHT_MM, dropMm + BEARING_SLACK_MM));
}

/** Where a beam meets another under its end: the point on the other's line, and that line's height there. */
interface Landing {
  readonly gapMm: number;
  readonly at: Vec2;
  readonly z: number;
}

const POLY_AREA_EPS_MM2 = 0.05 * 0.05;

function beamBodyPlanPolygon(elements: ModelState["elements"], b: BeamBody): readonly Vec2[] | null {
  const w = b.widthMm ?? 0;
  if (!(w > 0)) return null;
  const el = elements[b.id];
  if (el?.kind === "beam") {
    const raw = beamPlanOutline(el, elements, w);
    return raw && raw.length >= 3 ? convexHullCcw(raw) : null;
  }
  const d = sub(b.end, b.start);
  const len = Math.hypot(d.x, d.y);
  if (!(len > 0)) return null;
  const nx = (-d.y / len) * (w / 2);
  const ny = (d.x / len) * (w / 2);
  return convexHullCcw([
    { x: b.start.x + nx, y: b.start.y + ny },
    { x: b.end.x + nx, y: b.end.y + ny },
    { x: b.end.x - nx, y: b.end.y - ny },
    { x: b.start.x - nx, y: b.start.y - ny },
  ]);
}

function pointSquarePolygon(at: Vec2, halfMm: number): readonly Vec2[] {
  return [
    { x: at.x - halfMm, y: at.y - halfMm },
    { x: at.x + halfMm, y: at.y - halfMm },
    { x: at.x + halfMm, y: at.y + halfMm },
    { x: at.x - halfMm, y: at.y + halfMm },
  ];
}

/**
 * Where `under` holds up what comes down at `at`, or null when it doesn't. `run` is the way the upper beam goes from
 * there, `lengthMm` how far, and `undersideMm` the height of its underside after a distance that way. Uses the actual
 * cut 2D plan polygons of both members when available so nearby non-touching plates and cut-away mitres never register
 * false contact. The lower beam's top must come up to that underside within `BEARING_SLACK_MM` and go down below it.
 */
function landsOn(
  elements: ModelState["elements"],
  under: BeamBody,
  upperPoly: readonly Vec2[] | null,
  at: Vec2,
  run: Vec2,
  lengthMm: number,
  undersideMm: (distance: number) => number,
): Landing | null {
  const d = sub(under.end, under.start);
  const length = Math.hypot(d.x, d.y);
  if (!(length > 0)) return null;
  const lineAt = (s: number) => under.startZMm + (under.endZMm - under.startZMm) * (Math.min(length, Math.max(0, s)) / length);
  const underPoly = beamBodyPlanPolygon(elements, under);
  if (upperPoly && underPoly) {
    const rawPatch = clipPolygonToConvex(upperPoly, underPoly);
    if (rawPatch.length < 3 || signedPolygonArea(rawPatch) <= POLY_AREA_EPS_MM2) return null;
    let patch: readonly Vec2[] = rawPatch;
    if (lengthMm > 0) {
      let minDistFromEnd = Infinity;
      for (const p of rawPatch) {
        const alongEnd = (p.x - at.x) * run.x + (p.y - at.y) * run.y;
        if (alongEnd < minDistFromEnd) minDistFromEnd = alongEnd;
      }
      if (minDistFromEnd > BEARING_SLACK_MM + HEIGHT_ROUNDOFF_MM) return null;
      const localReachMm = Math.max(minDistFromEnd, 0) + Math.max((under.widthMm ?? 0) * 2, BEARING_SLACK_MM * 2);
      const clipped = clipPolygonByMaxLinear(rawPatch, (p) => (p.x - at.x) * run.x + (p.y - at.y) * run.y, localReachMm);
      if (clipped.length >= 3 && signedPolygonArea(clipped) > POLY_AREA_EPS_MM2) patch = clipped;
    }
    let gapMm = Infinity;
    let minS = Infinity;
    let maxS = -Infinity;
    for (const p of patch) {
      const s = ((p.x - under.start.x) * d.x + (p.y - under.start.y) * d.y) / length;
      if (s < minS) minS = s;
      if (s > maxS) maxS = s;
      const distAlongUpper = lengthMm > 0 ? Math.min(lengthMm, Math.max(0, (p.x - at.x) * run.x + (p.y - at.y) * run.y)) : 0;
      const line = lineAt(s);
      const underside = undersideMm(distAlongUpper);
      const top = under.dropMm === null || under.verticalDepthMm === null ? line : line - under.dropMm + under.verticalDepthMm;
      const bottom = under.dropMm === null ? -Infinity : line - under.dropMm;
      if (bottom < underside - HEIGHT_ROUNDOFF_MM) gapMm = Math.min(gapMm, Math.max(0, underside - top));
    }
    if (gapMm > BEARING_SLACK_MM) return null;
    const queryStation = ((at.x - under.start.x) * d.x + (at.y - under.start.y) * d.y) / length;
    const loS = Math.max(0, minS);
    const hiS = Math.min(length, maxS);
    const stationC = loS <= hiS ? Math.min(hiS, Math.max(loS, queryStation)) : Math.min(length, Math.max(0, (minS + maxS) / 2));
    const t = stationC / length;
    return { gapMm, at: { x: under.start.x + d.x * t, y: under.start.y + d.y * t }, z: lineAt(stationC) };
  }
  const q = sub(at, under.start);
  const station = (q.x * d.x + q.y * d.y) / length;
  if (station < -BEARING_SLACK_MM || station > length + BEARING_SLACK_MM) return null;
  const off = (q.y * d.x - q.x * d.y) / length;
  const half = (under.widthMm ?? 0) / 2;
  if (Math.abs(off) > half + BEARING_SLACK_MM) return null;
  const across = (run.y * d.x - run.x * d.y) / length;
  let from = 0;
  let to = lengthMm;
  if (Math.abs(across) < 1e-6) {
    if (Math.abs(off) > half) return null;
  } else {
    const rawEdges = [(-half - off) / across, (half - off) / across];
    const lo = Math.min(...rawEdges);
    const hi = Math.max(...rawEdges);
    if (hi < -HEIGHT_ROUNDOFF_MM || lo > lengthMm + HEIGHT_ROUNDOFF_MM) return null;
    from = Math.min(Math.max(lo, 0), lengthMm);
    to = Math.min(Math.max(hi, 0), lengthMm);
  }
  const along = (run.x * d.x + run.y * d.y) / length;
  let gapMm = Infinity;
  for (const distance of [from, to]) {
    const line = lineAt(station + along * distance);
    const underside = undersideMm(distance);
    const top = under.dropMm === null || under.verticalDepthMm === null ? line : line - under.dropMm + under.verticalDepthMm;
    const bottom = under.dropMm === null ? -Infinity : line - under.dropMm;
    if (bottom < underside - HEIGHT_ROUNDOFF_MM) gapMm = Math.min(gapMm, Math.max(0, underside - top));
  }
  if (gapMm > BEARING_SLACK_MM) return null;
  const t = Math.min(length, Math.max(0, station)) / length;
  return { gapMm, at: { x: under.start.x + d.x * t, y: under.start.y + d.y * t }, z: lineAt(station) };
}

function addChainFor(map: Map<string, SupportChain[]>, colId: string, chain: SupportChain): void {
  const list = map.get(colId);
  if (!list) {
    map.set(colId, [chain]);
    return;
  }
  if (!list.some((c) => c.key === chain.key)) list.push(chain);
}

function isColumnShareList(cols: PlateShares["columns"]): cols is readonly ColumnShare[] {
  return cols !== null && cols !== "differs" && cols !== "ambiguous";
}

function mergeChainMaps(
  a: ReadonlyMap<string, readonly SupportChain[]> | undefined,
  b: ReadonlyMap<string, readonly SupportChain[]> | undefined,
): ReadonlyMap<string, readonly SupportChain[]> | undefined {
  if (!a) return b;
  if (!b) return a;
  const out = new Map<string, SupportChain[]>();
  for (const [colId, list] of a) for (const ch of list) addChainFor(out, colId, ch);
  for (const [colId, list] of b) for (const ch of list) addChainFor(out, colId, ch);
  return out;
}

/**
 * The columns that carry a beam end through the beams between them: a rafter on a stud wall's double top plate comes
 * down on the stud under it. `through` lists the beams the end itself meets. The reaction belongs to that column: as a
 * load on the plate, a simple span, it would go to the studs at the plate's two ends. With `taking`, the columns
 * that meet the end itself, an end on a wood plate that no single column takes for its whole life also gets what that
 * plate gives the studs on both sides of it (`plateShares`). `steady` when one column carries it, through beams that
 * stand as long as it does.
 */
function columnsThrough<C extends FrameSupportColumn>(model: StructureModel, beam: BeamBody, end: "start" | "end", beamsNear: (p: Vec2) => readonly BeamBody[], columns: Buckets<C>, taking?: ReadonlySet<string>): { readonly columns: readonly C[]; readonly chains?: ReadonlyMap<string, readonly SupportChain[]>; readonly through: readonly string[]; readonly steady: boolean; readonly plate?: PlateShares & { readonly id: string } } {
  const found = new Map<string, C>();
  const chains = new Map<string, SupportChain[]>();
  const through: string[] = [];
  let steady = false;
  const { dropMm } = beam;
  const lengthMm = dist(beam.start, beam.end);
  if (dropMm === null || !(lengthMm > 0)) return { columns: [], through, steady };
  const [at, other, z, otherZ] = end === "start" ? [beam.start, beam.end, beam.startZMm, beam.endZMm] : [beam.end, beam.start, beam.endZMm, beam.startZMm];
  const run = { x: (other.x - at.x) / lengthMm, y: (other.y - at.y) / lengthMm };
  // A valid route through one structure does not rescue a second route through an excluded plate.
  // In the usual single phase and group, each beam is still followed down only once.
  const root = extendChain(model, beam.id);
  if (!root) return { columns: [], through, steady };
  const reached = new Map<string, Map<string, boolean>>();
  const down = (under: BeamBody, landing: Landing, above: SupportChain): boolean => {
    if (under.id === beam.id) return false;
    const chain = extendChain(model, under.id, above);
    if (!chain) return false;
    let states = reached.get(under.id);
    if (!states) reached.set(under.id, (states = new Map<string, boolean>()));
    const known = states.get(chain.key);
    if (known !== undefined) return known;
    states.set(chain.key, false);
    const carried = columnUnder(under, landing, chain);
    states.set(chain.key, carried);
    return carried;
  };
  const columnUnder = (under: BeamBody, landing: Landing, chain: SupportChain): boolean => {
    const underPoly = beamBodyPlanPolygon(model.elements, under);
    // The 50 mm end tolerance exceeds a 38 mm plate. Applying it again at each step
    // would let the path jump over a missing, demolished or separate lower plate.
    const here = columns.near(landing.at).filter((c) => {
      if (columnBearingDistanceMm(c, under.dropMm, landing.at, landing.z, CONTACT_MM) === null || extendChain(model, c.id, chain) === null) return false;
      if (!underPoly) return true;
      return columnPlanPolygonsOf(model.elements, c).some((cp) => {
        const patch = clipPolygonToConvex(cp, underPoly);
        return patch.length >= 3 && signedPolygonArea(patch) > POLY_AREA_EPS_MM2;
      });
    });
    for (const c of here) {
      found.set(c.id, c);
      const colChain = extendChain(model, c.id, chain);
      if (colChain) addChainFor(chains, c.id, colChain);
      steady ||= colChain?.onlyPhases === undefined && [c, ...(colChain?.phases ?? [])].every((el) => lastsAsLongAs(model, el.id, beam.id));
    }
    if (here.length > 0) return true;
    if (under.dropMm === null) return false;
    const underside = landing.z - under.dropMm;
    const spotHalf = Math.max((under.widthMm ?? 0) / 2, CONTACT_MM);
    const spotBox = pointSquarePolygon(landing.at, spotHalf);
    const upperSpot = underPoly ? clipPolygonToConvex(underPoly, spotBox) : spotBox;
    if (upperSpot.length < 3) return false;
    const upperSpotCcw = convexHullCcw(upperSpot);
    let carried = false;
    for (const next of beamsNear(landing.at)) {
      if (next.id === under.id) continue;
      const on = landsOn(model.elements, next, upperSpotCcw, landing.at, { x: 0, y: 0 }, 0, () => underside);
      if (on && on.gapMm <= CONTACT_MM && down(next, on, chain)) carried = true;
    }
    return carried;
  };
  // Keep the end-gap diagnostic for near misses, but do not reach past the
  // nearest physically-present member in a phase to the next plate just because the first is in another group.
  const upperPoly = beamBodyPlanPolygon(model.elements, beam);
  const rawLandings: { under: BeamBody; landing: Landing; phaseChain: SupportChain }[] = [];
  const beamPhaseRoot = extendPhaseOnlyChain(model, beam.id);
  if (!beamPhaseRoot) return { columns: [], through, steady };
  for (const under of beamsNear(at)) {
    if (under.id === beam.id || !phasesOverlap(model, beam.id, under.id)) continue;
    const phaseChain = extendPhaseOnlyChain(model, under.id, beamPhaseRoot);
    if (!phaseChain) continue;
    const landing = landsOn(model.elements, under, upperPoly, at, run, lengthMm, (distance) => z + (otherZ - z) * (distance / lengthMm) - dropMm);
    if (landing) rawLandings.push({ under, landing, phaseChain });
  }
  // A lower course of a compatible stacked plate assembly is reached through its upper plate, never jumped to across a missing upper course.
  const landings = rawLandings.filter((lo) => {
    if (lo.under.dropMm === null || lo.under.verticalDepthMm === null) return true;
    const loTop = lo.landing.z - lo.under.dropMm + lo.under.verticalDepthMm;
    const loPoly = beamBodyPlanPolygon(model.elements, lo.under);
    return !rawLandings.some((hi) => {
      if (hi.under.id === lo.under.id || hi.under.dropMm === null) return false;
      if (hi.landing.gapMm + CONTACT_MM >= lo.landing.gapMm) return false;
      const hiBottom = hi.landing.z - hi.under.dropMm;
      if (loTop > hiBottom + CONTACT_MM) return false;
      const hiChain = extendChain(model, hi.under.id, root);
      if (!hiChain || !extendChain(model, lo.under.id, hiChain)) return false;
      const hiPoly = beamBodyPlanPolygon(model.elements, hi.under);
      if (loPoly && hiPoly) {
        const overlap = clipPolygonToConvex(loPoly, hiPoly);
        return overlap.length >= 3 && signedPolygonArea(overlap) > POLY_AREA_EPS_MM2;
      }
      return true;
    });
  });
  const phaseMoments = landings.length > 0 ? momentsOf(model, beamPhaseRoot, landings.map((l) => l.phaseChain)) : [];
  const unrestrictedNearest = new Set<string>();
  const nearestPhasesByUnder = new Map<string, string[]>();
  const allRootPhases: string[] = [];
  for (const moment of phaseMoments) {
    if (moment.phase !== null && !allRootPhases.includes(moment.phase)) allRootPhases.push(moment.phase);
    const active = landings.filter((l) => moment.stands(l.phaseChain));
    if (active.length === 0) continue;
    const nearestInMoment = Math.min(...active.map((l) => l.landing.gapMm));
    for (const l of active) {
      if (l.landing.gapMm > nearestInMoment + CONTACT_MM) continue;
      if (moment.phase === null) {
        unrestrictedNearest.add(l.under.id);
      } else {
        let list = nearestPhasesByUnder.get(l.under.id);
        if (!list) nearestPhasesByUnder.set(l.under.id, (list = []));
        if (!list.includes(moment.phase)) list.push(moment.phase);
      }
    }
  }
  const eligibleLandings = landings.flatMap((l) => {
    if (unrestrictedNearest.has(l.under.id)) return [{ ...l, allowedPhases: undefined as readonly string[] | undefined }];
    const allowed = nearestPhasesByUnder.get(l.under.id);
    if (!allowed || allowed.length === 0) return [];
    return [{ ...l, allowedPhases: allowed.length === allRootPhases.length ? undefined : allowed }];
  });
  for (const { under, landing, allowedPhases } of eligibleLandings) {
    const landingRoot = allowedPhases ? restrictChainToPhases(model, root, allowedPhases) : root;
    if (!landingRoot) continue;
    if (down(under, landing, landingRoot)) through.push(under.id);
  }
  steady &&= found.size === 1;
  if (taking && !steady) {
    let plate: (PlateShares & { readonly id: string }) | undefined;
    const all = new Set([...taking, ...found.keys()]);
    const others: SupportChain[] = [];
    // One that stands as long as the beam does speaks for its primary id, while every active plate is checked symmetrically for conflicts.
    const nearest = eligibleLandings.map((l) => ({ ...l, lasts: l.allowedPhases === undefined && lastsAsLongAs(model, l.under.id, beam.id) }))
      .sort((a, b) => Number(b.lasts) - Number(a.lasts) || (a.under.id < b.under.id ? -1 : 1));
    const evaluated: { readonly underId: string; readonly shares: PlateShares }[] = [];
    for (const { under, landing, allowedPhases } of nearest) {
      const effectiveRoot = allowedPhases ? restrictChainToPhases(model, root, allowedPhases) : root;
      if (!effectiveRoot) continue;
      const chain = extendChain(model, under.id, effectiveRoot);
      if (!chain) continue;
      const rawShares = plateShares(model, under, at, run, (beam.widthMm ?? 0) / 2, root, beamsNear(landing.at).filter((b) => b.id !== beam.id), columns.near(landing.at), all, taking);
      if (!rawShares) {
        others.push(chain);
        continue;
      }
      let shares: PlateShares = rawShares;
      if (allowedPhases) {
        const blockedOpen = allRootPhases.filter((ph) => !allowedPhases.includes(ph));
        const mergedOpen = [...new Set([...rawShares.open, ...blockedOpen])];
        if (isColumnShareList(rawShares.columns) && rawShares.chains) {
          const restrictedMap = new Map<string, SupportChain[]>();
          for (const [colId, chList] of rawShares.chains) {
            for (const ch of chList) {
              const restricted = restrictChainToPhases(model, ch, allowedPhases);
              if (restricted) addChainFor(restrictedMap, colId, restricted);
            }
          }
          const allStudsCovered = rawShares.columns.every((cs) => (restrictedMap.get(cs.id)?.length ?? 0) > 0);
          shares = allStudsCovered
            ? { ...rawShares, chains: restrictedMap, open: mergedOpen }
            : { columns: null, open: mergedOpen };
        } else {
          shares = { ...rawShares, open: mergedOpen };
        }
      }
      evaluated.push({ underId: under.id, shares });
    }
    if (evaluated.length > 0) {
      // Where two plates meet under the end, or one replaces another, it is open only while neither is carried.
      let open = evaluated[0]?.shares.open ?? [];
      for (let i = 1; i < evaluated.length; i++) {
        const nextOpen = evaluated[i]?.shares.open ?? [];
        open = open.filter((phase) => nextOpen.includes(phase));
      }
      const answered = evaluated.filter((e) => e.shares.columns !== null);
      const firstEntry = answered[0] ?? evaluated[0];
      if (firstEntry) {
        if (answered.length === 0) {
          plate = { ...firstEntry.shares, id: firstEntry.underId, open };
        } else if (answered.some((e) => e.shares.columns === "ambiguous")) {
          const tied = [...new Set(answered.flatMap((e) => (e.shares.columns === "ambiguous" ? (e.shares.tied ?? []) : [])))].sort();
          plate = { columns: "ambiguous", tied, id: firstEntry.underId, open };
        } else if (answered.some((e) => e.shares.columns === "differs") || answered.slice(1).some((e) => otherStuds(firstEntry.shares.columns, e.shares.columns))) {
          plate = { columns: "differs", id: firstEntry.underId, open };
        } else {
          let mergedChains: ReadonlyMap<string, readonly SupportChain[]> | undefined;
          for (const e of answered) mergedChains = mergeChainMaps(mergedChains, e.shares.chains);
          plate = { columns: firstEntry.shares.columns, ...(mergedChains ? { chains: mergedChains } : {}), id: firstEntry.underId, open };
        }
      }
    }
    // A beam that isn't a plate holds the end while it stands: nothing here says it is open then.
    if (plate?.open.length && others.length > 0) {
      const held = new Set(momentsOf(model, root, others).filter(({ stands }) => others.some(stands)).map((m) => m.phase));
      plate = { ...plate, open: plate.open.filter((phase) => !held.has(null) && !held.has(phase)) };
    }
    if (plate) return { columns: [...found.values()], chains, through, steady, plate };
  }
  return { columns: [...found.values()], chains, through, steady };
}

/** Whether two plates give the end to different studs or different lever-rule shares. */
const SHARE_EPS = 1e-6;
const otherStuds = (a: PlateShares["columns"], b: PlateShares["columns"]): boolean =>
  b === "differs" || (isColumnShareList(a) && isColumnShareList(b) && (a.length !== b.length || a.some((x) => !b.some((y) => y.id === x.id && Math.abs(y.share - x.share) <= SHARE_EPS))));

/** Whether a physical member (such as an incompatible or demolished wood top plate) blocks direct bearing between `beam`'s underside and `col`. */
function hasMemberInGap(model: StructureModel, beam: BeamBody, end: "start" | "end", col: FrameSupportColumn, beamsNear: (p: Vec2) => readonly BeamBody[]): boolean {
  const { dropMm } = beam;
  if (dropMm === null) return false;
  const lengthMm = dist(beam.start, beam.end);
  if (!(lengthMm > 0)) return false;
  const [at, other, z, otherZ] = end === "start" ? [beam.start, beam.end, beam.startZMm, beam.endZMm] : [beam.end, beam.start, beam.endZMm, beam.startZMm];
  const beamUnderside = z - dropMm;
  if (col.topZMm >= beamUnderside - CONTACT_MM) return false;
  const beamPhase = extendPhaseOnlyChain(model, beam.id);
  const pairPhase = beamPhase ? extendPhaseOnlyChain(model, col.id, beamPhase) : null;
  if (!pairPhase) return false;
  const beamChain = extendChain(model, beam.id);
  const directChain = beamChain ? extendChain(model, col.id, beamChain) : null;
  if (!directChain) return false;
  const run = { x: (other.x - at.x) / lengthMm, y: (other.y - at.y) / lengthMm };
  const upperPoly = beamBodyPlanPolygon(model.elements, beam);
  const colPolys = columnPlanPolygonsOf(model.elements, col);
  for (const under of beamsNear(at)) {
    if (under.id === beam.id || under.dropMm === null || under.verticalDepthMm === null) continue;
    if (extendPhaseOnlyChain(model, under.id, pairPhase) === null) continue;
    const throughUnder = extendChain(model, under.id, directChain);
    if (throughUnder && throughUnder.key === directChain.key) continue;
    const underPoly = beamBodyPlanPolygon(model.elements, under);
    const landing = landsOn(model.elements, under, upperPoly, at, run, lengthMm, (d) => z + (otherZ - z) * (d / lengthMm) - dropMm);
    const overlapsCol = underPoly !== null && colPolys.some((cp) => {
      const patch = clipPolygonToConvex(cp, underPoly);
      return patch.length >= 3 && signedPolygonArea(patch) > POLY_AREA_EPS_MM2;
    });
    const coversWholeCol = underPoly !== null && colPolys.length > 0 && colPolys.every((cp) => {
      const patch = clipPolygonToConvex(cp, underPoly);
      return patch.length >= 3 && signedPolygonArea(patch) >= signedPolygonArea(cp) - 1;
    });
    if (!landing && !coversWholeCol) continue;
    if (landing && !overlapsCol) continue;
    const refZ = landing ? landing.z : (() => {
      const ud = sub(under.end, under.start);
      const uLen = Math.hypot(ud.x, ud.y);
      if (!(uLen > 0)) return under.startZMm;
      const s = ((col.position.x - under.start.x) * ud.x + (col.position.y - under.start.y) * ud.y) / uLen;
      return under.startZMm + (under.endZMm - under.startZMm) * (Math.min(1, Math.max(0, s / uLen)));
    })();
    const underBottom = refZ - under.dropMm;
    const underTop = underBottom + under.verticalDepthMm;
    if (underTop <= beamUnderside + CONTACT_MM && underBottom >= col.topZMm - CONTACT_MM) return true;
  }
  return false;
}

/**
 * Whether one column near enough to take an end does so directly for as long as the beam stands, without relying on an intermediate plate.
 */
function takesAlways(model: StructureModel, beam: BeamBody, z: number, at: Vec2, c: FrameSupportColumn, beamsNear: (p: Vec2) => readonly BeamBody[]): boolean {
  return lastsAsLongAs(model, c.id, beam.id)
    && (beam.dropMm === null || c.topZMm >= z - beam.dropMm - CONTACT_MM || beamsNear(at).every((b) => b.id === beam.id));
}

function nearestColumn<C extends FrameSupportColumn>(columns: Buckets<C>, at: Vec2, distanceOf: (c: C) => number | null): C | null {
  let best: C | null = null;
  let bestD = Infinity;
  for (const c of columns.near(at)) {
    const d = distanceOf(c);
    if (d !== null && d < bestD) {
      best = c;
      bestD = d;
    }
  }
  return best;
}

export type Bearing =
  | { readonly kind: "footing" | "pedestal" | "column"; readonly id: string }
  | { readonly kind: "beam"; readonly id: string; readonly station: Quantity<"length">; readonly projectedStation?: Quantity<"length"> }
  | null;

const supportBucketCache = new WeakMap<FrameSupports, Buckets<FrameSupportColumn>>();

function supportColumns(model: StructureModel): Buckets<FrameSupportColumn> {
  const supports = frameSupportsOf(model);
  let buckets = supportBucketCache.get(supports);
  if (!buckets) {
    buckets = new Buckets(supports.columns, 2000);
    supportBucketCache.set(supports, buckets);
  }
  return buckets;
}

type BeamElement = Extract<BimElement, { kind: "beam" }>;
const bodiesByRecord = new WeakMap<ModelState["elements"], (p: Vec2) => LinkedBeam[]>();

/**
 * The placed beams near a point, for a check that has no whole frame. Indexed once per elements record, and only when an
 * end has no column straight under it. Each beam's body is read once, when a search first reaches it.
 */
function beamBodiesNear(elements: ModelState["elements"]): (p: Vec2) => LinkedBeam[] {
  const cached = bodiesByRecord.get(elements);
  if (cached) return cached;
  const index = new BeamBuckets(elementsOfKind(elements, "beam"), 2000, elements);
  const bodies = new Map<string, LinkedBeam | null>();
  const near = (p: Vec2) => index.near(p).flatMap((b) => {
    let body = bodies.get(b.id);
    if (body === undefined) bodies.set(b.id, body = placedBody(elements, b));
    return body ?? [];
  });
  bodiesByRecord.set(elements, near);
  return near;
}

function placedBody(elements: ModelState["elements"], el: BeamElement): LinkedBeam | null {
  // Keep the point support lookup consistent with the whole-frame analysis.
  if (isSteelJoist(el.classId)) return null;
  const view = elementPlacementOf(elements, el);
  const p = view?.placement;
  const level = p ? elements[p.levelId] : undefined;
  return view?.levelKnown && p?.kind === "line" && level?.kind === "level" ? linkedBeamOf(elements, el, p, level.elevationMm) : null;
}

/**
 * The column a check measures the physical gap to at a beam end: the closest one
 * that bears it, directly or through the beams between them, else the closest one
 * whose top is tied to the beam's level or stops just short of the beam. The last
 * two may stop below the end or start too high, and the gravity analysis gives
 * them no load: `beamEndColumnFit` says which. When several columns bear, the
 * analysis flags the ambiguity and withholds the transfer until the support is
 * resolved. Null for an end with no such column, or
 * an element that is not a placed beam.
 */
export function beamEndColumn(model: StructureModel, beamId: string, end: "start" | "end"): FrameSupportColumn | null {
  return beamEndColumnFit(model, beamId, end)?.column ?? null;
}

/** How a column meets a beam end: it bears it, its top is too far below it, or its base is too high to be under it. */
export type ColumnFit = "bears" | "too_low" | "too_high";

/**
 * `beamEndColumn`'s column, how it meets the end, and the beams the end rests on when the column bears it through them.
 * `ambiguous` when several columns are near enough to take the end and none is right under it. `steady` when it, and
 * what is between, stand as long as the beam does.
 */
export function beamEndColumnFit(model: StructureModel, beamId: string, end: "start" | "end"): { readonly column: FrameSupportColumn; readonly fit: ColumnFit; readonly ambiguous?: true; readonly steady?: true; readonly through?: readonly string[] } | null {
  const el = model.elements[beamId];
  if (el?.kind !== "beam") return null;
  const body = placedBody(model.elements, el);
  if (!body) return null;
  const buckets = supportColumns(model);
  const at = end === "start" ? body.start : body.end;
  const z = end === "start" ? body.startZMm : body.endZMm;
  const beamsNear = beamBodiesNear(model.elements);
  const concentric = columnSupportCandidates(model, buckets, body, at, z).filter((c) => !hasMemberInGap(model, body, end, c, beamsNear));
  const bearings = concentric.length > 0 ? concentric : columnFaceSupportCandidates(model, buckets, body, end).filter((c) => !hasMemberInGap(model, body, end, c, beamsNear));
  const [sole] = bearings;
  const always = sole !== undefined && bearings.length === 1 && takesAlways(model, body, z, at, sole, beamsNear);
  const reached = always ? null : columnsThrough(model, body, end, beamsNear, buckets, new Set(bearings.map((c) => c.id)));
  const columns = [...(bearings.length > 0 || !reached ? bearings : reached.columns)].sort((a, b) => dist(a.position, at) - dist(b.position, at));
  const [nearest] = columns;
  if (nearest) {
    const given = columns.length > 1 ? reached?.plate?.columns : null;
    const taker = given && typeof given !== "string" && given.length === 1 ? columns.find((c) => c.id === given[0]?.id) : undefined;
    return { column: taker ?? nearest, fit: "bears", ...(columns.length > 1 && !taker ? { ambiguous: true } : {}), ...(always || reached?.steady ? { steady: true } : {}), ...(reached && bearings.length === 0 ? { through: reached.through } : {}) };
  }
  const levelId = elementPlacementOf(model.elements, el)?.placement?.levelId;
  const missed = nearestColumn(buckets, at, (c) => (sameStructureAs(model, beamId, c.id) && (c.topLevelId === levelId || nearlyBears(c, body.dropMm, z)) ? planDistanceMm(c, at) ?? columnFacePlanDistanceMm(c, body, end) : null));
  return missed && { column: missed, fit: startsTooHigh(missed, z) ? "too_high" : "too_low" };
}

interface FrameColumnBearings {
  readonly bearings: ReadonlyMap<string, Bearing>;
  readonly ambiguous: ReadonlyMap<string, readonly FrameBeam[]>;
  readonly ambiguousColumns: ReadonlyMap<string, readonly FrameColumn[]>;
  readonly unmeasured: ReadonlyMap<string, readonly FrameBeam[]>;
  readonly overhanging: ReadonlyMap<string, FrameBeam>;
}

const columnBucketCache = new WeakMap<Frame, Buckets<FrameColumn>>();
const frameBearingCache = new WeakMap<Frame, WeakMap<object, FrameColumnBearings>>();
const supportBearingCache = new WeakMap<FrameSupports, WeakMap<object, ReadonlyMap<string, Bearing>>>();

function columnBucketsOf(frame: Frame): Buckets<FrameColumn> {
  let b = columnBucketCache.get(frame);
  if (!b) {
    b = new Buckets(frame.columns, 2000);
    columnBucketCache.set(frame, b);
  }
  return b;
}

function resolveColumnBearings(
  frame: Frame,
  packSet: object,
  explicitModel?: StructureModel,
  existingBeamBuckets?: BeamBuckets<FrameBeam>,
): FrameColumnBearings {
  let bySet = frameBearingCache.get(frame);
  if (!bySet) {
    bySet = new WeakMap();
    frameBearingCache.set(frame, bySet);
  }
  const hit = bySet.get(packSet);
  if (hit) return hit;
  const elements = explicitModel?.elements ?? frameElementsOf(frame);
  const model: StructureModel | undefined = explicitModel ?? (elements ? { elements } : undefined);
  const ambiguousColumns = new Map<string, readonly FrameColumn[]>();
  const bearings = bearingsOf(frame.columns, columnBucketsOf(frame), frame.footings, model, ambiguousColumns);
  const ambiguous = new Map<string, readonly FrameBeam[]>();
  const unmeasured = new Map<string, readonly FrameBeam[]>();
  const overhanging = new Map<string, FrameBeam>();
  if (model && frame.beams.length > 0) {
    let beamBuckets: BeamBuckets<FrameBeam> | null = existingBeamBuckets ?? null;
    for (const c of frame.columns) {
      if (bearings.get(c.id) !== null || ambiguousColumns.has(c.id)) continue;
      if (!beamBuckets) beamBuckets = new BeamBuckets(frame.beams, 2000, elements);
      const { matched, unmeasured: rawUnmeasured, overhanging: rawOverhanging } = beamsUnderFrameColumn(model, c, beamBuckets.near(c.position), DEFAULT_POST_SEAT_TOLERANCES, packSet);
      if (rawUnmeasured.length > 0) unmeasured.set(c.id, rawUnmeasured);
      const totalMeasured = matched.length + rawOverhanging.length;
      if (totalMeasured > 1) {
        const allMeasured = [...matched, ...rawOverhanging].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
        ambiguous.set(c.id, allMeasured);
      } else if (matched.length === 1) {
        const [beam] = matched;
        if (beam) {
          const proj = onBeam(beam, c.position);
          const stationMm = Math.min(proj.length, Math.max(0, proj.station));
          const station = fromCanonical("length", stationMm / 1000);
          const projectedStation = stationMm === proj.station ? undefined : fromCanonical("length", proj.station / 1000);
          bearings.set(c.id, { kind: "beam", id: beam.id, station, ...(projectedStation === undefined ? {} : { projectedStation }) });
        }
      } else if (rawOverhanging.length === 1) {
        const [beam] = rawOverhanging;
        if (beam) overhanging.set(c.id, beam);
      }
    }
  }
  const built: FrameColumnBearings = { bearings, ambiguous, ambiguousColumns, unmeasured, overhanging };
  bySet.set(packSet, built);
  return built;
}

/**
 * What each column bears on: a footing under its base (in plan, top of
 * footing within a bearing height of the column's base), else a column whose
 * top meets its base, else a single beam with resolved dimensions whose top
 * face carries its base, else nothing. Scoped to the active pack set.
 */
export function columnBearings(frame: Frame): ReadonlyMap<string, Bearing> {
  return resolveColumnBearings(frame, activePackSet()).bearings;
}

/** `columnBearings` from the columns and footings alone (`frameSupportsOf`), once per supports read and pack set. */
export function supportBearings(supports: FrameSupports): ReadonlyMap<string, Bearing> {
  const packSet = activePackSet();
  let bySet = supportBearingCache.get(supports);
  if (!bySet) {
    bySet = new WeakMap();
    supportBearingCache.set(supports, bySet);
  }
  const hit = bySet.get(packSet);
  if (hit) return hit;
  const elements = frameSupportElementsOf(supports);
  const out = bearingsOf(supports.columns, new Buckets(supports.columns, 2000), supports.footings, elements ? { elements } : undefined);
  bySet.set(packSet, out);
  return out;
}

/** Select the nearest bearing elevation. Equal matches are ambiguous, never resolved by element order. */
function bearingAt(near: readonly FrameFooting[], point: Vec2, z: number, matches?: FrameFooting[]): FrameFooting | undefined {
  let best: FrameFooting | undefined;
  let gap = Infinity;
  for (const candidate of near) {
    const distance = Math.abs(candidate.topZMm - z);
    if (distance > BEARING_HEIGHT_MM || distance > gap || !onFooting(candidate, point)) continue;
    if (matches) {
      if (distance < gap) matches.length = 0;
      matches.push(candidate);
    }
    best = distance < gap ? candidate : undefined;
    gap = distance;
  }
  return best;
}

/** Use the load path's elevation and footprint rules but keep ties for the designer to resolve.
 * The column key names a foundation, never the intermediate pedestal. */
export function foundationCandidates(footings: readonly FrameFooting[], column: FrameSupportColumn, model?: StructureModel): readonly FrameFooting[] {
  const matches: FrameFooting[] = [];
  const index = footingBuckets(footings);
  const near = model ? index.near(column.position).filter((f) => sameStructureAs(model, column.id, f.id)) : index.near(column.position);
  const only = bearingAt(near, column.position, column.baseZMm, matches);
  if (!only?.pedestal) return matches;
  const pads: FrameFooting[] = [];
  const colChain = model ? extendChain(model, column.id) : null;
  const pedChain = model && colChain ? extendChain(model, only.id, colChain) : null;
  const nearPads = index.near(only.position).filter((f) => !f.pedestal && (!model || (pedChain !== null && extendChain(model, f.id, pedChain) !== null)));
  bearingAt(nearPads, only.position, only.pedestal.baseZMm, pads);
  return pads;
}

/**
 * The foundations a point load bearing at `z` lands on, with the load path's footprint and elevation rules (the
 * column rule, for a post or a wall's station): a pad or strip footing, or, through a pedestal, the pad under it.
 * Equal matches are all returned, never one picked by element order.
 */
export function foundationsUnder(footings: readonly FrameFooting[], point: Vec2, z: number, accepts?: (id: string) => boolean): readonly FrameFooting[] {
  const matches: FrameFooting[] = [];
  const index = footingBuckets(footings);
  const only = bearingAt(index.near(point).filter(f => !accepts || accepts(f.id)), point, z, matches);
  if (!only?.pedestal) return matches.filter((f) => !f.pedestal);
  const pads: FrameFooting[] = [];
  bearingAt(index.near(only.position).filter((f) => !f.pedestal && (!accepts || accepts(f.id))), only.position, only.pedestal.baseZMm, pads);
  return pads;
}

/** A named pad is not interchangeable with a column or its intermediate pedestal. */
export function foundationPad(footings: readonly FrameFooting[], id: string): FrameFooting | undefined {
  const entry = footingBuckets(footings).byId.get(id);
  return entry?.pedestal ? undefined : entry;
}

const padCache = new WeakMap<readonly FrameFooting[], ReadonlyMap<string, string>>();
const modelPadCache = new WeakMap<ModelState["elements"], WeakMap<readonly FrameFooting[], ReadonlyMap<string, string>>>();
/** Pad under each pedestal, shared by the load path and the schedule. */
export function pedestalFootings(list: readonly FrameFooting[], model?: StructureModel): ReadonlyMap<string, string> {
  if (!model) {
    const cached = padCache.get(list);
    if (cached) return cached;
  } else {
    const byList = modelPadCache.get(model.elements);
    const cached = byList?.get(list);
    if (cached) return cached;
  }
  const out = new Map<string, string>();
  if (list.some(f => f.pedestal)) {
    const pads = footingBuckets(list);
    for (const p of list) {
      if (!p.pedestal) continue;
      const candidatePads = pads.near(p.position).filter((f) => !f.pedestal && (!model || sameStructureAs(model, p.id, f.id)));
      const pad = bearingAt(candidatePads, p.position, p.pedestal.baseZMm);
      if (pad) out.set(p.id, pad.id);
    }
  }
  if (!model) {
    padCache.set(list, out);
  } else {
    let byList = modelPadCache.get(model.elements);
    if (!byList) {
      byList = new WeakMap();
      modelPadCache.set(model.elements, byList);
    }
    byList.set(list, out);
  }
  return out;
}

function pedestalPadForColumn(
  footings: FootingIndex,
  pedestal: FrameFooting,
  columnId: string,
  model?: StructureModel,
): FrameFooting | undefined {
  if (!pedestal.pedestal) return undefined;
  const colChain = model ? extendChain(model, columnId) : null;
  const pedChain = model && colChain ? extendChain(model, pedestal.id, colChain) : null;
  if (model && !pedChain) return undefined;
  const nearPads = footings.near(pedestal.position).filter((f) => !f.pedestal && (!model || (pedChain !== null && extendChain(model, f.id, pedChain) !== null)));
  return bearingAt(nearPads, pedestal.position, pedestal.pedestal.baseZMm);
}

function selectLowerColumn<C extends FrameSupportColumn>(
  c: C,
  columns: Buckets<C>,
  compatible: (a: string, b: string) => boolean,
  elements?: ModelState["elements"],
): { readonly chosen: C | null; readonly tied: readonly C[] } {
  const upperPolys = columnPlanPolygonsOf(elements, c);
  if (upperPolys.length === 0) return { chosen: null, tied: [] };
  const slack = Math.min(BEARING_SLACK_MM, c.sizeMm.x / 2, c.sizeMm.y / 2);
  let bestZGap = Infinity;
  let bestPlan = Infinity;
  let tied: C[] = [];
  for (const o of columns.near(c.position)) {
    if (o === c || !compatible(c.id, o.id)) continue;
    const zGap = Math.abs(o.topZMm - c.baseZMm);
    if (zGap > BEARING_HEIGHT_MM) continue;
    const local = toLocal(c.position, o.position, o.rotationDeg);
    const dx = Math.max(0, Math.abs(local.x) - o.sizeMm.x / 2);
    const dy = Math.max(0, Math.abs(local.y) - o.sizeMm.y / 2);
    if (dx > slack + HEIGHT_ROUNDOFF_MM || dy > slack + HEIGHT_ROUNDOFF_MM || Math.hypot(dx, dy) > slack * Math.SQRT2 + HEIGHT_ROUNDOFF_MM) continue;
    const lowerPolys = columnPlanPolygonsOf(elements, o);
    const hasContact = upperPolys.some((up) =>
      lowerPolys.some((lo) => {
        const patch = clipPolygonToConvex(up, lo);
        return patch.length >= 3 && signedPolygonArea(patch) > POLY_AREA_EPS_MM2;
      }),
    );
    if (!hasContact) continue;
    const plan = dist(o.position, c.position);
    if (zGap < bestZGap - HEIGHT_ROUNDOFF_MM || (Math.abs(zGap - bestZGap) <= HEIGHT_ROUNDOFF_MM && plan < bestPlan - HEIGHT_ROUNDOFF_MM)) {
      bestZGap = zGap;
      bestPlan = plan;
      tied = [o];
    } else if (Math.abs(zGap - bestZGap) <= HEIGHT_ROUNDOFF_MM && Math.abs(plan - bestPlan) <= HEIGHT_ROUNDOFF_MM) {
      tied.push(o);
    }
  }
  if (tied.length > 1) {
    tied.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    return { chosen: null, tied };
  }
  return { chosen: tied[0] ?? null, tied: [] };
}

function bearingsOf<C extends FrameSupportColumn>(
  list: readonly C[],
  columns: Buckets<C>,
  footingList: readonly FrameFooting[],
  model?: StructureModel,
  ambiguousLowerColumns?: Map<string, readonly C[]>,
): Map<string, Bearing> {
  const footings = footingBuckets(footingList);
  const compatible = (a: string, b: string) => !model || sameStructureAs(model, a, b);
  const out = new Map<string, Bearing>();
  for (const c of list) {
    const candidateFootings = model ? footings.near(c.position).filter((f) => compatible(c.id, f.id)) : footings.near(c.position);
    const footing = bearingAt(candidateFootings, c.position, c.baseZMm);
    // A free-standing pier cannot establish a path to a foundation.
    if (footing?.pedestal) {
      const pad = pedestalPadForColumn(footings, footing, c.id, model);
      out.set(c.id, pad ? { kind: "pedestal", id: footing.id } : null);
      continue;
    }
    if (footing) {
      out.set(c.id, { kind: "footing", id: footing.id });
      continue;
    }
    const { chosen: below, tied } = selectLowerColumn(c, columns, compatible, model?.elements);
    if (tied.length > 1 && ambiguousLowerColumns) ambiguousLowerColumns.set(c.id, tied);
    out.set(c.id, below ? { kind: "column", id: below.id } : null);
  }
  return out;
}

function vectorOf(c: LoadCase, newtons: number): Vector {
  return { ...ZERO, [c]: newtons };
}

interface ChainSet {
  readonly key: string;
  readonly chains: readonly SupportChain[];
}

function chainSetSingle(chain: SupportChain): ChainSet {
  return { key: chain.key, chains: [chain] };
}

function chainSetOf(list: readonly SupportChain[]): ChainSet | null {
  if (list.length === 0) return null;
  if (list.length === 1) {
    const [only] = list;
    return only ? chainSetSingle(only) : null;
  }
  const byKey = new Map<string, SupportChain>();
  for (const ch of list) if (!byKey.has(ch.key)) byKey.set(ch.key, ch);
  if (byKey.size === 1) {
    const [only] = byKey.values();
    return only ? chainSetSingle(only) : null;
  }
  const sorted = [...byKey.values()].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return { key: sorted.map((c) => c.key).join("\0"), chains: sorted };
}

function extendChainSet(model: StructureModel, id: string, set: ChainSet): ChainSet | null {
  const out: SupportChain[] = [];
  for (const ch of set.chains) {
    const next = extendChain(model, id, ch);
    if (next) out.push(next);
  }
  return chainSetOf(out);
}

function mergeChainSetWithVia(model: StructureModel, set: ChainSet, viaList: readonly SupportChain[]): ChainSet | null {
  const out: SupportChain[] = [];
  for (const ch of set.chains) {
    for (const via of viaList) {
      const next = mergeChains(model, ch, via);
      if (next) out.push(next);
    }
  }
  return chainSetOf(out);
}

/**
 * Whether every load `ChainSet` in `sets` can stand simultaneously in at least one phase moment and one separation
 * group on `root`. False when mutually exclusive replacement phases or conflicting separation groups are combined.
 */
function chainSetsShareState(model: StructureModel, root: SupportChain, sets: readonly ChainSet[]): boolean {
  if (sets.length <= 1) return true;
  const uniqueSets: ChainSet[] = [];
  const seenSetKeys = new Set<string>();
  for (const s of sets) {
    if (!seenSetKeys.has(s.key)) {
      seenSetKeys.add(s.key);
      uniqueSets.push(s);
    }
  }
  if (uniqueSets.length <= 1) return true;
  const allChains: SupportChain[] = [];
  const seenChainKeys = new Set<string>();
  const candidateGroups = new Set<string>([""]);
  for (const s of uniqueSets) {
    for (const c of s.chains) {
      if (!seenChainKeys.has(c.key)) {
        seenChainKeys.add(c.key);
        allChains.push(c);
      }
      if (c.group) candidateGroups.add(c.group);
    }
  }
  const moments = momentsOf(model, root, allChains);
  const groups = [...candidateGroups];
  return moments.some(({ stands }) =>
    groups.some((g) =>
      uniqueSets.every((s) => s.chains.some((c) => stands(c) && (!c.group || c.group === g))),
    ),
  );
}

interface BeamWork {
  readonly beam: FrameBeam;
  readonly lengthM: number;
  deadNPerM: number;
  liveNPerM: number;
  /** Whole-span deck uniform loads tagged with their originating support chains (distinct from the beam's own section self-weight). */
  readonly uniformChainLoads: { readonly loadCase: "dead" | "live"; readonly nPerM: number; readonly chains: ChainSet }[];
  /** Deck load over part of the span. The two numbers above run the whole span. */
  readonly parts: { readonly loadCase: "dead" | "live"; readonly nPerM: number; readonly fromM: number; readonly toM: number; readonly chains?: ChainSet }[];
  /** Chain-scoped provenance for counted or incomplete live-load inputs, even when the numerical force is zero. */
  readonly chainNotes: { readonly chains: ChainSet; readonly counted: boolean; readonly liveIncomplete: boolean }[];
  liveIncomplete: boolean;
  /** Set by the first load counted, even one that comes to zero. */
  loadCounted: boolean;
  readonly points: BeamPoint[];
}

interface BeamPoint {
  readonly from: string;
  readonly newtons: number;
  readonly atM: number;
  readonly loadCase: LoadCase;
  readonly sourceMemberId?: string;
  readonly sourceEnd?: "start" | "end";
  readonly chains?: ChainSet;
  readonly counted?: boolean;
  readonly liveIncomplete?: boolean;
}

function readBeams(model: ModelState, frame: Frame, problems: string[], units: UnitSystem): { readonly work: Map<string, BeamWork>; readonly conflictedBeams: ReadonlySet<string> } {
  const work = new Map<string, BeamWork>();
  const conflictedBeams = new Set<string>();
  const notedBeamConflicts = new Set<string>();
  const noteBeamConflict = (beamId: string, key: string, message: string): void => {
    conflictedBeams.add(beamId);
    if (notedBeamConflicts.has(key)) return;
    notedBeamConflicts.add(key);
    problems.push(message);
  };
  for (const beam of frame.beams) {
    const lengthM = dist(beam.start, beam.end) / 1000;
    if (!(lengthM > 0)) {
      problems.push(`${beam.label} has no length, so it carries nothing`);
      continue;
    }
    if (!beam.section) problems.push(`${beam.label}'s section "${beam.sectionName}" isn't in the catalogue, so its own weight isn't counted`);
    work.set(beam.id, { beam, lengthM, deadNPerM: beam.section?.weight ?? 0, liveNPerM: 0, uniformChainLoads: [], parts: [], chainNotes: [], liveIncomplete: false, loadCounted: beam.section !== null, points: [] });
  }

  const tributaryOn = derivedZoneRule(TRIBUTARY_RULE_ID) !== null;
  if (!tributaryOn && frame.decks.length > 0) problems.push("Tributary areas aren't computed for this model (the Structural pack isn't in its pack set), so no deck load reaches the beams");
  const decks = new Map<string, FrameDeck>(frame.decks.map((d) => [d.id, d]));
  const metalDecks = new Set<string>(elementsOfKind(model.elements, "slab").filter((s) => s.classId === METAL_DECK_CLASS).map((s) => s.id));
  for (const deck of frame.decks) {
    if (!deck.useId) problems.push(`${deck.label} has no use, so it carries no live load`);
    else if (!liveLoadRate(deck.useId)) problems.push(`${deck.label}'s use "${deck.useId}" has no live load in the Structural pack, so it carries none`);
    if (metalDecks.has(deck.id) && deck.superimposedDeadPsf === null) problems.push(`${deck.label} has no stated superimposed dead load, so none is counted. Enter zero if there is none.`);
    // Every kind of floor: the weight is never worked out from the thickness, so a missing one is a load left out.
    if (deck.selfWeightPsf === null) problems.push(`${deck.label} has no stated self-weight, so its own weight isn't counted`);
  }
  if (tributaryOn) {
    const carriedDecks = new Set<string>();
    const conflictedDecks = new Set<string>();
    for (const deck of frame.decks) {
      for (const beamId of deckConflictingBeams(frame, deck)) {
        conflictedDecks.add(deck.id);
        const w = work.get(beamId);
        if (w) {
          noteBeamConflict(
            beamId,
            `trib:${deck.id}:${beamId}`,
            `${w.beam.label}'s tributary load on ${deck.label} changes across phases or separation groups or coincides with another carrier beam, so its combined load path isn't analyzed`,
          );
        }
      }
      const deckChain = extendChain(model, deck.id);
      if (!deckChain || conflictedDecks.has(deck.id)) continue;
      const compatibleLevelBeams = (frame.beamsByLevel.get(deck.levelId) ?? []).filter((b) => extendChain(model, b.id, deckChain) !== null);
      for (const { beamIds, pastMm, square, bare, sharedWithOutside } of deckOverhangs(deck, compatibleLevelBeams)) {
        const labels = beamIds.map((id) => work.get(id)?.beam.label ?? id), one = labels.length === 1;
        const beams = labels.length > 3 ? `${labels.slice(0, 3).join(", ")} and ${labels.length - 3} more` : labels.join(", ");
        if (labels.length === 0) {
          problems.push(`${deck.label} has no beam under a strip of it ${lengthText(pastMm, units)} wide, and none in line with it, so no beam is given that load. Check what holds it.`);
          continue;
        }
        if (bare) {
          problems.push(`Part of ${deck.label} has no beam under it, so its load is given to beams beyond it, such as ${beams}. Check what holds it.`);
          continue;
        }
        const runs = `${deck.label} runs ${one ? "" : "up to "}${lengthText(pastMm, units)} past ${beams}`;
        if (sharedWithOutside) {
          const edge = square ? "with no beam under that edge" : "to an edge that isn't square to its span. A beam along that edge isn't read";
          problems.push(`${runs} ${edge}. The tributary strips follow the full beam grid, so a beam beyond the outline gets part of this load. Check the load split and what holds the edge.`);
          continue;
        }
        if (!square) {
          problems.push(`${runs} to an edge that isn't square to its span. A beam along that edge isn't read, so ${one ? `${beams} is` : "they are"} given all of that part's load. Check what holds it.`);
          continue;
        }
        problems.push(`${runs} with no beam under that edge, so ${one ? `${beams} is` : "they are"} given all of that part's load. If a wall or another support holds the edge, ${one ? `${beams}'s` : "their"} real load is less.`);
      }
    }
    for (const w of work.values()) {
      const el = model.elements[w.beam.id];
      const baseChain = extendChain(model, w.beam.id);
      if (!el || !baseChain) continue;
      for (const region of derivedZonesOfHost(model, el, TRIBUTARY_RULE_ID)) {
        const deck = decks.get(region.clearanceId);
        const deckChain = deck ? extendChain(model, deck.id, baseChain) : baseChain;
        if (!deckChain) continue;
        if (deck) carriedDecks.add(deck.id);
        const deckChains = chainSetSingle(deckChain);
        // The strip can step where a neighbouring support ends, so each step stays where it is along the member.
        const steps = stripSteps(region.outline, w.beam.start, w.beam.end);
        const deadPsf = (deck?.selfWeightPsf ?? 0) + (deck?.superimposedDeadPsf ?? 0);
        if (deadPsf > 0 && steps.length > 0) {
          spread(w, "dead", qty("area_load", deadPsf, "psf"), steps, deckChains);
          w.loadCounted = true;
          w.chainNotes.push({ chains: deckChains, counted: true, liveIncomplete: false });
        }
        const rate = deck?.useId ? liveLoadRate(deck.useId) : null;
        if (!rate) {
          w.liveIncomplete = true;
          w.chainNotes.push({ chains: deckChains, counted: false, liveIncomplete: true });
          continue;
        }
        if (steps.length === 0) continue;
        spread(w, "live", rate.value, steps, deckChains);
        w.loadCounted = true;
        w.chainNotes.push({ chains: deckChains, counted: true, liveIncomplete: false });
      }
    }
    for (const deck of frame.decks) {
      if (carriedDecks.has(deck.id) || conflictedDecks.has(deck.id)) continue;
      const hasGeometricCarrier = (frame.beamsByLevel.get(deck.levelId) ?? []).some((b) => carriesDeck(deck, b));
      if (hasGeometricCarrier) {
        problems.push(`${deck.label} has no compatible supporting beam in its phase or separation group, so its load doesn't reach the load path`);
      }
    }
  } else if (frame.decks.length > 0) {
    for (const w of work.values()) {
      const baseChain = extendChain(model, w.beam.id);
      if (!baseChain) continue;
      const levelDecks = frame.decksByLevel.get(w.beam.levelId) ?? [];
      for (const d of levelDecks) {
        if (!carriesDeck(d, w.beam)) continue;
        const deckChain = extendChain(model, d.id, baseChain);
        if (!deckChain) continue;
        w.liveIncomplete = true;
        w.chainNotes.push({ chains: chainSetSingle(deckChain), counted: false, liveIncomplete: true });
      }
    }
  }

  const decksById = new Map<string, FrameDeck>(frame.decks.map((d) => [d.id, d]));
  interface CachedDeckCarriers {
    readonly entries: readonly { readonly beam: FrameBeam; readonly chain: SupportChain }[];
    readonly uniformBeams: readonly FrameBeam[] | null;
  }
  const compatibleDeckBeams = new Map<string, CachedDeckCarriers>();
  for (const eq of frame.equipment) {
    const host = eq.host;
    if (host?.kind === "line") {
      const w = work.get(host.elementId);
      if (!w) {
        problems.push(`${eq.label} stands on ${host.elementId}, which isn't a beam the Structural pack reads, so its weight isn't in the load path`);
        continue;
      }
      const beamChain = extendChain(model, w.beam.id);
      const eqChain = beamChain ? extendChain(model, eq.id, beamChain) : null;
      if (!eqChain) {
        problems.push(`${eq.label} stands on ${w.beam.label}, which is in another phase or separation group, so its weight isn't in the load path`);
        continue;
      }
      const eqChains = chainSetSingle(eqChain);
      const lengthMm = w.lengthM * 1000;
      if (host.stationMm > lengthMm + 1) problems.push(`${eq.label} stands ${lengthText(host.stationMm, units)} along ${w.beam.label}, past its end; it is taken at the end`);
      w.points.push({ from: eq.label, newtons: eq.weight, atM: Math.min(host.stationMm, lengthMm) / 1000, loadCase: "equipment", chains: eqChains, counted: true, liveIncomplete: false });
      w.loadCounted = true;
      w.chainNotes.push({ chains: eqChains, counted: true, liveIncomplete: false });
      continue;
    }
    const deck = host?.kind === "slab" ? decksById.get(host.elementId) : undefined;
    if (!deck) {
      problems.push(`${eq.label} stands on no beam or deck the Structural pack reads, so its weight isn't in the load path`);
      continue;
    }
    const deckChain = extendChain(model, deck.id);
    const eqDeckChain = deckChain ? extendChain(model, eq.id, deckChain) : null;
    if (!eqDeckChain) {
      problems.push(`${eq.label} stands on ${deck.label}, which is in another phase or separation group, so its weight isn't in the load path`);
      continue;
    }
    const deckKey = `${deck.id}|${eqDeckChain.key}`;
    let cachedCarriers = compatibleDeckBeams.get(deckKey);
    if (!cachedCarriers) {
      const candidates = (frame.beamsByLevel.get(deck.levelId) ?? []).filter((b) => carriesDeck(deck, b));
      const entries: { readonly beam: FrameBeam; readonly chain: SupportChain }[] = [];
      for (const b of candidates) {
        const ch = extendChain(model, b.id, eqDeckChain);
        if (ch) entries.push({ beam: b, chain: ch });
      }
      const firstKey = entries[0]?.chain.key;
      const isUniform = entries.every((e) => e.chain.key === firstKey);
      const uniformBeams = isUniform ? (entries.length === candidates.length ? candidates : entries.map((e) => e.beam)) : null;
      cachedCarriers = { entries, uniformBeams };
      compatibleDeckBeams.set(deckKey, cachedCarriers);
    }
    if (cachedCarriers.uniformBeams) {
      const { shares, cantilever } = deckPointShares(deck, cachedCarriers.uniformBeams, eq.position);
      if (shares.length === 0) problems.push(`${eq.label} stands on ${deck.label}, which no beam carries, so its weight isn't in the load path`);
      if (cantilever) problems.push(`${eq.label} stands on ${deck.label} past its last beam; that beam takes all of its weight`);
      for (const sh of shares) {
        const w = work.get(sh.supportId);
        if (!w) continue;
        const eqBeamChain = extendChain(model, w.beam.id, eqDeckChain);
        if (!eqBeamChain) continue;
        const eqBeamChains = chainSetSingle(eqBeamChain);
        const o = onBeam(w.beam, eq.position);
        w.points.push({ from: eq.label, newtons: eq.weight * sh.fraction, atM: Math.min(Math.max(o.station, 0), o.length) / 1000, loadCase: "equipment", chains: eqBeamChains, counted: true, liveIncomplete: false });
        w.loadCounted = true;
        w.chainNotes.push({ chains: eqBeamChains, counted: true, liveIncomplete: false });
      }
      continue;
    }

    // Phased or multi-group carrier beams under `deck`: evaluate `deckPointShares` separately in each active state.
    const moments = momentsOf(model, eqDeckChain, cachedCarriers.entries.map((e) => e.chain));
    const firstFraction = new Map<string, number>();
    const conflictingEqBeams = new Set<string>();
    let anyShares = false;
    let anyCantilever = false;
    for (const moment of moments) {
      const activeInMoment = cachedCarriers.entries.filter((e) => moment.stands(e.chain));
      if (activeInMoment.length === 0) continue;
      const momentGroups = [...new Set(activeInMoment.map((e) => e.chain.group).filter(Boolean))];
      if (momentGroups.length > 1) {
        const { shares, cantilever } = deckPointShares(deck, activeInMoment.map((e) => e.beam), eq.position);
        if (shares.length > 0) anyShares = true;
        if (cantilever) anyCantilever = true;
        for (const { beam } of activeInMoment) conflictingEqBeams.add(beam.id);
        continue;
      }
      const groups = momentGroups.length > 0 ? momentGroups : [""];
      for (const g of groups) {
        const subset = activeInMoment.filter((e) => !e.chain.group || !g || e.chain.group === g);
        const subsetBeams = subset.map((e) => e.beam);
        const { shares, cantilever } = deckPointShares(deck, subsetBeams, eq.position);
        if (shares.length > 0) anyShares = true;
        if (cantilever) anyCantilever = true;
        const byBeam = new Map(shares.map((s) => [s.supportId, s.fraction]));
        for (const { beam } of subset) {
          const frac = byBeam.get(beam.id) ?? 0;
          const prev = firstFraction.get(beam.id);
          if (prev === undefined) firstFraction.set(beam.id, frac);
          else if (Math.abs(prev - frac) > SHARE_EPS) conflictingEqBeams.add(beam.id);
        }
      }
    }
    if (!anyShares) problems.push(`${eq.label} stands on ${deck.label}, which no beam carries, so its weight isn't in the load path`);
    if (anyCantilever) problems.push(`${eq.label} stands on ${deck.label} past its last beam; that beam takes all of its weight`);
    for (const beamId of conflictingEqBeams) {
      const w = work.get(beamId);
      if (w) {
        noteBeamConflict(
          beamId,
          `eq:${eq.id}:${beamId}`,
          `${w.beam.label}'s share of ${eq.label} on ${deck.label} changes across phases or separation groups or coincides with another carrier beam, so its combined load path isn't analyzed`,
        );
      }
    }
    for (const [beamId, fraction] of firstFraction) {
      if (!(fraction > 0) || conflictingEqBeams.has(beamId)) continue;
      const w = work.get(beamId);
      if (!w) continue;
      const eqBeamChain = extendChain(model, w.beam.id, eqDeckChain);
      if (!eqBeamChain) continue;
      const eqBeamChains = chainSetSingle(eqBeamChain);
      const o = onBeam(w.beam, eq.position);
      w.points.push({ from: eq.label, newtons: eq.weight * fraction, atM: Math.min(Math.max(o.station, 0), o.length) / 1000, loadCase: "equipment", chains: eqBeamChains, counted: true, liveIncomplete: false });
      w.loadCounted = true;
      w.chainNotes.push({ chains: eqBeamChains, counted: true, liveIncomplete: false });
    }
  }
  return { work, conflictedBeams };
}

/** A deck load over a strip's steps. One step the whole length of the beam is the beam's uniform load. */
function spread(w: BeamWork, loadCase: "dead" | "live", pressure: number, steps: readonly StripStep[], chains: ChainSet): void {
  const lengthMm = w.lengthM * 1000;
  for (const step of steps) {
    const fromM = step.fromMm / 1000;
    const toM = step.toMm / 1000;
    const newtons = (pressure * step.areaMm2) / 1e6;
    const whole = steps.length === 1 && step.fromMm <= 1 && step.toMm >= lengthMm - 1;
    if (!whole && toM > fromM) w.parts.push({ loadCase, nPerM: newtons / (toM - fromM), fromM, toM, chains });
    else if (loadCase === "dead") {
      const rate = newtons / w.lengthM;
      w.deadNPerM += rate;
      w.uniformChainLoads.push({ loadCase: "dead", nPerM: rate, chains });
    } else {
      const rate = newtons / w.lengthM;
      w.liveNPerM += rate;
      w.uniformChainLoads.push({ loadCase: "live", nPerM: rate, chains });
    }
  }
}

/** The load path of a model: every footing's, column's and beam's loads by case. */
interface BeamShare {
  readonly startSupport: MemberSupport | null;
  readonly endSupport: MemberSupport | null;
  readonly start: Vector;
  readonly end: Vector;
}

/** The members an end's reaction goes to, and how much of it each takes. */
const receivers = (support: MemberSupport | null): readonly ColumnShare[] => (!support ? [] : support.kind === "plate" ? support.columns : [{ id: support.id, share: 1 }]);

const partOf = (v: Vector, share: number): Vector => (share === 1 ? v : { dead: v.dead * share, live: v.live * share, equipment: v.equipment * share });

interface BeamSupportResolution {
  readonly support: MemberSupport | null;
  readonly reason: string | null;
  readonly viaChains?: ReadonlyMap<string, readonly SupportChain[]>;
}

/**
 * Spatial index of beams in plan, grouped by transverse/longitudinal reach so wide or rolled
 * beams are covered across their full section width while keeping longitudinal step expansion bounded.
 */
const MAX_BEAM_BUCKET_STEPS = 1024;
type SizedBeamRef = Pick<FrameBeam, "start" | "end"> & {
  readonly id: string;
  readonly widthMm?: number | null;
  readonly depthMm?: number | null;
  readonly verticalDepthMm?: number | null;
};
class BeamBucketGroup<T extends SizedBeamRef> {
  private readonly cells = new Map<string, T[]>();
  constructor(beams: readonly T[], private readonly cellMm: number) {
    for (const beam of beams) {
      const length = dist(beam.start, beam.end);
      const steps = Math.min(MAX_BEAM_BUCKET_STEPS, Math.max(1, Math.ceil(length / (cellMm / 2))));
      const seen = new Set<string>();
      for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        const x = beam.start.x + (beam.end.x - beam.start.x) * t;
        const y = beam.start.y + (beam.end.y - beam.start.y) * t;
        const key = this.key(x, y);
        if (seen.has(key)) continue;
        seen.add(key);
        const cell = this.cells.get(key);
        if (cell) cell.push(beam);
        else this.cells.set(key, [beam]);
      }
    }
  }
  private key(x: number, y: number): string {
    return `${Math.floor(x / this.cellMm)},${Math.floor(y / this.cellMm)}`;
  }
  nearInto(p: Vec2, out: Map<string, T>): void {
    const cx = Math.floor(p.x / this.cellMm);
    const cy = Math.floor(p.y / this.cellMm);
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (const beam of this.cells.get(`${cx + dx},${cy + dy}`) ?? []) out.set(beam.id, beam);
  }
}

class BeamBuckets<T extends SizedBeamRef> {
  private readonly groups: readonly BeamBucketGroup<T>[];
  constructor(beams: readonly T[], baseCellMm: number, elements?: Readonly<Record<string, BimElement>>) {
    const byCell = new Map<number, T[]>();
    for (const beam of beams) {
      const halfAcross = beamCrossSectionReachMm(elements as ModelState["elements"] | undefined, beam) + BEARING_SLACK_MM;
      const minForLength = dist(beam.start, beam.end) / (MAX_BEAM_BUCKET_STEPS / 2);
      const needed = Math.max(baseCellMm, halfAcross, Number.isFinite(minForLength) ? minForLength : baseCellMm);
      const cell = needed <= baseCellMm ? baseCellMm : baseCellMm * 2 ** Math.ceil(Math.log2(needed / baseCellMm));
      const list = byCell.get(cell);
      if (list) list.push(beam);
      else byCell.set(cell, [beam]);
    }
    this.groups = Array.from(byCell, ([cell, list]) => new BeamBucketGroup(list, cell));
  }
  near(p: Vec2): T[] {
    const out = new Map<string, T>();
    for (const g of this.groups) g.nearInto(p, out);
    return [...out.values()];
  }
}

function columnSupportCandidates<C extends FrameSupportColumn>(model: StructureModel, columns: Buckets<C>, beam: BeamBody, at: Vec2, z: number): C[] {
  return columns.near(at).filter((c) => columnBearingDistanceMm(c, beam.dropMm, at, z) !== null && sameStructureAs(model, beam.id, c.id));
}

function columnFaceSupportCandidates<C extends FrameSupportColumn>(model: StructureModel, columns: Buckets<C>, beam: BeamBody, end: "start" | "end"): C[] {
  const at = end === "start" ? beam.start : beam.end;
  return columns.near(at).filter((c) => columnFaceBearingDistanceMm(c, beam, end) !== null && sameStructureAs(model, beam.id, c.id));
}

function girderSupportOf(id: string, stationMm: number, projectedMm: number): MemberSupport {
  const station = fromCanonical("length", stationMm / 1000);
  const projectedStation = stationMm === projectedMm ? undefined : fromCanonical("length", projectedMm / 1000);
  return { kind: "girder", id, station, ...(projectedStation === undefined ? {} : { projectedStation }) };
}

/** Keep gravity's plan station. Measure the single 3D gap to its actual
 * seat, including any distance beyond the girder's end after clamping. */
function girderSeat(target: LinkedBeam, at: Vec2, z: number) {
  const projection = onBeam(target, at);
  const stationMm = Math.min(projection.length, Math.max(0, projection.station));
  const fraction = projection.length > 0 ? stationMm / projection.length : 0;
  const elevation = target.startZMm + (target.endZMm - target.startZMm) * fraction;
  const heightGap = Math.abs(z - elevation);
  const gap = len3({ x: projection.station - stationMm, y: projection.off, z: heightGap });
  return { stationMm, projectedMm: projection.station, gap, heightGap };
}

/** The support search shared by the gravity analysis and the warning on a wood seat. */
function columnPath<C extends FrameSupportColumn>(
  model: StructureModel, beam: BeamBody, end: "start" | "end", columns: Buckets<C>,
  beamsNear: (p: Vec2) => readonly BeamBody[], explicitId: string | null,
) {
  const at = end === "start" ? beam.start : beam.end;
  const z = end === "start" ? beam.startZMm : beam.endZMm;
  const contactColumns = columnSupportCandidates(model, columns, beam, at, z).filter((c) => !hasMemberInGap(model, beam, end, c, beamsNear));
  // A named girder is what carries the end, so the column under that girder is no rival to it.
  const [first] = contactColumns;
  const under = explicitId || (first && contactColumns.length === 1 && takesAlways(model, beam, z, at, first, beamsNear))
    ? null : columnsThrough(model, beam, end, beamsNear, columns, new Set(contactColumns.map((c) => c.id)));
  const directColumns = contactColumns.length > 0 || !under ? contactColumns : under.columns;
  return { under, directColumns, contactColumns };
}

/** A stud may touch the plate while several studs compete for its load. A stud right under
 * the end or a supported pair resolves the choice before a warning can be issued. */
export function conflictingPlateStuds(model: StructureModel, beam: BeamElement, end: "start" | "end"): readonly string[] {
  const body = placedBody(model.elements, beam);
  if (!body) return [];
  const { under, directColumns } = columnPath(model, body, end, supportColumns(model), beamBodiesNear(model.elements), null);
  const plate = under?.plate;
  if (directColumns.length !== 1 && plate?.columns === "ambiguous") return [...(plate.tied ?? [])].sort();
  if (plate?.columns && plate.columns !== "differs") return [];
  return directColumns.length > 1 ? directColumns.map((c) => c.id).sort() : [];
}

/**
 * The supports the load path picks for a beam end: a column or stud, the studs on both sides of it through a plate, or
 * a named girder. Empty when it picks none, for one because several could take the end. The analysis's own search, from
 * the beams near the end and not the whole frame, so a check can ask it for each end. It doesn't say that any load gets
 * there: girders that name each other in a loop have supports picked here and are then left out of the analysis.
 */
export function beamEndSupports(model: ModelState, beamId: string, end: "start" | "end"): readonly string[] {
  const { elements } = model;
  const placed = (id: string) => {
    const el = elements[id];
    return el?.kind === "beam" ? placedBody(elements, el) : null;
  };
  const beam = placed(beamId);
  if (!beam) return [];
  const { support } = beamSupportAt(model, beam, end, supportColumns(model), beamBodiesNear(elements), placed, model.settings.connectorToleranceMm);
  return support === null ? [] : support.kind === "plate" ? support.columns.map((c) => c.id) : [support.id];
}

function beamSupportAt<C extends FrameSupportColumn>(
  model: StructureModel,
  beam: LinkedBeam,
  end: "start" | "end",
  columns: Buckets<C>,
  beamsNear: (p: Vec2) => readonly LinkedBeam[],
  beamOf: (id: string) => LinkedBeam | null | undefined,
  toleranceMm: number,
): BeamSupportResolution {
  const at = end === "start" ? beam.start : beam.end;
  const z = end === "start" ? beam.startZMm : beam.endZMm;
  const explicitId = end === "start" ? beam.startSupportId : beam.endSupportId;
  const { under, directColumns, contactColumns } = columnPath(model, beam, end, columns, beamsNear, explicitId);
  const invalid = end === "start" ? beam.invalidStartSupport : beam.invalidEndSupport;
  if (invalid) {
    return { support: null, reason: `${beam.label}'s ${end} support reference isn't a member id` };
  }
  // One stud on each side of the end share it, even when both are near enough to take it alone.
  const shared = under?.plate?.columns ?? null;
  // One phase's stud or pair is given the whole end, so say when another phase has none, or has others.
  const openIn = (ids: readonly string[]): string | null => {
    // The support picked, not what it is given: a beam in a loop of girders is left out of the analysis later.
    const given = `but the only support taken is ${ids.map((id) => columns.near(at).find((c) => c.id === id)?.label ?? id).join(" and ")}`;
    const [phase, ...more] = under?.plate?.open ?? [];
    if (phase !== undefined) return `${beam.label}'s ${end} has no support the load path can read in ${phase}${more.length > 0 ? ` and ${more.length} more phase${more.length > 1 ? "s" : ""}` : ""}, ${given}`;
    const others = shared === "differs" || (shared !== null && shared !== "ambiguous" && !shared.some((c) => ids.includes(c.id)));
    return others ? `${beam.label}'s ${end} rests on different studs in different phases or separation groups, ${given}` : null;
  };
  if (under?.plate && directColumns.length !== 1) {
    if (shared === "ambiguous") return { support: null, reason: `${beam.label}'s ${end} has multiple equally near studs under the plate. Check for overlapping studs before sharing the load.` };
    if (shared && shared !== "differs") {
      const [one, other] = shared;
      const support: MemberSupport | null = one && !other ? { kind: "column", id: one.id } : { kind: "plate", id: under.plate.id, columns: shared };
      return { support, reason: openIn(shared.map((c) => c.id)), ...(under.plate.chains ? { viaChains: under.plate.chains } : {}) };
    }
  }
  if (directColumns.length > 1) return { support: null, reason: `${beam.label}'s ${end} is within bearing range of multiple columns (${directColumns.map((c) => c.label).join(", ")})` };
  if (explicitId) {
    const target = beamOf(explicitId);
    if (!target) return { support: null, reason: `${beam.label}'s ${end} support ${explicitId} isn't a placed structural beam or girder` };
    if (target.id === beam.id) return { support: null, reason: `${beam.label} cannot support its own ${end}` };
    if (!sameStructureAs(model, beam.id, target.id)) return { support: null, reason: `${beam.label}'s ${end} girder ${target.label} is in another structure or phase` };
    const ledge = ledgeSeat(target, beam, end);
    if (ledge) {
      if (directColumns.length > 0) return { support: null, reason: `${beam.label}'s ${end} names girder ${target.label} and also reaches column ${directColumns[0]?.label}; the support is ambiguous` };
      return { support: girderSupportOf(target.id, ledge.stationMm, ledge.projectedMm), reason: null };
    }
    if (target.levelId !== beam.levelId) return { support: null, reason: `${beam.label}'s ${end} girder ${target.label} is on a different level` };
    const { stationMm, projectedMm, gap, heightGap } = girderSeat(target, at, z);
    if (heightGap > toleranceMm) return { support: null, reason: `${beam.label}'s ${end} and girder ${target.label} differ in elevation by more than the model connector tolerance` };
    if (!(gap <= toleranceMm)) {
      return { support: null, reason: `${beam.label}'s ${end} does not meet the named girder ${target.label} within the model connector tolerance` };
    }
    if (directColumns.length > 0) return { support: null, reason: `${beam.label}'s ${end} names girder ${target.label} and also reaches column ${directColumns[0]?.label}; the support is ambiguous` };
    return { support: girderSupportOf(target.id, stationMm, projectedMm), reason: null };
  }
  const column = directColumns[0];
  if (directColumns.length === 1 && column) {
    const viaChains = contactColumns.length === 0 ? under?.chains : undefined;
    return { support: { kind: "column", id: column.id }, reason: openIn([column.id]), ...(viaChains ? { viaChains } : {}) };
  }
  if (shared) return { support: null, reason: `${beam.label}'s ${end} rests on a plate between different studs in different phases or separation groups, so its load isn't shared between them` };
  const ledgeMatches = beamsNear(at).flatMap((target) => {
    if (target.id === beam.id || target.ledges.length === 0 || !sameStructureAs(model, beam.id, target.id)) return [];
    const seat = ledgeSeat(target, beam, end);
    return seat ? [{ target, seat }] : [];
  });
  if (ledgeMatches.length > 1) {
    return { support: null, reason: `${beam.label}'s ${end} is within bearing range of multiple ledger beams (${ledgeMatches.map((m) => m.target.label).join(", ")})` };
  }
  const [ledgeMatch] = ledgeMatches;
  if (ledgeMatch) {
    return { support: girderSupportOf(ledgeMatch.target.id, ledgeMatch.seat.stationMm, ledgeMatch.seat.projectedMm), reason: null };
  }
  const faceColumns = columnFaceSupportCandidates(model, columns, beam, end).filter((c) => !hasMemberInGap(model, beam, end, c, beamsNear));
  if (faceColumns.length > 1) {
    return { support: null, reason: `${beam.label}'s ${end} is within bearing range of multiple columns (${faceColumns.map((c) => c.label).join(", ")})` };
  }
  const [faceColumn] = faceColumns;
  if (faceColumn) {
    return { support: { kind: "column", id: faceColumn.id }, reason: null };
  }
  const beamCrossings = beamsNear(at)
    .filter((target) => target.id !== beam.id && target.levelId === beam.levelId && sameStructureAs(model, beam.id, target.id))
    .filter((target) => girderSeat(target, at, z).gap <= toleranceMm);
  if (beamCrossings.length > 1) return { support: null, reason: `${beam.label}'s ${end} meets multiple beams (${beamCrossings.map((target) => target.label).join(", ")}) but has no explicit support reference` };
  const crossing = beamCrossings[0];
  if (crossing) return { support: null, reason: `${beam.label}'s ${end} meets ${crossing.label}, but a crossing alone is not support. Set struct.${end}_support to the girder id only if the connection is confirmed.` };
  return { support: null, reason: null };
}

function memberDependencyOrder(
  beams: readonly FrameBeam[],
  columns: readonly FrameColumn[],
  supports: ReadonlyMap<string, { readonly start: MemberSupport | null; readonly end: MemberSupport | null }>,
  bearsOn: ReadonlyMap<string, Bearing>,
): { readonly order: readonly string[]; readonly blocked: ReadonlySet<string> } {
  const allIds = [...beams.map((b) => b.id), ...columns.map((c) => c.id)];
  const nodeSet = new Set(allIds);
  const parentsOf = new Map<string, Set<string>>();
  const childrenOf = new Map<string, Set<string>>();
  const link = (child: string, parent: string) => {
    if (!nodeSet.has(parent)) return;
    let ps = parentsOf.get(child);
    if (!ps) parentsOf.set(child, (ps = new Set()));
    ps.add(parent);
    let cs = childrenOf.get(parent);
    if (!cs) childrenOf.set(parent, (cs = new Set()));
    cs.add(child);
  };
  for (const beam of beams) {
    const s = supports.get(beam.id);
    for (const r of [...receivers(s?.start ?? null), ...receivers(s?.end ?? null)]) link(beam.id, r.id);
  }
  for (const col of columns) {
    const on = bearsOn.get(col.id);
    if (on && (on.kind === "column" || on.kind === "beam")) link(col.id, on.id);
  }
  // Reverse Kahn from support sinks: every node whose support path reaches no cycle reduces to 0.
  // Nodes remaining > 0 are in a cycle or send load into one, while supports downstream of a cycle stay unblocked.
  const outRem = new Map(allIds.map((id) => [id, parentsOf.get(id)?.size ?? 0]));
  const sinks = allIds.filter((id) => outRem.get(id) === 0);
  for (const v of sinks) {
    for (const child of childrenOf.get(v) ?? []) {
      const next = (outRem.get(child) ?? 0) - 1;
      outRem.set(child, next);
      if (next === 0) sinks.push(child);
    }
  }
  const blocked = new Set(allIds.filter((id) => (outRem.get(id) ?? 0) > 0));
  // Forward Kahn over the unblocked DAG, from topmost carried members down to supports.
  const inRem = new Map<string, number>();
  for (const id of allIds) {
    if (blocked.has(id)) continue;
    let count = 0;
    for (const child of childrenOf.get(id) ?? []) if (!blocked.has(child)) count += 1;
    inRem.set(id, count);
  }
  const ready = allIds.filter((id) => !blocked.has(id) && inRem.get(id) === 0);
  const order: string[] = [];
  for (const u of ready) {
    order.push(u);
    for (const parent of parentsOf.get(u) ?? []) {
      if (blocked.has(parent)) continue;
      const next = (inRem.get(parent) ?? 0) - 1;
      inRem.set(parent, next);
      if (next === 0) ready.push(parent);
    }
  }
  return { order, blocked };
}

interface Built {
  readonly beams: readonly BeamLoadResult[];
  readonly network: NetworkAdapter<string, NetworkQuantities>;
  readonly bearsOn: ReadonlyMap<string, Bearing>;
  /** Columns, pedestals and footings that a counted load reaches. */
  readonly counted: ReadonlySet<string>;
  readonly unsupportedEnds: readonly { readonly beamId: string; readonly end: "start" | "end"; readonly load: Vector }[];
  readonly problems: readonly string[];
  /** The units the problems print lengths in. */
  readonly units: UnitSystem;
  /** Model connection tolerance used to resolve explicit beam/girder bearings. */
  readonly connectorToleranceMm: number;
}

const toQuantities = (v: Vector): NetworkQuantities => ({ [LOAD_KEYS.dead]: v.dead, [LOAD_KEYS.live]: v.live, [LOAD_KEYS.equipment]: v.equipment });
const fromQuantities = (q: NetworkQuantities | undefined): Vector => ({ dead: q?.[LOAD_KEYS.dead] ?? 0, live: q?.[LOAD_KEYS.live] ?? 0, equipment: q?.[LOAD_KEYS.equipment] ?? 0 });
const CASE_OF_KEY: ReadonlyMap<string, LoadCase> = new Map([
  [LOAD_KEYS.dead, "dead"],
  [LOAD_KEYS.live, "live"],
  [LOAD_KEYS.equipment, "equipment"],
]);

/** Compare member-provided properties once per frame. Different citations
 * alone do not change the section. Never merge values from two records. */
function warnOnConflictingSections(frame: Frame, problems: string[]): void {
  const names = new Map<string, { id: string; section: StatedWideFlangeSection }>();
  const warned = new Set<string>();
  const compare = ({ id, section }: FrameBeam | FrameColumn) => {
    if (!section || !("stated" in section)) return;
    const key = sectionKey(section.id);
    const previous = names.get(key);
    if (!previous) {
      names.set(key, { id, section });
      return;
    }
    if (previous.section === section || warned.has(key)) return;
    const fields = ["depth", "flangeWidth", "webThickness", "flangeThickness", "weight", "area", "ix", "sx"] as const;
    if (fields.some((field) => section[field] !== previous.section[field])) {
      warned.add(key);
      problems.push(`Section "${section.id}" has different properties on ${previous.id} and ${id}. Each member uses its own values. Check both sources or give these sections distinct names.`);
    }
  };
  frame.beams.forEach(compare);
  frame.columns.forEach(compare);
}

/**
 * The load path's network, every node an element: footings are roots,
 * columns their children (and a column on a column the lower one's child),
 * each beam a child of its supports. A beam's own quantities are only its
 * directly applied load by case; incoming beam-end reactions are separate
 * children. `across` hands each support that end's simple-span reaction,
 * case by case (a uniform load splits evenly, an off-centre point load
 * doesn't). Built once per frame read and pack set
 * (the live load reads the set).
 */
function build(model: ModelState): Built {
  const frame = frameOf(model);
  const set = activePackSet();
  let perSet = builtCache.get(frame);
  if (!perSet) {
    perSet = new WeakMap();
    builtCache.set(frame, perSet);
  }
  const units = unitSystemOf(model);
  const connectorToleranceMm = model.settings.connectorToleranceMm;
  const hit = perSet.get(set);
  if (hit && hit.units === units && hit.connectorToleranceMm === connectorToleranceMm) return hit;
  const problems: string[] = [];
  warnOnConflictingSections(frame, problems);
  for (const id of frame.unplaced) problems.push(`${id} has no placement with a level, so the Structural pack can't place it in the load path`);
  const columnBuckets = columnBucketsOf(frame);
  const beamBuckets = new BeamBuckets(frame.beams, 2000, model.elements);
  const beamById = new Map(frame.beams.map((beam) => [beam.id, beam]));
  const beamsNear = (p: Vec2) => beamBuckets.near(p);
  const beamOf = (id: string) => beamById.get(id);
  // Explicit beam-to-girder support references use the same project connector
  // tolerance as other model connection checks.
  const toleranceMm = connectorToleranceMm;
  const supports = new Map<string, { readonly start: MemberSupport | null; readonly end: MemberSupport | null; readonly startVia?: ReadonlyMap<string, readonly SupportChain[]>; readonly endVia?: ReadonlyMap<string, readonly SupportChain[]> }>();
  for (const beam of frame.beams) {
    const start = beamSupportAt(model, beam, "start", columnBuckets, beamsNear, beamOf, toleranceMm);
    const end = beamSupportAt(model, beam, "end", columnBuckets, beamsNear, beamOf, toleranceMm);
    if (start.reason) problems.push(start.reason);
    if (end.reason) problems.push(end.reason);
    supports.set(beam.id, {
      start: start.support,
      end: end.support,
      ...(start.viaChains ? { startVia: start.viaChains } : {}),
      ...(end.viaChains ? { endVia: end.viaChains } : {}),
    });
  }
  const columnById = new Map(frame.columns.map((col) => [col.id, col]));
  const { bearings: rawBearsOn, ambiguous: ambiguousColumnBeams, ambiguousColumns, unmeasured: unmeasuredColumnBeams, overhanging: overhangingColumnBeams } = resolveColumnBearings(frame, set, model, beamBuckets);
  for (const [colId, matches] of ambiguousColumns) {
    const col = columnById.get(colId);
    problems.push(`${col?.label ?? colId} stands on multiple columns (${matches.map((c) => c.label).join(", ")}), so its load isn't transferred`);
  }
  for (const [colId, matches] of ambiguousColumnBeams) {
    const col = columnById.get(colId);
    problems.push(`${col?.label ?? colId} stands on multiple beams (${matches.map((b) => b.label).join(", ")}), so its load isn't transferred`);
  }
  for (const [colId, beam] of overhangingColumnBeams) {
    const col = columnById.get(colId);
    problems.push(`${col?.label ?? colId} bears on ${beam.label} beyond its supported centreline span, so simple-span load transfer is withheld`);
  }
  for (const [colId, matches] of unmeasuredColumnBeams) {
    const col = columnById.get(colId);
    const carried = rawBearsOn.get(colId);
    const names = matches.map((b) => b.label).join(", ");
    problems.push(
      carried?.kind === "beam"
        ? `${col?.label ?? colId} also touches ${names}, which states no section or cross-section dimensions and was ignored in favour of ${beamById.get(carried.id)?.label ?? carried.id}`
        : `${col?.label ?? colId} stands on ${names}, which states no section or cross-section dimensions, so its load isn't transferred`,
    );
  }
  const dependencies = memberDependencyOrder(frame.beams, frame.columns, supports, rawBearsOn);
  for (const id of dependencies.blocked) {
    const beam = beamById.get(id);
    if (beam) {
      problems.push(`${beam.label} is not analyzed or transferred because its beam-support dependencies contain a circular load path`);
      continue;
    }
    const col = columnById.get(id);
    problems.push(`${col?.label ?? id} is not transferred because its support dependencies contain a circular load path`);
  }
  const bearsOn = new Map<string, Bearing>();
  for (const [id, on] of rawBearsOn) bearsOn.set(id, dependencies.blocked.has(id) ? null : on);
  const { work, conflictedBeams } = readBeams(model, frame, problems, units);
  const conflictedMembers = new Set<string>(conflictedBeams);
  const footingIncomingChains = new Map<string, ChainSet[]>();
  const addFootingIncomingChain = (footingId: string, chains: ChainSet): void => {
    let list = footingIncomingChains.get(footingId);
    if (!list) {
      list = [];
      footingIncomingChains.set(footingId, list);
    }
    list.push(chains);
  };

  const own = new Map<string, NetworkQuantities>();
  const shares = new Map<string, BeamShare>();
  const colAcross = new Map<string, Map<string, { readonly passed: Vector; readonly whole: Vector }>>();
  const setAcross = (child: string, parent: string, share: { readonly passed: Vector; readonly whole: Vector }) => {
    let byParent = colAcross.get(child);
    if (!byParent) {
      byParent = new Map();
      colAcross.set(child, byParent);
    }
    byParent.set(parent, share);
  };
  const getAcross = (child: string, parent: string) => colAcross.get(child)?.get(parent);
  const children = new Map<string, string[]>();
  const addChild = (parent: string, child: string) => {
    const list = children.get(parent);
    if (list) list.push(child);
    else children.set(parent, [child]);
  };
  const roots: string[] = [];
  const beams: BeamLoadResult[] = [];
  const analyzedBeams = new Map<string, { readonly startSupport: MemberSupport | null; readonly endSupport: MemberSupport | null; readonly start: Vector; readonly end: Vector }>();
  const pedestalOn = pedestalFootings(frame.footings, model);
  const footingIdx = footingBuckets(frame.footings);
  const counted = new Set<string>();
  interface ChainLoad {
    readonly chains: ChainSet;
    load: Vector;
    counted: boolean;
    liveIncomplete: boolean;
  }
  const colChains = new Map<string, Map<string, ChainLoad>>();
  const addColChain = (colId: string, chains: ChainSet, load: Vector, isCounted: boolean, isLiveIncomplete: boolean) => {
    let entries = colChains.get(colId);
    if (!entries) {
      entries = new Map<string, ChainLoad>();
      colChains.set(colId, entries);
    }
    const existing = entries.get(chains.key);
    if (existing) {
      existing.load = addVectors(existing.load, load);
      existing.counted ||= isCounted;
      existing.liveIncomplete ||= isLiveIncomplete;
    } else {
      entries.set(chains.key, { chains, load, counted: isCounted, liveIncomplete: isLiveIncomplete });
    }
  };
  const unsupportedEnds: { beamId: string; end: "start" | "end"; load: Vector }[] = [];
  const pedestalWhole = new Map<string, Vector>();
  const pedestalPadPassed = new Map<string, Map<string, Vector>>();
  const pedestalPads = new Map<string, Set<string>>();
  const hasForce = (v: Vector): boolean => v.dead !== 0 || v.live !== 0 || v.equipment !== 0;
  const targetLabelOf = (id: string): string => beamById.get(id)?.label ?? columnById.get(id)?.label ?? footingIdx.byId.get(id)?.label ?? id;
  const notedFiltered = new Set<string>();
  const noteFilteredTransfer = (key: string, message: string): void => {
    if (notedFiltered.has(key)) return;
    notedFiltered.add(key);
    problems.push(message);
  };

  for (const memberId of dependencies.order) {
    const col = columnById.get(memberId);
    if (col) {
      const heightM = Math.max(0, col.topZMm - col.baseZMm) / 1000;
      const ownDead = (col.section?.weight ?? 0) * heightM;
      const ownChain = extendChain(model, col.id);
      if (ownChain) addColChain(col.id, chainSetSingle(ownChain), { ...ZERO, dead: ownDead }, col.section !== null, false);
      const entries = [...(colChains.get(col.id)?.values() ?? [])];
      const nonZeroColSets = entries.filter((e) => hasForce(e.load)).map((e) => e.chains);
      if (ownChain && nonZeroColSets.length > 1 && !chainSetsShareState(model, ownChain, nonZeroColSets)) {
        conflictedMembers.add(col.id);
        counted.delete(col.id);
        bearsOn.set(col.id, null);
        problems.push(`${col.label} receives loads from mutually exclusive phases or separation groups, so its combined load isn't totalled or transferred`);
        continue;
      }
      const wholeVec = entries.reduce((sum, e) => addVectors(sum, e.load), ZERO);
      const anyCounted = col.section !== null || entries.some((e) => e.counted);
      if (anyCounted) counted.add(col.id);
      const on = bearsOn.get(col.id) ?? null;
      if (on?.kind === "pedestal") {
        const ped = footingIdx.byId.get(on.id);
        const resolvedPadId = (ped && pedestalPadForColumn(footingIdx, ped, col.id, model)?.id) ?? pedestalOn.get(on.id);
        if (resolvedPadId) {
          let setForPed = pedestalPads.get(on.id);
          if (!setForPed) pedestalPads.set(on.id, (setForPed = new Set<string>()));
          setForPed.add(resolvedPadId);
        }
      }
      if (on?.kind === "column") {
        let passedVec = ZERO;
        for (const entry of entries) {
          const next = extendChainSet(model, on.id, entry.chains);
          if (!next) {
            if (hasForce(entry.load)) noteFilteredTransfer(`col:${col.id}->${on.id}`, `${col.label} carries load from another phase or separation group that does not transfer to ${targetLabelOf(on.id)}`);
            continue;
          }
          passedVec = addVectors(passedVec, entry.load);
          addColChain(on.id, next, entry.load, entry.counted, entry.liveIncomplete);
        }
        setAcross(col.id, on.id, { passed: passedVec, whole: wholeVec });
      } else if (on?.kind === "beam") {
        const target = work.get(on.id);
        let passedVec = ZERO;
        const grouped = new Map<string, { chains: ChainSet; load: Vector; counted: boolean; liveIncomplete: boolean }>();
        for (const entry of entries) {
          const next = extendChainSet(model, on.id, entry.chains);
          if (!next) {
            if (hasForce(entry.load)) noteFilteredTransfer(`col:${col.id}->${on.id}`, `${col.label} carries load from another phase or separation group that does not transfer to ${targetLabelOf(on.id)}`);
            continue;
          }
          passedVec = addVectors(passedVec, entry.load);
          const g = grouped.get(next.key);
          if (g) {
            g.load = addVectors(g.load, entry.load);
            g.counted ||= entry.counted;
            g.liveIncomplete ||= entry.liveIncomplete;
          } else {
            grouped.set(next.key, { chains: next, load: entry.load, counted: entry.counted, liveIncomplete: entry.liveIncomplete });
          }
        }
        setAcross(col.id, on.id, { passed: passedVec, whole: wholeVec });
        if (target) {
          for (const g of grouped.values()) {
            if (g.counted) target.loadCounted = true;
            if (g.liveIncomplete) target.liveIncomplete = true;
            if (g.counted || g.liveIncomplete) {
              target.chainNotes.push({ chains: g.chains, counted: g.counted, liveIncomplete: g.liveIncomplete });
            }
            for (const loadCase of LOAD_CASES) {
              const newtons = g.load[loadCase];
              if (newtons === 0) continue;
              target.points.push({
                from: `${col.label} reaction`,
                newtons,
                atM: to(on.station, "m"),
                loadCase,
                sourceMemberId: col.id,
                chains: g.chains,
                counted: g.counted,
                liveIncomplete: g.liveIncomplete,
              });
            }
          }
        }
      } else if (on && anyCounted) {
        let passedVec = ZERO;
        let passedCounted = false;
        const ped = on.kind === "pedestal" ? footingIdx.byId.get(on.id) : undefined;
        const padId = on.kind === "pedestal" ? ((ped && pedestalPadForColumn(footingIdx, ped, col.id, model)?.id) ?? pedestalOn.get(on.id)) : undefined;
        let padPassedVec = ZERO;
        let padPassedCounted = false;
        for (const entry of entries) {
          const next = extendChainSet(model, on.id, entry.chains);
          if (!next) {
            if (hasForce(entry.load)) noteFilteredTransfer(`col:${col.id}->${on.id}`, `${col.label} carries load from another phase or separation group that does not transfer to ${targetLabelOf(on.id)}`);
            continue;
          }
          passedVec = addVectors(passedVec, entry.load);
          passedCounted ||= entry.counted;
          if (hasForce(entry.load)) addFootingIncomingChain(on.id, next);
          if (padId) {
            const toPad = extendChainSet(model, padId, next);
            if (toPad) {
              padPassedVec = addVectors(padPassedVec, entry.load);
              padPassedCounted ||= entry.counted;
              if (hasForce(entry.load)) addFootingIncomingChain(padId, toPad);
            } else if (hasForce(entry.load)) {
              noteFilteredTransfer(`col:${col.id}->${padId}`, `${col.label} carries load from another phase or separation group that does not transfer to ${targetLabelOf(padId)}`);
            }
          }
        }
        setAcross(col.id, on.id, { passed: passedVec, whole: wholeVec });
        if (passedCounted) {
          counted.add(on.id);
          if (padId) {
            pedestalWhole.set(on.id, addVectors(pedestalWhole.get(on.id) ?? ZERO, passedVec));
            let byPad = pedestalPadPassed.get(on.id);
            if (!byPad) pedestalPadPassed.set(on.id, (byPad = new Map<string, Vector>()));
            byPad.set(padId, addVectors(byPad.get(padId) ?? ZERO, padPassedVec));
            if (padPassedCounted) counted.add(padId);
          }
        }
      }
      continue;
    }
    const beam = beamById.get(memberId);
    if (!beam || conflictedMembers.has(beam.id)) continue;
    const w = work.get(beam.id);
    if (!w) continue;
    const preBeamChain = extendChain(model, w.beam.id);
    const preBeamChains = preBeamChain ? chainSetSingle(preBeamChain) : null;
    if (preBeamChain && preBeamChains) {
      const activeSets: ChainSet[] = [];
      if ((w.beam.section?.weight ?? 0) > 0) activeSets.push(preBeamChains);
      for (const u of w.uniformChainLoads) {
        if (u.nPerM !== 0) activeSets.push(u.chains);
      }
      for (const q of w.parts) {
        if (q.nPerM * (q.toM - q.fromM) !== 0) activeSets.push(q.chains ?? preBeamChains);
      }
      for (const p of w.points) {
        if (p.newtons !== 0) activeSets.push(p.chains ?? preBeamChains);
      }
      if (activeSets.length > 1 && !chainSetsShareState(model, preBeamChain, activeSets)) {
        conflictedMembers.add(w.beam.id);
        problems.push(`${w.beam.label} receives loads from mutually exclusive phases or separation groups, so its combined load path isn't analyzed`);
        continue;
      }
    }
    const span = fromCanonical("length", w.lengthM);
    const point = (c: LoadCase): PointLoad[] => w.points.filter((p) => p.loadCase === c).map((p) => ({ load: fromCanonical("force", p.newtons), at: fromCanonical("length", p.atM), label: p.from }));
    const uniform = (c: LoadCase) => fromCanonical("line_load", c === "dead" ? w.deadNPerM : c === "live" ? w.liveNPerM : 0);
    const asPartial = (p: BeamWork["parts"][number]) => ({ load: fromCanonical("line_load", p.nPerM), from: fromCanonical("length", p.fromM), to: fromCanonical("length", p.toM) });
    const partial = (c: LoadCase) => w.parts.filter((p) => p.loadCase === c).map(asPartial);
    const partNewtons = (c: LoadCase) => w.parts.filter((p) => p.loadCase === c).reduce((sum, p) => sum + p.nPerM * (p.toM - p.fromM), 0);
    let start = ZERO;
    let end = ZERO;
    let live: ReturnType<typeof simpleBeam> | undefined;
    let diagram: ReturnType<typeof simpleBeamWithShear>;
    try {
      if (w.beam.invalidElasticModulus) {
        const message = "the explicitly supplied modulus of elasticity (E) must be a finite number greater than zero";
        problems.push(`${w.beam.label}: deflection omitted: ${message}`);
      }
      let stiffness: { readonly elasticModulus: Quantity<"stress">; readonly momentOfInertia: Quantity<"second_moment_of_area"> } | undefined;
      if (w.beam.elasticModulus !== null && w.beam.section !== null) {
        const E = w.beam.elasticModulus;
        const I = w.beam.section.ix;
        if (I === null) {
          problems.push(`${w.beam.label}: deflection omitted: section "${w.beam.sectionName}" was given without its moment of inertia. Add its published ix to the section's dimensions`);
        } else if (!(Number.isFinite(E) && E > 0)) {
          const message = "The modulus of elasticity (E) must be a finite number greater than zero";
          console.error("[struct.load_path] deflection omitted", { beamId: w.beam.id, message });
          problems.push(`${w.beam.label}: deflection omitted: ${message}`);
        } else if (!(Number.isFinite(E * I) && E * I > 0)) {
          const message = "The flexural rigidity (E·I) must be finite and greater than zero";
          console.error("[struct.load_path] deflection omitted", { beamId: w.beam.id, message });
          problems.push(`${w.beam.label}: deflection omitted: ${message}`);
        } else {
          stiffness = { elasticModulus: E, momentOfInertia: I };
        }
      } else if (w.beam.deflectionRequested && w.beam.elasticModulus === null && !w.beam.invalidElasticModulus) {
        // The beam states a deflection limit, so omitting its deflection is a loss, not a choice. E is never defaulted: 29,000 ksi
        // for A992 is the engineer's choice, not a catalogue fact. A bad E is reported above; a missing section or Ix, where that
        // is read. A beam that states no limit and no E stays quiet: deflection is opt-in.
        problems.push(`${w.beam.label}: deflection omitted: no modulus of elasticity (E) is set, and the beam states a deflection limit. Give the beam or its type struct.elastic_modulus (ksi); none is assumed`);
      }
      for (const c of LOAD_CASES) {
        let r: ReturnType<typeof simpleBeam>;
        const base = { span, uniform: uniform(c), partialLoads: partial(c), pointLoads: point(c) };
        if (c === "live" && stiffness && !w.liveIncomplete) {
          try {
            r = simpleBeam({ ...base, ...stiffness });
            live = r;
          } catch (err) {
            if (!(err instanceof SimpleBeamInputError)) throw err;
            r = simpleBeam(base);
            live = r;
            console.error("[struct.load_path] live deflection omitted", { beamId: w.beam.id, message: err.message });
            problems.push(`${w.beam.label}: live-load deflection omitted: ${err.message}`);
          }
        } else {
          r = simpleBeam(base);
          if (c === "live") live = r;
        }
        start = addVectors(start, vectorOf(c, r.startReaction));
        end = addVectors(end, vectorOf(c, r.endReaction));
      }
      const totalInput = { span, uniform: fromCanonical("line_load", w.deadNPerM + w.liveNPerM), partialLoads: w.parts.map(asPartial), pointLoads: w.points.map((p) => ({ load: fromCanonical("force", p.newtons), at: fromCanonical("length", p.atM), label: p.from })) };
      if (stiffness) {
        try {
          diagram = simpleBeamWithShear({ ...totalInput, ...stiffness });
        } catch (err) {
          if (!(err instanceof SimpleBeamInputError)) throw err;
          diagram = simpleBeamWithShear(totalInput);
          console.error("[struct.load_path] total deflection omitted", { beamId: w.beam.id, message: err.message });
          problems.push(`${w.beam.label}: total-load deflection omitted: ${err.message}`);
        }
      } else {
        diagram = simpleBeamWithShear(totalInput);
      }
    } catch (err) {
      if (!(err instanceof SimpleBeamInputError)) throw err;
      console.error("[struct.load_path] beam skipped", { beamId: w.beam.id, message: err.message });
      problems.push(`${w.beam.label}: ${err.message}`);
      continue;
    }
    const { result: all, maxShear } = diagram;
    const endSupports = supports.get(w.beam.id) ?? { start: null, end: null };
    const startSupport = endSupports.start;
    const endSupport = endSupports.end;
    const directPoints = w.points.filter((p) => p.sourceMemberId === undefined);
    const direct: Vector = {
      dead: w.deadNPerM * w.lengthM + partNewtons("dead") + directPoints.filter((p) => p.loadCase === "dead").reduce((sum, p) => sum + p.newtons, 0),
      live: w.liveNPerM * w.lengthM + partNewtons("live") + directPoints.filter((p) => p.loadCase === "live").reduce((sum, p) => sum + p.newtons, 0),
      equipment: directPoints.filter((p) => p.loadCase === "equipment").reduce((sum, p) => sum + p.newtons, 0),
    };
    // Incoming reactions are separate network children. Store only loads
    // applied directly to this beam or they would be counted twice.
    own.set(w.beam.id, toQuantities(direct));
    analyzedBeams.set(w.beam.id, { startSupport, endSupport, start, end });
    beams.push({
      id: w.beam.id,
      label: w.beam.label,
      span,
      uniformDead: fromCanonical("line_load", w.deadNPerM + partNewtons("dead") / w.lengthM),
      uniformLive: fromCanonical("line_load", w.liveNPerM + partNewtons("live") / w.lengthM),
      partialLoads: w.parts.map((p) => ({ loadCase: p.loadCase, ...asPartial(p) })),
      loadCounted: w.loadCounted,
      // A beam with no counted load gives no deflection to anyone (`loadCounted`).
      deflectionInputStatus: w.loadCounted ? deflectionInputStatus(all.maxDeflection !== undefined, !w.liveIncomplete && live?.maxDeflection !== undefined, w.liveIncomplete) : "Unavailable",
      pointLoads: w.points.map((p) => ({ from: p.from, load: fromCanonical("force", p.newtons), at: fromCanonical("length", p.atM), loadCase: p.loadCase, ...(p.sourceMemberId ? { sourceMemberId: p.sourceMemberId } : {}), ...(p.sourceEnd ? { sourceEnd: p.sourceEnd } : {}) })),
      startSupport,
      endSupport,
      startColumnId: startSupport?.kind === "column" ? startSupport.id : null,
      endColumnId: endSupport?.kind === "column" ? endSupport.id : null,
      startReaction: loads(start),
      endReaction: loads(end),
      maxMoment: all.maxMoment,
      maxMomentAt: all.maxMomentAt,
      maxShear,
      ...(all.maxDeflection !== undefined && all.maxDeflectionAt !== undefined
        ? { maxDeflection: all.maxDeflection, maxDeflectionAt: all.maxDeflectionAt }
        : {}),
      ...(live?.maxDeflection !== undefined && live.maxDeflectionAt !== undefined
        ? { maxLiveDeflection: live.maxDeflection, maxLiveDeflectionAt: live.maxDeflectionAt }
        : {}),
    });
    // A receiving girder or column is processed after its supported beams. Keep every end
    // reaction as a separate point action with its case and source provenance, preserving support-chain lifetimes/groups.
    const baseBeamChain = extendChain(model, w.beam.id);
    const baseBeamChains = baseBeamChain ? chainSetSingle(baseBeamChain) : null;
    const hasRestrictedPointChains = baseBeamChains !== null && (
      w.uniformChainLoads.some((u) => u.chains.key !== baseBeamChains.key)
      || w.parts.some((q) => q.chains !== undefined && q.chains.key !== baseBeamChains.key)
      || w.points.some((p) => p.chains !== undefined && p.chains.key !== baseBeamChains.key)
      || w.chainNotes.some((n) => n.chains.key !== baseBeamChains.key)
    );
    const endChainReactions = (endName: "start" | "end", fullReaction: Vector): readonly { readonly chains: ChainSet; readonly load: Vector; readonly counted: boolean; readonly liveIncomplete: boolean }[] => {
      if (!baseBeamChains) return [];
      if (!hasRestrictedPointChains) return [{ chains: baseBeamChains, load: fullReaction, counted: w.loadCounted, liveIncomplete: w.liveIncomplete }];
      const byChain = new Map<string, { chains: ChainSet; load: Vector; counted: boolean; liveIncomplete: boolean }>();
      const put = (ch: ChainSet, c: LoadCase, n: number, isCounted: boolean, isLiveInc: boolean) => {
        const cur = byChain.get(ch.key);
        if (cur) {
          if (n !== 0) cur.load = addVectors(cur.load, vectorOf(c, n));
          cur.counted ||= isCounted;
          cur.liveIncomplete ||= isLiveInc;
        } else if (n !== 0 || isCounted || isLiveInc) {
          byChain.set(ch.key, { chains: ch, load: n === 0 ? ZERO : vectorOf(c, n), counted: isCounted, liveIncomplete: isLiveInc });
        }
      };
      const L = w.lengthM;
      const ownDeadNPerM = w.beam.section?.weight ?? 0;
      if (w.beam.section !== null) put(baseBeamChains, "dead", (ownDeadNPerM * L) / 2, true, false);
      for (const u of w.uniformChainLoads) {
        if (u.nPerM !== 0) put(u.chains, u.loadCase, (u.nPerM * L) / 2, true, false);
      }
      for (const q of w.parts) {
        const tot = q.nPerM * (q.toM - q.fromM);
        const centre = (q.fromM + q.toM) / 2;
        put(q.chains ?? baseBeamChains, q.loadCase, endName === "start" ? (tot * (L - centre)) / L : (tot * centre) / L, true, false);
      }
      for (const p of w.points) {
        const ch = p.chains ?? baseBeamChains;
        put(ch, p.loadCase, endName === "start" ? (p.newtons * (L - p.atM)) / L : (p.newtons * p.atM) / L, p.counted ?? true, p.liveIncomplete ?? false);
      }
      for (const note of w.chainNotes) {
        put(note.chains, "dead", 0, note.counted, note.liveIncomplete);
      }
      if (byChain.size === 0) return [{ chains: baseBeamChains, load: ZERO, counted: w.beam.section !== null, liveIncomplete: false }];
      return [...byChain.values()];
    };
    const beamTransferShares = new Map<string, Vector>();
    for (const [endName, support, reaction] of [["start", startSupport, start], ["end", endSupport, end]] as const) {
      const chainParts = endChainReactions(endName, reaction);
      if (support && support.kind !== "girder") {
        const viaMap = endName === "start" ? endSupports.startVia : endSupports.endVia;
        for (const { id: colId, share } of receivers(support)) {
          let passed = ZERO;
          const viaList = viaMap?.get(colId);
          for (const cp of chainParts) {
            const part = partOf(cp.load, share);
            const next = viaList ? mergeChainSetWithVia(model, cp.chains, viaList) : extendChainSet(model, colId, cp.chains);
            if (!next) {
              if (hasForce(part)) noteFilteredTransfer(`beam:${w.beam.id}:${endName}->${colId}`, `${w.beam.label}'s ${endName} carries load from another phase or separation group that does not transfer to ${targetLabelOf(colId)}`);
              continue;
            }
            passed = addVectors(passed, part);
            addColChain(colId, next, part, cp.counted, cp.liveIncomplete);
          }
          beamTransferShares.set(colId, addVectors(beamTransferShares.get(colId) ?? ZERO, passed));
        }
      }
      if (support?.kind !== "girder") continue;
      const target = work.get(support.id);
      if (!target) continue;
      let passed = ZERO;
      for (const cp of chainParts) {
        const next = extendChainSet(model, support.id, cp.chains);
        if (!next) {
          if (hasForce(cp.load)) noteFilteredTransfer(`beam:${w.beam.id}:${endName}->${support.id}`, `${w.beam.label}'s ${endName} carries load from another phase or separation group that does not transfer to ${targetLabelOf(support.id)}`);
          continue;
        }
        passed = addVectors(passed, cp.load);
        if (cp.counted) target.loadCounted = true;
        if (cp.liveIncomplete) target.liveIncomplete = true;
        if (cp.counted || cp.liveIncomplete) {
          target.chainNotes.push({ chains: next, counted: cp.counted, liveIncomplete: cp.liveIncomplete });
        }
        for (const loadCase of LOAD_CASES) {
          const newtons = cp.load[loadCase];
          if (newtons === 0) continue;
          target.points.push({
            from: `${w.beam.label} ${endName} reaction`,
            newtons,
            atM: to(support.station, "m"),
            loadCase,
            sourceMemberId: w.beam.id,
            sourceEnd: endName,
            chains: next,
            counted: cp.counted,
            liveIncomplete: cp.liveIncomplete,
          });
        }
      }
      beamTransferShares.set(support.id, addVectors(beamTransferShares.get(support.id) ?? ZERO, passed));
    }
    if (hasRestrictedPointChains) {
      const whole = addVectors(start, end);
      for (const [parentId, passed] of beamTransferShares) {
        setAcross(w.beam.id, parentId, { passed, whole });
      }
    }
  }

  for (const f of frame.footings) {
    const incoming = footingIncomingChains.get(f.id);
    if (!incoming || incoming.length <= 1) continue;
    const fChain = extendChain(model, f.id);
    if (fChain && !chainSetsShareState(model, fChain, incoming)) {
      conflictedMembers.add(f.id);
      counted.delete(f.id);
      if (f.pedestal) {
        for (const pId of pedestalPads.get(f.id) ?? []) {
          conflictedMembers.add(pId);
          counted.delete(pId);
        }
      }
      problems.push(`${f.label} receives loads from mutually exclusive phases or separation groups, so its combined reaction isn't totalled`);
    }
  }

  // Finalize beam network edges and published support records after knowing which girders were actually analyzed,
  // promoting any beam whose only girder support was skipped so counted loads are never orphaned.
  const isLiveParent = (id: string): boolean => !conflictedMembers.has(id) && ((!beamById.has(id) && !dependencies.blocked.has(id)) || analyzedBeams.has(id));
  for (const [i, b] of beams.entries()) {
    const rec = analyzedBeams.get(b.id);
    if (!rec) continue;
    const liveStart = rec.startSupport && receivers(rec.startSupport).every((r) => isLiveParent(r.id)) ? rec.startSupport : null;
    const liveEnd = rec.endSupport && receivers(rec.endSupport).every((r) => isLiveParent(r.id)) ? rec.endSupport : null;
    if (liveStart !== b.startSupport || liveEnd !== b.endSupport) {
      beams[i] = {
        ...b,
        startSupport: liveStart,
        endSupport: liveEnd,
        startColumnId: liveStart?.kind === "column" ? liveStart.id : null,
        endColumnId: liveEnd?.kind === "column" ? liveEnd.id : null,
      };
    }
    if (!liveStart) unsupportedEnds.push({ beamId: b.id, end: "start", load: rec.start });
    if (!liveEnd) unsupportedEnds.push({ beamId: b.id, end: "end", load: rec.end });
    shares.set(b.id, { startSupport: liveStart, endSupport: liveEnd, start: rec.start, end: rec.end });
    const parents = new Set([...receivers(liveStart), ...receivers(liveEnd)].map((r) => r.id));
    if (parents.size > 0) {
      for (const pid of parents) addChild(pid, b.id);
    } else {
      roots.push(b.id);
    }
  }

  for (const c of frame.columns) {
    const heightM = Math.max(0, c.topZMm - c.baseZMm) / 1000;
    if (!c.section) problems.push(`${c.label}'s section "${c.sectionName}" isn't in the catalogue, so its own weight isn't counted`);
    else if (dependencies.blocked.has(c.id)) counted.add(c.id);
    if (conflictedMembers.has(c.id)) {
      own.set(c.id, toQuantities(ZERO));
      bearsOn.set(c.id, null);
      roots.push(c.id);
      continue;
    }
    own.set(c.id, toQuantities({ ...ZERO, dead: (c.section?.weight ?? 0) * heightM }));
    let on = bearsOn.get(c.id) ?? null;
    if (
      on && (
        conflictedMembers.has(on.id)
        || (on.kind === "beam" && !analyzedBeams.has(on.id))
        || (on.kind === "pedestal" && [...(pedestalPads.get(on.id) ?? [])].some((pId) => conflictedMembers.has(pId)))
      )
    ) {
      bearsOn.set(c.id, null);
      on = null;
    }
    if (on) addChild(on.id, c.id);
    else roots.push(c.id);
  }
  // Each loaded pedestal passes its phase-compatible column reactions to its resolved foundation pad(s).
  const linkedPedestals = new Set<string>();
  for (const [pedestalId, fallbackPadId] of pedestalOn) {
    if (!pedestalPads.has(pedestalId)) pedestalPads.set(pedestalId, new Set([fallbackPadId]));
  }
  for (const [pedestalId, padIds] of pedestalPads) {
    if (!children.has(pedestalId) || conflictedMembers.has(pedestalId)) continue;
    const whole = pedestalWhole.get(pedestalId);
    const byPad = pedestalPadPassed.get(pedestalId);
    for (const footingId of padIds) {
      if (conflictedMembers.has(footingId)) continue;
      if (whole) setAcross(pedestalId, footingId, { passed: byPad?.get(footingId) ?? ZERO, whole });
      addChild(footingId, pedestalId);
      linkedPedestals.add(pedestalId);
    }
  }
  roots.unshift(...frame.footings.filter((f) => children.has(f.id) && !linkedPedestals.has(f.id)).map((f) => f.id));

  const network: NetworkAdapter<string, NetworkQuantities> = {
    roots: () => roots,
    children: (n) => children.get(n) ?? [],
    ownQuantities: (n) => own.get(n),
    across: (child, parent, total) => {
      const ca = getAcross(child, parent);
      if (ca) {
        if (ca.passed.dead === ca.whole.dead && ca.passed.live === ca.whole.live && ca.passed.equipment === ca.whole.equipment) {
          return total;
        }
        const out: Record<string, number> = {};
        for (const [key, v] of Object.entries(total)) {
          const c = CASE_OF_KEY.get(key);
          out[key] = c === undefined ? v : ca.whole[c] === 0 ? 0 : (v * ca.passed[c]) / ca.whole[c];
        }
        return out;
      }
      const sh = shares.get(child);
      if (!sh) return total;
      const from = [[sh.startSupport, sh.start], [sh.endSupport, sh.end]] as const;
      const parts = from.flatMap(([support, reaction]) => receivers(support).filter((r) => r.id === parent).map((r) => ({ reaction, share: r.share })));
      // Both ends whole on one member: it takes everything, with no rounding.
      if (parts.length === 0 || (parts.length === 2 && parts.every((p) => p.share === 1))) return total;
      const part = parts.reduce((sum, p) => addVectors(sum, partOf(p.reaction, p.share)), ZERO);
      const whole = addVectors(sh.start, sh.end);
      const out: Record<string, number> = {};
      for (const [key, v] of Object.entries(total)) {
        const c = CASE_OF_KEY.get(key);
        out[key] = c === undefined ? v : whole[c] === 0 ? 0 : (v * part[c]) / whole[c];
      }
      return out;
    },
  };
  const built: Built = { beams, network, bearsOn, counted, unsupportedEnds, problems, units, connectorToleranceMm };
  perSet.set(set, built);
  return built;
}

const builtCache = new WeakMap<Frame, WeakMap<object, Built>>();

/** The network-to-total the pack contributes for `struct.gravity_load`: the kernel walks and totals it (`serviceNetworkTotals`). */
export const LOAD_PATH_AGGREGATION: NetworkAggregation = {
  quantities: [LOAD_KEYS.dead, LOAD_KEYS.live, LOAD_KEYS.equipment],
  direction: "downward",
  over: ["physical"],
  network: (model) => {
    const frame = frameOf(model);
    return frame.columns.length === 0 && frame.beams.length === 0 ? null : build(model).network;
  },
};

export const LOAD_PATH_ADAPTER: NetworkAdapterItem = { id: LOAD_PATH_ADAPTER_ID, aggregation: LOAD_PATH_AGGREGATION };

/**
 * The load path of a model, totalled by the kernel through the service's
 * network (`serviceNetworkTotals`), so it is only computed where the
 * Structural pack is in force: every footing's, column's and beam's loads by
 * case.
 */
export function structuralLoadPath(model: ModelState): LoadPathResult {
  const built = build(model);
  const problems = [...built.problems];
  const walked = serviceNetworkTotals(model, GRAVITY_LOAD_SERVICE_ID);
  if (!walked.ok) problems.push(`The gravity load path wasn't totalled: ${walked.reason}`);
  const total = (n: string) => loads(fromQuantities(walked.ok ? walked.totals.get(n) : undefined));
  // Without the walk there are no totals to report, only its zeros.
  const loadCounted = (n: string) => walked.ok && built.counted.has(n);
  const frame = frameOf(model);
  const onFooting = new Map<string, string[]>();
  const pedestalOn = pedestalFootings(frame.footings, model);
  const footingIdx = footingBuckets(frame.footings);
  for (const c of frame.columns) {
    const on = built.bearsOn.get(c.id);
    if (!on || on.kind === "column" || on.kind === "beam") continue;
    onFooting.set(on.id, [...(onFooting.get(on.id) ?? []), c.id]);
    // A column on a pedestal also reaches the compatible footing pad under it.
    if (on.kind === "pedestal") {
      const ped = footingIdx.byId.get(on.id);
      const under = (ped && pedestalPadForColumn(footingIdx, ped, c.id, model)?.id) ?? pedestalOn.get(on.id);
      if (under) onFooting.set(under, [...(onFooting.get(under) ?? []), c.id]);
    }
  }
  const reaction = (f: FrameFooting): FootingLoadResult => ({ id: f.id, label: f.label, columnIds: onFooting.get(f.id) ?? [], load: total(f.id), loadCounted: loadCounted(f.id) });
  return {
    beams: built.beams,
    columns: frame.columns.map((c) => ({ id: c.id, label: c.label, bearsOn: built.bearsOn.get(c.id) ?? null, load: total(c.id), loadCounted: loadCounted(c.id) })),
    footings: frame.footings.filter(f => !f.pedestal).map(reaction),
    pedestals: frame.footings.filter(f => f.pedestal).map(reaction),
    unsupportedBeamEnds: built.unsupportedEnds.map((u) => ({ beamId: u.beamId, end: u.end, load: loads(walked.ok ? u.load : ZERO) })),
    problems,
    basis: LOAD_PATH_BASIS,
  };
}
