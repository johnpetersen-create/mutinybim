/**
 * @jest-environment jsdom
 *
 * A realistic view that is left for another style and drawn realistic again
 * has its sky back. Leaving hid the sky for good, so the second time the
 * background was flat grey.
 */
import * as THREE from "three";
import * as realistic from "../src/realistic-pipeline";
import { ModelViewer3D } from "../src/viewer";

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
