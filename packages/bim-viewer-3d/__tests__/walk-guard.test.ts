/**
 * @jest-environment node
 *
 * Driving sheet G-451's forklift while walking, with Moves asked at every step
 * what it would go into. Distances are worked by hand from the drawn boxes.
 */
import * as THREE from "three";
import { asElementId, DEFAULT_SETTINGS, elementsOfKind, executeCommand, partDefinition, setPartMeshProvider, withUpgradePolicy, type Command, type ModelState, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { MeshCache } from "@permitzip/bim-geometry";
import { openDrive } from "@permitzip/bim-moves";
import { diggerType, showcaseDiggerSheet } from "../../bim-first-party/src/seed/showcase-digger";
import { showcaseDrivablePartsSheet } from "../../bim-first-party/src/seed/showcase-drivable-parts";
import { showcaseMovesSheet } from "../../bim-first-party/src/seed/showcase-moves";
import { showcaseYardSheet } from "../../bim-first-party/src/seed/showcase-yard";
import { nodeManifoldEngine } from "../../bim-geometry/testing/node-manifold";
import { GameWalkController } from "../src/game-walk";
import { DEFAULT_ELEVATIONS, elementSolids, partBodySolids, type Solid } from "../src/native-geometry";
import { metName } from "../src/walk-guard";
import { WalkPlay, type WalkPlayHost } from "../src/walk-play";

beforeAll(async () => {
  setPartMeshProvider(new MeshCache(await nodeManifoldEngine()));
  Object.defineProperty(globalThis, "window", { value: new EventTarget(), configurable: true });
  Object.defineProperty(globalThis, "Element", { value: class {}, configurable: true });
});
const running: (() => void)[] = [];
const stopAll = () => { for (const stop of running.splice(0)) stop(); };
afterEach(stopAll);
afterAll(() => {
  setPartMeshProvider(null);
  Reflect.deleteProperty(globalThis, "window");
  Reflect.deleteProperty(globalThis, "Element");
});

const typeIn = (commands: readonly Command[], mark: string): PartTypeDefinition => {
  for (const c of commands) if (c.type === "place_part" && c.mark === mark && c.partType) return c.partType;
  throw new Error(`${mark} should bring its type`);
};
type Box = readonly [x: number, y: number, z: number, long: number, deep: number, high: number];
/** One box: its middle in plan, its underside, and its size. */
const boxType = (name: string, [, , z, long, deep, high]: Box) => partDefinition("Test", {
  typeName: name, category: "generic", typeParams: [], typeValues: {}, instanceParams: [], connectors: [], symbol: [{ kind: "rect", center: [0, 0], size: [long, deep] }], tagFields: ["mark"], source: { kind: "builtin", libraryVersion: "test" },
  geometry: [{ kind: "box", center: [0, 0, z + high / 2], size: [long, deep, high] }],
});
const post = (radius: number) => partDefinition("Test", {
  typeName: "Post", category: "generic", typeParams: [], typeValues: {}, instanceParams: [], connectors: [], symbol: [{ kind: "circle", center: [0, 0], radius }], tagFields: ["mark"], source: { kind: "builtin", libraryVersion: "test" },
  geometry: [{ kind: "cylinder", axis: "z", center: [0, 0, 1000], radius, height: 2000 }],
});

/** The same shape as a box, drawn in a way Moves doesn't read. */
const extruded = (name: string, w: number, d: number, z: number, height: number) => ({ ...boxType(name, [0, 0, z, 2 * w, 2 * d, height]), geometry: [{ kind: "extrusion" as const, profile: [[-w, -d], [w, -d], [w, d], [-w, d]] as [number, number][], z, height }] });

function meshOf(solid: Solid): THREE.Mesh {
  const geometry = solid.mesh ? new THREE.BufferGeometry() : new THREE.BoxGeometry(...solid.size);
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

type Key = "W" | "A" | "S" | "D" | "R" | "F" | "T" | "G" | "Space";
interface Ride { readonly mark: string; readonly type: PartTypeDefinition; readonly values?: Readonly<Record<string, number>> }
/** The forklift, or another machine, at the origin facing +y, someone beside it, and things placed in front. `slabTo`: a floor slab in the model, from behind it to this far ahead. */
function yard(things: Record<string, { readonly at: readonly [number, number]; readonly type: PartTypeDefinition }>, guarded = true, ride: Ride = { mark: "FORKLIFT-A", type: typeIn(showcaseDrivablePartsSheet(), "TRUCK-1") }, slabTo = 0) {
  stopAll();
  let model: ModelState = { modelId: "walk-guard", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const run = (command: Command) => {
    const result = withUpgradePolicy(() => true, () => executeCommand(model, command));
    if (!result.ok) throw new Error(result.error.message);
    model = result.model;
  };
  run({ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
  run({ type: "place_part", partId: "truck", typeId: "truck-type", partType: ride.type, levelId: "L1", position: { x: 0, y: 0 }, mark: ride.mark, ...(ride.values ? { values: ride.values } : {}) });
  if (slabTo) run({ type: "create_element", elementId: "ground", levelId: "L1", kind: "slab", placement: { kind: "area", outline: [{ x: -9000, y: -9000 }, { x: 9000, y: -9000 }, { x: 9000, y: slabTo }, { x: -9000, y: slabTo }] }, size: { thicknessMm: 150 } });
  for (const [mark, { at: [x, y], type }] of Object.entries(things)) run({ type: "place_part", partId: mark.toLowerCase(), typeId: `${mark}-type`, partType: type, levelId: "L1", position: { x, y }, mark });

  const still = new THREE.Group();
  const floor = new THREE.Mesh(new THREE.BoxGeometry(80, 0.1, 80), new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
  floor.position.y = -0.05;
  const draw = () => { still.clear(); for (const part of elementsOfKind(model.elements, "part")) for (const solid of elementSolids(part, DEFAULT_ELEVATIONS, model)) still.add(meshOf(solid)); };
  draw();
  let checked: { model: ModelState; check: ReturnType<typeof openDrive> } | null = null;
  const guard: Pick<WalkPlayHost, "driveCheck" | "drawnNear" | "nameOf"> = {
    driveCheck: (id) => { if (checked?.model !== model) checked = { model, check: openDrive(model, id) }; return checked.check; },
    drawnNear: () => ["ground", ...still.children.filter((o) => o.visible).map((o) => String(o.userData.elementId))],
    nameOf: (id) => metName(model.elements[asElementId(id)]),
  };
  const play = new WalkPlay({
    part: (id) => {
      const part = model.elements[asElementId(id)], type = part?.kind === "part" ? model.elements[part.typeId] : undefined;
      return part?.kind === "part" && type?.kind === "part_type" ? { part, definition: type.definition } : null;
    },
    partIds: () => elementsOfKind(model.elements, "part").map((part) => part.id),
    partIdOf: (hit) => { const id: unknown = hit.object.userData.elementId; return typeof id === "string" ? id : null; },
    solids: (part) => partBodySolids(part, DEFAULT_ELEVATIONS, model),
    mesh: ({ solid }) => meshOf(solid),
    hide: (id) => still.children.filter((o) => o.visible && o.userData.elementId === id).map((o) => { o.visible = false; return () => { o.visible = true; }; }),
    settled: () => undefined,
    ...(guarded ? guard : {}),
  });
  const camera = new THREE.PerspectiveCamera();
  camera.position.set(-1.8, 1.65, 0.3);
  camera.lookAt(0, 0.9, 0.3);
  const walk = new GameWalkController();
  walk.start(camera, null, () => [still, floor]);
  running.push(() => { play.stop(); walk.stop(); });
  const press = (type: "keydown" | "keyup", key: Key) => window.dispatchEvent(Object.assign(new Event(type, { cancelable: true }), { code: key === "Space" ? key : `Key${key}`, key }));
  const tick = (seconds: number, ...keys: Key[]) => {
    for (const key of keys) press("keydown", key);
    for (let t = 0; t < seconds - 1e-9; t += 1 / 60) { walk.step(1 / 60); play.step(1 / 60, walk, camera); }
    for (const key of keys) press("keyup", key);
  };
  tick(0.1);
  play.use(walk, camera);
  if (!play.driving()) throw new Error("someone should be driving");
  tick(0.6);
  const pose = () => play.said()?.drive?.pose ?? { xMm: NaN, yMm: NaN, headingDeg: NaN };
  return {
    tick, pose, /** The back of what is driven as it is drawn, millimetres ahead of where it was placed. */ tail: () => -play.root.children.reduce((box, mesh) => box.expandByObject(mesh, true), new THREE.Box3()).max.z * 1000, says: () => play.current()?.text ?? null, off: () => play.use(walk, camera) !== null && play.driving() === null,
    move: (id: string, x: number, y: number) => {
      const part = model.elements[asElementId(id)];
      if (part?.kind !== "part") throw new Error(`${id} should be a part`);
      model = { ...model, elements: { ...model.elements, [id]: { ...part, position: { x, y } } } };
      draw(); walk.invalidateColliders(); play.redraw(walk);
    },
  };
}

const RAIL = typeIn(showcaseMovesSheet(), "RAIL-A");
const G450 = { "RAIL-A": { at: [0, 6930] as const, type: RAIL } };
const boxed = (name: string, box: Box) => ({ [name]: { at: [box[0], box[1]] as const, type: boxType(name, box) } });

describe("driving with Moves", () => {
  it("stops G-451's forklift where the sheet says, names what met what, and still lets the driver off", () => {
    // The carriage's face is 930 ahead of the truck's middle and the rail's is 6,930.
    const { tick, pose, says, off } = yard(G450);
    expect(says()).toBeNull();
    tick(4, "W");
    expect(pose()).toMatchObject({ xMm: 6000, yMm: 0, headingDeg: 0 });
    expect(says()).toBe("Get off · Carriage against RAIL-A, 6,000 mm from where it was placed");
    tick(1);
    expect(says()).toContain("Carriage against RAIL-A");
    tick(0.5, "S");
    expect(says()).toBeNull();
    expect(pose().xMm).toBeLessThan(5900);
    tick(1, "Space");
    expect(off()).toBe(true);
  });

  it("follows the model: a rail 1,000 mm nearer stops it 1,000 mm sooner", () => {
    const { tick, pose, says, move } = yard(G450);
    move("rail-a", 0, 5930);
    tick(4, "W");
    expect(pose().xMm).toBeCloseTo(5000, 1);
    expect(says()).toContain("Carriage against RAIL-A, 5,000 mm");
    // Taken away while the truck stands against it.
    move("rail-a", 9000, 5930);
    tick(1, "W");
    expect(pose().xMm).toBeGreaterThan(5500);
    expect(says()).toBeNull();
  });

  it("keeps a stop after an unrelated redraw but clears it when the rail moves away while idle", () => {
    const { tick, pose, says, move } = yard({ ...G450, ...boxed("AWAY", [9000, 0, 0, 100, 100, 100]) });
    tick(4, "W");
    const stopped = pose();
    expect(says()).toContain("Carriage against RAIL-A");
    move("away", 8000, 0);
    tick(0.5);
    expect(says()).toContain("Carriage against RAIL-A");
    move("rail-a", 0, 7130);
    tick(0.5);
    expect(pose()).toEqual(stopped);
    expect(says()).toBeNull();
  });

  it.each(["R", "F"] as const)("rechecks the carriage when %s moves it clear without driving", (key) => {
    // A 15 mm bar fits the 45 mm gap between fork tops and carriage bottom.
    const { tick, pose, says } = yard(boxed("BAR", [0, 6960, key === "R" ? 480 : 1400, 100, 60, 15]));
    if (key === "F") tick(1, "R");
    tick(4, "W");
    expect(says()).toContain("Carriage against BAR");
    const stopped = pose();
    tick(0.1, key);
    expect(says()).toContain("Carriage against BAR");
    tick(0.9, key);
    expect(pose()).toEqual(stopped);
    expect(says()).toBeNull();
  });

  it("stops at a thin rail, exactly with Moves and near it without", () => {
    const thin = boxed("THIN", [0, 6960, 480, 3000, 60, 60]);
    const alone = yard(thin, false);
    alone.tick(4, "W");
    expect(alone.pose().xMm).toBeGreaterThan(5900);
    expect(alone.pose().xMm).toBeLessThan(6060);
    const { tick, pose, says } = yard(thin);
    tick(4, "W");
    expect(pose().xMm).toBeCloseTo(6000, 1);
    expect(says()).toContain("Carriage against THIN");
  });

  it("keeps the tail off what it would swing into, and drives on beside it", () => {
    // The counterweight's corner is 520 to the side and 1,200 behind. The bar's face is 600 to the side, up to 2,500 ahead.
    const { tick, pose } = yard(boxed("BAR", [630, 0, 700, 60, 5000, 60]));
    let nearest = -Infinity;
    for (let i = 0; i < 90; i++) {
      tick(1 / 60, "W", "A");
      const { xMm, yMm, headingDeg } = pose(), t = headingDeg * Math.PI / 180;
      if (xMm - 1200 * Math.cos(t) + 520 * Math.sin(t) > 2500) break;
      nearest = Math.max(nearest, 520 * Math.cos(t) + 1200 * Math.sin(t) - yMm);
    }
    expect(nearest).toBeLessThan(600.02);
    expect(nearest).toBeGreaterThan(599);
  });

  it("says where it stopped, and no more, at something Moves can't read exactly", () => {
    const { tick, says, pose, move } = yard({ "POST-1": { at: [0, 6000], type: post(200) } });
    tick(4, "W");
    expect(pose().xMm).toBeLessThan(5000);
    expect(says()).toBe("Get off · Stopped at POST-1. Moves can't say exactly where they touch");
    move("post-1", 9000, 6000);
    tick(0.5);
    expect(says()).toBeNull();
  });

  it("stops under what is over its mast, says what it is, and goes on once it is lowered", () => {
    // Moves is asked about driving, not about raising the forks: the inner rails start at 2,110 and rise half as far.
    const roof = extruded("Roof", 3000, 3000, 2600, 50);
    const { tick, says, pose } = yard({ "ROOF-1": { at: [0, 0], type: roof } });
    tick(6, "R");
    expect(says()).toBe("Get off · Stopped under ROOF-1");
    tick(1);
    expect(says()).toBe("Get off · Stopped under ROOF-1");
    tick(1, "F");
    expect(says()).toBeNull();
    tick(1, "W");
    expect(pose().xMm).toBeGreaterThan(1000);
  });

  it("stops its raised forks at a duct Moves can't read, at any height", () => {
    for (const z of [2050, 2150, 2550]) {
      const { tick, says, pose } = yard({ "DUCT-1": { at: [0, 5000], type: extruded("Duct", 3000, 150, z, 300) } });
      tick(3.4, "R");
      tick(4, "W");
      // The mast's face is 865 ahead of its middle, and the duct's is 4,850. A body may be 20 in.
      expect(pose().xMm).toBeLessThan(4006);
      expect(says()).toBe("Get off · Stopped at DUCT-1. Moves can't say exactly where they touch");
    }
  });

  it("doesn't step over a thin pipe at full speed with its carriage up", () => {
    // Only the carriage, 50 thick, is as high as this pipe, and it goes 100 between two looks.
    for (let i = 0; i < 6; i++) {
      const { tick, says, pose } = yard({ "PIPE-1": { at: [0, 9000 + 17 * i], type: extruded("Pipe", 3000, 10, 3800, 20) } });
      tick(4.5, "R");
      tick(4, "W");
      expect(pose().xMm).toBeLessThan(8100 + 17 * i);
      expect(says()).toBe("Get off · Stopped at PIPE-1. Moves can't say exactly where they touch");
    }
  });

  it("names nothing on an open floor, and drives there as it does without Moves", () => {
    // One walk has the keys at a time, so each drives by itself.
    const ways = [true, false].map((guarded) => {
      const y = yard(boxed("AWAY", [9000, 0, 0, 100, 100, 100]), guarded);
      y.tick(1, "W"); y.tick(1, "W", "A"); y.tick(0.5, "S");
      expect(y.says()).toBeNull();
      return y.pose();
    });
    expect(ways[0]).toEqual(ways[1]);
  });

  it("says nothing without Moves, which leaves it a little way into the rail", () => {
    const { tick, pose, says } = yard(G450, false);
    tick(4, "W");
    // Exactly, it is 6,000.
    expect(Math.abs(pose().xMm - 6000)).toBeLessThan(100);
    expect(says()).toBeNull();
  });
});

describe("driving in G-452's yard", () => {
  // The machines wait 3,000 south of the yard's zero, so the beam at 14,000 is 17,000 ahead and the barriers' face at 8,000 is 11,000.
  const placed = showcaseYardSheet();
  const BEAM = { "LOWBEAM-1": { at: [0, 17_000] as const, type: typeIn(placed, "LOWBEAM-1") } };
  const FORKLIFT: Ride = { mark: "FORKLIFT-1", type: typeIn(showcaseDrivablePartsSheet(), "TRUCK-1"), values: { lift: 1000 } };
  const DUMPER: Ride = { mark: "DUMPER-1", type: typeIn(placed, "DUMPER-1") };

  it("stops the forklift at the beam with its forks up, and lets the same one under with them down", () => {
    const { tick, pose, says } = yard(BEAM, true, FORKLIFT);
    tick(4.5, "W");
    // The inner rails' face is 845 ahead.
    expect(pose()).toMatchObject({ xMm: 16_155, yMm: 0 });
    expect(says()).toBe("Get off · Inner rails against LOWBEAM-1, 16,155 mm from where it was placed");
    // From 1,000 to under 380 at 700 a second.
    tick(1, "F");
    tick(1.5, "W");
    expect(pose().xMm).toBeGreaterThan(19_000);
    expect(says()).toBeNull();
  });

  it("stops a dumper at the beam by its roll bar, whatever its driver does with the skip", () => {
    const { tick, pose, says } = yard(BEAM, true, DUMPER);
    tick(4.5, "W");
    // The roll bar's face is 700 behind the dumper's middle.
    expect(pose()).toMatchObject({ xMm: 17_700, yMm: 0 });
    expect(says()).toBe("Get off · Roll bar against LOWBEAM-1, 17,700 mm from where it was placed");
    tick(1, "R");
    tick(1, "F", "W");
    expect(pose().xMm).toBeCloseTo(17_700, 1);
  });

  it.each([10, 30, 100])("lets a dumper that stands %i mm into a wall drive off from it, and stops it there when it comes back", (into) => {
    const tail = yard({}, true, DUMPER).tail();
    const { tick, pose, says } = yard({ WALL: { at: [0, tail + into - 150], type: boxType("Wall", [0, 0, 0, 6000, 300, 3000]) } }, true, DUMPER);
    tick(1.2, "W");
    expect(pose().xMm).toBeGreaterThan(2000);
    expect(says()).toBeNull();
    tick(0.8, "Space");
    tick(6, "S");
    // Its tail meets the face again, `into` ahead of where it was placed.
    expect(pose().xMm).toBeCloseTo(into, 0);
    expect(says()).toMatch(/against WALL/);
  });

  it("doesn't let a truck out through the walls of a room drawn as one hollow box", () => {
    // From inside, each wall is seen from the back too, but it is round all of the truck.
    const { tick, pose } = yard(boxed("ROOM", [0, 0, -500, 12_000, 12_000, 4000]), false, { ...FORKLIFT, values: {} });
    tick(5, "W");
    expect(pose().xMm).toBeGreaterThan(3000);
    expect(pose().xMm).toBeLessThan(6000);
  });

  it("stops a dumper at a barrier by its skip, not by the lip that leans out over it", () => {
    const { tick, pose, says } = yard({ "BARRIER-2": { at: [0, 11_300], type: typeIn(placed, "BARRIER-1") } }, true, DUMPER);
    tick(3.5, "W");
    expect(pose()).toMatchObject({ xMm: 9350, yMm: 0 });
    expect(says()).toBe("Get off · Skip against BARRIER-2, 9,350 mm from where it was placed");
  });
});

describe("driving G-453's digger", () => {
  const BARRIER = { "BARRIER-1": { at: [0, 11_000] as const, type: typeIn(showcaseDiggerSheet(), "BARRIER-1") } };
  const DIGGER: Ride = { mark: "DIGGER-1", type: diggerType() };

  it("gives the keys back once the arm has moved off what stopped it", () => {
    const { tick, pose, says } = yard(BARRIER, true, DIGGER);
    tick(5, "W");
    // The pins put the weight's face 6,686.5 ahead, and the barrier's is at 11,000.
    expect(pose().xMm).toBeCloseTo(4313.5, 1);
    expect(says()).toBe("Get off · Test weight against BARRIER-1, 4,313 mm from where it was placed");
    tick(1);
    expect(says()).toContain("against BARRIER-1");
    tick(0.5, "G");
    expect(says()).toBeNull();
    expect(pose().xMm).toBeCloseTo(4313.5, 1);
  });

  it("calls a floor slab that, never by its id", () => {
    const { tick, says } = yard({}, true, { ...DIGGER, values: { boom: 17, stick: -40 } }, 8000);
    // Down past the slab's far edge at 8,000, then back into it. The pins put the weight's near face at 9,161.9.
    tick(3, "S");
    expect(says()).toBe("Get off · Test weight against a floor slab, 1,162 mm from where it was placed");
    tick(3, "R");
    expect(says()).toBeNull();
  });
});

it("names what a driver met by its mark, else by its kind, and never by its id", () => {
  const named = (element: object) => metName({ id: "x-1", ...element } as Parameters<typeof metName>[0]);
  expect([named({ kind: "part", mark: "RAIL-A" }), named({ kind: "part", mark: " " }), named({ kind: "slab" }), named({ kind: "opening" }), named({ kind: "run_fitting" }), metName(undefined)])
    .toEqual(["RAIL-A", "a part", "a floor slab", "an opening", "a run fitting", "something"]);
});
