// SPDX-License-Identifier: Apache-2.0
/**
 * Hosted `/api/site-context` handler for `apps/mutinybim-web`.
 *
 * Implements the same `POST /api/site-context` wire contract as `bim-devserver`:
 * validates georeferenced site coordinates, radius, and requested layers;
 * optionally proxies live OSM Overpass building footprints, Open-Elevation DEM
 * grids, and aerial imagery tiles when `liveEnabled === true` (or
 * `process.env.BIM_LIVE_SITE_CONTEXT === "1"`) under a strict 6-second
 * `AbortController` timeout; and falls back deterministically to
 * `generateSyntheticSiteContextBundle` whenever live mode is disabled or an
 * upstream GIS provider is unavailable.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  generateSyntheticSiteContextBundle,
  latLonToWebMercatorTile,
  siteBoundingBoxWgs84,
  webMercatorTileBoundsWgs84,
  type DemElevationGrid,
  type SiteContextImageryPayload,
  type SiteContextProviderBundle,
  type SiteGeoOrigin,
} from "@permitzip/bim-kernel";

export type SiteContextLayer = "buildings" | "terrain" | "imagery";

export interface SiteContextHandlerOptions {
  /** Enable live external GIS fetches (default: `process.env.BIM_LIVE_SITE_CONTEXT === "1"`). */
  readonly liveEnabled?: boolean;
  /** Optional custom `fetch` implementation for tests or proxy injection. */
  readonly fetchImpl?: typeof fetch;
}

interface ParsedSiteContextRequest {
  readonly origin: SiteGeoOrigin;
  readonly radiusM: number;
  readonly includeBuildings: boolean;
  readonly includeTerrain: boolean;
  readonly includeImagery: boolean;
}

const MAX_BODY_BYTES = 64 * 1024;
const LIVE_FETCH_TIMEOUT_MS = 6_000;
const DEFAULT_RADIUS_M = 120;
const MAX_RADIUS_M = 25_000;
const LIVE_DEM_GRID_DIM = 7;
const EARTH_CIRCUMFERENCE_M = 40_075_016.686;
const OVERPASS_URL = "https://overpass-api.de/api/interpreter";
const OPEN_ELEVATION_URL = "https://api.open-elevation.com/api/v1/lookup";
const VALID_LAYERS: ReadonlySet<string> = new Set<SiteContextLayer>([
  "buildings",
  "terrain",
  "imagery",
]);

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  res.end(payload);
}

