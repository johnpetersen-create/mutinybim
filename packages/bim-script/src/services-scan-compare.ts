// SPDX-License-Identifier: Apache-2.0
import type { ModelState, ScanCloud, Vec2 } from "@permitzip/bim-kernel";
import {
  compareScannedServicesInZone,
  elementShape,
  SERVICES_SCAN_DEFAULT_MIN_POINTS,
  SERVICES_SCAN_DEFAULT_SEARCH_RADIUS_MM,
  SERVICES_SCAN_DEFAULT_TOLERANCE_MM,
  ServicesInZoneError,
  ServicesScanCompareError,
  type P3,
  type ScannedServiceStatus,
  type ServicesInZonePlanRegionMm,
  type ServicesInZoneSpec,
} from "@permitzip/bim-lint";
import { measure, measureIn, type Measure } from "@permitzip/bim-units";
import type { ScriptContext } from "./context";
import type { PlanPoint } from "./kit-building";
import type { Point3Spec } from "./kit-documents";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import type {
  ServiceInZone,
  ServicesInPlanRegion,
  ServicesInRegion,
  ServicesInResult,
  ServicesInSpec,
} from "./services-in";
import { ScriptReadError } from "./slice";
import { onCompleteWorking, ScriptBuildError, sliceOf } from "./working";

/** Options for `checks.compareScannedServices`: cut/core zone, linked point cloud id, and comparison thresholds. */
export interface CompareScannedServicesSpec {
  /** Cut or core zone: wall, wall opening, floor slab, floor opening, ceiling plenum, or 3D box (same shape as `checks.servicesIn`). */
  readonly zone: ServicesInSpec;
  /** Linked point-cloud id (as listed by `building.scanLinks`; requires `reads: { all: true, pointClouds: true }` or that id in `reads.pointClouds`). */
  readonly scan: string;
  /** Distance from a modeled service body within which scan points confirm its modeled position (default 1 in. / 25.4 mm). */
  readonly tolerance?: Measure;
  /** Wider search envelope around each modeled service to detect a shifted/relocated run (default 300 mm; must be >= tolerance). */
  readonly searchRadius?: Measure;
  /** Minimum scan points required to confirm a service, classify it as shifted, or report an unmodeled cluster (integer >= 1, default 5). */
  readonly minPoints?: number;
}

export interface ScannedServiceOffset {
  readonly dx: Measure;
  readonly dy: Measure;
  readonly dz: Measure;
}

export interface ScannedServicePoint3 {
  readonly x: Measure;
  readonly y: Measure;
  readonly z: Measure;
}

export interface ScannedServiceResult {
  readonly service: ServiceInZone;
  readonly status: ScannedServiceStatus;
  readonly pointCount: number;
  readonly meanDeviation: Measure | null;
  readonly maxDeviation: Measure | null;
  readonly shiftDistance: Measure | null;
  readonly offset: ScannedServiceOffset | null;
  readonly scannedCenter: ScannedServicePoint3 | null;
  readonly message: string;
}

export interface UnmodeledScanClusterResult {
  readonly id: string;
  readonly pointCount: number;
  readonly center: ScannedServicePoint3;
  readonly bounds: { readonly min: ScannedServicePoint3; readonly max: ScannedServicePoint3 };
  readonly warning: string;
}

export interface CompareScannedServicesResult {
  readonly zone: ServicesInResult["zone"];
  readonly margin: Measure;
  readonly tolerance: Measure;
  readonly searchRadius: Measure;
  readonly minPoints: number;
  readonly scan: {
    readonly linkId: string;
    readonly label: string;
    readonly synthetic: boolean;
    readonly totalPoints: number;
    readonly samplePoints: number;
    readonly sampleSpacing: Measure;
    readonly pointsInZone: number;
  };
  readonly counts: {
    readonly confirmed: number;
    readonly shifted: number;
    readonly unverified: number;
    readonly unmodeled: number;
  };
  readonly services: readonly ScannedServiceResult[];
  readonly unmodeled: readonly UnmodeledScanClusterResult[];
  readonly notChecked: ServicesInResult["notChecked"];
  readonly note: string;
}

