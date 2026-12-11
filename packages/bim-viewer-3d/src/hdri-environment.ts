import * as THREE from "three";
import { RGBELoader } from "three/examples/jsm/loaders/RGBELoader.js";
import * as ExrLoaderModule from "three/examples/jsm/loaders/EXRLoader.js";

/**
 * Calibrated equirectangular HDRI environment loader and zero-network
 * procedural HDRI generator for realistic PBR reflections and IBL.
 *
 * Supports `.hdr` (RGBE), `.exr` (OpenEXR), and synchronous built-in
 * `preset:<name>` environments, baked via `THREE.PMREMGenerator` into an
 * LRU-bounded cache with in-flight request deduplication and clean GPU
 * render-target disposal.
 */

export const BUILT_IN_HDRI_PRESETS = ["overcast", "golden_hour", "studio"] as const;
export type BuiltInHdriPreset = (typeof BUILT_IN_HDRI_PRESETS)[number];

export const DEFAULT_HDRI_CACHE_MAX_ENTRIES = 6;
const DEFAULT_PROCEDURAL_WIDTH = 256;
const DEFAULT_PROCEDURAL_HEIGHT = 128;

const MIN_CALIBRATED_RADIANCE = 0.15;
const MAX_CALIBRATED_RADIANCE = 1.8;
const DEG_TO_RAD = Math.PI / 180;

const BUILT_IN_PRESET_SET: ReadonlySet<string> = new Set<string>(BUILT_IN_HDRI_PRESETS);

