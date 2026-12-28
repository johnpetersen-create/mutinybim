/** @mutinybim-bare-kernel A long part people carry, stand against a wall and climb. */
import * as THREE from "three";
import type { PartInstance, PartTypeDefinition } from "@permitzip/bim-kernel";
import type { PartBodySolid } from "../src/native-geometry";
import { GameWalkController } from "../src/game-walk";
import { CarriedPart } from "../src/walk-carried";
import { findLean } from "../src/walk-lean";
import type { WalkPlayHost } from "../src/walk-play";

const LEAN = { lengthMm: 6000 };
function block(width: number, height: number, depth: number, x: number, base: number, z: number) {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(width, height, depth), new THREE.MeshBasicMaterial());
  mesh.position.set(x, base + height / 2, z);
  mesh.updateMatrixWorld(true);
  return mesh;
}
/** 6 m long and 0.45 m wide, drawn at 40 m from here and turned a quarter, as a model has it: standing, or lying on its side. */
function long(mount?: "on_side"): CarriedPart {
  const part = { rotationDeg: 90, mount } as unknown as PartInstance;
  const definition = { geometry: [], behaviors: [{ kind: "lean", ...LEAN }] } as unknown as PartTypeDefinition;
  const host = {
    part: () => ({ part, definition }), solids: () => [{}] as unknown as PartBodySolid[], hide: () => [], settled: () => undefined,
    mesh: () => { const mesh = block(0.45, 6, 0.08, 0, 0, 0); mesh.position.set(40, 3, 5); mesh.rotation.y = Math.PI / 2; if (mount) mesh.geometry.rotateZ(Math.PI / 2); return mesh; },
  } as unknown as WalkPlayHost;
  return new CarriedPart(host, "long");
}
/** A yard with a flat building `height` up whose face is at z = -4, and whatever else. */
function yard(height: number, ...more: THREE.Mesh[]) {
  const scene = [block(100, 0.2, 100, 0, -0.2, 0), block(10, height, 10, 0, 0, -9), ...more];
  const camera = new THREE.PerspectiveCamera(60);
  camera.position.set(0, 1.65, -1.5);
  const walk = new GameWalkController();
  walk.start(camera, null, () => scene);
  walk.step(1 / 60);
  const run = (seconds: number) => { for (let i = 0; i < seconds * 60; i++) walk.step(1 / 60); };
  const look = (yaw = 0) => { const { x, y, z } = walk.pose() ?? { x: 0, y: 0, z: 0 }; return findLean(walk.collidersNear(x, z, 7), { x, y, z }, yaw, LEAN); };
  return { walk, camera, run, look, foot: () => walk.pose()?.y ?? NaN };
}
const press = (code: string) => window.dispatchEvent(new KeyboardEvent("keydown", { code }));
const release = (code: string) => window.dispatchEvent(new KeyboardEvent("keyup", { code }));

it("finds the edge, and how far out the foot goes", () => {
  const { walk, look } = yard(4);
  try {
    const spot = look();
    // 5.8 m up, 1.8 m past the edge, and 4 / tan 75.5 out from the face at y = 4 m.
    expect(spot?.leaning).toMatchObject({ problems: [] });
    expect(spot?.leaning.pastMm).toBeCloseTo(6000 * Math.sin((75.5 * Math.PI) / 180) - 4000, 0);
    expect(spot?.stands?.at.x).toBeCloseTo(0);
    expect(spot?.stands?.at.y).toBeCloseTo(4000 - 4000 / Math.tan((75.5 * Math.PI) / 180), 0);
    expect(spot?.stands).toMatchObject({ turnDeg: 90, tiltDeg: 75.5 });
    // Nothing that way.
    expect(look(Math.PI)).toBeNull();
  } finally { walk.stop(); }
});

it("says it is too short for a high edge, and that something is where its foot goes", () => {
  const high = yard(7);
  expect(high.look()?.leaning.problems).toMatchObject([{ why: "short" }]);
  expect(high.look()?.stands).not.toBeNull();
  high.walk.stop();
  // A fence 0.8 m out from the face, with them between the two.
  const tight = yard(4, block(10, 2, 0.1, 0, 0, -3.15));
  tight.camera.position.z = -3.6;
  tight.walk.resetFromCamera();
  tight.walk.step(1 / 60);
  const spot = tight.look();
  tight.walk.stop();
  expect(spot?.stands).toBeNull();
  expect(spot?.leaning.problems).toMatchObject([{ why: "room" }]);
  expect(spot?.leaning.problems[0]?.hasMm).toBeGreaterThan(650);
  expect(spot?.leaning.problems[0]?.hasMm).toBeLessThan(800);
});