const COMPARE_KEYS = knownOptionKeys<CompareScannedServicesSpec>({
  zone: true,
  scan: true,
  tolerance: true,
  searchRadius: true,
  minPoints: true,
});
const WALL_KEYS = knownOptionKeys<Extract<ServicesInSpec, { wall: string }>>({ wall: true, face: true, region: true, behind: true, margin: true });
const OPENING_KEYS = knownOptionKeys<Extract<ServicesInSpec, { opening: string }>>({ opening: true, face: true, margin: true });
const BOX_KEYS = knownOptionKeys<Extract<ServicesInSpec, { box: unknown }>>({ box: true, margin: true });
const FLOOR_KEYS = knownOptionKeys<Extract<ServicesInSpec, { floor: string }>>({ floor: true, face: true, region: true, openingAt: true, behind: true, margin: true });
const CEILING_KEYS = knownOptionKeys<Extract<ServicesInSpec, { ceiling: string }>>({ ceiling: true, region: true, above: true, margin: true });
const ALL_ZONE_KEYS = new Set([...WALL_KEYS, ...OPENING_KEYS, ...BOX_KEYS, ...FLOOR_KEYS, ...CEILING_KEYS]);
const ZONE_NAMES = ["wall", "opening", "box", "floor", "ceiling"] as const;
const REGION_KEYS = knownOptionKeys<ServicesInRegion>({ from: true, to: true, bottom: true, top: true });
const PLAN_REGION_KEYS = knownOptionKeys<ServicesInPlanRegion>({ from: true, to: true });
const PLAN_POINT_KEYS = knownOptionKeys<PlanPoint>({ x: true, y: true });
const BOUNDS_KEYS = knownOptionKeys<Extract<ServicesInSpec, { box: unknown }>["box"]>({ min: true, max: true });
const POINT_KEYS = knownOptionKeys<Point3Spec>({ x: true, y: true, z: true });

const HELPER = "checks.compareScannedServices";

function fail(message: string): never {
  throw new ScriptBuildError(`${HELPER}: ${message}`);
}

function lengthMm(m: Measure | undefined, what: string): number {
  if (m?.kind !== "length" || !Number.isFinite(m.value)) fail(`give ${what} as a length (units.ft, units.mm, units.in).`);
  const v = measureIn(m, "mm");
  if (!Number.isFinite(v)) fail(`${what} must be a finite length.`);
  return v;
}

function validateZoneOptions(spec: ServicesInSpec): void {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) fail("give zone as a wall, an opening, a floor, a ceiling or a box.");
  const named = ZONE_NAMES.filter((k) => k in spec);
  if (named.length !== 1) {
    assertKnownOptions(spec, ALL_ZONE_KEYS, `${HELPER} zone`);
    fail("zone must give exactly one of wall, opening, floor, ceiling or box.");
  }
  const planRegion = (region: unknown) => {
    if (!region || typeof region !== "object") return;
    assertKnownOptions(region, PLAN_REGION_KEYS, `${HELPER} zone.region`);
    for (const corner of ["from", "to"] as const) {
      const p = (region as Record<string, unknown>)[corner];
      if (p && typeof p === "object") assertKnownOptions(p, PLAN_POINT_KEYS, `${HELPER} zone.region.${corner}`);
    }
  };
  if ("floor" in spec) {
    assertKnownOptions(spec, FLOOR_KEYS, `${HELPER} zone`);
    planRegion(spec.region);
    if (spec.openingAt && typeof spec.openingAt === "object") assertKnownOptions(spec.openingAt, PLAN_POINT_KEYS, `${HELPER} zone.openingAt`);
  } else if ("ceiling" in spec) {
    assertKnownOptions(spec, CEILING_KEYS, `${HELPER} zone`);
    planRegion(spec.region);
  } else if ("box" in spec) {
    assertKnownOptions(spec, BOX_KEYS, `${HELPER} zone`);
    if (spec.box && typeof spec.box === "object") {
      assertKnownOptions(spec.box, BOUNDS_KEYS, `${HELPER} zone.box`);
      if (spec.box.min && typeof spec.box.min === "object") assertKnownOptions(spec.box.min, POINT_KEYS, `${HELPER} zone.box.min`);
      if (spec.box.max && typeof spec.box.max === "object") assertKnownOptions(spec.box.max, POINT_KEYS, `${HELPER} zone.box.max`);
    }
  } else if ("opening" in spec) {
    assertKnownOptions(spec, OPENING_KEYS, `${HELPER} zone`);
  } else {
    assertKnownOptions(spec, WALL_KEYS, `${HELPER} zone`);
    if (spec.region && typeof spec.region === "object") assertKnownOptions(spec.region, REGION_KEYS, `${HELPER} zone.region`);
  }
}

function toPlanRegionMm(region: ServicesInPlanRegion | undefined): ServicesInZonePlanRegionMm | undefined {
  if (region === undefined) return undefined;
  if (!region || typeof region !== "object") fail("give zone.region as { from, to }, two opposite plan corners.");
  return {
    from: { x: lengthMm(region.from?.x, "zone.region.from.x"), y: lengthMm(region.from?.y, "zone.region.from.y") },
    to: { x: lengthMm(region.to?.x, "zone.region.to.x"), y: lengthMm(region.to?.y, "zone.region.to.y") },
  };
}

