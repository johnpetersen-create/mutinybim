/**
 * @jest-environment node
 *
 * A floor is darker under a table and at the foot of a wall, in the rooms near the camera, and an edit touches only its own.
 */
import { asElementId, type BimElement } from "@permitzip/bim-kernel";
import * as THREE from "three";
import type { Solid } from "../src/native-geometry";
import { CELL_M } from "../src/room-cover";
import { RoomLight, type RoomsLit } from "../src/room-light";
import { MAP_WIDTH, SIDE } from "../src/room-map";

const base = { version: 1, authoredRev: {} };
const box = (x: number, y: number, w: number, h: number) => [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }];
const level = (n: number, elevationMm: number) => ({ ...base, id: asElementId(`L${n}`), kind: "level", name: `L${n}`, elevationMm }) as unknown as BimElement;
const space = (id: string, outline: readonly object[], levelId = "L1") =>
  ({ ...base, id: asElementId(id), kind: "space", name: id, levelId, bounds: { kind: "outline", outline }, ceilingHeightMm: 2700 }) as unknown as BimElement;
const model = (...all: readonly BimElement[]) => Object.fromEntries(all.map((el) => [el.id, el])) as Readonly<Record<string, BimElement>>;
/** Plan metres: its middle, how large it is, and from which height to which. */
const block = (id: string, [x, y]: readonly [number, number], [w, d]: readonly [number, number], [low, high]: readonly [number, number], extra: Partial<Solid> = {}): Solid =>
  ({ elementId: asElementId(id), version: 1, group: "furnishing", shape: "box", center: [x, (low + high) / 2, -y], size: [w, high - low, d], yaw: 0, ...extra });
/** The same as triangles. */
function meshed(solid: Solid): Solid {
  const geometry = new THREE.BoxGeometry(...solid.size), at = geometry.getAttribute("position"), { index } = geometry;
  return { ...solid, shape: "mesh", mesh: { positions: Float32Array.from(at.array), indices: Uint32Array.from(index?.array ?? []) } };
}
const DAY: RoomsLit = { version: 1, lamps: null, hung: null, drawn: () => false, level: () => 1, seen: new THREE.Color(), day: (sky, ground) => { sky.set(1, 1, 1); ground.set(1, 1, 1); }, fromAbove: 0.5 };

function open(elements: Readonly<Record<string, BimElement>>, solids: readonly Solid[]) {
  const rooms = new RoomLight(), { map, grid } = rooms;
  const eye = new THREE.Vector3();
  const look = (x: number, y: number) => rooms.light(eye.set(x, 1.6, -y), DAY);
  const set = (all: readonly Solid[], now = elements) => rooms.setModel(now, all);
  set(solids);
  look(2, 2);
  /** Of the ground floor there: how open it is, 0 to 1, and up to which height that holds. */
  const floorAt = (x: number, y: number) => {
    const at = ((Math.floor(-y / CELL_M) - map.originZ) * MAP_WIDTH + Math.floor(x / CELL_M) - map.originX) * 4;
    return { open: (map.data[at + 2] ?? 0) / 255, reach: (map.data[at + 3] ?? 0) / 100 };
  };
  return { rooms, map, grid, eye, look, set, floorAt, cover: (more = () => true) => rooms.cover(eye, more), openAt: (x: number, y: number) => floorAt(x, y).open };
}

const ROOMS = model(level(1, 0), space("a", box(0, 0, 8000, 6000)), space("b", box(8200, 0, 8000, 6000)));
const TABLE = block("table", [4, 3], [1.6, 0.9], [0.72, 0.75]);
const WALL = block("wall", [8.1, 3], [0.2, 6], [0, 2.7]);

test.each([["a box", TABLE], ["triangles", meshed(TABLE)]])("a floor is darker under a table and at a wall, and open in the middle of a room (%s)", (_, table) => {
  const { cover, floorAt, openAt } = open(ROOMS, [table, WALL]);
  expect(openAt(4, 3)).toBe(1);
  cover();
  expect(floorAt(4, 3).open).toBeLessThan(0.45);
  // Up to the underside: what stands on the table is in the light.
  expect(floorAt(4, 3).reach).toBeCloseTo(0.72, 1);
  expect(openAt(7.9, 3)).toBeGreaterThan(0.6);
  expect(openAt(7.9, 3)).toBeLessThan(0.85);
  expect(openAt(1.5, 3)).toBeGreaterThan(0.95);
  expect(openAt(4, 1.9)).toBeGreaterThan(openAt(4, 2.4));
});

test("a rug, a ceiling and what hangs high leave the floor as it was", () => {
  const { cover, openAt } = open(ROOMS, [block("rug", [4, 3], [2, 2], [0, 0.01]), block("ceiling", [4, 3], [8, 6], [2.7, 2.72]), block("duct", [4, 3], [8, 0.5], [2.2, 2.5]), block("pipe", [4, 3], [6, 0.05], [1, 1.05])]);
  cover();
  expect(openAt(4, 3)).toBe(1);
});

