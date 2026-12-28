/**
 * @jest-environment node
 *
 * Each room near the camera has a light of its own: which room a place is in, and what lights it.
 */
import { asElementId, type BimElement } from "@permitzip/bim-kernel";
import * as THREE from "three";
import { luminance } from "../src/adaptive-ink";
import { SunCsmController } from "../src/csm-shadows";
import { RoomLight } from "../src/room-light";
import { MAP_WIDTH, STOREYS, TABLE_ROW } from "../src/room-map";
import { readRoomLight } from "../src/room-shader";
import { environmentLight } from "../src/procedural-textures";
import { SCENE_LIGHTING_PRESETS, SceneLightingController, type SceneLightEmitter, type ScenePresetConfig } from "../src/scene-lighting";

const base = { version: 1, authoredRev: {} };
const box = (x: number, y: number, w: number, h: number) => [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }];
const level = (n: number, elevationMm: number) => ({ ...base, id: asElementId(`L${n}`), kind: "level", name: `L${n}`, elevationMm }) as unknown as BimElement;
const space = (id: string, levelId: string, outline: readonly object[], extra: object = {}) =>
  ({ ...base, id: asElementId(id), kind: "space", name: id, levelId, bounds: { kind: "outline", outline }, ...extra }) as unknown as BimElement;
const model = (...all: readonly BimElement[]) => Object.fromEntries(all.map((el) => [el.id, el])) as Readonly<Record<string, BimElement>>;
const wall = (id: string, x0: number, y0: number, x1: number, y1: number) =>
  ({ ...base, id: asElementId(id), kind: "wall", start: { x: x0, y: y0 }, end: { x: x1, y: y1 }, thickness: 100, height: 3000, wallType: "", partition: { level: "L1", zone: "", discipline: "" } }) as unknown as BimElement;
const lamp = (id: string, xMm: number, yMm: number): SceneLightEmitter => ({
  id, elementId: id, positionMm: [xMm, yMm, 2700], direction: [0, 0, -1], intensityCandela: 1500, lumens: 4000, colorHex: 0xfff8ee, beamAngleDeg: 110, penumbra: 0.7,
  rangeMm: 4400, floorElevationMm: 0, apertureMm: [1200, 600], apertureShape: "rect", mountKind: "ceiling", emitterRole: "standard", activeInNormal: true,
});
const EVENING: ScenePresetConfig = { ...SCENE_LIGHTING_PRESETS.evening, lightsRooms: true };

function lit(elements: Readonly<Record<string, BimElement>>, emitters: readonly SceneLightEmitter[] = [], cfg = EVENING, quality: "draft" | "standard" = "standard") {
  const renderer = { toneMappingExposure: 1 } as THREE.WebGLRenderer, scene = new THREE.Scene();
  const controller = new SceneLightingController(renderer, scene, new THREE.HemisphereLight(), new THREE.DirectionalLight(), new THREE.DirectionalLight(), new THREE.Group(), new THREE.Texture(), new THREE.Color(0xffffff));
  controller.setEmitters(emitters, true, quality);
  controller.applyCustomConfig(cfg, { is3d: true, shadowsEnabled: true, renderQuality: quality });
  const rooms = new RoomLight(), { map, grid } = rooms, camera = new THREE.PerspectiveCamera(75, 1.6, 0.05, 500);
  rooms.setModel(elements);
  /** Draw a picture from here, plan metres. How many texels it sends to the graphics card. */
  const look = (x: number, y: number, z = 1.6) => {
    camera.position.set(x, z, -y);
    camera.updateMatrixWorld();
    controller.updateCameraFocus(camera, new THREE.Vector3(x, z, -y));
    const { version } = grid.texture;
    rooms.light(camera.position, controller.roomsLit());
    const { updateRanges } = grid.texture;
    const sent = grid.texture.version === version ? 0 : updateRanges.length === 0 ? Infinity : updateRanges.reduce((n, { count }) => n + count / 4, 0);
    grid.texture.clearUpdateRanges();
    if (sent > 0) grid.texture.onUpdate?.(grid.texture);
    return sent;
  };
  const nameAt = (x: number, y: number, z: number) => map.rooms[map.slotAt(x, z, -y) - 1]?.volume.id ?? null;
  /** The light on a floor there, and on a ceiling. */
  const lightAt = (x: number, y: number, z: number) => {
    const slot = map.slotAt(x, z, -y), texel = (n: number) => {
      const at = ((TABLE_ROW + 1) * MAP_WIDTH + slot * 4 + n) * 4, scale = 2 ** ((map.data[at + 3] ?? 0) - 128) / 255;
      return new THREE.Color().setRGB((map.data[at] ?? 0) * scale, (map.data[at + 1] ?? 0) * scale, (map.data[at + 2] ?? 0) * scale);
    };
    return slot === 0 ? null : { floor: luminance(texel(0)), ceiling: luminance(texel(1)) };
  };
  return { scene, controller, rooms, map, grid, look, nameAt, lightAt };
}

