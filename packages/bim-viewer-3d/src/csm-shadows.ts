import * as THREE from "three";
import { CSM, type CSMParameters } from "three/examples/jsm/csm/CSM.js";
import { readRoomLight } from "./room-shader";

/**
 * Cascaded Shadow Maps (CSM) controller for directional sunlight in realistic
 * 3D views. Gates cascade activation against WebGL fragment texture budgets,
 * tracks patched materials in a `WeakSet` for O(1) idempotency with zero
 * repeated shader recompilations, and caches camera frustum parameters so
 * per-frame updates perform zero heap allocations.
 */

export const DEFAULT_CSM_CASCADES = 3;
export const DEFAULT_CSM_MAX_FAR_M = 120;
export const SITE_SCALE_CSM_MAX_FAR_M = 2_000;
export const MIN_CSM_TEXTURES = 14;

export interface CsmConfigOptions {
  readonly enabled?: boolean;
  readonly cascades?: number;
  readonly maxFarM?: number;
  readonly quality: "draft" | "standard" | "high";
  readonly isPerspective: boolean;
  readonly maxTextures?: number;
  /** When true, widens CSM shadow reach for kilometre-scale sites while keeping building models unchanged. */
  readonly siteScale?: boolean;
  /** Scene/site-context radius in metres used to scale shadow reach when `siteScale` is true. */
  readonly siteRadiusM?: number;
}

export interface ResolvedCsmConfig {
  readonly active: boolean;
  readonly cascades: number;
  readonly maxFarM: number;
  readonly shadowMapSize: number;
}

export interface SunCsmSyncOptions {
  readonly scene: THREE.Scene;
  readonly camera: THREE.PerspectiveCamera;
  readonly sunDirection: THREE.Vector3;
  readonly sunColorHex: number;
  readonly sunIntensity: number;
  readonly cascades: number;
  readonly maxFarM: number;
  readonly shadowMapSize: number;
  readonly enabled: boolean;
  /** When true, raises the CSM far-distance cap and light margin for kilometre-scale sites. */
  readonly siteScale?: boolean;
  /**
   * Directional lights the cascades stand in for (the scene's single sun).
   * Three's CSM shader reads `CSM_cascades[i]` for every shadow-casting
   * directional light, and that array holds exactly `CSM_CASCADES` entries,
   * so while CSM is on only its own cascade lights may cast directional
   * shadows. The controller keeps these lights shadowless and dark on every
   * sync and before every frame; whoever owns them restores them once CSM is
   * off.
   */
  readonly replacesLights?: readonly THREE.DirectionalLight[];
}

export type CsmFactory = (params: CSMParameters) => CSM;

export interface SunCsmControllerOptions {
  readonly csmFactory?: CsmFactory;
}

const MIN_CASCADES = 2;
const MAX_CASCADES = 4;
const MIN_MAX_FAR_M = 25;
const MAX_MAX_FAR_M = 400;
const DEFAULT_SHADOW_BIAS = -0.00015;
const DEFAULT_SHADOW_NORMAL_BIAS = 0.025;
/**
 * Each cascade covers this much more than the camera needs, on every side, as
 * a share of its width. It is drawn again only once the camera has used that up
 * (some metres of walking for the nearest one), not on every frame of a walk.
 */
const HOLD_MARGIN = 0.12;
/** The nearest cascade's map is at least this many texels a side: it draws what thin steel throws on itself, a few steps from the eye. */
const NEAREST_MAP_SIZE = 2048;
const NEAREST_RADIUS = 2.5;

interface HeldCascade {
  readonly position: THREE.Vector3;
  readonly target: THREE.Vector3;
}

function clampCascades(value: number | undefined, maxTextures: number): number {
  const raw = value !== undefined && Number.isFinite(value) ? Math.round(value) : DEFAULT_CSM_CASCADES;
  const clamped = Math.max(MIN_CASCADES, Math.min(MAX_CASCADES, raw));
  if (maxTextures === 14 || maxTextures === 15) {
    return Math.min(clamped, 2);
  }
  return clamped;
}

function clampMaxFarM(value: number | undefined, siteScale = false): number {
  const cap = siteScale ? SITE_SCALE_CSM_MAX_FAR_M : MAX_MAX_FAR_M;
  const raw = value !== undefined && Number.isFinite(value) ? value : DEFAULT_CSM_MAX_FAR_M;
  return Math.max(MIN_MAX_FAR_M, Math.min(cap, raw));
}

/**
 * Resolve effective Cascaded Shadow Maps settings from quality tier, camera
 * projection, and WebGL fragment texture unit budget (`MAX_TEXTURE_IMAGE_UNITS`).
 */
