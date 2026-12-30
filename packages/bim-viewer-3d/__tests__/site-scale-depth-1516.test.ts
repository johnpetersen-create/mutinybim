/**
 * @jest-environment jsdom
 *
 * Regression & unit tests for issue #1516:
 * Kilometre-scale sites require adaptive far clip planes and hardware reversed-Z depth
 * behind a site-scale profile, while ordinary building models render byte-identically.
 */
import * as THREE from "three";
import type { SiteVisualContext } from "@permitzip/bim-kernel";
import type { CSM, CSMParameters } from "three/examples/jsm/csm/CSM.js";
import {
  applyReversedDepthMode,
  clipLimits,
  CLOSEST_NEAR_M,
  DEFAULT_FAR_M,
  drawWithNearLimit,
  FAR_MARGIN_FACTOR,
  MAX_ADAPTIVE_FAR_M,
  nearLimit,
  resolveDepthProfile,
  SITE_SCALE_MIN_FAR_M,
  SITE_SCALE_RADIUS_M,
  siteVisualContextRadiusM,
  supportsReversedDepthBuffer,
  type ReversedDepthRendererLike,
} from "../src/near-limit";
import {
  DEFAULT_CSM_MAX_FAR_M,
  resolveCsmConfig,
  SITE_SCALE_CSM_MAX_FAR_M,
  SunCsmController,
} from "../src/csm-shadows";
import { drawOnFace } from "../src/depth-ties";
import { PhysicalSkyController } from "../src/realistic-pipeline";
import { ModelViewer3D } from "../src/viewer";

const plain = new THREE.MeshBasicMaterial();

function cameraAt(
  eye: THREE.Vector3Tuple,
  target: THREE.Vector3Tuple = [0, 0, 0],
  far = DEFAULT_FAR_M,
  aspect = 1.5,
): THREE.PerspectiveCamera {
  const camera = new THREE.PerspectiveCamera(45, aspect, CLOSEST_NEAR_M, far);
  camera.position.set(...eye);
  camera.lookAt(...target);
  camera.updateMatrixWorld();
  return camera;
}

function box(size: THREE.Vector3Tuple, at: THREE.Vector3Tuple = [0, 0, 0]): THREE.Mesh {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(...size), plain);
  mesh.position.set(...at);
  return mesh;
}

function sceneOf(...objects: THREE.Object3D[]): THREE.Scene {
  const scene = new THREE.Scene();
  scene.add(...objects);
  scene.updateMatrixWorld();
  return scene;
}

function mockRenderer(opts: { isWebGL2?: boolean; hasClipControl?: boolean; initialReversed?: boolean } = {}) {
  let reversed = opts.initialReversed ?? false;
  const setReversedCalls: boolean[] = [];
  const renderer: ReversedDepthRendererLike = {
    capabilities: { isWebGL2: opts.isWebGL2 ?? true },
    extensions: { has: (name: string) => name === "EXT_clip_control" && (opts.hasClipControl ?? true) },
    state: {
      buffers: {
        depth: {
          getReversed: () => reversed,
          setReversed: (next: boolean) => {
            reversed = next;
            setReversedCalls.push(next);
          },
        },
      },
    },
  };
  return { renderer, setReversedCalls, getReversed: () => reversed };
}

