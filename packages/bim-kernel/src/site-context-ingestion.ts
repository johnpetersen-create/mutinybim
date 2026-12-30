import { isReadonlyArray } from "./is-readonly-array";
import { sha256HexOf } from "./authorship/canonical";
import { canonicalJson } from "./canonical";
import {
  LEGACY_MAX_SITE_MASSING,
  MAX_SITE_MASSING,
  type SiteContextMassing,
  type SiteElement,
  type SiteImageryDrape,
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
  /** Tagged grids are complete. Source resolution can differ from the sampling interval. */
  readonly demSource?: { readonly kind: "live" | "synthetic"; readonly provider: string; readonly resolutionM: number; readonly spacingM: number; readonly surface?: "DSM" | "DTM"; readonly notice?: string };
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

/** Maximum georeferenced site context fetch radius in metres (25 km). */
export const MAX_SITE_CONTEXT_RADIUS_M = 25_000;

/** Maximum odd grid dimension per axis supported by the native TIN path (61 × 61 = 3,721 posts). */
export const MAX_DEM_GRID_DIMENSION = 61;

/** Hard cap on total deduplicated elevation posts for native TIN ingestion (64 × 64 = 4,096). */
export const MAX_DEM_TOTAL_POINTS = 4096;

/** Options controlling adaptive DEM grid dimension calculation. */
export interface DemGridDimensionOptions {
  /** Minimum samples per axis (odd integer >= 3, default 7). */
  readonly minDimension?: number;
  /** Maximum samples per axis (odd integer <= 61, default 61). */
  readonly maxDimension?: number;
}

/**
 * Compute an odd, origin-centred DEM grid dimension (samples per axis) sized
 * to a site's extent (`2 * radiusM`) and source posting resolution, bounded by
 * `[minDimension, maxDimension]` and the native 61 × 61 TIN cap.
 */
export function computeDemGridDimension(
  radiusM: number,
  resolutionM: number,
  opts?: DemGridDimensionOptions,
): number {
  if (!Number.isFinite(resolutionM) || resolutionM <= 0) {
    throw new Error("DEM resolutionM must be a positive finite number.");
  }
  const minRaw = opts?.minDimension ?? 7;
  const maxRaw = opts?.maxDimension ?? MAX_DEM_GRID_DIMENSION;
  if (
    !Number.isInteger(minRaw) ||
    minRaw < 3 ||
    minRaw % 2 === 0 ||
    !Number.isInteger(maxRaw) ||
    maxRaw < minRaw ||
    maxRaw % 2 === 0
  ) {
    throw new Error("DEM grid dimension bounds must be odd integers with 3 <= minDimension <= maxDimension.");
  }
  const radius = Math.max(10, Math.min(MAX_SITE_CONTEXT_RADIUS_M, Number.isFinite(radiusM) ? radiusM : 120));
  const maxDim = Math.min(MAX_DEM_GRID_DIMENSION, maxRaw);
  const minDim = Math.min(minRaw, maxDim);
  return Math.min(maxDim, Math.max(minDim, 2 * Math.ceil(radius / resolutionM) + 1));
}

/** Preserve live provenance on the native surface through editor, kit and pack imports. */
export function demSurfaceProperties(grid: DemElevationGrid, name?: string): { name: string; sourceNotice?: string } {
  const source = grid.demSource;
  if (!source) return { name: name ?? "Existing Ground (DEM)" };
  const spacing = `${source.spacingM.toFixed(1)} m spacing`;
  const provider = source.provider.trim().slice(0, 42);
  const warning = source.kind === "live" ? " · approximate, not survey" : "";
  const label = source.kind === "live"
    ? `Live DEM · ${provider} ≈${source.resolutionM} m${source.surface ? " " + source.surface : ""} · ${spacing}`
    : `Synthetic DEM · ${provider} ${source.resolutionM} m · ${spacing}${name ? " · " + name : ""}`;
  // The name is a short display string. Keep the provider's entire credit separately.
  return { name: label.slice(0, 120 - warning.length) + warning, ...(source.notice ? { sourceNotice: source.notice } : {}) };
}

function demMosaicKind(tiles: readonly DemElevationGrid[]) {
  const kind = tiles[0]?.demSource?.kind;
  for (const tile of tiles) {
    if (!!tile.demSource !== (kind !== undefined)) {
      throw new Error("Tiled DEM import cannot mix tagged and untagged elevation grids.");
    }
    if (tile.demSource?.kind !== kind) {
      throw new Error("Tiled DEM import cannot mix live and synthetic elevation grids.");
    }
  }
  return kind;
}

/** Preserve live provenance and full deduplicated credits across a tiled DEM mosaic. */
export function demTilesSurfaceProperties(
  tiles: readonly DemElevationGrid[],
  name?: string,
): { name: string; sourceNotice?: string } {
  if (tiles.length === 1 && tiles[0]) return demSurfaceProperties(tiles[0], name);
  const kind = demMosaicKind(tiles);
  const sources = tiles.flatMap((t) => (t.demSource ? [t.demSource] : []));
  if (sources.length === 0) return { name: name ?? "Existing Ground (DEM)" };
  const isLive = kind === "live";
  const providers = [...new Set(sources.map((s) => s.provider.trim()).filter(Boolean))];
  const provider = providers.join(" + ").slice(0, 42);
  let minRes = Infinity;
  let minSpacing = Infinity;
  let maxSpacing = 0;
  for (const source of sources) {
    minRes = Math.min(minRes, source.resolutionM);
    minSpacing = Math.min(minSpacing, source.spacingM);
    maxSpacing = Math.max(maxSpacing, source.spacingM);
  }
  const spacing = Math.abs(maxSpacing - minSpacing) < 0.05
    ? `${minSpacing.toFixed(1)} m spacing`
    : `${minSpacing.toFixed(1)}–${maxSpacing.toFixed(1)} m spacing`;
  const surfaces = [...new Set(sources.flatMap((s) => (s.surface ? [s.surface] : [])))];
  const surfaceTag = surfaces.length === 1 ? ` ${surfaces[0]}` : "";
  const warning = isLive ? " · approximate, not survey" : "";
  const label = isLive
    ? `Live DEM (${tiles.length} tiles) · ${provider} ≈${minRes} m${surfaceTag} · ${spacing}`
    : `Synthetic DEM (${tiles.length} tiles) · ${provider} ${minRes} m · ${spacing}${name ? " · " + name : ""}`;
  const notices = [...new Set(sources.flatMap((s) => (s.notice?.trim() ? [s.notice.trim()] : [])))];
  const sourceNotice = notices.length > 0 ? notices.join(" | ") : undefined;
  return {
    name: label.slice(0, 120 - warning.length) + warning,
    ...(sourceNotice ? { sourceNotice } : {}),
  };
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
  /** True if any layer is simulated. A preview must never become existing site conditions. */
  readonly previewOnly?: boolean;
  readonly buildingsGeoJson?: unknown;
  readonly demGrid?: DemElevationGrid;
  /** Included even when incomplete coverage prevents returning a grid. */
  readonly demCoverage?: {
    readonly dimension: number;
    readonly spacingM: number;
    readonly requested: number;
    readonly attempted: number;
    readonly received: number;
    readonly batches: number;
    readonly status: "complete" | "partial" | "unavailable" | "timeout" | "quota" | "denied";
  };
  readonly imagery?: SiteContextImageryPayload;
  readonly attribution?: string;
  readonly provider?: string;
}

/** A mixed provider bundle is preview-only even if its legacy flag says otherwise. */
export function isSiteContextPreviewOnly(bundle: { readonly provider?: unknown; readonly previewOnly?: unknown }): boolean {
  const { provider, previewOnly } = bundle;
  if (previewOnly !== undefined && previewOnly !== false) return true;
  if (provider === undefined) return false;
  return typeof provider !== "string" ||
    provider.split("+").some((layer) => layer.trim().toLowerCase() === "local-synthetic");
}

const FETCHED_PREFIX = "ctx-mass:fetch:v1:";
/** Distance from site origin (mm) within which surrounding massing keeps full polygon detail (150 m). */
export const MASSING_LOD_NEAR_MM = 150_000;
/** Distance from site origin (mm) beyond which surrounding massing simplifies to an oriented 4-corner box (400 m). */
export const MASSING_LOD_MID_MM = 400_000;
/** Vertex simplification tolerance (mm) for mid-distance massing rings (150 m–400 m). */
export const MASSING_LOD_MID_TOLERANCE_MM = 1_500;

/** Oriented minimum-area 2D bounding box of a building footprint ring, in model mm. */
export interface OrientedMassingBox {
  readonly centerX: number;
  readonly centerY: number;
  readonly widthMm: number;
  readonly depthMm: number;
  readonly angleRad: number;
  readonly corners: readonly Vec2[];
}

/**
 * Computes a tight 4-corner oriented bounding box for a footprint ring by
 * testing each edge's heading and picking the minimum-area enclosing rectangle.
 * Shared by distant-massing LOD ingestion and 3D viewer InstancedMesh transforms.
 */
export function orientedMassingBox(outline: readonly Vec2[]): OrientedMassingBox | null {
  if (outline.length < 3) return null;
  let bestArea = Infinity;
  let best: OrientedMassingBox | null = null;
  const n = outline.length;
  for (let i = 0; i < n; i += 1) {
    const a = outline[i];
    const b = outline[(i + 1) % n];
    if (!a || !b) continue;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy);
    if (len < 1e-3) continue;
    const ux = dx / len;
    const uy = dy / len;
    const vx = -uy;
    const vy = ux;
    let minU = Infinity;
    let maxU = -Infinity;
    let minV = Infinity;
    let maxV = -Infinity;
    for (const p of outline) {
      const u = p.x * ux + p.y * uy;
      const v = p.x * vx + p.y * vy;
      if (u < minU) minU = u;
      if (u > maxU) maxU = u;
      if (v < minV) minV = v;
      if (v > maxV) maxV = v;
    }
    const widthMm = maxU - minU;
    const depthMm = maxV - minV;
    if (widthMm < 1 || depthMm < 1) continue;
    const area = widthMm * depthMm;
    if (area < bestArea) {
      bestArea = area;
      const midU = (minU + maxU) / 2;
      const midV = (minV + maxV) / 2;
      const centerX = midU * ux + midV * vx;
      const centerY = midU * uy + midV * vy;
      const hw = widthMm / 2;
      const hd = depthMm / 2;
      const corner = (su: number, sv: number): Vec2 => ({
        x: roundMm(centerX + su * ux + sv * vx),
        y: roundMm(centerY + su * uy + sv * vy),
      });
      best = {
        centerX,
        centerY,
        widthMm,
        depthMm,
        angleRad: Math.atan2(uy, ux),
        corners: [corner(-hw, -hd), corner(hw, -hd), corner(hw, hd), corner(-hw, hd)],
      };
    }
  }
  return best;
}

