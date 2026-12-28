/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import * as THREE from "three";
import { exampleFoldingLeaves } from "@permitzip/bim-kernel";
import { SunCsmController } from "../src/csm-shadows";
import { GameWalkController } from "../src/game-walk";
import { Wardrobe } from "../src/walk-avatars";
import { WalkTogether, type Walker } from "../src/walk-together";

const peer = (id: string, x = 0, eyeHeight = 1.65): Walker => ({
  id, name: id, pose: { x, y: 0, z: -8, yaw: 1.2, pitch: -0.35, eyeHeight, stance: eyeHeight === 1.15 ? "air" : "crouch" },
});

function room(wardrobe?: Wardrobe) {
  const camera = new THREE.PerspectiveCamera(60, 2, 0.01, 100);
  camera.position.y = 1;
  const scene = new THREE.Scene();
  const walk = new WalkTogether(scene, jest.fn(), jest.fn(), undefined, undefined, wardrobe);
  const controller = new GameWalkController();
  // Exercise Three's render-list culling path without a WebGL context.
  const draws = () => {
    scene.updateMatrixWorld(true);
    camera.updateMatrixWorld();
    const view = new THREE.Frustum().setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    const instances: THREE.InstancedMesh[] = [];
    scene.traverseVisible((object) => {
      if (!object.layers.test(camera.layers) || !(object instanceof THREE.Mesh) || !object.intersectsFrustum(view)) return;
      if (object instanceof THREE.InstancedMesh) instances.push(object);
      else if (object.material instanceof THREE.MeshStandardMaterial) throw new Error("A body piece drew separately");
    });
    return instances;
  };
  const step = () => walk.step(controller, camera, 0.35, 350);
  return { walk, camera, scene, draws, step };
}

const pieces = (draws: THREE.InstancedMesh[]) => draws.reduce((sum, draw) => sum + draw.count, 0);

it("draws the named joints at their actual poses in eleven shapes with both finishes and each accent", () => {
  const { walk, draws, camera, step, scene } = room();
  const site = 1_000_000;
  camera.position.x = site;
  const heights = [0.5, 0.8, 1.15, 2];
  heights.forEach((height, i) => walk.receive(String(i), peer(String(i), site + i, height), 0));
  step();
  expect(draws()).toHaveLength(0);
  walk.group.visible = true;
  const all = draws();
  expect(all).toHaveLength(11);
  expect(pieces(all)).toBe(18 * heights.length);
  expect(new Set(all.map((draw) => draw.material)).size).toBe(2);
  const at = new THREE.Matrix4();
  for (const [i, root] of walk.group.children.slice(0, heights.length).entries()) {
    for (const name of ["Vest", "Left glove", "Right glove", "Left boot", "Right boot"]) {
      const part = root.getObjectByName(name);
      if (!(part instanceof THREE.Mesh) || !(part.material instanceof THREE.MeshStandardMaterial)) throw new Error(name);
      const draw = all.find((one) => one.geometry === part.geometry);
      if (!draw || !(draw.material instanceof THREE.MeshStandardMaterial)) throw new Error("Missing " + name);
      const index = name === "Vest" ? i : 2 * i + Number(name.startsWith("Right"));
      draw.getMatrixAt(index, at);
      at.premultiply(draw.matrixWorld);
      const want = part.matrixWorld.elements;
      expect(at.elements.every((v, k) => Math.abs(v - (want[k] ?? NaN)) < 0.00001)).toBe(true);
      expect(draw.material.roughness).toBe(part.material.roughness);
      expect(draw.material.vertexColors).toBe(true);
      const tint = draw.material.color.clone();
      if (draw.instanceColor) draw.getColorAt(index, tint);
      expect(tint.getHex()).toBe(part.material.color.getHex());
    }
  }
  const ray = new THREE.Raycaster(camera.position, new THREE.Vector3(0, 0, -1));
  expect(ray.intersectObject(scene)).toHaveLength(0);
  // A different pass without stepping again must use its own frustum.
  camera.rotation.y = Math.PI;
  expect(draws()).toHaveLength(0);
  camera.rotation.y = 0;
  camera.position.set(site, 1, -8);
  camera.rotation.y = -Math.PI / 2;
  camera.fov = 150;
  camera.updateProjectionMatrix();
  step();
  expect(pieces(draws())).toBe(3 * 18);
  walk.group.visible = false;
  expect(draws()).toHaveLength(0);
  walk.dispose();
});