async function readBodyBytes(req: IncomingMessage, maxBytes: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = typeof chunk === "string" ? Buffer.from(chunk) : Buffer.from(chunk as Uint8Array);
    total += buf.byteLength;
    if (total > maxBytes) {
      throw new Error(`Request body exceeds ${maxBytes} byte limit.`);
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isBuildingTags(tags: Record<string, unknown> | undefined): boolean {
  if (!tags) return false;
  const building = tags.building;
  if (typeof building === "string" && building.trim().length > 0 && building.trim().toLowerCase() !== "no") {
    return true;
  }
  const part = tags["building:part"];
  if (typeof part === "string" && part.trim().length > 0 && part.trim().toLowerCase() !== "no") {
    return true;
  }
  return false;
}

function coordsEqual(a: readonly [number, number], b: readonly [number, number]): boolean {
  return Math.abs(a[0] - b[0]) < 1e-9 && Math.abs(a[1] - b[1]) < 1e-9;
}

function closeRing(points: readonly (readonly [number, number])[]): [number, number][] | null {
  if (points.length < 3) return null;
  const ring: [number, number][] = points.map(([lon, lat]) => [lon, lat]);
  const first = ring[0];
  const last = ring[ring.length - 1];
  if (!first || !last) return null;
  if (!coordsEqual(first, last)) {
    ring.push([first[0], first[1]]);
  }
  return ring.length >= 4 ? ring : null;
}

function stitchWayRings(segments: readonly (readonly [number, number][])[]): [number, number][][] {
  const closed: [number, number][][] = [];
  const open: [number, number][][] = [];

  for (const seg of segments) {
    if (seg.length < 2) continue;
    const first = seg[0];
    const last = seg[seg.length - 1];
    if (first && last && seg.length >= 4 && coordsEqual(first, last)) {
      closed.push(seg.map(([lon, lat]) => [lon, lat]));
    } else {
      open.push(seg.map(([lon, lat]) => [lon, lat]));
    }
  }

  while (open.length > 0) {
    const current = open.shift();
    if (!current || current.length === 0) continue;
    let merged = true;
    while (merged) {
      merged = false;
      const head = current[0];
      const tail = current[current.length - 1];
      if (!head || !tail) break;
      if (current.length >= 4 && coordsEqual(head, tail)) break;

      for (let i = 0; i < open.length; i++) {
        const candidate = open[i];
        if (!candidate || candidate.length < 2) continue;
        const cHead = candidate[0];
        const cTail = candidate[candidate.length - 1];
        if (!cHead || !cTail) continue;

        if (coordsEqual(tail, cHead)) {
          current.push(...candidate.slice(1));
          open.splice(i, 1);
          merged = true;
          break;
        }
        if (coordsEqual(tail, cTail)) {
          current.push(...candidate.slice(0, -1).reverse());
          open.splice(i, 1);
          merged = true;
          break;
        }
        if (coordsEqual(head, cTail)) {
          current.unshift(...candidate.slice(0, -1));
          open.splice(i, 1);
          merged = true;
          break;
        }
        if (coordsEqual(head, cHead)) {
          current.unshift(...candidate.slice(1).reverse());
          open.splice(i, 1);
          merged = true;
          break;
        }
      }
    }
    const ring = closeRing(current);
    if (ring) closed.push(ring);
  }

  return closed;
}

/**
 * Convert an OSM Overpass JSON response (`out body; >; out skel qt;` or
 * `out geom;`) into a GeoJSON `FeatureCollection` of `Polygon` / `MultiPolygon`
 * building footprints ready for `ingestSiteMassingGeoJson`.
 */
export function overpassToBuildingGeoJson(overpassJson: unknown): {
  type: "FeatureCollection";
  features: unknown[];
} {
  if (!isRecord(overpassJson) || !Array.isArray(overpassJson.elements)) {
    return { type: "FeatureCollection", features: [] };
  }

  const elements = overpassJson.elements;
  const nodesById = new Map<number, readonly [number, number]>();
  for (const raw of elements) {
    if (!isRecord(raw) || raw.type !== "node") continue;
    const id = raw.id;
    const lat = raw.lat;
    const lon = raw.lon;
    if (
      typeof id === "number" &&
      Number.isFinite(id) &&
      typeof lat === "number" &&
      Number.isFinite(lat) &&
      typeof lon === "number" &&
      Number.isFinite(lon)
    ) {
      nodesById.set(id, [lon, lat]);
    }
  }

  interface ParsedWay {
    readonly id: number;
    readonly coords: [number, number][];
    readonly tags: Record<string, unknown> | undefined;
  }

  const waysById = new Map<number, ParsedWay>();
  const features: unknown[] = [];

  for (const raw of elements) {
    if (!isRecord(raw) || raw.type !== "way") continue;
    const id = raw.id;
    if (typeof id !== "number" || !Number.isFinite(id)) continue;

    const coords: [number, number][] = [];
    if (Array.isArray(raw.nodes)) {
      for (const nodeId of raw.nodes) {
        if (typeof nodeId !== "number") continue;
        const pt = nodesById.get(nodeId);
        if (pt) coords.push([pt[0], pt[1]]);
      }
    } else if (Array.isArray(raw.geometry)) {
      for (const g of raw.geometry) {
        if (!isRecord(g)) continue;
        const lat = g.lat;
        const lon = g.lon;
        if (typeof lat === "number" && Number.isFinite(lat) && typeof lon === "number" && Number.isFinite(lon)) {
          coords.push([lon, lat]);
        }
      }
    }

    const tags = isRecord(raw.tags) ? raw.tags : undefined;
    waysById.set(id, { id, coords, tags });

    if (isBuildingTags(tags)) {
      const ring = closeRing(coords);
      if (ring) {
        features.push({
          type: "Feature",
          id: `way/${id}`,
          properties: { ...tags },
          geometry: {
            type: "Polygon",
            coordinates: [ring],
          },
        });
      }
    }
  }

  for (const raw of elements) {
    if (!isRecord(raw) || raw.type !== "relation") continue;
    const id = raw.id;
    if (typeof id !== "number" || !Number.isFinite(id)) continue;
    const tags = isRecord(raw.tags) ? raw.tags : undefined;
    if (!isBuildingTags(tags) || !Array.isArray(raw.members)) continue;

    const outerSegments: [number, number][][] = [];
    const innerSegments: [number, number][][] = [];

    for (const member of raw.members) {
      if (!isRecord(member) || member.type !== "way" || typeof member.ref !== "number") continue;
      const way = waysById.get(member.ref);
      if (!way || way.coords.length < 2) continue;
      const role = typeof member.role === "string" ? member.role.trim().toLowerCase() : "";
      if (role === "inner") {
        innerSegments.push(way.coords);
      } else if (role === "outer" || role === "") {
        outerSegments.push(way.coords);
      }
    }

    const outerRings = stitchWayRings(outerSegments);
    if (outerRings.length === 0) continue;
    const innerRings = stitchWayRings(innerSegments);

    if (outerRings.length === 1) {
      const outer = outerRings[0];
      if (!outer) continue;
      features.push({
        type: "Feature",
        id: `relation/${id}`,
        properties: { ...tags },
        geometry: {
          type: "Polygon",
          coordinates: [outer, ...innerRings],
        },
      });
    } else {
      features.push({
        type: "Feature",
        id: `relation/${id}`,
        properties: { ...tags },
        geometry: {
          type: "MultiPolygon",
          coordinates: outerRings.map((ring) => [ring]),
        },
      });
    }
  }

  return { type: "FeatureCollection", features };
}

function validateRequestPayload(raw: unknown):
  | { readonly ok: true; readonly value: ParsedSiteContextRequest }
  | { readonly ok: false; readonly error: string } {
  if (!isRecord(raw)) {
    return { ok: false, error: "Request body must be a JSON object." };
  }

  const { latitudeDeg, longitudeDeg, radiusM, layers, elevationMm } = raw;

  if (
    typeof latitudeDeg !== "number" ||
    !Number.isFinite(latitudeDeg) ||
    latitudeDeg < -90 ||
    latitudeDeg > 90
  ) {
    return { ok: false, error: "latitudeDeg must be a finite number between -90 and 90." };
  }

  if (
    typeof longitudeDeg !== "number" ||
    !Number.isFinite(longitudeDeg) ||
    longitudeDeg < -180 ||
    longitudeDeg > 180
  ) {
    return { ok: false, error: "longitudeDeg must be a finite number between -180 and 180." };
  }

  let resolvedRadiusM = DEFAULT_RADIUS_M;
  if (radiusM !== undefined) {
    if (
      typeof radiusM !== "number" ||
      !Number.isFinite(radiusM) ||
      radiusM <= 0 ||
      radiusM > MAX_RADIUS_M
    ) {
      return {
        ok: false,
        error: `radiusM must be a finite number greater than 0 and at most ${MAX_RADIUS_M}.`,
      };
    }
    resolvedRadiusM = radiusM;
  }

  let resolvedElevationMm = 0;
  if (elevationMm !== undefined) {
    if (typeof elevationMm !== "number" || !Number.isFinite(elevationMm)) {
      return { ok: false, error: "elevationMm must be a finite number when provided." };
    }
    resolvedElevationMm = elevationMm;
  }

  let includeBuildings = true;
  let includeTerrain = true;
  let includeImagery = true;

  if (layers !== undefined) {
    if (!Array.isArray(layers) || layers.length === 0) {
      return {
        ok: false,
        error: "layers must be a non-empty array of 'buildings', 'terrain', or 'imagery'.",
      };
    }
    const chosen = new Set<string>();
    for (const entry of layers) {
      if (typeof entry !== "string" || !VALID_LAYERS.has(entry)) {
        return {
          ok: false,
          error: "layers may only contain 'buildings', 'terrain', or 'imagery'.",
        };
      }
      chosen.add(entry);
    }
    includeBuildings = chosen.has("buildings");
    includeTerrain = chosen.has("terrain");
    includeImagery = chosen.has("imagery");
  }

  return {
    ok: true,
    value: {
      origin: {
        latitudeDeg,
        longitudeDeg,
        elevationMm: resolvedElevationMm,
      },
      radiusM: resolvedRadiusM,
      includeBuildings,
      includeTerrain,
      includeImagery,
    },
  };
}

async function fetchWithTimeout(
  fetchImpl: typeof fetch,
  input: string,
  init: RequestInit,
  timeoutMs = LIVE_FETCH_TIMEOUT_MS,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchImpl(input, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function fetchLiveOverpassBuildings(
  fetchImpl: typeof fetch,
  origin: SiteGeoOrigin,
  radiusM: number,
): Promise<{ type: "FeatureCollection"; features: unknown[] } | null> {
  try {
    const bbox = siteBoundingBoxWgs84(origin, radiusM);
    const query =
      `[out:json][timeout:6];` +
      `(way["building"](${bbox.south},${bbox.west},${bbox.north},${bbox.east});` +
      `relation["building"](${bbox.south},${bbox.west},${bbox.north},${bbox.east}););` +
      `out body;>;out skel qt;`;
    const response = await fetchWithTimeout(fetchImpl, OVERPASS_URL, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded; charset=utf-8",
        accept: "application/json",
      },
      body: `data=${encodeURIComponent(query)}`,
    });
    if (!response.ok) return null;
    const raw: unknown = await response.json();
    if (!isRecord(raw) || !Array.isArray(raw.elements)) return null;
    return overpassToBuildingGeoJson(raw);
  } catch {
    return null;
  }
}

async function fetchLiveOpenElevationDem(
  fetchImpl: typeof fetch,
  origin: SiteGeoOrigin,
  radiusM: number,
): Promise<DemElevationGrid | null> {
  try {
    const boundsWgs84 = siteBoundingBoxWgs84(origin, radiusM);
    const cols = LIVE_DEM_GRID_DIM;
    const rows = LIVE_DEM_GRID_DIM;
    const locations: { latitude: number; longitude: number }[] = [];

    for (let r = 0; r < rows; r++) {
      const vr = r / (rows - 1);
      const latitude = boundsWgs84.north - vr * (boundsWgs84.north - boundsWgs84.south);
      for (let c = 0; c < cols; c++) {
        const vc = c / (cols - 1);
        const longitude = boundsWgs84.west + vc * (boundsWgs84.east - boundsWgs84.west);
        locations.push({ latitude, longitude });
      }
    }

    const response = await fetchWithTimeout(fetchImpl, OPEN_ELEVATION_URL, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json",
      },
      body: JSON.stringify({ locations }),
    });
    if (!response.ok) return null;
    const raw: unknown = await response.json();
    if (!isRecord(raw) || !Array.isArray(raw.results) || raw.results.length !== cols * rows) {
      return null;
    }

    const elevationsM: number[] = [];
    for (const item of raw.results) {
      if (!isRecord(item) || typeof item.elevation !== "number" || !Number.isFinite(item.elevation)) {
        return null;
      }
      elevationsM.push(item.elevation);
    }

    return {
      cols,
      rows,
      boundsWgs84,
      elevationsM,
    };
  } catch {
    return null;
  }
}

