import * as THREE from "three";
import type { MaterialDef, MaterialPattern, MaterialTextureMaps } from "@permitzip/bim-kernel";
import { getDeviceBudgets } from "./device-profile";
import type { PaintTextures } from "./paint-textures";
import { requestPattern } from "./pattern-painter";
import { heightFieldToNormalRgba, patternRelief, type PatternVariant } from "./pattern-synthesis";
import { BARREL_TILE_ID, holdProceduralMaps, proceduralMaterialMaps } from "./procedural-textures";
import { buildWaterMaterial, clearWaterTextureCache } from "./water-surface";

/**
 * Physically based 4-map procedural texture synthesis (albedo, tangent-space
 * Sobel normal, spatial roughness, and micro-crevice ambient occlusion),
 * external PBR texture loading with real-world UV scaling, and unified
 * `MeshStandardMaterial` / `MeshPhysicalMaterial` construction.
 *
 * Pure heightfield normal generation works in headless Node without DOM;
 * canvas-backed texture generation returns `null` when `document` is absent.
 */

export interface PbrTextureSet {
  readonly map: THREE.Texture;
  readonly normalMap: THREE.Texture;
  readonly roughnessMap: THREE.Texture;
  readonly aoMap: THREE.Texture;
  readonly normalScale: number;
  /** Calls `then` once the pattern replaces its plain colour; never if it already has. Returns what stops it. */
  readonly whenPainted: (then: () => void) => () => void;
  readonly dispose: () => void;
}

export interface ExternalPbrMaps {
  map?: THREE.Texture;
  normalMap?: THREE.Texture;
  roughnessMap?: THREE.Texture;
  aoMap?: THREE.Texture;
  metalnessMap?: THREE.Texture;
  emissiveMap?: THREE.Texture;
  bumpMap?: THREE.Texture;
}

export interface BuildPbrMaterialOptions {
  readonly group: string;
  readonly color: number;
  readonly roughness: number;
  readonly metalness: number;
  readonly opacity?: number;
  readonly matDef?: MaterialDef | null;
  readonly materialId?: string;
  /** Vertical extent in scene metres for a volume with optical attenuation. */
  readonly depthM?: number;
  readonly physical: boolean;
  readonly doubleSide?: boolean;
  readonly polygonOffset?: { readonly factor: number; readonly units: number };
  readonly onTextureLoaded?: () => void;
  /** Draws the material's paintings. Without it a painted material shows its colour. */
  readonly paintings?: PaintTextures;
}

export { heightFieldToNormalRgba };

const SAFE_TEXTURE_URI_RE =
  /^(?:https:\/\/[^\s]+|\/[^\s]+|data:image\/(?:png|jpeg|jpg|webp|svg\+xml);base64,[A-Za-z0-9+/=]+)$/;

const DEFAULT_TILE_MM = 1500;

interface CachedPbrEntry {
  readonly set: PbrTextureSet | null;
  readonly release: () => void;
}

interface CachedExternalTexture {
  readonly texture: THREE.Texture;
  loaded: boolean;
  readonly listeners: Set<() => void>;
}

const PBR_CACHE = new Map<string, CachedPbrEntry>();
const EXTERNAL_CACHE = new Map<string, CachedExternalTexture>();
let sharedTextureLoader: THREE.TextureLoader | null = null;

