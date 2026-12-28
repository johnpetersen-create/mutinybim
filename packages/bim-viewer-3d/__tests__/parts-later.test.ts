/**
 * @jest-environment jsdom
 *
 * A building that opens draws what is nearest first, and the rest in the
 * frames after it. Nobody can tell from what they stand on, look at or pick.
 */
jest.mock("three", () => (jest.requireActual("./headless-viewer") as typeof import("./headless-viewer")).headlessThree(jest.requireActual("three")));
jest.mock("@thatopen/fragments", () => (jest.requireActual("./headless-viewer") as typeof import("./headless-viewer")).headlessFragments());

import * as THREE from "three";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { asElementId, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { ColliderSpatialIndex, interactionHit } from "../src/collider-index";
import { buildShaders } from "../src/shaders-ahead";
import { CELL_M } from "../src/room-cover";
import type { RoomLight } from "../src/room-light";
import { MAP_WIDTH } from "../src/room-map";
import { SolidBatch } from "../src/solid-batch";
import { ModelViewer3D } from "../src/viewer";
import { coverWith, type Tuft } from "../src/tufts";
import { StandIn } from "../src/waiting-draws";
import type { InsideSpot, WalkInside } from "../src/walk-inside";
import { headlessViewer } from "./headless-viewer";

installFirstPartyAddOns();

const ROOMS = 60, SPACING_MM = 20_000;

/** Rooms in a row from the origin along x: a round floor of many triangles, and a wall across its middle. */
function building(rooms = ROOMS): ModelState {
  const m = twoLevels("rooms-in-a-row");
  m.ok({ type: "create_element", elementId: "floor", kind: "slab", levelId: "L1", size: { thicknessMm: 150 },
    placement: { kind: "area", outline: [{ x: 0, y: 0 }, { x: 1000, y: 0 }, { x: 0, y: 1000 }] } });
  m.ok({ type: "create_element", elementId: "wall", kind: "wall", levelId: "L1", size: { thicknessMm: 200, heightMm: 3000 },
    placement: { kind: "line", start: { x: 0, y: -4000 }, end: { x: 0, y: 4000 } } });
  const { floor, wall, ...rest } = m.head.elements as Record<string, BimElement>;
  if (!floor || !wall) throw new Error("a floor and a wall should be there");
  const elements: Record<string, BimElement> = { ...rest };
  for (let i = 0; i < rooms; i++) {
    const x = i * SPACING_MM, id = asElementId(`floor-${i}`), across = asElementId(`wall-${i}`);
    elements[id] = { ...floor, id, outline: Array.from({ length: 200 }, (_, k) => ({ x: x + (6000 + i) * Math.cos((k / 200) * 2 * Math.PI), y: (6000 + i) * Math.sin((k / 200) * 2 * Math.PI) })) } as BimElement;
    elements[across] = { ...wall, id: across, start: { x, y: -4000 }, end: { x, y: 4000 } } as BimElement;
  }
  return { ...m.head, elements };
}

interface Inside {
  readonly nativeRoot: THREE.Group;
  renderDirty: boolean;
  tuftsDue: boolean;
  makeDraws(more?: () => boolean): void;
  readonly nativeEntries: readonly { readonly object: THREE.Object3D; readonly solids: readonly { readonly elementId: string }[] }[];
  readonly perspective: THREE.PerspectiveCamera;
  readonly controls: { setLookAt(...at: [number, number, number, number, number, number, boolean]): Promise<void>; update(seconds: number): boolean };
  piecesByElement: Map<string, unknown[]>;
  nativeEntriesByElement: Map<string, unknown[]>;
  hidePartForPreview(id: string): (() => void)[];
  aimInside(reach: number): InsideSpot | null;
  canDraw(): boolean;
  readonly walkInside: WalkInside;
  withFlythroughHost<T>(record: () => Promise<T>): Promise<T>;
}
let page: ReturnType<typeof headlessViewer>, inside: Inside;
const waiting = () => inside.nativeRoot.children.filter((child): child is StandIn => child instanceof StandIn);
/** Whether an element's drawing is still a stand-in. */
const waits = (id: string) => inside.nativeEntries.some(({ object, solids }) => object instanceof StandIn && solids.some(({ elementId }) => elementId === id));
const lookFrom = (x: number, y: number, z: number) => {
  void inside.controls.setLookAt(x, y, z, x + 1, y, z, false);
  inside.controls.update(0);
  inside.perspective.updateMatrixWorld();
};
const ray = (x: number, y: number, z: number, way: [number, number, number], far = Infinity) => new THREE.Raycaster(new THREE.Vector3(x, y, z), new THREE.Vector3(...way), 0, far);
/** What a ray through the drawing meets, as a click does. */
const seen = (cast: THREE.Raycaster) => cast.intersectObject(inside.nativeRoot, true).filter(({ object }) => object.visible && !(object instanceof THREE.LineSegments)).map(({ point }) => point.toArray().map((n) => Number(n.toFixed(3))));

beforeEach(() => {
  page = headlessViewer(ModelViewer3D);
  inside = page.viewer as unknown as Inside;
  page.viewer.setVisualStyle("shaded_edges");
  lookFrom(0, 1.6, 0);
});
afterEach(() => { page.dispose(); });

it("darkens a floor at a wall that isn't made yet, and again when one comes later", () => {
  const model = building(), elements: Record<string, BimElement> = { ...model.elements };
  for (let i = 0; i < 3; i++) {
    const x = i * SPACING_MM, id = asElementId(`space-${i}`), outline = [{ x: x - 4000, y: -4000 }, { x: x + 4000, y: -4000 }, { x: x + 4000, y: 4000 }, { x: x - 4000, y: 4000 }];
    elements[id] = { id, kind: "space", name: id, number: "", levelId: "L1", version: 1, authoredRev: {}, bounds: { kind: "outline", outline }, ceilingHeightMm: 2700, origin: { kind: "drawn" } } as unknown as BimElement;
  }
  // Someone else was looking at the far end, so all that is near here still has to come.
  lookFrom(((ROOMS - 1) * SPACING_MM) / 1000, 1.6, 0);
  inside.makeDraws = () => {};
  page.viewer.setAuthored({ ...model, elements });
  const { roomLight } = page.viewer as unknown as { roomLight: RoomLight }, { map } = roomLight;
  /** How open the floor is right beside the wall of a room. */
  const open = (room: number) => {
    const at = (Math.floor(-1 / CELL_M) - map.originZ) * MAP_WIDTH + Math.floor((room * SPACING_MM) / 1000 / CELL_M + 2) - map.originX;
    return (map.data[at * 4 + 2] ?? 0) / 255;
  };
  const settle = () => { let n = 0; do page.pass(0.05); while (roomLight.covering && n++ < 500); page.pass(0.05); };
  // In a dark view rooms have a light of their own.
  page.viewer.setAtmosphere({ ...page.viewer.getAtmosphere(), darkness: 0.3 });
  lookFrom(SPACING_MM / 1000 + 2, 1.6, -1);
  settle();
  expect(waits("wall-1")).toBe(true);
  const dark = open(1);
  expect(dark).toBeLessThan(0.85);

  const { "wall-1": _, ...without } = elements;
  page.viewer.setAuthored({ ...model, elements: without });
  settle();
  expect(open(1)).toBeGreaterThan(0.95);
  page.viewer.setAuthored({ ...model, elements });
  settle();
  expect(open(1)).toBe(dark);
});

it("draws what is nearest first and all of it in the next frames, in the order it would have", () => {
  const model = building();
  page.viewer.setAuthored(model);
  expect(waits("floor-0")).toBe(false);
  expect(waits(`floor-${ROOMS - 1}`)).toBe(true);
  const order = inside.nativeEntries.map(({ solids }) => solids[0]?.elementId);
  const box = page.viewer.authoredBox();

  // Whoever has gone to the other end sees that first.
  lookFrom(((ROOMS - 1) * SPACING_MM) / 1000, 1.6, 0);
  const last = `floor-${ROOMS - 1}`;
  const came: string[] = [];
  for (const standIn of waiting()) {
    const arrive = standIn.arrive.bind(standIn);
    standIn.arrive = () => { came.push(inside.nativeEntries.find(({ object }) => object === standIn)?.solids[0]?.elementId ?? ""); return arrive(); };
  }
  page.pass(10);
  // A level's walls are one draw, so whoever is on that level is near all of them.
  expect(came.filter((id) => id.startsWith("floor-")).slice(0, 3)).toEqual([last, `floor-${ROOMS - 2}`, `floor-${ROOMS - 3}`]);
  expect(waiting()).toHaveLength(0);
  expect(inside.nativeEntries.map(({ solids }) => solids[0]?.elementId)).toEqual(order);
  expect(inside.nativeRoot.children).toEqual(inside.nativeEntries.map(({ object }) => object));
  // Every line too, also of what is drawn on its own.
  const lined = inside.nativeRoot.children.filter((child) => (child instanceof SolidBatch ? child.edges : child.children.some((line) => line instanceof THREE.LineSegments)));
  expect(lined).toHaveLength(inside.nativeRoot.children.length);
  // The whole model's size was known all along.
  const whole = page.viewer.authoredBox();
  for (const side of ["min", "max"] as const) for (const axis of ["x", "y", "z"] as const) expect(Math.abs(box[side][axis] - whole[side][axis])).toBeLessThan(0.0025);
});

it("lets nobody fall through a floor or walk through a wall that isn't made yet", () => {
  page.viewer.setAuthored(building());
  const index = new ColliderSpatialIndex();
  index.rebuild([inside.nativeRoot]);
  for (const i of [20, 41, ROOMS - 1]) {
    expect(waits(`floor-${i}`)).toBe(true);
    const x = (i * SPACING_MM) / 1000;
    const down = ray(x + 2, 1.6, 0, [0, -1, 0], 3).intersectObjects(index.query(x + 2, 0, 0.3), false);
    expect(down[0]?.point.y).toBeCloseTo(0, 2);
    const ahead = ray(x + 2, 1.6, 0, [-1, 0, 0], 3).intersectObjects(index.query(x + 1, 0, 2), false);
    expect(ahead[0]?.point.x).toBeCloseTo(x + 0.1, 2);
    expect(waits(`floor-${i}`)).toBe(false);
    expect(interactionHit(down[0])?.object.parent).toBe(inside.nativeRoot);
  }
  // Only what was near was made.
  expect(waits("floor-30")).toBe(true);
  // What spare time opens is there just the same.
  expect(index.openNearest(0, 0, () => true)).toBe(true);
  expect(waiting()).toHaveLength(0);
  expect(ray(602, 1.6, 0, [0, -1, 0], 3).intersectObjects(index.query(602, 0, 0.3), false)[0]?.point.y).toBeCloseTo(0, 2);
});

it("finds by a click and by name what isn't made yet, as if it were", () => {
  const model = building();
  page.viewer.setAuthored(model);
  const casts = () => [ray(602, 30, 1, [0, -1, 0]), ray(700, 1, 0, [-1, 0, 0], 60), ray(-20, 1, 1, [1, 0, 0]), ray(602, 30, 500, [0, -1, 0]), ray(602, 30, 1, [0, -1, 0], 5)];
  const early = casts().map(seen);
  expect(inside.hidePartForPreview("floor-50").length).toBeGreaterThan(0);
  expect(waits("floor-50")).toBe(false);
  page.pass(10);
  expect(casts().map(seen)).toEqual(early);
  expect(early.map((hits) => hits.length > 0)).toEqual([true, true, true, false, false]);
});

it("has an edit at once, and what still waits goes on waiting", () => {
  const model = building();
  page.viewer.setAuthored(model);
  const before = waiting().length;
  expect(before).toBeGreaterThan(0);
  const near = model.elements[asElementId("floor-0")]!;
  page.viewer.setAuthored({ ...model, elements: { ...model.elements, "floor-0": { ...near, version: near.version + 1, thicknessMm: 300 } as BimElement } });
  expect(waits("floor-0")).toBe(false);
  expect(waiting()).toHaveLength(before);
  page.pass(10);
  expect(waiting()).toHaveLength(0);
  // An edit to a building that stands makes nobody wait, however large.
  page.viewer.setAuthored(model);
  page.viewer.setVisualStyle("shaded");
  expect(waiting()).toHaveLength(0);
});

it("retries an interrupted draw at the same camera position before exporting", async () => {
  page.viewer.setAuthored(building());
  const [pending] = waiting();
  if (!pending) throw new Error("Expected deferred geometry");
  jest.spyOn(pending, "arrive").mockImplementationOnce(() => { throw new Error("Interrupted draw"); });
  expect(() => inside.makeDraws()).toThrow("Interrupted draw");
  expect(waiting()).toContain(pending);
  expect(await inside.withFlythroughHost(() => Promise.resolve(waiting().length))).toBe(0);
  expect(inside.nativeRoot.children).toEqual(inside.nativeEntries.map(({ object }) => object));
});

it("goes on with the rest when one can't be drawn", () => {
  page.viewer.setAuthored(building());
  const [broken] = waiting();
  if (!broken) throw new Error("Expected deferred geometry");
  jest.spyOn(broken, "arrive").mockImplementation(() => { throw new Error("Can't be drawn"); });
  expect(() => inside.makeDraws()).toThrow("Can't be drawn");
  // The frames after it have the others, and a picture.
  for (let frame = 0; frame < 3; frame++) inside.makeDraws();
  expect(waiting()).toEqual([broken]);
});

it("shows what came a few times a second, not each by itself", () => {
  page.viewer.setAuthored(building());
  const before = waiting().length;
  let asked = 0;
  const now = jest.spyOn(performance, "now");
  try {
    now.mockReturnValue(1e6);
    inside.makeDraws(() => asked++ < 3);
    expect(waiting()).toHaveLength(before - 3);
    inside.renderDirty = false;
    inside.makeDraws(() => asked++ < 7);
    expect([waiting().length, inside.renderDirty]).toEqual([before - 6, false]);
    now.mockReturnValue(1e6 + 300);
    inside.makeDraws(() => asked++ < 11);
    expect([waiting().length, inside.renderDirty]).toEqual([before - 9, true]);
  } finally {
    now.mockRestore();
  }
});

it("is whole before a video, and a small building is at once", async () => {
  page.viewer.setAuthored(building());
  expect(await inside.withFlythroughHost(() => Promise.resolve(waiting().length))).toBe(0);
  page.viewer.setAuthored(building(3));
  expect(waiting()).toHaveLength(0);
});

it("asks for the shaders of what is still to come together with the first", () => {
  page.viewer.setAuthored(building());
  const [far] = waiting().slice(-1);
  const asked: THREE.Object3D[] = [];
  const renderer = { getRenderTarget: () => null, setRenderTarget() {}, compile(what: THREE.Object3D) { what.traverse((object) => asked.push(object)); } };
  const scene = new THREE.Scene();
  scene.add(far!);
  buildShaders(renderer as unknown as THREE.WebGLRenderer, scene, inside.perspective, null);
  expect(asked).toContain(far!.sample);
  const drawn = far!.arrive() as THREE.Mesh;
  const sample = far!.sample as THREE.Mesh;
  expect([sample.material, sample.receiveShadow, "isBatchedMesh" in sample]).toEqual([drawn.material, drawn.receiveShadow, "isBatchedMesh" in drawn]);
});

it("covers a tree with leaves when the tree comes", () => {
  page.viewer.setAuthored(building());
  const far = waiting().at(-1)!;
  coverWith((far.sample as THREE.Mesh).material as THREE.Material, {} as Tuft);
  inside.tuftsDue = false;
  far.arrive();
  expect(inside.tuftsDue).toBe(true);
});

it.each(["shaded_edges", "shaded"] as const)("opens a wall or a floor to a look inside that isn't made yet (%s)", (style) => {
  page.viewer.setVisualStyle(style);
  const model = building(), far = (ROOMS - 1) * SPACING_MM;
  const [wall, floor] = [model.elements[asElementId("wall-0")], model.elements[asElementId("floor-0")]] as const;
  if (wall?.kind !== "wall" || floor?.kind !== "slab") throw new Error("a wall and a floor should be there");
  // Two walls that are one mesh, on a level of their own.
  const upstairs = (id: string, x: number) => ({ ...wall, id: asElementId(id), levelId: asElementId("L2"), partition: { ...wall.partition, level: "L2" }, start: { x, y: -4000 }, end: { x, y: 4000 } });
  page.viewer.setAuthored({ ...model, elements: { ...model.elements, "up-a": upstairs("up-a", far), "up-b": upstairs("up-b", far + 5000) } as ModelState["elements"] });
  const up = page.viewer.authoredBox().max.y - 1, x = far / 1000;
  const spot: { now: InsideSpot | null } = { now: null };
  inside.aimInside = () => spot.now;
  inside.canDraw = () => true;
  inside.walkInside.start();
  const key = (type: "keydown" | "keyup") => window.dispatchEvent(new KeyboardEvent(type, { code: "Digit3" }));
  const step = () => { for (let i = 0; i < 2; i++) inside.walkInside.step(new THREE.Vector3(...(spot.now?.at.toArray() ?? [0, 0, 0]))); };
  for (const [id, at, way] of [["up-a", [x + 0.1, up, 1], [-1, 0, 0]], [`floor-${ROOMS - 3}`, [x - 38, 0, 1], [0, -1, 0]]] as const) {
    expect(waits(id)).toBe(true);
    const through = ray(at[0] - way[0] * 0.5, at[1] - way[1] * 0.5, at[2], [...way], 0.8);
    spot.now = { at: new THREE.Vector3(...at), way: new THREE.Vector3(...way) };
    key("keydown");
    step();
    expect(inside.walkInside.view()?.window?.opened.map(({ elementId }) => elementId)).toEqual([id]);
    expect(waits(id)).toBe(false);
    // Out of the building's drawing while it is open, and only this one of its mesh.
    expect(seen(through)).toHaveLength(0);
    if (id === "up-a") expect(seen(ray(x + 6, up, 1, [-1, 0, 0], 2))).not.toHaveLength(0);
    key("keyup");
    step();
    expect(seen(through)).not.toHaveLength(0);
  }
});

it("draws every line of a wall that was looked into before it had them", () => {
  const lines = () => {
    const found = inside.nativeRoot.children.find((child) => child.userData.group === "wall")?.children[0];
    return found instanceof THREE.LineSegments ? Array.from((found.geometry as THREE.BufferGeometry).getAttribute("position").array) : null;
  };
  page.viewer.setAuthored(building(3));
  const all = lines();
  expect(all?.length).toBeGreaterThan(0);
  page.viewer.setVisualStyle("shaded");
  page.viewer.setAuthored(building(0));
  page.viewer.setAuthored(building(3));
  expect(lines()).toBeNull();
  const restore = inside.hidePartForPreview("wall-1");
  expect(restore).toHaveLength(1);
  page.viewer.setVisualStyle("shaded_edges");
  page.pass(3);
  for (const show of restore) show();
  expect(lines()).toEqual(all);
});
