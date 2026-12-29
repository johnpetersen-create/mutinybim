/**
 * Sheet G-444's forklift in a real walk with things placed round it, for the
 * tests of loads (walk-load.test.ts, walk-load-shared.test.ts).
 */
import * as THREE from "three";
import { asElementId, DEFAULT_SETTINGS, elementsOfKind, executeCommand, partDefinition, setPartMeshProvider, withUpgradePolicy, type Command, type ModelState, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { MeshCache } from "@permitzip/bim-geometry";
import { openDrive, openJoints } from "@permitzip/bim-moves";
import { showcaseDrivablePartsSheet } from "../../bim-first-party/src/seed/showcase-drivable-parts";
import { nodeManifoldEngine } from "../../bim-geometry/testing/node-manifold";
import { GameWalkController } from "../src/game-walk";
import { DEFAULT_ELEVATIONS, elementSolids, partBodySolids, partPlace, type Solid } from "../src/native-geometry";
import { WalkPlay, type WalkPlayHost } from "../src/walk-play";

const running: (() => void)[] = [];
export const stopAll = () => { for (const stop of running.splice(0)) stop(); };

/** Call once in a test file. */
export function setUpYards(): void {
  beforeAll(async () => {
    setPartMeshProvider(new MeshCache(await nodeManifoldEngine()));
    Object.defineProperty(globalThis, "Element", { value: class {}, configurable: true });
  });
  afterEach(stopAll);
  afterAll(() => {
    setPartMeshProvider(null);
    Reflect.deleteProperty(globalThis, "window");
    Reflect.deleteProperty(globalThis, "Element");
  });
}

const placed = showcaseDrivablePartsSheet();
export const typeIn = (mark: string): PartTypeDefinition => {
  for (const c of placed) if (c.type === "place_part" && c.mark === mark && c.partType) return c.partType;
  throw new Error(`${mark} should bring its type`);
};
export const PALLET = typeIn("LOAD-1");
type Triple = readonly [number, number, number];
export const boxes = (name: string, geometry: readonly (readonly [Triple, Triple])[], behaviors: readonly object[] = []) => partDefinition("Test", {
  typeName: name, category: "generic", typeParams: [], typeValues: {}, instanceParams: [], connectors: [], symbol: [{ kind: "rect", center: [0, 0], size: [500, 500] }], tagFields: ["mark"], source: { kind: "builtin", libraryVersion: "test" },
  geometry: geometry.map(([center, size]) => ({ kind: "box" as const, center: [...center] as [number, number, number], size: [...size] as [number, number, number] })), ...(behaviors.length ? { behaviors: behaviors as never } : {}),
});
/** Drawn as plain boxes, with no solid model. */
export const CRATE = boxes("Crate", [[[-500, 0, 55], [100, 1000, 110]], [[500, 0, 55], [100, 1000, 110]], [[0, 0, 560], [1200, 1000, 900]]], [{ kind: "load" }]);
export const POST = boxes("Post", [[[0, 0, 1500], [100, 100, 3000]]]);
/** 1,180 apart: enough for the truck, and not for a load of 1,200. */
export const GAP = { LEFT: { at: [-640, -3000] as const, type: POST }, RIGHT: { at: [640, -3000] as const, type: POST } };
/** 1,600 wide, so forks well to one side of its middle still miss its runners. */
export const WIDE = boxes("Wide crate", [[[-700, 0, 55], [100, 1000, 110]], [[700, 0, 55], [100, 1000, 110]], [[0, 0, 560], [1600, 1000, 900]]], [{ kind: "load" }]);
/** A drum on runners: round, so Moves only bounds it. */
export const DRUM = partDefinition("Test", { ...boxes("Drum", [[[-500, 0, 55], [100, 1000, 110]], [[500, 0, 55], [100, 1000, 110]]], [{ kind: "load" }]), geometry: [{ kind: "cylinder", axis: "z", center: [0, 0, 560], radius: 600, height: 900 }] } as never);

/** A block drawn in a way Moves doesn't read, so only the look around finds it. */
export const unread = (name: string, w: number, d: number, z: number, height: number) => partDefinition("Test", { ...boxes(name, []), geometry: [{ kind: "extrusion", profile: [[-w, -d], [w, -d], [w, d], [-w, d]], z, height }] });

function meshOf(solid: Solid): THREE.Mesh {
  const geometry = solid.mesh ? new THREE.BufferGeometry() : solid.vertical ? new THREE.CylinderGeometry(solid.size[1] / 2, solid.size[1] / 2, solid.size[0], 24) : new THREE.BoxGeometry(...solid.size);
  if (solid.mesh) {
    geometry.setAttribute("position", new THREE.BufferAttribute(solid.mesh.positions, 3));
    geometry.setIndex(new THREE.BufferAttribute(solid.mesh.indices, 1));
  }
  const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
  mesh.position.set(...solid.center);
  mesh.rotation.y = solid.yaw;
  mesh.userData.elementId = solid.elementId;
  return mesh;
}

export type Key = "W" | "A" | "S" | "D" | "R" | "F" | "T" | "G" | "Space";
export interface Thing { readonly at: readonly [number, number, number?]; readonly type: PartTypeDefinition; readonly deg?: number }
/** How the yard's things are drawn, where not one mesh for each solid. */
export interface Drawing extends Pick<WalkPlayHost, "hide" | "partIdOf"> {
  readonly root: THREE.Object3D;
  draw(model: ModelState): void;
  drawnNear(x: number, z: number, reach: number): Iterable<string>;
}
/** The forklift at the origin facing +y with someone in it, and things placed round it. */
export function yard(things: Record<string, Thing>, { truck = typeIn("TRUCK-1"), guarded = true, jointGuarded = false, ride = true, floorHalf = 40, slopeDeg = 0, among = false, drawnBy }: { /** What is driven instead of TRUCK-1. */ truck?: PartTypeDefinition; guarded?: boolean; jointGuarded?: boolean; ride?: boolean; floorHalf?: number; slopeDeg?: number; /** Others go on, each with a keyboard of their own. */ among?: boolean; drawnBy?: (walk: GameWalkController) => Drawing } = {}) {
  if (!among) stopAll();
  const keyboard = new EventTarget();
  const focus = () => Object.defineProperty(globalThis, "window", { value: keyboard, configurable: true });
  focus();
  let model: ModelState = { modelId: "walk-load", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const run = (command: Command) => {
    const result = withUpgradePolicy(() => true, () => executeCommand(model, command));
    if (!result.ok) throw new Error(result.error.message);
    model = result.model;
  };
  run({ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
  run({ type: "place_part", partId: "truck", typeId: "truck-type", partType: truck, levelId: "L1", position: { x: 0, y: 0 }, mark: "TRUCK-1" });
  for (const [mark, { at: [x, y, z = 0], type, deg = 0 }] of Object.entries(things)) run({ type: "place_part", partId: mark.toLowerCase(), typeId: `${mark}-type`, partType: type, levelId: "L1", position: { x, y }, offsetMm: z, rotationDeg: deg, mark });

  const still = new THREE.Group();
  const floor = new THREE.Mesh(new THREE.BoxGeometry(80, 0.1, 2 * floorHalf), new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
  floor.position.y = -0.05;
  floor.rotation.x = THREE.MathUtils.degToRad(slopeDeg);
  floor.updateMatrixWorld(true);
  const walk = new GameWalkController(), drawing = drawnBy?.(walk);
  if (drawing) still.add(drawing.root);
  const draw = () => { if (drawing) { drawing.draw(model); return; } still.clear(); for (const part of elementsOfKind(model.elements, "part")) for (const solid of elementSolids(part, DEFAULT_ELEVATIONS, model)) still.add(meshOf(solid)); };
  draw();
  let checked: { model: ModelState; id: string; check: ReturnType<typeof openDrive> } | null = null;
  let asked = 0;
  let joints = openJoints(model);
  const people: { id: string; feet: THREE.Vector3 }[] = [];
  const guard: Pick<WalkPlayHost, "driveCheck" | "drawnNear" | "nameOf" | "jointCheck"> = {
    ...(jointGuarded ? { jointCheck: () => joints } : {}),
    driveCheck: (id) => { asked++; if (checked?.model !== model || checked.id !== id) checked = { model, id, check: openDrive(model, id) }; return checked.check; },
    drawnNear: drawing?.drawnNear ?? (() => still.children.filter((o) => o.visible).map((o) => String(o.userData.elementId))),
    nameOf: (id) => { const e = model.elements[asElementId(id)]; return e?.kind === "part" ? e.mark : id; },
  };
  const play = new WalkPlay({
    part: (id) => {
      const part = model.elements[asElementId(id)], type = part?.kind === "part" ? model.elements[part.typeId] : undefined;
      return part?.kind === "part" && type?.kind === "part_type" ? { part, definition: type.definition } : null;
    },
    partIds: () => elementsOfKind(model.elements, "part").map((part) => part.id),
    partIdOf: drawing?.partIdOf ?? ((hit) => { const id: unknown = hit.object.userData.elementId; return typeof id === "string" ? id : null; }),
    solids: (part) => partBodySolids(part, DEFAULT_ELEVATIONS, model),
    whole: (part) => elementSolids(part, DEFAULT_ELEVATIONS, model).map((solid) => ({ bodyId: part.id, solid })),
    placed: (part) => { const at = meshOf(partPlace(part, DEFAULT_ELEVATIONS, model)); at.updateMatrix(); return at.matrix; },
    mesh: ({ solid }) => meshOf(solid),
    hide: drawing?.hide ?? ((id) => still.children.filter((o) => o.visible && o.userData.elementId === id).map((o) => { o.visible = false; return () => { o.visible = true; }; })),
    settled: () => undefined,
    people: () => people as never,
    ...(guarded ? guard : {}),
  });
  const camera = new THREE.PerspectiveCamera();
  camera.position.set(-1.8, 1.65, 0.3);
  camera.lookAt(0, 0.9, 0.3);
  walk.start(camera, null, () => [still, floor]);
  running.push(() => { play.stop(); walk.stop(); });
  const press = (type: "keydown" | "keyup", key: Key) => keyboard.dispatchEvent(Object.assign(new Event(type, { cancelable: true }), { code: key === "Space" ? key : `Key${key}`, key }));
  const frame = () => { walk.step(1 / 60); play.step(1 / 60, walk, camera); };
  const tick = (seconds: number, ...keys: Key[]) => {
    focus();
    for (const key of keys) press("keydown", key);
    for (let t = 0; t < seconds - 1e-9; t += 1 / 60) frame();
    for (const key of keys) press("keyup", key);
  };
  tick(0.1);
  if (ride) {
    play.use(walk, camera);
    if (!play.driving()) throw new Error("someone should be driving");
    tick(0.6);
  }
  const tickFrame = (seconds: number, ...keys: Key[]) => {
    focus();
    for (const key of keys) press("keydown", key);
    walk.step(seconds); play.step(seconds, walk, camera);
    for (const key of keys) press("keyup", key);
  };
  const pose = () => play.said()?.drive?.pose ?? { xMm: NaN, yMm: NaN, headingDeg: NaN };
  /** The box round a part as it is drawn now, millimetres: along, up and ahead (the building's x, z and y). */
  const drawn = (id: string) => {
    const box = new THREE.Box3();
    for (const root of [still, play.root]) for (const o of root.children) if (o.visible && o.userData.elementId === id) { o.updateMatrixWorld(true); box.expandByObject(o); }
    const mm = (n: number) => Math.round(n * 1e4) / 10 + 0;
    return { x: [mm(box.min.x), mm(box.max.x)], z: [mm(box.min.y), mm(box.max.y)], y: [mm(-box.max.z), mm(-box.min.z)] };
  };
  /** Drive to just this far ahead, slowing in time to stop there. */
  const to = (xMm: number) => {
    let last = pose().xMm;
    for (let i = 0; i < 3000; i++) {
      const now = pose().xMm, left = xMm - now, speed = (now - last) * 60;
      if (Math.abs(left) < 2 && Math.abs(speed) < 60) break;
      last = now;
      const wanted = Math.sign(left) * Math.min(3000, 0.7 * Math.sqrt(6000 * Math.abs(left)));
      tick(1 / 60, Math.abs(speed) > Math.abs(wanted) ? "Space" : left > 0 ? "W" : "S");
    }
    tick(0.6, "Space");
  };
  return {
    play, walk, camera, tick, tickFrame, to, pose, drawn, people, asks: () => asked, model: () => model,
    says: () => play.current()?.text ?? null, name: () => play.current()?.name ?? "",
    change: (id: string, to: { x?: number; y?: number } | null) => {
      const part = model.elements[asElementId(id)];
      if (part?.kind !== "part") throw new Error(`${id} should be a part`);
      const { [id]: _, ...rest } = model.elements as Record<string, typeof part>;
      model = { ...model, elements: (to ? { ...rest, [id]: { ...part, position: { ...part.position, ...to } } } : rest) as ModelState["elements"] };
      joints = openJoints(model); draw(); walk.invalidateColliders(); play.redraw(walk);
    },
    use: () => { focus(); return play.use(walk, camera); },
    leave: () => { play.stop(); walk.stop(); },
  };
}

/** TRUCK-1 with a six-sided piece, which Moves can't read: a beacon on its roof from 2,210 to 2,500 high and 96 behind its middle at most, or a boss between its forks. */
export function curvedTruck(on: "roof" | "forks"): PartTypeDefinition {
  const type = typeIn("TRUCK-1"), { model } = type;
  if (model?.schema !== 3) throw new Error("the truck should have bodies");
  const [middle, radius, start, end] = on === "roof" ? [-200, 120, 2210, 2500] : [1200, 60, 55, 90];
  const corners = [0, 1, 2, 3, 4, 5].map((i) => ({ id: `hex_${i}`, u: radius * Math.cos((i * Math.PI) / 3), v: middle + radius * Math.sin((i * Math.PI) / 3) }));
  return {
    ...type,
    model: {
      ...model,
      sketches: [...model.sketches, { id: "hex", name: "Hex", plane: "base", points: corners, entities: corners.map((_, i) => ({ kind: "line" as const, id: `hex_e${i}`, a: `hex_${i}`, b: `hex_${(i + 1) % 6}` })), constraints: corners.map(({ id, u, v }) => ({ kind: "fix" as const, point: id, u, v })) }],
      profiles: [...model.profiles, { id: "hex_p", name: "Hex", sketch: "hex", outer: { edges: corners.map((_, i) => `hex_e${i}`) } }],
      features: [...model.features, { kind: "extrude", id: "hex_s", name: "Hex", operation: "join", profile: "hex_p", start, end }],
      bodies: model.bodies.map((body) => (on === "forks" && body.id === "forks" ? { ...body, features: [...body.features, "hex_s"] } : body)),
    },
  };
}
/** One pallet with its near face 3,500 ahead: the forks are 85% through at 2,350, and its face meets the carriage at 2,570. */
export const ONE = { "LOAD-1": { at: [0, 4000] as const, type: PALLET } };