function pointSegDist(p: Vec2, a: Vec2, b: Vec2): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-6) return Math.hypot(p.x - a.x, p.y - a.y);
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

function simplifyOpenPolyline(pts: readonly Vec2[], tolMm: number): Vec2[] {
  if (pts.length <= 2) return [...pts];
  const first = pts[0];
  const last = pts[pts.length - 1];
  if (!first || !last) return [...pts];
  let maxDist = -1;
  let split = -1;
  for (let i = 1; i < pts.length - 1; i += 1) {
    const p = pts[i];
    if (!p) continue;
    const d = pointSegDist(p, first, last);
    if (d > maxDist) {
      maxDist = d;
      split = i;
    }
  }
  if (maxDist > tolMm && split > 0) {
    const left = simplifyOpenPolyline(pts.slice(0, split + 1), tolMm);
    const right = simplifyOpenPolyline(pts.slice(split), tolMm);
    return [...left.slice(0, -1), ...right];
  }
  return [first, last];
}

function simplifyClosedRing(ring: readonly Vec2[], tolMm: number): readonly Vec2[] {
  if (ring.length <= 4) return ring;
  let bestA = 0;
  let bestB = Math.floor(ring.length / 2);
  let bestDist = -1;
  for (let i = 0; i < ring.length; i += 1) {
    const a = ring[i];
    if (!a) continue;
    for (let j = i + 1; j < ring.length; j += 1) {
      const b = ring[j];
      if (!b) continue;
      const d = (a.x - b.x) ** 2 + (a.y - b.y) ** 2;
      if (d > bestDist) {
        bestDist = d;
        bestA = i;
        bestB = j;
      }
    }
  }
  const arc1 = ring.slice(bestA, bestB + 1);
  const arc2 = [...ring.slice(bestB), ...ring.slice(0, bestA + 1)];
  const s1 = simplifyOpenPolyline(arc1, tolMm);
  const s2 = simplifyOpenPolyline(arc2, tolMm);
  const merged = [...s1.slice(0, -1), ...s2.slice(0, -1)];
  return merged.length >= 3 ? merged : ring;
}