export function resolveCsmConfig(opts: CsmConfigOptions): ResolvedCsmConfig {
  const maxTextures =
    opts.maxTextures !== undefined && Number.isFinite(opts.maxTextures)
      ? Math.floor(opts.maxTextures)
      : 16;

  const active =
    opts.enabled !== false &&
    opts.quality !== "draft" &&
    opts.isPerspective &&
    maxTextures >= MIN_CSM_TEXTURES;

  const cascades = clampCascades(opts.cascades, maxTextures);
  const siteScale = opts.siteScale === true;
  let requestedFarM = opts.maxFarM;
  if (siteScale && opts.siteRadiusM !== undefined && Number.isFinite(opts.siteRadiusM) && opts.siteRadiusM > 0) {
    const adaptiveSiteFar = Math.min(SITE_SCALE_CSM_MAX_FAR_M, Math.max(MAX_MAX_FAR_M, Math.round(opts.siteRadiusM * 0.5)));
    requestedFarM = Math.max(requestedFarM ?? DEFAULT_CSM_MAX_FAR_M, adaptiveSiteFar);
  }
  const maxFarM = clampMaxFarM(requestedFarM, siteScale);
  const shadowMapSize = opts.quality === "high" ? 2048 : 1024;

  return {
    active,
    cascades,
    maxFarM,
    shadowMapSize,
  };
}

/**
 * Manages a Three.js `CSM` directional shadow rig for sunlight.
 *
 * `sunDirection` follows the standard Three.js sun-position convention
 * (vector pointing from origin toward the sun). Three.js `CSM.lightDirection`
 * points from the light toward the scene (`light.target.position =
 * light.position + lightDirection`), so `SunCsmController` negates and
 * normalizes `sunDirection` before passing it to `CSM`.
 */
export class SunCsmController {
  private readonly csmFactory: CsmFactory;
  private csm: CSM | null = null;
  private scene: THREE.Scene | null = null;
  private camera: THREE.PerspectiveCamera | null = null;
  private cascades = 0;
  private maxFarM = DEFAULT_CSM_MAX_FAR_M;
  private siteScale = false;
  private lightFarM = 400;
  private shadowMapSize = 1024;
  private patchedMaterials = new WeakSet<THREE.Material>();
  private lastCamAspect = Number.NaN;
  private lastCamFov = Number.NaN;
  private lastCamNear = Number.NaN;
  private lastCamFar = Number.NaN;
  /** Where each cascade was when it was last drawn, null before its first. */
  private held: (HeldCascade | null)[] = [];
  private readonly scratchLightDir = new THREE.Vector3(-0.5, -0.75, -0.4).normalize();
  private replacedLights: readonly THREE.DirectionalLight[] = [];
  private failed = false;
  private disposed = false;

  constructor(options?: SunCsmControllerOptions) {
    this.csmFactory = options?.csmFactory ?? ((params) => {
      const csm = new CSM(params);
      readRoomLight();
      return csm;
    });
  }

  private computeLightDirection(sunDirection: THREE.Vector3): THREE.Vector3 {
    if (
      Number.isFinite(sunDirection.x) &&
      Number.isFinite(sunDirection.y) &&
      Number.isFinite(sunDirection.z) &&
      sunDirection.lengthSq() > 1e-8
    ) {
      // CSM.lightDirection points FROM the light TOWARD origin (opposite of origin -> sun).
      this.scratchLightDir.copy(sunDirection).normalize().negate();
    } else {
      this.scratchLightDir.set(-0.5, -0.75, -0.4).normalize();
    }
    return this.scratchLightDir;
  }

  private configureLights(csm: CSM, sunColorHex: number, sunIntensity: number): void {
    const intensity = Number.isFinite(sunIntensity) ? Math.max(0, sunIntensity) : 0;
    csm.lightIntensity = intensity;
    const lights = csm.lights;
    for (let i = 0; i < lights.length; i++) {
      const light = lights[i];
      if (!light) continue;
      light.color.setHex(sunColorHex);
      light.intensity = intensity;
      light.shadow.normalBias = DEFAULT_SHADOW_NORMAL_BIAS;
      light.name = "csm-sun-cascade";
      light.userData.nonPickable = true;
      light.userData.isCsmLight = true;
      if (light.target) {
        light.target.userData.nonPickable = true;
      }
    }
  }

  private snapshotCamera(camera: THREE.PerspectiveCamera): void {
    this.lastCamAspect = camera.aspect;
    this.lastCamFov = camera.getEffectiveFOV();
    this.lastCamNear = camera.near;
    this.lastCamFar = camera.far;
  }