describe("resolveDepthProfile & reversed-Z capability detection (#1516)", () => {
  it("keeps ordinary building models (radius <= 1.5 km) in standard 3 km depth profile byte-identically", () => {
    for (const radiusM of [0, 25, 250, 1_000, SITE_SCALE_RADIUS_M]) {
      const profile = resolveDepthProfile({
        sceneRadiusM: radiusM,
        supportsReversedDepth: true,
      });
      expect(profile).toEqual({
        mode: "standard",
        reversedDepth: false,
        floatDepthTexture: false,
        farM: DEFAULT_FAR_M,
        sceneRadiusM: radiusM,
      });
    }
  });

  it("activates site-scale profile and adapts far plane for 2 km, 10 km, and 25 km sites", () => {
    const cases = [
      { radiusM: 2_000, minExpectedFarM: SITE_SCALE_MIN_FAR_M },
      { radiusM: 10_000, minExpectedFarM: Math.ceil(20_000 * FAR_MARGIN_FACTOR) },
      { radiusM: 25_000, minExpectedFarM: Math.ceil(50_000 * FAR_MARGIN_FACTOR) },
    ];

    for (const { radiusM, minExpectedFarM } of cases) {
      const profile = resolveDepthProfile({
        sceneRadiusM: radiusM,
        supportsReversedDepth: true,
      });
      expect(profile.mode).toBe("site-scale");
      expect(profile.reversedDepth).toBe(true);
      expect(profile.floatDepthTexture).toBe(true);
      expect(profile.farM).toBeGreaterThanOrEqual(minExpectedFarM);
      expect(profile.farM).toBeLessThanOrEqual(MAX_ADAPTIVE_FAR_M);
    }
  });

  it("caps adaptive far plane at MAX_ADAPTIVE_FAR_M and sanitizes non-finite inputs", () => {
    const extreme = resolveDepthProfile({
      sceneRadiusM: 500_000,
      supportsReversedDepth: true,
    });
    expect(extreme.mode).toBe("site-scale");
    expect(extreme.farM).toBe(MAX_ADAPTIVE_FAR_M);

    const invalid = resolveDepthProfile({
      sceneRadiusM: Number.NaN,
      farthestDistanceM: -100,
      supportsReversedDepth: true,
    });
    expect(invalid.mode).toBe("standard");
    expect(invalid.farM).toBe(DEFAULT_FAR_M);
    expect(invalid.reversedDepth).toBe(false);
  });

  it("falls back cleanly to adaptive clip planes without reversed-Z when EXT_clip_control or WebGL2 is absent", () => {
    const gl2Clip = mockRenderer({ isWebGL2: true, hasClipControl: true });
    const gl2NoClip = mockRenderer({ isWebGL2: true, hasClipControl: false });
    const gl1Clip = mockRenderer({ isWebGL2: false, hasClipControl: true });

    expect(supportsReversedDepthBuffer(gl2Clip.renderer)).toBe(true);
    expect(supportsReversedDepthBuffer(gl2NoClip.renderer)).toBe(false);
    expect(supportsReversedDepthBuffer(gl1Clip.renderer)).toBe(false);
    expect(supportsReversedDepthBuffer(null)).toBe(false);

    const fallbackProfile = resolveDepthProfile({
      sceneRadiusM: 10_000,
      supportsReversedDepth: supportsReversedDepthBuffer(gl2NoClip.renderer),
    });
    expect(fallbackProfile.mode).toBe("site-scale");
    expect(fallbackProfile.reversedDepth).toBe(false);
    expect(fallbackProfile.floatDepthTexture).toBe(false);
    expect(fallbackProfile.farM).toBeGreaterThanOrEqual(25_000);
  });

  it("toggles reversed-Z on renderer + cameras idempotently and maps near -> 1, far -> 0", () => {
    const { renderer, setReversedCalls, getReversed } = mockRenderer({ isWebGL2: true, hasClipControl: true });
    const cam = cameraAt([0, 100, 1000], [0, 0, 0], 25_000);
    const stdProjection = cam.projectionMatrix.clone();

    // No-op when already standard
    expect(applyReversedDepthMode(renderer, [cam], false)).toBe(false);
    expect(setReversedCalls).toEqual([]);

    // Enable reversed-Z
    expect(applyReversedDepthMode(renderer, [cam], true)).toBe(true);
    expect(getReversed()).toBe(true);
    expect(cam.reversedDepth).toBe(true);
    expect(setReversedCalls).toEqual([true]);

    // Verify reversed-Z NDC mapping: near -> +1, far -> 0
    const nearPt = new THREE.Vector3(0, 0, -cam.near).applyMatrix4(cam.projectionMatrix);
    const farPt = new THREE.Vector3(0, 0, -cam.far).applyMatrix4(cam.projectionMatrix);
    expect(nearPt.z).toBeCloseTo(1, 5);
    expect(farPt.z).toBeCloseTo(0, 5);

    // Verify 32-bit float reversed-Z resolves sub-millimetre depth separation even at 25 km
    const z25000 = Math.fround(new THREE.Vector3(0, 0, -25_000).applyMatrix4(cam.projectionMatrix).z);
    const z24999 = Math.fround(new THREE.Vector3(0, 0, -24_999.9).applyMatrix4(cam.projectionMatrix).z);
    expect(z24999).toBeGreaterThan(z25000);

    // Idempotent repeat call
    expect(applyReversedDepthMode(renderer, [cam], true)).toBe(false);
    expect(setReversedCalls).toEqual([true]);

    // Restore standard depth
    expect(applyReversedDepthMode(renderer, [cam], false)).toBe(true);
    expect(getReversed()).toBe(false);
    expect(cam.reversedDepth).toBe(false);
    expect(cam.projectionMatrix.equals(stdProjection)).toBe(true);
    expect(setReversedCalls).toEqual([true, false]);
  });
});

