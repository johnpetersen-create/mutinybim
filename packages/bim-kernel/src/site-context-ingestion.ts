import type {
  SiteContextMassing,
  SiteElement,
  SiteImageryDrape,
} from "./site";
import type { Vec2 } from "./types";

/**
 * Pure offline-first geodetic transforms and site-context ingestion helpers:
 *   - WGS84 (latitude/longitude) <-> local site millimetres (respecting
 *     `SiteElement.trueNorthDeg` and `SiteElement.basePoint`)
 *   - GeoJSON Polygon / MultiPolygon footprints -> `SiteContextMassing[]`
 *   - Gridded DEM elevation rasters -> local `(xMm, yMm, elevationMm)` points
 *   - Web Mercator Slippy tile / WGS84 bounds -> `SiteImageryDrape`
 *
 * Host servers (or local dev servers) fetch remote GIS providers behind an
 * explicit host port and pass raw GeoJSON / DEM / imagery payloads here so
 * the kernel and scripts stay 100% deterministic and network-free.
 */

const WGS84_SEMI_MAJOR_M = 6_378_137.0;
const WGS84_FLATTENING = 1 / 298.257_223_563;
const WGS84_ECC2 = 2 * WGS84_FLATTENING - WGS84_FLATTENING * WGS84_FLATTENING;
const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;
const FEET_TO_MM = 304.8;

/** Georeferenced origin anchoring WGS84 coordinates to local model millimetres. */
export interface SiteGeoOrigin {
  readonly latitudeDeg: number;
  readonly longitudeDeg: number;
  /** Site datum elevation above mean sea level in millimetres (default 0). */
  readonly elevationMm?: number;
  /** Degrees clockwise from plan north (+Y) to true north (default 0). */
  readonly trueNorthDeg?: number;
  /** Model plan coordinates (mm) corresponding to `(latitudeDeg, longitudeDeg)` (default `{ x: 0, y: 0 }`). */
  readonly basePointMm?: Vec2;
}

/** Axis-aligned WGS84 geographic bounding box in decimal degrees. */
export interface GeoBoundingBoxWgs84 {
  readonly south: number;
  readonly west: number;
  readonly north: number;
  readonly east: number;
}

/** Row-major (north-to-south, west-to-east) gridded elevation raster in metres. */
export interface DemElevationGrid {
  readonly cols: number;
  readonly rows: number;
  readonly boundsWgs84: GeoBoundingBoxWgs84;
  /** `cols * rows` elevation samples in metres (row 0 = north edge, col 0 = west edge). */
  readonly elevationsM: readonly number[];
  /** Optional vertical datum adjustment added to every sample before subtracting site elevation (m). */
  readonly datumOffsetM?: number;
  /** Optional sentinel value indicating missing elevation samples (e.g. `-9999`). */
  readonly nodataValue?: number;
}

/** Local model-space elevation sample point ready for TIN surface builders. */
export interface LocalDemSamplePoint {
  readonly id: string;
  readonly xMm: number;
  readonly yMm: number;
  readonly elevationMm: number;
}

/** Geo-referenced imagery descriptor returned by a site-context provider. */
export interface SiteContextImageryPayload {
  readonly uri: string;
  readonly boundsWgs84: GeoBoundingBoxWgs84;
  readonly opacity?: number;
}

/** Normalized payload returned by an `EditorSiteContextPort` / `/api/site-context` host endpoint. */
export interface SiteContextProviderBundle {
  readonly buildingsGeoJson?: unknown;
  readonly demGrid?: DemElevationGrid;
  readonly imagery?: SiteContextImageryPayload;
  readonly attribution?: string;
  readonly provider?: string;
}

/** Options controlling GeoJSON footprint ingestion into `SiteContextMassing[]`. */
export interface IngestMassingGeoJsonOptions {
  /** Fallback extrusion height when neither `height` nor `levels` exists (mm, default 9000). */
  readonly defaultHeightMm?: number;
  /** Assumed floor-to-floor height when only `building:levels` / `levels` is present (mm, default 3600). */
  readonly floorHeightMm?: number;
  /** Maximum number of footprints retained, ordered nearest-first (default 250). */
  readonly maxFootprints?: number;
  /** Exclude footprints whose centroid is closer than this radius to the site origin (mm, default 0). */
  readonly excludeRadiusMm?: number;
  /** Optional default registered material id for ingested massing blocks. */
  readonly defaultMaterialId?: string;
  /** Optional ID prefix (default `"ctx-bldg"`). */
  readonly idPrefix?: string;
}

