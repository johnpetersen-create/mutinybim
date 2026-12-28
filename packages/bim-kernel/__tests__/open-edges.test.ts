/**
 * @jest-environment node
 *
 * Where two rooms meet with nothing built between them.
 */
import { asElementId, OpenEdgeReader, RoomVolumeReader, type BimElement, type OpenEdge } from "../src";

type Elements = Readonly<Record<string, BimElement>>;
const base = { version: 1, authoredRev: {} };
const make = (id: string, fields: object): BimElement => ({ ...base, id: asElementId(id), ...fields }) as unknown as BimElement;
const box = (x: number, y: number, w: number, h: number) => [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }];
const L1 = make("L1", { kind: "level", name: "L1", elevationMm: 0 }), L2 = make("L2", { kind: "level", name: "L2", elevationMm: 3000 });
const space = (id: string, outline: readonly object[], levelId = "L1", ceilingHeightMm = 2700) => make(id, { kind: "space", name: id, levelId, bounds: { kind: "outline", outline }, ceilingHeightMm });
const wall = (id: string, x0: number, y0: number, x1: number, y1: number, extra: object = {}) =>
  make(id, { kind: "wall", start: { x: x0, y: y0 }, end: { x: x1, y: y1 }, thickness: 200, height: 3000, wallType: "", partition: { level: "L1", zone: "", discipline: "" }, ...extra });
const hole = (id: string, hostId: string, openingType: string, offset: number, width: number, extra: object = {}) =>
  make(id, { kind: "opening", hostId, openingType, offset, width, height: 2100, mark: id, values: { "opening.sill_mm": 0 }, ...extra });
const model = (...all: readonly BimElement[]): Elements => Object.fromEntries([L1, L2, ...all].map((el) => [el.id, el]));

const read = (elements: Elements): readonly OpenEdge[] => new OpenEdgeReader().read(elements, new RoomVolumeReader().read(elements));
/** Each as [rooms, where along x and y from and to, heights], the lower end first. */
const words = (edges: readonly OpenEdge[]): string[] =>
  edges.map(({ between, start, end, bottomMm, topMm }) => {
    const [p, q] = start.x - end.x || start.y - end.y ? [start, end].sort((a, b) => a.x - b.x || a.y - b.y) as [typeof start, typeof end] : [start, end];
    return `${between.join("-")} ${[p.x, p.y, q.x, q.y].map(Math.round).join(",")} ${bottomMm}..${topMm}`;
  }).sort();

// Two rooms side by side, along x = 5000.
const big = space("big", box(0, 0, 5000, 4000)), small = space("small", box(5000, 0, 3000, 4000));
const between = wall("w", 5000, 0, 5000, 4000);

it("finds the line between two rooms with no wall on it, once", () => {
  expect(words(read(model(big, small)))).toEqual(["small-big 5000,0,5000,4000 0..2700"]);
  const line = make("line", { kind: "space_separator", levelId: "L1", start: { x: 5000, y: 0 }, end: { x: 5000, y: 4000 } });
  expect(words(read(model(big, small, line)))).toEqual(["small-big 5000,0,5000,4000 0..2700"]);
});

it("finds none where a wall stands, also one set not to bound rooms", () => {
  expect(read(model(big, small, between))).toEqual([]);
  expect(read(model(big, small, { ...between, values: { room_bounding: false } } as BimElement))).toEqual([]);
  // Rooms drawn to the wall's faces.
  expect(read(model(space("a", box(0, 0, 4900, 4000)), space("b", box(5100, 0, 3000, 4000)), between))).toEqual([]);
});

it("takes rooms that are apart for walled, when no wall between them is in the model", () => {
  const apart = [space("a", box(0, 0, 4900, 4000)), space("b", box(5100, 0, 3000, 4000))];
  expect(read(model(...apart))).toEqual([]);
  expect(words(read(model(...apart, wall("w", 5000, 0, 5000, 2500))))).toEqual(["b-a 5100,2500,5100,4000 0..2700"]);
});

it("finds what a wall leaves free beside it, and over a low one", () => {
  expect(words(read(model(big, small, wall("w", 5000, 0, 5000, 2500))))).toEqual(["small-big 5000,2500,5000,4000 0..2700"]);
  expect(words(read(model(big, small, wall("w", 5000, 0, 5000, 4000, { height: 1000 }))))).toEqual(["small-big 5000,0,5000,4000 1000..2700"]);
});

