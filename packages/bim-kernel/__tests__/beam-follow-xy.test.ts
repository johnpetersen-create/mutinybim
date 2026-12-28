/** @jest-environment node */
import { hostState } from "../src";
import { twoLevels } from "./a13a-fixtures";
import { IN, straightPiece } from "./fixtures/j9-pieces";

const line = { kind: "line", start: { x: 0, y: 0 }, end: { x: 3000, y: 0 } };
const seat = { kind: "element", elementId: "beam", stationMm: 100 };
const mount = { ...seat, followXY: true };
const instrument = {
  type: "place_part", partId: "probe", typeId: "probe-type", levelId: "L1",
  mark: "I-1", discipline: "electrical", position: { x: 100, y: 75 }, offsetMm: 0, host: mount,
  partType: {
    familyName: "Instrument", typeName: "Sample", category: "generic", typeParams: [], typeValues: {},
    instanceParams: [], connectors: [], geometry: [{ kind: "box", center: [0, 0, 15], size: [50, 50, 30] }],
    symbol: [{ kind: "rect", center: [0, 0], size: [50, 50] }], tagFields: ["mark"], source: { kind: "script" },
  },
};
function frame() {
  const m = twoLevels("synthetic-instrument");
  m.ok({ type: "create_element", kind: "beam", elementId: "beam", levelId: "L1", placement: line, size: { widthMm: 100, depthMm: 200 } });
  return m;
}
const move = (...ids: string[]) => ({ type: "move_elements", ids, delta: { x: 0, y: 50 } });
const oldPeer = (feature: string) => feature !== "parts:beam_follow_xy";

it("moves the side mount once, leaves ordinary seats in place and undoes the whole move", () => {
  const m = frame();
  m.ok(instrument);
  m.ok({ ...instrument, partId: "seat", mark: "I-2", position: { x: 100, y: -75 }, host: seat });
  const change = m.ok(move("beam"));
  expect(m.head.elements.beam).toMatchObject({ start: { x: 0, y: 50 }, end: { x: 3000, y: 50 } });
  const probe = m.head.elements.probe;
  if (probe?.kind !== "part") throw new Error("Missing instrument");
  expect(probe).toMatchObject({ position: { x: 100, y: 125 }, offsetMm: 0, rotationDeg: 0, host: mount });
  expect(hostState(m.head, probe)).toMatchObject({ status: "seated", gapMm: 0 });
  expect(m.head.elements.seat).toMatchObject({ position: { x: 100, y: -75 }, host: seat });
  m.ok({ type: "undo", revision: change.revision });
  expect(m.head.elements.probe).toMatchObject({ position: { x: 100, y: 75 } });
  expect(m.head.elements.beam).toMatchObject({ start: line.start, end: line.end });
});

it.each([["beam", "probe"], ["probe", "beam"]])("moves %s and %s together only once", (a, b) => {
  const m = frame();
  m.ok(instrument);
  m.ok(move(a, b));
  expect(m.head.elements.probe).toMatchObject({ position: { x: 100, y: 125 }, host: mount });
});

it("moves the part independently and carries its new offset until follow is turned off", () => {
  const m = frame();
  m.ok(instrument);
  const beam = m.head.elements.beam;
  m.ok(move("probe"));
  expect(m.head.elements.beam).toEqual(beam);
  m.ok({ ...move("beam"), delta: { x: -20, y: 50 } });
  expect(m.head.elements.probe).toMatchObject({ position: { x: 80, y: 175 } });
  m.ok({ type: "set_part_host", ids: ["probe"], host: { ...seat, followXY: false } });
  m.ok(move("beam"));
  expect(m.head.elements.probe).toMatchObject({ position: { x: 80, y: 175 } });
  m.ok({ type: "set_part_host", ids: ["probe"], host: mount });
  m.ok(move("beam"));
  expect(m.head.elements.probe).toMatchObject({ position: { x: 80, y: 225 } });
});

it("refuses a wall, an older peer, and a move of a locked follower without a partial change", () => {
  const m = frame();
  m.ok({ type: "create_element", kind: "wall", elementId: "wall", levelId: "L1", placement: line });
  expect(m.refused({ ...instrument, host: { ...mount, elementId: "wall" } })).toMatch(/straight beam/);
  expect(m.refused(instrument, oldPeer)).toMatch(/updated/);
  m.ok({ ...instrument, host: seat }, oldPeer);
  const attach = { type: "set_part_host", ids: ["probe"], host: mount };
  expect(m.refused(attach, oldPeer)).toMatch(/updated/);
  m.ok(attach);
  expect(m.refused(move("beam"), oldPeer)).toMatch(/updated/);
  expect(m.refused({ ...attach, host: seat }, oldPeer)).toMatch(/updated/);
  m.ok({ type: "set_element_locks", ids: ["probe"], locked: true });
  expect(m.refused(move("beam"))).toMatch(/lock|issued/i);
  expect(m.head.elements.beam).toMatchObject({ start: line.start, end: line.end });
  expect(m.head.elements.probe).toMatchObject({ position: instrument.position });
});