/** Options controlling DEM grid sampling to local TIN input points. */
export interface IngestDemGridOptions {
  /** Maximum samples along either axis (default 24 -> up to 576 vertices / ~1058 triangles). */
  readonly maxGridDim?: number;
  /** Optional ID prefix for generated sample points (default `"dem"`). */
  readonly idPrefix?: string;
}

function roundMm(value: number): number {
  return Math.round(value * 10) / 10;
}

function metersPerDegreeAtLat(latitudeDeg: number): { readonly metersPerDegLat: number; readonly metersPerDegLon: number } {
  const latRad = latitudeDeg * DEG_TO_RAD;
  const sinLat = Math.sin(latRad);
  const cosLat = Math.cos(latRad);
  const denom = Math.sqrt(Math.max(1e-12, 1 - WGS84_ECC2 * sinLat * sinLat));
  const primeVertical = WGS84_SEMI_MAJOR_M / denom;
  const meridional = (WGS84_SEMI_MAJOR_M * (1 - WGS84_ECC2)) / (denom * denom * denom);
  return {
    metersPerDegLat: meridional * DEG_TO_RAD,
    metersPerDegLon: Math.max(1e-6, primeVertical * Math.abs(cosLat) * DEG_TO_RAD),
  };
}

/** Extract a `SiteGeoOrigin` from a `SiteElement` or `SiteFrame` (returns `null` when `site.location` is absent). */
export function siteOriginFromElement(
  site: Pick<SiteElement, "location" | "trueNorthDeg" | "basePoint"> | null | undefined,
): SiteGeoOrigin | null {
  if (!site?.location) return null;
  const { latitudeDeg, longitudeDeg, elevationMm } = site.location;
  if (!Number.isFinite(latitudeDeg) || !Number.isFinite(longitudeDeg)) return null;
  return {
    latitudeDeg,
    longitudeDeg,
    elevationMm: Number.isFinite(elevationMm) ? elevationMm : 0,
    trueNorthDeg: Number.isFinite(site.trueNorthDeg) ? site.trueNorthDeg : 0,
    basePointMm: { x: site.basePoint.x, y: site.basePoint.y },
  };
}

/**
 * Convert a WGS84 `(latitudeDeg, longitudeDeg)` point into local model plan
 * coordinates `(x, y)` in millimetres using a local WGS84 tangent plane
 * rotated by `-trueNorthDeg` and offset by `basePointMm`.
 *
 * Consistent with `SiteElement`: `trueNorthDeg` is clockwise from plan +Y to true north.
 */
export function wgs84ToLocalSiteMm(latitudeDeg: number, longitudeDeg: number, origin: SiteGeoOrigin): Vec2 {
  const { metersPerDegLat, metersPerDegLon } = metersPerDegreeAtLat(origin.latitudeDeg);
  const eastMm = (longitudeDeg - origin.longitudeDeg) * metersPerDegLon * 1000;
  const northMm = (latitudeDeg - origin.latitudeDeg) * metersPerDegLat * 1000;

  // Inverse of Rz(trueNorthDeg): rotate clockwise by trueNorthDeg (i.e. CCW by -trueNorthDeg)
  const theta = (origin.trueNorthDeg ?? 0) * DEG_TO_RAD;
  const cosT = Math.cos(theta);
  const sinT = Math.sin(theta);
  const planX = eastMm * cosT + northMm * sinT;
  const planY = -eastMm * sinT + northMm * cosT;

  const baseX = origin.basePointMm?.x ?? 0;
  const baseY = origin.basePointMm?.y ?? 0;
  return {
    x: roundMm(planX + baseX),
    y: roundMm(planY + baseY),
  };
}