async function fetchLiveTileImagery(
  fetchImpl: typeof fetch,
  origin: SiteGeoOrigin,
  radiusM: number,
): Promise<SiteContextImageryPayload | null> {
  try {
    const cosLat = Math.max(0.1, Math.cos((origin.latitudeDeg * Math.PI) / 180));
    const idealZoom = Math.floor(Math.log2((EARTH_CIRCUMFERENCE_M * cosLat) / Math.max(20, radiusM * 2)));
    const zoom = Math.max(12, Math.min(18, idealZoom));
    const tile = latLonToWebMercatorTile(origin.latitudeDeg, origin.longitudeDeg, zoom);
    const boundsWgs84 = webMercatorTileBoundsWgs84(tile.z, tile.x, tile.y);
    const tileUrl = `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${tile.z}/${tile.y}/${tile.x}`;

    const response = await fetchWithTimeout(fetchImpl, tileUrl, {
      method: "GET",
      headers: { accept: "image/png,image/jpeg,image/webp,*/*" },
    });
    if (!response.ok) return null;
    const contentType = (response.headers.get("content-type") ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
    if (!contentType.startsWith("image/")) return null;
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.byteLength === 0) return null;
    return {
      uri: `data:${contentType};base64,${bytes.toString("base64")}`,
      boundsWgs84,
      opacity: 0.9,
    };
  } catch {
    return null;
  }
}