const HOUSE = model(level(1, 0), level(2, 3000), space("hall", "L1", box(0, 0, 8000, 6000), { ceilingHeightMm: 2700 }), space("closet", "L1", box(6000, 0, 2000, 2000), { ceilingHeightMm: 2400 }),
  wall("w1", 6000, 0, 6000, 2000), wall("w2", 6000, 2000, 8000, 2000), space("other", "L1", box(8200, 0, 4000, 6000)), space("up", "L2", box(0, 0, 8000, 6000), { ceilingHeightMm: 2500 }));

describe("which room a place is in", () => {
  it("goes by plan and height, the smaller room where two overlap", () => {
    const { look, nameAt } = lit(HOUSE);
    look(4, 3);
    expect([nameAt(3, 3, 0.15), nameAt(7, 1, 1), nameAt(10, 3, 1), nameAt(3, 3, 3.2)]).toEqual(["hall", "closet", "other", "up"]);
    // Over a ceiling, over the roof, outdoors and on an outer face.
    expect([nameAt(3, 3, 2.8), nameAt(3, 3, 5.7), nameAt(-3, 3, 1), nameAt(-0.3, 3, 1)]).toEqual([null, null, null, null]);
  });

  it("carries a floor on under a door, up to its middle", () => {
    const { look, nameAt } = lit(HOUSE);
    look(4, 3);
    expect([nameAt(8.05, 3, 0.15), nameAt(8.15, 3, 0.15)]).toEqual(["hall", "other"]);
  });

  it("has a tall room on every storey it goes through", () => {
    const { look, nameAt } = lit(model(level(1, 0), level(2, 3000), space("atrium", "L1", box(0, 0, 5000, 5000), { ceilingHeightMm: 6000 }), space("up", "L2", box(5000, 0, 5000, 5000))));
    look(2, 2);
    expect([nameAt(2, 2, 1), nameAt(2, 2, 5), nameAt(7, 2, 5), nameAt(2, 2, 6.2)]).toEqual(["atrium", "atrium", "up", null]);
  });

  it("shows the storeys near the camera in a tower, and moves along a long building", () => {
    const tower = model(...Array.from({ length: 30 }, (_, i) => [level(i, i * 3000), space(`r${i}`, `L${i}`, box(0, 0, 8000, 8000))]).flat());
    const high = lit(tower);
    high.look(4, 4, 61.6);
    expect(high.nameAt(4, 4, 61)).toBe("r20");
    expect(high.map.rooms.length).toBeLessThanOrEqual(STOREYS + 1);
    expect(high.look(4, 4, 62)).toBe(0);
    high.look(4, 4, 1.6);
    expect(high.nameAt(4, 4, 1)).toBe("r0");

    const long = lit(model(level(1, 0), ...Array.from({ length: 40 }, (_, i) => space(`r${i}`, "L1", box(i * 10000, 0, 10000, 8000)))));
    long.look(5, 4);
    expect([long.nameAt(5, 4, 1), long.nameAt(355, 4, 1)]).toEqual(["r0", null]);
    long.look(355, 4);
    expect([long.nameAt(5, 4, 1), long.nameAt(355, 4, 1)]).toEqual([null, "r35"]);
    // From far off it stays on the building.
    long.look(-500, 4);
    expect(long.nameAt(5, 4, 1)).toBe("r0");
  });
});

