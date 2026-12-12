import * as THREE from "three";
import type { SurfaceDecal } from "@permitzip/bim-kernel";
import { MM, kernelToScene } from "./coords";

/**
 * Trade-agnostic 3D surface decal transform math, deterministic procedural
 * preset texture synthesis (Node- and browser-safe), and cached overlay
 * renderer.
 */

const DEG_TO_RAD = Math.PI / 180;
const DECAL_NORMAL_OFFSET_M = 0.003;
const PRESET_TEXTURE_SIZE = 64;
const MIN_EXTENT_MM = 1;

const SAFE_DECAL_URI_RE =
  /^(?:https:\/\/[^\s/][^\s]*|\/(?!\/)[^\s]+|data:image\/(?:png|jpeg|jpg|webp|avif|gif|svg\+xml);base64,[A-Za-z0-9+/=]+)$/;

export interface DecalTransform3D {
  readonly position: THREE.Vector3;
  readonly quaternion: THREE.Quaternion;
  readonly scale: THREE.Vector3;
}

export interface SurfaceDecalRendererOptions {
  /** Optional callback invoked when an async external image texture finishes loading. */
  readonly onNeedsRender?: () => void;
  /** Optional texture loader override (primarily for headless testing). */
  readonly textureLoader?: (
    uri: string,
    onLoad: (texture: THREE.Texture) => void,
    onError?: () => void,
  ) => void;
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

function kernelNormalToSceneUnit(normal: {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}): THREE.Vector3 {
  const nx = Number.isFinite(normal.x) ? normal.x : 0;
  const ny = Number.isFinite(normal.y) ? normal.y : 0;
  const nz = Number.isFinite(normal.z) ? normal.z : 1;
  // Kernel (X east, Y north, Z up) -> Scene (X east, Y up, Z south = -Y)
  const v = new THREE.Vector3(nx, nz, -ny);
  const lenSq = v.lengthSq();
  if (lenSq <= 1e-12) {
    return new THREE.Vector3(0, 1, 0);
  }
  return v.divideScalar(Math.sqrt(lenSq));
}

/**
 * Convert a kernel `SurfaceDecal` (mm, Z-up) into a Three.js scene transform
 * (metres, Y-up) with a `3 mm` outward offset along the surface normal and a
 * deterministic right-handed tangent frame aligning `PlaneGeometry(1, 1)` `+Z`
 * to the scene normal plus optional `rotationDeg` in-plane roll.
 */
export function computeDecalTransform(decal: SurfaceDecal): DecalTransform3D {
  const px = Number.isFinite(decal.positionMm.x) ? decal.positionMm.x : 0;
  const py = Number.isFinite(decal.positionMm.y) ? decal.positionMm.y : 0;
  const pz = Number.isFinite(decal.positionMm.z) ? decal.positionMm.z : 0;

  const [sx, sy, sz] = kernelToScene(px, py, pz);
  const sceneNormal = kernelNormalToSceneUnit(decal.normal);
  const position = new THREE.Vector3(sx, sy, sz).addScaledVector(sceneNormal, DECAL_NORMAL_OFFSET_M);

  const refUp = Math.abs(sceneNormal.y) > 0.99 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(0, 1, 0);
  const tangentU = new THREE.Vector3().crossVectors(refUp, sceneNormal).normalize();
  const tangentV = new THREE.Vector3().crossVectors(sceneNormal, tangentU).normalize();

  const basis = new THREE.Matrix4().makeBasis(tangentU, tangentV, sceneNormal);
  const quaternion = new THREE.Quaternion().setFromRotationMatrix(basis);

  const rotDeg = decal.rotationDeg !== undefined && Number.isFinite(decal.rotationDeg) ? decal.rotationDeg : 0;
  if (Math.abs(rotDeg) > 1e-9) {
    const roll = new THREE.Quaternion().setFromAxisAngle(sceneNormal, rotDeg * DEG_TO_RAD);
    quaternion.premultiply(roll);
  }
  quaternion.normalize();

  const widthMm = Number.isFinite(decal.widthMm) && decal.widthMm > 0 ? decal.widthMm : MIN_EXTENT_MM;
  const heightMm = Number.isFinite(decal.heightMm) && decal.heightMm > 0 ? decal.heightMm : MIN_EXTENT_MM;
  const scale = new THREE.Vector3(widthMm * MM, heightMm * MM, 1);

  return { position, quaternion, scale };
}

function hashString32(input: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

function setPixel(
  data: Uint8Array,
  size: number,
  x: number,
  y: number,
  r: number,
  g: number,
  b: number,
  a: number,
): void {
  const idx = (y * size + x) * 4;
  data[idx] = r;
  data[idx + 1] = g;
  data[idx + 2] = b;
  data[idx + 3] = a;
}

/**
 * Synthesize a deterministic `64×64` RGBA `THREE.DataTexture` graphic for a
 * named preset (`"signage"`, `"wayfinding"`, `"crosswalk"`, `"accessible"`,
 * `"logo"`) or any generic slug hash, requiring zero DOM or canvas APIs.
 */
export function buildPresetDecalTexture(slug: string, label?: string): THREE.DataTexture {
  const size = PRESET_TEXTURE_SIZE;
  const data = new Uint8Array(size * size * 4);
  const normalizedSlug = (slug || "custom").trim().toLowerCase();
  const labelText = (label ?? "").trim();
  const labelHash = hashString32(`${normalizedSlug}:${labelText}`);

  for (let y = 0; y < size; y++) {
    const ny = (y + 0.5) / size; // 0..1 bottom-to-top in DataTexture
    for (let x = 0; x < size; x++) {
      const nx = (x + 0.5) / size;
      const inOuterBorder = x < 3 || x >= size - 3 || y < 3 || y >= size - 3;
      const inInnerBorder = x === 5 || x === size - 6 || y === 5 || y === size - 6;

      switch (normalizedSlug) {
        case "signage": {
          // Dark slate panel with high-contrast border and structured bar motif
          let r = 30;
          let g = 45;
          let b = 68;
          const a = 255;
          if (inOuterBorder) {
            r = 242;
            g = 245;
            b = 248;
          } else if (inInnerBorder) {
            r = 96;
            g = 165;
            b = 250;
          } else if (y >= 42 && y <= 50 && x >= 11 && x <= size - 12) {
            r = 248;
            g = 250;
            b = 252;
          } else if (y >= 28 && y <= 34 && x >= 11 && x <= size - 18) {
            r = 203;
            g = 213;
            b = 225;
          } else if (y >= 15 && y <= 20 && x >= 11 && x <= 26 + (labelHash % 24)) {
            r = 148;
            g = 163;
            b = 184;
          }
          setPixel(data, size, x, y, r, g, b, a);
          break;
        }

        case "wayfinding": {
          // High-visibility directional chevron badge on teal field
          let r = 15;
          let g = 118;
          let b = 110;
          const a = 255;
          const dy = Math.abs(ny - 0.5);
          const inShaft = ny >= 0.41 && ny <= 0.59 && nx >= 0.16 && nx <= 0.62;
          const inHead = nx >= 0.48 && nx <= 0.84 && dy <= (0.84 - nx) * 0.95;
          if (inOuterBorder) {
            r = 240;
            g = 253;
            b = 250;
          } else if (inShaft || inHead) {
            r = 250;
            g = 250;
            b = 245;
          }
          setPixel(data, size, x, y, r, g, b, a);
          break;
        }

        case "crosswalk": {
          // Bold alternating high-contrast parallel stripe bands with transparent gaps
          const stripePhase = Math.floor(nx * 8);
          const inMargin = ny < 0.08 || ny > 0.92;
          if (!inMargin && stripePhase % 2 === 0) {
            setPixel(data, size, x, y, 245, 245, 240, 255);
          } else {
            setPixel(data, size, x, y, 28, 32, 38, 0);
          }
          break;
        }

        case "accessible": {
          // Cobalt-blue badge with crisp white ring and centered geometric emblem
          let r = 29;
          let g = 78;
          let b = 216;
          let a = 255;
          const dx = nx - 0.5;
          const dy = ny - 0.5;
          const dist = Math.hypot(dx, dy);
          if (dist > 0.48) {
            a = 0;
          } else if (dist >= 0.41) {
            r = 248;
            g = 250;
            b = 252;
          } else {
            const wheelDist = Math.hypot(nx - 0.46, ny - 0.36);
            const headDist = Math.hypot(nx - 0.48, ny - 0.72);
            const inWheelRing = wheelDist >= 0.11 && wheelDist <= 0.17;
            const inSpine = nx >= 0.44 && nx <= 0.51 && ny >= 0.42 && ny <= 0.66;
            const inSeat = ny >= 0.46 && ny <= 0.53 && nx >= 0.46 && nx <= 0.68;
            const inLeg = nx >= 0.62 && nx <= 0.69 && ny >= 0.28 && ny <= 0.51;
            if (headDist <= 0.07 || inWheelRing || inSpine || inSeat || inLeg) {
              r = 255;
              g = 255;
              b = 255;
            }
          }
          setPixel(data, size, x, y, r, g, b, a);
          break;
        }

        case "logo": {
          // Concentric rotated diamond emblem on charcoal background
          const manhattan = Math.abs(nx - 0.5) + Math.abs(ny - 0.5);
          let r = 24;
          let g = 24;
          let b = 30;
          const a = 255;
          if (inOuterBorder) {
            r = 234;
            g = 179;
            b = 8;
          } else if (manhattan <= 0.14) {
            r = 250;
            g = 204;
            b = 21;
          } else if (manhattan >= 0.22 && manhattan <= 0.32) {
            r = 248;
            g = 250;
            b = 252;
          } else if (manhattan >= 0.36 && manhattan <= 0.41) {
            r = 217;
            g = 119;
            b = 6;
          }
          setPixel(data, size, x, y, r, g, b, a);
          break;
        }

        default: {
          // Deterministic hashed badge pattern keyed by slug + label
          const baseR = 55 + ((labelHash >>> 0) % 140);
          const baseG = 55 + ((labelHash >>> 8) % 140);
          const baseB = 55 + ((labelHash >>> 16) % 140);
          const stripeCount = 3 + ((labelHash >>> 24) % 4);
          const band = Math.floor((nx + ny) * stripeCount) % 2 === 0;
          if (inOuterBorder) {
            setPixel(data, size, x, y, 240, 242, 245, 255);
          } else if (inInnerBorder) {
            setPixel(data, size, x, y, 20, 24, 30, 255);
          } else if (band) {
            setPixel(data, size, x, y, baseR, baseG, baseB, 255);
          } else {
            setPixel(
              data,
              size,
              x,
              y,
              Math.min(255, baseR + 42),
              Math.min(255, baseG + 42),
              Math.min(255, baseB + 42),
              255,
            );
          }
          break;
        }
      }
    }
  }

  const texture = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.wrapS = THREE.ClampToEdgeWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.generateMipmaps = false;
  texture.needsUpdate = true;
  return texture;
}

function parsePresetSlug(uri: string): string | null {
  if (typeof uri !== "string" || !uri.startsWith("preset:")) return null;
  const slug = uri.slice("preset:".length).trim();
  return slug.length > 0 ? slug : "custom";
}

function isLoadableDecalUri(uri: string): boolean {
  if (typeof uri !== "string" || uri.length === 0) return false;
  return SAFE_DECAL_URI_RE.test(uri);
}

/**
 * Manages flat 3D surface decal meshes under a dedicated non-pickable
 * `THREE.Group`, reusing cached textures across sync updates and upgrading
 * external/data URIs asynchronously in browser runtimes.
 */
export class SurfaceDecalRenderer {
  readonly group = new THREE.Group();

  private readonly onNeedsRender?: () => void;
  private readonly textureLoader?: SurfaceDecalRendererOptions["textureLoader"];
  private readonly sharedGeometry = new THREE.PlaneGeometry(1, 1);
  private readonly textureCache = new Map<string, THREE.Texture>();
  private readonly inflightUris = new Map<string, Set<THREE.MeshStandardMaterial>>();
  private activeMaterials: THREE.MeshStandardMaterial[] = [];
  private disposed = false;

  constructor(options?: SurfaceDecalRendererOptions) {
    this.onNeedsRender = options?.onNeedsRender;
    this.textureLoader = options?.textureLoader;
    this.group.name = "surface-decals";
    this.group.userData.nonPickable = true;
  }

  private getOrCreatePresetTexture(slug: string, label?: string): THREE.Texture {
    const cacheKey = `preset:${slug.trim().toLowerCase()}|${(label ?? "").trim()}`;
    const existing = this.textureCache.get(cacheKey);
    if (existing) return existing;
    const created = buildPresetDecalTexture(slug, label);
    this.textureCache.set(cacheKey, created);
    return created;
  }

  private resolveTextureForMaterial(
    decal: SurfaceDecal,
    material: THREE.MeshStandardMaterial,
  ): THREE.Texture {
    const uri = typeof decal.imageUri === "string" ? decal.imageUri.trim() : "";
    const presetSlug = parsePresetSlug(uri);
    if (presetSlug !== null) {
      return this.getOrCreatePresetTexture(presetSlug, decal.label);
    }

    if (isLoadableDecalUri(uri)) {
      const cached = this.textureCache.get(uri);
      if (cached) {
        return cached;
      }

      const fallbackSlug = decal.kind ?? "signage";
      const fallbackTex = this.getOrCreatePresetTexture(fallbackSlug, decal.label);
      this.enqueueUriLoad(uri, material);
      return fallbackTex;
    }

    return this.getOrCreatePresetTexture(decal.kind ?? "custom", decal.label);
  }

  private enqueueUriLoad(
    uri: string,
    material: THREE.MeshStandardMaterial,
  ): void {
    const existingWaiters = this.inflightUris.get(uri);
    if (existingWaiters) {
      existingWaiters.add(material);
      return;
    }

    const canLoadInRuntime = this.textureLoader !== undefined || typeof Image !== "undefined";
    if (!canLoadInRuntime) {
      return;
    }

    const waiters = new Set<THREE.MeshStandardMaterial>([material]);
    this.inflightUris.set(uri, waiters);

    const handleLoaded = (texture: THREE.Texture): void => {
      const targets = this.inflightUris.get(uri);
      this.inflightUris.delete(uri);

      if (this.disposed) {
        texture.dispose();
        return;
      }

      texture.colorSpace = THREE.SRGBColorSpace;
      texture.needsUpdate = true;

      const previous = this.textureCache.get(uri);
      if (previous && previous !== texture) {
        previous.dispose();
      }
      this.textureCache.set(uri, texture);

      if (!targets) {
        return;
      }

      let updated = false;
      for (const mat of targets) {
        if (this.activeMaterials.includes(mat)) {
          mat.map = texture;
          mat.needsUpdate = true;
          updated = true;
        }
      }
      if (updated) {
        this.onNeedsRender?.();
      }
    };

    const handleError = (): void => {
      this.inflightUris.delete(uri);
    };

    if (this.textureLoader) {
      try {
        this.textureLoader(uri, handleLoaded, handleError);
      } catch {
        handleError();
      }
      return;
    }

    try {
      const loader = new THREE.TextureLoader();
      loader.setCrossOrigin("anonymous");
      loader.load(uri, handleLoaded, undefined, handleError);
    } catch {
      handleError();
    }
  }

  /** Synchronize rendered decal quads to match `decals`, reusing cached textures. */
  sync(decals: readonly SurfaceDecal[] | undefined): void {
    if (this.disposed) return;

    this.clearMeshes();

    if (!decals || decals.length === 0) {
      return;
    }

    for (const decal of decals) {
      if (
        !decal ||
        !Number.isFinite(decal.widthMm) ||
        !Number.isFinite(decal.heightMm) ||
        decal.widthMm <= 0 ||
        decal.heightMm <= 0
      ) {
        continue;
      }

      const transform = computeDecalTransform(decal);
      const opacity = clamp(decal.opacity ?? 1, 0.01, 1);
      const roughness = clamp(decal.roughness ?? 0.65, 0, 1);

      const material = new THREE.MeshStandardMaterial({
        color: 0xffffff,
        transparent: true,
        opacity,
        roughness,
        metalness: 0,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2,
      });

      const texture = this.resolveTextureForMaterial(decal, material);
      material.map = texture;
      material.needsUpdate = true;

      const mesh = new THREE.Mesh(this.sharedGeometry, material);
      mesh.name = `decal:${decal.id}`;
      mesh.position.copy(transform.position);
      mesh.quaternion.copy(transform.quaternion);
      mesh.scale.copy(transform.scale);
      mesh.renderOrder = 3;
      mesh.castShadow = false;
      mesh.receiveShadow = true;
      mesh.userData.nonPickable = true;
      mesh.userData.decalId = decal.id;

      this.activeMaterials.push(material);
      this.group.add(mesh);
    }
  }

  count(): number {
    return this.group.children.length;
  }

  private clearMeshes(): void {
    for (const mat of this.activeMaterials) {
      mat.dispose();
    }
    this.activeMaterials = [];
    this.group.clear();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clearMeshes();
    this.sharedGeometry.dispose();
    for (const tex of this.textureCache.values()) {
      tex.dispose();
    }
    this.textureCache.clear();
    this.inflightUris.clear();
  }
}
