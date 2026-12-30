import { canonicalBytes, modelToShared, payloadDigest, resolveUnderlayFrame, resolveUnderlayVectors, SITE_ID, siteOf, underlayPointToModel3d, type ModelState, type SharedCoordinates } from "@permitzip/bim-kernel";
import { measureIn, type Measure } from "@permitzip/bim-units";

export interface UnderlayControlReviewSpec {
  readonly underlayId: string;
  readonly crsCode: string;
  readonly horizontalDatum: string;
  readonly verticalDatum: string;
  readonly tolerance: Measure;
  /** Source coordinates in CAD drawing units or vector PDF page points. */
  readonly controls: readonly { readonly benchmarkId: string; readonly source: { readonly x: number; readonly y: number; readonly z?: number } }[];
  /** Digest returned by an earlier review. Unrelated model revisions do not invalidate it. */
  readonly expectedBasisDigest?: string;
}

export interface UnderlayControlReview {
  readonly modelRevision: number;
  readonly underlayId: string;
  readonly basisDigest: string;
  readonly status: "aligned" | "mismatch" | "insufficient_controls" | "stale_basis";
  readonly sourceEvidence: "stored_underlay_vectors";
  readonly sourceUnit: string;
  readonly toleranceMm: number;
  readonly controls: readonly {
    readonly benchmarkId: string;
    readonly status: "within_tolerance" | "outside_tolerance" | "missing_source_point" | "missing_benchmark";
    readonly actualSharedMm?: SharedCoordinates;
    readonly expectedSharedMm?: SharedCoordinates;
    readonly residualMm?: number;
  }[];
}

const pointKey = (x: number, y: number, z: number) => JSON.stringify([x, y, z]);
const order = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;