function toPoint3Mm(p: Point3Spec | undefined, what: string): P3 {
  return {
    x: lengthMm(p?.x, `zone.box.${what}.x`),
    y: lengthMm(p?.y, `zone.box.${what}.y`),
    z: lengthMm(p?.z, `zone.box.${what}.z`),
  };
}

function toPlanPointMm(p: PlanPoint | undefined, what: string): Vec2 {
  return { x: lengthMm(p?.x, `${what}.x`), y: lengthMm(p?.y, `${what}.y`) };
}

function toZoneSpec(spec: ServicesInSpec): ServicesInZoneSpec {
  const marginMm = spec.margin === undefined ? undefined : lengthMm(spec.margin, "zone.margin");
  if ("floor" in spec) {
    return {
      floor: spec.floor,
      ...(spec.face !== undefined ? { face: spec.face } : {}),
      ...(spec.region !== undefined ? { region: toPlanRegionMm(spec.region) } : {}),
      ...(spec.openingAt !== undefined ? { openingAt: toPlanPointMm(spec.openingAt, "zone.openingAt") } : {}),
      ...(spec.behind !== undefined ? { behindMm: lengthMm(spec.behind, "zone.behind") } : {}),
      ...(marginMm !== undefined ? { marginMm } : {}),
    };
  }
  if ("ceiling" in spec) {
    return {
      ceiling: spec.ceiling,
      ...(spec.region !== undefined ? { region: toPlanRegionMm(spec.region) } : {}),
      ...(spec.above !== undefined ? { aboveMm: lengthMm(spec.above, "zone.above") } : {}),
      ...(marginMm !== undefined ? { marginMm } : {}),
    };
  }
  if ("box" in spec) {
    return {
      box: { min: toPoint3Mm(spec.box?.min, "min"), max: toPoint3Mm(spec.box?.max, "max") },
      ...(marginMm !== undefined ? { marginMm } : {}),
    };
  }
  if ("opening" in spec) {
    return {
      opening: spec.opening,
      ...(spec.face !== undefined ? { face: spec.face } : {}),
      ...(marginMm !== undefined ? { marginMm } : {}),
    };
  }
  let region: { fromMm: number; toMm: number; bottomMm: number; topMm: number } | undefined;
  if (spec.region !== undefined) {
    if (!spec.region || typeof spec.region !== "object") fail("give zone.region as { from, to, bottom, top }.");
    region = {
      fromMm: lengthMm(spec.region.from, "zone.region.from"),
      toMm: lengthMm(spec.region.to, "zone.region.to"),
      bottomMm: lengthMm(spec.region.bottom, "zone.region.bottom"),
      topMm: lengthMm(spec.region.top, "zone.region.top"),
    };
  }
  return {
    wall: spec.wall,
    ...(spec.face !== undefined ? { face: spec.face } : {}),
    ...(region !== undefined ? { region } : {}),
    ...(spec.behind !== undefined ? { behindMm: lengthMm(spec.behind, "zone.behind") } : {}),
    ...(marginMm !== undefined ? { marginMm } : {}),
  };
}

function resolveScanCloud(ctx: ScriptContext, linkId: string): ScanCloud {
  const slice = sliceOf(ctx);
  if (!slice?.reads.pointClouds) {
    throw new ScriptReadError(
      `${HELPER}: Declare reads: { all: true, pointClouds: true } (or name ${JSON.stringify(linkId)} in reads.pointClouds) so the host sends the linked point cloud sample.`,
    );
  }
  const all = slice.pointClouds ?? [];
  const found = all.find((c) => c.linkId === linkId);
  if (found) return found;
  fail(
    all.length > 0
      ? `no linked point cloud ${JSON.stringify(linkId)}. This run has ${all.map((c) => c.linkId).join(", ")}.`
      : `no linked point cloud ${JSON.stringify(linkId)} is available in this run (none linked to this model, or the host couldn't read it).`,
  );
}

const mmOut = (v: number): Measure => measure("length", v, "mm");
const xyzOut = (p: P3): ScannedServicePoint3 => ({ x: mmOut(p.x), y: mmOut(p.y), z: mmOut(p.z) });

/**
 * Compare a linked point-cloud scan (#2272) against the modeled hidden services in a cut or core zone (#2281).
 *
 * Classifies each modeled service as `confirmed`, `shifted` (with displacement vector and warning that the scanned
 * service is not where the model says), or `unverified` (never assuming a concealed service with no scan points is
 * absent), and reports dense remaining scan clusters inside the cut/core zone as possible `unmodeled` services.
 * Strictly read-only. Requires `reads: { all: true, pointClouds: true }` (or the scan id in `reads.pointClouds`).
 */