describe("clipLimits & drawWithNearLimit for standard vs kilometre-scale scenes (#1516)", () => {
  it("preserves exact near/far on ordinary building scenes", () => {
    const scene = sceneOf(box([24, 0.2, 16]));
    const camera = cameraAt([0, 40, 45]);
    const limits = clipLimits(scene, camera);

    expect(limits.far).toBe(DEFAULT_FAR_M);
    expect(limits.siteScale).toBe(false);
    expect(limits.near).toBe(nearLimit(scene, camera));
  });

  it.each([2_000, 10_000, 25_000])("adapts far plane cleanly for a %i m distant landmark without clipping", (distM) => {
    const nearBuilding = box([20, 10, 20], [0, 5, 0]);
    const distantMassing = box([100, 40, 100], [0, 20, -distM]);
    const scene = sceneOf(nearBuilding, distantMassing);
    const camera = cameraAt([0, 60, 120], [0, 10, -distM], DEFAULT_FAR_M);
    const originalProjection = camera.projectionMatrix.clone();

    let drawnNear = NaN;
    let drawnFar = NaN;
    let distantInClipRange = false;

    drawWithNearLimit(scene, camera, () => {
      drawnNear = camera.near;
      drawnFar = camera.far;
      const projected = new THREE.Vector3(0, 20, -distM).project(camera);
      distantInClipRange = projected.z >= -1 && projected.z <= 1;
    });

    const expectedReach = distM + 120 + 50;
    expect(drawnFar).toBeGreaterThanOrEqual(Math.max(DEFAULT_FAR_M, expectedReach));
    expect(drawnNear).toBeGreaterThan(CLOSEST_NEAR_M);
    expect(distantInClipRange).toBe(true);

    // Camera clip planes and projection matrix are restored cleanly after draw
    expect(camera.near).toBe(CLOSEST_NEAR_M);
    expect(camera.far).toBe(DEFAULT_FAR_M);
    expect(camera.projectionMatrix.equals(originalProjection)).toBe(true);
  });

  it("leaves the building depth range alone for a landmark outside the side planes", () => {
    const camera = cameraAt([0, 0, 0], [0, 0, -1]);
    const building = box([5, 5, 5], [0, 0, -10]);
    const offscreen = box([10, 10, 10], [20_000, 0, -10_000]);
    expect(clipLimits(sceneOf(building, offscreen), camera)).toMatchObject({ far: DEFAULT_FAR_M, siteScale: false });
  });

  it("never inverts the depth range for a distant reference beyond the supported reach", () => {
    const camera = cameraAt([0, 0, 0], [0, 0, -1]);
    const distant = box([5, 5, 5], [0, 0, -1_000_000]);
    const limits = clipLimits(sceneOf(distant), camera);
    expect(limits.far).toBeLessThanOrEqual(MAX_ADAPTIVE_FAR_M);
    expect(limits.near).toBeLessThan(limits.far);
  });

  it("restores both camera.near and camera.far when draw throws", () => {
    const scene = sceneOf(box([50, 50, 50], [0, 0, -12_000]));
    const camera = cameraAt([0, 50, 100], [0, 0, -12_000], DEFAULT_FAR_M);
    const before = camera.projectionMatrix.clone();

    expect(() =>
      drawWithNearLimit(scene, camera, () => {
        expect(camera.far).toBeGreaterThan(12_000);
        throw new Error("boom");
      }),
    ).toThrow("boom");

    expect(camera.near).toBe(CLOSEST_NEAR_M);
    expect(camera.far).toBe(DEFAULT_FAR_M);
    expect(camera.projectionMatrix.equals(before)).toBe(true);
  });

  it("ignores physical sky dome and distant sprites when adapting far plane", () => {
    const sky = box([1, 1, 1]);
    sky.scale.setScalar(450_000);
    sky.userData.isPhysicalSky = true;
    const sprite = new THREE.Sprite();
    sprite.position.set(0, 0, -20_000);
    const building = box([10, 10, 10]);

    const camera = cameraAt([0, 20, 60], [0, 0, 0], DEFAULT_FAR_M);
    const limits = clipLimits(sceneOf(building, sky, sprite), camera);

    expect(limits.far).toBe(DEFAULT_FAR_M);
    expect(limits.siteScale).toBe(false);
  });

  it("extracts frustum planes correctly when camera is already in reversed-Z mode", () => {
    const { renderer } = mockRenderer({ isWebGL2: true, hasClipControl: true });
    const camera = cameraAt([0, 100, 200], [0, 0, -10_000], 25_000);
    applyReversedDepthMode(renderer, [camera], true);

    const nearby = box([10, 10, 10], [0, 95, 100]);
    const farTower = box([80, 120, 80], [0, 60, -10_000]);
    const scene = sceneOf(nearby, farTower);

    const limits = clipLimits(scene, camera);
    expect(limits.near).toBeGreaterThan(5);
    expect(limits.near).toBeLessThan(20);
    expect(limits.far).toBe(25_000);
    expect(limits.siteScale).toBe(true);
    expect(nearLimit(scene, camera)).toBeCloseTo(limits.near, 6);
  });
});

