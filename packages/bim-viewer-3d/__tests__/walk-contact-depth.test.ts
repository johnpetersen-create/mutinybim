import * as THREE from "three";
import type { PartTypeDefinition } from "@permitzip/bim-kernel";
import { rollingHeightBand, stationaryContact } from "../src/walk-contact-depth";

function box(x: number, y: number, z: number, sx: number, sy: number, sz: number): THREE.Mesh {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(sx, sy, sz));
  mesh.position.set(x, y, z);
  mesh.updateMatrixWorld(true);
  return mesh;
}

function translation(mesh: THREE.Mesh, obstacles: readonly THREE.Mesh[], by: THREE.Vector3) {
  const before = mesh.matrixWorld.clone();
  mesh.position.add(by);
  mesh.updateMatrixWorld(true);
  return stationaryContact([mesh], [before], obstacles, true);
}

describe("stationary direct translation contact", () => {
  it("allows side sliding and withdrawal, but not deepening or passing through", () => {
    const obstacle = box(0, 0, 0, 1, 1, 1);
    const side = box(0.9, 0, 0, 1, 1, 1);
    expect(translation(side, [obstacle], new THREE.Vector3(0, 0.25, 0))).toBe("allowed");
    const withdraw = box(0.9, 0, 0, 1, 1, 1);
    expect(translation(withdraw, [obstacle], new THREE.Vector3(0.3, 0, 0))).toBe("allowed");
    const deeper = box(0.9, 0, 0, 1, 1, 1);
    expect(translation(deeper, [obstacle], new THREE.Vector3(-0.02, 0, 0))).toBe("deeper");
    const through = box(0.9, 0, 0, 1, 1, 1);
    expect(translation(through, [obstacle], new THREE.Vector3(-3, 0, 0))).toBe("deeper");
  });

  it("stops at exact touch and thin mid-step obstruction", () => {
    const obstacle = box(0, 0, 0, 1, 1, 1);
    const tangent = box(1, 0, 0, 1, 1, 1);
    expect(translation(tangent, [obstacle], new THREE.Vector3(-0.02, 0, 0))).toBe("deeper");
    const slide = box(1, 0, 0, 1, 1, 1);
    expect(translation(slide, [obstacle], new THREE.Vector3(0, 0.1, 0))).toBe("allowed");
    const thin = box(0, 0, 0, 0.0002, 1, 1);
    const moving = box(-0.005, 0, 0, 0.0005, 1, 1);
    expect(translation(moving, [thin], new THREE.Vector3(0.01, 0, 0))).toBe("deeper");
  });

  it("refuses a turn in contact with no verified depth path and leaves unchanged bodies alone", () => {
    const obstacle = box(0, 0, 0, 1, 1, 1);
    const moving = box(1, 0, 0, 1, 1, 1);
    moving.userData.bodyId = "moving";
    const before = moving.matrixWorld.clone();
    moving.rotation.y = Math.PI / 4;
    moving.updateMatrixWorld(true);
    expect(stationaryContact([moving], [before], [obstacle], false, new Set(["moving"]))).toBe("unknown");
    const beside = box(0, 0, 0, 1, 1, 1);
    beside.userData.bodyId = "ground";
    expect(stationaryContact([beside], [beside.matrixWorld.clone()], [obstacle], false, new Set(["moving"]))).toBe("allowed");
  });

  it("refuses a tangent-start rotation whose middle deepens and end is clear", () => {
    const bar = box(0, 0, 0, 2, 0.1, 0.2);
    bar.geometry.translate(1, 0, 0);
    const obstacle = box(1.5, 0.1, 0, 0.3, 0.1, 0.2);
    const before = bar.matrixWorld.clone();
    bar.rotation.z = Math.PI / 2;
    bar.updateMatrixWorld(true);
    expect(stationaryContact([bar], [before], [obstacle], false)).toBe("unknown");
  });

  it("does not mistake a triangle fragment with box bounds for a solid", () => {
    const obstacle = box(0, 0, 0, 1, 1, 1);
    obstacle.geometry.setDrawRange(0, 3);
    const moved = box(0.9, 0, 0, 1, 1, 1);
    expect(translation(moved, [obstacle], new THREE.Vector3(-0.02, 0, 0))).toBe("unknown");
  });
});