describe("what lights a room", () => {
  const LAMPS = [lamp("a", 2000, 3000), lamp("b", 4000, 3000)];

  it("is lit by its own lamps, from wherever it is seen, and the room beside it isn't", () => {
    const { look, lightAt } = lit(HOUSE, LAMPS);
    look(4, -30);
    const outside = { hall: lightAt(3, 3, 1), other: lightAt(10, 3, 1) };
    expect(outside.hall?.floor).toBeGreaterThan(1.5 * (outside.other?.floor ?? Infinity));
    look(10, 3);
    expect(lightAt(3, 3, 1)).toEqual(outside.hall);
    expect(lightAt(10, 3, 1)).toEqual(outside.other);
  });

  it("goes dark with its lamps, and only that room is sent anew", () => {
    const { controller, look, lightAt } = lit(HOUSE, LAMPS);
    look(4, 3);
    const before = lightAt(3, 3, 1), other = lightAt(10, 3, 1);
    expect(look(4, 3)).toBe(0);
    controller.setEmitterStates(() => "off", new Set(["a", "b"]), true, "standard");
    expect(look(4, 3)).toBe(2);
    expect(lightAt(3, 3, 1)?.floor).toBeLessThan((before?.floor ?? 0) / 1.5);
    expect(lightAt(10, 3, 1)).toEqual(other);
  });

  it("gives the space over an open room its light, and leaves a room without lamps the scene's", () => {
    const deck = { ...base, id: asElementId("deck"), kind: "slab", levelId: "L2", partition: { level: "L2", zone: "Z1", discipline: "structure" }, thickness: 200, outline: box(-500, -500, 20000, 8000) } as unknown as BimElement;
    const plenum = [level(3, 2700), space("over", "L3", box(0, 0, 8000, 6000), { ceilingHeightMm: 700 })];
    const { look, lightAt, nameAt } = lit({ ...HOUSE, L2: level(2, 4000), ...model(deck, ...plenum) }, LAMPS);
    look(4, 3);
    expect(nameAt(3, 3, 3)).toBe("over");
    expect(lightAt(3, 3, 3)).toEqual(lightAt(3, 3, 1));
    expect(lightAt(10, 3, 1)?.floor).toBe(0);
  });

  it("counts in full the lamps that get no light of their own", () => {
    // More lamps than the few that shine for real, in a room of their own far from the camera.
    const many = Array.from({ length: 40 }, (_, i) => lamp(`n${i}`, 500 + (i % 10) * 800, 500 + Math.floor(i / 10) * 1500));
    const far = lit(HOUSE, [...many, lamp("x", 10200, 3000)]);
    far.look(2, 3);
    const alone = lit(HOUSE, [lamp("x", 10200, 3000)]);
    alone.look(2, 3);
    expect(far.lightAt(10, 3, 1)?.floor).toBeGreaterThan(1.3 * (alone.lightAt(10, 3, 1)?.floor ?? Infinity));
  });

  it("keeps the day's light in every room, and stays off where rooms have no light of their own", () => {
    const day = lit(HOUSE, LAMPS, { ...SCENE_LIGHTING_PRESETS.noon, lightsRooms: true });
    day.look(4, 3);
    expect(day.lightAt(3, 3, 1)).toEqual(day.lightAt(10, 3, 1));
    expect(day.lightAt(3, 3, 1)?.floor).toBeGreaterThan(0.3);
    const plain = lit(HOUSE, LAMPS, SCENE_LIGHTING_PRESETS.evening);
    expect(plain.look(4, 3)).toBe(0);
    expect(plain.grid.shown).toBe(false);
  });

  it("has the same day in it from every spot, at every quality, and when the picture of the surroundings comes late", () => {
    const NOON = { ...SCENE_LIGHTING_PRESETS.noon, lightsRooms: true };
    /** On a floor, with what the picture of the surroundings puts there itself. */
    const onFloor = ({ look, map, scene, controller }: ReturnType<typeof lit>, x: number) => {
      look(x, 3);
      const slot = map.slotAt(3, 1, -3), at = ((TABLE_ROW + 1) * MAP_WIDTH + slot * 4) * 4, scale = 2 ** ((map.data[at + 3] ?? 0) - 128) / 255;
      const light = new THREE.Color().setRGB((map.data[at] ?? 0) * scale, (map.data[at + 1] ?? 0) * scale, (map.data[at + 2] ?? 0) * scale);
      if (scene.environment) light.add(environmentLight("day").up.clone().multiplyScalar(NOON.envIntensity * controller.leftInRooms()));
      return light.toArray();
    };
    const good = lit(HOUSE, LAMPS, NOON), quick = lit(HOUSE, LAMPS, NOON, "draft");
    const seen = [onFloor(good, 4), onFloor(quick, 4)];
    quick.scene.environment = new THREE.Texture();
    seen.push(onFloor(quick, 4));
    for (const { controller } of [quick, good]) controller.setWalking(true);
    for (const [share, x] of [[0, 4], [0.6, 1], [1, -8], [0, 4]] as const) for (const at of [good, quick]) {
      at.controller.setOpenSky(share);
      seen.push(onFloor(at, x));
    }
    const [first] = seen;
    for (const one of seen) for (const [i, channel] of one.entries()) expect(channel).toBeCloseTo(first?.[i] ?? NaN, 1);
    // Day that has come off walls and floors, not the blue of the sky.
    const [red = 0, , blue = 0] = first ?? [];
    expect(blue / red).toBeLessThan(1.15);
  });

  it("asks nothing of a building without rooms", () => {
    const { look, map } = lit(model(level(1, 0)), LAMPS);
    look(4, 3);
    expect(map.slotAt(4, 1, -3)).toBe(0);
    expect(look(9, 3)).toBe(0);
  });
});