export function compareScannedServices(ctx: ScriptContext, spec: CompareScannedServicesSpec): CompareScannedServicesResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    fail("give { zone, scan, tolerance?, searchRadius?, minPoints? }.");
  }
  assertKnownOptions(spec, COMPARE_KEYS, HELPER);
  validateZoneOptions(spec.zone);
  if (typeof spec.scan !== "string" || !spec.scan.trim()) {
    fail("give scan as the linked point-cloud id (building.scanLinks lists linked scans).");
  }
  const toleranceMm = spec.tolerance === undefined ? SERVICES_SCAN_DEFAULT_TOLERANCE_MM : lengthMm(spec.tolerance, "tolerance");
  if (!(toleranceMm > 0)) fail("tolerance must be greater than 0.");
  const searchRadiusMm = spec.searchRadius === undefined ? SERVICES_SCAN_DEFAULT_SEARCH_RADIUS_MM : lengthMm(spec.searchRadius, "searchRadius");
  if (searchRadiusMm < toleranceMm) fail("searchRadius must be greater than or equal to tolerance.");
  const minPoints = spec.minPoints === undefined ? SERVICES_SCAN_DEFAULT_MIN_POINTS : spec.minPoints;
  if (typeof minPoints !== "number" || !Number.isSafeInteger(minPoints) || minPoints < 1) {
    fail("minPoints must be a whole number, 1 or more.");
  }
  const zoneSpec = toZoneSpec(spec.zone);

  return onCompleteWorking(ctx, HELPER, (model: ModelState) => {
    const cloud = resolveScanCloud(ctx, spec.scan);
    try {
      const result = compareScannedServicesInZone(
        model,
        { zone: zoneSpec, scan: cloud, toleranceMm, searchRadiusMm, minPoints },
        { readShape: elementShape },
      );
      return {
        zone: {
          kind: result.zone.kind,
          wallId: result.zone.wallId,
          openingId: result.zone.openingId,
          floorId: result.zone.floorId,
          ceilingId: result.zone.ceilingId,
          face: result.zone.face,
          min: xyzOut(result.zone.min),
          max: xyzOut(result.zone.max),
        },
        margin: mmOut(result.marginMm),
        tolerance: mmOut(result.toleranceMm),
        searchRadius: mmOut(result.searchRadiusMm),
        minPoints: result.minPoints,
        scan: {
          linkId: result.scan.linkId,
          label: result.scan.label,
          synthetic: result.scan.synthetic,
          totalPoints: result.scan.totalPoints,
          samplePoints: result.scan.samplePoints,
          sampleSpacing: mmOut(result.scan.voxelMm),
          pointsInZone: result.scan.pointsInZone,
        },
        counts: result.counts,
        services: result.services.map((entry) => ({
          service: {
            id: entry.service.id,
            element: entry.service.element,
            kind: entry.service.kind,
            name: entry.service.name,
            system: entry.service.system,
            systemId: entry.service.systemId,
            carries: entry.service.carries,
            size: entry.service.size,
            depthFromFace: entry.service.depthFromFaceMm === null ? null : mmOut(entry.service.depthFromFaceMm),
            gap: mmOut(entry.service.gapMm),
            circuits: entry.service.circuits,
          },
          status: entry.status,
          pointCount: entry.pointCount,
          meanDeviation: entry.meanDeviationMm === null ? null : mmOut(entry.meanDeviationMm),
          maxDeviation: entry.maxDeviationMm === null ? null : mmOut(entry.maxDeviationMm),
          shiftDistance: entry.shiftDistanceMm === null ? null : mmOut(entry.shiftDistanceMm),
          offset: entry.offsetMm === null
            ? null
            : { dx: mmOut(entry.offsetMm.dx), dy: mmOut(entry.offsetMm.dy), dz: mmOut(entry.offsetMm.dz) },
          scannedCenter: entry.scannedCenterMm === null ? null : xyzOut(entry.scannedCenterMm),
          message: entry.message,
        })),
        unmodeled: result.unmodeled.map((cluster) => ({
          id: cluster.id,
          pointCount: cluster.pointCount,
          center: xyzOut(cluster.centerMm),
          bounds: { min: xyzOut(cluster.boundsMm.min), max: xyzOut(cluster.boundsMm.max) },
          warning: cluster.warning,
        })),
        notChecked: result.notChecked,
        note: result.note,
      };
    } catch (err) {
      if (err instanceof ServicesInZoneError || err instanceof ServicesScanCompareError) fail(err.message);
      throw err;
    }
  });
}