/** Reuse the native underlay transform and site frame, never a second survey/calibration solver. */
export function underlayControlReview(model: ModelState, spec: UnderlayControlReviewSpec): UnderlayControlReview {
  const toleranceMm = measureIn(spec.tolerance, "mm");
  if (!Number.isFinite(toleranceMm) || toleranceMm <= 0) throw new Error("Choose a positive control tolerance.");
  if (spec.controls.length < 2 || spec.controls.length > 32) throw new Error("Choose two to thirty-two distinct control points.");
  if (spec.expectedBasisDigest !== undefined && !/^sha256:[a-f0-9]{64}$/.test(spec.expectedBasisDigest)) {
    throw new Error("Use the earlier control review’s exact basis digest.");
  }
  const site = siteOf(model);
  const crs = site.crs;
  if (model.elements[SITE_ID]?.kind !== "site" || !crs?.crsCode || !crs.horizontalDatum || !crs.verticalDatum
    || crs.crsCode !== spec.crsCode || crs.horizontalDatum !== spec.horizontalDatum || crs.verticalDatum !== spec.verticalDatum) {
    throw new Error("Read the saved site and use its exact CRS, horizontal datum and vertical datum.");
  }
  if (crs.gridScaleFactor !== undefined && crs.gridScaleFactor !== 1) throw new Error("This review needs the native 1:1 shared frame. Grid-scale conversion is not checked.");
  const u = model.elements[spec.underlayId];
  if (u?.kind !== "drawing_underlay" || u.source.format === "image" || !u.calibration || (u.placement && u.placement.kind !== "level")) {
    throw new Error("Choose a calibrated CAD or vector PDF drawing on a level.");
  }
  const resolved = resolveUnderlayVectors(model.elements, u);
  if (resolved.status === "missing") throw new Error(resolved.reason);
  if (resolved.status === "none") throw new Error("Choose a calibrated CAD or vector PDF drawing on a level.");
  const vectors = resolved.vectors;
  const levelId = u.placement?.levelId ?? u.levelId;
  if (model.elements[levelId]?.kind !== "level") throw new Error("Read the drawing’s host level before reviewing controls.");
  const frame = resolveUnderlayFrame(model.elements, u);
  if (!frame) throw new Error("The drawing’s saved placement is not available.");
  const sourceUnit = u.source.format === "pdf" ? "pdf-point" : vectors.cadUnit;
  if (!sourceUnit) throw new Error("Confirm the CAD drawing’s source unit before reviewing controls.");
  const controls = spec.controls.map(({ benchmarkId, source }) => ({ benchmarkId, x: source.x, y: source.y, z: source.z ?? 0 }))
    .sort((a, b) => order(a.benchmarkId, b.benchmarkId));
  if (new Set(controls.map((c) => c.benchmarkId)).size !== controls.length
    || new Set(controls.map((c) => pointKey(c.x, c.y, c.z))).size !== controls.length
    || controls.some((c) => !c.benchmarkId.trim() || ![c.x, c.y, c.z].every(Number.isFinite) || (sourceUnit === "pdf-point" && c.z !== 0))) {
    throw new Error("Give each control a distinct benchmark and finite drawing endpoint. PDF controls sit on the page.");
  }
  const sitesById = new Map((crs.benchmarks ?? []).map((b) => [b.id, b]));
  const basisDigest = payloadDigest(canonicalBytes({
    kind: "underlay-control-review/v1", modelId: model.modelId, underlayId: u.id, source: u.source, vectors,
    frame, calibration: u.calibration,
    site: { basePoint: site.basePoint, basePointShared: site.basePointShared, trueNorthDeg: site.trueNorthDeg, crs: crs.crsCode, horizontalDatum: crs.horizontalDatum, verticalDatum: crs.verticalDatum },
    controls: controls.map((c) => ({ ...c, benchmark: sitesById.get(c.benchmarkId) ?? null })),
    toleranceMm,
  }));
  const endpoints = new Set<string>();
  for (const [ax, ay, bx, by] of vectors.segments) {
    endpoints.add(pointKey(ax, ay, 0));
    endpoints.add(pointKey(bx, by, 0));
  }
  for (const [ax, ay, az, bx, by, bz] of vectors.segments3d ?? []) {
    endpoints.add(pointKey(ax, ay, az));
    endpoints.add(pointKey(bx, by, bz));
  }
  const results: UnderlayControlReview["controls"][number][] = [];
  for (const c of controls) {
    const benchmark = sitesById.get(c.benchmarkId);
    if (!benchmark || benchmark.eastingMm === undefined || benchmark.northingMm === undefined) {
      results.push({ benchmarkId: c.benchmarkId, status: "missing_benchmark" });
      continue;
    }
    if (!endpoints.has(pointKey(c.x, c.y, c.z))) {
      results.push({ benchmarkId: c.benchmarkId, status: "missing_source_point" });
      continue;
    }
    const expectedSharedMm = { eastWest: benchmark.eastingMm, northSouth: benchmark.northingMm, elevation: benchmark.elevationMm };
    const actualSharedMm = modelToShared(site, underlayPointToModel3d(frame, u.calibration, c, c.z));
    const residualMm = Math.hypot(actualSharedMm.eastWest - expectedSharedMm.eastWest, actualSharedMm.northSouth - expectedSharedMm.northSouth, actualSharedMm.elevation - expectedSharedMm.elevation);
    results.push({ benchmarkId: c.benchmarkId, status: residualMm <= toleranceMm ? "within_tolerance" : "outside_tolerance", expectedSharedMm, actualSharedMm, residualMm });
  }
  const baseline = results.some((a) => results.some((b) => a.actualSharedMm && b.actualSharedMm
    && Math.hypot(a.actualSharedMm.eastWest - b.actualSharedMm.eastWest, a.actualSharedMm.northSouth - b.actualSharedMm.northSouth) > 2 * toleranceMm));
  const status = spec.expectedBasisDigest !== undefined && spec.expectedBasisDigest !== basisDigest ? "stale_basis"
    : results.some((c) => c.status === "outside_tolerance") ? "mismatch"
    : !baseline || results.some((c) => c.status !== "within_tolerance") ? "insufficient_controls" : "aligned";
  return { modelRevision: model.revision, underlayId: spec.underlayId, basisDigest, status, sourceEvidence: "stored_underlay_vectors", sourceUnit, toleranceMm, controls: results };
}
