/**
 * @jest-environment node
 *
 * The doors and windows in a room's walls bound the room as the walls do: one `IfcRelSpaceBoundary` for each room an
 * opening faces, with what is beyond the opening itself.
 */
import { validateModel, type ModelState } from "@permitzip/bim-kernel";
import { danglingReferences, type StepFile } from "../src";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { exported, ofType, ref, text } from "./a13a-ifc-support";

const PLAN = [{ x: 0, y: 0 }, { x: 8000, y: 0 }, { x: 8000, y: 6000 }, { x: 0, y: 6000 }];
const size = { thicknessMm: 200, heightMm: 3000 };

/** An 8 x 6 m plan split at x = 4000, a room each side. */
function twoRooms() {
  const m = twoLevels();
  m.ok({ type: "create_elements", idPrefix: "w", kind: "wall", levelId: "L1", size, points: PLAN, closed: true });
  m.ok({ type: "create_element", elementId: "split", kind: "wall", levelId: "L1", size, placement: { kind: "line", start: { x: 4000, y: 0 }, end: { x: 4000, y: 6000 } } });
  m.ok({ type: "place_space_in_walls", spaceId: "west", levelId: "L1", seed: { x: 2000, y: 3000 }, number: "101", name: "West" });
  m.ok({ type: "place_space_in_walls", spaceId: "east", levelId: "L1", seed: { x: 6000, y: 3000 }, number: "102", name: "East" });
  return m;
}

/** The model with West's edge along the split wall stored as two edges that meet at `y`. */
function splitWestEdge(model: ModelState, y: number): ModelState {
  const west = model.elements.west;
  if (west?.kind !== "space" || west.bounds.kind !== "bounded") throw new Error("West is a bounded room");
  const { boundary, outline } = west.bounds;
  const i = boundary.findIndex((b) => b.elementId === "split"), edge = boundary[i];
  if (!edge) throw new Error("West meets the split wall");
  const at = { x: edge.start.x, y };
  const bounds = { ...west.bounds, boundary: [...boundary.slice(0, i), { ...edge, end: at }, { ...edge, start: at }, ...boundary.slice(i + 1)], outline: [...outline.slice(0, i + 1), at, ...outline.slice(i + 1)] };
  return { ...model, elements: { ...model.elements, west: { ...west, bounds } } } as ModelState;
}

/** The model with the hall's outline drawn in around the stub wall, up one face and down the other. */
function aroundStub(model: ModelState): ModelState {
  const hall = model.elements.hall;
  if (hall?.kind !== "space" || hall.bounds.kind !== "bounded") throw new Error("Hall is a bounded room");
  const { boundary } = hall.bounds;
  const i = boundary.findIndex((b) => b.elementId === "h-1"), south = boundary[i];
  if (!south) throw new Error("Hall meets its south wall");
  const y = south.start.y, points = [{ x: 3900, y }, { x: 3900, y: 3000 }, { x: 4100, y: 3000 }, { x: 4100, y }] as const;
  const notch = [0, 1, 2].map((n) => ({ ...south, elementId: "stub", start: points[n], end: points[n + 1] }));
  const edges = [...boundary.slice(0, i), { ...south, end: points[0] }, ...notch, { ...south, start: points[3] }, ...boundary.slice(i + 1)];
  return { ...model, elements: { ...model.elements, hall: { ...hall, bounds: { ...hall.bounds, boundary: edges, outline: edges.map((b) => b.start) } } } } as ModelState;
}

/** Each boundary with an element of `type`: its room's name, physical or virtual, internal or external. */
function boundariesWith(file: StepFile, type: string) {
  const rooms = new Map(ofType(file, "IFCSPACE").map((s) => [s.id, text(s, 7)]));
  const ids = new Set(ofType(file, type).map((e) => e.id));
  return ofType(file, "IFCRELSPACEBOUNDARY").filter((b) => ids.has(ref(b, 5))).map((b) => [rooms.get(ref(b, 4)), text(b, 7), text(b, 8)]).sort();
}

