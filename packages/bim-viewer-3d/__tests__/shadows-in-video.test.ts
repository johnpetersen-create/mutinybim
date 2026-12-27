/**
 * @jest-environment jsdom
 *
 * Stills and videos are lit like the frames on screen: the lamps and the sun's
 * shadows come to the camera before each picture. Shadow maps are drawn only
 * when asked, and these two never asked.
 */
import * as THREE from "three";
import { asElementId } from "@permitzip/bim-kernel";
import type { FlythroughHost } from "../src/camera-path";
import type { Solid } from "../src/native-geometry";
import { DEFAULT_REALISTIC_RENDER_STYLE } from "../src/render-style-point";
import { SolidBatch } from "../src/solid-batch";
import { ModelViewer3D } from "../src/viewer";

type Films = { withFlythroughHost(record: (host: FlythroughHost) => Promise<void>): Promise<void> };

it("draws the sun's shadows again for a frame of a video, once the camera has left what they cover", async () => {
  let left = true;
  const shadowMap = { needsUpdate: false };
  const aimedFrom: THREE.Camera[] = [];
  const camera = new THREE.PerspectiveCamera(45, 1, 0.15, 3000);
  camera.position.z = 60;
  const scene = new THREE.Scene().add(new THREE.Mesh(new THREE.BoxGeometry()));
  const nearAtDraw: number[] = [];
  const asked: boolean[] = [];
  const viewer = Object.assign(Object.create(ModelViewer3D.prototype) as Films, {
    mode: "3d",
    bareBatches: [],
    visualStyle: "realistic",
    realisticStyle: DEFAULT_REALISTIC_RENDER_STYLE,
    atmosphere: {},
    scene,
    perspective: camera,
    camera: () => camera,
    size: () => ({ width: 1, height: 1 }),
    setAtmosphere: () => {},
    resolveEffectiveRealisticStyle: () => DEFAULT_REALISTIC_RENDER_STYLE,
    controls: { getTarget: (out: THREE.Vector3) => out },
    lightFocusScratch: new THREE.Vector3(),
    renderer: { shadowMap, getSize: (out: THREE.Vector2) => out, getPixelRatio: () => 1, setSize: () => {} },
    activeBackend: {
      render: () => {
        nearAtDraw.push(camera.near);
        asked.push(shadowMap.needsUpdate);
        return true;
      },
      resize: () => {},
    },
    lightingController: { updateCameraFocus: (cam: THREE.Camera) => { aimedFrom.push(cam); return false; }, invalidateShadows: () => {} },
    sunCsm: { isActive: () => true, update: () => left, invalidate: () => {} },
    nativeEntries: [],
  });
  await viewer.withFlythroughHost(async (host) => {
    for (left of [true, false]) {
      shadowMap.needsUpdate = false;
      host.renderFrame();
      expect(camera.near).toBe(0.15);
    }
  });
  // The front of the box is 59.5 m away. Only the draw uses the raised near limit.
  expect(nearAtDraw).toEqual([59.5 / 8, 59.5 / 8]);
  expect(asked).toEqual([true, false]);
  expect(aimedFrom).toEqual([camera, camera]);
});

it("has solids drawn many at a time cast and take shadows in a realistic picture or a walk, and not in a plain 3D view", () => {
  const drawn = (group: Solid["group"], shape: Solid["shape"] = "box") => {
    const solid: Solid = { shape, group, elementId: asElementId(group), version: 1, center: [0, 0, 0], size: [1, 1, 1], yaw: 0, pitch: 0 };
    return new SolidBatch([{ solid, shape: new THREE.BoxGeometry(), matrix: new THREE.Matrix4() }], new THREE.MeshStandardMaterial(), new THREE.LineBasicMaterial());
  };
  const paving = drawn("slab"), glass = drawn("glazing"), shaped = drawn("equipment", "mesh");
  shaped.castShadow = shaped.receiveShadow = true;
  const shadowMap = { needsUpdate: false };
  const viewer = Object.assign(Object.create(ModelViewer3D.prototype) as { aimLights(cam: THREE.Camera, realistic: boolean): void; gameWalkOn: boolean }, {
    mode: "3d",
    gameWalkOn: false,
    batchesShaded: false,
    nativeEntries: [paving, glass, shaped].map((object) => ({ object, solids: object.solids })),
    controls: { getTarget: (out: THREE.Vector3) => out },
    lightFocusScratch: new THREE.Vector3(),
    renderer: { shadowMap },
    lightingController: { updateCameraFocus: () => false, invalidateShadows: () => {} },
  });
  const camera = new THREE.PerspectiveCamera();
  const seen = (realistic: boolean) => {
    shadowMap.needsUpdate = false;
    viewer.aimLights(camera, realistic);
    // Shaped pieces always did.
    expect([shaped.castShadow, shaped.receiveShadow]).toEqual([true, true]);
    // Nothing changes in a plain 3D view, so there the thin ones stay in too.
    const shaded = realistic || viewer.gameWalkOn;
    expect([paving.leaveOutThin, shaped.leaveOutThin]).toEqual([shaded, shaded]);
    return [paving.castShadow, paving.receiveShadow, glass.castShadow, glass.receiveShadow, shadowMap.needsUpdate];
  };
  expect(seen(false)).toEqual([false, false, false, false, false]);
  expect(seen(true)).toEqual([true, true, false, true, true]);
  expect(seen(true)).toEqual([true, true, false, true, false]);
  expect(seen(false)).toEqual([false, false, false, false, true]);
  viewer.gameWalkOn = true;
  expect(seen(false)).toEqual([true, true, false, true, true]);
});
