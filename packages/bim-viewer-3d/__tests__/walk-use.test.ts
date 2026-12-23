/** @mutinybim-bare-kernel First-person input, visibility and local state. */
import * as THREE from "three";
import { asElementId } from "@permitzip/bim-kernel";
import { findWalkTarget, WalkUse, type WalkTarget } from "../src/walk-use";
import { WalkThermostat } from "../src/walk-thermostat";
import { WalkDoor } from "../src/walk-door";

const camera = new THREE.PerspectiveCamera(60, 1.6, .01, 100);
camera.position.y = 1.6;
camera.updateMatrixWorld();
const fixture: WalkTarget = {
  id: asElementId("door"), kind: "door", mark: "D", visible: () => true,
  point: new THREE.Vector3(0, 1.3, -1.4),
};

it("narrows use to visible fixtures in front, within reach and on the same floor", () => {
  const blocked = jest.fn(() => false);
  expect(findWalkTarget([fixture], camera, blocked)).toBeUndefined();
  expect(blocked).toHaveBeenCalledTimes(1);
  expect(findWalkTarget([fixture], camera, () => true)).toBe(fixture);
  const off = [[0, 1.3, 1], [0, 1.3, -3], [0, 4, -1], [2, 1, -1]];
  const other = off.map(([x, y, z]) => ({ ...fixture, point: new THREE.Vector3(x, y, z) }));
  expect(findWalkTarget([...other, { ...fixture, visible: () => false }], camera, () => true)).toBeUndefined();
});

it("opens and closes with E, restores the original when leaving and never relays another walker's action", () => {
  const scene = new THREE.Scene();
  const use = new WalkUse(scene, camera, document.createElement("canvas"), () => true, jest.fn());
  const restore = jest.fn();
  const open = jest.fn(() => ({
    door: new WalkDoor(scene, { operation: "ROLLINGUP", along: { x: 1, y: 0 }, sweeps: [] }, [], () => new THREE.MeshBasicMaterial()),
    restore,
  }));
  const tick = () => { for (let i = 0; i < 12; i++) use.step(.1); };
  const key = () => window.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyE" }));
  try {
    use.setTargets([{ ...fixture, open }]);
    key();
    expect(use.pending).toMatchObject({ kind: "door", id: "door", value: 1 });
    tick();
    key();
    tick();
    expect(use.pending).toMatchObject({ value: 0, seq: 2 });
    expect(restore).toHaveBeenCalledTimes(1);
    use.pending = undefined;
    const pose = { x: 0, y: 0, z: 0, eyeHeight: 1.65, yaw: 0, pitch: 0 };
    const action = { id: "door", kind: "door", value: 1, seq: 12 } as const;
    use.receive(action, { ...pose, y: 4 });
    expect(open).toHaveBeenCalledTimes(1);
    use.receive(action, pose);
    expect(open).toHaveBeenCalledTimes(2);
    expect(use.pending).toBeUndefined();
  } finally { use.dispose(); }
  expect(restore).toHaveBeenCalledTimes(2);
  key();
  expect(open).toHaveBeenCalledTimes(2);
});

it("a thermostat key changes only the targeted display and ignores focused controls", () => {
  const show = jest.spyOn(WalkThermostat.prototype, "show").mockImplementation(() => {});
  const use = new WalkUse(new THREE.Scene(), camera, document.createElement("canvas"), () => true, jest.fn());
  const target = { ...fixture, kind: "thermostat" as const, point: new THREE.Vector3(0, 1.6, -1) };
  const input = document.body.appendChild(document.createElement("input"));
  try {
    use.setTargets([target]);
    input.dispatchEvent(new KeyboardEvent("keydown", { code: "Equal", bubbles: true }));
    expect(use.pending).toBeUndefined();
    window.dispatchEvent(new KeyboardEvent("keydown", { code: "Equal" }));
    expect(use.pending).toMatchObject({ kind: "thermostat", value: 73 });
    use.show(true);
    expect(show).toHaveBeenLastCalledWith(camera, target.point, "D", 73);
  } finally {
    use.dispose();
    show.mockRestore();
    input.remove();
  }
});