function hexToRgb(hex: string): readonly [number, number, number] {
  const m = /^#([0-9a-fA-F]{6})$/.exec(hex);
  if (!m) return [210, 206, 198];
  const n = parseInt(m[1] ?? "d2cec6", 16);
  return [(n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff];
}

/**
 * Convert a tileable grayscale heightfield to a tangent-space normal map canvas
 * via a 3x3 Sobel filter. Returns `null` in headless environments without `document`.
 */
export function heightFieldToNormalCanvas(
  height: Uint8Array,
  size: number,
  strength: number,
): HTMLCanvasElement | null {
  if (typeof document === "undefined" || size <= 0) return null;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  const rgba = heightFieldToNormalRgba(height, size, strength);
  const img = ctx.createImageData(size, size);
  img.data.set(rgba);
  ctx.putImageData(img, 0, 0);
  return canvas;
}

/** Draw `rgba` on `canvas`, at that size. */
function fillCanvas(canvas: HTMLCanvasElement, rgba: Uint8ClampedArray<ArrayBuffer>, size: number): void {
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const img = ctx.createImageData(size, size);
  img.data.set(rgba);
  ctx.putImageData(img, 0, 0);
}

/** A canvas of one colour, until its pattern is painted; null where the browser gives no 2D drawing. */
function plainCanvas(r: number, g: number, b: number): HTMLCanvasElement | null {
  const canvas = document.createElement("canvas");
  if (!canvas.getContext("2d")) return null;
  fillCanvas(canvas, new Uint8ClampedArray([r, g, b, 255]), 1);
  return canvas;
}

function wrapCanvasTexture(canvas: HTMLCanvasElement, srgb: boolean, isAo = false): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 8;
  tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  if (isAo) tex.channel = 0;
  tex.needsUpdate = true;
  return tex;
}

/** Draw a texture whose canvas changed size: the card's copy keeps the size it was made with, so it is made again. */
function redrawTexture(tex: THREE.Texture): void {
  tex.dispose();
  tex.needsUpdate = true;
}

function disposeCanvasTexture(tex: THREE.Texture): void {
  const img = tex.image as HTMLCanvasElement | undefined;
  tex.dispose();
  if (img && typeof img.width === "number" && typeof img.height === "number") {
    img.width = 0;
    img.height = 0;
  }
}

function resolvePatternVariant(pattern: MaterialPattern, materialId?: string): PatternVariant {
  const id = materialId ?? "";
  switch (pattern) {
    case "stone":
      if (/(marble|carrara|calacatta|onyx)/i.test(id)) return "marble";
      if (/terrazzo/i.test(id)) return "terrazzo";
      return "limestone";
    case "metal":
      if (/(standing|roof|cladding|zinc|seam)/i.test(id)) return "standing_seam";
      if (/(corten|rust|weather)/i.test(id)) return "corten";
      return "brushed";
    case "concrete":
      if (/flut/i.test(id)) return "fluted";
      if (/board/i.test(id)) return "board";
      return "default";
    case "tile":
      if (BARREL_TILE_ID.test(id)) return "barrel";
      if (/(ceramic|porcelain|subway|floor|bath|quarry|mosaic)/i.test(id)) return "ceramic";
      return "acoustic";
    case "fabric":
      if (/(leather|saddle|cognac|hide)/i.test(id)) return "leather";
      return "boucle";
    case "earth":
      if (/(turf|grass|lawn|meadow)/i.test(id)) return "turf";
      if (/(asphalt|paving|tarmac|road|bitumen)/i.test(id)) return "asphalt";
      return "mulch";
    default:
      return "default";
  }
}

/** Dispose and evict every cached procedural and external PBR texture. */
export function clearPbrTextureCache(): void {
  for (const entry of PBR_CACHE.values()) {
    entry.release();
  }
  PBR_CACHE.clear();
  clearWaterTextureCache();

  for (const entry of EXTERNAL_CACHE.values()) {
    entry.listeners.clear();
    entry.texture.dispose();
  }
  EXTERNAL_CACHE.clear();
}

/**
 * Synthesize an LRU-cached 4-map procedural PBR texture set (`map`, `normalMap`,
 * `roughnessMap`, `aoMap`) for any architectural material pattern.
 *
 * Returns `null` for `"solid"` / `"glass"` / `"water"` / `undefined`, or in headless Node
 * environments where `document` is absent.
 */