/** Convert local model plan coordinates `(xMm, yMm)` back into WGS84 `(latitudeDeg, longitudeDeg)`. */
export function localSiteMmToWgs84(
  xMm: number,
  yMm: number,
  origin: SiteGeoOrigin,
): { readonly latitudeDeg: number; readonly longitudeDeg: number } {
  const baseX = origin.basePointMm?.x ?? 0;
  const baseY = origin.basePointMm?.y ?? 0;
  const dx = xMm - baseX;
  const dy = yMm - baseY;

  const theta = (origin.trueNorthDeg ?? 0) * DEG_TO_RAD;
  const cosT = Math.cos(theta);
  const sinT = Math.sin(theta);
  const eastMm = dx * cosT - dy * sinT;
  const northMm = dx * sinT + dy * cosT;

  const { metersPerDegLat, metersPerDegLon } = metersPerDegreeAtLat(origin.latitudeDeg);
  return {
    latitudeDeg: origin.latitudeDeg + northMm / 1000 / metersPerDegLat,
    longitudeDeg: origin.longitudeDeg + eastMm / 1000 / metersPerDegLon,
  };
}

/** Compute a WGS84 bounding box centered on `origin` extending `radiusM` metres in each cardinal direction. */
export function siteBoundingBoxWgs84(origin: SiteGeoOrigin, radiusM: number): GeoBoundingBoxWgs84 {
  const safeRadius = Math.max(10, Math.min(25_000, Number.isFinite(radiusM) ? radiusM : 150));
  const { metersPerDegLat, metersPerDegLon } = metersPerDegreeAtLat(origin.latitudeDeg);
  const dLat = safeRadius / metersPerDegLat;
  const dLon = safeRadius / metersPerDegLon;
  return {
    south: Math.max(-85, origin.latitudeDeg - dLat),
    north: Math.min(85, origin.latitudeDeg + dLat),
    west: origin.longitudeDeg - dLon,
    east: origin.longitudeDeg + dLon,
  };
}

/** Convert WGS84 coordinates to Web Mercator Slippy Map tile coordinates `(z, x, y)`. */
export function latLonToWebMercatorTile(
  latitudeDeg: number,
  longitudeDeg: number,
  zoom: number,
): { readonly z: number; readonly x: number; readonly y: number } {
  const z = Math.max(0, Math.min(22, Math.floor(zoom)));
  const n = Math.pow(2, z);
  const clampedLat = Math.max(-85.05112878, Math.min(85.05112878, latitudeDeg));
  const latRad = clampedLat * DEG_TO_RAD;
  const x = Math.floor(((longitudeDeg + 180) / 360) * n);
  const y = Math.floor(((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n);
  return {
    z,
    x: Math.max(0, Math.min(n - 1, x)),
    y: Math.max(0, Math.min(n - 1, y)),
  };
}

/** Compute the WGS84 geographic bounding box of a Web Mercator Slippy Map tile `(z, x, y)`. */
export function webMercatorTileBoundsWgs84(z: number, x: number, y: number): GeoBoundingBoxWgs84 {
  const n = Math.pow(2, Math.max(0, Math.min(22, Math.floor(z))));
  const west = (x / n) * 360 - 180;
  const east = ((x + 1) / n) * 360 - 180;
  const north = Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n))) * RAD_TO_DEG;
  const south = Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + 1)) / n))) * RAD_TO_DEG;
  return { south, west, north, east };
}

/** Map a geo-referenced imagery URI + WGS84 bounding box to a local-site `SiteImageryDrape`. */
export function buildSiteImageryDrapeFromGeoBounds(
  uri: string,
  boundsWgs84: GeoBoundingBoxWgs84,
  origin: SiteGeoOrigin,
  opts?: { readonly opacity?: number },
): SiteImageryDrape {
  const corners = [
    wgs84ToLocalSiteMm(boundsWgs84.south, boundsWgs84.west, origin),
    wgs84ToLocalSiteMm(boundsWgs84.south, boundsWgs84.east, origin),
    wgs84ToLocalSiteMm(boundsWgs84.north, boundsWgs84.west, origin),
    wgs84ToLocalSiteMm(boundsWgs84.north, boundsWgs84.east, origin),
  ];
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const c of corners) {
    if (c.x < minX) minX = c.x;
    if (c.y < minY) minY = c.y;
    if (c.x > maxX) maxX = c.x;
    if (c.y > maxY) maxY = c.y;
  }
  const opacity = opts?.opacity !== undefined && Number.isFinite(opts.opacity)
    ? Math.max(0.05, Math.min(1, opts.opacity))
    : undefined;
  return {
    uri,
    boundsMm: {
      minX: roundMm(minX),
      minY: roundMm(minY),
      maxX: roundMm(Math.max(maxX, minX + 1000)),
      maxY: roundMm(Math.max(maxY, minY + 1000)),
    },
    ...(opacity !== undefined ? { opacity } : {}),
  };
}