it("keeps peers first, releases resized buffers and removes a departure and a changed outfit in the same frame", () => {
  const type = exampleFoldingLeaves();
  const wardrobe = new Wardrobe({ definition: () => null, types: () => [], meshes: () => [], skins: () => [], material: () => new THREE.MeshBasicMaterial() });
  jest.spyOn(wardrobe, "wearable").mockImplementation((id) => id === "other" ? type : null);
  jest.spyOn(wardrobe, "claim").mockReturnValue(() => {});
  jest.spyOn(wardrobe, "figure").mockImplementation(() => {
    const root = new THREE.Group();
    return { root, touches: [], topM: 1, spread: { across: 1, along: 1, ahead: 0 }, step: () => {}, dispose: () => root.removeFromParent() };
  });
  const { walk, step, draws } = room(wardrobe);
  walk.group.visible = true;
  walk.receive("0", peer("0"), 0);
  const start = draws();
  const released = jest.fn();
  for (const draw of start) draw.addEventListener("dispose", released);
  for (let i = 1; i < 8; i++) walk.receive(String(i), peer(String(i), i), 0);
  expect(pieces(draws())).toBe(8 * 18);
  expect(released).toHaveBeenCalledTimes(11);
  const stillHere = walk.group.children[4];
  const changing = peer("4", 4);
  walk.receive("3", null);
  walk.receive("4", { ...changing, pose: { ...changing.pose, avatar: "other" } }, 200);
  step();
  expect(walk.group.children[3]).toBe(stillHere);
  expect(stillHere?.getObjectByName("Vest")).toBeUndefined();
  expect(pieces(draws())).toBe(6 * 18);
  walk.receive("4", changing, 300);
  step();
  expect(pieces(draws())).toBe(7 * 18);
  for (let i = 1; i < 8; i++) walk.receive(String(i), null);
  const last = draws();
  expect(pieces(last)).toBe(18);
  const free = jest.fn();
  for (const draw of last) draw.addEventListener("dispose", free);
  for (const material of new Set(last.map((draw) => draw.material))) {
    if (material instanceof THREE.Material) material.addEventListener("dispose", free);
  }
  walk.receive("0", null);
  expect(free).toHaveBeenCalledTimes(13);
  expect(walk.group.children).toHaveLength(0);
  walk.dispose();
  wardrobe.shadows.dispose();
});

it("casts the near people's shadows, off camera too, and draws none of them in the picture", () => {
  const { walk, step, draws, scene } = room();
  walk.group.visible = true;
  walk.receive("ahead", peer("ahead"), 0);
  walk.receive("behind", { ...peer("behind"), pose: { ...peer("behind").pose, z: 12 } }, 0);
  walk.receive("far", { ...peer("far"), pose: { ...peer("far").pose, z: -90 } }, 0);
  step();
  const casting = () => {
    scene.updateMatrixWorld(true);
    const out: THREE.InstancedMesh[] = [];
    scene.traverseVisible((o) => { if (o instanceof THREE.InstancedMesh && o.castShadow) out.push(o); });
    return out;
  };
  expect(casting()).toHaveLength(0);

  const lit = new Set<THREE.Material>();
  walk.castNear(new THREE.Vector3(), (material) => lit.add(material));
  const shadows = casting();
  expect(shadows).toHaveLength(11);
  expect(pieces(shadows)).toBe(2 * 18);
  const shaded = draws().filter((draw) => !draw.castShadow);
  expect(shaded.every((draw) => draw.receiveShadow && lit.has(draw.material as THREE.Material))).toBe(true);
  // Three calls these round a mesh in the picture, and not in a shadow map.
  const [one] = shadows;
  if (!one) throw new Error("No shadow");
  const before = one.count;
  const args = [undefined, scene, undefined, one.geometry, one.material, null] as unknown as Parameters<typeof one.onBeforeRender>;
  one.onBeforeRender(...args);
  expect(one.count).toBe(0);
  one.onAfterRender(...args);
  expect(one.count).toBe(before);

  const freed = jest.fn();
  for (const shadow of shadows) shadow.addEventListener("dispose", freed);
  walk.castNear(new THREE.Vector3(), null);
  expect(casting()).toHaveLength(0);
  expect(freed).toHaveBeenCalledTimes(11);
  expect(draws().some((draw) => draw.receiveShadow)).toBe(false);
  walk.dispose();
});

it("keeps the crowd's own normals once the sun's cascades light it", () => {
  const { walk } = room();
  walk.receive("0", peer("0"), 0);
  const sun = new SunCsmController();
  sun.sync({ scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera(75, 16 / 9, 0.05, 2000), sunDirection: new THREE.Vector3(1, 2, 0.5), sunColorHex: 0xffffff, sunIntensity: 2, cascades: 3, maxFarM: 120, shadowMapSize: 1024, enabled: true });
  const lit: THREE.Material[] = [];
  walk.castNear(new THREE.Vector3(), (material) => { sun.setupMaterial(material); lit.push(material); });
  expect(lit).toHaveLength(2);
  for (const material of lit) {
    const shader = { vertexShader: "#include <defaultnormal_vertex>", fragmentShader: "", uniforms: {} };
    material.onBeforeCompile(shader as unknown as THREE.WebGLProgramParametersWithUniforms, undefined as unknown as THREE.WebGLRenderer);
    expect(shader.vertexShader).toContain("inverse(mat3(instanceMatrix))");
    expect(shader.uniforms).toHaveProperty("CSM_cascades");
  }
  sun.dispose();
  walk.dispose();
});