test("the foot of a wall is as dark where another floor starts a step up", () => {
  const { cover, map, floorAt } = open({ ...ROOMS, ...model(level(2, 400), space("stage", box(20000, 0, 4000, 4000), "L2")) }, [TABLE]);
  cover();
  const { open: under } = floorAt(4, 3), at = ((Math.floor(-3 / CELL_M) - map.originZ) * MAP_WIDTH + SIDE + Math.floor(4 / CELL_M) - map.originX) * 4;
  expect((map.data[at + 2] ?? 0) / 255).toBe(under);
});

test("a table turned by a quarter is dark where it stands", () => {
  const { cover, openAt } = open(ROOMS, [{ ...TABLE, size: [3, 0.03, 0.6], yaw: Math.PI / 2 }]);
  cover();
  expect(openAt(4, 4.2)).toBeLessThan(0.7);
  expect(openAt(5.2, 3)).toBeGreaterThan(0.9);
});

test("work stops when time is up, goes on from there and ends the same", () => {
  const whole = open(ROOMS, [TABLE, WALL]), sliced = open(ROOMS, [TABLE, WALL]);
  whole.cover();
  let turns = 0;
  do {
    let steps = 3;
    sliced.cover(() => steps-- > 0);
    turns++;
  } while (sliced.rooms.covering && turns < 10_000);
  expect(turns).toBeGreaterThan(10);
  expect(Buffer.from(sliced.map.data).equals(Buffer.from(whole.map.data))).toBe(true);
});

test("a shape that comes later darkens its floor, and only its own room is worked out again", () => {
  const { map, cover, look, set, openAt, grid } = open(ROOMS, [WALL]);
  cover();
  look(2, 2);
  grid.texture.onUpdate?.(grid.texture);
  const [a, b] = map.rooms.map((room) => room.cover);
  set([WALL, block("late", [2, 3], [1.6, 0.9], [0.72, 0.75])]);
  // What was known shows until the new is there.
  look(2, 2);
  expect(openAt(2, 3)).toBeGreaterThan(0.95);
  cover();
  expect(openAt(2, 3)).toBeLessThan(0.45);
  expect(map.rooms.map((room) => room.cover === a || room.cover === b)).toEqual([false, true]);
  // And only its cells are sent.
  look(2, 2);
  expect(grid.texture.updateRanges.length).toBeGreaterThan(0);
  expect(grid.texture.updateRanges.reduce((n, { count }) => n + count / 4, 0)).toBeLessThan(SIDE * 60);
  set([WALL]);
  cover();
  expect(openAt(2, 3)).toBeGreaterThan(0.95);
});

test("shapes that come in many turns, while the floors are being worked out, end as if they had all been there", () => {
  const all = Array.from({ length: 30 }, (_, i) => block(`t${i}`, [1 + (i % 10) * 1.5, 1 + Math.floor(i / 10) * 2], [0.8, 0.8], [0.7, 0.75]));
  const late = open(ROOMS, []), whole = open(ROOMS, all);
  whole.cover();
  for (let n = 1; n <= all.length; n++) {
    late.set(all.slice(0, n));
    let steps = 40;
    late.cover(() => steps-- > 0);
  }
  late.cover();
  expect(Buffer.from(late.map.data).equals(Buffer.from(whole.map.data))).toBe(true);
});

test("nothing is worked out again while nothing changes, and rooms far away wait until someone comes near", () => {
  const far = model(level(1, 0), space("a", box(0, 0, 8000, 6000)), space("far", box(52000, 0, 8000, 6000)));
  const { map, cover, look, set } = open(far, [TABLE]);
  cover();
  look(2, 2);
  expect(map.rooms.map((room) => room.cover !== null)).toEqual([true, false]);
  let asked = 0;
  expect(cover(() => { asked++; return true; })).toBe(false);
  expect(asked).toBe(0);
  // Going about looks at the rooms, never at all the shapes of the model again.
  const shapes = [TABLE];
  let read = 0;
  shapes[Symbol.iterator] = () => { read++; return [TABLE][Symbol.iterator](); };
  set(shapes);
  for (const x of [2, 7, 12, 30]) {
    look(x, 2);
    cover();
  }
  expect(read).toBe(1);
  expect(map.rooms.map((room) => room.cover !== null)).toEqual([true, true]);
});

test.each([["just begun", 0], ["halfway through a room", 1]])("a picture taken from elsewhere gets its own floors, with the walk's work %s", (_, begun) => {
  const { rooms, map, cover, look } = open(model(level(1, 0), space("a", box(0, 0, 8000, 6000)), space("far", box(52000, 0, 8000, 6000))), [TABLE, block("desk", [56, 3], [1.6, 0.9], [0.72, 0.75])]);
  let steps = begun;
  cover(() => steps-- > 0);
  // Another camera has a place of its own, so the walk's still says where the walk is.
  const other = new THREE.Vector3(56, 1.6, -3);
  rooms.cover(other, () => true);
  expect(map.rooms[1]?.cover).not.toBeNull();
  const taken = Buffer.from(map.data);
  rooms.cover(other, () => true);
  expect(Buffer.from(map.data).equals(taken)).toBe(true);
  // And the walk, which never moved, goes on where it was.
  look(2, 2);
  cover();
  expect(map.rooms.map((room) => room.cover !== null)).toEqual([true, true]);
});
