/**
 * @jest-environment jsdom
 *
 * A walk lights each room by itself, for the host and for a guest, and starting one builds no shader again.
 * The whole viewer runs here.
 */
import { DEFAULT_SETTINGS, playCopy, type BimElement, type ModelState, type ViewElement } from "@permitzip/bim-kernel";
import * as THREE from "three";
import type { RoomLight } from "../src/room-light";
import type { SceneLightEmitter } from "../src/scene-lighting";
import { ModelViewer3D } from "../src/viewer";
import { headlessViewer } from "./headless-viewer";

jest.mock("three", () => jest.requireActual("./headless-viewer").headlessThree(jest.requireActual("three")));
jest.mock("@thatopen/fragments", () => jest.requireActual("./headless-viewer").headlessFragments());

const base = { version: 1, authoredRev: {} };
const box = (x: number, y: number, w: number, h: number) => [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }];
const space = (id: string, x: number) => ({ ...base, id, kind: "space", name: id, number: "", levelId: "L1", bounds: { kind: "outline", outline: box(x, 0, 5000, 5000) }, ceilingHeightMm: 2700, origin: { kind: "drawn" } });
const lamp: SceneLightEmitter = {
  id: "lamp", elementId: "lamp", positionMm: [2500, 2500, 2700], direction: [0, 0, -1], intensityCandela: 1500, lumens: 4000, colorHex: 0xfff8ee, beamAngleDeg: 110, penumbra: 0.7,
  rangeMm: 4400, floorElevationMm: 0, apertureMm: [1200, 600], apertureShape: "rect", mountKind: "ceiling", emitterRole: "standard", activeInNormal: true,
};
const model = (...rooms: readonly object[]): ModelState => {
  const all = [{ ...base, id: "L1", kind: "level", name: "Level 1", elevationMm: 0 }, { id: "view", kind: "view", name: "view", viewType: "three_d", cropMin: { x: -9000, y: -9000 }, cropMax: { x: 19000, y: 9000 }, props: { cropView: false } }, ...rooms] as unknown as BimElement[];
  return { modelId: "rooms", revision: 0, elements: Object.fromEntries(all.map((el) => [el.id, el])), connections: [], settings: DEFAULT_SETTINGS } as unknown as ModelState;
};

let dispose = () => {};
afterEach(() => dispose());

function opened(shown: ModelState) {
  const made = headlessViewer(ModelViewer3D);
  ({ dispose } = made);
  const { viewer, pass } = made;
  viewer.setCategoryView(shown.elements["view" as ViewElement["id"]] as ViewElement);
  viewer.setAuthored(shown);
  viewer.setLightEmitters([lamp]);
  const inside = viewer as unknown as { roomLight: RoomLight; scene: THREE.Scene };
  const { map, grid } = inside.roomLight;
  const lights = () => { let n = 0; inside.scene.traverse((o) => { if ((o as THREE.Light).isLight && o.visible) n++; }); return n; };
  const walk = () => { viewer.dropIntoGameWalk({ x: 2.5, y: 0, z: -2.5 }, { x: 0, y: 0, z: -1 }); pass(0.1); };
  const roomAt = (x: number) => map.rooms[map.slotAt(x, 1, -2.5) - 1]?.volume.id ?? null;
  return { viewer, pass, map, grid, lights, walk, roomAt };
}

test("rooms have a light of their own from the start of a walk to its end, and the map is there before it", () => {
  const { viewer, pass, grid, walk, roomAt } = opened(model(space("a", 0), space("b", 6000)));
  pass(0.1);
  expect([grid.shown, grid.parent !== null]).toEqual([false, true]);
  walk();
  expect([grid.shown, roomAt(2), roomAt(8)]).toEqual([true, "a", "b"]);
  // Standing still, nothing is sent again.
  pass(1);
  const { version } = grid.texture;
  pass(1);
  expect(grid.texture.version).toBe(version);
  viewer.setGameWalk(false);
  pass(0.1);
  expect([grid.shown, grid.parent !== null]).toEqual([false, true]);
});

test("a room that comes in during the walk is lit from then on", () => {
  const first = space("a", 0), { viewer, pass, walk, roomAt } = opened(model(first));
  walk();
  expect(roomAt(8)).toBeNull();
  viewer.setAuthored(model(first, space("b", 6000)));
  pass(0.1);
  expect([roomAt(2), roomAt(8)]).toEqual(["a", "b"]);
  viewer.setAuthored(model(space("b", 6000)));
  pass(0.1);
  expect([roomAt(2), roomAt(8)]).toEqual([null, "b"]);
});

test("a guest's rooms are lit as the host's are", () => {
  const host = model(space("a", 0), space("b", 6000)), seen = [host, playCopy(host, "view").model].map((shown) => {
    const { map, walk, roomAt } = opened(shown);
    walk();
    const out = { rooms: [roomAt(2), roomAt(8)], data: Buffer.from(map.data).toString("base64") };
    dispose();
    return out;
  });
  expect(seen[1]).toEqual(seen[0]);
  expect(seen[0]?.rooms).toEqual(["a", "b"]);
});
