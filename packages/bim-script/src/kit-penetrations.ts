// SPDX-License-Identifier: Apache-2.0
import {
  WALL_JOIN_ROW,
  elementLevel,
  elementValueSource,
  elementsOfKind,
  hostVoidsOf,
  isConvexRing,
  isLiveElement,
  lengthText,
  levelElevationOf,
  organizationOf,
  phaseCoversOverlap,
  phasesCoexist,
  pointInOutline,
  recordsOfKinds,
  segmentLevelElevationMm,
  signedPolygonArea,
  sizeHeight,
  sizeLabel,
  sizeWidth,
  slabIsSloped,
  slabTopElevationMm,
  storeyElevationMm,
  surfaceFaceKinds,
  surfaceFaceRow,
  unitSystemOf,
  wallSpan,
  type BimElement,
  type ElementId,
  type ModelState,
  type RunSegment,
  type Slab,
  type Vec2,
  type Wall,
} from "@permitzip/bim-kernel";
import { ratingOf } from "@permitzip/bim-kernel/rated-routes";
import { castInHost, clashSize, elementShape, inBoreOf, seatOf, voidBase, wallCrossing, DEFAULT_LINT_CONFIG } from "@permitzip/bim-lint";
import { asRoof, FIRE_RESISTANCE_RATING } from "@permitzip/bim-pack-architecture";
import { measure, measureIn, type Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { refuseExtraUnit } from "./length-option";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { onCompleteWorking, onWorking } from "./working";

/**
 * Service penetrations (#847): coordinate and schedule where straight runs
 * (pipes, ducts, conduit, tray) pass through walls, floor slabs, and roofs.
 *
 * `placeServicePenetration` (`building.penetration`) computes the exact crossing
 * of one run through one host (including product OD, insulation, and skew across
 * the host thickness plus clear annular space) and delegates to the existing
 * opening writers (`wallOpening`, `floorOpening`, `roofOpening`) so every kernel
 * validation and host-void invariant stays single-sourced.
 *
 * `readServicePenetrations` (`building.penetrations`) reads every run crossing
 * across walls, floor slabs, and roofs (rated and unrated) using a 5 m spatial
 * grid and the same host-void / cast-in-sleeve rules as `@permitzip/bim-lint`.
 */

const MM_PER_IN = 25.4;
const DEFAULT_CLEARANCE_MM = 0.5 * MM_PER_IN;
const CELL_MM = 5000;
const EPS_MM = 0.5;
/** Round bore polygon circumscription allowance (64-gon) + whole-mm rounding slack. */
const FIT_EPS_MM = 0.5;

export type ServicePenetrationHostKind = "wall" | "slab" | "roof";
export type ServicePenetrationShape = "round" | "rectangular";

export interface ServicePenetrationSpec {
  /** Straight run segment id that passes through the host. */
  readonly run: string;
  /** Wall, floor slab, or roof element id to cut. */
  readonly host: string;
  /** Clear annular space added around the run's outer envelope (product OD + insulation) on every side. Default: 0.5 in. */
  readonly clearance?: Measure;
  /** Opening shape: "round" or "rectangular". Default: "round" for round/pipe/conduit runs, "rectangular" for rect/oval runs. */
  readonly shape?: ServicePenetrationShape;
  /** Wall openings only: optional mark (e.g. "SL-1"). */
  readonly mark?: string;
  /** Wall openings only: optional element id. */
  readonly id?: string;
  /** Wall openings only: allow the opening to run past the top of the wall. */
  readonly pastTop?: boolean;
  /** Wall openings only: combine name allowing overlap with another plain opening sharing that name. */
  readonly combine?: string;
  /** Wall openings only: extra parameter values (e.g. firestop note). */
  readonly values?: Readonly<Record<string, string | number | boolean>>;
}

export interface ServicePenetrationPlaced {
  /** Created wall opening id, or the cut slab/roof id. */
  readonly id: string;
  readonly hostId: string;
  readonly hostKind: ServicePenetrationHostKind;
  readonly runId: string;
  readonly shape: ServicePenetrationShape;
  /** Opening centre in model coordinates, mm. */
  readonly at: { readonly x: number; readonly y: number; readonly z: number };
  /** Opening width (along wall, or X on slab/roof), mm. */
  readonly widthMm: number;
  /** Opening height (up wall) or depth (Y on slab/roof), mm. */
  readonly heightMm: number;
  /** Opening diameter when `shape` is "round", mm. */
  readonly diameterMm?: number;
  /** Wall openings only: station along the wall from its start, mm. */
  readonly alongMm?: number;
  /** Wall openings only: bottom of the opening above the wall base at that station, mm. */
  readonly sillMm?: number;
}

export type ServicePenetrationStatus =
  /** Fits an open wall opening or slab/roof hole. */
  | "open"
  /** Fits a seated cast-in sleeve in the host. */
  | "sleeved"
  /** An open wall opening or slab/roof hole exists at the crossing, but the run does not fit inside it. */
  | "undersized"
  /** Passes through a filled opening (a door or window). */
  | "through_filled"
  /** Passes through solid host material with no opening or sleeve. */
  | "uncoordinated";

export type ServicePenetrationWay = "through" | "inside" | "edge";

export interface ServicePenetrationOpening {
  /** Wall opening or cast-in sleeve element id, or null for a hole drawn in a slab/roof placement. */
  readonly id: string | null;
  readonly kind: "wall_opening" | "slab_hole" | "roof_hole" | "cast_in_sleeve" | "filled_opening";
  /** Least clear space between the run (product OD + insulation) and the opening edge, mm. Below 0 means it does not fit. Null when clearance cannot be measured (e.g. concave hole or sloped slab). */
  readonly clearSpaceMm: number | null;
}

export interface ServicePenetrationRow {
  readonly runId: string;
  /** `pipe`, `duct`, `conduit`, or `profile` (cable tray, busway). */
  readonly domain: string;
  readonly system: string | null;
  readonly size: string;
  readonly insulated: boolean;
  readonly way: ServicePenetrationWay;
  /** Crossing centre in model coordinates, mm. */
  readonly at: { readonly x: number; readonly y: number; readonly z: number };
  readonly status: ServicePenetrationStatus;
  readonly opening: ServicePenetrationOpening | null;
}

export interface ServicePenetrationHost {
  readonly id: string;
  readonly name: string;
  readonly kind: ServicePenetrationHostKind;
  readonly level: string | null;
  /** Fire-resistance rating in hours when the host carries one, else null. */
  readonly fireRatingHours: number | null;
  readonly crossings: readonly ServicePenetrationRow[];
}

export interface ServicePenetrationScheduleSpec {
  /** Only these wall, slab, or roof ids. Default: every wall, slab, and roof. */
  readonly hostIds?: readonly string[];
  /** Only these run segment ids. Default: every live straight run segment. */
  readonly runIds?: readonly string[];
  /** Only hosts on this level (id or name). */
  readonly level?: string;
  /** Only these host kinds ("wall", "slab", "roof"). Default: all three. */
  readonly hostKinds?: readonly ServicePenetrationHostKind[];
  /** Only these run domains ("pipe", "duct", "conduit", "profile"). Default: all domains. */
  readonly domains?: readonly string[];
  /** When true, return only crossings that are not yet coordinated (uncoordinated, undersized, or through_filled). */
  readonly onlyUncoordinated?: boolean;
}

export interface ServicePenetrationSchedule {
  /** Walls, floor slabs, and roofs that at least one run crosses. */
  readonly hosts: readonly ServicePenetrationHost[];
  /** Total walls, floor slabs, and roofs checked (including those with no crossings). */
  readonly hostCount: number;
  /** Total crossings listed. */
  readonly count: number;
  readonly byStatus: Readonly<Record<ServicePenetrationStatus, number>>;
  readonly notRead: readonly { readonly id: string; readonly reason: string }[];
}

const PLACE_OPTIONS = knownOptionKeys<ServicePenetrationSpec>({
  run: true, host: true, clearance: true, shape: true, mark: true, id: true, pastTop: true, combine: true, values: true,
});

const SCHEDULE_OPTIONS = knownOptionKeys<ServicePenetrationScheduleSpec>({
  hostIds: true, runIds: true, level: true, hostKinds: true, domains: true, onlyUncoordinated: true,
});

const VALID_HOST_KINDS: ReadonlySet<string> = new Set(["wall", "slab", "roof"]);
const VALID_SHAPES: ReadonlySet<string> = new Set(["round", "rectangular"]);

interface P3 { readonly x: number; readonly y: number; readonly z: number }
type Elements = ModelState["elements"];

interface RunInfo {
  readonly seg: RunSegment;
  readonly a: P3;
  readonly b: P3;
  readonly outer: ReturnType<typeof clashSize>;
  readonly half: { readonly plan: number; readonly up: number };
}

const mix = (a: P3, b: P3, t: number): P3 => ({
  x: a.x + (b.x - a.x) * t,
  y: a.y + (b.y - a.y) * t,
  z: a.z + (b.z - a.z) * t,
});

function clip(a: readonly number[], b: readonly number[], lo: readonly number[], hi: readonly number[]): readonly [number, number] | null {
  let t0 = 0, t1 = 1;
  for (let i = 0; i < a.length; i++) {
    const p = a[i] ?? 0, d = (b[i] ?? 0) - p, l = lo[i] ?? -Infinity, h = hi[i] ?? Infinity;
    if (Math.abs(d) < 1e-9) {
      if (p <= l || p >= h) return null;
      continue;
    }
    const u = (l - p) / d, v = (h - p) / d;
    t0 = Math.max(t0, Math.min(u, v));
    t1 = Math.min(t1, Math.max(u, v));
  }
  return t1 - t0 > 1e-9 ? [t0, t1] : null;
}

const distanceToEdge = (p: Vec2, ring: readonly Vec2[]): number =>
  ring.reduce((least, a, i) => {
    const b = ring[(i + 1) % ring.length] ?? a;
    const dx = b.x - a.x, dy = b.y - a.y, len2 = dx * dx + dy * dy;
    const t = len2 < 1e-9 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
    return Math.min(least, Math.hypot(p.x - a.x - dx * t, p.y - a.y - dy * t));
  }, Infinity);

/** Least gap to a convex bore. Negative means that part of the run clips the host. */
function projectedGap(at: Vec2, ring: readonly Vec2[], support: (x: number, y: number) => number): number | null {
  if (!isConvexRing(ring)) return null;
  const turn = Math.sign(signedPolygonArea(ring));
  let gap = Infinity;
  for (const [i, a] of ring.entries()) {
    const b = ring[(i + 1) % ring.length];
    if (!b) return null;
    const x = turn * (b.y - a.y), y = turn * (a.x - b.x), edge = Math.hypot(x, y);
    if (edge > 1e-9) gap = Math.min(gap, ((a.x - at.x) * x + (a.y - at.y) * y - support(x, y)) / edge);
  }
  return Number.isFinite(gap) ? gap : null;
}

function sweptSpace(from: P3, to: P3, ring: readonly Vec2[], size: ReturnType<typeof clashSize>, across: Vec2): number | null {
  const dx = to.x - from.x, dy = to.y - from.y;
  const plan = Math.hypot(dx, dy), depth = Math.abs(to.z - from.z);
  if (depth < 1e-6) return null;
  const u = plan > 1e-7 ? { x: -dy / plan, y: dx / plan } : across;
  const w = sizeWidth(size) / 2;
  const h = sizeHeight(size) / 2 * Math.hypot(1, plan / depth);
  return projectedGap(mix(from, to, 0.5), ring, (x, y) => {
    const a = w * (x * u.x + y * u.y), b = h * (x * u.y - y * u.x);
    const half = size.shape === "rect" ? Math.abs(a) + Math.abs(b) : Math.hypot(a, b);
    return half + Math.abs(dx * x + dy * y) / 2;
  });
}

function runEndpoints(elements: Elements, seg: RunSegment): { readonly a: P3; readonly b: P3; readonly outer: ReturnType<typeof clashSize> } | null {
  const datum = segmentLevelElevationMm(elements, seg);
  const outer = clashSize(seg.size, seg.insulation);
  const w = sizeWidth(outer) / 2, h = sizeHeight(outer) / 2;
  const a = { x: seg.start.x, y: seg.start.y, z: seg.start.z + datum };
  const b = { x: seg.end.x, y: seg.end.y, z: seg.end.z + datum };
  if (![a.x, a.y, a.z, b.x, b.y, b.z, w, h].every(Number.isFinite)) return null;
  return { a, b, outer };
}

function defaultShapeFor(outer: ReturnType<typeof clashSize>): ServicePenetrationShape {
  return outer.shape === "round" || outer.shape === "pipe" || outer.shape === "conduit" ? "round" : "rectangular";
}

function clearanceToMm(m: Measure | undefined): number {
  if (m === undefined) return DEFAULT_CLEARANCE_MM;
  if (m.kind !== "length") throw new ScriptRunError(`building.penetration: clearance is a length; got a ${m.kind}.`);
  refuseExtraUnit(m, "Clearance");
  const v = measureIn(m, "mm");
  if (!Number.isFinite(v) || v < 0) throw new ScriptRunError("building.penetration: clearance must be 0 or more.");
  return v;
}

function levelNameOf(elements: Elements, el: BimElement): string | null {
  const lv = elementLevel(elements, el);
  if (lv) return lv.name;
  return el.partition?.level ?? null;
}

function hostNameOf(elements: Elements, el: BimElement): string {
  const mark = "mark" in el && typeof el.mark === "string" ? el.mark : elementValueSource(elements, el, "mark").value;
  if (typeof mark === "string" && mark.trim() !== "") return mark.trim();
  const label = "label" in el && typeof el.label === "string" ? el.label : undefined;
  if (typeof label === "string" && label.trim() !== "") return label.trim();
  return el.id;
}

function hostKindOf(el: BimElement): ServicePenetrationHostKind | null {
  if (el.kind === "wall") return "wall";
  if (el.kind === "slab") return "slab";
  if (asRoof(el)) return "roof";
  return null;
}

function roofFaceAt(elements: Elements, roof: BimElement, at: Vec2): { readonly top: number; readonly underside: number } | null {
  const row = surfaceFaceRow(roof.kind);
  const face = row?.faceAt(roof, elements, at);
  if (face) return { top: face.top, underside: face.underside };
  const rec = asRoof(roof);
  if (!rec) return null;
  const lv = elementLevel(elements, roof);
  const top = (lv ? levelElevationOf(elements, lv.id) : 0) + (rec.baseOffsetMm ?? 0) + rec.thicknessMm;
  return { top, underside: top - rec.thicknessMm };
}

/** Opening writer callbacks injected from `kit-building.ts` to avoid circular imports. */
export interface PenetrationCutWriters {
  wallOpening(ctx: ScriptContext, spec: {
    readonly wall: string;
    readonly along: Measure;
    readonly sill: Measure;
    readonly diameter?: Measure;
    readonly width?: Measure;
    readonly height?: Measure;
    readonly mark?: string;
    readonly id?: string;
    readonly pastTop?: boolean;
    readonly combine?: string;
    readonly values?: Readonly<Record<string, string | number | boolean>>;
  }): string;
  floorOpening(ctx: ScriptContext, spec: {
    readonly floor: string;
    readonly center: { readonly x: Measure; readonly y: Measure };
    readonly diameter?: Measure;
    readonly width?: Measure;
    readonly depth?: Measure;
  }): string;
  roofOpening(ctx: ScriptContext, spec: {
    readonly roof: string;
    readonly center: { readonly x: Measure; readonly y: Measure };
    readonly diameter?: Measure;
    readonly width?: Measure;
    readonly depth?: Measure;
  }): string;
}

/**
 * Cut a service penetration in a wall, floor slab, or roof where a straight run
 * passes through it, sized to the run's outer envelope (product OD + insulation
 * + skew across the host thickness) plus clearance on every side.
 */
export function placeServicePenetration(
  ctx: ScriptContext,
  spec: ServicePenetrationSpec,
  writers: PenetrationCutWriters,
): ServicePenetrationPlaced {
  const helper = "building.penetration";
  assertKnownOptions(spec, PLACE_OPTIONS, "penetration");
  if (typeof spec.run !== "string" || !spec.run.trim()) throw new ScriptRunError(`${helper}: give a run segment id in "run".`);
  if (typeof spec.host !== "string" || !spec.host.trim()) throw new ScriptRunError(`${helper}: give a wall, slab, or roof id in "host".`);
  if (spec.shape !== undefined && !VALID_SHAPES.has(spec.shape)) {
    throw new ScriptRunError(`${helper}: shape must be "round" or "rectangular"; got ${JSON.stringify(spec.shape)}.`);
  }
  const clearanceMm = clearanceToMm(spec.clearance);

  const plan = onWorking(ctx, helper, (model) => {
    const { elements } = model;
    const runEl = elements[spec.run];
    if (!runEl) throw new ScriptRunError(`${helper}: run "${spec.run}" was not found. Include "run_segment" in reads.kinds (or route it earlier in this script).`);
    if (runEl.kind !== "run_segment") throw new ScriptRunError(`${helper}: "${spec.run}" is a ${runEl.kind}, not a straight run_segment.`);
    if (runEl.flex) throw new ScriptRunError(`${helper}: "${spec.run}" is a flexible run and has no straight crossing axis.`);
    const ends = runEndpoints(elements, runEl);
    if (!ends) throw new ScriptRunError(`${helper}: run "${spec.run}" has unreadable endpoints or size.`);

    const hostEl = elements[spec.host];
    if (!hostEl) throw new ScriptRunError(`${helper}: host "${spec.host}" was not found. Include its kind in reads.kinds (or draw it earlier in this script).`);
    const hostKind = hostKindOf(hostEl);
    if (!hostKind) throw new ScriptRunError(`${helper}: "${spec.host}" is a ${hostEl.kind}; a service penetration must be hosted by a wall, floor slab, or roof.`);

    if (hostKind !== "wall") {
      const wallOnly = (["mark", "id", "pastTop", "combine", "values"] as const).filter((k) => spec[k] !== undefined);
      if (wallOnly.length > 0) {
        throw new ScriptRunError(`${helper}: ${wallOnly.join(", ")} apply only to wall penetrations, not to a ${hostKind} opening.`);
      }
    }

    if (!isLiveElement(runEl) || !isLiveElement(hostEl) || !phasesCoexist(organizationOf(model), runEl, hostEl)) {
      throw new ScriptRunError("building.penetration: the run and host must be present in the same phase.");
    }
    const { a, b, outer } = ends;
    const hw = sizeWidth(outer) / 2;
    const hh = sizeHeight(outer) / 2;
    const shape: ServicePenetrationShape = spec.shape ?? defaultShapeFor(outer);

    if (hostEl.kind === "wall") {
      const lx = hostEl.end.x - hostEl.start.x;
      const ly = hostEl.end.y - hostEl.start.y;
      const len = Math.hypot(lx, ly);
      if (len < 1e-6) throw new ScriptRunError(`${helper}: wall "${hostEl.id}" has zero length.`);
      const u = { x: lx / len, y: ly / len };
      const body = wallCrossing(model, runEl, hostEl);
      if (!body) throw new ScriptRunError("building.penetration: the run is parallel to the wall or does not reach it.");
      const { at, along: alongMm, du, dz, depth, support } = body;
      const lenWords = (v: number) => lengthText(v, unitSystemOf(model));
      if (alongMm < 0 || alongMm > len) {
        throw new ScriptRunError(`${helper}: run "${runEl.id}" misses the ends of wall "${hostEl.id}" (crossing station ${lenWords(alongMm)} outside 0..${lenWords(len)}).`);
      }

      const line = WALL_JOIN_ROW.line(hostEl, elements);
      const datum = storeyElevationMm(model, line?.levelId, hostEl.partition?.level);
      const span = wallSpan(hostEl, { x: hostEl.start.x + u.x * alongMm, y: hostEl.start.y + u.y * alongMm });
      const wallBaseZ = datum + span.base;
      const wallTopZ = datum + span.top;
      if (at.z < wallBaseZ - EPS_MM || (!spec.pastTop && at.z > wallTopZ + EPS_MM)) {
        throw new ScriptRunError(`${helper}: run "${runEl.id}" at z=${lenWords(at.z)} misses wall "${hostEl.id}" height (${lenWords(wallBaseZ)}..${lenWords(wallTopZ)}).`);
      }

      const rx = support(1, 0) + depth * Math.abs(du);
      const ry = support(0, 1) + depth * Math.abs(dz);

      // For a round bore, a rectangular or skewed section must fit inside the circular envelope.
      let widthMm: number;
      let heightMm: number;
      let diameterMm: number | undefined;
      if (shape === "round") {
        const needsDiagonal = outer.shape === "rect" || (Math.abs(du) > 1e-4 && Math.abs(dz) > 1e-4);
        const radius = (needsDiagonal ? Math.hypot(rx, ry) : Math.max(rx, ry)) + clearanceMm;
        diameterMm = Math.ceil(2 * radius * 10) / 10;
        widthMm = diameterMm;
        heightMm = diameterMm;
      } else {
        widthMm = Math.ceil(2 * (rx + clearanceMm) * 10) / 10;
        heightMm = Math.ceil(2 * (ry + clearanceMm) * 10) / 10;
      }
      const rawSill = at.z - wallBaseZ - heightMm / 2;
      const sillMm = rawSill < 0 && rawSill > -EPS_MM ? 0 : rawSill;

      return {
        kind: "wall" as const,
        hostId: hostEl.id,
        runId: runEl.id,
        shape,
        at,
        widthMm,
        heightMm,
        diameterMm,
        alongMm,
        sillMm,
      };
    }

    // Slab or roof crossing
    const roof = asRoof(hostEl);
    const outline = hostEl.kind === "slab" ? hostEl.outline : roof?.outline;
    if (!outline || outline.length < 3) {
      throw new ScriptRunError(`${helper}: ${hostKind} "${hostEl.id}" has no valid plan outline.`);
    }
    const faceAt = (p: Vec2): { readonly top: number; readonly underside: number } => {
      if (hostEl.kind === "slab") {
        const top = slabTopElevationMm(model, hostEl, p);
        return { top, underside: top - hostEl.thickness };
      }
      const f = roofFaceAt(elements, hostEl, p);
      if (!f) throw new ScriptRunError(`${helper}: cannot read elevation of roof "${hostEl.id}".`);
      return f;
    };
    const over = (p: P3): number => p.z - faceAt(p).top;
    const thicknessAt = (p: Vec2): number => {
      const f = faceAt(p);
      return Math.max(1, f.top - f.underside);
    };
    const thickMid = thicknessAt(mix(a, b, 0.5));
    const start = over(a), end = over(b);
    const tSpan = clip([start], [end], [-thickMid], [0]);
    if (!tSpan) {
      throw new ScriptRunError(`${helper}: run "${runEl.id}" does not cross the elevation of ${hostKind} "${hostEl.id}".`);
    }
    if (Math.min(start, end) > -thickMid + EPS_MM || Math.max(start, end) < -EPS_MM) {
      throw new ScriptRunError("building.penetration: the run must pass through both faces of the slab or roof.");
    }
    const from = mix(a, b, tSpan[0]);
    const to = mix(a, b, tSpan[1]);
    const at = mix(from, to, 0.5);
    if (!pointInOutline(at, outline)) {
      throw new ScriptRunError(`${helper}: run "${runEl.id}" crosses elevation outside the outline of ${hostKind} "${hostEl.id}".`);
    }

    const driftX = Math.abs(to.x - from.x) / 2;
    const driftY = Math.abs(to.y - from.y) / 2;
    const planRun = Math.hypot(b.x - a.x, b.y - a.y);
    let secX: number;
    let secY: number;
    if (planRun < 1e-3) {
      // Plumb vertical riser
      if (outer.shape === "rect" && runEl.widthAxis) {
        const lenAxis = Math.hypot(runEl.widthAxis.x, runEl.widthAxis.y);
        const ax = lenAxis > 1e-6 ? runEl.widthAxis.x / lenAxis : 1;
        const ay = lenAxis > 1e-6 ? runEl.widthAxis.y / lenAxis : 0;
        secX = Math.abs(ax) * hw + Math.abs(ay) * hh;
        secY = Math.abs(ay) * hw + Math.abs(ax) * hh;
      } else {
        secX = hw;
        secY = hh;
      }
    } else {
      // Sloped or angled crossing through slab/roof: conservative plan half-envelope of swept section
      const dz = Math.abs(b.z - a.z);
      const axis = Math.hypot(planRun, dz);
      const ux = (b.x - a.x) / planRun;
      const uy = (b.y - a.y) / planRun;
      if (dz < 1e-6 || (hostEl.kind === "slab" ? slabIsSloped(hostEl) : (roof?.form ?? "flat") !== "flat" || roof?.zones?.length)) {
        throw new ScriptRunError("building.penetration: a tilted run needs a horizontal slab or roof.");
      }
      // The cut through an inclined cylinder has a major radius of r / sin(pitch).
      const alongPlan = hh * axis / dz;
      const support = outer.shape === "rect" ? (x: number, y: number) => Math.abs(x) + Math.abs(y) : Math.hypot;
      secX = support(uy * hw, ux * alongPlan);
      secY = support(ux * hw, uy * alongPlan);
    }

    const halfX = driftX + secX + clearanceMm;
    const halfY = driftY + secY + clearanceMm;
    let widthMm: number;
    let heightMm: number;
    let diameterMm: number | undefined;
    if (shape === "round") {
      const needsDiagonal = outer.shape === "rect" || (driftX > 0.5 && driftY > 0.5);
      const radius = needsDiagonal ? Math.hypot(halfX, halfY) : Math.max(halfX, halfY);
      diameterMm = Math.ceil(2 * radius * 10) / 10;
      widthMm = diameterMm;
      heightMm = diameterMm;
    } else {
      widthMm = Math.ceil(2 * halfX * 10) / 10;
      heightMm = Math.ceil(2 * halfY * 10) / 10;
    }

    const surfaceKind: "slab" | "roof" = hostEl.kind === "slab" ? "slab" : "roof";
    return {
      kind: surfaceKind,
      hostId: hostEl.id,
      runId: runEl.id,
      shape,
      at,
      widthMm,
      heightMm,
      diameterMm,
    };
  });

  if (plan.kind === "wall") {
    const id = writers.wallOpening(ctx, {
      wall: plan.hostId,
      along: measure("length", plan.alongMm, "mm"),
      sill: measure("length", plan.sillMm, "mm"),
      ...(plan.diameterMm !== undefined
        ? { diameter: measure("length", plan.diameterMm, "mm") }
        : { width: measure("length", plan.widthMm, "mm"), height: measure("length", plan.heightMm, "mm") }),
      ...(spec.mark !== undefined ? { mark: spec.mark } : {}),
      ...(spec.id !== undefined ? { id: spec.id } : {}),
      ...(spec.pastTop !== undefined ? { pastTop: spec.pastTop } : {}),
      ...(spec.combine !== undefined ? { combine: spec.combine } : {}),
      ...(spec.values !== undefined ? { values: spec.values } : {}),
    });
    return {
      id,
      hostId: plan.hostId,
      hostKind: "wall",
      runId: plan.runId,
      shape: plan.shape,
      at: plan.at,
      widthMm: plan.widthMm,
      heightMm: plan.heightMm,
      ...(plan.diameterMm !== undefined ? { diameterMm: plan.diameterMm } : {}),
      alongMm: plan.alongMm,
      sillMm: plan.sillMm,
    };
  }

  const center = { x: measure("length", plan.at.x, "mm"), y: measure("length", plan.at.y, "mm") };
  const sizeArgs = plan.diameterMm !== undefined
    ? { diameter: measure("length", plan.diameterMm, "mm") }
    : { width: measure("length", plan.widthMm, "mm"), depth: measure("length", plan.heightMm, "mm") };
  const id = plan.kind === "slab"
    ? writers.floorOpening(ctx, { floor: plan.hostId, center, ...sizeArgs })
    : writers.roofOpening(ctx, { roof: plan.hostId, center, ...sizeArgs });
  return {
    id,
    hostId: plan.hostId,
    hostKind: plan.kind,
    runId: plan.runId,
    shape: plan.shape,
    at: plan.at,
    widthMm: plan.widthMm,
    heightMm: plan.heightMm,
    ...(plan.diameterMm !== undefined ? { diameterMm: plan.diameterMm } : {}),
  };
}

interface HostBody {
  readonly box: { readonly min: P3; readonly max: P3 };
  read(run: RunInfo, grow: boolean): { readonly from: P3; readonly to: P3; readonly throughBoth: boolean } | null;
  hole(at: P3, run: RunInfo, faces: { readonly from: P3; readonly to: P3 } | null): { readonly id: ElementId | null; readonly kind: "wall_opening" | "slab_hole" | "roof_hole" | "filled_opening"; readonly filled: boolean; readonly clearSpaceMm: number | null } | null;
}

function makeWallBody(model: ModelState, wall: Wall): HostBody | null {
  const { elements } = model;
  const dx = wall.end.x - wall.start.x, dy = wall.end.y - wall.start.y, length = Math.hypot(dx, dy);
  if (!(length > 1)) return null;
  const u = { x: dx / length, y: dy / length }, half = wall.thickness / 2;
  const line = WALL_JOIN_ROW.line(wall, elements);
  const datum = storeyElevationMm(model, line?.levelId, wall.partition?.level);
  const spans = [0, ...(wall.bodyProfile ?? []).map((p) => p.atMm), length].map((s) => wallSpan(wall, { x: wall.start.x + u.x * s, y: wall.start.y + u.y * s }));
  const lowest = datum + Math.min(...spans.map((s) => s.base));
  const highest = datum + Math.max(...spans.map((s) => s.top));
  const own = (p: P3): readonly [number, number, number] => [
    (p.x - wall.start.x) * u.x + (p.y - wall.start.y) * u.y,
    -(p.x - wall.start.x) * u.y + (p.y - wall.start.y) * u.x,
    p.z,
  ];
  const spanAt = (s: number) => {
    const at = Math.max(0, Math.min(length, s));
    return wallSpan(wall, { x: wall.start.x + u.x * at, y: wall.start.y + u.y * at });
  };
  const xs = [wall.start.x, wall.end.x], ys = [wall.start.y, wall.end.y];
  const voids = hostVoidsOf(elements, wall.id);
  const org = organizationOf(model);
  return {
    box: { min: { x: Math.min(...xs) - half, y: Math.min(...ys) - half, z: lowest }, max: { x: Math.max(...xs) + half, y: Math.max(...ys) + half, z: highest } },
    read(run, grow) {
      const g = grow ? run.half.plan : 0, up = grow ? run.half.up : 0, a = own(run.a), b = own(run.b);
      const t = clip(a, b, [-g, -half - g, lowest - up], [length + g, half + g, highest + up]);
      if (!t) return null;
      const middle = own(mix(run.a, run.b, (t[0] + t[1]) / 2)), here = spanAt(middle[0]);
      if (middle[2] <= datum + here.base - up || middle[2] >= datum + here.top + up) return null;
      const acrossOf = (f: number): number => a[1] + (b[1] - a[1]) * f;
      return { from: mix(run.a, run.b, t[0]), to: mix(run.a, run.b, t[1]), throughBoth: Math.abs(acrossOf(t[1]) - acrossOf(t[0])) >= 2 * half - EPS_MM };
    },
    hole(at, run) {
      const body = wallCrossing(model, run.seg, wall);
      const [s, , z] = own(body?.at ?? at);
      const local = (ring: readonly Vec2[]) => ({ x: s, y: z - voidBase(wall, datum + spanAt(length / 2).base, length, ring) });
      const found = voids.find((v) => {
        if (v.profile.length <= 2 || !pointInOutline(local(v.profile), v.profile)) return false;
        const cut = elements[v.elementId];
        return !!cut && isLiveElement(cut) && phaseCoversOverlap(org, cut, run.seg, wall);
      });
      if (!found) return null;
      const clearSpaceMm = body ? projectedGap(local(found.profile), found.profile,
        (x, y) => body.support(x, y) + body.depth * Math.abs(x * body.du + y * body.dz)) : null;
      const filled = found.role !== "open";
      return { id: found.elementId, kind: filled ? "filled_opening" : "wall_opening", filled, clearSpaceMm };
    },
  };
}

function makeSlabBody(model: ModelState, slab: Slab): HostBody | null {
  if (slab.outline.length < 3 || !(slab.thickness > 0)) return null;
  const topAt = (p: Vec2): number => slabTopElevationMm(model, slab, p);
  const tops = slab.outline.map(topAt);
  const lowest = Math.min(...tops) - slab.thickness, highest = Math.max(...tops);
  const xs = slab.outline.map((p) => p.x), ys = slab.outline.map((p) => p.y);
  const drawn = slab.placement?.kind === "area" ? slab.placement.holes ?? [] : [];
  const hostedVoids = hostVoidsOf(model.elements, slab.id);
  return {
    box: { min: { x: Math.min(...xs), y: Math.min(...ys), z: lowest }, max: { x: Math.max(...xs), y: Math.max(...ys), z: highest } },
    read(run, grow) {
      const up = grow ? run.half.up : 0, over = (p: P3): number => p.z - topAt(p), a = over(run.a), b = over(run.b);
      const t = clip([a], [b], [-slab.thickness - up], [up]);
      if (!t) return null;
      const from = mix(run.a, run.b, t[0]), to = mix(run.a, run.b, t[1]), middle = mix(from, to, 0.5);
      const near = grow ? run.half.plan : 0;
      if (!pointInOutline(middle, slab.outline) && !(near > 0 && distanceToEdge(middle, slab.outline) < near)) return null;
      return { from, to, throughBoth: Math.abs(over(to) - over(from)) >= slab.thickness - EPS_MM };
    },
    hole(at, run, faces) {
      const axis = run.seg.widthAxis, len = axis ? Math.hypot(axis.x, axis.y) : 0;
      const across = axis && len > 1e-6 ? { x: axis.x / len, y: axis.y / len } : { x: 1, y: 0 };
      const hosted = hostedVoids.find((v) => {
        const cut = model.elements[v.elementId];
        return cut && isLiveElement(cut) && phaseCoversOverlap(organizationOf(model), cut, run.seg, slab)
          && v.profile.length > 2 && pointInOutline(at, v.profile);
      });
      const ring = hosted?.profile ?? drawn.find((h) => pointInOutline(at, h));
      if (!ring) return null;
      const filled = hosted !== undefined && hosted.role !== "open";
      const clearSpaceMm = faces && (!slabIsSloped(slab) || Math.hypot(faces.from.x - faces.to.x, faces.from.y - faces.to.y) < 1e-7)
        ? sweptSpace(faces.from, faces.to, ring, run.outer, across)
        : null;
      return { id: hosted?.elementId ?? null, kind: filled ? "filled_opening" : "slab_hole", filled, clearSpaceMm };
    },
  };
}

function makeRoofBody(model: ModelState, roofEl: BimElement): HostBody | null {
  const roof = asRoof(roofEl);
  if (!roof || roof.outline.length < 3 || !(roof.thicknessMm > 0)) return null;
  const { elements } = model;
  const faceAt = (p: Vec2) => roofFaceAt(elements, roofEl, p);
  const faces = roof.outline.map(faceAt).filter((f): f is NonNullable<typeof f> => f !== null);
  if (faces.length === 0) return null;
  const lowest = Math.min(...faces.map((f) => f.underside));
  const highest = Math.max(...faces.map((f) => f.top));
  const xs = roof.outline.map((p) => p.x), ys = roof.outline.map((p) => p.y);
  const holes = roof.holes ?? [];
  const hostedVoids = hostVoidsOf(elements, roofEl.id);
  return {
    box: { min: { x: Math.min(...xs), y: Math.min(...ys), z: lowest }, max: { x: Math.max(...xs), y: Math.max(...ys), z: highest } },
    read(run, grow) {
      const up = grow ? run.half.up : 0;
      const fa = faceAt(run.a), fb = faceAt(run.b);
      if (!fa || !fb) return null;
      const oa = run.a.z - fa.top, ob = run.b.z - fb.top;
      const thick = Math.max(1, ((fa.top - fa.underside) + (fb.top - fb.underside)) / 2);
      const t = clip([oa], [ob], [-thick - up], [up]);
      if (!t) return null;
      const from = mix(run.a, run.b, t[0]), to = mix(run.a, run.b, t[1]), middle = mix(from, to, 0.5);
      const near = grow ? run.half.plan : 0;
      if (!pointInOutline(middle, roof.outline) && !(near > 0 && distanceToEdge(middle, roof.outline) < near)) return null;
      return { from, to, throughBoth: Math.abs((to.z - (faceAt(to)?.top ?? fa.top)) - (from.z - (faceAt(from)?.top ?? fa.top))) >= thick - EPS_MM };
    },
    hole(at, run, faceSpan) {
      const axis = run.seg.widthAxis, len = axis ? Math.hypot(axis.x, axis.y) : 0;
      const across = axis && len > 1e-6 ? { x: axis.x / len, y: axis.y / len } : { x: 1, y: 0 };
      const hosted = hostedVoids.find((v) => {
        const cut = model.elements[v.elementId];
        return cut && isLiveElement(cut) && phaseCoversOverlap(organizationOf(model), cut, run.seg, roofEl)
          && v.profile.length > 2 && pointInOutline(at, v.profile);
      });
      const ring = hosted?.profile ?? holes.find((h) => pointInOutline(at, h));
      if (!ring) return null;
      const filled = hosted !== undefined && hosted.role !== "open";
      const flat = (roof.form ?? "flat") === "flat" && !roof.zones?.length;
      const clearSpaceMm = faceSpan && (flat || Math.hypot(faceSpan.from.x - faceSpan.to.x, faceSpan.from.y - faceSpan.to.y) < 1e-7)
        ? sweptSpace(faceSpan.from, faceSpan.to, ring, run.outer, across)
        : null;
      return { id: hosted?.elementId ?? null, kind: filled ? "filled_opening" : "roof_hole", filled, clearSpaceMm };
    },
  };
}

function indexRuns(
  elements: Elements,
  allowedRunIds: ReadonlySet<string> | null,
  allowedDomains: ReadonlySet<string> | null,
  notRead: { id: string; reason: string }[],
): (box: HostBody["box"]) => readonly RunInfo[] {
  const cells = new Map<string, RunInfo[]>();
  const cellsOf = (box: HostBody["box"], reach: number): string[] => {
    const out: string[] = [];
    for (let i = Math.floor((box.min.x - reach) / CELL_MM); i <= Math.floor((box.max.x + reach) / CELL_MM); i++) {
      for (let j = Math.floor((box.min.y - reach) / CELL_MM); j <= Math.floor((box.max.y + reach) / CELL_MM); j++) {
        out.push(`${i},${j}`);
      }
    }
    return out;
  };
  for (const seg of elementsOfKind(elements, "run_segment")) {
    if (!isLiveElement(seg)) continue;
    if (allowedRunIds && !allowedRunIds.has(seg.id)) continue;
    if (allowedDomains && !allowedDomains.has(seg.domain)) continue;
    if (seg.flex) {
      notRead.push({ id: seg.id, reason: "It is flexible, so its path isn't one straight line." });
      continue;
    }
    const ends = runEndpoints(elements, seg);
    if (!ends) {
      notRead.push({ id: seg.id, reason: "Its ends or size can't be read." });
      continue;
    }
    const { a, b, outer } = ends;
    const w = sizeWidth(outer) / 2, h = sizeHeight(outer) / 2;
    const steep = Math.abs(b.z - a.z) > Math.hypot(b.x - a.x, b.y - a.y);
    const run: RunInfo = { seg, a, b, outer, half: { plan: steep ? Math.max(w, h) : w, up: steep ? 0 : h } };
    const box = { min: { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), z: 0 }, max: { x: Math.max(a.x, b.x), y: Math.max(a.y, b.y), z: 0 } };
    for (const c of cellsOf(box, Math.max(w, h))) {
      const list = cells.get(c);
      if (list) list.push(run);
      else cells.set(c, [run]);
    }
  }
  return (box) => [...new Set(cellsOf(box, 0).flatMap((c) => cells.get(c) ?? []))];
}