function parseLengthMmFromTag(raw: unknown): number | null {
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
    return raw * 1000;
  }
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return null;
  const ftIn = /^(\d+(?:\.\d+)?)\s*(?:'|ft)\s*(\d+(?:\.\d+)?)?\s*(?:"|in)?$/.exec(trimmed);
  if (ftIn) {
    const feet = Number(ftIn[1]);
    const inches = ftIn[2] ? Number(ftIn[2]) : 0;
    if (Number.isFinite(feet) && Number.isFinite(inches)) {
      return (feet + inches / 12) * FEET_TO_MM;
    }
  }
  const numMatch = /^(-?\d+(?:\.\d+)?)\s*(mm|cm|m|ft|feet|')?$/.exec(trimmed);
  if (!numMatch) return null;
  const val = Number(numMatch[1]);
  if (!Number.isFinite(val)) return null;
  const unit = numMatch[2] ?? "m";
  if (unit === "mm") return val;
  if (unit === "cm") return val * 10;
  if (unit === "ft" || unit === "feet" || unit === "'") return val * FEET_TO_MM;
  return val * 1000;
}

function extractRingLocalMm(rawRing: unknown, origin: SiteGeoOrigin): Vec2[] | null {
  if (!Array.isArray(rawRing) || rawRing.length < 3) return null;
  const pts: Vec2[] = [];
  for (const coord of rawRing) {
    if (!Array.isArray(coord) || coord.length < 2) continue;
    const lon = Number(coord[0]);
    const lat = Number(coord[1]);
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) continue;
    const local = wgs84ToLocalSiteMm(lat, lon, origin);
    const prev = pts[pts.length - 1];
    if (prev && Math.hypot(local.x - prev.x, local.y - prev.y) < 10) continue;
    pts.push(local);
  }
  if (pts.length >= 2) {
    const first = pts[0]!;
    const last = pts[pts.length - 1]!;
    if (Math.hypot(first.x - last.x, first.y - last.y) < 10) {
      pts.pop();
    }
  }
  return pts.length >= 3 ? pts : null;
}

function polygonCentroid(ring: readonly Vec2[]): Vec2 {
  let sx = 0;
  let sy = 0;
  for (const p of ring) {
    sx += p.x;
    sy += p.y;
  }
  return { x: sx / ring.length, y: sy / ring.length };
}

/**
 * Ingest a GeoJSON `FeatureCollection` (or `Feature` / array of features) of
 * `Polygon` / `MultiPolygon` footprints into local-site `SiteContextMassing[]`.
 *
 * Parses OSM / GIS height properties (`height`, `building:height`,
 * `building:levels`, `levels`, `min_height`, `name`) and converts WGS84 rings
 * into local model millimetres anchored to `origin`.
 */