describe("float64 siteVisualContextRadiusM (#1516)", () => {
  it("computes exact float64 site-context extent without display mesh quantization", () => {
    expect(siteVisualContextRadiusM(undefined)).toBe(0);

    const smallContext: SiteVisualContext = {
      surroundingMassing: [
        {
          id: "neighbor-1",
          outline: [
            { x: -30_000, y: -10_000 },
            { x: 30_000, y: 20_000 },
          ],
          heightMm: 14_000,
        },
      ],
    };
    expect(siteVisualContextRadiusM(smallContext)).toBeLessThan(100);
    expect(
      resolveDepthProfile({
        sceneRadiusM: siteVisualContextRadiusM(smallContext),
        supportsReversedDepth: true,
      }).mode,
    ).toBe("standard");

    const kmContext: SiteVisualContext = {
      imageryDrape: {
        uri: "/aerial.png",
        boundsMm: { minX: -5_000_000, minY: -5_000_000, maxX: 5_000_000, maxY: 5_000_000 },
      },
      surroundingMassing: [
        {
          id: "distant-tower",
          outline: [
            { x: 12_000_000, y: 0 },
            { x: 12_050_000, y: 0 },
            { x: 12_050_000, y: 50_000 },
          ],
          heightMm: 100_000,
        },
      ],
    };
    const radiusM = siteVisualContextRadiusM(kmContext);
    expect(radiusM).toBeGreaterThan(12_050);
    expect(radiusM).toBeLessThan(12_051);
    const profile = resolveDepthProfile({ sceneRadiusM: radiusM, supportsReversedDepth: true });
    expect(profile.mode).toBe("site-scale");
    expect(profile.farM).toBeGreaterThan(30_000);
  });
});

