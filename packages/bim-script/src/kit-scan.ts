import {
  ceilingReference,
  ceilingSlope,
  compareScanToSurfaces,
  constructionStages,
  fitHorizontalPlaneCandidates,
  fitWallCandidates,
  fitWallOpeningCandidates,
  installStatusOn,
  isLiveElement,
  isOpenToStructure,
  isPlannedDate,
  lengthText,
  levelOf as levelOfElement,
  NO_RECORDED_REASON,
  readableSlab,
  readInstallRecord,
  recordedReasonsForElements,
  scanCut,
  scanWallDeviation,
  slabTop,
  stageMembersOf,
  unitSystemOf,
  wallBodyProfile,
  type AsBuiltReason,
  type BimElement,
  type Ceiling,
  type HorizontalPlaneRole,
  type InstallStatus,
  type OpeningFitWall,
  type ScanBasis,
  type ScanCloud,
  type ScanCompareElementKind,
  type ScanCompareStatus,
  type ScanCompareSurfaceInput,
  type ScanCompareWallInput,
  type ScanCrsCitation,
  type ScanUnit,
  type Slab,
  type Tilt,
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

export type { HorizontalPlaneRole, ScanCompareElementKind, ScanCompareStatus, WallOpeningCandidate, WallOpeningKind };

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

function resolveScanCloud(ctx: ScriptContext, ref: string, role: string, helper: string): ScanCloud {
  const all = clouds(ctx);
  const byId = all.find((c) => c.linkId === ref);
  if (byId) return byId;
  const byLabel = all.filter((c) => c.label === ref);
  if (byLabel.length === 1 && byLabel[0]) return byLabel[0];
  if (byLabel.length > 1) {
    throw new ScriptRunError(`${helper}: ${role} ${JSON.stringify(ref)} matches multiple linked point clouds (${byLabel.map((c) => c.linkId).join(", ")}); pass the link id instead.`);
  }
  throw new ScriptRunError(all.length
    ? `${helper}: no linked point cloud ${JSON.stringify(ref)} for ${role}. This run has ${all.map((c) => c.linkId).join(", ")}.`
    : `${helper}: this run has no linked point clouds: the host links none to this model, or couldn't read them (the preview's notes say why).`);
}

function extractIsoDateFromLabel(label: string): string | null {
  for (const match of label.matchAll(/\b(\d{4}-\d{2}-\d{2})\b/g)) {
    const candidate = match[1];
    if (candidate && isPlannedDate(candidate)) return candidate;
  }
  return null;
}

function round1(n: number): number {
  const r = Math.round(n * 10) / 10;
  return Object.is(r, -0) ? 0 : r;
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

export type ScanCompareReasonStatus = "recorded" | "no recorded reason" | "not_applicable" | "not_checked";

export interface CompareScanToModelSpec {
  /** Linked point cloud id (as listed by `building.scanLinks`). */
  readonly scan: string;
  /** Optional level id or name filter. */
  readonly level?: string;
  /** Optional explicit wall, slab, or ceiling element ids to compare. */
  readonly elementIds?: readonly string[];
  /** Element kinds to compare (default `["wall", "slab", "ceiling"]`). */
  readonly include?: readonly ScanCompareElementKind[];
  /** Allowed face/surface deviation (default `15 mm`). */
  readonly tolerance?: Measure;
  /** Optional hard cap on largest single-point deviation for `"matches"` (must be `>= tolerance`). */
  readonly maxTolerance?: Measure;
  /** Distance from modeled faces/surfaces within which scan points associate (default `250 mm`, must be `>= tolerance`). */
  readonly searchBand?: Measure;
  /** Minimum associated scan points required before classifying as `"matches"` or `"out_of_tolerance"` instead of `"unverified"` (default `10`). */
  readonly minPoints?: number;
  /** Detect strong fitted scan planes that match no modeled element (default `true`). */
  readonly includeUnmodeled?: boolean;
  /** Attach linked #2261 questions, field-verify records, divergences, finding decisions, and determinations to out-of-tolerance elements (default `true`). */
  readonly includeReasons?: boolean;
}

export interface CompareScanToModelElement {
  readonly elementId: string;
  readonly kind: ScanCompareElementKind;
  readonly label: string;
  readonly levelId: string | null;
  readonly status: ScanCompareStatus;
  readonly pointCount: number;
  /** Fraction of wall length or horizontal surface area covered by scan points (0 to 1). */
  readonly coverage: number;
  /** Signed normal offset (walls) or elevation offset (slabs/ceilings); null when unverified. */
  readonly signedOffset: Measure | null;
  readonly signedOffsetMm: number | null;
  /** Root mean square deviation from the modeled face(s); null when unverified. */
  readonly rmsDeviation: Measure | null;
  readonly rmsDeviationMm: number | null;
  /** Largest single-point deviation from the modeled face(s); null when unverified. */
  readonly maxDeviation: Measure | null;
  readonly maxDeviationMm: number | null;
  /** Wall only: top-minus-bottom normal shift over wall height (out-of-plumb); null otherwise. */
  readonly outOfPlumb: Measure | null;
  readonly outOfPlumbMm: number | null;
  /** Wall only: measured thickness when both opposite faces were scanned; null otherwise. */
  readonly measuredThickness: Measure | null;
  readonly measuredThicknessMm: number | null;
  /** Wall only: `measuredThickness - modeledThickness` when both faces were scanned; null otherwise. */
  readonly thicknessDelta: Measure | null;
  readonly thicknessDeltaMm: number | null;
  /** Wall only: 0, 1, or 2 faces seen in scan; null for slabs and ceilings. */
  readonly facesSeen: 0 | 1 | 2 | null;
  /** Slab/ceiling only: signed vertical elevation offset (`scan - modeled`); null for walls or when unverified. */
  readonly elevationOffset: Measure | null;
  readonly elevationOffsetMm: number | null;
  /** Linked #2261 recorded reasons for out-of-tolerance elements. */
  readonly reasons: readonly AsBuiltReason[];
  readonly hasRecordedReason: boolean;
  readonly reasonStatus: ScanCompareReasonStatus;
  /** Joined summaries of linked reasons, `"no recorded reason"`, or null when not applicable/checked. */
  readonly reasonSummary: string | null;
}

export type CompareScanUnmodeledPlane =
  | {
      readonly orientation: "vertical";
      readonly cutElevation: Measure;
      readonly cutElevationMm: number;
      readonly from: { readonly x: Measure; readonly y: Measure };
      readonly to: { readonly x: Measure; readonly y: Measure };
      readonly length: Measure;
      readonly lengthMm: number;
      readonly thickness: Measure | null;
      readonly thicknessMm: number | null;
      readonly faces: 1 | 2;
      readonly residualMm: number;
      readonly confidence: number;
      readonly pointCount: number;
    }
  | {
      readonly orientation: "horizontal";
      readonly role: HorizontalPlaneRole;
      readonly elevation: Measure;
      readonly elevationMm: number;
      readonly residualMm: number;
      readonly pointCount: number;
      readonly bounds: { readonly min: { readonly x: number; readonly y: number }; readonly max: { readonly x: number; readonly y: number } };
      readonly outline: readonly { readonly x: Measure; readonly y: Measure }[];
      readonly outlineMm: readonly { readonly x: number; readonly y: number }[];
      readonly areaMm2: number;
      readonly confidence: number;
    };

export interface CompareScanToModelCounts {
  readonly total: number;
  readonly matches: number;
  readonly outOfTolerance: number;
  readonly unverified: number;
  readonly unmodeled: number;
  readonly withRecordedReason: number;
  readonly withoutRecordedReason: number;
}

export interface CompareScanToModelReport {
  readonly scan: string;
  readonly tolerance: Measure;
  readonly toleranceMm: number;
  readonly maxTolerance: Measure | null;
  readonly maxToleranceMm: number | null;
  readonly searchBand: Measure;
  readonly searchBandMm: number;
  readonly minPoints: number;
  readonly include: readonly ScanCompareElementKind[];
  readonly counts: CompareScanToModelCounts;
  readonly elements: readonly CompareScanToModelElement[];
  readonly unmodeledPlanes: readonly CompareScanUnmodeledPlane[];
  readonly notes: readonly string[];
}

const COMPARE_SCAN_TO_MODEL_OPTIONS = knownOptionKeys<CompareScanToModelSpec>({
  scan: true,
  level: true,
  elementIds: true,
  include: true,
  tolerance: true,
  maxTolerance: true,
  searchBand: true,
  minPoints: true,
  includeUnmodeled: true,
  includeReasons: true,
});

const VALID_COMPARE_KINDS: ReadonlySet<string> = new Set<ScanCompareElementKind>(["wall", "slab", "ceiling"]);

function scanElementLabel(el: BimElement): string {
  const vals = "values" in el && el.values && typeof el.values === "object" ? el.values : undefined;
  const rawMark: unknown = vals && "mark" in vals ? vals.mark : undefined;
  const mark = typeof rawMark === "string" && rawMark.trim() ? rawMark.trim() : "";
  const rawName: unknown = "name" in el ? el.name : undefined;
  const name = typeof rawName === "string" && rawName.trim() ? rawName.trim() : "";
  const rawLabel: unknown = "label" in el ? el.label : undefined;
  const label = typeof rawLabel === "string" && rawLabel.trim() ? rawLabel.trim() : "";
  if (mark && name) return `${mark} — ${name}`;
  return mark || name || label || String(el.id);
}

/**
 * Compare a linked as-built point cloud against modeled building elements (`wall`, `slab`, `ceiling`),
 * classifying each element as `"matches"`, `"out_of_tolerance"`, or `"unverified"` (never falsely `"missing"`),
 * detecting strong unmodeled scan planes, and joining #2261 recorded reasons (questions, field-verify records,
 * divergences, finding decisions, and determinations) onto out-of-tolerance elements. Read-only.
 */
export function compareScanToModel(ctx: ScriptContext, spec: CompareScanToModelSpec): CompareScanToModelReport {
  const helper = "building.compareScanToModel";
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new ScriptRunError(`${helper} takes an options object.`);
  }
  assertKnownOptions(spec, COMPARE_SCAN_TO_MODEL_OPTIONS, helper);
  if (typeof spec.scan !== "string" || spec.scan.trim() === "") {
    throw new ScriptRunError(`${helper}: scan must be the non-empty id of a linked point cloud.`);
  }
  const cloud = cloudOf(ctx, spec.scan);

  const toleranceMm = spec.tolerance === undefined ? 15 : lengthMm(spec.tolerance, "tolerance");
  if (!(toleranceMm > 0)) throw new ScriptRunError(`${helper}: tolerance must be greater than 0.`);

  const maxToleranceMm = spec.maxTolerance === undefined ? undefined : lengthMm(spec.maxTolerance, "maxTolerance");
  if (maxToleranceMm !== undefined && maxToleranceMm < toleranceMm) {
    throw new ScriptRunError(`${helper}: maxTolerance cannot be less than tolerance.`);
  }

  const searchBandMm = spec.searchBand === undefined ? 250 : lengthMm(spec.searchBand, "searchBand");
  if (!(searchBandMm > 0) || searchBandMm > 5000) {
    throw new ScriptRunError(`${helper}: searchBand must be greater than 0 and at most 5 m.`);
  }
  if (searchBandMm < toleranceMm) {
    throw new ScriptRunError(`${helper}: searchBand cannot be less than tolerance.`);
  }

  const minPoints = spec.minPoints === undefined ? 10 : spec.minPoints;
  if (!Number.isInteger(minPoints) || minPoints < 1) {
    throw new ScriptRunError(`${helper}: minPoints must be a positive integer.`);
  }

  const includeUnmodeled = spec.includeUnmodeled === undefined ? true : spec.includeUnmodeled;
  if (typeof includeUnmodeled !== "boolean") {
    throw new ScriptRunError(`${helper}: includeUnmodeled must be a boolean.`);
  }
  const includeReasons = spec.includeReasons === undefined ? true : spec.includeReasons;
  if (typeof includeReasons !== "boolean") {
    throw new ScriptRunError(`${helper}: includeReasons must be a boolean.`);
  }

  let include: ScanCompareElementKind[];
  if (spec.include === undefined) {
    include = ["wall", "slab", "ceiling"];
  } else {
    if (!Array.isArray(spec.include) || spec.include.length === 0) {
      throw new ScriptRunError(`${helper}: include must be a non-empty list of "wall", "slab", or "ceiling".`);
    }
    const seen = new Set<ScanCompareElementKind>();
    for (const k of spec.include) {
      if (typeof k !== "string" || !VALID_COMPARE_KINDS.has(k)) {
        throw new ScriptRunError(`${helper}: unknown include kind ${JSON.stringify(k)}; use "wall", "slab", or "ceiling".`);
      }
      seen.add(k as ScanCompareElementKind);
    }
    include = [...seen];
  }
  const includeSet = new Set<ScanCompareElementKind>(include);

  let explicitIds: readonly string[] | undefined;
  if (spec.elementIds !== undefined) {
    if (!Array.isArray(spec.elementIds) || spec.elementIds.length === 0) {
      throw new ScriptRunError(`${helper}: elementIds must be a non-empty list of element ids.`);
    }
    for (const id of spec.elementIds) {
      if (typeof id !== "string" || id.trim() === "") {
        throw new ScriptRunError(`${helper}: every entry in elementIds must be a non-empty string.`);
      }
    }
    explicitIds = [...new Set(spec.elementIds)];
  }

  if (spec.level !== undefined && (typeof spec.level !== "string" || spec.level.trim() === "")) {
    throw new ScriptRunError(`${helper}: level must be a non-empty level id or name.`);
  }

  const extracted = onWorking(ctx, helper, (model) => {
    let filterLevelId: string | null = null;
    if (spec.level !== undefined) {
      const lvl = levelOf(ctx, spec.level, `${helper}: level`);
      const el = model.elements[lvl];
      if (!isLiveElement(el) || el.kind !== "level") {
        throw new ScriptRunError(`${helper}: no level ${JSON.stringify(spec.level)} in this model.`);
      }
      filterLevelId = String(el.id);
    }

    const targets: BimElement[] = [];
    let skippedOpenCeilings = 0;

    if (explicitIds) {
      for (const id of explicitIds) {
        const el = model.elements[id];
        if (!isLiveElement(el)) throw new ScriptRunError(`${helper}: no live element ${JSON.stringify(id)} in this model.`);
        if (!VALID_COMPARE_KINDS.has(el.kind)) {
          throw new ScriptRunError(`${helper}: element ${JSON.stringify(id)} has kind ${JSON.stringify(el.kind)}; only wall, slab, and ceiling are supported.`);
        }
        if (!includeSet.has(el.kind as ScanCompareElementKind)) continue;
        if (filterLevelId !== null) {
          const elLevel = levelOfElement(model.elements, el);
          if (elLevel?.id !== filterLevelId) continue;
        }
        targets.push(el);
      }
    } else {
      for (const raw of Object.values(model.elements)) {
        if (!isLiveElement(raw)) continue;
        if (!includeSet.has(raw.kind as ScanCompareElementKind)) continue;
        if (raw.kind === "ceiling" && isOpenToStructure(raw as Ceiling)) {
          skippedOpenCeilings++;
          continue;
        }
        if (filterLevelId !== null) {
          const elLevel = levelOfElement(model.elements, raw);
          if (elLevel?.id !== filterLevelId) continue;
        }
        targets.push(raw);
      }
    }

    const walls: ScanCompareWallInput[] = [];
    const surfaces: ScanCompareSurfaceInput[] = [];

    for (const el of targets) {
      const level = levelOfElement(model.elements, el);
      const levelId = level ? String(level.id) : null;
      const z = level?.elevationMm ?? 0;
      const label = scanElementLabel(el);

      if (el.kind === "wall") {
        const w = el as Wall;
        const profile = wallBodyProfile(w);
        const path = w.placement?.kind === "path" ? w.placement : undefined;
        const base = profile ? Math.min(...profile.map((p) => p.baseMm)) : (path?.offsetMm ?? 0);
        const top = profile ? Math.max(...profile.map((p) => p.topMm)) : base + w.height;
        walls.push({
          id: String(w.id),
          label,
          levelId,
          start: w.start,
          end: w.end,
          thicknessMm: w.thickness,
          baseMm: z + base,
          topMm: z + top,
          ...(path ? { path } : {}),
          ...(profile ? { profile: profile.map((p) => ({ ...p, baseMm: z + p.baseMm, topMm: z + p.topMm })) } : {}),
        });
      } else if (el.kind === "slab") {
        const slab = readableSlab(el as Slab, "drawing");
        if (!slab || slab.outline.length < 3) continue;
        const top = slabTop(slab);
        const holes = slab.placement?.kind === "area" ? slab.placement.holes : undefined;
        surfaces.push({
          id: String(slab.id),
          kind: "slab",
          label,
          levelId,
          outline: slab.outline,
          ...(holes?.length ? { holes } : {}),
          elevationMm: z + top.topMm,
          ...(top.tilt ? { tilt: top.tilt } : {}),
          thicknessMm: slab.thickness,
        });
      } else if (el.kind === "ceiling") {
        const c = el as Ceiling;
        if (c.outline.length < 3) continue;
        const slope = ceilingSlope(c);
        let tilt: Tilt | undefined;
        if (slope) {
          const rad = (slope.directionDeg * Math.PI) / 180;
          tilt = {
            at: ceilingReference(c),
            rise: { x: Math.cos(rad) * slope.pitch, y: Math.sin(rad) * slope.pitch },
          };
        }
        surfaces.push({
          id: String(c.id),
          kind: "ceiling",
          label,
          levelId,
          outline: c.outline,
          ...(c.holes?.length ? { holes: c.holes } : {}),
          elevationMm: z + c.heightMm,
          ...(tilt ? { tilt } : {}),
          ...(c.thicknessMm !== undefined ? { thicknessMm: c.thicknessMm } : {}),
        });
      }
    }

    return { walls, surfaces, skippedOpenCeilings, unitSystem: unitSystemOf(model) };
  });

  const gapMm = Math.max(250, 2 * cloud.voxelMm);
  const geom = compareScanToSurfaces(cloud.points, extracted.walls, extracted.surfaces, {
    toleranceMm,
    ...(maxToleranceMm !== undefined ? { maxToleranceMm } : {}),
    searchBandMm,
    minPoints,
    gapMm,
    includeUnmodeled,
    detectUnmodeledVertical: includeUnmodeled && includeSet.has("wall"),
    detectUnmodeledHorizontal: includeUnmodeled && (includeSet.has("slab") || includeSet.has("ceiling")),
  });

  const outOfTolIds = geom.elements.filter((e) => e.status === "out_of_tolerance").map((e) => e.elementId);
  const reasonsByElement: ReadonlyMap<string, readonly AsBuiltReason[]> =
    includeReasons && outOfTolIds.length > 0
      ? onWorking(ctx, helper, (model) => recordedReasonsForElements(model, outOfTolIds))
      : new Map();

  let matches = 0;
  let outOfTolerance = 0;
  let unverified = 0;
  let withRecordedReason = 0;
  let withoutRecordedReason = 0;

  const optLength = (v: number | null): Measure | null => (v === null ? null : mmLength(v));

  const elements: CompareScanToModelElement[] = geom.elements.map((e) => {
    if (e.status === "matches") matches++;
    else if (e.status === "out_of_tolerance") outOfTolerance++;
    else unverified++;

    let reasons: readonly AsBuiltReason[] = [];
    let hasRecordedReason = false;
    let reasonStatus: ScanCompareReasonStatus = includeReasons ? "not_applicable" : "not_checked";
    let reasonSummary: string | null = null;

    if (includeReasons && e.status === "out_of_tolerance") {
      reasons = reasonsByElement.get(e.elementId) ?? [];
      hasRecordedReason = reasons.length > 0;
      if (hasRecordedReason) {
        withRecordedReason++;
        reasonStatus = "recorded";
        reasonSummary = reasons.map((r) => `${r.label} (${r.status}): ${r.summary}`).join("; ");
      } else {
        withoutRecordedReason++;
        reasonStatus = NO_RECORDED_REASON;
        reasonSummary = NO_RECORDED_REASON;
      }
    }

    return {
      elementId: e.elementId,
      kind: e.kind,
      label: e.label,
      levelId: e.levelId,
      status: e.status,
      pointCount: e.pointCount,
      coverage: e.coverage,
      signedOffset: optLength(e.signedOffsetMm),
      signedOffsetMm: e.signedOffsetMm,
      rmsDeviation: optLength(e.rmsDeviationMm),
      rmsDeviationMm: e.rmsDeviationMm,
      maxDeviation: optLength(e.maxDeviationMm),
      maxDeviationMm: e.maxDeviationMm,
      outOfPlumb: optLength(e.outOfPlumbMm),
      outOfPlumbMm: e.outOfPlumbMm,
      measuredThickness: optLength(e.measuredThicknessMm),
      measuredThicknessMm: e.measuredThicknessMm,
      thicknessDelta: optLength(e.thicknessDeltaMm),
      thicknessDeltaMm: e.thicknessDeltaMm,
      facesSeen: e.facesSeen,
      elevationOffset: optLength(e.elevationOffsetMm),
      elevationOffsetMm: e.elevationOffsetMm,
      reasons,
      hasRecordedReason,
      reasonStatus,
      reasonSummary,
    };
  });

  const unmodeledPlanes: CompareScanUnmodeledPlane[] = geom.unmodeledPlanes.map((p) =>
    p.orientation === "vertical"
      ? {
          orientation: "vertical",
          cutElevation: mmLength(p.cutElevationMm),
          cutElevationMm: p.cutElevationMm,
          from: { x: mmLength(p.start.x), y: mmLength(p.start.y) },
          to: { x: mmLength(p.end.x), y: mmLength(p.end.y) },
          length: mmLength(p.lengthMm),
          lengthMm: p.lengthMm,
          thickness: p.thicknessMm === null ? null : mmLength(p.thicknessMm),
          thicknessMm: p.thicknessMm,
          faces: p.faces,
          residualMm: p.residualMm,
          confidence: p.confidence,
          pointCount: p.pointCount,
        }
      : {
          orientation: "horizontal",
          role: p.role,
          elevation: mmLength(p.elevationMm),
          elevationMm: p.elevationMm,
          residualMm: p.residualMm,
          pointCount: p.pointCount,
          bounds: p.boundsMm,
          outline: p.outlineMm.map((pt) => ({ x: mmLength(pt.x), y: mmLength(pt.y) })),
          outlineMm: p.outlineMm,
          areaMm2: p.areaMm2,
          confidence: p.confidence,
        },
  );

  const notes: string[] = [];
  if (cloud.synthetic) {
    notes.push(`Point cloud ${cloud.linkId} is marked synthetic (demo data, not a survey of a real building).`);
  }
  if (unverified > 0) {
    notes.push(`${unverified} element(s) had fewer than ${minPoints} scan points within ${lengthText(searchBandMm, extracted.unitSystem)} and are reported as unverified (not missing or demolished).`);
  }
  if (includeReasons && withoutRecordedReason > 0) {
    notes.push(`${withoutRecordedReason} out-of-tolerance element(s) have no recorded reason (question, field-verify record, divergence, finding decision, or determination).`);
  }
  const slice = sliceOf(ctx);
  if (includeReasons && slice && slice.complete !== true) {
    const kinds = slice.reads.kinds;
    const loadedReasons = kinds?.includes("question") && kinds?.includes("determination");
    if (!loadedReasons) {
      notes.push("Run loaded a partial model slice; recorded reasons reflect only records present in this run (declare reads: { all: true, pointClouds: true } to include every question and determination).");
    }
  }
  if (extracted.skippedOpenCeilings > 0) {
    notes.push(`Skipped ${extracted.skippedOpenCeilings} open-to-structure ceiling(s).`);
  }

  return {
    scan: cloud.linkId,
    tolerance: mmLength(toleranceMm),
    toleranceMm,
    maxTolerance: maxToleranceMm === undefined ? null : mmLength(maxToleranceMm),
    maxToleranceMm: maxToleranceMm ?? null,
    searchBand: mmLength(searchBandMm),
    searchBandMm,
    minPoints,
    include,
    counts: {
      total: elements.length,
      matches,
      outOfTolerance,
      unverified,
      unmodeled: unmodeledPlanes.length,
      withRecordedReason,
      withoutRecordedReason,
    },
    elements,
    unmodeledPlanes,
    notes,
  };
}

export type ScanProgressClassification =
  | "newly_present"
  | "newly_present_out_of_tolerance"
  | "already_present"
  | "still_absent"
  | "removed_or_occluded";

export type ScanProgressProposedStatus = "installed" | "inspected";

export interface CompareScanProgressSpec {
  /** Earlier linked point cloud id or unique label. */
  readonly beforeScan: string;
  /** Later linked point cloud id or unique label (must differ from `beforeScan`). */
  readonly afterScan: string;
  /** Optional explicit date or label for `beforeScan` (e.g. `"2026-05-01"`). Defaults to an ISO date embedded in the scan's label, if any. */
  readonly beforeDate?: string;
  /** Optional explicit date or label for `afterScan` (e.g. `"2026-06-01"`). Defaults to an ISO date embedded in the scan's label, if any. */
  readonly afterDate?: string;
  /** Optional explicit wall, slab, or ceiling element ids to compare. */
  readonly elementIds?: readonly string[];
  /** Optional level id or name filter. */
  readonly level?: string;
  /** Element kinds to compare (default `["wall", "slab", "ceiling"]`). */
  readonly kinds?: readonly ScanCompareElementKind[];
  /** Allowed face/surface deviation (default `15 mm`). */
  readonly tolerance?: Measure;
  /** Optional hard cap on largest single-point deviation for within-tolerance matches (must be `>= tolerance`). */
  readonly maxTolerance?: Measure;
  /** Distance from modeled faces/surfaces within which scan points associate (default `250 mm`, must be `>= tolerance`). */
  readonly searchBand?: Measure;
  /** Minimum associated scan points required to consider an element supported in a scan (default `10`). */
  readonly minPoints?: number;
  /** Minimum fraction (0 to 1) of an element's face/surface covered by scan points to treat it as present (default `0.1`). */
  readonly minCoverageRatio?: number;
  /** Status to propose for `newly_present` elements within tolerance (default `"installed"` — never auto-applied). */
  readonly proposedStatus?: ScanProgressProposedStatus;
  /** Carry through #2261 recorded reasons (questions, field-verify records, divergences, finding decisions, determinations) on compared elements (default `true`). */
  readonly includeReasons?: boolean;
}

export interface CompareScanProgressElement {
  readonly elementId: string;
  readonly kind: ScanCompareElementKind;
  readonly label: string;
  readonly levelId: string | null;
  readonly stageId: string | null;
  readonly stageName: string | null;
  readonly classification: ScanProgressClassification;
  /** Effective comparison status in `beforeScan` after applying `minPoints` and `minCoverageRatio`. */
  readonly beforeStatus: ScanCompareStatus;
  /** Effective comparison status in `afterScan` after applying `minPoints` and `minCoverageRatio`. */
  readonly afterStatus: ScanCompareStatus;
  readonly beforeSupportCount: number;
  readonly afterSupportCount: number;
  readonly beforeCoverage: number;
  readonly afterCoverage: number;
  readonly beforeRmsMm: number | null;
  readonly afterRmsMm: number | null;
  readonly beforeMaxDeviationMm: number | null;
  readonly afterMaxDeviationMm: number | null;
  readonly beforeSignedOffsetMm: number | null;
  readonly afterSignedOffsetMm: number | null;
  /** `afterRmsMm - beforeRmsMm` when supported in both scans; null otherwise. */
  readonly deviationDeltaMm: number | null;
  /** `afterSignedOffsetMm - beforeSignedOffsetMm` when supported in both scans (captures surface shift/settlement); null otherwise. */
  readonly signedOffsetDeltaMm: number | null;
  /** True for `already_present` elements whose tolerance status flipped or whose offset/RMS shifted beyond `tolerance`. */
  readonly deviationChanged: boolean;
  /** Current recorded install status in the model (`not_started`, `installed`, `inspected`). Never modified by this helper. */
  readonly installStatus: InstallStatus;
  /** Non-null if the element's stored install-status record could not be read. */
  readonly installStatusProblem: string | null;
  /** Linked #2261 recorded reasons (questions, field-verify records, divergences, finding decisions, determinations). */
  readonly reasons: readonly AsBuiltReason[];
  readonly hasRecordedReason: boolean;
  readonly reasonStatus: ScanCompareReasonStatus;
  readonly reasonSummary: string | null;
}

export interface ScanProgressUpdateEvidence {
  readonly beforeScanId: string;
  readonly afterScanId: string;
  readonly beforeDate: string | null;
  readonly afterDate: string | null;
  readonly beforeSupportCount: number;
  readonly afterSupportCount: number;
  readonly beforeCoverage: number;
  readonly afterCoverage: number;
  readonly afterRmsMm: number;
  readonly afterMaxDeviationMm: number;
  readonly toleranceMm: number;
}

export interface ScanProgressProposedUpdate {
  readonly elementId: string;
  readonly kind: ScanCompareElementKind;
  readonly label: string;
  readonly stageId: string | null;
  readonly stageName: string | null;
  readonly currentStatus: InstallStatus;
  readonly proposedStatus: ScanProgressProposedStatus;
  /** ISO `YYYY-MM-DD` derived from `afterDate` when valid (ready for `schedule.setInstallStatus`), else null. */
  readonly suggestedOn: string | null;
  readonly reason: string;
  readonly evidence: ScanProgressUpdateEvidence;
}

export interface ScanProgressSkippedUpdate {
  readonly elementId: string;
  readonly kind: ScanCompareElementKind;
  readonly label: string;
  readonly stageId: string | null;
  readonly stageName: string | null;
  readonly classification: ScanProgressClassification;
  readonly currentStatus: InstallStatus;
  readonly reason: string;
}

export interface ScanProgressCounts {
  readonly total: number;
  readonly newlyPresent: number;
  readonly newlyPresentOutOfTolerance: number;
  readonly alreadyPresent: number;
  readonly stillAbsent: number;
  readonly removedOrOccluded: number;
  readonly deviationChanged: number;
  readonly proposedUpdatesCount: number;
  readonly skippedUpdatesCount: number;
}

export interface ScanProgressStageRollup {
  readonly stageId: string;
  readonly stageName: string | null;
  readonly order: number | null;
  readonly plannedStart: string | null;
  readonly plannedFinish: string | null;
  readonly counts: ScanProgressCounts;
  readonly elementIds: readonly string[];
  readonly proposedElementIds: readonly string[];
}

export interface CompareScanProgressReport {
  readonly beforeScan: string;
  readonly afterScan: string;
  readonly beforeLabel: string;
  readonly afterLabel: string;
  readonly beforeDate: string | null;
  readonly afterDate: string | null;
  readonly kinds: readonly ScanCompareElementKind[];
  readonly tolerance: Measure;
  readonly toleranceMm: number;
  readonly maxTolerance: Measure | null;
  readonly maxToleranceMm: number | null;
  readonly searchBand: Measure;
  readonly searchBandMm: number;
  readonly minPoints: number;
  readonly minCoverageRatio: number;
  readonly proposedStatus: ScanProgressProposedStatus;
  readonly counts: ScanProgressCounts;
  readonly byStage: readonly ScanProgressStageRollup[];
  readonly elements: readonly CompareScanProgressElement[];
  readonly proposedStatusUpdates: readonly ScanProgressProposedUpdate[];
  readonly skippedForStatusUpdate: readonly ScanProgressSkippedUpdate[];
  readonly scope: string;
  readonly caveats: readonly string[];
}

const COMPARE_SCAN_PROGRESS_OPTIONS = knownOptionKeys<CompareScanProgressSpec>({
  beforeScan: true,
  afterScan: true,
  beforeDate: true,
  afterDate: true,
  elementIds: true,
  level: true,
  kinds: true,
  tolerance: true,
  maxTolerance: true,
  searchBand: true,
  minPoints: true,
  minCoverageRatio: true,
  proposedStatus: true,
  includeReasons: true,
});

function summarizeProgressCounts(
  rows: readonly CompareScanProgressElement[],
  proposedIds: ReadonlySet<string>,
): ScanProgressCounts {
  let newlyPresent = 0;
  let newlyPresentOutOfTolerance = 0;
  let alreadyPresent = 0;
  let stillAbsent = 0;
  let removedOrOccluded = 0;
  let deviationChanged = 0;
  let proposedUpdatesCount = 0;
  for (const r of rows) {
    if (r.classification === "newly_present") newlyPresent++;
    else if (r.classification === "newly_present_out_of_tolerance") newlyPresentOutOfTolerance++;
    else if (r.classification === "already_present") alreadyPresent++;
    else if (r.classification === "still_absent") stillAbsent++;
    else removedOrOccluded++;
    if (r.deviationChanged) deviationChanged++;
    if (proposedIds.has(r.elementId)) proposedUpdatesCount++;
  }
  return {
    total: rows.length,
    newlyPresent,
    newlyPresentOutOfTolerance,
    alreadyPresent,
    stillAbsent,
    removedOrOccluded,
    deviationChanged,
    proposedUpdatesCount,
    skippedUpdatesCount: rows.length - proposedUpdatesCount,
  };
}

/**
 * Compare two dated point-cloud scans (`beforeScan` and `afterScan`) over the same modeled walls, slabs, and ceilings
 * by reusing `compareScanToSurfaces` (#4670). Classifies each element honestly (`newly_present`,
 * `newly_present_out_of_tolerance`, `already_present`, `still_absent`, `removed_or_occluded`), preserves #2261
 * recorded reasons, rolls up by construction stage, and returns reviewable `proposedStatusUpdates` without ever
 * mutating `installStatus`. Apply selected updates explicitly via `schedule.setInstallStatus(ctx, ...)`.
 */
export function compareScanProgress(ctx: ScriptContext, spec: CompareScanProgressSpec): CompareScanProgressReport {
  const helper = "building.compareScanProgress";
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new ScriptRunError(`${helper} takes an options object.`);
  }
  assertKnownOptions(spec, COMPARE_SCAN_PROGRESS_OPTIONS, helper);

  if (typeof spec.beforeScan !== "string" || spec.beforeScan.trim() === "") {
    throw new ScriptRunError(`${helper}: beforeScan must be the non-empty id or unique label of the earlier linked point cloud.`);
  }
  if (typeof spec.afterScan !== "string" || spec.afterScan.trim() === "") {
    throw new ScriptRunError(`${helper}: afterScan must be the non-empty id or unique label of the later linked point cloud.`);
  }
  if (spec.beforeDate !== undefined && (typeof spec.beforeDate !== "string" || spec.beforeDate.trim() === "")) {
    throw new ScriptRunError(`${helper}: beforeDate must be a non-empty date or label string.`);
  }
  if (spec.afterDate !== undefined && (typeof spec.afterDate !== "string" || spec.afterDate.trim() === "")) {
    throw new ScriptRunError(`${helper}: afterDate must be a non-empty date or label string.`);
  }

  const toleranceMm = spec.tolerance === undefined ? 15 : lengthMm(spec.tolerance, "tolerance");
  if (!(toleranceMm > 0)) throw new ScriptRunError(`${helper}: tolerance must be greater than 0.`);

  const maxToleranceMm = spec.maxTolerance === undefined ? undefined : lengthMm(spec.maxTolerance, "maxTolerance");
  if (maxToleranceMm !== undefined && maxToleranceMm < toleranceMm) {
    throw new ScriptRunError(`${helper}: maxTolerance cannot be less than tolerance.`);
  }

  const searchBandMm = spec.searchBand === undefined ? 250 : lengthMm(spec.searchBand, "searchBand");
  if (!(searchBandMm > 0) || searchBandMm > 5000) {
    throw new ScriptRunError(`${helper}: searchBand must be greater than 0 and at most 5 m.`);
  }
  if (searchBandMm < toleranceMm) {
    throw new ScriptRunError(`${helper}: searchBand cannot be less than tolerance.`);
  }

  const minPoints = spec.minPoints === undefined ? 10 : spec.minPoints;
  if (!Number.isInteger(minPoints) || minPoints < 1) {
    throw new ScriptRunError(`${helper}: minPoints must be a positive integer.`);
  }

  const minCoverageRatio = spec.minCoverageRatio === undefined ? 0.1 : spec.minCoverageRatio;
  if (typeof minCoverageRatio !== "number" || !Number.isFinite(minCoverageRatio) || minCoverageRatio < 0 || minCoverageRatio > 1) {
    throw new ScriptRunError(`${helper}: minCoverageRatio must be a finite number between 0 and 1.`);
  }

  const proposedStatus: ScanProgressProposedStatus = spec.proposedStatus === undefined ? "installed" : spec.proposedStatus;
  if (proposedStatus !== "installed" && proposedStatus !== "inspected") {
    throw new ScriptRunError(`${helper}: proposedStatus must be "installed" or "inspected".`);
  }

  const includeReasons = spec.includeReasons === undefined ? true : spec.includeReasons;
  if (typeof includeReasons !== "boolean") {
    throw new ScriptRunError(`${helper}: includeReasons must be a boolean.`);
  }

  let kinds: ScanCompareElementKind[];
  if (spec.kinds === undefined) {
    kinds = ["wall", "slab", "ceiling"];
  } else {
    if (!Array.isArray(spec.kinds) || spec.kinds.length === 0) {
      throw new ScriptRunError(`${helper}: kinds must be a non-empty list of "wall", "slab", or "ceiling".`);
    }
    const seen = new Set<ScanCompareElementKind>();
    for (const k of spec.kinds) {
      if (typeof k !== "string" || !VALID_COMPARE_KINDS.has(k)) {
        throw new ScriptRunError(`${helper}: unknown kind ${JSON.stringify(k)}; use "wall", "slab", or "ceiling".`);
      }
      seen.add(k as ScanCompareElementKind);
    }
    kinds = [...seen];
  }
  const kindSet = new Set<ScanCompareElementKind>(kinds);

  let explicitIds: readonly string[] | undefined;
  if (spec.elementIds !== undefined) {
    if (!Array.isArray(spec.elementIds) || spec.elementIds.length === 0) {
      throw new ScriptRunError(`${helper}: elementIds must be a non-empty list of element ids.`);
    }
    for (const id of spec.elementIds) {
      if (typeof id !== "string" || id.trim() === "") {
        throw new ScriptRunError(`${helper}: every entry in elementIds must be a non-empty string.`);
      }
    }
    explicitIds = [...new Set(spec.elementIds)];
  }

  if (spec.level !== undefined && (typeof spec.level !== "string" || spec.level.trim() === "")) {
    throw new ScriptRunError(`${helper}: level must be a non-empty level id or name.`);
  }

  const beforeCloud = resolveScanCloud(ctx, spec.beforeScan.trim(), "beforeScan", helper);
  const afterCloud = resolveScanCloud(ctx, spec.afterScan.trim(), "afterScan", helper);
  if (beforeCloud.linkId === afterCloud.linkId) {
    throw new ScriptRunError(
      `${helper}: beforeScan and afterScan resolve to the same linked point cloud (${JSON.stringify(beforeCloud.linkId)}); pass two distinct dated scans.`,
    );
  }

  const beforeDate = spec.beforeDate !== undefined ? spec.beforeDate.trim() : extractIsoDateFromLabel(beforeCloud.label);
  const afterDate = spec.afterDate !== undefined ? spec.afterDate.trim() : extractIsoDateFromLabel(afterCloud.label);
  if (beforeDate !== null && afterDate !== null && isPlannedDate(beforeDate) && isPlannedDate(afterDate) && afterDate < beforeDate) {
    throw new ScriptRunError(
      `${helper}: afterDate (${afterDate}) precedes beforeDate (${beforeDate}); pass the earlier scan as beforeScan and the later scan as afterScan.`,
    );
  }

  const extracted = onWorking(ctx, helper, (model) => {
    let filterLevelId: string | null = null;
    if (spec.level !== undefined) {
      const lvl = levelOf(ctx, spec.level, `${helper}: level`);
      const el = model.elements[lvl];
      if (!isLiveElement(el) || el.kind !== "level") {
        throw new ScriptRunError(`${helper}: no level ${JSON.stringify(spec.level)} in this model.`);
      }
      filterLevelId = String(el.id);
    }

    const targets: BimElement[] = [];
    let skippedOpenCeilings = 0;

    if (explicitIds) {
      for (const id of explicitIds) {
        const el = model.elements[id];
        if (!isLiveElement(el)) throw new ScriptRunError(`${helper}: no live element ${JSON.stringify(id)} in this model.`);
        if (!VALID_COMPARE_KINDS.has(el.kind)) {
          throw new ScriptRunError(`${helper}: element ${JSON.stringify(id)} has kind ${JSON.stringify(el.kind)}; only wall, slab, and ceiling are supported.`);
        }
        if (!kindSet.has(el.kind as ScanCompareElementKind)) continue;
        if (filterLevelId !== null) {
          const elLevel = levelOfElement(model.elements, el);
          if (elLevel?.id !== filterLevelId) continue;
        }
        targets.push(el);
      }
    } else {
      for (const raw of Object.values(model.elements)) {
        if (!isLiveElement(raw)) continue;
        if (!kindSet.has(raw.kind as ScanCompareElementKind)) continue;
        if (raw.kind === "ceiling" && isOpenToStructure(raw as Ceiling)) {
          skippedOpenCeilings++;
          continue;
        }
        if (filterLevelId !== null) {
          const elLevel = levelOfElement(model.elements, raw);
          if (elLevel?.id !== filterLevelId) continue;
        }
        targets.push(raw);
      }
    }

    const walls: ScanCompareWallInput[] = [];
    const surfaces: ScanCompareSurfaceInput[] = [];
    const installById = new Map<string, { readonly status: InstallStatus; readonly problem: string | null }>();

    for (const el of targets) {
      const id = String(el.id);
      const level = levelOfElement(model.elements, el);
      const levelId = level ? String(level.id) : null;
      const z = level?.elevationMm ?? 0;
      const label = scanElementLabel(el);

      const installRead = readInstallRecord(el);
      installById.set(id, {
        status: "record" in installRead ? installStatusOn(installRead.record) : "not_started",
        problem: "problem" in installRead ? installRead.problem : null,
      });

      if (el.kind === "wall") {
        const w = el as Wall;
        const profile = wallBodyProfile(w);
        const path = w.placement?.kind === "path" ? w.placement : undefined;
        const base = profile ? Math.min(...profile.map((p) => p.baseMm)) : (path?.offsetMm ?? 0);
        const top = profile ? Math.max(...profile.map((p) => p.topMm)) : base + w.height;
        walls.push({
          id,
          label,
          levelId,
          start: w.start,
          end: w.end,
          thicknessMm: w.thickness,
          baseMm: z + base,
          topMm: z + top,
          ...(path ? { path } : {}),
          ...(profile ? { profile: profile.map((p) => ({ ...p, baseMm: z + p.baseMm, topMm: z + p.topMm })) } : {}),
        });
      } else if (el.kind === "slab") {
        const slab = readableSlab(el as Slab, "drawing");
        if (!slab || slab.outline.length < 3) continue;
        const top = slabTop(slab);
        const holes = slab.placement?.kind === "area" ? slab.placement.holes : undefined;
        surfaces.push({
          id,
          kind: "slab",
          label,
          levelId,
          outline: slab.outline,
          ...(holes?.length ? { holes } : {}),
          elevationMm: z + top.topMm,
          ...(top.tilt ? { tilt: top.tilt } : {}),
          thicknessMm: slab.thickness,
        });
      } else if (el.kind === "ceiling") {
        const c = el as Ceiling;
        if (c.outline.length < 3) continue;
        const slope = ceilingSlope(c);
        let tilt: Tilt | undefined;
        if (slope) {
          const rad = (slope.directionDeg * Math.PI) / 180;
          tilt = {
            at: ceilingReference(c),
            rise: { x: Math.cos(rad) * slope.pitch, y: Math.sin(rad) * slope.pitch },
          };
        }
        surfaces.push({
          id,
          kind: "ceiling",
          label,
          levelId,
          outline: c.outline,
          ...(c.holes?.length ? { holes: c.holes } : {}),
          elevationMm: z + c.heightMm,
          ...(tilt ? { tilt } : {}),
          ...(c.thicknessMm !== undefined ? { thicknessMm: c.thicknessMm } : {}),
        });
      }
    }

    const stages = constructionStages(model.elements);
    const stageMetaById = new Map(
      stages.map((s) => [
        String(s.id),
        {
          stageId: String(s.id),
          stageName: s.stage.name,
          order: s.stage.order,
          plannedStart: s.stage.plannedStart ?? null,
          plannedFinish: s.stage.plannedFinish ?? null,
        },
      ]),
    );
    const members = stageMembersOf(model.elements);
    const stageIdByElement = new Map<string, string>();
    for (const [sid, elIds] of members.byStage.entries()) {
      for (const elId of elIds) {
        stageIdByElement.set(elId, sid);
      }
    }

    const targetIds = [...walls.map((w) => w.id), ...surfaces.map((s) => s.id)];
    const reasonsByElement: ReadonlyMap<string, readonly AsBuiltReason[]> =
      includeReasons && targetIds.length > 0
        ? recordedReasonsForElements(model, targetIds)
        : new Map();

    return {
      walls,
      surfaces,
      skippedOpenCeilings,
      unitSystem: unitSystemOf(model),
      installById,
      stageMetaById,
      stageIdByElement,
      reasonsByElement,
    };
  });

  const sharedCompareOpts = {
    toleranceMm,
    ...(maxToleranceMm !== undefined ? { maxToleranceMm } : {}),
    searchBandMm,
    minPoints,
    includeUnmodeled: false,
    detectUnmodeledVertical: false,
    detectUnmodeledHorizontal: false,
  } as const;

  const beforeGeom = compareScanToSurfaces(beforeCloud.points, extracted.walls, extracted.surfaces, {
    ...sharedCompareOpts,
    gapMm: Math.max(250, 2 * beforeCloud.voxelMm),
  });
  const afterGeom = compareScanToSurfaces(afterCloud.points, extracted.walls, extracted.surfaces, {
    ...sharedCompareOpts,
    gapMm: Math.max(250, 2 * afterCloud.voxelMm),
  });

  const afterById = new Map(afterGeom.elements.map((e) => [e.elementId, e] as const));
  const suggestedOn = afterDate !== null && isPlannedDate(afterDate) ? afterDate : null;
  const fmtLen = (v: number): string => lengthText(v, extracted.unitSystem);
  const tolText = fmtLen(toleranceMm);

  const elements: CompareScanProgressElement[] = [];
  const proposedStatusUpdates: ScanProgressProposedUpdate[] = [];
  const skippedForStatusUpdate: ScanProgressSkippedUpdate[] = [];
  const proposedIdSet = new Set<string>();

  for (const b of beforeGeom.elements) {
    const a = afterById.get(b.elementId);
    if (!a) continue;

    const beforeSupported = b.status !== "unverified" && b.coverage >= minCoverageRatio;
    const afterSupported = a.status !== "unverified" && a.coverage >= minCoverageRatio;
    const beforeStatus: ScanCompareStatus = beforeSupported ? b.status : "unverified";
    const afterStatus: ScanCompareStatus = afterSupported ? a.status : "unverified";

    let classification: ScanProgressClassification;
    if (!beforeSupported && afterSupported) {
      classification = afterStatus === "matches" ? "newly_present" : "newly_present_out_of_tolerance";
    } else if (beforeSupported && afterSupported) {
      classification = "already_present";
    } else if (beforeSupported && !afterSupported) {
      classification = "removed_or_occluded";
    } else {
      classification = "still_absent";
    }

    let deviationDeltaMm: number | null = null;
    let signedOffsetDeltaMm: number | null = null;
    let deviationChanged = false;
    if (
      beforeSupported &&
      afterSupported &&
      b.rmsDeviationMm !== null &&
      a.rmsDeviationMm !== null &&
      b.signedOffsetMm !== null &&
      a.signedOffsetMm !== null
    ) {
      deviationDeltaMm = round1(a.rmsDeviationMm - b.rmsDeviationMm);
      signedOffsetDeltaMm = round1(a.signedOffsetMm - b.signedOffsetMm);
      deviationChanged =
        beforeStatus !== afterStatus ||
        Math.abs(signedOffsetDeltaMm) > toleranceMm ||
        Math.abs(deviationDeltaMm) > toleranceMm;
    }

    const installInfo = extracted.installById.get(b.elementId) ?? { status: "not_started" as InstallStatus, problem: null };
    const stageId = extracted.stageIdByElement.get(b.elementId) ?? null;
    const stageMeta = stageId !== null ? extracted.stageMetaById.get(stageId) : undefined;
    const stageName = stageMeta?.stageName ?? null;

    let reasons: readonly AsBuiltReason[] = [];
    let hasRecordedReason = false;
    let reasonStatus: ScanCompareReasonStatus = includeReasons ? "not_applicable" : "not_checked";
    let reasonSummary: string | null = null;

    if (includeReasons) {
      reasons = extracted.reasonsByElement.get(b.elementId) ?? [];
      hasRecordedReason = reasons.length > 0;
      const needsReason =
        classification === "newly_present_out_of_tolerance" ||
        (classification === "already_present" && (afterStatus === "out_of_tolerance" || deviationChanged));
      if (hasRecordedReason) {
        reasonStatus = "recorded";
        reasonSummary = reasons.map((r) => `${r.label} (${r.status}): ${r.summary}`).join("; ");
      } else if (needsReason) {
        reasonStatus = NO_RECORDED_REASON;
        reasonSummary = NO_RECORDED_REASON;
      }
    }

    const row: CompareScanProgressElement = {
      elementId: b.elementId,
      kind: b.kind,
      label: b.label,
      levelId: b.levelId,
      stageId,
      stageName,
      classification,
      beforeStatus,
      afterStatus,
      beforeSupportCount: b.pointCount,
      afterSupportCount: a.pointCount,
      beforeCoverage: b.coverage,
      afterCoverage: a.coverage,
      beforeRmsMm: b.rmsDeviationMm,
      afterRmsMm: a.rmsDeviationMm,
      beforeMaxDeviationMm: b.maxDeviationMm,
      afterMaxDeviationMm: a.maxDeviationMm,
      beforeSignedOffsetMm: b.signedOffsetMm,
      afterSignedOffsetMm: a.signedOffsetMm,
      deviationDeltaMm,
      signedOffsetDeltaMm,
      deviationChanged,
      installStatus: installInfo.status,
      installStatusProblem: installInfo.problem,
      reasons,
      hasRecordedReason,
      reasonStatus,
      reasonSummary,
    };
    elements.push(row);

    if (classification === "newly_present") {
      if (installInfo.problem !== null) {
        skippedForStatusUpdate.push({
          elementId: b.elementId,
          kind: b.kind,
          label: b.label,
          stageId,
          stageName,
          classification,
          currentStatus: installInfo.status,
          reason: `Existing install-status record cannot be read (${installInfo.problem}); inspect and repair before updating.`,
        });
      } else if (installInfo.status === "inspected") {
        skippedForStatusUpdate.push({
          elementId: b.elementId,
          kind: b.kind,
          label: b.label,
          stageId,
          stageName,
          classification,
          currentStatus: installInfo.status,
          reason: "Already recorded as inspected; scan comparison will not overwrite or downgrade existing status.",
        });
      } else if (installInfo.status === proposedStatus) {
        skippedForStatusUpdate.push({
          elementId: b.elementId,
          kind: b.kind,
          label: b.label,
          stageId,
          stageName,
          classification,
          currentStatus: installInfo.status,
          reason: `Already recorded as ${installInfo.status}; no status update needed.`,
        });
      } else {
        proposedIdSet.add(b.elementId);
        proposedStatusUpdates.push({
          elementId: b.elementId,
          kind: b.kind,
          label: b.label,
          stageId,
          stageName,
          currentStatus: installInfo.status,
          proposedStatus,
          suggestedOn,
          reason: `Newly matched within ${tolText} tolerance in ${afterCloud.linkId} (${a.pointCount} pts, coverage ${a.coverage}, RMS ${fmtLen(a.rmsDeviationMm ?? 0)}, max ${fmtLen(a.maxDeviationMm ?? 0)}); unobserved in ${beforeCloud.linkId} (${b.pointCount} pts, coverage ${b.coverage}). Review and apply explicitly via schedule.setInstallStatus.`,
          evidence: {
            beforeScanId: beforeCloud.linkId,
            afterScanId: afterCloud.linkId,
            beforeDate,
            afterDate,
            beforeSupportCount: b.pointCount,
            afterSupportCount: a.pointCount,
            beforeCoverage: b.coverage,
            afterCoverage: a.coverage,
            afterRmsMm: a.rmsDeviationMm ?? 0,
            afterMaxDeviationMm: a.maxDeviationMm ?? 0,
            toleranceMm,
          },
        });
      }
    } else if (classification === "newly_present_out_of_tolerance") {
      skippedForStatusUpdate.push({
        elementId: b.elementId,
        kind: b.kind,
        label: b.label,
        stageId,
        stageName,
        classification,
        currentStatus: installInfo.status,
        reason: `Newly present in ${afterCloud.linkId} (${a.pointCount} pts), but exceeds ${tolText} tolerance (RMS ${a.rmsDeviationMm === null ? "?" : fmtLen(a.rmsDeviationMm)}, max ${a.maxDeviationMm === null ? "?" : fmtLen(a.maxDeviationMm)}); requires review before recording ${proposedStatus}.`,
      });
    } else if (classification === "removed_or_occluded") {
      skippedForStatusUpdate.push({
        elementId: b.elementId,
        kind: b.kind,
        label: b.label,
        stageId,
        stageName,
        classification,
        currentStatus: installInfo.status,
        reason: `Matched in ${beforeCloud.linkId} (${b.pointCount} pts) but unobserved in ${afterCloud.linkId} (${a.pointCount} pts); a scan alone cannot distinguish demolition/removal from occlusion or scaffolding.`,
      });
    } else if (classification === "already_present") {
      const reason =
        installInfo.status === "installed" || installInfo.status === "inspected"
          ? `Already present in both scans and already recorded as ${installInfo.status}.`
          : afterStatus === "out_of_tolerance"
            ? `Already present in both scans and exceeds ${tolText} tolerance in ${afterCloud.linkId} (RMS ${a.rmsDeviationMm === null ? "?" : fmtLen(a.rmsDeviationMm)}); requires review before updating install status.`
            : `Already present in both scans (not newly added between ${beforeCloud.linkId} and ${afterCloud.linkId}); review existing progress before recording ${proposedStatus}.`;
      skippedForStatusUpdate.push({
        elementId: b.elementId,
        kind: b.kind,
        label: b.label,
        stageId,
        stageName,
        classification,
        currentStatus: installInfo.status,
        reason,
      });
    } else {
      skippedForStatusUpdate.push({
        elementId: b.elementId,
        kind: b.kind,
        label: b.label,
        stageId,
        stageName,
        classification,
        currentStatus: installInfo.status,
        reason: `Insufficient scan support in both ${beforeCloud.linkId} (${b.pointCount} pts, coverage ${b.coverage}) and ${afterCloud.linkId} (${a.pointCount} pts, coverage ${a.coverage}); element may not be built yet or may be occluded in both scans.`,
      });
    }
  }

  const counts = summarizeProgressCounts(elements, proposedIdSet);

  const byStageMap = new Map<string, CompareScanProgressElement[]>();
  for (const row of elements) {
    if (row.stageId === null) continue;
    let bucket = byStageMap.get(row.stageId);
    if (!bucket) {
      bucket = [];
      byStageMap.set(row.stageId, bucket);
    }
    bucket.push(row);
  }

  const byStage: ScanProgressStageRollup[] = [...byStageMap.entries()]
    .map(([stageId, rows]) => {
      const meta = extracted.stageMetaById.get(stageId);
      return {
        stageId,
        stageName: meta?.stageName ?? null,
        order: meta?.order ?? null,
        plannedStart: meta?.plannedStart ?? null,
        plannedFinish: meta?.plannedFinish ?? null,
        counts: summarizeProgressCounts(rows, proposedIdSet),
        elementIds: rows.map((r) => r.elementId),
        proposedElementIds: rows.filter((r) => proposedIdSet.has(r.elementId)).map((r) => r.elementId),
      };
    })
    .sort((x, y) => {
      const ox = x.order ?? Number.MAX_SAFE_INTEGER;
      const oy = y.order ?? Number.MAX_SAFE_INTEGER;
      return ox - oy || x.stageId.localeCompare(y.stageId);
    });

  const beforeTag = beforeDate ? `${beforeCloud.linkId} (${beforeDate})` : beforeCloud.linkId;
  const afterTag = afterDate ? `${afterCloud.linkId} (${afterDate})` : afterCloud.linkId;
  const scope = `Read-only progress comparison of ${counts.total} modeled element(s) (${kinds.join(", ")}) between beforeScan ${beforeTag} and afterScan ${afterTag} at ${tolText} tolerance (minPoints=${minPoints}, minCoverageRatio=${minCoverageRatio}). Never writes installStatus; apply selected proposedStatusUpdates explicitly via schedule.setInstallStatus(ctx, ...).`;

  const caveats: string[] = [
    "Read-only proposal: building.compareScanProgress never writes installStatus. Review proposedStatusUpdates and apply selected elements explicitly through schedule.setInstallStatus(ctx, ids, { status, on, by }) under normal preview-before-apply.",
    "Point clouds capture visible line-of-sight surfaces only: elements classified as still_absent or removed_or_occluded may be hidden behind scaffolding, formwork, equipment, or finishes rather than unbuilt or demolished.",
  ];
  if (beforeCloud.synthetic || afterCloud.synthetic) {
    const syn = [beforeCloud, afterCloud].filter((c) => c.synthetic).map((c) => c.linkId);
    caveats.push(`Synthetic point cloud(s) (${syn.join(", ")}) are demo data, not a survey of a real building.`);
  }
  if (proposedStatus === "inspected") {
    caveats.push("proposedStatus is \"inspected\": point-cloud geometry shows physical presence only and never substitutes for formal inspection sign-off.");
  }
  if (counts.newlyPresentOutOfTolerance > 0) {
    caveats.push(`${counts.newlyPresentOutOfTolerance} newly present element(s) exceeded tolerance and were withheld from proposedStatusUpdates for field review.`);
  }
  if (counts.removedOrOccluded > 0) {
    caveats.push(`${counts.removedOrOccluded} element(s) matched in ${beforeCloud.linkId} but were unobserved in ${afterCloud.linkId} (classified removed_or_occluded; cannot distinguish removal from occlusion).`);
  }
  if (counts.deviationChanged > 0) {
    caveats.push(`${counts.deviationChanged} already-present element(s) shifted or changed tolerance status between scans (see deviationDeltaMm and signedOffsetDeltaMm).`);
  }
  if (beforeDate === null || afterDate === null) {
    caveats.push("One or both scan dates were not supplied or embedded in link labels; pass beforeDate and afterDate (YYYY-MM-DD) to carry suggestedOn into status proposals.");
  }
  const slice = sliceOf(ctx);
  if (slice && slice.complete !== true) {
    const loadedKinds = slice.reads.kinds ?? [];
    const hasStages = loadedKinds.includes("construction_stage");
    const hasReasons = loadedKinds.includes("question") && loadedKinds.includes("determination");
    if (!hasStages || (includeReasons && !hasReasons)) {
      caveats.push("Run loaded a partial model slice; stage names and #2261 recorded reasons reflect only records present in this run (declare reads: { all: true, pointClouds: true } for full context).");
    }
  }
  if (extracted.skippedOpenCeilings > 0) {
    caveats.push(`Skipped ${extracted.skippedOpenCeilings} open-to-structure ceiling(s).`);
  }

  return {
    beforeScan: beforeCloud.linkId,
    afterScan: afterCloud.linkId,
    beforeLabel: beforeCloud.label,
    afterLabel: afterCloud.label,
    beforeDate,
    afterDate,
    kinds,
    tolerance: mmLength(toleranceMm),
    toleranceMm,
    maxTolerance: maxToleranceMm === undefined ? null : mmLength(maxToleranceMm),
    maxToleranceMm: maxToleranceMm ?? null,
    searchBand: mmLength(searchBandMm),
    searchBandMm,
    minPoints,
    minCoverageRatio,
    proposedStatus,
    counts,
    byStage,
    elements,
    proposedStatusUpdates,
    skippedForStatusUpdate,
    scope,
    caveats,
  };
}