export function proceduralPbrMaps(
  pattern: MaterialPattern | undefined,
  colorHex: string,
  materialId?: string,
): PbrTextureSet | null {
  if (!pattern || pattern === "solid" || pattern === "glass" || pattern === "water") return null;
  if (typeof document === "undefined") return null;

  const constrained = getDeviceBudgets().tier === "constrained";
  const size = constrained ? 256 : 512;
  // Keep capacity comfortably above a full multi-discipline model's active
  // material palette (~70–120 materials) so live scene materials never get
  // evicted mid-render.
  const maxEntries = constrained ? 96 : 192;
  const variant = resolvePatternVariant(pattern, materialId);
  const key = `${pattern}:${variant}:${colorHex.toLowerCase()}:${size}`;

  const existing = PBR_CACHE.get(key);
  if (existing) {
    // Refresh LRU recency.
    PBR_CACHE.delete(key);
    PBR_CACHE.set(key, existing);
    return existing.set;
  }

  // Plain at first, whole textures from the start: a surface whose maps arrive
  // later would need its shader built twice.
  const rgb = hexToRgb(colorHex);
  const albedoCanvas = plainCanvas(...rgb);
  const normalCanvas = plainCanvas(128, 128, 255);
  const roughnessCanvas = plainCanvas(224, 224, 224);
  const aoCanvas = plainCanvas(255, 255, 255);

  if (!albedoCanvas || !normalCanvas || !roughnessCanvas || !aoCanvas) {
    return null;
  }

  const map = wrapCanvasTexture(albedoCanvas, true, false);
  const normalMap = wrapCanvasTexture(normalCanvas, false, false);
  const roughnessMap = wrapCanvasTexture(roughnessCanvas, false, false);
  const aoMap = wrapCanvasTexture(aoCanvas, false, true);

  let disposed = false;
  let waiting: Set<() => void> | null = new Set();
  const release = (): void => {
    if (disposed) return;
    disposed = true;
    waiting = null;
    disposeCanvasTexture(map);
    disposeCanvasTexture(normalMap);
    disposeCanvasTexture(roughnessMap);
    disposeCanvasTexture(aoMap);
  };

  const set: PbrTextureSet = {
    map,
    normalMap,
    roughnessMap,
    aoMap,
    normalScale: patternRelief(pattern, variant),
    whenPainted: (then) => {
      waiting?.add(then);
      return () => void waiting?.delete(then);
    },
    dispose: () => {
      if (PBR_CACHE.get(key)?.set === set) {
        PBR_CACHE.delete(key);
      }
      release();
    },
  };

  requestPattern({ pattern, variant, rgb, size }, (painted) => {
    if (disposed) return;
    fillCanvas(albedoCanvas, painted.albedo, size);
    fillCanvas(normalCanvas, painted.normal, size);
    fillCanvas(roughnessCanvas, painted.roughness, size);
    fillCanvas(aoCanvas, painted.ao, size);
    for (const texture of [map, normalMap, roughnessMap, aoMap]) redrawTexture(texture);
    const told = waiting ?? [];
    waiting = null;
    for (const then of told) then();
  });

  PBR_CACHE.set(key, { set, release });
  while (PBR_CACHE.size > maxEntries) {
    const oldest = PBR_CACHE.keys().next();
    if (oldest.done) break;
    // Drop from the lookup cache without zeroing canvas backing stores: a live
    // scene material may still hold references to the evicted textures, and
    // zeroing img.width/height triggers WebGL `texSubImage2D: no canvas` /
    // `glTexStorage2D` errors on the next frame. Full disposal happens in
    // `clearPbrTextureCache()` on viewer teardown.
    PBR_CACHE.delete(oldest.value);
  }

  return set;
}