it("teaches three.js once, and takes the place of the even light", () => {
  readRoomLight();
  const { lights_fragment_maps: once } = THREE.ShaderChunk;
  readRoomLight();
  expect(THREE.ShaderChunk.lights_fragment_maps).toBe(once);
  expect(once.match(/irradiance = mix\( roomBelow/g)).toHaveLength(1);
  // What comes from the room beside goes in before that, into what metal mirrors as well.
  expect(once.match(/meetRooms\(/g)).toHaveLength(1);
  expect(once.indexOf("meetRooms(")).toBeLessThan(once.indexOf("irradiance = mix( roomBelow"));
});

it("covers the lamps that throw no shadow, also once the sun's shadows have put lines of their own in place", () => {
  const patched = () => {
    const { lights_fragment_begin: begin } = THREE.ShaderChunk;
    return [begin.match(/roomRow = roomAt\(/g)?.length, begin.match(/directLight\.color \*= roomOpen/g)?.length];
  };
  readRoomLight();
  readRoomLight();
  const before = THREE.ShaderChunk.lights_fragment_begin;
  expect(patched()).toEqual([1, 1]);
  new SunCsmController().sync({ scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera(), sunDirection: new THREE.Vector3(1, 2, 1), sunColorHex: 0xffffff, sunIntensity: 2, cascades: 3, maxFarM: 120, shadowMapSize: 1024, enabled: true });
  expect(THREE.ShaderChunk.lights_fragment_begin).not.toBe(before);
  expect(patched()).toEqual([1, 1]);
});
