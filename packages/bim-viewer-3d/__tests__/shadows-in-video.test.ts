/**
 * @jest-environment jsdom
 *
 * Stills and videos are lit like the frames on screen: the lamps and the sun's
 * shadows come to the camera before each picture. Shadow maps are drawn only
 * when asked, and these two never asked.
 */
import * as THREE from "three";
import type { FlythroughHost } from "../src/camera-path";
import { DEFAULT_REALISTIC_RENDER_STYLE } from "../src/render-style-point";
import { ModelViewer3D } from "../src/viewer";

type Films = { withFlythroughHost(record: (host: FlythroughHost) => Promise<void>): Promise<void> };

it("draws the sun's shadows again for a frame of a video, once the camera has left what they cover", async () => {
  let left = true;
  const shadowMap = { needsUpdate: false };
  const aimedFrom: THREE.Camera[] = [];
  const camera = new THREE.PerspectiveCamera();
  const viewer = Object.assign(Object.create(ModelViewer3D.prototype) as Films, {
    mode: "3d",
    visualStyle: "realistic",
    realisticStyle: DEFAULT_REALISTIC_RENDER_STYLE,
    atmosphere: {},
    perspective: camera,
    camera: () => camera,
    size: () => ({ width: 1, height: 1 }),
    setAtmosphere: () => {},
    resolveEffectiveRealisticStyle: () => DEFAULT_REALISTIC_RENDER_STYLE,
    controls: { getTarget: (out: THREE.Vector3) => out },
    lightFocusScratch: new THREE.Vector3(),
    renderer: { shadowMap, getSize: (out: THREE.Vector2) => out, getPixelRatio: () => 1, setSize: () => {} },
    activeBackend: { render: () => true, resize: () => {} },
    lightingController: { updateCameraFocus: (cam: THREE.Camera) => { aimedFrom.push(cam); return false; }, invalidateShadows: () => {} },
    sunCsm: { isActive: () => true, update: () => left, invalidate: () => {} },
    nativeEntries: [],
  });
  const asked: boolean[] = [];
  await viewer.withFlythroughHost(async (host) => {
    for (left of [true, false]) {
      shadowMap.needsUpdate = false;
      host.renderFrame();
      asked.push(shadowMap.needsUpdate);
    }
  });
  expect(asked).toEqual([true, false]);
  expect(aimedFrom).toEqual([camera, camera]);
});

it("has solids drawn many at a time cast and take shadows in a realistic picture or a walk, and not in a plain 3D view", () => {
  const box = () => new THREE.InstancedMesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial(), 2);
  const paving = box(), glass = box();
  const shadowMap = { needsUpdate: false };
  const viewer = Object.assign(Object.create(ModelViewer3D.prototype) as { aimLights(cam: THREE.Camera, realistic: boolean): void; gameWalkOn: boolean }, {
    mode: "3d",
    gameWalkOn: false,
    instancesShaded: false,
    nativeEntries: [{ object: paving, solids: [{ group: "slab" }] }, { object: glass, solids: [{ group: "glazing" }] }],
    controls: { getTarget: (out: THREE.Vector3) => out },
    lightFocusScratch: new THREE.Vector3(),
    renderer: { shadowMap },
    lightingController: { updateCameraFocus: () => false, invalidateShadows: () => {} },
  });
  const camera = new THREE.PerspectiveCamera();
  const seen = (realistic: boolean) => {
    shadowMap.needsUpdate = false;
    viewer.aimLights(camera, realistic);
    return [paving.castShadow, paving.receiveShadow, glass.castShadow, glass.receiveShadow, shadowMap.needsUpdate];
  };
  expect(seen(false)).toEqual([false, false, false, false, false]);
  expect(seen(true)).toEqual([true, true, false, true, true]);
  expect(seen(true)).toEqual([true, true, false, true, false]);
  expect(seen(false)).toEqual([false, false, false, false, true]);
  viewer.gameWalkOn = true;
  expect(seen(false)).toEqual([true, true, false, true, true]);
});