  private teardownCsm(): void {
    const csm = this.csm;
    this.csm = null;
    this.scene = null;
    this.camera = null;
    this.cascades = 0;
    this.siteScale = false;
    this.lightFarM = 400;
    this.lastCamAspect = Number.NaN;
    this.lastCamFov = Number.NaN;
    this.lastCamNear = Number.NaN;
    this.lastCamFar = Number.NaN;
    this.patchedMaterials = new WeakSet<THREE.Material>();
    this.replacedLights = [];
    this.held = [];

    if (!csm) return;

    try {
      const lights = csm.lights;
      for (let i = 0; i < lights.length; i++) {
        const light = lights[i];
        if (!light) continue;
        if (light.shadow?.map) {
          light.shadow.map.dispose();
          light.shadow.map = null;
        }
        light.dispose();
      }
    } catch {
      // Best-effort GPU shadow-map cleanup in headless/mock contexts.
    }

    try {
      csm.remove();
    } catch {
      // Scene/parent may already be detached during teardown.
    }

    try {
      csm.dispose();
    } catch {
      // Ignore disposal errors from partial environments.
    }
  }

  /**
   * Synchronize CSM state with the active scene, perspective camera, sun light,
   * and cascade parameters.
   *
   * Returns `true` when CSM is actively driving directional sun lighting and
   * shadows so the caller can suppress the legacy single directional sun light
   * to avoid double-lighting.
   */
  sync(opts: SunCsmSyncOptions): boolean {
    if (this.disposed) return false;
    if (!opts.enabled) {
      this.teardownCsm();
      return false;
    }
    if (this.failed) return false;

    const cascades = Math.max(
      MIN_CASCADES,
      Math.min(MAX_CASCADES, Math.round(Number.isFinite(opts.cascades) ? opts.cascades : DEFAULT_CSM_CASCADES)),
    );
    const siteScale = opts.siteScale === true;
    const maxFarM = clampMaxFarM(opts.maxFarM, siteScale);
    const desiredLightFarM = Math.max(400, maxFarM * 3);
    const shadowMapSize = Math.max(
      256,
      Math.min(4096, Math.round(Number.isFinite(opts.shadowMapSize) ? opts.shadowMapSize : 1024)),
    );
    const lightDir = this.computeLightDirection(opts.sunDirection);
    const replacesLights = opts.replacesLights ?? [];

    const needsRebuild =
      this.csm === null ||
      this.scene !== opts.scene ||
      this.cascades !== cascades ||
      this.shadowMapSize !== shadowMapSize ||
      this.siteScale !== siteScale ||
      desiredLightFarM > this.lightFarM;

    if (needsRebuild) {
      this.teardownCsm();
      try {
        const csm = this.csmFactory({
          parent: opts.scene,
          camera: opts.camera,
          cascades,
          maxFar: maxFarM,
          mode: "practical",
          shadowMapSize,
          shadowBias: DEFAULT_SHADOW_BIAS,
          lightDirection: lightDir.clone(),
          lightIntensity: Number.isFinite(opts.sunIntensity) ? Math.max(0, opts.sunIntensity) : 0,
          lightNear: 1,
          lightFar: desiredLightFarM,
          lightMargin: Math.max(50, Math.min(siteScale ? 600 : 200, maxFarM)),
        });
        csm.fade = true;
        const nearest = csm.lights[0]?.shadow;
        nearest?.mapSize?.setScalar(Math.max(shadowMapSize, NEAREST_MAP_SIZE));
        // A little wider, so a thin flange's shadow has a soft edge and no teeth.
        if (nearest) nearest.radius = NEAREST_RADIUS;
        this.fitCascades(csm);
        this.configureLights(csm, opts.sunColorHex, opts.sunIntensity);

        this.csm = csm;
        this.scene = opts.scene;
        this.camera = opts.camera;
        this.cascades = cascades;
        this.maxFarM = maxFarM;
        this.siteScale = siteScale;
        this.lightFarM = desiredLightFarM;
        this.shadowMapSize = shadowMapSize;
        this.replacedLights = replacesLights;
        this.suppressReplacedLights();
        this.snapshotCamera(opts.camera);
        this.placeCascades(csm);
        this.invalidate();
        return true;
      } catch {
        this.teardownCsm();
        this.failed = true;
        return false;
      }
    }

    const csm = this.csm;
    if (!csm) return false;

    try {
      let frustumsDirty = false;
      if (this.camera !== opts.camera) {
        this.camera = opts.camera;
        csm.camera = opts.camera;
        frustumsDirty = true;
      }
      if (this.maxFarM !== maxFarM) {
        this.maxFarM = maxFarM;
        csm.maxFar = maxFarM;
        frustumsDirty = true;
      }

      csm.lightDirection.copy(lightDir);
      this.configureLights(csm, opts.sunColorHex, opts.sunIntensity);
      this.replacedLights = replacesLights;

      if (frustumsDirty) {
        this.snapshotCamera(opts.camera);
        this.fitCascades(csm);
      }
      this.update();
      // The sun or its settings may have changed: the next frame draws every cascade again.
      this.invalidate();
      return true;
    } catch {
      this.teardownCsm();
      this.failed = true;
      return false;
    }
  }