/**
 * Distance-based footprint level of detail:
 * - <= nearMm (150 m): full footprint preserved;
 * - nearMm..midMm (150–400 m): Ramer–Douglas–Peucker simplified ring;
 * - > midMm (> 400 m): 4-corner oriented bounding box.
 */
export function simplifySiteMassingOutline(
  outline: readonly Vec2[],
  distFromOriginMm: number,
  opts?: { readonly nearMm?: number; readonly midMm?: number; readonly midToleranceMm?: number },
): readonly Vec2[] {
  const nearMm = opts?.nearMm ?? MASSING_LOD_NEAR_MM;
  const midMm = opts?.midMm ?? MASSING_LOD_MID_MM;
  const tolMm = opts?.midToleranceMm ?? MASSING_LOD_MID_TOLERANCE_MM;
  if (outline.length <= 4 || distFromOriginMm <= nearMm) return outline;
  if (distFromOriginMm > midMm) {
    return orientedMassingBox(outline)?.corners ?? outline;
  }
  return simplifyClosedRing(outline, tolMm);
}

/** Only ids explicitly created for a fetched layer can be removed by its next refresh. */
export function isFetchedSiteMassingId(id: string): boolean {
  return id.startsWith(FETCHED_PREFIX);
}

/** Transient GeoJSON identity. Never infer a source from a label or delete a saved footprint. */
export interface SiteMassingSource {
  readonly incompatibleIds: readonly string[];
  readonly partPrefix: string;
  readonly legacyPartPrefix?: string;
  readonly overflowPrefix?: string;
  readonly partCount: number;
}

/** Re-imported footprints supersede matching ids while unrelated context remains in place. */
export function mergeSiteMassing(
  existing: readonly SiteContextMassing[],
  incoming: readonly SiteContextMassing[],
  sources: readonly SiteMassingSource[] = [],
): SiteContextMassing[] {
  // A single Polygon and the numbered parts of a MultiPolygon do not share
  // slots. Reject an ambiguous merge before it leaves obsolete parts behind.
  const counts = new Map<string, number>();
  for (const source of sources) {
    const previous = counts.get(source.partPrefix);
    if (previous !== undefined && previous !== source.partCount) {
      throw new Error("A building ID has conflicting part counts. Give each feature its own ID before importing.");
    }
    counts.set(source.partPrefix, source.partCount);
    if (source.overflowPrefix) counts.set(source.overflowPrefix, source.partCount);
    // A numbered legacy slot could also have been a standalone feature.
    if (source.legacyPartPrefix) counts.set(source.legacyPartPrefix, 1);
  }
  const incompatible = new Set(sources.flatMap((source) => source.incompatibleIds));
  for (const { id } of existing) {
    const split = id.lastIndexOf("-") + 1;
    const count = counts.get(id.slice(0, split));
    const part = id.slice(split);
    if (incompatible.has(id) || (count && /^[1-9]\d*$/.test(part) && (count === 1 || Number(part) > count))) {
      throw new Error(`Import would leave an unmatched footprint "${id}". Review the feature's parts and ambiguous legacy IDs before replacing site context.`);
    }
  }
  const slots = new Map(existing.map((item, index) => [item.id, index]));
  const merged = [...existing];
  for (const item of incoming) {
    const slot = slots.get(item.id);
    if (slot === undefined) merged.push(item);
    else {
      // Older imports collapsed punctuation and used the same hyphen for part
      // numbers. Without provenance a changed building-a or campus-1 could
      // overwrite building/a or an unrelated single feature named campus-1.
      if (/^ctx-mass-[A-Za-z0-9_]*-[A-Za-z0-9_-]*$/.test(item.id) &&
          canonicalJson(existing[slot]) !== canonicalJson(item)) {
        throw new Error(`Ambiguous legacy building ID "${item.id}". Review the saved footprint and use a distinct feature ID or explicitly replace the layer.`);
      }
      merged[slot] = item;
      slots.delete(item.id); // Keep duplicate incoming ids visible to command validation.
    }
  }
  if (merged.length > MAX_SITE_MASSING) {
    const available = Math.max(0, MAX_SITE_MASSING - existing.length);
    throw new Error(`This import would leave ${merged.length} buildings. The site limit is ${MAX_SITE_MASSING}. There is room for ${available} new footprint${available === 1 ? "" : "s"}.`);
  }
  return merged;
}

