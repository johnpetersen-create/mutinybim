import * as THREE from "three";
import { laidWhole, type MaterialDef, type MaterialPattern, type MaterialTextureMaps } from "@permitzip/bim-kernel";
import { getDeviceBudgets } from "./device-profile";
import { PICTURE_SLOTS, UV_UNIT_MM, wearPictures } from "./material-pictures";
import type { PaintTextures } from "./paint-textures";
import { requestPattern } from "./pattern-painter";
import { heightFieldToNormalRgba, patternRelief, type PatternVariant } from "./pattern-synthesis";
import { BARREL_TILE_ID, holdProceduralMaps, proceduralMaterialMaps } from "./procedural-textures";
import { buildWaterMaterial, clearWaterTextureCache } from "./water-surface";

/**
 * Physically based 4-map procedural texture synthesis (albedo, tangent-space
 * Sobel normal, spatial roughness, and micro-crevice ambient occlusion),
 * and unified `MeshStandardMaterial` / `MeshPhysicalMaterial` construction.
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

interface CachedPbrEntry {
  readonly set: PbrTextureSet | null;
  readonly release: () => void;
}

const PBR_CACHE = new Map<string, CachedPbrEntry>();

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

function resolvePatternVariant(pattern: MaterialPattern, materialId?: string, finish?: MaterialDef | null): PatternVariant {
  const id = materialId ?? "";
  switch (pattern) {
    case "wood":
      return /(floor|plank|deck|siding|slat|parquet|fence)/i.test(id) ? "planks" : "veneer";
    case "stone":
      if (/(marble|carrara|calacatta|onyx)/i.test(id)) return "marble";
      if (/terrazzo/i.test(id)) return "terrazzo";
      return "limestone";
    case "metal":
      if (/(standing|roof|cladding|zinc|seam)/i.test(id)) return "standing_seam";
      if (/(corten|rust|weather)/i.test(id)) return "corten";
      return /(brush|stainless|satin|hairline)/i.test(id) ? "brushed" : "smooth";
    case "concrete":
      if (/flut/i.test(id)) return "fluted";
      if (/board/i.test(id)) return "board";
      if (/(cmu|block|masonry)/i.test(id)) return "block";
      if (/(precast|formed|tilt)/i.test(id)) return "formed";
      return "default";
    case "tile":
      if (BARREL_TILE_ID.test(id)) return "barrel";
      if (/(ceramic|porcelain|subway|floor|bath|quarry|mosaic)/i.test(id)) return "ceramic";
      return "acoustic";
    case "fabric":
      if (/carpet/i.test(id) || /carpet/i.test(finish?.id ?? "") || /carpet/i.test(finish?.name ?? "")) return "carpet";
      if (/(leather|saddle|cognac|hide)/i.test(id)) return "leather";
      return "boucle";
    case "insulation":
      // Boards, foams and jackets have a smooth face. Anything else is wool.
      return /(xps|eps|polyiso|foam|board|rigid|elastomer|asj|fsk|jacket|spray)/i.test(id) ? "foam" : "default";
    case "earth":
      if (/(turf|grass|lawn|meadow)/i.test(id)) return "turf";
      if (/(asphalt|paving|tarmac|road|bitumen)/i.test(id)) return "asphalt";
      return "mulch";
    default:
      return "default";
  }
}

/** Whether a finish is plain wood, which things are cut from board by board. Planks and siding are boards already, laid in the picture, and a painting goes where it was painted. */
export function cutFromBoards(material: MaterialDef | null | undefined): boolean {
  return material?.pattern === "wood" && !material.textures?.paint && resolvePatternVariant("wood", material.id) === "veneer";
}