function loadCachedExternalTexture(
  uri: string,
  srgb: boolean,
  isAo: boolean,
  repeatX: number,
  repeatY: number,
  rotationRad: number,
  onUpdate?: () => void,
): THREE.Texture | null {
  if (!SAFE_TEXTURE_URI_RE.test(uri)) return null;
  if (typeof document === "undefined" || typeof Image === "undefined") return null;

  const constrained = getDeviceBudgets().tier === "constrained";
  const maxEntries = constrained ? 32 : 64;
  const key = `${uri}|${srgb ? "s" : "l"}|${isAo ? "ao" : "uv"}|${repeatX.toFixed(4)}|${repeatY.toFixed(4)}|${rotationRad.toFixed(4)}`;

  const existing = EXTERNAL_CACHE.get(key);
  if (existing) {
    EXTERNAL_CACHE.delete(key);
    EXTERNAL_CACHE.set(key, existing);
    if (onUpdate) {
      if (existing.loaded) {
        onUpdate();
      } else {
        existing.listeners.add(onUpdate);
      }
    }
    return existing.texture;
  }

  if (!sharedTextureLoader) {
    sharedTextureLoader = new THREE.TextureLoader();
    sharedTextureLoader.setCrossOrigin("anonymous");
  }

  const listeners = new Set<() => void>();
  if (onUpdate) listeners.add(onUpdate);

  let entryRef: CachedExternalTexture | null = null;
  const texture = sharedTextureLoader.load(
    uri,
    (loadedTex) => {
      loadedTex.needsUpdate = true;
      if (entryRef) {
        entryRef.loaded = true;
        for (const cb of entryRef.listeners) cb();
        entryRef.listeners.clear();
      }
    },
    undefined,
    () => {
      if (entryRef) entryRef.listeners.clear();
    },
  );

  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  texture.anisotropy = 8;
  texture.repeat.set(repeatX, repeatY);
  if (rotationRad !== 0) {
    texture.center.set(0.5, 0.5);
    texture.rotation = rotationRad;
  }
  if (isAo) texture.channel = 0;

  entryRef = { texture, loaded: false, listeners };
  EXTERNAL_CACHE.set(key, entryRef);

  while (EXTERNAL_CACHE.size > maxEntries) {
    const oldest = EXTERNAL_CACHE.keys().next();
    if (oldest.done) break;
    const evicted = EXTERNAL_CACHE.get(oldest.value);
    EXTERNAL_CACHE.delete(oldest.value);
    if (evicted) {
      evicted.listeners.clear();
      evicted.texture.dispose();
    }
  }

  return texture;
}

/**
 * Load external PBR texture maps (`https://`, relative `/...`, or `data:image/...`)
 * via `THREE.TextureLoader`, applying real-world UV scaling (`tileWidthMm` /
 * `tileHeightMm` relative to the default 1500 mm box UV tile), rotation,
 * anisotropy, color space, and LRU caching.
 *
 * Returns an empty object in headless Node environments.
 */
export function loadExternalPbrMaps(
  textures: MaterialTextureMaps,
  onUpdate?: () => void,
): ExternalPbrMaps {
  if (typeof document === "undefined" || typeof Image === "undefined") return {};

  const tileW =
    textures.tileWidthMm !== undefined && Number.isFinite(textures.tileWidthMm) && textures.tileWidthMm > 0
      ? textures.tileWidthMm
      : DEFAULT_TILE_MM;
  const tileH =
    textures.tileHeightMm !== undefined && Number.isFinite(textures.tileHeightMm) && textures.tileHeightMm > 0
      ? textures.tileHeightMm
      : DEFAULT_TILE_MM;
  const repeatX = DEFAULT_TILE_MM / tileW;
  const repeatY = DEFAULT_TILE_MM / tileH;
  const rotationRad =
    textures.rotationDeg !== undefined && Number.isFinite(textures.rotationDeg)
      ? (textures.rotationDeg * Math.PI) / 180
      : 0;

  const out: ExternalPbrMaps = {};

  if (textures.albedo) {
    const tex = loadCachedExternalTexture(textures.albedo, true, false, repeatX, repeatY, rotationRad, onUpdate);
    if (tex) out.map = tex;
  }
  if (textures.normal) {
    const tex = loadCachedExternalTexture(textures.normal, false, false, repeatX, repeatY, rotationRad, onUpdate);
    if (tex) out.normalMap = tex;
  } else if (textures.bump) {
    const tex = loadCachedExternalTexture(textures.bump, false, false, repeatX, repeatY, rotationRad, onUpdate);
    if (tex) out.bumpMap = tex;
  }
  if (textures.roughness) {
    const tex = loadCachedExternalTexture(textures.roughness, false, false, repeatX, repeatY, rotationRad, onUpdate);
    if (tex) out.roughnessMap = tex;
  }
  if (textures.ao) {
    const tex = loadCachedExternalTexture(textures.ao, false, true, repeatX, repeatY, rotationRad, onUpdate);
    if (tex) out.aoMap = tex;
  }
  if (textures.metalness) {
    const tex = loadCachedExternalTexture(textures.metalness, false, false, repeatX, repeatY, rotationRad, onUpdate);
    if (tex) out.metalnessMap = tex;
  }
  if (textures.emissive) {
    const tex = loadCachedExternalTexture(textures.emissive, true, false, repeatX, repeatY, rotationRad, onUpdate);
    if (tex) out.emissiveMap = tex;
  }

  return out;
}

