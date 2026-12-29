/**
 * @jest-environment node
 *
 * A realistic walk keeps up on a sharp screen, and the sun's shadows go with
 * the people and machines that move in it.
 */
import * as THREE from "three";
import { SunCsmController } from "../src/csm-shadows";
import { GameWalkController } from "../src/game-walk";
import { bufferRatio, ShadowPace, walkPixelRatio } from "../src/walk-frame";
import { WalkSign } from "../src/walk-sign";
import { WalkTogether } from "../src/walk-together";

it("draws a walk with no more pixels than a 1080p screen has, and never more than the screen's own", () => {
  expect(walkPixelRatio(1, 1280, 720)).toBe(1);
  expect(walkPixelRatio(1, 1920, 1080)).toBe(1);
  const retina = walkPixelRatio(2, 1440, 844);
  expect(retina).toBeGreaterThan(1.25);
  expect(1440 * 844 * retina ** 2).toBeCloseTo(1920 * 1080, 0);
  expect(walkPixelRatio(2, 0, 0)).toBe(2);
});

it("keeps each detail step distinct even when the walk already caps a 4K screen at half resolution", () => {
  const base = walkPixelRatio(2, 3840, 2160);
  expect(base).toBe(0.5);
  expect(bufferRatio(base * 0.5, 3840, 2160, true)).toBe(0.25);
  expect(bufferRatio(base * 0.5, 3840, 2160, false)).toBe(0.5);
  expect(bufferRatio(base * 0.5, 2, 128, true)).toBe(0.5);
});

it("draws the near shadows every other frame while things move, the far ones less often, and every one once they stop", () => {
  const pace = new ShadowPace();
  const second = (moved: boolean) => Array.from({ length: 60 }, () => pace.step(1 / 60, moved)).filter((maps) => maps > 0);
  expect(second(false)).toEqual([]);
  const moving = second(true);
  expect(moving).toHaveLength(30);
  expect(moving.filter((maps) => maps === Infinity).length).toBeLessThan(10);
  pace.step(1, true);
  const after = second(false);
  expect(after.at(-1)).toBe(Infinity);
  expect(second(false)).toEqual([]);
});

it("draws again only the shadow maps asked for, the nearest first and finest", () => {
  const camera = new THREE.PerspectiveCamera(75, 16 / 9, 0.05, 2000);
  const scene = new THREE.Scene(), sun = new SunCsmController();
  sun.sync({ scene, camera, sunDirection: new THREE.Vector3(1, 2, 0.5), sunColorHex: 0xffffff, sunIntensity: 2, cascades: 3, maxFarM: 120, shadowMapSize: 1024, enabled: true });
  const cascades = scene.children.filter((o): o is THREE.DirectionalLight => o instanceof THREE.DirectionalLight);
  expect(cascades.map(({ shadow }) => shadow.mapSize.x)).toEqual([2048, 1024, 1024]);
  const drawn = () => { sun.update(); return cascades.map(({ shadow }) => { const due = shadow.needsUpdate; shadow.needsUpdate = false; return due; }); };
  expect(drawn()).toEqual([true, true, true]);
  sun.refresh(2);
  expect(drawn()).toEqual([true, true, false]);
  sun.refresh(Infinity);
  expect(drawn()).toEqual([true, true, true]);
  sun.dispose();
});

it("has people near the eye cast a shadow that goes with them, lit by the model's sun, and none where no sun follows", () => {
  const camera = new THREE.PerspectiveCamera(), walk = new GameWalkController();
  const share = new WalkTogether(new THREE.Scene(), jest.fn(), jest.fn());
  const pose = { x: 5, y: 0, z: 0, yaw: 0, pitch: 0, eyeHeight: 1.65 };
  share.receive("near", { id: "a", name: "Avery", pose }, 0);
  share.receive("far", { id: "b", name: "Sam", pose: { ...pose, x: 90 } }, 0);
  const casting = () => share.group.children.map((body) => { let on = 0; body.traverse((o) => { if (o instanceof THREE.Mesh && o.castShadow) on++; }); return on > 0; });
  const lit = new Set<THREE.Material>();
  const eye = new THREE.Vector3();
  expect(share.castNear(eye, (material) => lit.add(material))).toBe(true);
  expect(casting()).toEqual([true, false]);
  // The two finishes everyone in the default dress shares, wherever they stand.
  expect(lit.size).toBe(2);
  expect(share.castNear(eye, () => {})).toBe(false);
  share.receive("near", { id: "a", name: "Avery", pose: { ...pose, x: 6 } }, 10);
  share.step(walk, camera, 0.1, 20);
  expect(share.castNear(eye, () => {})).toBe(true);
  expect(share.castNear(eye, null)).toBe(true);
  expect(casting()).toEqual([false, false]);
  expect(share.castNear(eye, null)).toBe(false);
  share.dispose();
});

