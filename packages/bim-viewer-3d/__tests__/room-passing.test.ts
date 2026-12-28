/**
 * @jest-environment node
 *
 * By lamplight, light goes from one room to another where nothing is built between them.
 */
import { asElementId, type BimElement } from "@permitzip/bim-kernel";
import * as THREE from "three";
import { luminance } from "../src/adaptive-ink";
import type { Solid } from "../src/native-geometry";
import { RoomLight, type RoomsLit } from "../src/room-light";
import { LampGrid, type RoomLamp } from "../src/room-lamps";
import { EDGE_BEFORE_M, EDGE_REACH_STEP_M, EDGE_ROW, EDGE_STEP_M, EDGE_TEXELS, MAP_WIDTH, MOST_EDGES_OF_ROOM, TABLE_ROW } from "../src/room-map";
import { CELL_M } from "../src/room-cover";

const base = { version: 1, authoredRev: {} };
const make = (id: string, fields: object): BimElement => ({ ...base, id: asElementId(id), ...fields }) as unknown as BimElement;
const box = (x: number, y: number, w: number, h: number) => [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }];
const L1 = make("L1", { kind: "level", name: "L1", elevationMm: 0 });
const space = (id: string, outline: readonly object[]) => make(id, { kind: "space", name: id, levelId: "L1", bounds: { kind: "outline", outline }, ceilingHeightMm: 2700 });
const wall = (id: string, x0: number, y0: number, x1: number, y1: number) =>
  make(id, { kind: "wall", start: { x: x0, y: y0 }, end: { x: x1, y: y1 }, thickness: 100, height: 3000, wallType: "", partition: { level: "L1", zone: "", discipline: "" } });
const model = (...all: readonly BimElement[]): Readonly<Record<string, BimElement>> => Object.fromEntries([L1, ...all].map((el) => [el.id, el]));

const HUNG: RoomLamp = { pos: [2.5, 2.7, -2], mountM: 2.7, intensity: 40, colorHex: 0xffffff, whiteness: 1, group: 0 };
const DAY = 0.02;

function house(elements: Readonly<Record<string, BimElement>>, hung: readonly RoomLamp[] | null = [HUNG]) {
  const rooms = new RoomLight(), { map } = rooms;
  let level = 1, version = 0, grid: LampGrid<RoomLamp> | null = null;
  if (hung) {
    grid = new LampGrid(4);
    for (const lamp of hung) grid.add(lamp.pos[0], lamp.pos[2], lamp);
  }
  const drawn = new Set<RoomLamp>();
  const look = (x = 2, y = 2) => {
    const lit: RoomsLit = { version, lamps: grid, hung: grid, drawn: (lamp) => drawn.has(lamp), level: () => level, seen: new THREE.Color(1, 1, 1), day: (sky, ground) => { sky.setScalar(DAY); ground.setScalar(DAY); }, fromAbove: 0.6 };
    rooms.light(new THREE.Vector3(x, 1.6, -y), lit);
  };
  rooms.setModel(elements);
  look();
  const { data } = map;
  const texel = (at: number) => [0, 1, 2, 3].map((k) => data[at * 4 + k] ?? 0) as [number, number, number, number];
  const lightAt = (at: number): number => {
    const [r, g, b, power] = texel(at);
    return power === 0 ? 0 : (luminance(new THREE.Color().setRGB(r / 255, g / 255, b / 255)) * 2 ** (power - 128));
  };
  const room = (id: string) => (TABLE_ROW + 1) * MAP_WIDTH + (map.rooms.find(({ volume }) => volume.id === id)?.slot ?? 0) * 4;
  const edgesOf = (id: string) => {
    const [, , b, a] = texel(room(id) + 3), first = b + (a & 15) * 256;
    return Array.from({ length: a >> 4 }, (_, i) => {
      const at = EDGE_ROW * MAP_WIDTH + (first + i) * EDGE_TEXELS, ends = [texel(at), texel(at + 1)];
      return {
        x: ends.map(([p, q]) => (p + q * 256) * EDGE_STEP_M - EDGE_BEFORE_M + map.originX * CELL_M),
        y: ends.map(([, , p, q]) => -((p + q * 256) * EDGE_STEP_M - EDGE_BEFORE_M + map.originZ * CELL_M)),
        reach: texel(at + 2)[2] * EDGE_REACH_STEP_M,
        light: lightAt(at + 3),
      };
    });
  };
  return { rooms, map, look, edgesOf, drawn, skyOf: (id: string) => lightAt(room(id)), change: (to: number) => { level = to; version++; } };
}

// A lit lobby, a stair with no lamp beside it, and a store behind the stair.
const lobby = space("lobby", box(0, 0, 5000, 4000)), stair = space("stair", box(5000, 0, 2000, 4000)), store = space("store", box(7000, 0, 2000, 4000));
const behind = wall("behind", 7000, 0, 7000, 4000);

