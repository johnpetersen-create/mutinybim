import * as THREE from "three";
import { buildPassShaders, buildShaders } from "./shaders-ahead";
import { isViewOffsetCamera } from "./view-offset-camera";
import type { TuftField } from "./tufts";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { GTAOPass } from "three/examples/jsm/postprocessing/GTAOPass.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";
import { SMAAPass } from "three/examples/jsm/postprocessing/SMAAPass.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
import { FullScreenQuad } from "three/examples/jsm/postprocessing/Pass.js";
import { Sky } from "three/examples/jsm/objects/Sky.js";
import { GLTFExporter } from "three/examples/jsm/exporters/GLTFExporter.js";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { DEFAULT_REALISTIC_RENDER_STYLE, type RenderStyleDef } from "./render-style-point";
export { DEFAULT_REALISTIC_RENDER_STYLE } from "./render-style-point";
export { sampleIesCookieAlpha, buildIesSpotTexture } from "./ies-cookie";
export {
  SunCsmController,
  resolveCsmConfig,
  DEFAULT_CSM_CASCADES,
  DEFAULT_CSM_MAX_FAR_M,
  MIN_CSM_TEXTURES,
  type CsmConfigOptions,
  type ResolvedCsmConfig,
  type SunCsmSyncOptions,
} from "./csm-shadows";
export {
  HdriEnvironmentLoader,
  buildProceduralHdriTexture,
  isSafeHdriUri,
  parseBuiltInHdriPreset,
  BUILT_IN_HDRI_PRESETS,
  type BuiltInHdriPreset,
  type HdriApplyEnvironmentOptions,
  type HdriLoadAndApplyOptions,
} from "./hdri-environment";
import { HdriEnvironmentLoader, isSafeHdriUri } from "./hdri-environment";
import {
  registerRenderBackend,
  type RenderBackend,
  type RenderBackendFrame,
  type RenderBackendProgress,
} from "./render-backend";
import { bufferRatio } from "./walk-frame";
import { FULL_DETAIL, type FrameDetail } from "./walk-detail";
import type { SceneLightingPreset, ScenePresetConfig } from "./scene-lighting";
import { SolidBatch } from "./solid-batch";

/**
 * Physically based atmospheric sky, PMREM reflection environment caching,
 * deterministic IES spotlight projection cookies, realtime post-processing
 * (GTAO + HDR Bloom + SMAA + Output), progressive Halton-jittered studio
 * accumulation, and clean `.glb` scene export for `ModelViewer3D`.
 */

const SKY_DOME_RADIUS = 1600;
const EYE = new THREE.Vector3();
/** Eyes get used to the color of daylight, as a camera's white balance does, so what the sky lights and mirrors looks less blue than the sky. */
const SKY_LIGHT_BLUE = 0.4;

/**
 * Ambient occlusion that reads the depth the picture was just drawn with, and
 * works out which way each surface faces from it. three.js's own pass draws the
 * whole scene a second time for that.
 */
export class DepthGTAOPass extends GTAOPass {
  /** The size it is worked out at, as a share of the picture's. It is blurred anyway, and at full size it costs more than the rest of the frame. */
  scale = 1;

  override setSize(width: number, height: number): void {
    super.setSize(Math.max(1, Math.round(width * this.scale)), Math.max(1, Math.round(height * this.scale)));
  }

  override render(renderer: THREE.WebGLRenderer, writeBuffer: THREE.WebGLRenderTarget, readBuffer: THREE.WebGLRenderTarget, deltaTime: number, maskActive: boolean): void {
    // The composer swaps its two targets, so the scene's depth is in whichever one it hands over.
    const depth = readBuffer.depthTexture;
    for (const { uniforms } of [this.gtaoMaterial, this.pdMaterial]) if (uniforms.tDepth) uniforms.tDepth.value = depth;
    super.render(renderer, writeBuffer, readBuffer, deltaTime, maskActive);
  }
}

const TONE_DEFINES = new Map<THREE.ToneMapping, string>([
  [THREE.LinearToneMapping, "LINEAR"], [THREE.ReinhardToneMapping, "REINHARD"], [THREE.CineonToneMapping, "CINEON"], [THREE.ACESFilmicToneMapping, "ACES_FILMIC"],
  [THREE.AgXToneMapping, "AGX"], [THREE.NeutralToneMapping, "NEUTRAL"], [THREE.CustomToneMapping, "CUSTOM"],
]);

/** What `OutputPass` sets the first time it draws, which is too late to have its shader built before. */
export function outputDefines({ outputColorSpace, toneMapping }: Pick<THREE.WebGLRenderer, "outputColorSpace" | "toneMapping">): Record<string, string> {
  const tone = TONE_DEFINES.get(toneMapping);
  return {
    ...(THREE.ColorManagement.getTransfer(outputColorSpace) === THREE.SRGBTransfer && { SRGB_TRANSFER: "" }),
    ...(tone && { [`${tone}_TONE_MAPPING`]: "" }),
  };
}

/** Ambient occlusion's size in a walk. */
const WALK_AO_SCALE = 0.5;
/** Samples a pixel in a walk. Smoothing the finished picture can't mend a flange or a cable thinner than a pixel: it breaks into dashes that crawl. */
const WALK_SAMPLES = 4;

/** How deep haze lies on the ground, metres: a look up through it leaves it after this over the sine of its climb. */
const HAZE_DEPTH_M = 10;
/** Haze thickens to its own colour at the horizon, by the rule three.js fades what stands in it. Without any, the sky is as it was. */
const HAZE_OVER_SKY = `texColor = mix( hazeColor, texColor, exp( - pow( hazeDensity * ${HAZE_DEPTH_M.toFixed(1)} / max( direction.y, 1e-4 ), 2.0 ) ) );`;

/**
 * Three.js `Sky` outputs raw Preetham HDR radiance (~10–80 near the horizon and
 * sun), which overexposes both an EffectComposer HalfFloat buffer and any PMREM
 * baked with `NoToneMapping`. Compressing `texColor` with a photographic soft
 * shoulder preserves rich zenith blues, crisp horizon haze, and warm golden-hour
 * scatter while keeping linear radiance calibrated to physical camera exposure.
 *
 * `blue`: how much of the sky's own color its light carries, 0 (white) to 1.
 */