/** Options controlling GeoJSON footprint ingestion into `SiteContextMassing[]`. */
export interface IngestMassingGeoJsonOptions {
  /** Separate managed fetch results and ambiguous manual keys from legacy snapshot IDs. */
  readonly source?: "fetch" | "manual";
  /** Fallback extrusion height when neither `height` nor `levels` exists (mm, default 9000). */
  readonly defaultHeightMm?: number;
  /** Assumed floor-to-floor height when only `building:levels` / `levels` is present (mm, default 3600). */
  readonly floorHeightMm?: number;
  /** Maximum number of footprints retained, ordered nearest-first (default 250, up to 2000). */
  readonly maxFootprints?: number;
  /** Exclude footprints whose centroid is closer than this radius to the site origin (mm, default 0). */
  readonly excludeRadiusMm?: number;
  /** Simplify distant footprints by distance from origin (default true when importing > 256 buildings, false to preserve exact rings). */
  readonly lod?: boolean;
  /** Optional default registered material id for ingested massing blocks. */
  readonly defaultMaterialId?: string;
  /** Optional ID prefix (default `"ctx-mass"`). */
  readonly idPrefix?: string;
}

/** Options controlling DEM grid sampling to local TIN input points. */
export interface IngestDemGridOptions {
  /** Maximum samples per axis on untagged grids (default 24). Tagged grids keep every sample. */
  readonly maxGridDim?: number;
  /** Optional ID prefix for generated sample points (default `"dem"`). */
  readonly idPrefix?: string;
}

/** Options controlling multi-tile DEM mosaic ingestion into local TIN input points. */
export interface IngestDemTilesOptions extends IngestDemGridOptions {
  /** Hard cap on combined deduplicated points across all tiles (default and max 4096). */
  readonly maxTotalPoints?: number;
}

