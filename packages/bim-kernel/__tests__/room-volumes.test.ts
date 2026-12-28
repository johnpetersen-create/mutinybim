/**
 * @jest-environment node
 *
 * The rooms of a building as volumes: floor, top and plan, and the same ones back after an edit elsewhere.
 */
import { asElementId, RoomVolumeReader, spaceExtentMm, type BimElement, type Level, type Space } from "../src";

const base = { version: 1, authoredRev: {} };
const box = (x: number, y: number, w: number, h: number) => [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }];
const level = (id: string, elevationMm: number) => ({ ...base, id: asElementId(id), kind: "level", name: id, elevationMm }) as unknown as Level;
const space = (id: string, levelId: string, outline: readonly object[], extra: object = {}) =>
  ({ ...base, id: asElementId(id), kind: "space", name: id, levelId, bounds: { kind: "outline", outline }, ...extra }) as unknown as Space;
const room = (id: string, levelName: string, outline: readonly object[], extra: object = {}) =>
  ({ ...base, id: asElementId(id), kind: "room", name: id, partition: { level: levelName, zone: "Z1", discipline: "architecture" }, outline, ...extra }) as unknown as BimElement;
const model = (...all: readonly BimElement[]) => Object.fromEntries(all.map((el) => [el.id, el])) as Readonly<Record<string, BimElement>>;

const L1 = level("L1", 0), L2 = level("L2", 3600);

it("reaches as high as a room says, else to the storey over it", () => {
  const stated = space("stated", "L1", box(0, 0, 4000, 5000), { ceilingHeightMm: 2700 });
  const open = space("open", "L1", box(5000, 0, 1000, 1000)), top = space("top", "L2", box(0, 0, 2000, 1000), { slabToSlabMm: 3000 });
  const elements = model(L1, L2, stated, open, top);
  const read = new RoomVolumeReader().read(elements);
  expect(read.map(({ id, floorMm, topMm, areaMm2 }) => [id, floorMm, topMm, areaMm2])).toEqual([["stated", 0, 2700, 20e6], ["top", 3600, 6600, 2e6], ["open", 0, 3600, 1e6]]);
  expect(spaceExtentMm(elements, open, [L1, L2])).toEqual({ floorMm: 0, topMm: 3600 });
});

it("counts a drawn room, but not twice when a space follows it", () => {
  const a = room("a", "L1", box(0, 0, 4000, 4000)), b = room("b", "L2", box(0, 0, 1000, 1000), { heightMm: 2500 });
  const follows = space("follows", "L1", [], { bounds: { kind: "rooms", roomIds: ["a"] } });
  expect(new RoomVolumeReader().read(model(L1, L2, a, b, follows)).map(({ id, floorMm, topMm }) => [id, floorMm, topMm])).toEqual([["follows", 0, 3600], ["b", 3600, 6100]]);
});

it("gives back the very same volumes after an edit elsewhere, and a new one only for the room that changed", () => {
  const a = space("a", "L1", box(0, 0, 4000, 4000)), b = space("b", "L1", box(5000, 0, 3000, 3000));
  const reader = new RoomVolumeReader(), first = reader.read(model(L1, L2, a, b));
  expect(reader.read(model(L1, L2, a, b, { ...base, id: asElementId("w"), kind: "wall" } as unknown as BimElement))).toBe(first);
  expect(reader.read(model(L1, L2, { ...a, name: "renamed" } as Space, b))).toBe(first);
  const moved = reader.read(model(L1, L2, a, space("b", "L1", box(5000, 0, 3000, 2000))));
  expect(moved).not.toBe(first);
  expect(moved[0]).toBe(first[0]);
  expect(moved[1]).not.toBe(first[1]);
  // A storey put in between lowers every top that was open to it, and nothing else.
  expect(reader.read(model(L1, L2, level("mid", 2000), a, b)).map(({ topMm }) => topMm)).toEqual([2000, 2000]);
});

it("leaves out what has no floor", () => {
  expect(new RoomVolumeReader().read(model(L1, space("thin", "L1", [{ x: 0, y: 0 }, { x: 1, y: 0 }]), room("none", "L1", [])))).toEqual([]);
});