function calibrateSkyRadiance(sky: Sky, radianceScale: number, blue = 1): void {
  const mat = sky.material;
  const marker = "gl_FragColor = vec4( texColor, 1.0 );";
  if (typeof mat.fragmentShader === "string" && mat.fragmentShader.includes(marker)) {
    const scale = radianceScale.toFixed(4);
    mat.fragmentShader = mat.fragmentShader.replace(
      marker,
      `texColor *= ${scale} * daylight;\n\t\t\ttexColor = texColor / ( vec3( 1.0 ) + texColor * 0.45 );\n\t\t\ttexColor = mix( vec3( dot( texColor, vec3( 0.2126, 0.7152, 0.0722 ) ) ), texColor, ${blue.toFixed(2)} );\n\t\t\t${HAZE_OVER_SKY}\n\t\t\t${marker}`,
    );
    mat.uniforms.daylight = { value: 1 };
    mat.uniforms.hazeColor = { value: new THREE.Color(0) };
    mat.uniforms.hazeDensity = { value: 0 };
    mat.fragmentShader = `uniform float daylight;\nuniform vec3 hazeColor;\nuniform float hazeDensity;\n${mat.fragmentShader}`;
    mat.needsUpdate = true;
  }
}

interface AtmosphericParams {
  readonly turbidity: number;
  readonly rayleigh: number;
  readonly mieCoefficient: number;
  readonly mieDirectionalG: number;
  readonly elevationDeg: number;
  readonly showSunDisc: boolean;
  readonly cloudCoverage: number;
  readonly visible: boolean;
}

function setSkyUniform(sky: Sky, name: string, value: number | THREE.Vector3): void {
  const uniform = sky.material.uniforms[name];
  if (!uniform) return;
  if (value instanceof THREE.Vector3 && uniform.value instanceof THREE.Vector3) {
    uniform.value.copy(value);
  } else {
    uniform.value = value;
  }
}

function sunDirectionFromAngles(azimuthDeg: number, elevationDeg: number, out: THREE.Vector3): THREE.Vector3 {
  const az = (azimuthDeg * Math.PI) / 180;
  const el = (elevationDeg * Math.PI) / 180;
  const horiz = Math.cos(el);
  return out.set(Math.cos(az) * horiz, Math.sin(el), Math.sin(az) * horiz).normalize();
}

function resolveAtmosphericParams(config: ScenePresetConfig, style: RenderStyleDef): AtmosphericParams {
  const skyStyle = style.sky;
  const preset: SceneLightingPreset = config.preset;

  if (config.mood === "night" || config.blackoutOnly) {
    const isBlackout = config.blackoutOnly || preset === "night_blackout" || preset === "night_blackout_90min";
    return {
      turbidity: 1.4,
      rayleigh: isBlackout ? 0.12 : 0.25,
      mieCoefficient: 0.001,
      mieDirectionalG: 0.72,
      elevationDeg: isBlackout ? -16 : -9,
      showSunDisc: false,
      cloudCoverage: 0,
      visible: false,
    };
  }

  if (config.mood === "evening" || preset === "evening") {
    return {
      turbidity: skyStyle?.turbidity !== undefined ? Math.max(5.5, skyStyle.turbidity * 2.1) : 7.8,
      rayleigh: skyStyle?.rayleigh !== undefined ? Math.max(2.4, skyStyle.rayleigh * 1.9) : 3.1,
      mieCoefficient: skyStyle?.mieCoefficient !== undefined ? Math.max(0.008, skyStyle.mieCoefficient * 2.0) : 0.011,
      mieDirectionalG: skyStyle?.mieDirectionalG ?? 0.89,
      elevationDeg: Math.max(1.5, Math.min(18, config.sunElevationDeg)),
      showSunDisc: true,
      cloudCoverage: 0.22,
      visible: skyStyle?.kind !== "solid",
    };
  }

  if (preset === "morning") {
    return {
      turbidity: skyStyle?.turbidity ?? 3.4,
      rayleigh: skyStyle?.rayleigh ?? 1.75,
      mieCoefficient: skyStyle?.mieCoefficient ?? 0.0055,
      mieDirectionalG: skyStyle?.mieDirectionalG ?? 0.84,
      elevationDeg: Math.max(6, Math.min(82, config.sunElevationDeg)),
      showSunDisc: true,
      cloudCoverage: 0.18,
      visible: skyStyle?.kind !== "solid",
    };
  }

  if (preset === "afternoon") {
    return {
      turbidity: skyStyle?.turbidity !== undefined ? Math.max(3.6, skyStyle.turbidity * 1.25) : 4.4,
      rayleigh: skyStyle?.rayleigh !== undefined ? Math.max(1.6, skyStyle.rayleigh * 1.35) : 2.1,
      mieCoefficient: skyStyle?.mieCoefficient ?? 0.0068,
      mieDirectionalG: skyStyle?.mieDirectionalG ?? 0.86,
      elevationDeg: Math.max(6, Math.min(82, config.sunElevationDeg)),
      showSunDisc: true,
      cloudCoverage: 0.24,
      visible: skyStyle?.kind !== "solid",
    };
  }

  // Noon / default daylight
  return {
    turbidity: skyStyle?.turbidity ?? DEFAULT_REALISTIC_RENDER_STYLE.sky?.turbidity ?? 2.8,
    rayleigh: skyStyle?.rayleigh ?? DEFAULT_REALISTIC_RENDER_STYLE.sky?.rayleigh ?? 1.35,
    mieCoefficient: skyStyle?.mieCoefficient ?? DEFAULT_REALISTIC_RENDER_STYLE.sky?.mieCoefficient ?? 0.0045,
    mieDirectionalG: skyStyle?.mieDirectionalG ?? DEFAULT_REALISTIC_RENDER_STYLE.sky?.mieDirectionalG ?? 0.81,
    elevationDeg: Math.max(6, Math.min(85, config.sunElevationDeg)),
    showSunDisc: true,
    cloudCoverage: 0.15,
    visible: skyStyle?.kind !== "solid",
  };
}

function applyAtmosphericUniforms(sky: Sky, params: AtmosphericParams, sunDir: THREE.Vector3, showSunDisc: boolean): void {
  setSkyUniform(sky, "turbidity", params.turbidity);
  setSkyUniform(sky, "rayleigh", params.rayleigh);
  setSkyUniform(sky, "mieCoefficient", params.mieCoefficient);
  setSkyUniform(sky, "mieDirectionalG", params.mieDirectionalG);
  setSkyUniform(sky, "sunPosition", sunDir);
  setSkyUniform(sky, "showSunDisc", showSunDisc ? 1 : 0);
  setSkyUniform(sky, "cloudCoverage", params.cloudCoverage);
}

/**
 * Reflection environments a `PhysicalSkyController` keeps baked at once.
 * Each is a mipmapped HalfFloat cube (about 4 MB of GPU memory and a few
 * dozen framebuffers); older ones are disposed, least recently used first.
 */
export const DEFAULT_SKY_ENVIRONMENT_CACHE_MAX = 6;

/**
 * Sun angle step, in degrees, at which the sky's reflection environment is
 * baked again. It is finer than the bake's own blur (sigma 0.04 rad, about
 * 2.3°), so a step never shows, while a flythrough that moves the sun every
 * frame (solar time eased between shots) bakes a few dozen environments
 * instead of one per frame.
 */
export const SKY_ENVIRONMENT_SUN_STEP_DEG = 1;