const TEXTURE_URI_SLOTS = ["albedo", "normal", "roughness", "ao", "metalness", "emissive", "bump"] as const;

/** How a material's tiling scales and turns its procedural pattern. */
export interface ProceduralTileTransform {
  readonly repeatX: number;
  readonly repeatY: number;
  readonly rotationRad: number;
}

const tileMm = (v: number | undefined): number | undefined => (v !== undefined && Number.isFinite(v) && v > 0 ? v : undefined);

/**
 * The repeat and turn a material's `textures` tiling asks of its procedural
 * pattern, on the same scale external maps use (relative to the default
 * 1500 mm box UV tile), or null when it asks for none. A material with image
 * maps tiles those instead (`loadExternalPbrMaps`), so it gets null here.
 */
export function proceduralTileTransform(textures: MaterialTextureMaps | undefined): ProceduralTileTransform | null {
  if (!textures || TEXTURE_URI_SLOTS.some((slot) => textures[slot] !== undefined)) return null;
  const w = tileMm(textures.tileWidthMm);
  const h = tileMm(textures.tileHeightMm);
  const rotationDeg = textures.rotationDeg !== undefined && Number.isFinite(textures.rotationDeg) ? textures.rotationDeg : 0;
  if (w === undefined && h === undefined && rotationDeg === 0) return null;
  return { repeatX: DEFAULT_TILE_MM / (w ?? DEFAULT_TILE_MM), repeatY: DEFAULT_TILE_MM / (h ?? DEFAULT_TILE_MM), rotationRad: (rotationDeg * Math.PI) / 180 };
}

/** `material`'s copy of a shared procedural texture with its own repeat and turn (the image is shared, not copied). */
function tiledCopy(texture: THREE.Texture, tile: ProceduralTileTransform, material: THREE.Material): THREE.Texture {
  const copy = texture.clone();
  copy.wrapS = THREE.RepeatWrapping;
  copy.wrapT = THREE.RepeatWrapping;
  copy.repeat.set(tile.repeatX, tile.repeatY);
  copy.rotation = tile.rotationRad;
  copy.needsUpdate = true;
  material.addEventListener("dispose", () => copy.dispose());
  return copy;
}

/** How far light turns on a painted edge: one from black to white reads as a clear step. */
const RELIEF_STRENGTH = 3;
const reliefNormals = (height: Uint8Array, width: number, rows: number) => heightFieldToNormalRgba(height, width, RELIEF_STRENGTH, rows);

/**
 * Build a `THREE.MeshStandardMaterial` or `THREE.MeshPhysicalMaterial` with
 * full procedural PBR maps (in physical mode), optional external texture map
 * overlays, clearcoat, optical transmission/IOR, microfiber sheen, and emissive
 * parameters. Safe in headless Node environments without DOM.
 */