export function ingestSiteMassingGeoJson(
  geojson: unknown,
  origin: SiteGeoOrigin,
  opts?: IngestMassingGeoJsonOptions,
): readonly SiteContextMassing[] {
  const defaultHeightMm = opts?.defaultHeightMm ?? 9000;
  const floorHeightMm = opts?.floorHeightMm ?? 3600;
  const maxFootprints = Math.max(1, Math.min(2000, opts?.maxFootprints ?? 250));
  const excludeRadiusMm = Math.max(0, opts?.excludeRadiusMm ?? 0);
  const idPrefix = opts?.idPrefix ?? "ctx-mass";

  const rawFeatures: unknown[] = [];
  if (Array.isArray(geojson)) {
    rawFeatures.push(...geojson);
  } else if (geojson && typeof geojson === "object") {
    const obj = geojson as Record<string, unknown>;
    if (obj.type === "FeatureCollection" && Array.isArray(obj.features)) {
      rawFeatures.push(...obj.features);
    } else if (obj.type === "Feature") {
      rawFeatures.push(obj);
    } else if (obj.type === "Polygon" || obj.type === "MultiPolygon") {
      rawFeatures.push({ type: "Feature", geometry: obj, properties: {} });
    }
  }

  interface Candidate {
    readonly massing: SiteContextMassing;
    readonly distMm: number;
  }
  const candidates: Candidate[] = [];
  const baseOriginX = origin.basePointMm?.x ?? 0;
  const baseOriginY = origin.basePointMm?.y ?? 0;

  let seq = 0;
  for (const item of rawFeatures) {
    if (!item || typeof item !== "object") continue;
    const feature = item as Record<string, unknown>;
    const geom = feature.geometry as Record<string, unknown> | undefined;
    if (!geom || typeof geom !== "object") continue;
    const props = (feature.properties && typeof feature.properties === "object"
      ? (feature.properties as Record<string, unknown>)
      : {}) as Record<string, unknown>;

    const exteriorRings: unknown[] = [];
    if (geom.type === "Polygon" && Array.isArray(geom.coordinates) && geom.coordinates.length > 0) {
      exteriorRings.push(geom.coordinates[0]);
    } else if (geom.type === "MultiPolygon" && Array.isArray(geom.coordinates)) {
      for (const poly of geom.coordinates) {
        if (Array.isArray(poly) && poly.length > 0) exteriorRings.push(poly[0]);
      }
    }
    if (exteriorRings.length === 0) continue;

    // Resolve height (mm): explicit height -> levels * floorHeightMm -> defaultHeightMm
    let heightMm =
      parseLengthMmFromTag(props.height) ??
      parseLengthMmFromTag(props["building:height"]) ??
      parseLengthMmFromTag(props.height_m);
    if (heightMm === null || heightMm <= 0) {
      const levelsRaw = props["building:levels"] ?? props.levels ?? props.stories;
      const levelsNum = typeof levelsRaw === "number" ? levelsRaw : typeof levelsRaw === "string" ? Number(levelsRaw) : NaN;
      if (Number.isFinite(levelsNum) && levelsNum > 0) {
        heightMm = levelsNum * floorHeightMm;
      } else {
        heightMm = defaultHeightMm;
      }
    }
    heightMm = roundMm(Math.max(1000, Math.min(600_000, heightMm)));

    const minHeightMm =
      parseLengthMmFromTag(props.min_height) ??
      parseLengthMmFromTag(props["building:min_height"]);
    const baseElevationMm =
      minHeightMm !== null && Number.isFinite(minHeightMm) && minHeightMm >= 0
        ? roundMm(minHeightMm)
        : undefined;

    const rawLabel = props.name ?? props.label ?? props["addr:housenumber"];
    const label = typeof rawLabel === "string" && rawLabel.trim().length > 0 ? rawLabel.trim() : undefined;
    const baseId = feature.id !== undefined && feature.id !== null
      ? `${idPrefix}-${String(feature.id).replace(/[^a-zA-Z0-9_-]+/g, "-")}`
      : `${idPrefix}-${++seq}`;

    for (let ri = 0; ri < exteriorRings.length; ri++) {
      const ring = extractRingLocalMm(exteriorRings[ri], origin);
      if (!ring) continue;
      const c = polygonCentroid(ring);
      const distMm = Math.hypot(c.x - baseOriginX, c.y - baseOriginY);
      if (excludeRadiusMm > 0 && distMm < excludeRadiusMm) continue;
      const id = exteriorRings.length > 1 ? `${baseId}-${ri + 1}` : baseId;
      candidates.push({
        distMm,
        massing: {
          id,
          ...(label ? { label } : {}),
          outline: ring,
          ...(baseElevationMm !== undefined ? { baseElevationMm } : {}),
          heightMm,
          ...(opts?.defaultMaterialId ? { materialId: opts.defaultMaterialId } : {}),
        },
      });
    }
  }

  candidates.sort((a, b) => a.distMm - b.distMm || a.massing.id.localeCompare(b.massing.id));
  return candidates.slice(0, maxFootprints).map((c) => c.massing);
}

/**
 * Sample a gridded WGS84 DEM elevation raster into local model-space
 * `(xMm, yMm, elevationMm)` points suitable for `civil.build_grading_surface`.
 */