describe("site-scale CSM shadow reach & reversed-Z shader hooks (#1516)", () => {
  it("preserves 400 m CSM cap for ordinary models and widens reach cleanly for site-scale models", () => {
    const standard = resolveCsmConfig({
      quality: "high",
      isPerspective: true,
      maxTextures: 16,
      maxFarM: 9999,
    });
    expect(standard.maxFarM).toBe(400);

    const standardDefault = resolveCsmConfig({
      quality: "standard",
      isPerspective: true,
      maxTextures: 16,
    });
    expect(standardDefault.maxFarM).toBe(DEFAULT_CSM_MAX_FAR_M);

    const site2km = resolveCsmConfig({
      quality: "high",
      isPerspective: true,
      maxTextures: 16,
      maxFarM: 120,
      siteScale: true,
      siteRadiusM: 2_000,
    });
    expect(site2km.maxFarM).toBe(1_000);

    const site10km = resolveCsmConfig({
      quality: "high",
      isPerspective: true,
      maxTextures: 16,
      maxFarM: 120,
      siteScale: true,
      siteRadiusM: 10_000,
    });
    expect(site10km.maxFarM).toBe(SITE_SCALE_CSM_MAX_FAR_M);
  });

  it("rebuilds SunCsmController with wider lightFar and lightMargin when entering site-scale mode", () => {
    const created: CSMParameters[] = [];
    const controller = new SunCsmController({
      csmFactory: (params) => {
        created.push(params);
        const light = new THREE.DirectionalLight();
        return {
          lights: [light],
          lightDirection: params.lightDirection ?? new THREE.Vector3(0, -1, 0),
          lightIntensity: params.lightIntensity ?? 1,
          maxFar: params.maxFar ?? 120,
          fade: false,
          camera: params.camera,
          updateFrustums: jest.fn(),
          update: jest.fn(),
          setupMaterial: jest.fn(),
          remove: jest.fn(),
          dispose: jest.fn(),
        } as unknown as CSM;
      },
    });
    const scene = new THREE.Scene();
    const camera = cameraAt([0, 50, 100], [0, 0, 0], 15_000);
    const sunDir = new THREE.Vector3(1, 2, 1);

    expect(
      controller.sync({
        scene,
        camera,
        sunDirection: sunDir,
        sunColorHex: 0xffffff,
        sunIntensity: 2,
        cascades: 3,
        maxFarM: 120,
        shadowMapSize: 1024,
        enabled: true,
        siteScale: false,
      }),
    ).toBe(true);
    expect(created).toHaveLength(1);
    expect(created[0]?.maxFar).toBe(120);
    expect(created[0]?.lightMargin).toBe(120);

    expect(
      controller.sync({
        scene,
        camera,
        sunDirection: sunDir,
        sunColorHex: 0xffffff,
        sunIntensity: 2,
        cascades: 3,
        maxFarM: 1_500,
        shadowMapSize: 1024,
        enabled: true,
        siteScale: true,
      }),
    ).toBe(true);
    expect(created).toHaveLength(2);
    expect(created[1]?.maxFar).toBe(1_500);
    expect(created[1]?.lightFar).toBe(4_500);
    expect(created[1]?.lightMargin).toBe(600);

    controller.dispose();
  });

  it("patches PhysicalSkyController and drawOnFace shaders for USE_REVERSED_DEPTH_BUFFER", () => {
    const skyCtrl = new PhysicalSkyController();
    const sky = (skyCtrl as unknown as { ensureSky(): THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial> }).ensureSky();
    expect(sky.material.vertexShader).toContain("#ifdef USE_REVERSED_DEPTH_BUFFER");
    expect(sky.material.vertexShader).toContain("gl_Position.z = 0.0;");
    expect(sky.material.vertexShader).toContain("gl_Position.z = gl_Position.w;");
    skyCtrl.dispose();

    const lines = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial());
    drawOnFace(lines, new THREE.Plane(new THREE.Vector3(0, 1, 0), 0));
    const shader = { uniforms: {} as Record<string, unknown>, vertexShader: "void main() {\n#include <project_vertex>\n}", fragmentShader: "" };
    lines.material.onBeforeCompile(shader as unknown as THREE.WebGLProgramParametersWithUniforms, {} as THREE.WebGLRenderer);
    expect(shader.vertexShader).toContain("#ifdef USE_REVERSED_DEPTH_BUFFER");
    expect(shader.vertexShader).toContain("gl_Position.z += linePull * gl_Position.w;");
    expect(shader.vertexShader).toContain("gl_Position.z -= linePull * gl_Position.w;");
  });
});