export function buildPbrMaterial(options: BuildPbrMaterialOptions): THREE.MeshStandardMaterial {
  const matDef = options.matDef ?? null;
  // Water owns its look: refractive with ripples in realistic, a flat colour in every other style.
  if (matDef?.pattern === "water") {
    return buildWaterMaterial({
      color: options.color,
      roughness: options.roughness,
      ...(options.opacity !== undefined ? { opacity: options.opacity } : {}),
      matDef,
      ...(options.depthM !== undefined ? { depthM: options.depthM } : {}),
      physical: options.physical,
      ...(options.polygonOffset ? { polygonOffset: options.polygonOffset } : {}),
      toNormalCanvas: heightFieldToNormalCanvas,
    });
  }
  const hasPhysicalProps =
    matDef !== null &&
    (matDef.clearcoat !== undefined ||
      matDef.transmission !== undefined ||
      matDef.ior !== undefined ||
      matDef.sheen !== undefined);
  const usePhysical = options.physical || hasPhysicalProps;

  const defaultPattern: MaterialPattern | undefined =
    options.group === "wall"
      ? "gypsum"
      : options.group === "slab"
        ? "concrete"
        : options.group === "filler"
          ? "wood"
          : undefined;
  // Laid once, a painting's own u and v take the place of the ones a pattern repeats on.
  const paint = matDef?.textures?.paint;
  const pattern = paint && matDef.textures?.fit === "once" ? undefined : (matDef?.pattern ?? (paint ? undefined : defaultPattern));
  const isTransparent = options.opacity !== undefined && options.opacity < 1;
  const colorHex = `#${(options.color & 0xffffff).toString(16).padStart(6, "0")}`;

  const pbrMaps =
    options.physical && pattern && !isTransparent
      ? proceduralPbrMaps(pattern, colorHex, options.materialId)
      : null;
  const basicMaps =
    !options.physical && pattern && !isTransparent
      ? proceduralMaterialMaps(pattern, colorHex, options.materialId)
      : null;
  const externalMaps: ExternalPbrMaps = matDef?.textures
    ? loadExternalPbrMaps(matDef.textures, options.onTextureLoaded)
    : {};

  const hasColorMap = Boolean(externalMaps.map ?? pbrMaps?.map ?? basicMaps?.map);
  const baseColor = hasColorMap ? 0xffffff : options.color;

  const mat: THREE.MeshStandardMaterial = usePhysical
    ? new THREE.MeshPhysicalMaterial({
        color: baseColor,
        roughness: options.roughness,
        metalness: options.metalness,
      })
    : new THREE.MeshStandardMaterial({
        color: baseColor,
        roughness: options.roughness,
        metalness: options.metalness,
      });

  if (options.doubleSide) {
    mat.side = THREE.DoubleSide;
  }

  if (options.polygonOffset) {
    mat.polygonOffset = true;
    mat.polygonOffsetFactor = options.polygonOffset.factor;
    mat.polygonOffsetUnits = options.polygonOffset.units;
  }

  if (isTransparent && options.opacity !== undefined) {
    mat.transparent = true;
    mat.opacity = options.opacity;
    mat.depthWrite = false;
  }

  // Apply procedural base maps first (3 samplers: map + normalMap + roughnessMap — keeping WebGL2 fragment
  // texture unit count well below MAX_TEXTURE_IMAGE_UNITS(16) alongside PMREM + sun/spot shadows + IES cookies),
  // then overlay any explicit external texture maps.
  if (pbrMaps) {
    mat.map = pbrMaps.map;
    mat.normalMap = pbrMaps.normalMap;
    mat.normalScale.set(pbrMaps.normalScale, pbrMaps.normalScale);
    mat.roughnessMap = pbrMaps.roughnessMap;
  } else if (basicMaps) {
    mat.map = basicMaps.map;
    mat.bumpMap = basicMaps.bumpMap;
    mat.bumpScale = basicMaps.bumpScale;
    holdProceduralMaps(basicMaps, mat);
  }

  // A material's own tiling (a project material's tile size) scales its procedural pattern.
  const tile = pbrMaps || basicMaps ? proceduralTileTransform(matDef?.textures) : null;
  if (tile) {
    if (mat.map) mat.map = tiledCopy(mat.map, tile, mat);
    if (mat.normalMap) mat.normalMap = tiledCopy(mat.normalMap, tile, mat);
    if (mat.roughnessMap) mat.roughnessMap = tiledCopy(mat.roughnessMap, tile, mat);
    if (mat.bumpMap) mat.bumpMap = tiledCopy(mat.bumpMap, tile, mat);
  }
  if (pbrMaps) {
    const copies = tile ? [mat.map, mat.normalMap, mat.roughnessMap] : [];
    const forget = pbrMaps.whenPainted(() => {
      for (const copy of copies) if (copy) redrawTexture(copy);
      options.onTextureLoaded?.();
    });
    mat.addEventListener("dispose", forget);
  }

  if (externalMaps.map) mat.map = externalMaps.map;
  if (externalMaps.normalMap) {
    mat.normalMap = externalMaps.normalMap;
    const scale = matDef?.textures?.normalScale ?? 1;
    mat.normalScale.set(scale, scale);
  } else if (externalMaps.bumpMap) {
    mat.bumpMap = externalMaps.bumpMap;
    mat.bumpScale = 0.012;
  } else if (matDef?.textures?.normalScale !== undefined && mat.normalMap) {
    const scale = matDef.textures.normalScale;
    mat.normalScale.set(scale, scale);
  }
  if (externalMaps.roughnessMap) mat.roughnessMap = externalMaps.roughnessMap;
  if (externalMaps.aoMap) {
    mat.aoMap = externalMaps.aoMap;
    mat.aoMap.channel = 0;
    mat.aoMapIntensity = 0.65;
  }
  if (externalMaps.metalnessMap) mat.metalnessMap = externalMaps.metalnessMap;
  if (externalMaps.emissiveMap) {
    mat.emissiveMap = externalMaps.emissiveMap;
    if (!matDef?.emissive) mat.emissive.set(0xffffff);
  }

  const painted = matDef && paint ? (options.paintings?.maps(matDef, mat, reliefNormals) ?? {}) : {};
  if (painted.color) {
    mat.map = painted.color;
    mat.color.set(0xffffff);
  }
  if (painted.relief) {
    mat.normalMap = painted.relief;
    mat.bumpMap = null;
    const scale = matDef?.textures?.normalScale ?? 1;
    mat.normalScale.set(scale, scale);
  }
  if (painted.roughness) {
    mat.roughnessMap = painted.roughness;
    mat.roughness = 1;
  }
  if (painted.glow) {
    mat.emissiveMap = painted.glow;
    mat.emissive.set(0xffffff);
    mat.emissiveIntensity = matDef?.emissiveIntensity ?? 1;
  }

  if (matDef?.emissive !== undefined) {
    mat.emissive.set(matDef.emissive);
    mat.emissiveIntensity = matDef.emissiveIntensity ?? 1;
  } else if (matDef?.emissiveIntensity !== undefined && externalMaps.emissiveMap) {
    mat.emissiveIntensity = matDef.emissiveIntensity;
  }

  if (mat instanceof THREE.MeshPhysicalMaterial) {
    if (matDef?.clearcoat !== undefined) {
      mat.clearcoat = matDef.clearcoat;
    }
    if (matDef?.clearcoatRoughness !== undefined) {
      mat.clearcoatRoughness = matDef.clearcoatRoughness;
    }
    if (matDef?.ior !== undefined) {
      mat.ior = matDef.ior;
    }
    if (matDef?.transmission !== undefined) {
      mat.transmission = matDef.transmission;
      if (matDef.transmission > 0) {
        mat.thickness = 0.02;
        if (matDef.ior === undefined) mat.ior = 1.52;
      }
    }
    if (matDef?.sheen !== undefined) {
      mat.sheen = matDef.sheen;
    }
    if (matDef?.sheenColor !== undefined) {
      mat.sheenColor.set(matDef.sheenColor);
    }

    if ((matDef?.transmission ?? 0) > 0) {
      mat.envMapIntensity = 1.35;
    } else if (options.metalness >= 0.5) {
      mat.envMapIntensity = 1.15;
    } else if ((matDef?.clearcoat ?? 0) > 0) {
      mat.envMapIntensity = 1.1;
    } else {
      mat.envMapIntensity = 1.0;
    }
  }

  mat.needsUpdate = true;
  return mat;
}