  /**
   * Patch `material` for CSM cascade lookup at most once in O(1) time via
   * `WeakSet` tracking so repeated frames never trigger shader recompiles.
   * A cascade-count change rebuilds CSM and clears the set (the old CSM's
   * `dispose` strips its defines), so every material is patched again with
   * the live `CSM_CASCADES` and flagged for recompile.
   */
  setupMaterial(material: THREE.Material): void {
    if (this.disposed || !this.csm) return;
    if (this.patchedMaterials.has(material)) return;
    this.patchedMaterials.add(material);
    try {
      this.csm.setupMaterial(material);
      // The rig sets its hook on the material, over the one of the material's class. That one still runs.
      const own = (Object.getPrototypeOf(material) as THREE.Material).onBeforeCompile;
      if (own !== THREE.Material.prototype.onBeforeCompile) {
        const cascades = material.onBeforeCompile;
        material.onBeforeCompile = (shader, renderer) => {
          own.call(material, shader, renderer);
          cascades.call(material, shader, renderer);
        };
      }
      material.needsUpdate = true;
    } catch {
      // Ignore unsupported material types in non-WebGL or mock environments.
    }
  }

  /**
   * Advance cascade light frustums for the current frame. Recomputes cascade
   * splits only when camera `aspect`, field of view (zoom included), `near`, or `far` actually changed;
   * allocates only when a cascade moves. True when one did, so the shadow
   * maps need drawing: only the ones that moved are marked.
   */
  update(): boolean {
    const csm = this.csm;
    const cam = this.camera;
    if (this.disposed || !csm || !cam) return false;
    this.suppressReplacedLights();

    try {
      if (
        cam.aspect !== this.lastCamAspect ||
        cam.getEffectiveFOV() !== this.lastCamFov ||
        cam.near !== this.lastCamNear ||
        cam.far !== this.lastCamFar
      ) {
        this.snapshotCamera(cam);
        this.fitCascades(csm);
      }
      return this.placeCascades(csm);
    } catch {
      // Never throw inside animation loop.
      return false;
    }
  }

  /** Something that casts a shadow moved, came or went: draw every cascade again on the next frame. */
  invalidate(): void {
    this.held.fill(null);
  }

  /** Something moved: draw the nearest `count` cascades again on the next frame, and leave the others as they are. */
  refresh(count: number): void {
    this.held.fill(null, 0, count);
  }

  private fitCascades(csm: CSM): void {
    csm.updateFrustums();
    for (const light of csm.lights) {
      const box = light.shadow?.camera;
      if (!box) continue;
      const grow = 1 + 2 * HOLD_MARGIN;
      box.left *= grow;
      box.right *= grow;
      box.top *= grow;
      box.bottom *= grow;
      box.updateProjectionMatrix();
    }
    this.invalidate();
  }

  /** O(cascades). Leaves a cascade where it was drawn while it still covers what the camera sees. */
  private placeCascades(csm: CSM): boolean {
    csm.update();
    let outOfDate = false;
    for (let i = 0; i < csm.lights.length; i++) {
      const light = csm.lights[i];
      if (!light?.shadow) continue;
      light.shadow.autoUpdate = false;
      const held = this.held[i];
      const box = light.shadow.camera;
      const spare = ((box.right - box.left) * HOLD_MARGIN) / (1 + 2 * HOLD_MARGIN);
      if (held && light.position.distanceToSquared(held.position) <= spare * spare) {
        light.position.copy(held.position);
        light.target.position.copy(held.target);
        continue;
      }
      this.held[i] = { position: light.position.clone(), target: light.target.position.clone() };
      light.shadow.needsUpdate = true;
      outOfDate = true;
    }
    return outOfDate;
  }

  /**
   * O(k) for the k replaced lights (one sun): another caller may have turned
   * the sun's shadow back on since the last sync (a shadows toggle, a lighting
   * preset, a camera moving into a room). Without this, the next compile sees
   * `CSM_CASCADES + 1` shadow-casting directional lights.
   */
  private suppressReplacedLights(): void {
    for (const light of this.replacedLights) {
      if (light.castShadow) light.castShadow = false;
      if (light.intensity !== 0) light.intensity = 0;
    }
  }

  isActive(): boolean {
    return !this.disposed && this.csm !== null;
  }

  cascadeCount(): number {
    return this.isActive() ? this.cascades : 0;
  }

  /** Remove all CSM directional lights from the scene and dispose shadow maps. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.teardownCsm();
  }
}
