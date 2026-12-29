/**
 * @jest-environment jsdom
 *
 * A realistic view that is left for another style and drawn realistic again
 * has its sky back. Leaving hid the sky for good, so the second time the
 * background was flat grey. One opened from a plan has its sky too: its style
 * is set while the plan still shows. Haze that lies low leaves the sky above it.
 */
import * as THREE from "three";
import * as realistic from "../src/realistic-pipeline";
import { SCENE_LIGHTING_PRESETS } from "../src/scene-lighting";
import { ModelViewer3D } from "../src/viewer";
import { moodLight } from "../src/walk-light";

type Driven = { visualStyle: string; syncRealisticPipeline(): void };

const bakesNothing = () => ({ fromScene: () => new THREE.WebGLRenderTarget(1, 1), dispose() {} });

function realisticViewer(scene: THREE.Scene) {
  class PhysicalSkyController extends realistic.PhysicalSkyController {
    constructor() {
      super({ pmremFactory: bakesNothing });
    }
  }
  return Object.assign(Object.create(ModelViewer3D.prototype) as Driven, {
    mode: "3d",
    visualStyle: "realistic",
    disposed: false,
    atmosphere: {},
    shadowsEnabled: false,
    renderer: {},
    scene,
    realisticStyle: null,
    customRenderBackendId: null,
    progressiveStudioOn: false,
    activeBackend: { resetAccumulation() {}, dispose() {} },
    activeBackendId: "viewer.realistic",
    physicalSky: null,
    sunCsm: null,
    realisticModulePromise: Promise.resolve({ ...realistic, PhysicalSkyController }),
  });
}

const settled = () => new Promise((done) => setTimeout(done, 0));

it("shows the sky each time a view is drawn realistic, and hides it in between", async () => {
  const scene = new THREE.Scene();
  const viewer = realisticViewer(scene);
  const skies = () => scene.children.filter((child) => child.userData.isPhysicalSky === true).map((sky) => sky.visible);

  viewer.syncRealisticPipeline();
  await settled();
  expect(skies()).toEqual([true]);

  viewer.visualStyle = "shaded_edges";
  viewer.syncRealisticPipeline();
  expect(skies()).toEqual([false]);

  viewer.visualStyle = "realistic";
  viewer.syncRealisticPipeline();
  await settled();
  expect(skies()).toEqual([true]);
});

it("shows the sky when a view whose style came while a plan showed turns 3D", async () => {
  const scene = new THREE.Scene();
  const nothing = () => undefined;
  const controls = { getTarget: nothing, dispose: nothing, setLookAt: nothing, setTarget: nothing, mouseButtons: {}, touches: {} };
  const viewer = Object.assign(realisticViewer(scene), {
    mode: "plan", controls, makeControls: () => controls, perspective: new THREE.PerspectiveCamera(), ortho: new THREE.OrthographicCamera(), last3dTarget: new THREE.Vector3(),
    palette: {}, references: new Map(), fragments: { update: nothing, models: { materials: { list: new Map() } } }, nativeRoot: new THREE.Group(), travelGhostRoot: new THREE.Group(), pointerClaims: new Set(),
    sync3dLayerVisibility: nothing, setSunCastShadow: nothing, setPlanCategoriesVisible: nothing, carryControlState: nothing, refreshOrbitFallback: nothing, applyClipping: nothing, placeMarkers: nothing,
    markPlanFootprintsStale: nothing, drawHighlight: nothing, drawOverlay: nothing, drawPlanSymbols: nothing, drawCadUnderlays: nothing, invalidateShadows: nothing,
  }) as unknown as Driven & { setMode(mode: "plan" | "3d"): void };
  const skies = () => scene.children.filter((child) => child.userData.isPhysicalSky === true && child.visible).length;

  viewer.syncRealisticPipeline();
  await settled();
  expect(skies()).toBe(0);

  viewer.setMode("3d");
  await settled();
  expect(skies()).toBe(1);
});

it("keeps the sky over haze that lies low, and only then", () => {
  const scene = new THREE.Scene();
  const controller = new realistic.PhysicalSkyController({ pmremFactory: bakesNothing });
  const sky = () => scene.children.find((child) => child.userData.isPhysicalSky === true) as THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  const look = (fog?: { visibilityMm: number; color: string; sky?: boolean }) => {
    controller.sync({} as THREE.WebGLRenderer, scene, moodLight(SCENE_LIGHTING_PRESETS.afternoon, fog ? { fog } : {}), { id: "test", label: "Test" } as never);
    const { hazeDensity, hazeColor } = sky().material.uniforms;
    return { shown: sky().visible, density: hazeDensity?.value as number, color: (hazeColor?.value as THREE.Color).getHex() };
  };
  expect(look()).toMatchObject({ shown: true, density: 0 });
  expect(look({ visibilityMm: 270_000, color: "#d2d6da" })).toMatchObject({ shown: false, density: 0 });
  const hazy = look({ visibilityMm: 270_000, color: "#d2d6da", sky: true });
  expect(hazy).toMatchObject({ shown: true, color: 0xd2d6da });
  // As thick as the fog that fades what stands in it: 2% of a thing shows at the distance the view says.
  expect(Math.exp(-((hazy.density * 270) ** 2))).toBeCloseTo(0.02, 5);
  expect(sky().material.fragmentShader).toContain("mix( hazeColor, texColor");
  expect(look()).toMatchObject({ shown: true, density: 0 });
  controller.dispose();
});

it.each([["at the scene's origin", 0, 0], ["900 m from it", 0, -900], ["ten kilometres from it", 8000, 6000]])("has sky all round someone %s", (_where, x, z) => {
  const scene = new THREE.Scene();
  const controller = new realistic.PhysicalSkyController({ pmremFactory: bakesNothing });
  controller.sync({} as THREE.WebGLRenderer, scene, SCENE_LIGHTING_PRESETS.afternoon, { id: "test", label: "Test" } as never);
  const sky = scene.children.find((child) => child.userData.isPhysicalSky === true) as THREE.Mesh;
  const eye = new THREE.PerspectiveCamera();
  eye.position.set(x, 1.7, z);
  // Two frames, as a renderer draws them: where things are, then each thing's own word before it is drawn.
  for (let frame = 0; frame < 2; frame++) {
    eye.updateMatrixWorld();
    scene.updateMatrixWorld();
    sky.onBeforeRender({} as THREE.WebGLRenderer, scene, eye, sky.geometry, sky.material as THREE.Material, new THREE.Group());
  }
  const look = new THREE.Raycaster();
  const ways = [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0], [1, 0.2, -1]] as const;
  expect(ways.filter((way) => {
    look.set(eye.position, new THREE.Vector3(...way).normalize());
    return look.intersectObject(sky).length === 0;
  })).toEqual([]);
  controller.dispose();
});

it("prepares only the latest realistic view when Walk exits and re-enters before shaders load", async () => {
  const viewer = realisticViewer(new THREE.Scene());
  const sync = jest.spyOn(realistic.PhysicalSkyController.prototype, "sync");
  try {
    viewer.syncRealisticPipeline();
    viewer.visualStyle = "shaded_edges";
    viewer.syncRealisticPipeline();
    viewer.visualStyle = "realistic";
    viewer.syncRealisticPipeline();
    await settled();
    expect(sync).toHaveBeenCalledTimes(1);
  } finally {
    sync.mockRestore();
  }
});
