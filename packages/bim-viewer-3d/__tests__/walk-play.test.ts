/**
 * @jest-environment node
 *
 * Using parts while walking: the drawn bodies land where the model would
 * draw them, a walker meets them there, and leaving puts everything back.
 */
import * as THREE from "three";
import { asElementId, DEFAULT_SETTINGS, elementsOfKind, exampleFoldingLeaves, executeCommand, setPartMeshProvider, withUpgradePolicy, type ModelState, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { MeshCache } from "@permitzip/bim-geometry";
import { nodeManifoldEngine } from "../../bim-geometry/testing/node-manifold";
import { GameWalkController } from "../src/game-walk";
import { DEFAULT_ELEVATIONS, elementSolids, partBodySolids, type Solid } from "../src/native-geometry";
import { WalkPlay } from "../src/walk-play";

beforeAll(async () => setPartMeshProvider(new MeshCache(await nodeManifoldEngine())));
afterAll(() => setPartMeshProvider(null));

const leaves: PartTypeDefinition = {
  ...exampleFoldingLeaves(),
  interactions: [{ id: "leaves", name: "Folding door", trigger: "use", seconds: 0.5, states: [{ name: "Shut", action: "Shut", values: { fold_q: 0 } }, { name: "Folded", action: "Open", values: { fold_q: 1 } }] }],
};
const pad: PartTypeDefinition = {
  ...exampleFoldingLeaves(),
  typeName: "Pad",
  interactions: [{ id: "bounce", name: "Pad", trigger: "stand", bounceMm: 2000 }],
};

type Place = { readonly partType: PartTypeDefinition; readonly rotationDeg?: number; readonly mount?: "on_side" | "upside_down"; readonly offsetMm?: number };

function modelWith(places: Record<string, Place>): ModelState {
  let state: ModelState = { modelId: "walk-play", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const run = (command: Parameters<typeof executeCommand>[1]) => {
    const result = withUpgradePolicy(() => true, () => executeCommand(state, command));
    if (!result.ok) throw new Error(result.error.message);
    state = result.model;
  };
  run({ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
  for (const [partId, place] of Object.entries(places)) run({ type: "place_part", partId, typeId: `${partId}-type`, levelId: "L1", position: { x: 0, y: 0 }, mark: partId, ...place });
  return state;
}

function meshOf(solid: Solid): THREE.Mesh {
  if (!solid.mesh) throw new Error("the part should be drawn as a mesh");
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(solid.mesh.positions, 3));
  geometry.setIndex(new THREE.BufferAttribute(solid.mesh.indices, 1));
  const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
  mesh.position.set(...solid.center);
  mesh.rotation.y = solid.yaw;
  mesh.userData.elementId = solid.elementId;
  return mesh;
}

function boxOf(meshes: readonly THREE.Object3D[]): THREE.Box3 {
  const box = new THREE.Box3();
  for (const mesh of meshes) box.expandByObject(mesh, true);
  return box;
}

function expectBox(got: THREE.Box3, want: THREE.Box3): void {
  for (const end of ["min", "max"] as const) for (const axis of ["x", "y", "z"] as const) expect(got[end][axis]).toBeCloseTo(want[end][axis], 4);
}

function walkIn(model: ModelState, eye: readonly [number, number, number], lookAt: readonly [number, number, number]) {
  const still = new THREE.Group();
  const floor = new THREE.Mesh(new THREE.BoxGeometry(40, 0.1, 40), new THREE.MeshBasicMaterial());
  floor.position.y = -0.05;
  const draw = () => { for (const part of elementsOfKind(model.elements, "part")) for (const solid of elementSolids(part, DEFAULT_ELEVATIONS, model)) still.add(meshOf(solid)); };
  draw();
  const settled = jest.fn();
  const play = new WalkPlay({
    part: (id) => {
      const part = model.elements[asElementId(id)];
      const type = part?.kind === "part" ? model.elements[part.typeId] : undefined;
      return part?.kind === "part" && type?.kind === "part_type" ? { part, definition: type.definition } : null;
    },
    partIds: () => elementsOfKind(model.elements, "part").map((part) => part.id),
    partIdOf: (hit) => { const id: unknown = hit.object.userData.elementId; return typeof id === "string" ? id : null; },
    solids: (part) => partBodySolids(part, DEFAULT_ELEVATIONS, model),
    mesh: ({ solid }) => meshOf(solid),
    hide: (id) => still.children.filter((o) => o.visible && o.userData.elementId === id).map((o) => { o.visible = false; return () => { o.visible = true; }; }),
    settled,
  });
  const camera = new THREE.PerspectiveCamera();
  camera.position.set(...eye);
  camera.lookAt(...lookAt);
  const walk = new GameWalkController();
  walk.start(camera, null, () => [still, floor]);
  const tick = (seconds: number, held?: "forward") => {
    if (held) (walk as unknown as { heldKeys: Set<string> }).heldKeys.add(held);
    for (let t = 0; t < seconds - 1e-9; t += 0.02) { walk.step(0.02); play.step(0.02, walk, camera); }
    if (held) (walk as unknown as { heldKeys: Set<string> }).heldKeys.clear();
  };
  return { play, walk, camera, still, settled, tick, redrawWith: (next: ModelState) => { model = next; still.clear(); draw(); walk.invalidateColliders(); play.redraw(walk); } };
}

describe("a part used while walking", () => {
  it.each([
    ["as drawn", {}],
    ["turned", { rotationDeg: 37 }],
    ["on its side, raised", { mount: "on_side" as const, rotationDeg: 90, offsetMm: 400 }],
    ["upside down", { mount: "upside_down" as const, rotationDeg: -20, offsetMm: 3000 }],
  ])("stands exactly where the model would draw it: %s", (_name, place) => {
    const model = modelWith({ door: { partType: leaves, ...place } });
    const { play, walk, camera, tick } = walkIn(model, [0, 1.65, 8], [0, 1.65, 0]);
    // Reach it whatever way it faces.
    jest.spyOn(walk, "collidersNear").mockImplementation(() => []);
    (play as unknown as { play: { use(id: string, interaction: string): boolean } }).play.use("door", "leaves");
    tick(0.6);
    const part = model.elements[asElementId("door")];
    if (part?.kind !== "part") throw new Error("the door was placed");
    const drawn = elementSolids({ ...part, values: { ...part.values, fold_q: 1 } }, DEFAULT_ELEVATIONS, model).map(meshOf);
    for (const mesh of drawn) mesh.updateMatrixWorld(true);
    expectBox(boxOf(play.root.children), boxOf(drawn));
    walk.stop();
    void camera;
  });

  it("says what E would do, opens the door, and lets the walker through", () => {
    const model = modelWith({ door: { partType: leaves } });
    const at: [number, number, number] = [1.9, 1.65, 1.5];
    const { play, walk, camera, still, tick } = walkIn(model, at, [1.9, 1.65, 0]);
    tick(0.02);
    expect(play.current()).toMatchObject({ partId: "door", interactionId: "leaves", name: "Folding door", action: "Open" });
    tick(1.5, "forward");
    expect(camera.position.z).toBeGreaterThan(0.2);
    expect(play.use(walk, camera)).toMatchObject({ state: 1 });
    expect(still.children.some((o) => o.visible)).toBe(true);
    tick(0.6);
    expect(still.children.some((o) => o.visible)).toBe(false);
    tick(1.5, "forward");
    expect(camera.position.z).toBeLessThan(-0.5);
    expect(play.current()).toBeNull();
    play.stop();
    expect(still.children.every((o) => o.visible)).toBe(true);
    expect(play.root.children).toHaveLength(0);
    walk.stop();
  });

  it("follows another walker who is within reach, and ignores one who isn't", () => {
    const model = modelWith({ door: { partType: leaves } });
    const { play, walk, still, tick } = walkIn(model, [1.9, 1.65, 8], [1.9, 1.65, 0]);
    expect(play.receive("door", "leaves", 1, new THREE.Vector3(1.9, 1.65, 8))).toBe(false);
    expect(play.receive("door", "nothing", 1, new THREE.Vector3(1.9, 1.65, 1.5))).toBe(false);
    expect(play.receive("door", "leaves", 1, new THREE.Vector3(1.9, 1.65, 1.5))).toBe(true);
    tick(0.6);
    expect(still.children.some((o) => o.visible)).toBe(false);
    walk.stop();
  });

  it("stays open through another person's edit, and closes for good when the door is deleted", () => {
    const model = modelWith({ door: { partType: leaves } });
    const { play, walk, camera, still, tick, redrawWith } = walkIn(model, [1.9, 1.65, 1.5], [1.9, 1.65, 0]);
    tick(0.02);
    play.use(walk, camera);
    tick(0.6);
    const open = boxOf(play.root.children);
    redrawWith({ ...model });
    expectBox(boxOf(play.root.children), open);
    expect(still.children.some((o) => o.visible)).toBe(false);
    redrawWith({ ...model, elements: Object.fromEntries(Object.entries(model.elements).filter(([id]) => id !== "door")) });
    expect(play.root.children).toHaveLength(0);
    walk.stop();
  });

  it("throws a walker who lands on it, until they crouch", () => {
    // The pad is the folding leaves laid flat, low enough to step onto.
    const model = modelWith({ pad: { partType: pad, mount: "on_side", offsetMm: -1150 } });
    const box = boxOf(elementSolids(model.elements[asElementId("pad")] ?? fail("the pad was placed"), DEFAULT_ELEVATIONS, model).map(meshOf));
    const mid = box.getCenter(new THREE.Vector3());
    const { walk, tick } = walkIn(model, [mid.x, box.max.y + 1.65, mid.z], [mid.x + 5, box.max.y + 1.65, mid.z]);
    const floor = walk.pose()?.y ?? NaN;
    let top = 0;
    for (let i = 0; i < 60; i++) { tick(0.02); top = Math.max(top, (walk.pose()?.y ?? 0) - floor); }
    expect(top).toBeGreaterThan(1.9);
    expect(top).toBeLessThan(2.1);
    walk.setCrouch(true);
    tick(3);
    expect(walk.standingAt()).not.toBeNull();
    walk.stop();
  });
});