it("keeps names and signs clear of the fog, and a name readable from across a site", () => {
  const ctx = new Proxy({}, { get: (_, key) => (key === "measureText" ? () => ({ width: 60 }) : () => {}), set: () => true });
  const canvas = { width: 0, height: 0, getContext: () => ctx };
  Object.assign(globalThis, { document: { createElement: () => canvas } });
  try {
    const share = new WalkTogether(new THREE.Scene(), jest.fn(), jest.fn());
    share.receive("far", { id: "b", name: "Sam", pose: { x: 60, y: 0, z: 0, yaw: 0, pitch: 0, eyeHeight: 1.65 } }, 0);
    const camera = new THREE.PerspectiveCamera();
    share.step(new GameWalkController(), camera, 0.1, 10);
    const sprites = (root: THREE.Object3D) => { const out: THREE.Sprite[] = []; root.traverse((o) => { if (o instanceof THREE.Sprite) out.push(o); }); return out; };
    const [tag] = sprites(share.group), [sign] = sprites(new WalkSign("Look here", 1).root);
    expect([tag?.material.fog, sign?.material.fog]).toEqual([false, false]);
    // As large on screen as from ten metres off.
    expect((tag?.scale.y ?? 0) / 60).toBeCloseTo(0.32 / 10, 3);
    share.dispose();
  } finally {
    Reflect.deleteProperty(globalThis, "document");
  }
});

it.each(["disconnect", "timeout"])("invalidates a departed shadow exactly once on %s", (reason) => {
  const share = new WalkTogether(new THREE.Scene(), jest.fn(), jest.fn());
  const pose = { x: 5, y: 0, z: 0, yaw: 0, pitch: 0, eyeHeight: 1.65 };
  const stale = () => share.castNear(new THREE.Vector3(), () => {});
  share.receive("near", { id: "a", name: "Avery", pose }, 0);
  share.receive("far", { id: "b", name: "Sam", pose: { ...pose, x: 90 } }, 0);
  expect(stale()).toBe(true);
  expect(stale()).toBe(false);
  share.receive("far", null);
  expect(stale()).toBe(false);
  if (reason === "disconnect") share.receive("near", null);
  else share.step(new GameWalkController(), new THREE.PerspectiveCamera(), 0.1, 60_000);
  expect(share.people()).toHaveLength(0);
  expect(stale()).toBe(true);
  expect(stale()).toBe(false);
  share.dispose();
});

it("refreshes a stationary person's shadow when the camera hides and reveals them", () => {
  const camera = new THREE.PerspectiveCamera(), walk = new GameWalkController();
  const share = new WalkTogether(new THREE.Scene(), jest.fn(), jest.fn());
  const pose = { x: 5, y: 0, z: 0, yaw: 0, pitch: 0, eyeHeight: 1.65 };
  share.receive("near", { id: "a", name: "Avery", pose }, 0);
  const stale = () => share.castNear(camera.position, () => {});
  expect(stale()).toBe(true);
  camera.position.set(5, 1.65, 0);
  share.step(walk, camera, 0.1, 10);
  expect(share.group.children[0]?.visible).toBe(false);
  expect(stale()).toBe(true);
  expect(stale()).toBe(false);
  camera.position.set(0, 1.65, 0);
  share.step(walk, camera, 0.1, 20);
  expect(share.group.children[0]?.visible).toBe(true);
  expect(stale()).toBe(true);
  expect(stale()).toBe(false);
  share.dispose();
});