/** The part of `THREE.PMREMGenerator` the sky uses (injectable for tests). */
export interface SkyPmremGeneratorLike {
  fromScene(scene: THREE.Scene, sigma?: number): THREE.WebGLRenderTarget;
  dispose(): void;
}

export interface PhysicalSkyControllerOptions {
  /** Baked reflection environments kept before the least recently used is disposed (default 6, at least 2). */
  readonly maxEnvironments?: number;
  /** PMREM generator factory (unit tests pass a fake). */
  readonly pmremFactory?: (renderer: THREE.WebGLRenderer) => SkyPmremGeneratorLike;
}

function quantizeDeg(deg: number, step: number): number {
  return Math.round(deg / step) * step;
}

/**
 * Manages a Preetham physical sky dome (`Sky`, radius 4500) and caches PMREM
 * environment reflection maps baked from the live sky dome (with `RoomEnvironment`
 * fallback). Automatically dims the sky dome in night/blackout presets so dark
 * backgrounds and interior luminaires read cleanly.
 */
export class PhysicalSkyController {
  private sky: Sky | null = null;
  private attachedScene: THREE.Scene | null = null;
  private readonly sunVec = new THREE.Vector3();
  private readonly envSunVec = new THREE.Vector3();
  /** Baked environments by sky key, least recently used first. */
  private readonly envCache = new Map<string, THREE.WebGLRenderTarget>();
  private readonly maxEnvironments: number;
  private readonly pmremFactory: (renderer: THREE.WebGLRenderer) => SkyPmremGeneratorLike;
  private pmrem: SkyPmremGeneratorLike | null = null;
  private pmremRenderer: THREE.WebGLRenderer | null = null;
  private hdriLoader: HdriEnvironmentLoader | null = null;
  private disposed = false;

  constructor(options?: PhysicalSkyControllerOptions) {
    const max = options?.maxEnvironments;
    this.maxEnvironments = max !== undefined && Number.isFinite(max) ? Math.max(2, Math.floor(max)) : DEFAULT_SKY_ENVIRONMENT_CACHE_MAX;
    this.pmremFactory = options?.pmremFactory ?? ((renderer) => new THREE.PMREMGenerator(renderer));
  }

  /** How many baked reflection environments are alive (bounded by `maxEnvironments`). */
  cachedEnvironmentCount(): number {
    return this.envCache.size;
  }

  private ensureSky(): Sky {
    if (!this.sky) {
      const sky = new Sky();
      calibrateSkyRadiance(sky, 0.22);
      // Keep the sky dome at camera.far in both standard-Z (+w) and reversed-Z (0.0).
      sky.material.vertexShader = sky.material.vertexShader.replace(
        "gl_Position.z = gl_Position.w;",
        "#ifdef USE_REVERSED_DEPTH_BUFFER\n\t\t\tgl_Position.z = 0.0;\n\t\t\t#else\n\t\t\tgl_Position.z = gl_Position.w;\n\t\t\t#endif",
      );
      sky.name = "realistic-physical-sky";
      sky.scale.setScalar(SKY_DOME_RADIUS);
      sky.frustumCulled = false;
      sky.renderOrder = -100;
      // It is a box, drawn behind everything. Around whoever looks, nobody can come near a side of it or leave it:
      // a building can stand kilometres from the scene's origin.
      sky.onBeforeRender = (_renderer, _scene, camera) => { sky.matrixWorld.setPosition(EYE.setFromMatrixPosition(camera.matrixWorld)); };
      sky.userData.nonPickable = true;
      sky.userData.isPhysicalSky = true;
      this.sky = sky;
    }
    return this.sky;
  }

