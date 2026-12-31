import {
  fitHorizontalPlaneCandidates,
  fitWallCandidates,
  fitWallOpeningCandidates,
  lengthText,
  levelOf as levelOfElement,
  scanCut,
  scanWallDeviation,
  unitSystemOf,
  wallBodyProfile,
  type HorizontalPlaneRole,
  type OpeningFitWall,
  type ScanBasis,
  type ScanCloud,
  type ScanCrsCitation,
  type ScanUnit,
  type Wall,
  type WallDeviation,
  type WallOpeningCandidate,
  type WallOpeningKind,
} from "@permitzip/bim-kernel";
import { measure, measureIn, type Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { levelOf } from "./levels";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { ScriptReadError } from "./slice";
import { onWorking, sliceOf } from "./working";

export type { HorizontalPlaneRole, WallOpeningCandidate, WallOpeningKind };

const mmLength = (v: number): Measure => measure("length", v, "mm");

/**
 * Scan to walls (#2272, first slice): reads of the point clouds a host links to the model. Scripts are sealed and
 * never open a file: the host checks each linked file against its digest and sends a bounded sample with the run,
 * when the script declares `reads: { pointClouds: true }` (or names links). A fit proposes; the script places the
 * walls it accepts with `building.wall`, through the normal preview and approval.
 */

/** A linked point cloud as `building.scanLinks` lists it: what the file says and what the person stated. */
export interface ScanLinkRead {
  readonly link: string;
  readonly label: string;
  /** The file's content digest (`sha384:<hex>`), checked by the host before it read the file. */
  readonly digest: string;
  readonly format: "las";
  readonly version: string;
  /** The unit and placement the person stated when linking it. Never read from the file. */
  readonly units: ScanUnit;
  readonly basis: ScanBasis;
  /** Coordinate system records the file carries, cited as written and never interpreted. */
  readonly crs: ScanCrsCitation;
  /** True for a made-up demo cloud. */
  readonly synthetic: boolean;
  readonly pointCount: number;
  /** Points in the run's sample, and their spacing. */
  readonly samplePoints: number;
  readonly sampleSpacing: Measure;
  /** The sample's box in the model, mm. */
  readonly boundsMm: { readonly min: readonly [number, number, number]; readonly max: readonly [number, number, number] };
}

/** A horizontal cut through a linked cloud, as `building.scanSlice` returns it. Pass it to `building.fitWalls`. */
export interface ScanSlice {
  readonly link: string;
  /** Height of the cut's middle above the model's zero, mm (the level's elevation plus `at`). */
  readonly atMm: number;
  readonly thicknessMm: number;
  readonly count: number;
  /** The cut's points, x y pairs in model mm. */
  readonly xyMm: readonly number[];
}

/** One straight wall `building.fitWalls` proposes. `from`, `to` and `thickness` go straight into `building.wall`. */
export interface WallCandidate {
  readonly from: { readonly x: Measure; readonly y: Measure };
  readonly to: { readonly x: Measure; readonly y: Measure };
  /** Distance between the two faces; null when the scan saw one face only (the person picks the thickness and side). */
  readonly thickness: Measure | null;
  readonly lengthMm: number;
  /** 2: both faces seen, `from`/`to` on the centre line. 1: one face, and `from`/`to` lie on that face. */
  readonly faces: 1 | 2;
  /** Root mean square distance of the face points from their fitted lines, mm. */
  readonly residualMm: number;
  /** 0 to 1. Not a decision: the person reviews every candidate. */
  readonly confidence: number;
  readonly pointCount: number;
}

export interface FitWallsSpec {
  /** Shortest wall offered (default 600 mm). */
  readonly minLength?: Measure;
  /** Thinnest and thickest wall two faces may make (defaults 40 mm and 400 mm). */
  readonly minThickness?: Measure;
  readonly maxThickness?: Measure;
  /** Half-width of the band a face's points lie in (default 15 mm). */
  readonly faceTolerance?: Measure;
  /** A gap along a face longer than this splits it, a door for example (default 250 mm). */
  readonly gap?: Measure;
}

export interface ScanDeviationSpec {
  readonly link: string;
  /** Wall ids, placed walls in the model or walls this script placed. */
  readonly walls: readonly string[];
  /** Largest distance a wall's faces may sit from the scan. */
  readonly tolerance: Measure;
  /** How far from a face a scan point still counts (default 150 mm). */
  readonly search?: Measure;
  /** A length of wall longer than this with no scan point is listed as unmeasured (default 250 mm). Not less than twice the sample's spacing. */
  readonly gap?: Measure;
}

/** `building.scanDeviation`'s report. */
export interface ScanDeviationReport {
  readonly link: string;
  readonly toleranceMm: number;
  readonly walls: readonly WallDeviation[];
  readonly beyond: number;
  /** The gap used, and how many walls have a length the scan didn't measure. A within status doesn't cover it. */
  readonly gapMm: number;
  readonly partlyMeasured: number;
}

const SLICE_OPTIONS = knownOptionKeys<Parameters<typeof scanSlice>[1]>({ link: true, at: true, thickness: true, level: true });
const FIT_OPTIONS = knownOptionKeys<FitWallsSpec>({ minLength: true, minThickness: true, maxThickness: true, faceTolerance: true, gap: true });
const DEVIATION_OPTIONS = knownOptionKeys<ScanDeviationSpec>({ link: true, walls: true, tolerance: true, search: true, gap: true });

function lengthMm(m: Measure, what: string): number {
  if (!m || m.kind !== "length") throw new ScriptRunError(`${what} is a length, such as units.mm(50).`);
  const v = measureIn(m, "mm");
  if (!Number.isFinite(v)) throw new ScriptRunError(`${what} must be a finite length.`);
  return v;
}

function clouds(ctx: ScriptContext): readonly ScanCloud[] {
  const slice = sliceOf(ctx);
  if (!slice?.reads.pointClouds) throw new ScriptReadError("Declare reads: { pointClouds: true } (or the link ids) to read linked point clouds. The host sends their samples with the run.");
  return slice.pointClouds ?? [];
}

function cloudOf(ctx: ScriptContext, link: string): ScanCloud {
  const all = clouds(ctx);
  const found = all.find((c) => c.linkId === link);
  if (found) return found;
  throw new ScriptRunError(all.length
    ? `No linked point cloud ${JSON.stringify(link)}. This run has ${all.map((c) => c.linkId).join(", ")}.`
    : "This run has no linked point clouds: the host links none to this model, or couldn't read them (the preview's notes say why).");
}

/** The linked point clouds this run has, without their points. */
export function scanLinks(ctx: ScriptContext): readonly ScanLinkRead[] {
  return clouds(ctx).map((c) => ({
    link: c.linkId, label: c.label, digest: c.digest, format: c.format, version: c.version, units: c.units, basis: c.basis,
    crs: c.crs, synthetic: c.synthetic, pointCount: c.pointCount, samplePoints: c.points.length / 3,
    sampleSpacing: mmLength(c.voxelMm), boundsMm: c.boundsMm,
  }));
}

/**
 * A horizontal cut through a linked cloud: the sample's points within half the thickness of the height. `at` is above
 * `level` when given, else above the model's zero.
 */
export function scanSlice(ctx: ScriptContext, spec: { readonly link: string; readonly at: Measure; readonly thickness?: Measure; readonly level?: string }): ScanSlice {
  assertKnownOptions(spec, SLICE_OPTIONS, "building.scanSlice");
  const cloud = cloudOf(ctx, spec.link);
  const thicknessMm = spec.thickness === undefined ? 50 : lengthMm(spec.thickness, "Slice thickness");
  if (!(thicknessMm > 0) || thicknessMm > 2000) throw new ScriptRunError("Slice thickness is more than 0 and at most 2 m.");
  const levelName = spec.level;
  const base = levelName === undefined ? 0 : onWorking(ctx, "building.scanSlice", (model) => {
    const level = model.elements[levelOf(ctx, levelName)];
    return level?.kind === "level" ? level.elevationMm : 0;
  });
  const atMm = base + lengthMm(spec.at, "Slice height");
  const cut = scanCut(cloud.points, atMm, thicknessMm);
  return { link: cloud.linkId, atMm, thicknessMm, count: cut.xy.length / 2, xyMm: cut.xy };
}

/** Straight wall candidates in a cut, longest first. Proposes only: nothing is placed. */
export function fitWalls(_ctx: ScriptContext, slice: ScanSlice, spec: FitWallsSpec = {}): readonly WallCandidate[] {
  assertKnownOptions(spec, FIT_OPTIONS, "building.fitWalls");
  if (!slice || !Array.isArray(slice.xyMm)) throw new ScriptRunError("Pass the cut building.scanSlice returned.");
  const opt = (m: Measure | undefined, what: string) => (m === undefined ? undefined : lengthMm(m, what));
  const fits = fitWallCandidates({ atMm: slice.atMm, thicknessMm: slice.thicknessMm, xy: slice.xyMm }, {
    ...(spec.minLength ? { minLengthMm: opt(spec.minLength, "minLength") } : {}),
    ...(spec.minThickness ? { minThicknessMm: opt(spec.minThickness, "minThickness") } : {}),
    ...(spec.maxThickness ? { maxThicknessMm: opt(spec.maxThickness, "maxThickness") } : {}),
    ...(spec.faceTolerance ? { faceBandMm: opt(spec.faceTolerance, "faceTolerance") } : {}),
    ...(spec.gap ? { gapMm: opt(spec.gap, "gap") } : {}),
  });
  return fits.map((f) => ({
    from: { x: mmLength(f.start.x), y: mmLength(f.start.y) },
    to: { x: mmLength(f.end.x), y: mmLength(f.end.y) },
    thickness: f.thicknessMm === null ? null : mmLength(f.thicknessMm),
    lengthMm: f.lengthMm, faces: f.faces, residualMm: f.residualMm, confidence: f.confidence, pointCount: f.pointCount,
  }));
}

/**
 * How far each wall's faces sit from the linked scan: mean, 95th percentile and largest distance, and whether the
 * largest is within the tolerance, with the lengths no scan point measured. Reads the walls as they stand in this run, so walls the script just placed count.
 */
export function scanDeviation(ctx: ScriptContext, spec: ScanDeviationSpec): ScanDeviationReport {
  assertKnownOptions(spec, DEVIATION_OPTIONS, "building.scanDeviation");
  const cloud = cloudOf(ctx, spec.link);
  const toleranceMm = lengthMm(spec.tolerance, "Tolerance");
  if (!(toleranceMm > 0)) throw new ScriptRunError("Tolerance is more than 0.");
  const searchMm = spec.search === undefined ? 150 : lengthMm(spec.search, "Search distance");
  // Thinning alone leaves gaps near the spacing, so a finer gap would call a fully scanned wall unmeasured.
  const leastGapMm = 2 * cloud.voxelMm;
  const gapMm = spec.gap === undefined ? Math.max(250, leastGapMm) : lengthMm(spec.gap, "Gap");
  if (!(gapMm > 0) || gapMm < leastGapMm) {
    const [least, spacing] = onWorking(ctx, "building.scanDeviation", (model) => [leastGapMm, cloud.voxelMm].map((v) => lengthText(v, unitSystemOf(model))));
    throw new ScriptRunError(`Gap is at least ${least} for this scan: its sample has a point about every ${spacing}.`);
  }
  if (!spec.walls?.length || spec.walls.length > 500) throw new ScriptRunError("Name 1 to 500 walls to check against the scan.");
  const walls = onWorking(ctx, "building.scanDeviation", (model) => spec.walls.map((id) => {
    const el = model.elements[id];
    if (el?.kind !== "wall") throw new ScriptRunError(`${id} is not a wall in this model.`);
    const wall = el as Wall;
    const level = levelOfElement(model.elements, el);
    const z = level?.elevationMm ?? 0;
    const profile = wallBodyProfile(wall);
    const path = wall.placement?.kind === "path" ? wall.placement : undefined;
    const base = profile ? Math.min(...profile.map((p) => p.baseMm)) : path?.offsetMm ?? 0;
    const top = profile ? Math.max(...profile.map((p) => p.topMm)) : base + wall.height;
    return { id, start: wall.start, end: wall.end, thicknessMm: wall.thickness, baseMm: z + base, topMm: z + top,
      ...(path ? { path } : {}),
      ...(profile ? { profile: profile.map((p) => ({ ...p, baseMm: z + p.baseMm, topMm: z + p.topMm })) } : {}) };
  }));
  const rows = scanWallDeviation(cloud.points, walls, toleranceMm, { searchMm, gapMm });
  return { link: cloud.linkId, toleranceMm, walls: rows, beyond: rows.filter((r) => r.status === "beyond").length, gapMm, partlyMeasured: rows.filter((r) => r.unmeasured.length > 0).length };
}

export interface FitHorizontalPlanesSpec {
  readonly link: string;
  /** Only consider points at or above this elevation (above `level` when given, else model zero). */
  readonly minElevation?: Measure;
  /** Only consider points at or below this elevation (above `level` when given, else model zero). */
  readonly maxElevation?: Measure;
  /** Vertical band height for clustering horizontal point bands (default 40 mm). */
  readonly binHeight?: Measure;
  /** Minimum scan points supporting a candidate plane (default 20). */
  readonly minPoints?: number;
  /** Minimum footprint area: a typed area Measure (e.g. `units.of("area", 1, "m2")`) or a number in mm² (default 1 m²). */
  readonly minArea?: Measure | number;
  /** 2D horizontal grid cell size for density and surface coverage checks (default 250 mm). */
  readonly gridCell?: Measure;
  /** Optional level name or id; when given, `minElevation` and `maxElevation` measure above this level. */
  readonly level?: string;
}

/** One horizontal plane `building.fitHorizontalPlanes` proposes. `outline` goes straight into `building.floor` or `building.ceiling`. */
export interface HorizontalPlaneCandidate {
  /** Fitted elevation above model zero as a typed length. */
  readonly elevation: Measure;
  /** Fitted elevation above model zero, mm. */
  readonly elevationMm: number;
  /** Root mean square vertical distance of inlier points from the plane, mm. */
  readonly residualMm: number;
  readonly pointCount: number;
  /** Axis-aligned 2D bounding box of the plane's footprint, model mm. */
  readonly bounds: {
    readonly min: { readonly x: number; readonly y: number };
    readonly max: { readonly x: number; readonly y: number };
  };
  /** 2D footprint polygon corners ready for `building.floor` (`points`) or `building.ceiling` (`outline`). */
  readonly outline: readonly { readonly x: Measure; readonly y: Measure }[];
  /** 2D footprint polygon corners in model mm. */
  readonly outlineMm: readonly { readonly x: number; readonly y: number }[];
  /** Plan area of `outline`, mm². */
  readonly areaMm2: number;
  /** 0 to 1 geometric fit score. Not a placement decision: the person reviews every candidate. */
  readonly confidence: number;
  /** Suggested role from vertical point neighborhood: `"floor"`, `"ceiling"`, or `"horizontal"` when ambiguous. */
  readonly role: HorizontalPlaneRole;
}

export interface FitWallOpeningsWallInput {
  readonly from: { readonly x: Measure | number; readonly y: Measure | number };
  readonly to: { readonly x: Measure | number; readonly y: Measure | number };
  readonly thicknessMm?: number;
  readonly baseElevationMm?: number;
  readonly heightMm?: number;
}

export interface FitWallOpeningsSpec {
  readonly link: string;
  /** Placed wall id in the model, or an inline wall definition `{ from, to, thicknessMm?, baseElevationMm?, heightMm? }`. */
  readonly wall: string | FitWallOpeningsWallInput;
  /** Distance from each wall face within which scan points project onto the wall (default 150 mm). */
  readonly band?: Measure;
  /** Narrowest opening offered (default 500 mm). */
  readonly minWidth?: Measure;
  /** Shortest opening offered (default 500 mm). */
  readonly minHeight?: Measure;
  /** 2D occupancy grid cell size along and up the wall (default 100 mm). */
  readonly gridStep?: Measure;
  /** Maximum ratio of gap cell density to typical wall cell density (0 to 1, default 0.15). */
  readonly maxDensityRatio?: number;
}

/** `building.fitWallOpenings`'s report. */
export interface WallOpeningsReport {
  readonly link: string;
  readonly wallId: string | null;
  readonly wallLengthMm: number;
  readonly wallHeightMm: number;
  readonly pointCount: number;
  /** Fraction of the wall's horizontal length covered by scan points (0 to 1). */
  readonly coverage: number;
  /** Horizontal spans along the wall (mm from start) with no scan coverage; never mistaken for openings. */
  readonly unmeasuredSpans: readonly { readonly fromMm: number; readonly toMm: number }[];
  /** Candidate openings sorted by `alongMm` ascending, then `sillMm` ascending. */
  readonly openings: readonly WallOpeningCandidate[];
}

const FIT_PLANES_OPTIONS = knownOptionKeys<FitHorizontalPlanesSpec>({
  link: true, minElevation: true, maxElevation: true, binHeight: true, minPoints: true, minArea: true, gridCell: true, level: true,
});
const FIT_OPENINGS_OPTIONS = knownOptionKeys<FitWallOpeningsSpec>({
  link: true, wall: true, band: true, minWidth: true, minHeight: true, gridStep: true, maxDensityRatio: true,
});
const OPENING_WALL_OPTIONS = knownOptionKeys<FitWallOpeningsWallInput>({
  from: true, to: true, thicknessMm: true, baseElevationMm: true, heightMm: true,
});

function areaMm2(v: Measure | number, what: string): number {
  if (typeof v === "number") {
    if (!Number.isFinite(v) || v < 0) throw new ScriptRunError(`${what} must be a non-negative finite number (in mm²) or an area Measure.`);
    return v;
  }
  if (!v || v.kind !== "area") throw new ScriptRunError(`${what} is an area (such as units.of("area", 1, "m2")) or a number in mm².`);
  const n = measureIn(v, "mm2");
  if (!Number.isFinite(n) || n < 0) throw new ScriptRunError(`${what} must be a non-negative finite area.`);
  return n;
}

function coordMm(v: Measure | number, what: string): number {
  if (typeof v === "number") {
    if (!Number.isFinite(v)) throw new ScriptRunError(`${what} must be a finite number (in mm) or a length Measure.`);
    return v;
  }
  return lengthMm(v, what);
}

/**
 * Candidate horizontal planes (floors, ceilings, horizontal slabs) fitted from a linked point cloud, sorted by
 * `elevationMm` ascending. Read-only: proposes only, never mutates the model.
 */
export function fitHorizontalPlanes(ctx: ScriptContext, spec: FitHorizontalPlanesSpec): readonly HorizontalPlaneCandidate[] {
  assertKnownOptions(spec, FIT_PLANES_OPTIONS, "building.fitHorizontalPlanes");
  const cloud = cloudOf(ctx, spec.link);
  const levelName = spec.level;
  const baseMm = levelName === undefined ? 0 : onWorking(ctx, "building.fitHorizontalPlanes", (model) => {
    const level = model.elements[levelOf(ctx, levelName)];
    return level?.kind === "level" ? level.elevationMm : 0;
  });
  const minElevationMm = spec.minElevation === undefined ? undefined : baseMm + lengthMm(spec.minElevation, "minElevation");
  const maxElevationMm = spec.maxElevation === undefined ? undefined : baseMm + lengthMm(spec.maxElevation, "maxElevation");
  if (minElevationMm !== undefined && maxElevationMm !== undefined && minElevationMm > maxElevationMm) {
    throw new ScriptRunError("minElevation cannot be greater than maxElevation.");
  }
  const binHeightMm = spec.binHeight === undefined ? undefined : lengthMm(spec.binHeight, "binHeight");
  if (binHeightMm !== undefined && (!(binHeightMm > 0) || binHeightMm > 1000)) {
    throw new ScriptRunError("binHeight is more than 0 and at most 1 m.");
  }
  const minPoints = spec.minPoints;
  if (minPoints !== undefined && (!Number.isInteger(minPoints) || minPoints < 3)) {
    throw new ScriptRunError("minPoints must be an integer of at least 3.");
  }
  const minAreaMm2 = spec.minArea === undefined ? undefined : areaMm2(spec.minArea, "minArea");
  const gridCellMm = spec.gridCell === undefined ? undefined : lengthMm(spec.gridCell, "gridCell");
  if (gridCellMm !== undefined && (!(gridCellMm > 0) || gridCellMm > 2000)) {
    throw new ScriptRunError("gridCell is more than 0 and at most 2 m.");
  }

  const fits = fitHorizontalPlaneCandidates(cloud.points, {
    ...(minElevationMm !== undefined ? { minElevationMm } : {}),
    ...(maxElevationMm !== undefined ? { maxElevationMm } : {}),
    ...(binHeightMm !== undefined ? { binHeightMm } : {}),
    ...(minPoints !== undefined ? { minPoints } : {}),
    ...(minAreaMm2 !== undefined ? { minAreaMm2 } : {}),
    ...(gridCellMm !== undefined ? { gridCellMm } : {}),
  });

  return fits.map((f) => ({
    elevation: mmLength(f.elevationMm),
    elevationMm: f.elevationMm,
    residualMm: f.residualMm,
    pointCount: f.pointCount,
    bounds: f.boundsMm,
    outline: f.outlineMm.map((p) => ({ x: mmLength(p.x), y: mmLength(p.y) })),
    outlineMm: f.outlineMm,
    areaMm2: f.areaMm2,
    confidence: f.confidence,
    role: f.role,
  }));
}

/**
 * Candidate door, window and cased openings fitted from gaps in a wall's scan points. Unmeasured wall ends outside
 * the scan's horizontal extent are reported in `unmeasuredSpans` and never mistaken for openings. Read-only.
 */
export function fitWallOpenings(ctx: ScriptContext, spec: FitWallOpeningsSpec): WallOpeningsReport {
  assertKnownOptions(spec, FIT_OPENINGS_OPTIONS, "building.fitWallOpenings");
  const cloud = cloudOf(ctx, spec.link);
  const bandMm = spec.band === undefined ? undefined : lengthMm(spec.band, "band");
  if (bandMm !== undefined && (!(bandMm > 0) || bandMm > 2000)) {
    throw new ScriptRunError("band is more than 0 and at most 2 m.");
  }
  const minWidthMm = spec.minWidth === undefined ? undefined : lengthMm(spec.minWidth, "minWidth");
  if (minWidthMm !== undefined && !(minWidthMm > 0)) throw new ScriptRunError("minWidth must be more than 0.");
  const minHeightMm = spec.minHeight === undefined ? undefined : lengthMm(spec.minHeight, "minHeight");
  if (minHeightMm !== undefined && !(minHeightMm > 0)) throw new ScriptRunError("minHeight must be more than 0.");
  const gridStepMm = spec.gridStep === undefined ? undefined : lengthMm(spec.gridStep, "gridStep");
  if (gridStepMm !== undefined && (!(gridStepMm > 0) || gridStepMm > 1000)) {
    throw new ScriptRunError("gridStep is more than 0 and at most 1 m.");
  }
  const maxDensityRatio = spec.maxDensityRatio;
  if (maxDensityRatio !== undefined && (!Number.isFinite(maxDensityRatio) || maxDensityRatio < 0 || maxDensityRatio >= 1)) {
    throw new ScriptRunError("maxDensityRatio must be a finite number at least 0 and less than 1.");
  }

  let wallId: string | null = null;
  let wall: OpeningFitWall;
  if (typeof spec.wall === "string") {
    const targetWallId = spec.wall;
    wallId = targetWallId;
    wall = onWorking(ctx, "building.fitWallOpenings", (model) => {
      const el = model.elements[targetWallId];
      if (el?.kind !== "wall") throw new ScriptRunError(`${targetWallId} is not a wall in this model.`);
      const w = el as Wall;
      const level = levelOfElement(model.elements, el);
      const z = level?.elevationMm ?? 0;
      const profile = wallBodyProfile(w);
      const path = w.placement?.kind === "path" ? w.placement : undefined;
      const base = profile ? Math.min(...profile.map((p) => p.baseMm)) : path?.offsetMm ?? 0;
      const top = profile ? Math.max(...profile.map((p) => p.topMm)) : base + w.height;
      return {
        start: w.start,
        end: w.end,
        thicknessMm: w.thickness,
        baseElevationMm: z + base,
        heightMm: Math.max(0, top - base),
        ...(path ? { path } : {}),
      };
    });
  } else if (spec.wall && typeof spec.wall === "object") {
    assertKnownOptions(spec.wall, OPENING_WALL_OPTIONS, "building.fitWallOpenings wall");
    if (!spec.wall.from || !spec.wall.to) throw new ScriptRunError("building.fitWallOpenings: inline wall needs from and to points.");
    const start = { x: coordMm(spec.wall.from.x, "wall.from.x"), y: coordMm(spec.wall.from.y, "wall.from.y") };
    const end = { x: coordMm(spec.wall.to.x, "wall.to.x"), y: coordMm(spec.wall.to.y, "wall.to.y") };
    if (Math.hypot(end.x - start.x, end.y - start.y) <= 0) throw new ScriptRunError("building.fitWallOpenings: wall from and to cannot be the same point.");
    const thicknessMm = spec.wall.thicknessMm ?? 0;
    if (!Number.isFinite(thicknessMm) || thicknessMm < 0) throw new ScriptRunError("wall.thicknessMm must be a non-negative finite number.");
    const baseElevationMm = spec.wall.baseElevationMm ?? 0;
    if (!Number.isFinite(baseElevationMm)) throw new ScriptRunError("wall.baseElevationMm must be a finite number.");
    const heightMm = spec.wall.heightMm;
    if (heightMm !== undefined && (!Number.isFinite(heightMm) || !(heightMm > 0))) {
      throw new ScriptRunError("wall.heightMm must be a positive finite number.");
    }
    wall = { start, end, thicknessMm, baseElevationMm, ...(heightMm !== undefined ? { heightMm } : {}) };
  } else {
    throw new ScriptRunError("building.fitWallOpenings: wall must be a wall id or { from, to, thicknessMm?, baseElevationMm?, heightMm? }.");
  }

  const result = fitWallOpeningCandidates(cloud.points, wall, {
    ...(bandMm !== undefined ? { bandMm } : {}),
    ...(minWidthMm !== undefined ? { minWidthMm } : {}),
    ...(minHeightMm !== undefined ? { minHeightMm } : {}),
    ...(gridStepMm !== undefined ? { gridStepMm } : {}),
    ...(maxDensityRatio !== undefined ? { maxDensityRatio } : {}),
  });

  return {
    link: cloud.linkId,
    wallId,
    ...result,
  };
}