export function ingestDemGridToLocalPoints(
  grid: DemElevationGrid,
  origin: SiteGeoOrigin,
  opts?: IngestDemGridOptions,
): {
  readonly points: readonly LocalDemSamplePoint[];
  readonly boundsMm: { readonly minX: number; readonly minY: number; readonly maxX: number; readonly maxY: number };
  readonly sampledCols: number;
  readonly sampledRows: number;
} {
  const cols = Math.floor(grid.cols);
  const rows = Math.floor(grid.rows);
  if (cols < 2 || rows < 2 || grid.elevationsM.length < cols * rows) {
    return {
      points: [],
      boundsMm: { minX: 0, minY: 0, maxX: 0, maxY: 0 },
      sampledCols: 0,
      sampledRows: 0,
    };
  }
  const maxDim = Math.max(2, Math.min(64, Math.floor(opts?.maxGridDim ?? 24)));
  const sampledCols = Math.min(cols, maxDim);
  const sampledRows = Math.min(rows, maxDim);
  const idPrefix = opts?.idPrefix ?? "dem";
  const siteElevMm = origin.elevationMm ?? 0;
  const datumOffsetM = grid.datumOffsetM ?? 0;

  const { south, west, north, east } = grid.boundsWgs84;
  const points: LocalDemSamplePoint[] = [];
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (let sr = 0; sr < sampledRows; sr++) {
    const vr = sampledRows === 1 ? 0 : sr / (sampledRows - 1);
    const srcRow = Math.min(rows - 1, Math.round(vr * (rows - 1)));
    const lat = north - vr * (north - south);
    for (let sc = 0; sc < sampledCols; sc++) {
      const vc = sampledCols === 1 ? 0 : sc / (sampledCols - 1);
      const srcCol = Math.min(cols - 1, Math.round(vc * (cols - 1)));
      const lon = west + vc * (east - west);
      const elevM = grid.elevationsM[srcRow * cols + srcCol];
      if (typeof elevM !== "number" || !Number.isFinite(elevM)) continue;
      if (grid.nodataValue !== undefined && Math.abs(elevM - grid.nodataValue) < 1e-6) continue;
      const local = wgs84ToLocalSiteMm(lat, lon, origin);
      const elevMm = roundMm((elevM + datumOffsetM) * 1000 - siteElevMm);
      if (local.x < minX) minX = local.x;
      if (local.y < minY) minY = local.y;
      if (local.x > maxX) maxX = local.x;
      if (local.y > maxY) maxY = local.y;
      points.push({
        id: `${idPrefix}-r${sr}-c${sc}`,
        xMm: local.x,
        yMm: local.y,
        elevationMm: elevMm,
      });
    }
  }

  return {
    points,
    boundsMm: points.length > 0
      ? { minX: roundMm(minX), minY: roundMm(minY), maxX: roundMm(maxX), maxY: roundMm(maxY) }
      : { minX: 0, minY: 0, maxX: 0, maxY: 0 },
    sampledCols,
    sampledRows,
  };
}

/**
 * Deterministic offline/local site-context bundle generator for localhost
 * demos, unit tests, and air-gapped environments. Produces realistic
 * surrounding urban-block GeoJSON footprints around a clear project parcel,
 * a gently sloped DEM grid, and a crisp raster/SVG aerial context map data URI.
 */