/** Find a seated cast-in sleeve on `host` whose bore encloses `run` during their shared phases. */
function findCastInSleeve(
  model: ModelState,
  host: BimElement,
  run: RunSegment,
  sleevesByHost: ReadonlyMap<string, readonly BimElement[]>,
  levelByName: (name: string) => number | null,
  shapeCache: Map<string, ReturnType<typeof elementShape>>,
): string | null {
  const candidates = sleevesByHost.get(host.id);
  if (!candidates || candidates.length === 0) return null;
  const shapeOf = (el: BimElement) => {
    if (shapeCache.has(el.id)) return shapeCache.get(el.id);
    const s = elementShape(model.elements, el, levelByName);
    shapeCache.set(el.id, s);
    return s;
  };
  const hostShape = shapeOf(host);
  const runShape = shapeOf(run);
  if (!hostShape || !runShape) return null;
  const org = organizationOf(model);
  const tolMm = DEFAULT_LINT_CONFIG.tolerance_in * MM_PER_IN;
  for (const sleeve of candidates) {
    if (!phaseCoversOverlap(org, sleeve, run, host)) continue;
    const sleeveShape = shapeOf(sleeve);
    if (!sleeveShape) continue;
    const seat = seatOf(sleeveShape.pieces(), hostShape.pieces(), tolMm);
    if (seat && !("fault" in seat) && inBoreOf(runShape.pieces(), sleeveShape.pieces(), seat)) {
      return sleeve.id;
    }
  }
  return null;
}

