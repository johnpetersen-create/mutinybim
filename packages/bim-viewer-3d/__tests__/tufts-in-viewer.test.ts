/**
 * @jest-environment jsdom
 *
 * What the viewer does with bodies that leaves cover: when it looks for them,
 * when it lets them go, and that walking, pointing and cutting still meet the
 * body itself.
 */
import * as THREE from "three";
import { asElementId } from "@permitzip/bim-kernel";
import { CropCaps } from "../src/crop-caps";
import { GameWalkController } from "../src/game-walk";
import type { Solid } from "../src/native-geometry";
import { TuftField, TuftMaterial, coverWith } from "../src/tufts";
import { ModelViewer3D } from "../src/viewer";

const noop = () => undefined;
const leafy = new THREE.MeshStandardMaterial({ color: 0x335522 }), plain = new THREE.MeshStandardMaterial();
coverWith(leafy, { material: new TuftMaterial({ map: new THREE.Texture(), color: new THREE.Color(1, 1, 1), roughness: 0.8 }), width: 0.4, height: 0.4 });

function fixture(worn: readonly THREE.MeshStandardMaterial[] = [leafy, plain]) {
  const hedge = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), leafy), chair = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), plain);
  hedge.position.set(0, 1, -5);
  chair.position.set(6, 0.5, 0);
  hedge.userData.elementId = "hedge";
  const nativeRoot = new THREE.Group().add(hedge, chair), empty = () => new THREE.Group();
  const view = Object.create(ModelViewer3D.prototype) as ModelViewer3D;
  const asked = { invalidateShadows: jest.fn(), expect: jest.fn() }, tufts = new TuftField(noop);
  Object.assign(view, {
    mode: "3d", visualStyle: "realistic", nativeRoot, visualAssetRoot: empty(), siteContextRenderer: { group: empty() }, positionPreviewRoot: empty(), referenceRoot: empty(), tufts, tuftsDue: true,
    materials: new Map(worn.map((material, i) => [String(i), { group: "generic", material }])), toneMaterials: new Map(), focusSavedMaterials: new Map(), focusIsolation: null,
    palette: { edge: new THREE.LineBasicMaterial() }, shadersAhead: { expect: asked.expect }, invalidateShadows: asked.invalidateShadows, patchSceneMaterialsForCsm: noop, activeBackend: null,
    syncCropCaps: noop, setGroupSelection: noop,
  });
  const own = view as unknown as { tuftsDue: boolean; mode: string; visualStyle: string; dressTufts(cam: THREE.Camera): void; sync3dLayerVisibility(): void };
  const camera = new THREE.PerspectiveCamera();
  return { view, own, hedge, chair, nativeRoot, tufts, asked, draw: () => { own.dressTufts(camera); }, edit: () => { own.tuftsDue = true; own.dressTufts(camera); } };
}
const covered = (tufts: TuftField) => tufts.group.children.length > 0;

test("the scene isn't searched while nothing in it grows leaves", () => {
  const bare = fixture([plain]), looked = jest.spyOn(bare.nativeRoot, "traverseVisible");
  bare.edit();
  expect(looked).not.toHaveBeenCalled();
  const shaded = fixture();
  shaded.own.visualStyle = "shaded";
  const seen = jest.spyOn(shaded.nativeRoot, "traverseVisible");
  shaded.edit();
  expect(seen).not.toHaveBeenCalled();
});

test("an edit to something else draws no shadows again for the leaves and expects no shaders", () => {
  const { chair, tufts, asked, edit } = fixture();
  edit();
  expect(covered(tufts)).toBe(true);
  expect([asked.expect.mock.calls.length, asked.invalidateShadows.mock.calls.length]).toEqual([1, 1]);
  chair.position.x = 7;
  edit();
  expect([asked.expect.mock.calls.length, asked.invalidateShadows.mock.calls.length]).toEqual([1, 1]);
});

test("fading everything else, a plan and another style show the body in its own material, and coming back covers it", () => {
  const { view, own, hedge, tufts, draw } = fixture();
  draw();
  expect(hedge.material).not.toBe(leafy);
  view.setFocusIsolation(new Set(["chair"]));
  draw();
  expect([hedge.material, leafy.opacity, covered(tufts)]).toEqual([leafy, 0.14, false]);
  view.setFocusIsolation(null);
  draw();
  expect([hedge.material === leafy, leafy.opacity, covered(tufts)]).toEqual([false, 1, true]);
  for (const [name, other, back] of [["mode", "plan", "3d"], ["visualStyle", "shaded", "realistic"]] as const) {
    own[name] = other;
    own.sync3dLayerVisibility();
    draw();
    expect([hedge.material, covered(tufts)]).toEqual([leafy, false]);
    own[name] = back;
    own.sync3dLayerVisibility();
    draw();
    expect([hedge.material === leafy, covered(tufts)]).toEqual([false, true]);
  }
});

test("a walker and what they point at meet the body, covered or not, and never the leaves", () => {
  const { nativeRoot, tufts, draw } = fixture(), floor = new THREE.Mesh(new THREE.BoxGeometry(40, 0.2, 40), plain);
  floor.position.y = -0.1;
  nativeRoot.add(floor);
  nativeRoot.updateMatrixWorld(true);
  const walked = () => {
    const camera = new THREE.PerspectiveCamera(), walk = new GameWalkController();
    camera.position.set(0, 1.65, 0);
    walk.start(camera, null, () => [nativeRoot]);
    try {
      const hit = walk.firstHit(new THREE.Vector3(0, 0, -1), 20);
      window.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyW" }));
      for (let i = 0; i < 300; i++) walk.step(1 / 60);
      return [hit?.distance.toFixed(4), camera.position.z.toFixed(4)];
    } finally {
      window.dispatchEvent(new KeyboardEvent("keyup", { code: "KeyW" }));
      walk.stop();
    }
  };
  const bare = walked();
  draw();
  expect(covered(tufts)).toBe(true);
  expect(walked()).toEqual(bare);
  // The hedge's face is 4 m ahead.
  expect(bare[0]).toBe("4.0000");
  expect(Number(bare[1])).toBeGreaterThan(-4);
  expect(Number(bare[1])).toBeLessThan(-3);
});

test("a crop box closes no leaves with a flat face, whether they were drawn yet or not", () => {
  const { hedge, chair, draw } = fixture();
  const solid = (id: string, mesh: THREE.Mesh, size: number): Solid => ({ elementId: asElementId(id), version: 1, shape: "box", group: "equipment", center: [mesh.position.x, mesh.position.y, mesh.position.z], size: [size, size, size], yaw: 0 });
  const caps = new CropCaps([{ object: hedge, solids: [solid("hedge", hedge, 2)] }, { object: chair, solids: [solid("chair", chair, 1)] }]);
  const planes = [new THREE.Plane(new THREE.Vector3(0, -1, 0), 0.6), ...[[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0]].map(([x, y, z]) => new THREE.Plane(new THREE.Vector3(x, y, z), 50))];
  const worn = () => { caps.update(planes); return caps.root.children.map((cap) => (cap as THREE.Mesh).material); };
  expect(worn()).toEqual([plain]);
  draw();
  expect(worn()).toEqual([plain]);
});
