import {
  buildSiteImageryDrapeFromGeoBounds,
  ingestDemGridToLocalPoints,
  ingestSiteMassingGeoJson,
  type DemElevationGrid,
  type IngestDemGridOptions,
  type IngestMassingGeoJsonOptions,
  type SiteContextProviderBundle,
  type SiteGeoOrigin,
  type SiteVisualContext,
} from "@permitzip/bim-kernel";
import { buildConstrainedTin } from "./tin-builder";
import type { GradingSurface, SurfaceRole } from "./surfaces";

/**
 * Civil-pack ingestion bridge turning georeferenced DEM grids and provider
 * bundles into native `civil.grading_surface` TINs (`buildConstrainedTin`) and
 * `SiteVisualContext` patches (`surroundingMassing` + `imageryDrape`).
 */

export interface IngestDemToGradingSurfaceOptions extends IngestDemGridOptions {
  readonly id?: string;
  readonly name?: string;
  readonly role?: SurfaceRole;
}

/** Build a first-class `civil.grading_surface` TIN directly from a WGS84 DEM elevation grid. */
export function ingestDemGridToGradingSurface(
  grid: DemElevationGrid,
  origin: SiteGeoOrigin,
  opts?: IngestDemToGradingSurfaceOptions,
): GradingSurface | null {
  const sampled = ingestDemGridToLocalPoints(grid, origin, opts);
  if (sampled.points.length < 3) return null;
  return buildConstrainedTin({
    id: opts?.id ?? "dem-existing-ground",
    name: opts?.name ?? "Existing Ground (DEM)",
    role: opts?.role ?? "existing",
    points: sampled.points.map((p) => ({
      id: p.id,
      xMm: p.xMm,
      yMm: p.yMm,
      elevationMm: p.elevationMm,
    })),
  });
}

export interface IngestSiteContextBundleResult {
  readonly visualContextPatch: Partial<SiteVisualContext>;
  readonly terrainSurface: GradingSurface | null;
  readonly buildingCount: number;
  readonly terrainFaceCount: number;
}

/**
 * Ingest a complete `SiteContextProviderBundle` (GeoJSON building footprints,
 * DEM elevation grid, and georeferenced ortho imagery) into both a
 * `SiteVisualContext` patch and an optional `GradingSurface` TIN.
 */
export function ingestSiteContextBundle(
  bundle: SiteContextProviderBundle,
  origin: SiteGeoOrigin,
  opts?: {
    readonly massing?: IngestMassingGeoJsonOptions;
    readonly terrain?: IngestDemToGradingSurfaceOptions;
  },
): IngestSiteContextBundleResult {
  const massing = bundle.buildingsGeoJson
    ? ingestSiteMassingGeoJson(bundle.buildingsGeoJson, origin, opts?.massing)
    : undefined;
  const imageryDrape = bundle.imagery
    ? buildSiteImageryDrapeFromGeoBounds(bundle.imagery.uri, bundle.imagery.boundsWgs84, origin, {
        opacity: bundle.imagery.opacity,
      })
    : undefined;
  const terrainSurface = bundle.demGrid
    ? ingestDemGridToGradingSurface(bundle.demGrid, origin, opts?.terrain)
    : null;

  return {
    visualContextPatch: {
      ...(massing && massing.length > 0 ? { surroundingMassing: massing } : {}),
      ...(imageryDrape ? { imageryDrape } : {}),
    },
    terrainSurface,
    buildingCount: massing?.length ?? 0,
    terrainFaceCount: terrainSurface?.faces.length ?? 0,
  };
}