it.each(["architecture", "structure"])("cannot pull a %s part directly or through another mount", (discipline) => {
  const m = frame();
  expect(m.refused({ ...instrument, discipline })).toMatch(/cannot follow a beam/);
  m.ok(instrument);
  m.ok({ ...instrument, partId: "child", mark: "C-1", discipline, host: { kind: "part", elementId: "probe", at: { x: 100, y: 0 }, heightMm: 0 } });
  expect(m.refused(move("beam"))).toMatch(/Detach C-1/);
  expect(m.refused(move("beam", "child"))).toMatch(/Detach C-1/);
  expect(m.refused(move("probe"))).toMatch(/Detach C-1/);
  expect(m.head.elements.beam).toMatchObject({ start: line.start, end: line.end });
  expect(m.head.elements.probe).toMatchObject({ position: instrument.position });
  expect(m.head.elements.child).toMatchObject({ position: { x: 200, y: 75 } });
});

it("ignores a one-end change and leaves the part in place when its beam is locked", () => {
  const m = frame();
  m.ok(instrument);
  m.ok({ type: "set_element_placement", elementId: "beam", placement: { ...line, levelId: "L1", start: { x: -25, y: 0 }, startOffsetMm: 0, endOffsetMm: 0, lateral: "center", vertical: "top" } });
  expect(m.head.elements.probe).toMatchObject({ position: instrument.position });
  m.ok({ type: "lock_elements", elementIds: ["beam"], state: "issued", reason: "Issued" });
  expect(m.refused(move("beam"))).toMatch(/lock|issued/i);
  expect(m.head.elements.probe).toMatchObject({ position: instrument.position });
});

function beamBridge(child = false) {
  const m = frame();
  m.ok({ type: "save_part_types", types: [{ typeId: "pt-end", definition: straightPiece("Mounted end") }] });
  for (const [partId, x] of [["west", 100], ["east", 2100]] as const) {
    const host = child && partId === "east" ? { kind: "part", elementId: "west", at: { x: 2000, y: 0 }, heightMm: 0 } : { ...mount, stationMm: x };
    m.ok({ type: "place_part", partId, typeId: "pt-end", levelId: "L1", discipline: "mechanical", position: { x, y: 75 }, host });
  }
  m.ok({
    type: "route_run", idPrefix: "bridge", levelId: "L1", domain: "duct", size: { shape: "round", diameter: 12 * IN },
    elevationMm: 0, system: { id: "sys-sa", kind: "supply_air" }, points: [],
    from: { kind: "part", partId: "west", connectorId: "b" }, to: { kind: "part", partId: "east", connectorId: "a" },
  });
  return m;
}

it("carries the run between two followers once even along its axis", () => {
  const m = beamBridge();
  m.ok({ ...move("beam"), delta: { x: 50, y: 0 } });
  expect(m.head.elements["bridge-s1"]).toMatchObject({ start: { x: 300, y: 75 }, end: { x: 2000, y: 75 } });
});

it.each([{ ids: ["beam"] }, { ids: ["beam", "east"] }, { ids: ["east", "beam"] }])("carries the duct and mounted child exactly once when selecting $ids", ({ ids }) => {
  const m = beamBridge(true);
  const change = m.ok(move(...ids));
  expect(m.head.elements.west).toMatchObject({ position: { x: 100, y: 125 } });
  expect(m.head.elements.east).toMatchObject({ position: { x: 2100, y: 125 }, host: { elementId: "west", at: { x: 2000, y: 0 } } });
  expect(m.head.elements["bridge-s1"]).toMatchObject({ start: { x: 250, y: 125 }, end: { x: 1950, y: 125 } });
  m.ok({ type: "undo", revision: change.revision });
  expect(m.head.elements.east).toMatchObject({ position: { x: 2100, y: 75 } });
  expect(m.head.elements["bridge-s1"]).toMatchObject({ start: { x: 250, y: 75 }, end: { x: 1950, y: 75 } });
});

it("refuses the entire translation when the mounted child is locked", () => {
  const m = beamBridge(true);
  m.ok({ type: "set_element_locks", ids: ["east"], locked: true });
  expect(m.refused(move("beam"))).toMatch(/lock|issued/i);
  expect(m.head.elements.beam).toMatchObject({ start: line.start, end: line.end });
  expect(m.head.elements.west).toMatchObject({ position: { x: 100, y: 75 } });
  expect(m.head.elements.east).toMatchObject({ position: { x: 2100, y: 75 } });
});