/**
 * Read-only schedule of every straight service run crossing a wall, floor slab,
 * or roof (both rated and unrated), grouped by host.
 */
export function readServicePenetrations(ctx: ScriptContext, spec: ServicePenetrationScheduleSpec = {}): ServicePenetrationSchedule {
  const helper = "building.penetrations";
  assertKnownOptions(spec, SCHEDULE_OPTIONS, "penetrations");
  if (spec.hostKinds !== undefined) {
    for (const k of spec.hostKinds) {
      if (!VALID_HOST_KINDS.has(k)) throw new ScriptRunError(`${helper}: hostKinds takes "wall", "slab", or "roof"; got ${JSON.stringify(k)}.`);
    }
  }

  return onCompleteWorking(ctx, helper, (model) => {
    const { elements } = model;
    const wantKinds = new Set<ServicePenetrationHostKind>(spec.hostKinds ?? ["wall", "slab", "roof"]);
    const wantRunIds = spec.runIds ? new Set(spec.runIds) : null;
    const wantDomains = spec.domains ? new Set(spec.domains) : null;
    const wantLevel = spec.level?.trim().toLowerCase() ?? null;

    const levelElevByName = new Map<string, number>();
    for (const lv of elementsOfKind(elements, "level")) {
      levelElevByName.set(lv.name.trim().toLowerCase(), lv.elevationMm);
    }
    const levelByName = (name: string): number | null => levelElevByName.get(name.trim().toLowerCase()) ?? null;

    const matchesLevel = (el: BimElement): boolean => {
      if (wantLevel === null) return true;
      const lv = elementLevel(elements, el);
      if (lv && (lv.id.toLowerCase() === wantLevel || lv.name.trim().toLowerCase() === wantLevel)) return true;
      return (el.partition?.level?.trim().toLowerCase() ?? "") === wantLevel;
    };

    const candidates: { readonly el: BimElement; readonly kind: ServicePenetrationHostKind }[] = [];
    if (spec.hostIds) {
      for (const id of new Set(spec.hostIds)) {
        const el = elements[id];
        if (!el || !isLiveElement(el)) throw new ScriptRunError(`${helper}: host "${id}" was not found.`);
        const kind = hostKindOf(el);
        if (!kind) throw new ScriptRunError(`${helper}: "${id}" is a ${el.kind}, not a wall, slab, or roof.`);
        if (!wantKinds.has(kind) || !matchesLevel(el)) continue;
        candidates.push({ el, kind });
      }
    } else {
      if (wantKinds.has("wall")) {
        for (const el of elementsOfKind(elements, "wall")) if (isLiveElement(el) && matchesLevel(el)) candidates.push({ el, kind: "wall" });
      }
      if (wantKinds.has("slab")) {
        for (const el of elementsOfKind(elements, "slab")) if (isLiveElement(el) && matchesLevel(el)) candidates.push({ el, kind: "slab" });
      }
      if (wantKinds.has("roof")) {
        const roofKinds = surfaceFaceKinds().filter((k) => k !== "slab" && surfaceFaceRow(k)?.role === "roof");
        for (const el of recordsOfKinds(elements, roofKinds)) {
          if (isLiveElement(el) && asRoof(el) && matchesLevel(el)) candidates.push({ el, kind: "roof" });
        }
      }
    }

    // Index cast-in sleeves once by their hostId: O(P) instead of scanning per crossing.
    const sleevesByHost = new Map<string, BimElement[]>();
    for (const part of elementsOfKind(elements, "part")) {
      if (!isLiveElement(part)) continue;
      const h = castInHost(part);
      if (!h) continue;
      const list = sleevesByHost.get(h);
      if (list) list.push(part);
      else sleevesByHost.set(h, [part]);
    }
    const shapeCache = new Map<string, ReturnType<typeof elementShape>>();

    const notRead: { id: string; reason: string }[] = [];
    const near = indexRuns(elements, wantRunIds, wantDomains, notRead);
    const units = unitSystemOf(model);
    const org = organizationOf(model);
    const byStatus: Record<ServicePenetrationStatus, number> = {
      open: 0,
      sleeved: 0,
      undersized: 0,
      through_filled: 0,
      uncoordinated: 0,
    };

    const hosts: ServicePenetrationHost[] = [];
    for (const { el, kind } of candidates) {
      const body = kind === "wall" && el.kind === "wall"
        ? makeWallBody(model, el)
        : kind === "slab" && el.kind === "slab"
          ? makeSlabBody(model, el)
          : makeRoofBody(model, el);
      if (!body) {
        notRead.push({ id: el.id, reason: "It has no body to cross." });
        continue;
      }

      const rows: ServicePenetrationRow[] = [];
      for (const run of near(body.box)) {
        if (!phasesCoexist(org, run.seg, el)) continue;
        const middle = body.read(run, false);
        const met = middle ?? body.read(run, true);
        if (!met || Math.hypot(met.to.x - met.from.x, met.to.y - met.from.y, met.to.z - met.from.z) < 1) continue;
        const at = mix(met.from, met.to, 0.5);
        const hole = body.hole(at, run, middle?.throughBoth ? middle : null);
        let status: ServicePenetrationStatus;
        let opening: ServicePenetrationOpening | null = null;
        if (hole) {
          opening = { id: hole.id, kind: hole.kind, clearSpaceMm: hole.clearSpaceMm };
          if (hole.filled) {
            status = "through_filled";
          } else if (hole.clearSpaceMm === null) {
            notRead.push({ id: run.seg.id, reason: "The opening at " + el.id + " needs a manual fit check." });
            status = "uncoordinated";
          } else if (hole.clearSpaceMm < -FIT_EPS_MM) {
            status = "undersized";
          } else {
            status = "open";
          }
        } else {
          const sleeveId = findCastInSleeve(model, el, run.seg, sleevesByHost, levelByName, shapeCache);
          if (sleeveId) {
            status = "sleeved";
            opening = { id: sleeveId, kind: "cast_in_sleeve", clearSpaceMm: null };
          } else {
            status = "uncoordinated";
          }
        }
        if (spec.onlyUncoordinated && (status === "open" || status === "sleeved")) continue;
        byStatus[status] += 1;
        const sys = elements[run.seg.systemId];
        rows.push({
          runId: run.seg.id,
          domain: run.seg.domain,
          system: sys?.kind === "mep_system" ? sys.name : null,
          size: sizeLabel(run.seg.size, units),
          insulated: run.seg.insulation !== undefined,
          way: !middle ? "edge" : middle.throughBoth ? "through" : "inside",
          at,
          status,
          opening,
        });
      }
      if (rows.length === 0) continue;
      rows.sort((a, b) => a.at.x - b.at.x || a.at.y - b.at.y || a.runId.localeCompare(b.runId));
      const rating = ratingOf(elements, el, FIRE_RESISTANCE_RATING.id);
      hosts.push({
        id: el.id,
        name: hostNameOf(elements, el),
        kind,
        level: levelNameOf(elements, el),
        fireRatingHours: rating !== null && rating > 0 ? rating : null,
        crossings: rows,
      });
    }

    hosts.sort((a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name, "en", { numeric: true }));
    return {
      hosts,
      hostCount: candidates.length,
      count: hosts.reduce((n, h) => n + h.crossings.length, 0),
      byStatus,
      notRead,
    };
  });
}