/** Dispose and evict every cached procedural PBR texture. */
export function clearPbrTextureCache(): void {
  for (const entry of PBR_CACHE.values()) {
    entry.release();
  }
  PBR_CACHE.clear();
  clearWaterTextureCache();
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
  finish?: MaterialDef | null,
): PbrTextureSet | null {
  if (!pattern || pattern === "solid" || pattern === "glass" || pattern === "water") return null;
  if (typeof document === "undefined") return null;

  const constrained = getDeviceBudgets().tier === "constrained";
  const size = constrained ? 256 : 512;
  // Keep capacity comfortably above a full multi-discipline model's active
  // material palette (~70–120 materials) so live scene materials never get
  // evicted mid-render.
  const maxEntries = constrained ? 96 : 192;
  const variant = resolvePatternVariant(pattern, materialId, finish);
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
 * maps tiles those instead (`wearPictures`), so it gets null here.
 */
export function proceduralTileTransform(textures: MaterialTextureMaps | undefined): ProceduralTileTransform | null {
  if (!textures || PICTURE_SLOTS.some((slot) => textures[slot] !== undefined)) return null;
  const w = tileMm(textures.tileWidthMm);
  const h = tileMm(textures.tileHeightMm);
  const rotationDeg = textures.rotationDeg !== undefined && Number.isFinite(textures.rotationDeg) ? textures.rotationDeg : 0;
  if (w === undefined && h === undefined && rotationDeg === 0) return null;
  return { repeatX: UV_UNIT_MM / (w ?? UV_UNIT_MM), repeatY: UV_UNIT_MM / (h ?? UV_UNIT_MM), rotationRad: (rotationDeg * Math.PI) / 180 };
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
 * full procedural PBR maps (in physical mode), the pictures the
 * material names, clearcoat, optical transmission/IOR, microfiber sheen, and emissive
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
          ? "metal" // A frame with no material looks like dark painted metal (`SURFACE_GROUP_LOOK`).
          : undefined;
  // Laid once, a painting's own u and v take the place of the ones a pattern repeats on.
  const paint = matDef?.textures?.paint;
  const pattern = paint && laidWhole(matDef.textures?.fit) ? undefined : (matDef?.pattern ?? (paint ? undefined : defaultPattern));
  const isTransparent = options.opacity !== undefined && options.opacity < 1;
  const colorHex = `#${(options.color & 0xffffff).toString(16).padStart(6, "0")}`;

  const pbrMaps =
    options.physical && pattern && !isTransparent
      ? proceduralPbrMaps(pattern, colorHex, options.materialId, matDef)
      : null;
  const basicMaps =
    !options.physical && pattern && !isTransparent
      ? proceduralMaterialMaps(pattern, colorHex, options.materialId)
      : null;

  const hasColorMap = Boolean(pbrMaps?.map ?? basicMaps?.map);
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
  // until the pictures the material names have come (`wearPictures`).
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

  if (matDef?.textures?.normalScale !== undefined && matDef.textures.normal === undefined && mat.normalMap) {
    mat.normalScale.setScalar(matDef.textures.normalScale);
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
  if (painted.normal) {
    mat.normalMap = painted.normal;
    mat.bumpMap = null;
    const scale = matDef?.textures?.normalScale ?? 1;
    mat.normalScale.set(scale, scale);
  }
  if (painted.shine) {
    // One picture for both: roughness is read from its green, metal from its blue.
    mat.roughnessMap = painted.shine;
    mat.metalnessMap = painted.shine;
    mat.roughness = matDef?.roughness ?? 1;
    mat.metalness = matDef?.metalness ?? 1;
  }
  if (painted.cutout) {
    mat.alphaMap = painted.cutout;
    mat.alphaTest = matDef?.textures?.cutout ?? 0.5;
    // Where the screen is smoothed, so is the cut edge: thin hairs fade out instead of breaking into dots. Nothing has to be sorted for it.
    mat.alphaToCoverage = true;
    // How much of a pixel an edge covers is said by its alpha, which mustn't stay in the picture: the page behind it would shine through as white dots.
    mat.blending = THREE.CustomBlending;
    mat.blendSrc = THREE.OneFactor;
    mat.blendDst = THREE.ZeroFactor;
    mat.blendSrcAlpha = THREE.OneFactor;
    mat.blendDstAlpha = THREE.OneMinusSrcAlphaFactor;
  }
  if (painted.glow) {
    mat.emissiveMap = painted.glow;
    mat.emissive.set(0xffffff);
    mat.emissiveIntensity = matDef?.emissiveIntensity ?? 1;
  }

  if (matDef?.emissive !== undefined) {
    mat.emissive.set(matDef.emissive);
    mat.emissiveIntensity = matDef.emissiveIntensity ?? 1;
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
    } else if (options.metalness >= 0.5 && !painted.shine) {
      mat.envMapIntensity = 1.15;
    } else if ((matDef?.clearcoat ?? 0) > 0) {
      mat.envMapIntensity = 1.1;
    } else {
      mat.envMapIntensity = 1.0;
    }
  }

  mat.needsUpdate = true;
  if (matDef) wearPictures(mat, matDef, { color: options.color, roughness: options.roughness, realistic: options.physical }, options.onTextureLoaded);
  return mat;
}