it("lights a stair with no lamp from the lobby it is open to, and not the store behind its wall", () => {
  const { skyOf } = house(model(lobby, stair, store, behind));
  expect(skyOf("stair")).toBeGreaterThan(5 * DAY);
  expect(skyOf("stair")).toBeLessThan(skyOf("lobby"));
  expect(skyOf("store")).toBe(0);
  // With a wall at its foot it is as dark as it was.
  const shut = house(model(lobby, stair, store, behind, wall("foot", 5000, 0, 5000, 4000)));
  expect(shut.skyOf("stair")).toBe(0);
  expect(shut.edgesOf("lobby")).toEqual([]);
  expect(shut.skyOf("lobby")).toBe(skyOf("lobby"));
});

it("passes light on from room to room, less in each", () => {
  const { skyOf } = house(model(lobby, stair, store));
  expect(skyOf("store")).toBeGreaterThan(DAY);
  expect(skyOf("store")).toBeLessThan(skyOf("stair"));
});

it("has the same light on the line in both rooms, between theirs, and is felt farther into the darker one", () => {
  const { edgesOf, skyOf } = house(model(lobby, stair, store, behind)), [inLobby] = edgesOf("lobby"), [inStair] = edgesOf("stair");
  expect(edgesOf("lobby")).toHaveLength(1);
  expect(inLobby?.light).toBe(inStair?.light);
  expect(inLobby?.light).toBeGreaterThan(skyOf("stair"));
  expect(inLobby?.light).toBeLessThan(skyOf("lobby"));
  expect(inStair?.reach).toBeCloseTo(4 * (inLobby?.reach ?? 0), 0);
  for (const { x, y } of [inLobby, inStair].flatMap((edge) => edge ?? [])) {
    expect(x.map((m) => m.toFixed(2))).toEqual(["5.00", "5.00"]);
    expect(y.map((m) => m.toFixed(1)).sort()).toEqual(["0.0", "4.0"]);
  }
});

it("follows the lamps, and gives a dark room the same light whichever lamps are drawn", () => {
  const { change, look, skyOf, drawn } = house(model(lobby, stair, store, behind)), before = skyOf("stair");
  drawn.add(HUNG);
  change(1);
  look();
  expect(skyOf("stair")).toBe(before);
  change(0);
  look();
  expect(skyOf("stair")).toBeCloseTo(DAY, 3);
});

it("changes nothing by day, when every room has the same light", () => {
  const { grid, map } = house(model(lobby, stair), null).rooms;
  expect(grid.boundingBox.max.z).toBe(0);
  expect(map.edges).toEqual([]);
  expect(house(model(lobby, stair)).rooms.grid.boundingBox.max.z).toBe(1);
});

it("takes a wall that is put up at once, and asks nothing of the model as someone walks", () => {
  const { rooms, map, look, skyOf, edgesOf } = house(model(lobby, stair, store, behind)), edges = map.edges;
  const read = jest.spyOn((rooms as unknown as { edges: { read(): unknown } }).edges, "read");
  look(4, 1);
  look(6, 3);
  expect(read).not.toHaveBeenCalled();
  expect(map.edges).toBe(edges);
  rooms.setModel(model(lobby, stair, store, behind, wall("foot", 5000, 0, 5000, 4000)), [] as Solid[]);
  look(6, 3);
  expect(read).toHaveBeenCalledTimes(1);
  expect(edgesOf("stair")).toEqual([]);
  expect(skyOf("stair")).toBe(0);
});

it("sends what is new row by row, as three.js can take it", () => {
  const { rooms, look } = house(model(lobby, stair, store, behind)), { texture } = rooms.grid;
  texture.onUpdate?.(texture);
  rooms.setModel(model(lobby, stair, store, behind, wall("foot", 5000, 0, 5000, 4000)));
  look();
  // The rooms stayed the same, so not all of the picture is sent.
  expect(texture.updateRanges.length).toBeGreaterThan(0);
  for (const { start, count } of texture.updateRanges) expect(Math.floor((start + count - 1) / 4 / MAP_WIDTH)).toBe(Math.floor(start / 4 / MAP_WIDTH));
});

it("shows the widest of a hall's many open edges, each in both of its rooms", () => {
  const hall = space("hall", box(0, 4000, 24000, 6000)), bays = Array.from({ length: 12 }, (_, i) => space(`bay${i}`, box(i * 2000, 0, 1000 + i * 80, 4000)));
  const { edgesOf, skyOf } = house(model(hall, ...bays), [{ ...HUNG, pos: [6, 2.7, -7] }]);
  expect(edgesOf("hall")).toHaveLength(MOST_EDGES_OF_ROOM);
  expect(bays.map(({ id }) => edgesOf(id).length)).toEqual([0, 0, 0, 0, 1, 1, 1, 1, 1, 1, 1, 1]);
  // One that has no place left still gets its light.
  expect(skyOf("bay0")).toBeGreaterThan(DAY);
});