it.each([undefined, "on_side"] as const)("rides at the hip with both hands on it, clear of the floor, however the model has it (%s)", (mount) => {
  const thing = long(mount);
  const held = thing.carry({ x: 2, y: 0, z: 3, yaw: 0, eyeHeight: 1.65 });
  thing.group.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(thing.group);
  const size = box.getSize(new THREE.Vector3());
  expect([size.x, size.y, size.z].map((n) => Math.round(n * 100) / 100)).toEqual([0.08, 0.45, 6]);
  expect(box.min.y).toBeGreaterThan(0.6);
  expect(box.min.z).toBeCloseTo(3 - 1.6);
  expect(box.getCenter(new THREE.Vector3()).x).toBeGreaterThan(2.3);
  // Fingers go round its upper edge from over it, or over that edge when it is as broad as this.
  expect(held.map((hand) => hand?.grip.kind)).toEqual(["hook", "hook"]);
  for (const hand of held) {
    const at = hand && hand.grip.at.clone().applyMatrix4(hand.frame.matrixWorld);
    expect(at && box.clone().expandByScalar(0.01).containsPoint(at)).toBe(true);
  }
});

it("is climbed where it leans, onto the roof and down again, and is in nobody's way once taken", () => {
  const { walk, camera, run, look, foot } = yard(4);
  const thing = long("on_side");
  walk.setClimbable((hit) => thing.climbed(hit.object));
  try {
    const stands = look()?.stands;
    if (!stands) throw new Error("it should stand");
    thing.lift(new THREE.Group(), 0);
    thing.leans(stands.at.x / 1000, stands.at.z / 1000, -stands.at.y / 1000, 0, stands.tiltDeg);
    const face = thing.collider();
    if (!face) throw new Error("it should be met");
    // Its line touches the edge: z = -4 at 4 m up.
    const along = face.localToWorld(new THREE.Vector3(0, 4 / Math.sin((75.5 * Math.PI) / 180) - 3, 0));
    expect(along.y).toBeCloseTo(4, 1);
    expect(along.z).toBeCloseTo(-4, 1);
    walk.setLeaning([face]);
    press("KeyW");
    run(1);
    expect(walk.isClimbing()).toBe(true);
    const low = { y: foot(), z: camera.position.z };
    run(0.6);
    // As far forward as it leans for each metre up.
    expect((low.z - camera.position.z) / (foot() - low.y)).toBeCloseTo(1 / Math.tan((75.5 * Math.PI) / 180), 1);
    for (const side of [-1, 1] as const) {
      const eye = foot() + 1.65;
      const hand = walk.handhold(side, { low: eye - 0.3, high: eye + 0.4, want: eye + 0.2, taken: null });
      const at = hand && hand.grip.at.clone().applyMatrix4(hand.frame.matrixWorld);
      expect(at && Math.sign(at.x)).toBe(side);
      expect(Math.abs(at?.x ?? 0)).toBeGreaterThan(0.15);
    }
    run(3.5);
    release("KeyW");
    run(1.5);
    expect(foot()).toBeCloseTo(4, 2);
    expect(camera.position.z).toBeLessThan(-4.1);
    // Back over the edge: turn round and walk at it.
    camera.rotation.set(0, Math.PI, 0, "YXZ");
    walk.resetFromCamera();
    press("KeyW");
    run(9);
    release("KeyW");
    run(0.5);
    expect(foot()).toBeCloseTo(0, 2);
    expect(camera.position.z).toBeGreaterThan(-3.4);
    // And up a second time.
    camera.position.z = -1.5;
    camera.rotation.set(0, 0, 0, "YXZ");
    walk.resetFromCamera();
    press("KeyW");
    run(5.5);
    expect(foot()).toBeCloseTo(4, 2);
  } finally { release("KeyW"); walk.stop(); }
  thing.lift(new THREE.Group(), 0);
  expect(thing.collider()).toBeNull();
});