const SAFE_HTTPS_URI_RE = /^https:\/\/[^\s/][^\s]*$/;
const SAFE_RELATIVE_URI_RE = /^\/(?!\/)[^\s]+$/;
const SAFE_DATA_OCTET_URI_RE = /^data:application\/octet-stream;base64,[A-Za-z0-9+/=]+$/;
const EXR_EXTENSION_RE = /\.exr(?:$|[?#])/i;
// OpenEXR magic header bytes (0x76 0x2f 0x31 0x01) encoded in base64 start with "di8xAQ".
const EXR_DATA_URI_MAGIC_PREFIX = "data:application/octet-stream;base64,di8xAQ";

interface HdrDataTextureLoader {
  setDataType(type: THREE.TextureDataType): this;
  loadAsync(url: string): Promise<THREE.DataTexture>;
}

type HdrDataTextureLoaderCtor = new (manager?: THREE.LoadingManager) => HdrDataTextureLoader;

export interface PmremGeneratorLike {
  fromEquirectangular(equirectangular: THREE.Texture): THREE.WebGLRenderTarget;
  dispose(): void;
}

export interface HdriEnvironmentLoaderOptions {
  /** Maximum number of cached PMREM environment entries before LRU eviction (default 6). */
  readonly maxEntries?: number;
  /** Optional PMREM generator factory (primarily for unit testing without WebGL). */
  readonly pmremFactory?: (renderer: THREE.WebGLRenderer) => PmremGeneratorLike;
  /** Optional `.hdr` loader override (primarily for unit testing). */
  readonly hdrLoader?: (uri: string) => Promise<THREE.DataTexture>;
  /** Optional `.exr` loader override (primarily for unit testing). */
  readonly exrLoader?: (uri: string) => Promise<THREE.DataTexture>;
}

export interface HdriApplyEnvironmentOptions {
  /** Environment IBL intensity clamped to `[0, 3]` (default `1.0`). */
  readonly intensity?: number;
  /** Horizontal Y-axis environment rotation in degrees (default `0`). */
  readonly rotationDeg?: number;
  /** When `true`, also assign the environment texture to `scene.background` and align `scene.backgroundRotation.y`. */
  readonly asBackground?: boolean;
}

export interface HdriLoadAndApplyOptions extends HdriApplyEnvironmentOptions {
  readonly renderer?: THREE.WebGLRenderer | null;
  readonly scene: THREE.Scene;
  readonly uri: string;
}

interface CachedHdriEntry {
  readonly texture: THREE.Texture;
  readonly target: THREE.WebGLRenderTarget | null;
  readonly ownedTexture: THREE.Texture | null;
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge1 <= edge0) return x >= edge1 ? 1 : 0;
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function normalize3(x: number, y: number, z: number): readonly [number, number, number] {
  const len = Math.hypot(x, y, z);
  if (len <= 1e-8) return [0, 1, 0];
  return [x / len, y / len, z / len];
}

/** Parse a `preset:<name>` URI into a validated `BuiltInHdriPreset`, or `null`. */
export function parseBuiltInHdriPreset(uri: string): BuiltInHdriPreset | null {
  if (typeof uri !== "string" || !uri.startsWith("preset:")) return null;
  const name = uri.slice("preset:".length);
  return BUILT_IN_PRESET_SET.has(name) ? (name as BuiltInHdriPreset) : null;
}

/**
 * Validate whether `uri` is an allowed HDRI source:
 * - `https://...`
 * - `/...` (same-origin root-relative path; rejects protocol-relative `//...`)
 * - `preset:overcast` | `preset:golden_hour` | `preset:studio`
 * - `data:application/octet-stream;base64,...`
 */
export function isSafeHdriUri(uri: string): boolean {
  if (typeof uri !== "string" || uri.length === 0) return false;
  if (parseBuiltInHdriPreset(uri) !== null) return true;
  if (SAFE_HTTPS_URI_RE.test(uri)) return true;
  if (SAFE_RELATIVE_URI_RE.test(uri)) return true;
  if (SAFE_DATA_OCTET_URI_RE.test(uri)) return true;
  return false;
}

const OVERCAST_SUN_DIR = normalize3(0.45, 0.72, 0.53);
const GOLDEN_HOUR_SUN_DIR = normalize3(0.8, 0.21, 0.56);
const STUDIO_KEY_DIR = normalize3(0.75, 0.34, 0.56);
const STUDIO_FILL_DIR = normalize3(-0.78, 0.28, -0.56);

function evaluatePresetRadiance(
  preset: BuiltInHdriPreset,
  dx: number,
  dy: number,
  dz: number,
): readonly [number, number, number] {
  let r: number;
  let g: number;
  let b: number;

  switch (preset) {
    case "overcast": {
      if (dy >= 0) {
        const t = Math.pow(dy, 0.55);
        r = lerp(0.94, 0.74, t);
        g = lerp(0.97, 0.82, t);
        b = lerp(1.01, 0.94, t);

        const cloud = 1 + 0.07 * Math.sin(dx * 3.2 + dz * 2.1) * Math.cos(dz * 2.8 - dy * 1.9);
        r *= cloud;
        g *= cloud;
        b *= cloud;

        const sunDot = Math.max(
          0,
          dx * OVERCAST_SUN_DIR[0] + dy * OVERCAST_SUN_DIR[1] + dz * OVERCAST_SUN_DIR[2],
        );
        const sunGlow = Math.pow(sunDot, 6) * 0.34;
        r += sunGlow * 1.04;
        g += sunGlow * 1.02;
        b += sunGlow * 0.97;
      } else {
        const groundT = Math.pow(-dy, 0.45);
        r = lerp(0.88, 0.26, groundT);
        g = lerp(0.91, 0.27, groundT);
        b = lerp(0.95, 0.29, groundT);
      }
      break;
    }

    case "golden_hour": {
      const sunDot = dx * GOLDEN_HOUR_SUN_DIR[0] + dy * GOLDEN_HOUR_SUN_DIR[1] + dz * GOLDEN_HOUR_SUN_DIR[2];
      const sunPos = Math.max(0, sunDot);
      if (dy >= 0) {
        const t = Math.pow(dy, 0.52);
        r = lerp(0.86, 0.19, t);
        g = lerp(0.54, 0.32, t);
        b = lerp(0.32, 0.62, t);

        const halo = Math.pow(sunPos, 4);
        r += halo * 0.5;
        g += halo * 0.3;
        b += halo * 0.12;

        const core = Math.pow(sunPos, 40);
        r += core * 0.55;
        g += core * 0.42;
        b += core * 0.22;

        const oppZenith = Math.max(0, -sunDot) * dy;
        r *= 1 - 0.15 * oppZenith;
        g *= 1 - 0.08 * oppZenith;
        b *= 1 + 0.12 * oppZenith;
      } else {
        const groundT = Math.pow(-dy, 0.42);
        r = lerp(0.62, 0.18, groundT);
        g = lerp(0.42, 0.17, groundT);
        b = lerp(0.29, 0.19, groundT);
      }
      break;
    }

    case "studio": {
      if (dy >= 0) {
        const t = Math.pow(dy, 0.6);
        r = lerp(0.46, 0.34, t);
        g = lerp(0.48, 0.36, t);
        b = lerp(0.51, 0.4, t);
      } else {
        const groundT = Math.pow(-dy, 0.5);
        r = lerp(0.44, 0.21, groundT);
        g = lerp(0.46, 0.22, groundT);
        b = lerp(0.48, 0.24, groundT);
      }

      // Overhead diffused architectural softbox
      const softbox = smoothstep(0.58, 0.8, dy);
      r += softbox * 1.12;
      g += softbox * 1.13;
      b += softbox * 1.16;

      // Warm key reflector card
      const keyDot = dx * STUDIO_KEY_DIR[0] + dy * STUDIO_KEY_DIR[1] + dz * STUDIO_KEY_DIR[2];
      const keyCard = smoothstep(0.66, 0.88, keyDot);
      r += keyCard * 0.96;
      g += keyCard * 0.86;
      b += keyCard * 0.7;

      // Cool opposing fill reflector card
      const fillDot = dx * STUDIO_FILL_DIR[0] + dy * STUDIO_FILL_DIR[1] + dz * STUDIO_FILL_DIR[2];
      const fillCard = smoothstep(0.64, 0.86, fillDot);
      r += fillCard * 0.48;
      g += fillCard * 0.62;
      b += fillCard * 0.82;

      // Subtle crisp horizon studio strip for metallic/glazing edge highlights
      const rim = Math.exp(-Math.pow((dy - 0.05) / 0.08, 2)) * 0.22;
      r += rim;
      g += rim;
      b += rim * 1.02;
      break;
    }
  }

  return [
    clamp(r, MIN_CALIBRATED_RADIANCE, MAX_CALIBRATED_RADIANCE),
    clamp(g, MIN_CALIBRATED_RADIANCE, MAX_CALIBRATED_RADIANCE),
    clamp(b, MIN_CALIBRATED_RADIANCE, MAX_CALIBRATED_RADIANCE),
  ];
}

/**
 * Build a deterministic, calibrated floating-point equirectangular HDR
 * `THREE.DataTexture` (`THREE.FloatType`, `EquirectangularReflectionMapping`,
 * `LinearSRGBColorSpace`) for an offline built-in lighting preset.
 *
 * All channels are calibrated into `[0.15, 1.8]` linear radiance so PBR white
 * architectural surfaces retain tonal separation without clipping.
 */
export function buildProceduralHdriTexture(
  preset: BuiltInHdriPreset,
  width = DEFAULT_PROCEDURAL_WIDTH,
  height = DEFAULT_PROCEDURAL_HEIGHT,
): THREE.DataTexture {
  const w = Math.max(16, Math.min(2048, Math.floor(Number.isFinite(width) ? width : DEFAULT_PROCEDURAL_WIDTH)));
  const h = Math.max(8, Math.min(1024, Math.floor(Number.isFinite(height) ? height : DEFAULT_PROCEDURAL_HEIGHT)));
  const data = new Float32Array(w * h * 4);

  for (let y = 0; y < h; y++) {
    // OpenGL bottom-up DataTexture (flipY=false): y=0 -> nadir (-pi/2), y=h-1 -> zenith (+pi/2)
    const v = (y + 0.5) / h;
    const elevation = (v - 0.5) * Math.PI;
    const dy = Math.sin(elevation);
    const cosEl = Math.cos(elevation);

    for (let x = 0; x < w; x++) {
      const u = (x + 0.5) / w;
      const azimuth = (u - 0.5) * Math.PI * 2;
      const dx = Math.cos(azimuth) * cosEl;
      const dz = Math.sin(azimuth) * cosEl;

      const [r, g, b] = evaluatePresetRadiance(preset, dx, dy, dz);
      const idx = (y * w + x) * 4;
      data[idx] = r;
      data[idx + 1] = g;
      data[idx + 2] = b;
      data[idx + 3] = 1.0;
    }
  }

  const texture = new THREE.DataTexture(data, w, h, THREE.RGBAFormat, THREE.FloatType);
  texture.mapping = THREE.EquirectangularReflectionMapping;
  texture.colorSpace = THREE.LinearSRGBColorSpace;
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.generateMipmaps = false;
  texture.needsUpdate = true;
  return texture;
}

function isExrUri(uri: string): boolean {
  if (uri.startsWith(EXR_DATA_URI_MAGIC_PREFIX)) return true;
  return EXR_EXTENSION_RE.test(uri);
}

function resolveExrLoaderCtor(): HdrDataTextureLoaderCtor | null {
  const mod = ExrLoaderModule as unknown as { readonly EXRLoader?: HdrDataTextureLoaderCtor };
  return typeof mod.EXRLoader === "function" ? mod.EXRLoader : null;
}

function disposeCacheEntry(entry: CachedHdriEntry): void {
  try {
    if (entry.target) {
      entry.target.dispose();
    } else if (entry.ownedTexture) {
      entry.ownedTexture.dispose();
    }
  } catch {
    // Ignore disposal errors on already-released GPU contexts.
  }
}

/**
 * Loads `.hdr` (RGBE), `.exr` (OpenEXR), and synchronous built-in `preset:*`
 * equirectangular environments, bakes PMREM cubemaps via `THREE.PMREMGenerator`
 * into an LRU-bounded cache, deduplicates concurrent loads, and applies them to
 * a `THREE.Scene` with intensity clamping and Y-axis true-north rotation.
 */
export class HdriEnvironmentLoader {
  private readonly maxEntries: number;
  private readonly pmremFactory: (renderer: THREE.WebGLRenderer) => PmremGeneratorLike;
  private readonly hdrLoaderOverride?: (uri: string) => Promise<THREE.DataTexture>;
  private readonly exrLoaderOverride?: (uri: string) => Promise<THREE.DataTexture>;

  private readonly cache = new Map<string, CachedHdriEntry>();
  private readonly inflight = new Map<string, Promise<THREE.Texture | null>>();
  private readonly sceneApplyToken = new WeakMap<THREE.Scene, number>();
  private pmrem: PmremGeneratorLike | null = null;
  private pmremRenderer: THREE.WebGLRenderer | null = null;
  private rgbeLoader: RGBELoader | null = null;
  private exrLoader: HdrDataTextureLoader | null = null;
  private disposed = false;

  constructor(options?: HdriEnvironmentLoaderOptions) {
    const rawMax = options?.maxEntries;
    this.maxEntries =
      rawMax !== undefined && Number.isFinite(rawMax)
        ? Math.max(1, Math.floor(rawMax))
        : DEFAULT_HDRI_CACHE_MAX_ENTRIES;
    this.pmremFactory = options?.pmremFactory ?? ((renderer) => new THREE.PMREMGenerator(renderer));
    this.hdrLoaderOverride = options?.hdrLoader;
    this.exrLoaderOverride = options?.exrLoader;
  }

  private ensurePmrem(renderer: THREE.WebGLRenderer | null | undefined): PmremGeneratorLike | null {
    if (!renderer || this.disposed) return null;
    if (this.pmrem && this.pmremRenderer === renderer) return this.pmrem;
    if (this.pmrem) {
      try {
        this.pmrem.dispose();
      } catch {
        // Ignore disposal errors when switching renderers.
      }
      this.pmrem = null;
      this.pmremRenderer = null;
    }
    try {
      this.pmrem = this.pmremFactory(renderer);
      this.pmremRenderer = renderer;
      return this.pmrem;
    } catch {
      return null;
    }
  }

  private touchAndGet(uri: string): THREE.Texture | null {
    const existing = this.cache.get(uri);
    if (!existing) return null;
    this.cache.delete(uri);
    this.cache.set(uri, existing);
    return existing.texture;
  }

  private storeBakedTexture(
    uri: string,
    sourceTexture: THREE.DataTexture,
    renderer: THREE.WebGLRenderer | null | undefined,
  ): THREE.Texture | null {
    if (this.disposed) {
      sourceTexture.dispose();
      return null;
    }

    sourceTexture.mapping = THREE.EquirectangularReflectionMapping;
    sourceTexture.colorSpace = THREE.LinearSRGBColorSpace;

    let entry: CachedHdriEntry;
    const pmrem = this.ensurePmrem(renderer);
    if (pmrem) {
      try {
        const target = pmrem.fromEquirectangular(sourceTexture);
        sourceTexture.dispose();
        entry = { texture: target.texture, target, ownedTexture: null };
      } catch {
        // Headless or constrained WebGL fallback: retain calibrated equirectangular DataTexture.
        entry = { texture: sourceTexture, target: null, ownedTexture: sourceTexture };
      }
    } else {
      entry = { texture: sourceTexture, target: null, ownedTexture: sourceTexture };
    }

    const previous = this.cache.get(uri);
    if (previous) {
      this.cache.delete(uri);
      disposeCacheEntry(previous);
    }
    this.cache.set(uri, entry);

    while (this.cache.size > this.maxEntries) {
      const oldest = this.cache.keys().next();
      if (oldest.done) break;
      const evicted = this.cache.get(oldest.value);
      this.cache.delete(oldest.value);
      if (evicted) disposeCacheEntry(evicted);
    }

    return entry.texture;
  }

  private async fetchRawHdriTexture(uri: string): Promise<THREE.DataTexture> {
    if (isExrUri(uri)) {
      if (this.exrLoaderOverride) {
        return this.exrLoaderOverride(uri);
      }
      if (!this.exrLoader) {
        const ExrCtor = resolveExrLoaderCtor();
        if (!ExrCtor) {
          throw new Error("EXRLoader is unavailable in this runtime");
        }
        this.exrLoader = new ExrCtor().setDataType(THREE.HalfFloatType);
      }
      return this.exrLoader.loadAsync(uri);
    }

    if (this.hdrLoaderOverride) {
      return this.hdrLoaderOverride(uri);
    }
    if (!this.rgbeLoader) {
      this.rgbeLoader = new RGBELoader().setDataType(THREE.HalfFloatType);
    }
    return this.rgbeLoader.loadAsync(uri);
  }

  /**
   * Synchronously resolve and cache a built-in procedural HDRI preset
   * (`"overcast"`, `"golden_hour"`, or `"studio"`).
   */
  loadPreset(
    preset: BuiltInHdriPreset,
    renderer?: THREE.WebGLRenderer | null,
  ): THREE.Texture | null {
    if (this.disposed) return null;
    const key = `preset:${preset}`;
    const cached = this.touchAndGet(key);
    if (cached) return cached;

    const source = buildProceduralHdriTexture(preset);
    return this.storeBakedTexture(key, source, renderer);
  }

  /**
   * Load (or return from LRU cache) an equirectangular HDRI texture from a safe
   * URI (`https://`, `/...`, `preset:*`, or base64 `data:application/octet-stream`).
   * Concurrent calls for the same URI share a single in-flight fetch.
   */
  load(
    uri: string,
    renderer?: THREE.WebGLRenderer | null,
  ): Promise<THREE.Texture | null> {
    if (this.disposed || !isSafeHdriUri(uri)) {
      return Promise.resolve(null);
    }

    const cached = this.touchAndGet(uri);
    if (cached) {
      return Promise.resolve(cached);
    }

    const preset = parseBuiltInHdriPreset(uri);
    if (preset !== null) {
      return Promise.resolve(this.loadPreset(preset, renderer));
    }

    const existingInflight = this.inflight.get(uri);
    if (existingInflight) {
      return existingInflight;
    }

    const promise = (async (): Promise<THREE.Texture | null> => {
      try {
        const rawTexture = await this.fetchRawHdriTexture(uri);
        if (this.disposed) {
          rawTexture.dispose();
          return null;
        }
        return this.storeBakedTexture(uri, rawTexture, renderer);
      } catch {
        return null;
      } finally {
        this.inflight.delete(uri);
      }
    })();

    this.inflight.set(uri, promise);
    return promise;
  }

  /**
   * Apply a resolved environment texture to `scene`, clamping
   * `scene.environmentIntensity` to `[0, 3]`, setting `scene.environmentRotation.y`,
   * and optionally binding `scene.background` + `scene.backgroundRotation.y`.
   */
  applyEnvironment(
    scene: THREE.Scene,
    texture: THREE.Texture | null,
    opts?: HdriApplyEnvironmentOptions,
  ): void {
    const intensity = clamp(opts?.intensity ?? 1.0, 0, 3);
    const rotationDeg = opts?.rotationDeg !== undefined && Number.isFinite(opts.rotationDeg) ? opts.rotationDeg : 0;
    const rotationRad = rotationDeg * DEG_TO_RAD;

    scene.environment = texture;
    scene.environmentIntensity = intensity;
    if (scene.environmentRotation && typeof scene.environmentRotation.y === "number") {
      scene.environmentRotation.y = rotationRad;
    }

    if (opts?.asBackground === true) {
      scene.background = texture;
      if (scene.backgroundRotation && typeof scene.backgroundRotation.y === "number") {
        scene.backgroundRotation.y = rotationRad;
      }
    }
  }

  /**
   * Load `opts.uri` and apply it to `opts.scene`, guarding against stale
   * out-of-order async completions when switching environments rapidly.
   */
  async apply(opts: HdriLoadAndApplyOptions): Promise<THREE.Texture | null> {
    if (this.disposed) return null;
    const token = (this.sceneApplyToken.get(opts.scene) ?? 0) + 1;
    this.sceneApplyToken.set(opts.scene, token);

    const texture = await this.load(opts.uri, opts.renderer);
    if (this.disposed) return null;
    if (this.sceneApplyToken.get(opts.scene) !== token) {
      return texture;
    }
    if (texture) {
      this.applyEnvironment(opts.scene, texture, opts);
    }
    return texture;
  }

  getCacheSize(): number {
    return this.cache.size;
  }

  hasCached(uri: string): boolean {
    return this.cache.has(uri);
  }

  isDisposed(): boolean {
    return this.disposed;
  }

  /** Dispose all cached PMREM render targets, owned fallback textures, and the PMREM generator. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    this.cache.forEach((entry) => {
      disposeCacheEntry(entry);
    });
    this.cache.clear();
    this.inflight.clear();

    if (this.pmrem) {
      try {
        this.pmrem.dispose();
      } catch {
        // Ignore disposal errors on already-released WebGL contexts.
      }
      this.pmrem = null;
    }
    this.pmremRenderer = null;
    this.rgbeLoader = null;
    this.exrLoader = null;
  }
}
