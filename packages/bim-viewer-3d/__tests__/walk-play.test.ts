/**
 * @jest-environment node
 *
 * Using parts while walking: the drawn bodies land where the model would
 * draw them, a walker meets them there, and leaving puts everything back.
 */
import * as THREE from "three";
import { asElementId, DEFAULT_SETTINGS, EffectGraph, EffectRun, elementsOfKind, exampleFoldingLeaves, executeCommand, partBodyPoses, setPartMeshProvider, withUpgradePolicy, type ModelState, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { MeshCache } from "@permitzip/bim-geometry";
import { parts, units } from "@permitzip/bim-script";
import walkWater from "../../bim-script/examples/walk-water";
import playableParts from "../../bim-script/examples/playable-parts";
import { madeBy } from "../../bim-script/__tests__/support/record-part";
import { nodeManifoldEngine } from "../../bim-geometry/testing/node-manifold";
import { GameWalkController } from "../src/game-walk";
import { DEFAULT_ELEVATIONS, elementSolids, partBodySolids, partPlace, partTypeSkins, type Solid } from "../src/native-geometry";
import { SkinShapes } from "../src/skin-meshes";
import { ClimbingHands } from "../src/walk-climbing";
import type { HandHold } from "../src/walk-grip";
import { WalkPlay, type WalkPlayHost } from "../src/walk-play";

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

type Place = { readonly partType: PartTypeDefinition; readonly position?: { readonly x: number; readonly y: number }; readonly rotationDeg?: number; readonly mount?: "on_side" | "upside_down"; readonly offsetMm?: number };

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

/** Where the graphics card draws a surface that follows several bodies. */
function bentBox(root: THREE.Object3D): THREE.Box3 {
  const box = new THREE.Box3();
  root.traverse((lod) => {
    // As drawn near by.
    const o = lod instanceof THREE.LOD ? lod.levels[0]?.object : undefined;
    if (!(o instanceof THREE.SkinnedMesh)) return;
    const { position, skinIndex, skinWeight } = o.geometry.attributes;
    for (let i = 0; i < position!.count; i++) {
      const at = new THREE.Vector3();
      for (let k = 0; k < 4; k++) at.addScaledVector(new THREE.Vector3().fromBufferAttribute(position as THREE.BufferAttribute, i).applyMatrix4(new THREE.Matrix4().fromArray(o.skeleton.boneMatrices!, skinIndex!.getComponent(i, k) * 16)), skinWeight!.getComponent(i, k));
      box.expandByPoint(at.applyMatrix4(o.matrixWorld));
    }
  });
  return box;
}

/** Where a hand holds something, in the scene. */
function spotOf({ grip, frame }: HandHold): THREE.Vector3 {
  frame.updateWorldMatrix(true, false);
  return grip.at.clone().applyMatrix4(frame.matrixWorld);
}

function boxOf(meshes: readonly THREE.Object3D[]): THREE.Box3 {
  const box = new THREE.Box3();
  for (const mesh of meshes) box.expandByObject(mesh, true);
  return box;
}

function expectBox(got: THREE.Box3, want: THREE.Box3): void {
  for (const end of ["min", "max"] as const) for (const axis of ["x", "y", "z"] as const) expect(got[end][axis]).toBeCloseTo(want[end][axis], 4);
}

function walkIn(model: ModelState, eye: readonly [number, number, number], lookAt: readonly [number, number, number], links: Pick<WalkPlayHost, "without" | "followers"> = {}) {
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
    placed: (part) => {
      const { center, yaw } = partPlace(part, DEFAULT_ELEVATIONS, model);
      return new THREE.Matrix4().makeRotationY(yaw).setPosition(...center);
    },
    skins: (part) => {
      const type = model.elements[part.typeId];
      const skins = type?.kind === "part_type" ? partTypeSkins(type.definition, model.modelId, part.values) : [];
      return skins.length > 0 ? new SkinShapes(skins, () => new THREE.MeshStandardMaterial()) : null;
    },
    hide: (id) => still.children.filter((o) => o.visible && o.userData.elementId === id).map((o) => { o.visible = false; return () => { o.visible = true; }; }),
    settled,
    ...links,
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

/** What the model's links say of one element, switched by hand. */
function linkOf(id: string) {
  let hear: (ids: ReadonlySet<string>) => void = () => undefined;
  const link = {
    on: true,
    isSupplied: () => link.on, without: () => (link.on ? null : "No power"), isRunning: (of: string) => (of === id ? link.on : null), put: () => undefined,
    onChange: (listener: typeof hear) => { hear = listener; return () => undefined; },
    turn: (on: boolean) => { link.on = on; hear(new Set([id])); },
  };
  return link;
}

describe("a part used while walking", () => {
  it("runs the example's tap for 20 seconds, survives a redraw and releases the stream on exit", async () => {
    const [tap] = await madeBy(walkWater, ["example.timed-tap"]);
    if (!tap) throw new Error("The example makes a tap");
    const model = modelWith({ tap: { partType: tap, position: { x: 1000, y: -500 }, rotationDeg: 90 } });
    const { play, walk, camera, tick, redrawWith } = walkIn(model, [1, 1.65, 1.8], [1, 1.01, 0.5]);
    const stream = () => play.root.getObjectByName("walk-running-water");
    tick(0.02);
    expect(stream()).toBeUndefined();
    expect(play.use(walk, camera)).toMatchObject({ state: 1 });
    tick(0.6);
    const water = stream();
    if (!(water instanceof THREE.Mesh)) throw new Error("The open valve should start running water");
    expect(water.geometry.index!.count).toBeGreaterThan(0);
    const at = new THREE.Vector3(0, 0, 996).applyMatrix4(water.matrix);
    expect(at.x).toBeCloseTo(1);
    expect(at.y).toBeCloseTo(0.996);
    expect(at.z).toBeCloseTo(0.5);
    const dispose = jest.spyOn(water.geometry, "dispose");
    redrawWith({ ...model });
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(stream()).toBeDefined();
    expect(stream()).not.toBe(water);
    tick(19);
    expect(stream()).toBeDefined();
    tick(1.5);
    expect(stream()).toBeUndefined();
    expect(play.use(walk, camera)).toMatchObject({ state: 1 });
    tick(0.6);
    expect(stream()).toBeDefined();
    play.stop();
    expect(play.root.children).toHaveLength(0);
    walk.stop();
  });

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

  it.each([
    ["as drawn", {}],
    ["on its side, turned and raised", { mount: "on_side" as const, rotationDeg: 70, offsetMm: 400 }],
  ])("bends a hose over its joints to exactly where the model would draw it: %s", (_name, place) => {
    const { model: shape } = leaves;
    if (!shape || !("bodies" in shape)) throw new Error("the leaves have joints");
    const rings = ["ground", ...shape.bodies.map((b) => b.id)].map((id, i) => ({ at: { x: i * 500, y: 60, z: 900 }, radius: 25, follow: { [id]: 1 } }));
    const hosed = { ...leaves, model: { ...shape, features: [...shape.features, { kind: "skin" as const, id: "hose", name: "Hose", operation: "join" as const, material: "#112233", patches: [{ rings }] }] } };
    const model = modelWith({ door: { partType: hosed, ...place } });
    const { play, walk, tick, still } = walkIn(model, [0, 1.65, 8], [0, 1.65, 0]);
    jest.spyOn(walk, "collidersNear").mockImplementation(() => []);
    (play as unknown as { play: { use(id: string, interaction: string): boolean } }).play.use("door", "leaves");
    const part = model.elements[asElementId("door")];
    if (part?.kind !== "part") throw new Error("the door was placed");
    const drawn = (fold: number) => boxOf(elementSolids({ ...part, values: { ...part.values, fold_q: fold } }, DEFAULT_ELEVATIONS, model).filter((s) => s.materialId === "#112233").map((s) => { const mesh = meshOf(s); mesh.updateMatrixWorld(true); return mesh; }));
    tick(0.6);
    play.root.updateMatrixWorld(true);
    expectBox(bentBox(play.root), drawn(1));
    expect(drawn(1)).not.toEqual(drawn(0));
    play.stop();
    expect(play.root.children).toHaveLength(0);
    expect(still.children.every((o) => o.visible)).toBe(true);
    walk.stop();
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

  it("leaves a motorized door where it stands without power, says so, and works again when power is back", () => {
    const powered: PartTypeDefinition = { ...leaves, interactions: leaves.interactions?.map((i) => ({ ...i, needsSupply: true })) };
    const link = linkOf("door");
    const { play, walk, camera, tick } = walkIn(modelWith({ door: { partType: powered } }), [1.9, 1.65, 1.5], [1.9, 1.65, 0], { without: () => (link.on ? null : "No power") });
    play.play.connect(link);
    link.turn(false);
    tick(0.02);
    expect(play.current()).toMatchObject({ partId: "door", action: "No power", idle: true });
    expect(play.use(walk, camera)).toBeNull();
    link.turn(true);
    play.linksChanged();
    tick(0.02);
    expect(play.current()).toMatchObject({ action: "Open" });
    expect(play.current()).not.toHaveProperty("idle");
    expect(play.use(walk, camera)).toMatchObject({ state: 1 });
    walk.stop();
  });

  it("puts back what people turned off when a game starts over, and still follows the links after that", () => {
    const powered: PartTypeDefinition = { ...leaves, interactions: leaves.interactions?.map((i) => ({ ...i, needsSupply: true })) };
    const { play, walk } = walkIn(modelWith({ door: { partType: powered } }), [1.9, 1.65, 1.5], [1.9, 1.65, 0]);
    const run = new EffectRun(new EffectGraph([{ nodes: [{ id: "way", name: "Way 1" }], uses: [{ elementId: asElementId("door"), node: "way", as: "supply", without: "No power" }] }]));
    const works = () => play.play.use("door", "leaves");
    play.connect(run);
    run.put("way", false);
    expect([run.isSupplied("door"), works()]).toEqual([false, false]);
    play.restart(walk);
    expect([run.isSupplied("door"), works()]).toEqual([true, true]);
    run.put("way", false);
    expect(works()).toBe(false);
    walk.stop();
  });

  it("has what runs near the walker already going, stops it with its link, and leaves what is far away", () => {
    const fan: PartTypeDefinition = { ...leaves, interactions: leaves.interactions?.map((i) => ({ ...i, trigger: "run" as const })) };
    const model = modelWith({ fan: { partType: fan } });
    const at = (play: WalkPlay) => { const box = boxOf(play.root.children); return [...box.min.toArray(), ...box.max.toArray()].map((n) => Number(n.toFixed(4))); };
    const link = linkOf("fan");
    const { play, walk, tick } = walkIn(model, [1.9, 1.65, 4], [1.9, 1.65, 0], { followers: () => ["fan"] });
    play.play.connect(link);
    tick(0.4);
    const turning = at(play);
    tick(0.14);
    expect(at(play)).not.toEqual(turning);
    link.turn(false);
    tick(0.2);
    const stopped = at(play);
    tick(0.4);
    expect(at(play)).toEqual(stopped);
    walk.stop();

    const far = walkIn(model, [1.9, 1.65, 60], [1.9, 1.65, 0], { followers: () => ["fan"] });
    far.play.play.connect(linkOf("fan"));
    far.tick(0.6);
    expect(far.play.root.children).toHaveLength(0);
    far.walk.stop();
  });

  it("holds a level the way a script was told it would, up to its limit and against it", () => {
    const b = parts.part("Lever", { type: "Post", category: "generic" });
    b.instanceParam("lean", { label: "Lean", kind: "angle", min: -28, max: 28, default: -28 });
    b.box({ length: units.mm(220), width: units.mm(180), height: units.mm(820) });
    b.cylinder({ diameter: units.mm(26), height: units.mm(370) }, { base: units.mm(830), id: "arm" });
    b.mechanism({
      bodies: [{ id: "lever", name: "Lever", features: ["arm"] }],
      joints: [{ kind: "revolute", id: "pivot", name: "Pivot", parent: "ground", child: "lever", axis: { at: { x: 0, y: 0, z: 780 }, along: "x" }, value: { param: "lean" } }],
      closures: [],
    });
    b.interaction({ id: "throw", name: "Lever", trigger: "use", seconds: 0.2, level: { param: "lean", min: -28, max: 28, step: 56, start: -28 } });
    const lever = b.build();
    const { play, walk, camera, tick } = walkIn(modelWith({ lever: { partType: lever } }), [0, 1.65, 0.6], [0, 0.7, 0]);
    const { rig } = play as unknown as { rig(id: string): { bodies: Map<string, THREE.Object3D[]> } };
    const rest = parts.grip(lever, { interaction: "throw", eye: [0, -600, 1650] });
    expect(rest).toMatchObject({ body: "lever", grip: { kind: "lever" } });
    for (const [from, delta, turn] of [[-28, 0, "up"], [28, 1, "up"], [28, -1, "down"], [-28, -1, "down"]] as const) {
      tick(0.02);
      const facing = play.current()?.at.toArray();
      if (!facing) throw new Error("the lever is faced");
      const told = parts.grip(lever, { interaction: "throw", from, turn, eye: [0, -600, 1650], facing: [facing[0] * 1000, -facing[2] * 1000, facing[1] * 1000] });
      const used = play.use(walk, camera, delta);
      expect(told).toMatchObject({ body: "lever", grip: { kind: "lever", thicknessMm: 26 } });
      expect(used?.hold?.grip.kind).toBe(told?.grip.kind);
      expect(used?.hold?.frame).toBe(rig.call(play, "lever").bodies.get("lever")?.[0]);
      expect(used?.state).toBe(turn === "up" ? 28 : -28);
      tick(1);
    }
    expect(parts.grip(lever, { interaction: "throw", eye: [0, -600, 1650] })).toEqual(rest);
    walk.stop();
  });

  it("turns a level to a limit no step lands on and back, the hand turning only when it does", () => {
    const b = parts.part("Tap", { type: "Post", category: "generic" });
    b.instanceParam("turned", { label: "Turned", kind: "angle", min: 0, max: 10, default: 0 });
    b.box({ length: units.mm(220), width: units.mm(180), height: units.mm(820) });
    b.cylinder({ diameter: units.mm(26), height: units.mm(370) }, { base: units.mm(830), id: "arm" });
    b.mechanism({
      bodies: [{ id: "lever", name: "Lever", features: ["arm"] }],
      joints: [{ kind: "revolute", id: "pivot", name: "Pivot", parent: "ground", child: "lever", axis: { at: { x: 0, y: 0, z: 780 }, along: "x" }, value: { param: "turned" } }],
      closures: [],
    });
    b.interaction({ id: "turn", name: "Tap", trigger: "use", seconds: 0.2, level: { param: "turned", min: 0, max: 10, step: 8, start: 0 } });
    const { play, walk, camera, tick } = walkIn(modelWith({ tap: { partType: b.build() } }), [0, 1.65, 0.6], [0, 0.7, 0]);
    const reached = [1, 1, 1, -1, -1, -1].map((delta) => {
      tick(1);
      return play.use(walk, camera, delta)?.state;
    });
    expect(reached).toEqual([8, 10, 10, 8, 0, 0]);
    walk.stop();
  });

  it("gives a hand the body that moves, where its grip says, and the hand stays on it", () => {
    const [leaf] = leaves.interactions ?? [];
    if (!leaf) throw new Error("the leaves can be used");
    const definition = leaves.model && "bodies" in leaves.model ? leaves.model : null;
    const body = definition?.bodies.at(-1)?.id;
    const grip = { kind: "bar", at: [300, 40, 1000] as [number, number, number], out: [0, 1, 0] as [number, number, number], along: [0, 0, 1] as [number, number, number], thicknessMm: 24 };
    const held: PartTypeDefinition = { ...leaves, interactions: [{ ...leaf, body, grip }] };
    const model = modelWith({ door: { partType: held, rotationDeg: 180 } });
    const { play, walk, camera, tick } = walkIn(model, [-1.9, 1.65, 1.5], [-1.9, 1.65, 0]);
    tick(0.02);
    const hold = play.use(walk, camera)?.hold;
    if (!hold) throw new Error("the door is used by hand");
    expect(hold.grip).toMatchObject({ kind: "bar", radius: 0.012 });
    const at = () => { hold.frame.updateWorldMatrix(true, false); return hold.grip.at.clone().applyMatrix4(hold.frame.matrixWorld); };
    const where = (fold: number) => {
      const pose = partBodyPoses(held, { fold_q: fold }).find((p) => p.id === body);
      if (!pose) throw new Error("the leaf has a pose");
      const p = new THREE.Vector3(...grip.at).applyMatrix4(new THREE.Matrix4().fromArray(pose.transform)).divideScalar(1000);
      // Millimetres, Z up and turned half round, to metres, Y up.
      return new THREE.Vector3(-p.x, p.z, p.y);
    };
    expect(at().distanceTo(where(0))).toBeLessThan(1e-3);
    // Nothing moves before the hand is there.
    tick(0.1);
    expect(at().distanceTo(where(0))).toBeLessThan(1e-3);
    tick(1);
    expect(at().distanceTo(where(1))).toBeLessThan(1e-3);
    expect(where(1).distanceTo(where(0))).toBeGreaterThan(0.05);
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

  it("tells the others the state it went to, when an earlier one has the same values and leads somewhere else", () => {
    const [door] = leaves.interactions ?? [];
    if (!door?.states) throw new Error("the door has states");
    const model = modelWith({ door: { partType: { ...leaves, interactions: [{ ...door, states: [...door.states, { name: "Shut again", values: { fold_q: 0 } }] }] } } });
    const { play, walk, camera, tick } = walkIn(model, [1.9, 1.65, 1.5], [1.9, 1.65, 0]);
    tick(0.02);
    expect(play.use(walk, camera)).toMatchObject({ state: 1 });
    // Turned round before the leaves are out of reach.
    tick(0.1);
    expect(play.use(walk, camera)).toMatchObject({ state: 2 });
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

  it("is climbed hand over hand when it is one piece, such as the pole a script makes", async () => {
    const [pole] = await madeBy(playableParts, ["example.climbing-pole"]);
    if (!pole) throw new Error("the example makes a pole");
    // Away from the origin, turned round and raised, and met 50 mm to one side of the middle.
    const model = modelWith({ pole: { partType: pole, position: { x: 3000, y: 2000 }, rotationDeg: 180, offsetMm: 100 } });
    const { play, walk, tick } = walkIn(model, [3.05, 1.65, -1.2], [3.05, 1.65, -2]);
    walk.setClimbable((hit, ray) => play.climbable(hit, ray));
    const hands = new ClimbingHands();
    const held = [new Set<number>(), new Set<number>()];
    for (let i = 0; i < 90; i++) {
      tick(0.02, "forward");
      hands.holding(walk)?.forEach((hold, side) => {
        if (!hold) return;
        const { x, y, z } = spotOf(hold);
        expect(hold.grip.kind).toBe("bar");
        expect(hold.grip.radius).toBeCloseTo(0.022);
        expect(Math.hypot(x - 3, z + 2)).toBeLessThan(0.023);
        expect(y).toBeGreaterThan(0.1);
        expect(y).toBeLessThan(3.7);
        held[side]?.add(Math.round(y * 100));
      });
    }
    expect(walk.pose()?.y).toBeGreaterThan(1);
    for (const heights of held) expect(heights.size).toBeGreaterThan(1);
    walk.stop();
  });

  it("answers someone else within reach when it is one piece, such as a plate that sends a signal", () => {
    const { mm } = units;
    const plate = parts.part("Plate", { type: "One piece", category: "generic" });
    plate.instanceParam("link", { label: "Works with", kind: "text", default: "gate" });
    plate.box({ length: mm(100), width: mm(40), height: mm(100) }, { base: mm(1100), id: "plate" });
    plate.interaction({ id: "press", name: "Plate", trigger: "use", signal: "link" });
    const { play, walk } = walkIn(modelWith({ plate: { partType: plate.build() } }), [0, 1.65, 0.7], [0, 1.15, 0]);
    expect(play.receive("plate", "press", 0, new THREE.Vector3(0, 1.65, 8))).toBe(false);
    expect(play.receive("plate", "press", 0, new THREE.Vector3(0, 1.65, 1))).toBe(true);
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