  private ensurePmrem(renderer: THREE.WebGLRenderer): SkyPmremGeneratorLike | null {
    if (this.pmrem && this.pmremRenderer === renderer) return this.pmrem;
    if (this.pmrem) {
      this.pmrem.dispose();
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

  /** Keep a baked environment as the most recently used, disposing the least recently used past the cap. */
  private storeEnvironment(key: string, rt: THREE.WebGLRenderTarget): void {
    this.envCache.set(key, rt);
    while (this.envCache.size > this.maxEnvironments) {
      const oldest = this.envCache.keys().next().value as string;
      this.envCache.get(oldest)?.dispose();
      this.envCache.delete(oldest);
    }
  }

  private getOrBakeEnvironment(
    renderer: THREE.WebGLRenderer,
    config: ScenePresetConfig,
    style: RenderStyleDef,
    params: AtmosphericParams,
  ): THREE.Texture | null {
    const envSource = style.environment ?? "sky";
    if (envSource === "none") return null;

    // Bake at the sun angle rounded to the step, so the key and the baked image agree
    // and a sun moving every frame reuses one environment per step.
    const azimuthDeg = quantizeDeg(config.sunAzimuthDeg, SKY_ENVIRONMENT_SUN_STEP_DEG);
    const elevationDeg = quantizeDeg(params.elevationDeg, SKY_ENVIRONMENT_SUN_STEP_DEG);
    const key =
      envSource === "room"
        ? "room"
        : `${envSource}:${config.preset}:${azimuthDeg.toFixed(1)}:${elevationDeg.toFixed(1)}:${params.turbidity.toFixed(2)}:${params.rayleigh.toFixed(2)}:${params.mieCoefficient.toFixed(4)}:${params.mieDirectionalG.toFixed(2)}${config.fog?.sky ? `:${config.fog.colorHex}:${config.fog.density.toFixed(5)}` : ""}`;

    const cached = this.envCache.get(key);
    if (cached) {
      // Most recently used goes last, so eviction takes the stalest.
      this.envCache.delete(key);
      this.envCache.set(key, cached);
      return cached.texture;
    }
    const sunDir = sunDirectionFromAngles(azimuthDeg, elevationDeg, this.envSunVec);

    const pmrem = this.ensurePmrem(renderer);
    if (!pmrem) return null;

    // 1. Explicit room environment or fallback target
    if (envSource === "room") {
      try {
        const roomEnv = new RoomEnvironment();
        const rt = pmrem.fromScene(roomEnv, 0.04);
        roomEnv.dispose();
        this.storeEnvironment(key, rt);
        return rt.texture;
      } catch {
        return null;
      }
    }

    // 2. Live physical sky dome PMREM with subtle ground bounce (sun disc hidden to avoid firefly speckles)
    try {
      const skyScene = new THREE.Scene();
      skyScene.background = new THREE.Color(config.backgroundHex);

      if (config.mood === "night" || config.blackoutOnly) {
        const domeColor = config.blackoutOnly ? 0x070b14 : 0x101c30;
        const groundColor = config.blackoutOnly ? 0x05070c : 0x0d121c;
        const domeGeo = new THREE.SphereGeometry(40, 24, 16);
        const domeMat = new THREE.MeshBasicMaterial({ color: domeColor, side: THREE.BackSide });
        const dome = new THREE.Mesh(domeGeo, domeMat);
        skyScene.add(dome);
        const groundGeo = new THREE.PlaneGeometry(80, 80);
        const groundMat = new THREE.MeshBasicMaterial({ color: groundColor, side: THREE.DoubleSide });
        const ground = new THREE.Mesh(groundGeo, groundMat);
        ground.rotation.x = -Math.PI / 2;
        ground.position.y = -4;
        skyScene.add(ground);

        const rt = pmrem.fromScene(skyScene, 0.05);
        domeGeo.dispose();
        domeMat.dispose();
        groundGeo.dispose();
        groundMat.dispose();
        this.storeEnvironment(key, rt);
        return rt.texture;
      }

      const envSky = new Sky();
      calibrateSkyRadiance(envSky, 0.16, SKY_LIGHT_BLUE);
      const haze = config.fog?.sky ? config.fog : undefined;
      if (haze) {
        // Smooth things show the haze that is over the horizon, held back as this sky is beside the one overhead.
        setSkyUniform(envSky, "hazeDensity", haze.density);
        (envSky.material.uniforms.hazeColor?.value as THREE.Color | undefined)?.setHex(haze.colorHex).multiplyScalar(0.16 / 0.22);
      }
      envSky.scale.setScalar(100);
      applyAtmosphericUniforms(envSky, params, sunDir, false);
      skyScene.add(envSky);

      const groundGeo = new THREE.PlaneGeometry(160, 160);
      const groundMat = new THREE.MeshBasicMaterial({
        color: config.hemiGroundHex,
        side: THREE.DoubleSide,
      });
      const ground = new THREE.Mesh(groundGeo, groundMat);
      ground.rotation.x = -Math.PI / 2;
      ground.position.y = -2;
      skyScene.add(ground);

      const rt = pmrem.fromScene(skyScene, 0.04);
      envSky.geometry.dispose();
      envSky.material.dispose();
      groundGeo.dispose();
      groundMat.dispose();
      this.storeEnvironment(key, rt);
      return rt.texture;
    } catch {
      // Fallback to RoomEnvironment if sky PMREM generation fails on constrained drivers
      try {
        const roomEnv = new RoomEnvironment();
        const rt = pmrem.fromScene(roomEnv, 0.04);
        roomEnv.dispose();
        this.storeEnvironment(key, rt);
        return rt.texture;
      } catch {
        return null;
      }
    }
  }

  /**
   * Synchronize the physical sky dome and cached PMREM reflection environment
   * with the current lighting preset and render style.
   */
  sync(
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    config: ScenePresetConfig,
    style: RenderStyleDef,
    onHdriApplied?: () => void,
  ): void {
    if (this.disposed) return;

    const sky = this.ensureSky();
    if (this.attachedScene !== scene) {
      if (this.attachedScene) this.attachedScene.remove(sky);
      scene.add(sky);
      this.attachedScene = scene;
    }

    const params = resolveAtmosphericParams(config, style);
    sunDirectionFromAngles(config.sunAzimuthDeg, params.elevationDeg, this.sunVec);
    applyAtmosphericUniforms(sky, params, this.sunVec, params.showSunDisc);

    const useHdri = style.environment === "hdri" && Boolean(style.environmentMapUri && isSafeHdriUri(style.environmentMapUri));
    // Never leave the Preetham sky dome drawn over an explicit HDRI preset/custom environment.
    // In fog there is no sky to see, only fog, unless it lies low.
    const asBackground = style.environmentAsBackground === true && !config.fog;
    const backgroundHex = config.fog?.colorHex ?? config.backgroundHex;
    const daylight = config.daylight ?? 1;
    setSkyUniform(sky, "daylight", daylight);
    const haze = config.fog?.sky ? config.fog : undefined;
    const showSkyDome = !useHdri && params.visible && (!config.fog || haze !== undefined) && !(style.environmentAsBackground === true);
    sky.visible = showSkyDome;
    setSkyUniform(sky, "hazeDensity", haze?.density ?? 0);
    if (haze) (sky.material.uniforms.hazeColor?.value as THREE.Color | undefined)?.setHex(haze.colorHex);

    if (useHdri && style.environmentMapUri) {
      if (!this.hdriLoader) this.hdriLoader = new HdriEnvironmentLoader();
      const intensity = (style.environmentIntensity ?? Math.min((config.envIntensity / (daylight || 1)) * 0.85, 0.75)) * daylight;
      if (!asBackground) {
        scene.background = new THREE.Color(backgroundHex);
      }
      void this.hdriLoader
        .apply({
          renderer,
          scene,
          uri: style.environmentMapUri,
          intensity,
          rotationDeg: style.environmentRotationDeg ?? 0,
          asBackground,
        })
        .then(() => {
          if (!this.disposed) onHdriApplied?.();
        });
      return;
    }

    const envTexture = this.getOrBakeEnvironment(renderer, config, style, params);
    if (style.environment === "none") {
      scene.environment = null;
      if (!(scene.background instanceof THREE.Color)) {
        scene.background = new THREE.Color(backgroundHex);
      }
    } else if (envTexture) {
      scene.environment = envTexture;
      // Keep physical sky IBL balanced with direct sun + hemisphere fill so white walls retain shadow depth.
      // `envIntensity` has the darkness in it already; the caps are for full daylight.
      scene.environmentIntensity =
        style.environmentIntensity !== undefined
          ? style.environmentIntensity * daylight
          : style.environment === "room" ? config.envIntensity : Math.min(config.envIntensity * 0.72, 0.52 * daylight);
      if (scene.environmentRotation && typeof scene.environmentRotation.y === "number") {
        scene.environmentRotation.y = ((style.environmentRotationDeg ?? 0) * Math.PI) / 180;
      }
      if (asBackground) {
        scene.background = envTexture;
        if (scene.backgroundRotation && typeof scene.backgroundRotation.y === "number") {
          scene.backgroundRotation.y = ((style.environmentRotationDeg ?? 0) * Math.PI) / 180;
        }
      } else if (!(scene.background instanceof THREE.Color)) {
        scene.background = new THREE.Color(backgroundHex);
      }
    }
  }

  /** Hide the sky dome while another style is drawn. The next `sync` shows it again. */
  hide(): void {
    if (this.sky) this.sky.visible = false;
  }

  /** Dispose the sky mesh, all cached PMREM render targets, and the PMREM generator. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.sky) {
      if (this.attachedScene) {
        this.attachedScene.remove(this.sky);
      } else if (this.sky.parent) {
        this.sky.parent.remove(this.sky);
      }
      this.sky.geometry.dispose();
      this.sky.material.dispose();
      this.sky = null;
    }
    this.attachedScene = null;
    for (const rt of this.envCache.values()) {
      rt.dispose();
    }
    this.envCache.clear();
    if (this.pmrem) {
      this.pmrem.dispose();
      this.pmrem = null;
    }
    this.pmremRenderer = null;
    if (this.hdriLoader) {
      this.hdriLoader.dispose();
      this.hdriLoader = null;
    }
  }
}

/**
 * Low-discrepancy Halton radical-inverse sequence in `(0, 1)` for `index >= 1`
 * and prime `base >= 2`. Used for sub-pixel anti-aliasing and soft-shadow
 * camera jitter during progressive studio accumulation.
 */
export function haltonSequence(index: number, base: number): number {
  const b = Math.floor(base);
  let i = Math.floor(index);
  if (!Number.isFinite(i) || !Number.isFinite(b) || i <= 0 || b < 2) return 0;
  let f = 1;
  let r = 0;
  while (i > 0) {
    f /= b;
    r += f * (i % b);
    i = Math.floor(i / b);
  }
  return r;
}

function isWebGL2Renderer(renderer: THREE.WebGLRenderer): boolean {
  try {
    return Boolean(renderer.capabilities && renderer.capabilities.isWebGL2);
  } catch {
    return false;
  }
}

/**
 * Realtime photorealistic post-processing backend built on Three.js
 * `EffectComposer`: `RenderPass` -> `GTAOPass` -> `UnrealBloomPass` ->
 * `SMAAPass` -> `OutputPass`. Gracefully falls back to direct
 * `renderer.render(scene, camera)` in `"draft"` quality, non-WebGL2 contexts,
 * or if any GPU pass fails to initialize.
 */
export class RealisticPostProcessBackend implements RenderBackend {
  readonly id = "viewer.realistic";
  readonly label = "Realistic Post-Process";
  readonly progressive = false;

  private composer: EffectComposer | null = null;
  private composerTarget: THREE.WebGLRenderTarget | null = null;
  private renderPass: RenderPass | null = null;
  private gtaoPass: DepthGTAOPass | null = null;
  private bloomPass: UnrealBloomPass | null = null;
  private smaaPass: SMAAPass | null = null;
  private outputPass: OutputPass | null = null;

  private width = 1;
  private height = 1;
  private pixelRatio = 1;
  private lastGtaoSamples = 0;
  private walking = false;
  private reversedDepth = false;
  private failed = false;
  private disposed = false;

  constructor(
    private readonly renderer: THREE.WebGLRenderer,
    private readonly initialScene: THREE.Scene,
  ) {}

  private ensurePipeline(frame: RenderBackendFrame): boolean {
    if (this.disposed || this.failed) return false;
    if (frame.quality === "draft" || !isWebGL2Renderer(frame.renderer)) return false;

    const w = Math.max(1, Math.floor(frame.width));
    const h = Math.max(1, Math.floor(frame.height));
    // The canvas keeps its size: the last pass stretches a smaller picture over it.
    const { resolution, corners, glow } = frame.detail ?? FULL_DETAIL;
    const pr = bufferRatio((frame.pixelRatio || 1) * resolution, w, h, frame.walking);

    const reversedDepth = frame.renderer.state?.buffers?.depth?.getReversed?.() === true;
    if (this.composer && reversedDepth !== this.reversedDepth) {
      this.disposeComposer();
    }

    if (!this.composer) {
      try {
        // In site-scale reversed-Z mode, use a 32-bit float depth texture (DEPTH_COMPONENT32F)
        // for full IEEE-754 precision at kilometre distances while keeping standard 24-bit depth
        // byte-identical for ordinary building models.
        const depthTexture = new THREE.DepthTexture(
          Math.max(1, Math.floor(w * pr)),
          Math.max(1, Math.floor(h * pr)),
          reversedDepth ? THREE.FloatType : undefined,
        );
        const target = new THREE.WebGLRenderTarget(
          Math.max(1, Math.floor(w * pr)),
          Math.max(1, Math.floor(h * pr)),
          {
            type: THREE.HalfFloatType,
            minFilter: THREE.LinearFilter,
            magFilter: THREE.LinearFilter,
            depthBuffer: true,
            depthTexture,
            stencilBuffer: false,
          },
        );
        const composer = new EffectComposer(frame.renderer, target);

        const renderPass = new RenderPass(frame.scene, frame.camera);
        composer.addPass(renderPass);

        let gtaoPass: DepthGTAOPass | null = null;
        try {
          gtaoPass = new DepthGTAOPass(frame.scene, frame.camera, Math.max(1, Math.floor(w * pr)), Math.max(1, Math.floor(h * pr)), { depthTexture });
          gtaoPass.output = GTAOPass.OUTPUT.Default;
          const samples = frame.quality === "high" ? 16 : 12;
          gtaoPass.updateGtaoMaterial({
            radius: 0.35,
            distanceExponent: 2.0,
            thickness: 0.6,
            samples,
          });
          this.lastGtaoSamples = samples;
          composer.addPass(gtaoPass);
        } catch {
          gtaoPass = null;
        }

        let bloomPass: UnrealBloomPass | null = null;
        try {
          bloomPass = new UnrealBloomPass(
            new THREE.Vector2(Math.max(1, Math.floor(w * pr)), Math.max(1, Math.floor(h * pr))),
            frame.style.postProcess?.bloomStrength ?? 0.1,
            0.28,
            frame.style.postProcess?.bloomThreshold ?? 1.65,
          );
          composer.addPass(bloomPass);
        } catch {
          bloomPass = null;
        }

        // Tone mapping + linear-to-sRGB MUST precede SMAAPass (SMAA edge detection expects [0..1] sRGB).
        const outputPass = new OutputPass();
        composer.addPass(outputPass);

        let smaaPass: SMAAPass | null = null;
        if (typeof Image !== "undefined") {
          try {
            smaaPass = new SMAAPass();
            composer.addPass(smaaPass);
          } catch {
            smaaPass = null;
          }
        }

        // Size composer AFTER all passes are attached so Retina DPR propagates to every pass on frame 1.
        composer.setPixelRatio(pr);
        composer.setSize(w, h);

        this.composerTarget = target;
        this.composer = composer;
        this.renderPass = renderPass;
        this.gtaoPass = gtaoPass;
        this.bloomPass = bloomPass;
        this.smaaPass = smaaPass;
        this.outputPass = outputPass;
        this.width = w;
        this.height = h;
        this.pixelRatio = pr;
        this.reversedDepth = reversedDepth;
      } catch {
        this.disposeComposer();
        this.failed = true;
        return false;
      }
    }

    const walking = frame.walking === true;
    if (w !== this.width || h !== this.height || pr !== this.pixelRatio || walking !== this.walking) {
      this.walking = walking;
      if (this.gtaoPass) this.gtaoPass.scale = walking ? WALK_AO_SCALE : 1;
      const drawnInto = this.composer.renderTarget2;
      const samples = walking ? Math.min(WALK_SAMPLES, frame.renderer.capabilities.maxSamples) : 0;
      if (drawnInto.samples !== samples) {
        drawnInto.dispose();
        drawnInto.samples = samples;
      }
      this.resize(w, h, pr);
    }

    // The passes swap the two targets. The scene is always drawn into the second.
    this.composer.writeBuffer = this.composer.renderTarget1;
    this.composer.readBuffer = this.composer.renderTarget2;

    const post = frame.style.postProcess;
    if (this.renderPass) {
      this.renderPass.scene = frame.scene;
      this.renderPass.camera = frame.camera;
    }

    if (this.gtaoPass) {
      this.gtaoPass.scene = frame.scene;
      this.gtaoPass.camera = frame.camera;
      const aoEnabled = corners && post?.ao !== false;
      this.gtaoPass.enabled = aoEnabled;
      if (aoEnabled) {
        this.gtaoPass.output = GTAOPass.OUTPUT.Default;
        const aoIntensity = post?.aoIntensity ?? DEFAULT_REALISTIC_RENDER_STYLE.postProcess?.aoIntensity ?? 0.75;
        this.gtaoPass.blendIntensity = Math.max(0, Math.min(3, aoIntensity));
        const desiredSamples = frame.quality === "high" ? 16 : 12;
        if (desiredSamples !== this.lastGtaoSamples) {
          this.gtaoPass.updateGtaoMaterial({
            radius: 0.35,
            distanceExponent: 2.0,
            thickness: 0.6,
            samples: desiredSamples,
          });
          this.lastGtaoSamples = desiredSamples;
        }
      }
    }

    if (this.bloomPass) {
      const bloomEnabled = glow && post?.bloom !== false;
      this.bloomPass.enabled = bloomEnabled;
      if (bloomEnabled) {
        this.bloomPass.strength = Math.max(0, Math.min(2, post?.bloomStrength ?? 0.1));
        this.bloomPass.threshold = Math.max(0, Math.min(4, post?.bloomThreshold ?? 1.65));
        this.bloomPass.radius = 0.28;
      }
    }

    if (this.smaaPass) {
      this.smaaPass.enabled = (post?.antialias ?? "smaa") === "smaa";
    }

    return true;
  }

  /**
   * Render one post-processed frame into the composer's offscreen buffer and
   * return its linear HDR (or tone-mapped) texture. Used internally by
   * `StudioAccumulationBackend` to feed temporal accumulation without duplicating
   * the GTAO/Bloom/SMAA pass stack.
   */
  renderToOffscreenTexture(frame: RenderBackendFrame, includeOutputPass: boolean): THREE.Texture | null {
    if (!this.ensurePipeline(frame) || !this.composer || !this.outputPass) {
      return null;
    }
    const prevRenderToScreen = this.composer.renderToScreen;
    const prevOutputEnabled = this.outputPass.enabled;
    const prevSmaaEnabled = this.smaaPass?.enabled ?? false;
    try {
      this.composer.renderToScreen = false;
      this.outputPass.enabled = includeOutputPass;
      if (this.smaaPass && !includeOutputPass) {
        this.smaaPass.enabled = false;
      }
      this.composer.render();
      return this.composer.readBuffer.texture;
    } catch {
      this.disposeComposer();
      this.failed = true;
      return null;
    } finally {
      if (this.composer) this.composer.renderToScreen = prevRenderToScreen;
      if (this.outputPass) this.outputPass.enabled = prevOutputEnabled;
      if (this.smaaPass) this.smaaPass.enabled = prevSmaaEnabled;
    }
  }

  resize(width: number, height: number, pixelRatio: number): void {
    const w = Math.max(1, Math.floor(width));
    const h = Math.max(1, Math.floor(height));
    const pr = bufferRatio(pixelRatio || 1, w, h, this.walking);
    this.width = w;
    this.height = h;
    this.pixelRatio = pr;

    if (!this.composer) return;
    try {
      this.composer.setPixelRatio(pr);
      this.composer.setSize(w, h);
      const pw = Math.max(1, Math.floor(w * pr));
      const ph = Math.max(1, Math.floor(h * pr));
      this.gtaoPass?.setSize(pw, ph);
      this.bloomPass?.setSize(pw, ph);
      this.smaaPass?.setSize(pw, ph);
    } catch {
      this.disposeComposer();
      this.failed = true;
    }
  }

  resetAccumulation(): void {
    // Non-progressive realtime backend has no temporal buffer to clear.
  }

  prepare(frame: RenderBackendFrame): void {
    const target = this.ensurePipeline(frame) ? this.composerTarget : null;
    buildShaders(frame.renderer, frame.scene, frame.camera, target);
    this.prepareDetail(frame, frame.detail ?? FULL_DETAIL);
  }

  prepareDetail({ renderer, camera, style: { postProcess } }: RenderBackendFrame, detail: FrameDetail): void {
    if (!this.composerTarget || !this.outputPass) return;
    const between: object[] = [];
    if (this.gtaoPass && detail.corners && postProcess?.ao !== false) between.push(this.gtaoPass);
    if (this.bloomPass && detail.glow && postProcess?.bloom !== false) between.push(this.bloomPass);
    this.outputPass.material.defines = outputDefines(renderer);
    // Whichever comes last draws on the screen. One question about a shader that isn't ready here waits for the whole picture before it.
    let last: object = this.outputPass;
    if (this.smaaPass?.enabled) {
      const { _materialBlend, ...edges } = this.smaaPass as SMAAPass & { _materialBlend?: THREE.Material };
      between.push(this.outputPass, edges);
      last = { _materialBlend };
    }
    buildPassShaders(renderer, camera, this.composerTarget, between);
    buildPassShaders(renderer, camera, null, [last]);
  }

  render(frame: RenderBackendFrame): boolean {
    if (this.disposed) return false;
    if (this.ensurePipeline(frame) && this.composer) {
      try {
        this.composer.renderToScreen = true;
        if (this.outputPass) this.outputPass.enabled = true;
        this.composer.render();
        return true;
      } catch {
        this.disposeComposer();
        this.failed = true;
      }
    }

    // Fallback: direct forward render
    const activeRenderer = frame.renderer ?? this.renderer;
    const activeScene = frame.scene ?? this.initialScene;
    activeRenderer.setRenderTarget(null);
    activeRenderer.render(activeScene, frame.camera);
    return true;
  }

  progress(): RenderBackendProgress {
    return { samples: 0, targetSamples: 0, converged: true };
  }

  private disposeComposer(): void {
    this.gtaoPass?.dispose();
    this.bloomPass?.dispose();
    this.smaaPass?.dispose();
    this.outputPass?.dispose();
    this.renderPass?.dispose();
    this.composer?.dispose();
    this.composerTarget?.dispose();
    this.gtaoPass = null;
    this.bloomPass = null;
    this.smaaPass = null;
    this.outputPass = null;
    this.renderPass = null;
    this.composer = null;
    this.composerTarget = null;
    this.lastGtaoSamples = 0;
    this.walking = false;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.disposeComposer();
  }
}

const ACCUM_VERTEX_SHADER = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

const ACCUM_FRAGMENT_SHADER = /* glsl */ `
  uniform sampler2D tPrev;
  uniform sampler2D tCurrent;
  uniform float uWeight;
  varying vec2 vUv;
  void main() {
    vec4 prevCol = texture2D(tPrev, vUv);
    vec4 currCol = texture2D(tCurrent, vUv);
    gl_FragColor = mix(prevCol, currCol, uWeight);
  }
`;

function findPrimaryShadowSun(scene: THREE.Scene): THREE.DirectionalLight | null {
  let found: THREE.DirectionalLight | null = null;
  scene.traverse((obj) => {
    if (found) return;
    if (obj instanceof THREE.DirectionalLight && obj.castShadow && obj.intensity > 0) {
      found = obj;
    }
  });
  return found;
}

/**
 * Progressive multi-sample studio accumulation backend.
 *
 * Wraps `RealisticPostProcessBackend` with Halton 2D sub-pixel camera jitter
 * (`haltonSequence(sample, 2)`, `haltonSequence(sample, 3)`) and subtle
 * directional sun-angle micro-jitter for soft penumbra shadows, accumulating
 * linear HDR samples in ping-pong `HalfFloatType` render targets (`mix(prev,
 * current, 1 / sampleCount)`) before final tone-mapping via `OutputPass`.
 */
export class StudioAccumulationBackend implements RenderBackend {
  readonly id = "viewer.studio";
  readonly label = "Studio Progressive Accumulation";
  readonly progressive = true;

  private readonly inner: RealisticPostProcessBackend;
  private accumA: THREE.WebGLRenderTarget | null = null;
  private accumB: THREE.WebGLRenderTarget | null = null;
  private accumMaterial: THREE.ShaderMaterial | null = null;
  private accumQuad: FullScreenQuad | null = null;
  private outputPass: OutputPass | null = null;

  private width = 1;
  private height = 1;
  private pixelRatio = 1;
  private samples = 0;
  private targetSamples = 32;
  private fallbackMode = false;
  private disposed = false;
  private readonly savedSunPos = new THREE.Vector3();

  constructor(
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
  ) {
    this.inner = new RealisticPostProcessBackend(renderer, scene);
  }

  private targetSamplesFor(quality: "draft" | "standard" | "high"): number {
    if (quality === "draft") return 1;
    return quality === "high" ? 32 : 16;
  }

  private ensureAccumulationTargets(renderer: THREE.WebGLRenderer, width: number, height: number, pixelRatio: number): boolean {
    if (this.fallbackMode || this.disposed) return false;
    if (!isWebGL2Renderer(renderer)) {
      this.fallbackMode = true;
      return false;
    }

    const pw = Math.max(1, Math.floor(width * pixelRatio));
    const ph = Math.max(1, Math.floor(height * pixelRatio));

    if (!this.accumA || !this.accumB || !this.accumMaterial || !this.accumQuad || !this.outputPass) {
      try {
        const opts: THREE.RenderTargetOptions = {
          type: THREE.HalfFloatType,
          minFilter: THREE.LinearFilter,
          magFilter: THREE.LinearFilter,
          depthBuffer: false,
          stencilBuffer: false,
        };
        this.accumA = new THREE.WebGLRenderTarget(pw, ph, opts);
        this.accumB = new THREE.WebGLRenderTarget(pw, ph, opts);
        this.accumMaterial = new THREE.ShaderMaterial({
          uniforms: {
            tPrev: { value: null },
            tCurrent: { value: null },
            uWeight: { value: 1.0 },
          },
          vertexShader: ACCUM_VERTEX_SHADER,
          fragmentShader: ACCUM_FRAGMENT_SHADER,
          depthTest: false,
          depthWrite: false,
        });
        this.accumQuad = new FullScreenQuad(this.accumMaterial);
        this.outputPass = new OutputPass();
        this.outputPass.renderToScreen = true;
        this.width = width;
        this.height = height;
        this.pixelRatio = pixelRatio;
      } catch {
        this.disposeAccumulationResources();
        this.fallbackMode = true;
        return false;
      }
    } else if (width !== this.width || height !== this.height || pixelRatio !== this.pixelRatio) {
      this.resize(width, height, pixelRatio);
    }

    return true;
  }

  resize(width: number, height: number, pixelRatio: number): void {
    const w = Math.max(1, Math.floor(width));
    const h = Math.max(1, Math.floor(height));
    const pr = Math.max(0.5, pixelRatio || 1);
    this.width = w;
    this.height = h;
    this.pixelRatio = pr;
    this.inner.resize(w, h, pr);
    const pw = Math.max(1, Math.floor(w * pr));
    const ph = Math.max(1, Math.floor(h * pr));
    this.accumA?.setSize(pw, ph);
    this.accumB?.setSize(pw, ph);
    this.resetAccumulation();
  }

  resetAccumulation(): void {
    this.samples = 0;
  }

  prepare(frame: RenderBackendFrame): void {
    this.inner.prepare(frame);
  }

  prepareDetail(frame: RenderBackendFrame, detail: FrameDetail): void {
    this.inner.prepareDetail(frame, detail);
  }

  render(frame: RenderBackendFrame): boolean {
    if (this.disposed) return false;

    const desiredTarget = this.targetSamplesFor(frame.quality);
    if (desiredTarget !== this.targetSamples) {
      this.targetSamples = desiredTarget;
      this.resetAccumulation();
    }

    if (frame.dirty) {
      this.resetAccumulation();
    }

    const ready =
      frame.quality !== "draft" &&
      !this.fallbackMode &&
      this.ensureAccumulationTargets(frame.renderer, frame.width, frame.height, frame.pixelRatio);
    const { accumA, accumB, accumMaterial: accumMat, accumQuad, outputPass } = this;
    if (!ready || !accumA || !accumB || !accumMat || !accumQuad || !outputPass) {
      this.samples = 1;
      this.targetSamples = 1;
      return this.inner.render(frame);
    }

    // Already converged and camera/scene stationary: blit cached accumulated frame directly.
    if (this.samples >= this.targetSamples) {
      outputPass.renderToScreen = true;
      outputPass.render(frame.renderer, accumB, accumA, 0, false);
      return true;
    }

    const sampleIndex = this.samples + 1;
    const jx = haltonSequence(sampleIndex, 2) - 0.5;
    const jy = haltonSequence(sampleIndex, 3) - 0.5;
    const fullW = Math.max(1, Math.floor(frame.width * Math.max(0.5, frame.pixelRatio || 1)));
    const fullH = Math.max(1, Math.floor(frame.height * Math.max(0.5, frame.pixelRatio || 1)));

    const canJitterCam = isViewOffsetCamera(frame.camera);
    const sun = findPrimaryShadowSun(frame.scene);
    let sunJittered = false;

    let sampleTexture: THREE.Texture | null = null;
    try {
      if (canJitterCam) {
        frame.camera.setViewOffset(fullW, fullH, jx, jy, fullW, fullH);
      }
      if (sun) {
        this.savedSunPos.copy(sun.position);
        const radius = this.savedSunPos.length();
        if (radius > 1e-3) {
          // Subtle ±0.6° angular penumbra micro-jitter around the sun direction
          const sunJx = (haltonSequence(sampleIndex, 5) - 0.5) * 0.011 * radius;
          const sunJz = (haltonSequence(sampleIndex, 7) - 0.5) * 0.011 * radius;
          sun.position.set(this.savedSunPos.x + sunJx, this.savedSunPos.y, this.savedSunPos.z + sunJz);
          sun.updateMatrixWorld();
          sunJittered = true;
        }
      }

      sampleTexture = this.inner.renderToOffscreenTexture(frame, false);
    } finally {
      if (canJitterCam) {
        frame.camera.clearViewOffset();
      }
      if (sun && sunJittered) {
        sun.position.copy(this.savedSunPos);
        sun.updateMatrixWorld();
      }
    }

    if (!sampleTexture) {
      this.fallbackMode = true;
      this.samples = 1;
      this.targetSamples = 1;
      return this.inner.render(frame);
    }

    try {
      const prevTarget = frame.renderer.getRenderTarget();
      const weight = 1 / sampleIndex;
      const uPrev = accumMat.uniforms["tPrev"];
      const uCurr = accumMat.uniforms["tCurrent"];
      const uWeight = accumMat.uniforms["uWeight"];
      if (uPrev) uPrev.value = accumA.texture;
      if (uCurr) uCurr.value = sampleTexture;
      if (uWeight) uWeight.value = weight;

      frame.renderer.setRenderTarget(accumB);
      accumQuad.render(frame.renderer);

      // Swap ping-pong targets so `this.accumA` always holds the latest accumulated result
      this.accumA = accumB;
      this.accumB = accumA;
      this.samples = sampleIndex;

      outputPass.renderToScreen = true;
      outputPass.render(frame.renderer, this.accumB, this.accumA, 0, false);
      frame.renderer.setRenderTarget(prevTarget);
      return true;
    } catch {
      this.disposeAccumulationResources();
      this.fallbackMode = true;
      this.samples = 1;
      this.targetSamples = 1;
      return this.inner.render(frame);
    }
  }

  progress(): RenderBackendProgress {
    return {
      samples: this.samples,
      targetSamples: this.targetSamples,
      converged: this.samples >= this.targetSamples,
    };
  }

  private disposeAccumulationResources(): void {
    this.accumA?.dispose();
    this.accumB?.dispose();
    this.accumMaterial?.dispose();
    this.accumQuad?.dispose();
    this.outputPass?.dispose();
    this.accumA = null;
    this.accumB = null;
    this.accumMaterial = null;
    this.accumQuad = null;
    this.outputPass = null;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.disposeAccumulationResources();
    this.inner.dispose();
  }
}

function shouldExcludeFromGlbExport(obj: THREE.Object3D): boolean {
  if (obj.userData && obj.userData.nonPickable === true) return true;
  if (obj.userData && obj.userData.isPhysicalSky === true) return true;
  if ("isSky" in obj && obj.isSky === true) return true;
  if (
    obj instanceof THREE.GridHelper ||
    obj instanceof THREE.AxesHelper ||
    obj instanceof THREE.CameraHelper ||
    obj instanceof THREE.DirectionalLightHelper ||
    obj instanceof THREE.SpotLightHelper ||
    obj instanceof THREE.HemisphereLightHelper ||
    obj instanceof THREE.PointLightHelper ||
    obj instanceof THREE.BoxHelper ||
    obj instanceof THREE.Box3Helper
  ) {
    return true;
  }
  const lower = obj.name.toLowerCase();
  if (
    lower.includes("gizmo") ||
    lower.includes("helper") ||
    lower.includes("grid-overlay") ||
    lower === "realistic-physical-sky"
  ) {
    return true;
  }
  return false;
}

/**
 * Export a live Three.js scene or subtree as a binary `.glb` (default) or
 * UTF-8 `.gltf` JSON byte buffer for external rendering tools (Blender,
 * Unreal, Twinmotion). Temporarily hides non-pickable helper gizmos, sky domes,
 * and grid overlays without mutating final scene visibility. Bodies that
 * `tufts` covers go as the leaves that are drawn in their place.
 */
export async function exportThreeSceneToGlb(
  root: THREE.Object3D,
  options?: { readonly binary?: boolean; readonly tufts?: TuftField },
): Promise<Uint8Array> {
  const binary = options?.binary ?? true;
  const hiddenRestore: Array<{ readonly obj: THREE.Object3D; readonly prevVisible: boolean }> = [];

  const batches: SolidBatch[] = [];
  root.traverseVisible((obj) => {
    if (obj instanceof SolidBatch && !options?.tufts?.hides(obj)) batches.push(obj);
  });
  root.traverse((obj) => {
    if (obj === root) return;
    if (obj.visible && (obj instanceof SolidBatch || options?.tufts?.hides(obj) || shouldExcludeFromGlbExport(obj))) {
      hiddenRestore.push({ obj, prevVisible: obj.visible });
      obj.visible = false;
    }
  });

  // The exporter knows no batches, so what each holds stands in for it.
  const parts: { readonly parent: THREE.Object3D | null; readonly meshes: readonly THREE.Object3D[] }[] = batches.map((batch) => ({ parent: batch.parent, meshes: batch.apart() }));
  const grown = options?.tufts?.apart() ?? [];
  parts.push({ parent: root, meshes: grown });
  try {
    for (const { parent, meshes } of parts) if (meshes.length) parent?.add(...meshes);
    const exporter = new GLTFExporter();
    const result = await exporter.parseAsync(root, {
      binary,
      onlyVisible: true,
    });
    if (result instanceof ArrayBuffer) {
      return new Uint8Array(result);
    }
    const json = JSON.stringify(result);
    if (typeof TextEncoder !== "undefined") {
      return new TextEncoder().encode(json);
    }
    return Uint8Array.from(Buffer.from(json, "utf8"));
  } finally {
    for (const { parent, meshes } of parts) parent?.remove(...meshes);
    for (const mesh of grown) mesh.dispose();
    for (const entry of hiddenRestore) {
      entry.obj.visible = entry.prevVisible;
    }
  }
}

// Register built-in realistic and studio progressive rendering backends.
registerRenderBackend("viewer.realistic", (renderer, scene) => new RealisticPostProcessBackend(renderer, scene));
registerRenderBackend("viewer.studio", (renderer, scene) => new StudioAccumulationBackend(renderer, scene));