export function generateSyntheticSiteContextBundle(
  origin: SiteGeoOrigin,
  radiusM = 120,
  opts?: {
    readonly includeBuildings?: boolean;
    readonly includeTerrain?: boolean;
    readonly includeImagery?: boolean;
  },
): SiteContextProviderBundle {
  const includeBuildings = opts?.includeBuildings ?? true;
  const includeTerrain = opts?.includeTerrain ?? true;
  const includeImagery = opts?.includeImagery ?? true;
  const safeRadius = Math.max(40, Math.min(1000, Number.isFinite(radiusM) ? radiusM : 120));
  const boundsWgs84 = siteBoundingBoxWgs84(origin, safeRadius);
  const siteElevM = (origin.elevationMm ?? 0) / 1000;

  let buildingsGeoJson: unknown;
  if (includeBuildings) {
    // Place 8 deterministic neighboring footprints around an open central parcel
    const blocks: readonly { readonly id: string; readonly name: string; readonly cxM: number; readonly cyM: number; readonly wM: number; readonly dM: number; readonly levels: number }[] = [
      { id: "north-midrise", name: "North Commercial Block", cxM: 0, cyM: 46, wM: 34, dM: 18, levels: 4 },
      { id: "northeast-office", name: "NE Annex", cxM: 44, cyM: 38, wM: 22, dM: 20, levels: 3 },
      { id: "east-retail", name: "East Streetfront", cxM: 50, cyM: -4, wM: 18, dM: 32, levels: 2 },
      { id: "southeast-corner", name: "SE Corner Building", cxM: 42, cyM: -44, wM: 26, dM: 20, levels: 3 },
      { id: "south-plaza-block", name: "South Mixed-Use", cxM: -4, cyM: -48, wM: 36, dM: 18, levels: 5 },
      { id: "southwest-loft", name: "SW Loft", cxM: -46, cyM: -36, wM: 22, dM: 24, levels: 3 },
      { id: "west-civic", name: "West Context Hall", cxM: -52, cyM: 6, wM: 20, dM: 30, levels: 2 },
      { id: "northwest-studio", name: "NW Studio Block", cxM: -42, cyM: 44, wM: 24, dM: 18, levels: 4 },
    ];
    const features = blocks
      .filter((b) => Math.hypot(b.cxM, b.cyM) <= safeRadius * 0.92)
      .map((b) => {
        const hw = (b.wM * 1000) / 2;
        const hd = (b.dM * 1000) / 2;
        const cx = b.cxM * 1000;
        const cy = b.cyM * 1000;
        const corners = [
          localSiteMmToWgs84(cx - hw, cy - hd, origin),
          localSiteMmToWgs84(cx + hw, cy - hd, origin),
          localSiteMmToWgs84(cx + hw, cy + hd, origin),
          localSiteMmToWgs84(cx - hw, cy + hd, origin),
        ];
        const ring = [
          ...corners.map((c) => [c.longitudeDeg, c.latitudeDeg]),
          [corners[0]!.longitudeDeg, corners[0]!.latitudeDeg],
        ];
        return {
          type: "Feature",
          id: b.id,
          properties: {
            name: b.name,
            "building:levels": b.levels,
            height: `${b.levels * 3.8} m`,
          },
          geometry: {
            type: "Polygon",
            coordinates: [ring],
          },
        };
      });
    buildingsGeoJson = { type: "FeatureCollection", features };
  }

  let demGrid: DemElevationGrid | undefined;
  if (includeTerrain) {
    const cols = 13;
    const rows = 13;
    const elevationsM: number[] = [];
    for (let r = 0; r < rows; r++) {
      const ny = 1 - (2 * r) / (rows - 1); // +1 north -> -1 south
      for (let c = 0; c < cols; c++) {
        const nx = (2 * c) / (cols - 1) - 1; // -1 west -> +1 east
        // Gentle NW-to-SE site grade with subtle natural undulation, flattened near parcel center
        const distFromCenter = Math.hypot(nx, ny);
        const padBlend = Math.min(1, Math.max(0, (distFromCenter - 0.25) / 0.35));
        const slopeM = (-nx * 1.1 + ny * 1.4 + 0.35 * Math.sin(nx * 2.4) * Math.cos(ny * 2.1)) * padBlend;
        elevationsM.push(Math.round((siteElevM + slopeM) * 1000) / 1000);
      }
    }
    demGrid = {
      cols,
      rows,
      boundsWgs84,
      elevationsM,
    };
  }

  let imagery: SiteContextImageryPayload | undefined;
  if (includeImagery) {
    // 1x1 valid PNG data URI (neutral warm urban-ground tone) when no external raster tile server is configured
    const pngBase64 =
      "iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAAGElEQVR4nGP49+8fAwMDAwMDE5KQgQEYGABf0AQd8J6p2QAAAABJRU5ErkJggg==";
    imagery = {
      uri: `data:image/png;base64,${pngBase64}`,
      boundsWgs84,
      opacity: 0.88,
    };
  }

  return {
    ...(buildingsGeoJson ? { buildingsGeoJson } : {}),
    ...(demGrid ? { demGrid } : {}),
    ...(imagery ? { imagery } : {}),
    provider: "local-synthetic",
    attribution: "Synthetic local georeferenced site context (offline fallback)",
  };
}