it("finds a hole in a wall, to its head, but no door and no window", () => {
  const drawnToFaces = [space("a", box(0, 0, 4900, 4000)), space("b", box(5100, 0, 3000, 4000)), between];
  expect(words(read(model(...drawnToFaces, hole("h", "w", "cased_opening", 2000, 1800))))).toEqual(["b-a 5100,1100,5100,2900 0..2100"]);
  for (const filled of ["door", "window", "curtain_wall"]) expect(read(model(...drawnToFaces, hole("h", "w", filled, 2000, 1800)))).toEqual([]);
});

it("finds the open sides of a room drawn inside a larger one", () => {
  const stair = space("stair", box(1000, 1000, 2000, 2000));
  expect(words(read(model(big, stair, wall("w", 1000, 1000, 1000, 3000))))).toEqual(["stair-big 1100,1000,3000,1000 0..2700", "stair-big 1100,3000,3000,3000 0..2700", "stair-big 3000,1000,3000,3000 0..2700"]);
});

it("meets the rooms of two storeys beside a tall one, and a wall of the storey below that stands as high", () => {
  const upper = space("upper", box(0, 0, 5000, 4000), "L2"), tall = space("tall", box(5000, 0, 3000, 4000), "L1", 6000);
  expect(words(read(model(big, upper, tall)))).toEqual(["tall-big 5000,0,5000,4000 0..2700", "tall-upper 5000,0,5000,4000 3000..5700"]);
  expect(read(model(big, upper, tall, wall("w", 5000, 0, 5000, 4000, { height: 6000 })))).toEqual([]);
  // Rooms over one another don't meet at an edge.
  expect(read(model(big, space("over", box(0, 0, 4000, 4000), "L2")))).toEqual([]);
});

it("takes a round edge as a few straight ones", () => {
  const round = Array.from({ length: 48 }, (_, i) => ({ x: 2500 + 1500 * Math.cos((i * Math.PI) / 24), y: 2000 + 1500 * Math.sin((i * Math.PI) / 24) }));
  const edges = read(model(big, space("round", round)));
  expect(edges.length).toBeGreaterThan(3);
  expect(edges.length).toBeLessThan(14);
  const total = edges.reduce((sum, { start, end }) => sum + Math.hypot(end.x - start.x, end.y - start.y), 0);
  expect(total).toBeGreaterThan(9000);
});

describe("as the model changes", () => {
  // A row of forty pairs of rooms, each pair with a line between its two and walls round it.
  const pairs = Array.from({ length: 40 }, (_, i) => {
    const x = i * 12000;
    return [space(`a${i}`, box(x, 0, 5000, 4000)), space(`b${i}`, box(x + 5000, 0, 3000, 4000)), wall(`w${i}`, x + 8000, 0, x + 8000, 4000)];
  }).flat();

  it("gives the same list back after an edit elsewhere, without reading a room", () => {
    const rooms = new RoomVolumeReader(), edges = new OpenEdgeReader(), before = model(...pairs), first = edges.read(before, rooms.read(before));
    expect(first).toHaveLength(40);
    const after = { ...before, note: make("note", { kind: "text", text: "x" }) };
    expect(edges.read(after, rooms.read(after))).toBe(first);
    expect(edges.readCount).toBe(0);
  });

  it("reads only the rooms by a wall that is put up, opened or taken away", () => {
    const rooms = new RoomVolumeReader(), edges = new OpenEdgeReader(), plain = model(...pairs), first = edges.read(plain, rooms.read(plain));
    const walled = { ...plain, mid: wall("mid", 5000, 0, 5000, 4000) }, second = edges.read(walled, rooms.read(walled));
    expect(second).toHaveLength(39);
    expect(edges.readCount).toBeLessThanOrEqual(3);
    expect(second[0]).toBe(first.find(({ between: [id] }) => id === second[0]?.between[0]));
    const opened = { ...walled, h: hole("h", "mid", "opening", 2000, 1800) };
    expect(edges.read(opened, rooms.read(opened))).toHaveLength(40);
    expect(edges.readCount).toBeLessThanOrEqual(3);
    expect(edges.read(walled, rooms.read(walled))).toHaveLength(39);
    expect(words(edges.read(plain, rooms.read(plain)))).toEqual(words(first));
  });
});