describe("a horizontal roll over a support", () => {
  const frame = new THREE.Matrix4().makeBasis(new THREE.Vector3(0.001, 0, 0), new THREE.Vector3(0, 0, -0.001), new THREE.Vector3(0, 0.001, 0));
  const placed = new THREE.Matrix4();
  const pivot = { x: 0, y: 0, z: 370 };
  const joint = { kind: "revolute", child: "wheel", parent: "frame", axis: { at: pivot, along: "x" }, value: { formula: "-travel" } };
  const slide = { kind: "prismatic", child: "frame", parent: "ground", axis: { at: { x: 0, y: 0, z: 0 }, along: "y" }, value: { formula: "travel" } };
  const model = (joints: readonly object[]) => ({ model: { schema: 3, bodies: [{ id: "wheel" }, { id: "frame" }], joints, closures: [] } }) as unknown as PartTypeDefinition;
  const rig = model([joint, slide]);
  const turning = (geometry: THREE.BufferGeometry) => {
    const mesh = new THREE.Mesh(geometry);
    mesh.userData.placed = placed.clone();
    mesh.userData.bodyId = "wheel";
    mesh.updateMatrixWorld(true);
    const before = mesh.matrixWorld.clone();
    mesh.matrixAutoUpdate = false;
    mesh.matrix.makeTranslation(0, 0.37, 0).multiply(new THREE.Matrix4().makeRotationX(Math.PI / 4)).multiply(new THREE.Matrix4().makeTranslation(0, -0.37, 0));
    mesh.updateMatrixWorld(true);
    return { mesh, before };
  };
  const wheel = () => turning(new THREE.CylinderGeometry(0.285, 0.285, 0.11, 64).rotateZ(Math.PI / 2).translate(0, 0.37, 0));
  const floor = (top: number) => box(0, top - 0.05, 0, 4, 0.1, 4);

  it("allows the whole wheel turn above or tangent to a support, not a real penetration", () => {
    const { mesh, before } = wheel();
    const band = rollingHeightBand(rig, "wheel", frame, mesh, placed);
    expect(band?.min).toBeCloseTo(0.085, 6);
    expect(band?.max).toBeCloseTo(0.655, 6);
    // The rotated local box crosses the floor although its vertices can't.
    expect(stationaryContact([mesh], [before], [floor(0)], false)).toBe("unknown");
    const contact = (top: number) => stationaryContact([mesh], [before], [floor(top)], false, new Set(["wheel"]), () => band);
    expect(contact(0)).toBe("allowed");
    expect(contact(0.085)).toBe("allowed");
    expect(contact(0.1)).toBe("unknown");
    expect(stationaryContact([mesh], [before], [floor(0), box(0, 0.37, 0.2, 0.3, 0.3, 0.3)], false, new Set(["wheel"]), () => band)).toBe("unknown");
  });

  it("uses actual radius and rejects an unsupported moving pivot or parent chain", () => {
    const { mesh } = turning(new THREE.BoxGeometry(0.11, 0.1, 0.9).translate(0, 0.37, 0));
    const band = rollingHeightBand(rig, "wheel", frame, mesh, placed);
    expect(band?.min).toBeLessThan(0);
    expect(rollingHeightBand(model([{ ...joint, axis: { ...joint.axis, at: { ...pivot, z: "travel" } } }, slide]), "wheel", frame, mesh, placed)).toBeNull();
    expect(rollingHeightBand(model([joint, { ...slide, axis: { ...slide.axis, along: "z" } }]), "wheel", frame, mesh, placed)).toBeNull();
    expect(rollingHeightBand(model([joint, { ...slide, kind: "revolute" }]), "wheel", frame, mesh, placed)).toBeNull();
    expect(rollingHeightBand(rig, "wheel", frame.clone().scale(new THREE.Vector3(1, 2, 1)), mesh, placed)).toBeNull();
    mesh.userData.carriedBy = new THREE.Matrix4();
    expect(rollingHeightBand(rig, "wheel", frame, mesh, placed)).toBeNull();
  });
});
