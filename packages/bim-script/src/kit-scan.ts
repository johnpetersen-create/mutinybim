import {
  fitWallCandidates,
  lengthText,
  levelOf as levelOfElement,
  scanCut,
  scanWallDeviation,
  unitSystemOf,
  wallBodyProfile,
  type ScanBasis,
  type ScanCloud,
  type ScanCrsCitation,
  type ScanUnit,
  type Wall,
  type WallDeviation,
} from "@permitzip/bim-kernel";
import { measure, measureIn, type Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { levelOf } from "./levels";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { ScriptReadError } from "./slice";
import { onWorking, sliceOf } from "./working";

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