/** Result of stitching one or more georeferenced DEM tiles into local TIN points. */
export interface IngestDemTilesResult {
  readonly points: readonly LocalDemSamplePoint[];
  readonly boundsMm: { readonly minX: number; readonly minY: number; readonly maxX: number; readonly maxY: number };
  readonly tileCount: number;
  readonly deduplicatedCount: number;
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

/** Signed longitude or displacement in degrees. Keep in-range values exact. */
function wrapLongitude(degrees: number): number {
  const turn = degrees % 360;
  return turn > 180 ? turn - 360 : turn < -180 ? turn + 360 : turn;
}

/** A local chart breaks on the meridian opposite the site. Connecting across
 * that break would draw a remote edge straight through the site. */
export function crossesSiteProjectionSeam(fromLonDeg: number, toLonDeg: number, origin: SiteGeoOrigin): boolean {
  const from = wrapLongitude(fromLonDeg - origin.longitudeDeg);
  const to = wrapLongitude(toLonDeg - origin.longitudeDeg);
  return Math.abs(to - from) >= 180;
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
  const eastMm = wrapLongitude(longitudeDeg - origin.longitudeDeg) * metersPerDegLon * 1000;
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
    longitudeDeg: wrapLongitude(origin.longitudeDeg + eastMm / 1000 / metersPerDegLon),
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

/** Credit and source facts carried with a site imagery drape (`SiteImageryDrape`). */
export interface SiteImageryCredit {
  readonly attribution?: string;
  readonly provider?: string;
  readonly capturedOn?: string;
  readonly license?: string;
}

/** Options shared by the site imagery drape builders. */
export interface SiteImageryDrapeOptions extends SiteImageryCredit {
  /** Blend opacity, clamped to [0.05, 1]. */
  readonly opacity?: number;
}

function drapeFromCentre(
  uri: string,
  centre: Vec2,
  widthMm: number,
  heightMm: number,
  rotationDeg: number,
  opts: SiteImageryDrapeOptions | undefined,
): SiteImageryDrape {
  const w = Math.max(widthMm, 1000);
  const h = Math.max(heightMm, 1000);
  const opacity = opts?.opacity !== undefined && Number.isFinite(opts.opacity)
    ? Math.max(0.05, Math.min(1, opts.opacity))
    : undefined;
  const turn = Number.isFinite(rotationDeg) ? Math.round(rotationDeg * 10000) / 10000 : 0;
  const credit = (key: keyof SiteImageryCredit) => {
    const v = opts?.[key]?.trim();
    return v ? { [key]: v } : {};
  };
  return {
    uri,
    boundsMm: {
      minX: roundMm(centre.x - w / 2),
      minY: roundMm(centre.y - h / 2),
      maxX: roundMm(centre.x + w / 2),
      maxY: roundMm(centre.y + h / 2),
    },
    ...(opacity !== undefined ? { opacity } : {}),
    ...(turn !== 0 ? { rotationDeg: turn } : {}),
    ...credit("attribution"),
    ...credit("provider"),
    ...credit("capturedOn"),
    ...credit("license"),
  };
}

/**
 * Map a north-up, geo-referenced (equirectangular) image and its WGS84
 * bounding box to a local-site `SiteImageryDrape`: the picture's centre lands
 * where its centre is on the ground, its width and height are its true ground
 * size at that latitude, and it turns by `-trueNorthDeg` so north stays north
 * on a site whose plan north is not true north.
 */
export function buildSiteImageryDrapeFromGeoBounds(
  uri: string,
  boundsWgs84: GeoBoundingBoxWgs84,
  origin: SiteGeoOrigin,
  opts?: SiteImageryDrapeOptions,
): SiteImageryDrape {
  const midLat = (boundsWgs84.south + boundsWgs84.north) / 2;
  const centre = wgs84ToLocalSiteMm(midLat, (boundsWgs84.west + boundsWgs84.east) / 2, origin);
  const { metersPerDegLat, metersPerDegLon } = metersPerDegreeAtLat(midLat);
  const widthMm = Math.abs(boundsWgs84.east - boundsWgs84.west) * metersPerDegLon * 1000;
  const heightMm = Math.abs(boundsWgs84.north - boundsWgs84.south) * metersPerDegLat * 1000;
  return drapeFromCentre(uri, centre, widthMm, heightMm, -(origin.trueNorthDeg ?? 0), opts);
}

/** A grid-north-up image's bounding box in the site's projected CRS (State Plane, UTM), in the CRS's linear unit. */
export interface ProjectedImageryBounds {
  readonly minEasting: number;
  readonly minNorthing: number;
  readonly maxEasting: number;
  readonly maxNorthing: number;
  /** The CRS's linear unit. Absent: the site CRS's `linearUnit`, else metres. */
  readonly unit?: "m" | "ft" | "ftUS";
}

/** Millimetres per projected-CRS linear unit. */
export function projectedUnitMm(unit: "m" | "ft" | "ftUS"): number {
  return unit === "m" ? 1000 : unit === "ft" ? FEET_TO_MM : 1_200_000 / 3937;
}

/**
 * Map a grid-north-up image whose bounding box is in the site's projected CRS
 * to a local-site `SiteImageryDrape` through the site's shared coordinates
 * (`basePointShared` is the project base point's easting/northing in mm). The
 * picture turns by `-trueNorthDeg`, the same turn `sharedToModel` applies.
 */
export function buildSiteImageryDrapeFromProjectedBounds(
  uri: string,
  bounds: ProjectedImageryBounds,
  site: {
    readonly basePoint: { readonly x: number; readonly y: number };
    readonly basePointShared: { readonly eastWest: number; readonly northSouth: number };
    readonly trueNorthDeg: number;
    readonly crs?: { readonly linearUnit?: string };
  },
  opts?: SiteImageryDrapeOptions,
): SiteImageryDrape {
  const siteUnit = site.crs?.linearUnit;
  const unit = bounds.unit ?? (siteUnit === "ft" || siteUnit === "ftUS" || siteUnit === "m" ? siteUnit : "m");
  const k = projectedUnitMm(unit);
  const e = ((bounds.minEasting + bounds.maxEasting) / 2) * k - site.basePointShared.eastWest;
  const n = ((bounds.minNorthing + bounds.maxNorthing) / 2) * k - site.basePointShared.northSouth;
  // sharedToModel: rotate (e, n) by -trueNorthDeg about the base point.
  const a = (-site.trueNorthDeg * Math.PI) / 180;
  const centre = {
    x: site.basePoint.x + e * Math.cos(a) - n * Math.sin(a),
    y: site.basePoint.y + e * Math.sin(a) + n * Math.cos(a),
  };
  const widthMm = Math.abs(bounds.maxEasting - bounds.minEasting) * k;
  const heightMm = Math.abs(bounds.maxNorthing - bounds.minNorthing) * k;
  return drapeFromCentre(uri, centre, widthMm, heightMm, -site.trueNorthDeg, opts);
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

// Preserve provider keys and ordinary GIS ids, including numbered MultiPolygon parts.
// Reserve their encodings and old anonymous sequence numbers so a lookalike id
// cannot silently replace an unrelated building. Colons never occurred in old keys.
function featureKey(id: string | number, part: number | undefined): string {
  const suffix = part === undefined ? "" : `-${part}`;
  if (typeof id === "string") {
    const osm = /^(way|relation)\/\d+$/.test(id);
    const key = (osm ? id.replace("/", "-") : id) + suffix;
    const reserved = /^(way|relation)-\d+(-\d+)?$/.test(key) || /(^|-)[1-9]\d*$/.test(id);
    if (osm || (/^[a-zA-Z0-9_-]+$/.test(id) && !reserved)) return key;
  }
  return `id:${sha256HexOf(JSON.stringify(id))}${suffix}`;
}

function longFootprintId(prefix: string, key: string): string {
  const namespace = isFetchedSiteMassingId(prefix) ? FETCHED_PREFIX : "";
  return `${namespace}ctx-mass-long:${sha256HexOf(JSON.stringify([prefix, key]))}`;
}

function footprintId(prefix: string, key: string, manual = false): string {
  const candidate = manual ? `${prefix}:manual:v1:${key}` : `${prefix}-${key}`;
  return candidate.length <= 120 ? candidate : longFootprintId(prefix, key);
}

// Compare two cyclic starts at a time. After k matching vertices, the losing
// start and its next k successors are all dominated. Each cursor advances at
// most one lap, including for periodic rings with many identical minima.
function leastRingRotation(vertices: readonly string[]): string {
  const n = vertices.length;
  let a = 0;
  let b = 1;
  let k = 0;
  while (a < n && b < n && k < n) {
    const left = vertices[(a + k) % n];
    const right = vertices[(b + k) % n];
    if (left === undefined || right === undefined) throw new Error("A footprint ring is missing a vertex.");
    if (left === right) {
      k++;
      continue;
    }
    if (left > right) {
      a += k + 1;
      if (a === b) a++;
    } else {
      b += k + 1;
      if (a === b) b++;
    }
    k = 0;
  }
  const start = Math.min(a, b);
  return vertices.slice(start).concat(vertices.slice(0, start)).join(",");
}

// Use exact WGS84 vertices so identity is independent of the project transform.
function ringKey(vertices: readonly string[]): string {
  const ring = vertices.filter((vertex, i) => vertex !== vertices[i - 1]);
  if (ring[0] === ring[ring.length - 1]) ring.pop();
  const forward = leastRingRotation(ring);
  const reverse = leastRingRotation(ring.reverse());
  return `ring:${sha256HexOf(forward < reverse ? forward : reverse)}`;
}

function extractRingLocalMm(rawRing: unknown, origin: SiteGeoOrigin, vertices?: string[]): Vec2[] | null {
  if (!Array.isArray(rawRing) || rawRing.length < 3) return null;
  const pts: Vec2[] = [];
  let firstLon: number | undefined;
  let previousLon: number | undefined;
  for (const coord of rawRing) {
    if (!Array.isArray(coord) || coord.length < 2) continue;
    const lon = Number(coord[0]);
    const lat = Number(coord[1]);
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) continue;
    if (previousLon !== undefined && crossesSiteProjectionSeam(previousLon, lon, origin)) return null;
    firstLon ??= lon;
    previousLon = lon;
    vertices?.push(JSON.stringify([lon, lat]));
    const local = wgs84ToLocalSiteMm(lat, lon, origin);
    const prev = pts[pts.length - 1];
    if (prev && Math.hypot(local.x - prev.x, local.y - prev.y) < 10) continue;
    pts.push(local);
  }
  if (firstLon !== undefined && previousLon !== undefined && crossesSiteProjectionSeam(previousLon, firstLon, origin)) return null;
  const first = pts[0];
  const last = pts.at(-1);
  if (pts.length >= 2 && first && last && Math.hypot(first.x - last.x, first.y - last.y) < 10) pts.pop();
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
  return prepareSiteMassingImport(geojson, origin, opts).massing;
}

/** Keep source cardinality separate from the filtered preview and the persisted command. */
export function prepareSiteMassingImport(
  geojson: unknown,
  origin: SiteGeoOrigin,
  opts?: IngestMassingGeoJsonOptions,
): { readonly massing: readonly SiteContextMassing[]; readonly sources: readonly SiteMassingSource[] } {
  const defaultHeightMm = opts?.defaultHeightMm ?? 9000;
  const floorHeightMm = opts?.floorHeightMm ?? 3600;
  const maxFootprints = Math.max(1, Math.min(MAX_SITE_MASSING, opts?.maxFootprints ?? 250));
  const excludeRadiusMm = Math.max(0, opts?.excludeRadiusMm ?? 0);
  const prefix = opts?.idPrefix ?? "ctx-mass";
  if (isFetchedSiteMassingId(prefix)) throw new Error(`The ${FETCHED_PREFIX} prefix is reserved for fetched site context.`);
  const idPrefix = opts?.source === "fetch" ? FETCHED_PREFIX + prefix : prefix;

  const rawFeatures: unknown[] = [];
  if (isReadonlyArray(geojson)) {
    rawFeatures.push(...geojson);
  } else if (geojson && typeof geojson === "object") {
    const obj = geojson as Record<string, unknown>;
    if (obj.type === "FeatureCollection" && isReadonlyArray(obj.features)) {
      rawFeatures.push(...obj.features);
    } else if (obj.type === "Feature") {
      rawFeatures.push(obj);
    } else if (obj.type === "Polygon" || obj.type === "MultiPolygon") {
      rawFeatures.push({ type: "Feature", geometry: obj, properties: {} });
    }
  }

  interface Candidate {
    readonly massing: SiteContextMassing;
    readonly source?: SiteMassingSource;
    readonly distMm: number;
  }
  const candidates: Candidate[] = [];
  const baseOriginX = origin.basePointMm?.x ?? 0;
  const baseOriginY = origin.basePointMm?.y ?? 0;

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
    const sourceId = typeof feature.id === "string" || (typeof feature.id === "number" && Number.isFinite(feature.id))
      ? feature.id : undefined;

    // The part count comes from the original geometry, before distance, radius
    // and count filters. The encoder also distinguishes OSM and reserved ids.
    let source: SiteMassingSource | undefined;
    let singleId: string | undefined;
    if (sourceId !== undefined) {
      const key = featureKey(sourceId, undefined);
      const partKey = featureKey(sourceId, 1).slice(0, -2);
      // A hyphen can be a lossy legacy separator, including the one before
      // a part number. New manual imports need proof of identity on reimport.
      const manual = opts?.source === "manual" && !key.includes(":");
      singleId = footprintId(idPrefix, key, manual && (key.includes("-") || key === "0"));
      const legacyPartPrefix = `${idPrefix}-${partKey}-`;
      const partPrefix = manual ? `${idPrefix}:manual:v1:${partKey}-` : legacyPartPrefix;
      // Only hash an overflowing base. Keep the part number visible, even when
      // the only saved part was selected by a radius filter. Reserve 10 digits.
      const overflowPrefix = partPrefix.length + 10 > 120 ? `${longFootprintId(idPrefix, partKey)}-` : undefined;
      const incompatibleIds = exteriorRings.length > 1 ? [singleId] : [];
      const legacyId = footprintId(idPrefix, key);
      if (legacyId !== singleId) incompatibleIds.push(legacyId);
      if (partPrefix.length + 1 > 120) incompatibleIds.push(footprintId(idPrefix, `${partKey}-1`));
      source = {
        partPrefix, overflowPrefix, partCount: exteriorRings.length, incompatibleIds,
        ...(manual ? { legacyPartPrefix } : {}),
      };
    }
    for (let ri = 0; ri < exteriorRings.length; ri++) {
      // Only a footprint with no id of its own is named by its vertices.
      const vertices: string[] = [];
      const ring = extractRingLocalMm(exteriorRings[ri], origin, singleId === undefined ? vertices : undefined);
      if (!ring) continue;
      const c = polygonCentroid(ring);
      const distMm = Math.hypot(c.x - baseOriginX, c.y - baseOriginY);
      if (excludeRadiusMm > 0 && distMm < excludeRadiusMm) continue;
      const id = source && source.partCount > 1
        ? `${source.partPrefix.length + String(ri + 1).length > 120 ? source.overflowPrefix : source.partPrefix}${ri + 1}`
        : singleId ?? footprintId(idPrefix, ringKey(vertices));
      candidates.push({
        source,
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
  const selected = candidates.slice(0, maxFootprints);
  const applyLod = opts?.lod === true || (opts?.lod !== false && selected.length > LEGACY_MAX_SITE_MASSING);
  const sources = new Set<SiteMassingSource>();
  for (const item of selected) if (item.source) sources.add(item.source);
  return {
    massing: selected.map((c) => {
      if (!applyLod) return c.massing;
      const simplified = simplifySiteMassingOutline(c.massing.outline, c.distMm);
      return simplified === c.massing.outline ? c.massing : { ...c.massing, outline: simplified };
    }),
    sources: [...sources],
  };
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
  const { south, west, north, east } = grid.boundsWgs84;
  // Never silently decimate a complete live grid or triangulate across a missing live sample.
  if (grid.demSource && (cols !== grid.cols || rows !== grid.rows || cols < 2 || rows < 2 || cols > 64 || rows > 64 ||
      !(south >= -90 && north <= 90 && south < north && west >= -180 && east <= 180 && west < east) ||
      !Number.isFinite(grid.datumOffsetM ?? 0) || !grid.demSource.provider?.trim() ||
      !Number.isFinite(grid.demSource.spacingM) || grid.demSource.spacingM <= 0 ||
      !Number.isFinite(grid.demSource.resolutionM) || grid.demSource.resolutionM <= 0 ||
      grid.elevationsM.length !== cols * rows)) {
    throw new Error("A tagged DEM requires a complete grid up to 64 by 64 and positive resolution and spacing.");
  }
  if (cols < 2 || rows < 2 || grid.elevationsM.length < cols * rows) {
    return {
      points: [],
      boundsMm: { minX: 0, minY: 0, maxX: 0, maxY: 0 },
      sampledCols: 0,
      sampledRows: 0,
    };
  }
  const maxDim = grid.demSource ? 64 : Math.max(2, Math.min(64, Math.floor(opts?.maxGridDim ?? 24)));
  const sampledCols = Math.min(cols, maxDim);
  const sampledRows = Math.min(rows, maxDim);
  const idPrefix = opts?.idPrefix ?? "dem";
  const siteElevMm = origin.elevationMm ?? 0;
  const datumOffsetM = grid.datumOffsetM ?? 0;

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
      if (typeof elevM !== "number" || !Number.isFinite(elevM) ||
          (grid.nodataValue !== undefined && Math.abs(elevM - grid.nodataValue) < 1e-6)) {
        if (grid.demSource) throw new Error("A tagged DEM requires a complete grid without missing elevations.");
        continue;
      }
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

// Civil triangulates the convex hull. A gap (including a missing corner)
// would create ground where the source has no data. Check each longitude
// strip, allowing only floating point noise at coincident WGS84 edges.
function requireDemCoverage(tiles: readonly DemElevationGrid[]): void {
  const boxes = tiles.map(t => t.boundsWgs84).sort((a, b) => a.south - b.south);
  const edges = new Set<number>();
  let north = -Infinity;
  let south = Infinity;
  for (const box of boxes) {
    edges.add(box.west);
    edges.add(box.east);
    north = Math.max(north, box.north);
    south = Math.min(south, box.south);
  }
  const tolerance = 1e-10;
  let west: number | undefined;
  for (const east of [...edges].sort((a, b) => a - b)) {
    if (west !== undefined && east - west > tolerance) {
      let through = south;
      for (const box of boxes) {
        if (box.south > through + tolerance) break;
        if (box.west <= west && box.east >= east) through = Math.max(through, box.north);
        if (through >= north) break;
      }
      if (through < north - tolerance) {
        throw new Error("A tagged DEM mosaic must cover its rectangular extent without gaps.");
      }
    }
    west = east;
  }
}

/**
 * Stitch one or more adjacent or overlapping WGS84 DEM tiles into deduplicated
 * local model-space `(xMm, yMm, elevationMm)` points ready for TIN building.
 *
 * - Rejects mixed tagged/untagged tile sets and rejects any incomplete tagged
 *   tile before returning geometry.
 * - Orders overlapping tiles by finest `spacingM` first so higher-resolution
 *   site tiles win over coarser surrounding context tiles.
 * - Deduplicates shared seam vertices on a 1 mm local grid so adjacent tiles
 *   share edge posts cleanly without duplicate vertices.
 * - Enforces a bounded total-point budget (`maxTotalPoints`, default/max 4096).
 */
export function ingestDemTilesToLocalPoints(
  tiles: readonly DemElevationGrid[],
  origin: SiteGeoOrigin,
  opts?: IngestDemTilesOptions,
): IngestDemTilesResult {
  if (tiles.length === 0) {
    return {
      points: [],
      boundsMm: { minX: 0, minY: 0, maxX: 0, maxY: 0 },
      tileCount: 0,
      deduplicatedCount: 0,
    };
  }

  const sourceKind = demMosaicKind(tiles);
  const requestedCap = opts?.maxTotalPoints ?? MAX_DEM_TOTAL_POINTS;
  if (!Number.isInteger(requestedCap) || requestedCap < 3 || requestedCap > MAX_DEM_TOTAL_POINTS) {
    throw new Error(`maxTotalPoints must be an integer between 3 and ${MAX_DEM_TOTAL_POINTS}.`);
  }
  const maxTotalPoints = requestedCap;
  const idPrefix = opts?.idPrefix ?? "dem";

  // Sort finer-spacing tiles first so overlapping multi-resolution tiles keep
  // the higher-resolution elevation at coincident posts.
  const ordered = tiles
    .map((tile, index) => ({
      tile,
      index,
      spacing: tile.demSource?.spacingM ?? Number.POSITIVE_INFINITY,
    }))
    .sort((a, b) => a.spacing - b.spacing || a.index - b.index);

  const seen = new Set<string>();
  const points: LocalDemSamplePoint[] = [];
  let deduplicatedCount = 0;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const { tile, index } of ordered) {
    const tilePrefix = tiles.length === 1 ? idPrefix : `${idPrefix}-t${index}`;
    const sampled = ingestDemGridToLocalPoints(tile, origin, {
      ...(opts?.maxGridDim !== undefined ? { maxGridDim: opts.maxGridDim } : {}),
      idPrefix: tilePrefix,
    });
    for (const pt of sampled.points) {
      const key = `${Math.round(pt.xMm)},${Math.round(pt.yMm)}`;
      if (seen.has(key)) {
        deduplicatedCount++;
        continue;
      }
      if (points.length === maxTotalPoints) {
        throw new Error(
          `Tiled DEM exceeds the ${maxTotalPoints}-point native TIN limit. Reduce tile count or grid dimensions.`,
        );
      }
      seen.add(key);
      if (pt.xMm < minX) minX = pt.xMm;
      if (pt.yMm < minY) minY = pt.yMm;
      if (pt.xMm > maxX) maxX = pt.xMm;
      if (pt.yMm > maxY) maxY = pt.yMm;
      points.push(pt);
    }
  }

  if (sourceKind && tiles.length > 1) requireDemCoverage(tiles);

  return {
    points,
    boundsMm: points.length > 0
      ? { minX: roundMm(minX), minY: roundMm(minY), maxX: roundMm(maxX), maxY: roundMm(maxY) }
      : { minX: 0, minY: 0, maxX: 0, maxY: 0 },
    tileCount: tiles.length,
    deduplicatedCount,
  };
}

/**
 * Deterministic offline/local site-context bundle generator for localhost
 * demos, unit tests, and air-gapped environments. Produces realistic
 * surrounding urban-block GeoJSON footprints around a clear project parcel,
 * a gently sloped DEM grid sized to the requested extent, and a crisp
 * raster/SVG aerial context map data URI.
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
  const safeRadius = Math.max(40, Math.min(MAX_SITE_CONTEXT_RADIUS_M, Number.isFinite(radiusM) ? radiusM : 120));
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
        const southWest = localSiteMmToWgs84(cx - hw, cy - hd, origin);
        const corners = [
          southWest,
          localSiteMmToWgs84(cx + hw, cy - hd, origin),
          localSiteMmToWgs84(cx + hw, cy + hd, origin),
          localSiteMmToWgs84(cx - hw, cy + hd, origin),
        ];
        const ring = [
          ...corners.map((c) => [c.longitudeDeg, c.latitudeDeg]),
          [southWest.longitudeDeg, southWest.latitudeDeg],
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
    const dim = computeDemGridDimension(safeRadius, 30, {
      minDimension: 13,
      maxDimension: MAX_DEM_GRID_DIMENSION,
    });
    const cols = dim;
    const rows = dim;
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
    previewOnly: true,
    provider: "local-synthetic",
    attribution: "Synthetic local georeferenced site context (offline fallback)",
  };
}