describe("ModelViewer3D site-scale depth profile lifecycle (#1516)", () => {
  it("ignores an obsolete measurement after a distant reference is hidden", async () => {
    const delayed = Promise.withResolvers<THREE.Box3[]>();
    const object = new THREE.Group();
    const reference = { model: { object, getBoxes: () => delayed.promise } };
    const perspective = new THREE.PerspectiveCamera(), orthoView = new THREE.OrthographicCamera();
    const viewer = Object.assign(Object.create(ModelViewer3D.prototype) as object, {
      perspective, orthoView, nativeRoot: new THREE.Group(), mode: "plan", controls: {},
      references: new Map([["site", reference]]), referencesBoxCache: null,
    }) as unknown as { referencesBoxCache: Promise<THREE.Box3> | null; refreshOrbitFallback(): Promise<void> };
    const original = viewer.refreshOrbitFallback();
    object.visible = false;
    viewer.referencesBoxCache = null;
    await viewer.refreshOrbitFallback();
    delayed.resolve([new THREE.Box3(new THREE.Vector3(0, 0, 0), new THREE.Vector3(8_000, 1, 1))]);
    await original;
    expect([perspective.far, orthoView.far]).toEqual([DEFAULT_FAR_M, 5000]);
  });

  it("keeps standard building untouched, activates reversed-Z for km-scale sites, and restores on shrink", () => {
    const { renderer, setReversedCalls } = mockRenderer({ isWebGL2: true, hasClipControl: true });
    const perspective = new THREE.PerspectiveCamera(45, 1.5, CLOSEST_NEAR_M, DEFAULT_FAR_M);
    const ortho = new THREE.OrthographicCamera(-50, 50, 50, -50, -1000, 1000);
    const orthoView = new THREE.OrthographicCamera(-50, 50, 50, -50, -5000, 5000);
    const disposeShadowMap = jest.fn();
    const sunLight = { shadow: { map: { dispose: disposeShadowMap } } };
    const invalidateShadows = jest.fn();
    const syncRealisticPipeline = jest.fn();

    const viewer = Object.assign(Object.create(ModelViewer3D.prototype) as object, {
      renderer,
      perspective,
      ortho,
      orthoView,
      sunLight,
      mode: "3d",
      visualStyle: "realistic",
      depthProfile: {
        mode: "standard",
        reversedDepth: false,
        floatDepthTexture: false,
        farM: DEFAULT_FAR_M,
        sceneRadiusM: 0,
      },
      nativeExtentRadiusM: 80,
      siteContextExtentRadiusM: 120,
      referenceExtentRadiusM: 0,
      renderDirty: false,
      invalidateShadows,
      syncRealisticPipeline,
    }) as unknown as {
      nativeExtentRadiusM: number;
      siteContextExtentRadiusM: number;
      syncDepthProfile(): void;
      getDepthProfile: ModelViewer3D["getDepthProfile"];
    };

    // 1. Ordinary building model: stays standard, zero reversed-Z calls, zero shadow map disposal
    viewer.syncDepthProfile();
    expect(viewer.getDepthProfile().mode).toBe("standard");
    expect(viewer.getDepthProfile().reversedDepth).toBe(false);
    expect(perspective.far).toBe(DEFAULT_FAR_M);
    expect(orthoView.far).toBe(5000);
    expect(setReversedCalls).toEqual([]);
    expect(disposeShadowMap).not.toHaveBeenCalled();

    // 2. Add 10 km site context: switches to site-scale + reversed-Z + expands far planes + refreshes CSM/shadows
    viewer.siteContextExtentRadiusM = 10_000;
    viewer.syncDepthProfile();
    expect(viewer.getDepthProfile().mode).toBe("site-scale");
    expect(viewer.getDepthProfile().reversedDepth).toBe(true);
    expect(viewer.getDepthProfile().floatDepthTexture).toBe(true);
    expect(perspective.far).toBeGreaterThanOrEqual(25_000);
    expect(orthoView.far).toBe(perspective.far);
    expect(orthoView.near).toBe(-perspective.far);
    expect(perspective.reversedDepth).toBe(true);
    expect(setReversedCalls).toEqual([true]);
    expect(disposeShadowMap).toHaveBeenCalledTimes(1);
    expect(invalidateShadows).toHaveBeenCalledTimes(1);
    expect(syncRealisticPipeline).toHaveBeenCalledTimes(1);

    // 3. Remove distant site context: smoothly returns to standard building profile
    viewer.siteContextExtentRadiusM = 50;
    viewer.syncDepthProfile();
    expect(viewer.getDepthProfile().mode).toBe("standard");
    expect(viewer.getDepthProfile().reversedDepth).toBe(false);
    expect(perspective.far).toBe(DEFAULT_FAR_M);
    expect(orthoView.far).toBe(5000);
    expect(perspective.reversedDepth).toBe(false);
    expect(setReversedCalls).toEqual([true, false]);
    expect(syncRealisticPipeline).toHaveBeenCalledTimes(2);
  });
});