describe("doors and windows as room boundaries", () => {
  it("a door between two rooms bounds both", () => {
    const m = twoRooms();
    const walls = boundariesWith(exported(m.head).file, "IFCWALL");
    m.ok({ type: "create_hosted", elementId: "door", kind: "opening", openingType: "door", hostId: "split", s: 3000, side: 1, size: { widthMm: 900, heightMm: 2100 } });
    const { file } = exported(m.head);
    expect(danglingReferences(file)).toEqual([]);
    expect(boundariesWith(file, "IFCDOOR")).toEqual([["East", "PHYSICAL", "INTERNAL"], ["West", "PHYSICAL", "INTERNAL"]]);
    // The walls' own boundaries are as they were without the door.
    expect(walls).toHaveLength(8);
    expect(boundariesWith(file, "IFCWALL")).toEqual(walls);
    const guids = ofType(file, "IFCRELSPACEBOUNDARY").map((b) => text(b, 0));
    expect(new Set(guids).size).toBe(guids.length);
  });

  it.each([["exactly at the door's centre", 3000], ["just beside it", 3001]])("a room edge split %s still writes the door once for each room", (_where, y) => {
    const m = twoRooms();
    m.ok({ type: "create_hosted", elementId: "door", kind: "opening", openingType: "door", hostId: "split", s: 3000, side: 1, size: { widthMm: 900, heightMm: 2100 } });
    const model = splitWestEdge(m.head, y);
    expect(validateModel(model)).toEqual([]);
    expect(boundariesWith(exported(model).file, "IFCDOOR")).toEqual([["East", "PHYSICAL", "INTERNAL"], ["West", "PHYSICAL", "INTERNAL"]]);
  });

  it("a room on both faces of a stub wall has its door once for each face", () => {
    const m = twoLevels();
    m.ok({ type: "create_elements", idPrefix: "h", kind: "wall", levelId: "L1", size, points: PLAN, closed: true });
    m.ok({ type: "create_element", elementId: "stub", kind: "wall", levelId: "L1", size, placement: { kind: "line", start: { x: 4000, y: 0 }, end: { x: 4000, y: 3000 } } });
    m.ok({ type: "place_space_in_walls", spaceId: "hall", levelId: "L1", seed: { x: 2000, y: 4500 }, number: "1", name: "Hall" });
    m.ok({ type: "create_hosted", elementId: "door", kind: "opening", openingType: "door", hostId: "stub", s: 1500, side: 1, size: { widthMm: 900, heightMm: 2100 } });
    const { file } = exported(aroundStub(m.head));
    expect(boundariesWith(file, "IFCDOOR").map(([room]) => room)).toEqual(["Hall", "Hall"]);
    const guids = ofType(file, "IFCRELSPACEBOUNDARY").map((b) => text(b, 0));
    expect(new Set(guids).size).toBe(guids.length);
  });

  it("an outside door and a window are external, and a door in a long wall reads its own side", () => {
    const m = twoRooms();
    m.ok({ type: "create_hosted", elementId: "out", kind: "opening", openingType: "door", hostId: "w-1", s: 2000, side: 1, size: { widthMm: 900, heightMm: 2100 } });
    m.ok({ type: "create_hosted", elementId: "win", kind: "opening", openingType: "window", hostId: "w-3", s: 2000, side: 1, size: { widthMm: 1200, heightMm: 1200 } });
    const { file } = exported(m.head);
    expect(boundariesWith(file, "IFCDOOR")).toEqual([["West", "PHYSICAL", "EXTERNAL"]]);
    expect(boundariesWith(file, "IFCWINDOW")).toEqual([["East", "PHYSICAL", "EXTERNAL"]]);
  });

  it("two doors in one long wall read outdoors at one and the next room at the other", () => {
    const m = twoLevels();
    m.ok({ type: "create_elements", idPrefix: "h", kind: "wall", levelId: "L1", size, points: PLAN, closed: true });
    // A small room built against the first 3 m of the hall's south wall.
    m.ok({ type: "create_elements", idPrefix: "c", kind: "wall", levelId: "L1", size, points: [{ x: 0, y: 0 }, { x: 0, y: -3000 }, { x: 3000, y: -3000 }, { x: 3000, y: 0 }], closed: false });
    m.ok({ type: "place_space_in_walls", spaceId: "hall", levelId: "L1", seed: { x: 4000, y: 3000 }, number: "1", name: "Hall" });
    m.ok({ type: "place_space_in_walls", spaceId: "closet", levelId: "L1", seed: { x: 1500, y: -1500 }, number: "2", name: "Closet" });
    for (const [elementId, s] of [["in", 1500], ["out", 6500]] as const) m.ok({ type: "create_hosted", elementId, kind: "opening", openingType: "door", hostId: "h-1", s, side: 1, size: { widthMm: 900, heightMm: 2100 } });
    expect(boundariesWith(exported(m.head).file, "IFCDOOR")).toEqual([["Closet", "PHYSICAL", "INTERNAL"], ["Hall", "PHYSICAL", "EXTERNAL"], ["Hall", "PHYSICAL", "INTERNAL"]]);
  });
});