/**
 * Create a Node HTTP route handler for `POST /api/site-context` in `mutinybim-web`.
 * Returns `true` when the request path was handled, or `false` to pass through.
 */
export function createSiteContextHandler(opts?: SiteContextHandlerOptions) {
  const liveEnabled =
    opts?.liveEnabled !== undefined ? opts.liveEnabled : process.env.BIM_LIVE_SITE_CONTEXT === "1";
  const fetchImpl = opts?.fetchImpl ?? globalThis.fetch;

  return async function handleSiteContext(
    req: IncomingMessage,
    res: ServerResponse,
    url?: URL,
  ): Promise<boolean> {
    const resolvedUrl = url ?? new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
    if (resolvedUrl.pathname !== "/api/site-context") return false;

    const method = (req.method ?? "GET").toUpperCase();
    if (method !== "POST") {
      sendJson(res, 405, { error: "Method not allowed. Use POST /api/site-context." });
      return true;
    }

    let parsedBody: unknown;
    try {
      const raw = await readBodyBytes(req, MAX_BODY_BYTES);
      parsedBody = JSON.parse(raw.toString("utf8"));
    } catch (err) {
      sendJson(res, 400, {
        error: err instanceof Error ? err.message : "Request body must be valid JSON.",
      });
      return true;
    }

    const validated = validateRequestPayload(parsedBody);
    if ("error" in validated) {
      sendJson(res, 400, { error: validated.error });
      return true;
    }

    const { origin, radiusM, includeBuildings, includeTerrain, includeImagery } = validated.value;
    const synthetic = generateSyntheticSiteContextBundle(origin, radiusM, {
      includeBuildings,
      includeTerrain,
      includeImagery,
    });

    if (!liveEnabled) {
      sendJson(res, 200, synthetic);
      return true;
    }

    const [liveBuildings, liveDem, liveImagery] = await Promise.all([
      includeBuildings ? fetchLiveOverpassBuildings(fetchImpl, origin, radiusM) : Promise.resolve(null),
      includeTerrain ? fetchLiveOpenElevationDem(fetchImpl, origin, radiusM) : Promise.resolve(null),
      includeImagery ? fetchLiveTileImagery(fetchImpl, origin, radiusM) : Promise.resolve(null),
    ]);

    const liveSources: string[] = [];
    const attributions: string[] = [];
    if (liveBuildings) {
      liveSources.push("osm-overpass");
      attributions.push("Buildings © OpenStreetMap contributors (Overpass API)");
    }
    if (liveDem) {
      liveSources.push("open-elevation");
      attributions.push("Elevation via Open-Elevation DEM");
    }
    if (liveImagery) {
      liveSources.push("esri-world-imagery");
      attributions.push("Imagery © Esri World Imagery");
    }

    if (liveSources.length === 0) {
      sendJson(res, 200, synthetic);
      return true;
    }

    const buildingsGeoJson = includeBuildings ? (liveBuildings ?? synthetic.buildingsGeoJson) : undefined;
    const demGrid = includeTerrain ? (liveDem ?? synthetic.demGrid) : undefined;
    const imagery = includeImagery ? (liveImagery ?? synthetic.imagery) : undefined;

    const usedSyntheticFallback =
      (includeBuildings && !liveBuildings) ||
      (includeTerrain && !liveDem) ||
      (includeImagery && !liveImagery);
    if (usedSyntheticFallback) {
      attributions.push("Partial synthetic fallback for unavailable layers");
    }

    const bundle: SiteContextProviderBundle = {
      ...(buildingsGeoJson !== undefined ? { buildingsGeoJson } : {}),
      ...(demGrid !== undefined ? { demGrid } : {}),
      ...(imagery !== undefined ? { imagery } : {}),
      previewOnly: usedSyntheticFallback,
      provider: usedSyntheticFallback ? `${liveSources.join("+")}+local-synthetic` : liveSources.join("+"),
      attribution: attributions.join("; "),
    };

    sendJson(res, 200, bundle);
    return true;
  };
}
