/**
 * @jest-environment node
 *
 * A room found from its walls is kept by one stored point. A wall drawn over
 * that point, or moved onto it, used to turn the room into the wall's own
 * footprint (22 m² became 0.57 m²), unmarked. The room now keeps its last
 * outline and says which wall is in the way, and a click inside a wall is
 * refused. `previewRoomFromWalls` itself answers as before, because other
 * readers ask it about points that may lie in a wall.
 */
import { canonicalJson, type BimElement } from "../src";
import { FindingLedger } from "../src/findings/api";
import { bindModelPacks, PackSet, unbindModelPacks, withPackSet } from "../src/packs";
import { wallsOverPoint } from "../src/spaces/boundaries/wall-body";
import { previewRoomFromWalls } from "../src/spaces/boundaries/preview";
import { detectRoomsFromWalls } from "../src/spaces/detect/from-walls";
import { outlineAreaMm2 } from "../src/spaces/space-geometry";
import { Log } from "./a13a-fixtures";
import { box, BUILTINS, L1, modelWith, wall } from "./a13b-fixtures";

const ID = "room-point-in-wall";
const POINT = { x: 3000, y: 2000 };
const WHOLE = 5.8 * 3.8;

beforeAll(() => bindModelPacks(ID, PackSet.create([])));
afterAll(() => unbindModelPacks(ID));

/** Office 101 in a 6 × 4 m box, placed at `seed`. */
function office(extra: readonly BimElement[] = [], seed = POINT): Log {
  const m = new Log(modelWith([...box("w", 0, 0, 6000, 4000), ...extra], ID));
  m.ok({ type: "place_space_in_walls", spaceId: "s-101", levelId: "L1", seed, number: "101", name: "Office" });
  return m;
}

function bounds(m: Log, id = "s-101") {
  const s = m.head.elements[id];
  if (s?.kind !== "space" || s.bounds.kind !== "bounded") throw new Error(`${id} is not bounded`);
  return s.bounds;
}
const area = (m: Log, id?: string): number => outlineAreaMm2(bounds(m, id).outline) / 1e6;

const line = (elementId: string, start: { x: number; y: number }, end: { x: number; y: number }, thicknessMm = 150) =>
  ({ type: "create_element", kind: "wall", levelId: "L1", elementId, placement: { kind: "line", start, end }, size: { thicknessMm, heightMm: 3000 } });
const across = (id: string, x: number) => line(id, { x, y: 0 }, { x, y: 4000 });

function findings(m: Log) {
  const ledger = new FindingLedger();
  ledger.open(m.head);
  return ledger.findings().filter((f) => f.source.kind === "space_not_closed");
}

/** Every record without its revision stamps or the class the first edit recognised. */
function content(elements: Readonly<Record<string, BimElement>>): string {
  return canonicalJson(Object.fromEntries(Object.keys(elements).sort().map((k) => {
    const { version: _v, authoredRev: _a, classId: _c, classSource: _s, schemaVersion: _sv, ...rest } = elements[k] as BimElement & { classId?: unknown; classSource?: unknown; schemaVersion?: unknown };
    return [k, rest];
  })));
}

const covered = (id: string) => `Office 101 is no longer closed: wall ${id} covers the point it was placed from. Move the wall, or delete the room and make it again`;

describe("a wall over a room's stored point", () => {
  it("drawn across the room: the room keeps its last outline and the finding names the wall", () => {
    const m = office();
    const outline = canonicalJson(bounds(m).outline);
    m.ok(across("part", 3000));
    expect(area(m)).toBeCloseTo(WHOLE, 6);
    expect(canonicalJson(bounds(m).outline)).toBe(outline);
    expect(bounds(m).open).toEqual({ near: POINT, elementId: "part" });
    expect(findings(m).map((f) => [f.words, f.subjects, f.severity])).toEqual([[covered("part"), ["part", "s-101"], "warning"]]);
  });

  it("undo restores the room exactly", () => {
    const m = office();
    const before = content(m.head.elements);
    const cs = m.ok(across("part", 3000));
    m.ok({ type: "undo", revision: cs.revision });
    expect(content(m.head.elements)).toBe(before);
  });

  it("moving the wall off the point heals the room, on the point's own side", () => {
    const m = office();
    m.ok(across("part", 3000));
    m.ok({ type: "move_wall", wallId: "part", delta: { x: 1000, y: 0 } });
    expect(bounds(m).open).toBeUndefined();
    expect(area(m)).toBeCloseTo((4 - 0.1 - 0.075) * 3.8, 6);
    expect(findings(m)).toEqual([]);
  });

  it("deleting the wall heals it too", () => {
    const m = office();
    m.ok(across("part", 3000));
    m.ok({ type: "delete_elements", ids: ["part"], policy: "refuse" });
    expect(bounds(m).open).toBeUndefined();
    expect(area(m)).toBeCloseTo(WHOLE, 6);
  });

  it("an outer wall moved onto the point, its joined walls following", () => {
    const m = office([], { x: 300, y: 2000 });
    m.ok({ type: "move_wall", wallId: "w-w", delta: { x: 300, y: 0 } });
    expect(area(m)).toBeCloseTo(WHOLE, 6);
    expect(findings(m).map((f) => f.words)).toEqual([covered("w-w")]);
    m.ok({ type: "move_wall", wallId: "w-w", delta: { x: -100, y: 0 } });
    expect(bounds(m).open).toBeUndefined();
    expect(area(m)).toBeCloseTo(5.6 * 3.8, 6);
  });

  it.each([["w-w's half", 280, 350], ["w-s's half", 350, 280]])("a joined corner of two outer walls moved onto the point (%s)", (_, x, y) => {
    const m = office([], { x, y });
    m.ok({ type: "batch_edits", label: "Corner in", commands: [{ type: "move_wall", wallId: "w-w", delta: { x: 300, y: 0 } }, { type: "move_wall", wallId: "w-s", delta: { x: 0, y: 300 } }] });
    expect(area(m)).toBeCloseTo(WHOLE, 6);
    expect(findings(m)).toHaveLength(1);
  });

  it("a doorway over the point is still in the wall", () => {
    const m = office([wall("part", { x: 5000, y: 0 }, { x: 5000, y: 4000 })]);
    m.ok({ type: "create_hosted", elementId: "door", kind: "opening", openingType: "door", mark: "D1", hostId: "part", s: 2000, side: 1, size: { widthMm: 900, heightMm: 2100 } });
    const before = area(m);
    m.ok({ type: "move_wall", wallId: "part", delta: { x: -2000, y: 0 } });
    expect(area(m)).toBeCloseTo(before, 6);
    expect(findings(m).map((f) => f.words)).toEqual([covered("part")]);
  });

  it("the walls of a curve, drawn as short joined runs, name the run over the point", () => {
    const m = office();
    const arc = [{ x: 2400, y: 0 }, { x: 2900, y: 1300 }, { x: 2900, y: 2700 }, { x: 2400, y: 4000 }];
    m.ok({ type: "batch_edits", label: "Curve", commands: [0, 1, 2].map((i) => line(`arc-${i}`, arc[i]!, arc[i + 1]!, 300)) });
    expect(area(m)).toBeCloseTo(WHOLE, 6);
    expect(bounds(m).open?.elementId).toBe("arc-1");
  });

  it("a second edit that leaves the wall there writes nothing more; another wall in its place is named instead", () => {
    const m = office();
    m.ok(across("part", 3000));
    expect(m.ok({ type: "move_wall", wallId: "part", delta: { x: 20, y: 0 } }).elements.map((e) => e.id)).not.toContain("s-101");
    m.ok({ type: "batch_edits", label: "Swap", commands: [{ type: "delete_elements", ids: ["part"], policy: "refuse" }, line("other", { x: 0, y: 2000 }, { x: 6000, y: 2000 })] });
    expect(findings(m).map((f) => f.words)).toEqual([covered("other")]);
  });

  it("the wall gone but the room open for another reason: it says that instead", () => {
    const m = office();
    m.ok(across("part", 3000));
    m.ok({ type: "batch_edits", label: "Open the east side", commands: [{ type: "delete_elements", ids: ["part"], policy: "refuse" }, { type: "delete_elements", ids: ["w-e"], policy: "refuse" }] });
    expect(findings(m).map((f) => f.words)).toEqual(["Office 101 is no longer closed: a wall was moved or removed near the east side"]);
  });

  it("a sub-room whose own point is covered keeps its outline", () => {
    const m = office();
    m.ok({ type: "split_space", spaceId: "s-101", separatorId: "sep", childIds: ["s-a", "s-b"], line: { start: { x: 3000, y: -100 }, end: { x: 3000, y: 4100 } } });
    const west = area(m, "s-a");
    m.ok(across("part", bounds(m, "s-a").seed.x));
    expect(area(m, "s-a")).toBeCloseTo(west, 6);
    expect(bounds(m, "s-a").open?.elementId).toBe("part");
    expect(bounds(m, "s-b").open).toBeUndefined();
  });

  // What was right before stays as it was.
  describe("still follows", () => {
    it.each([["east of the point", 4000, (4 - 0.1 - 0.075) * 3.8], ["a millimetre clear of it", 3076, (3.076 - 0.1 - 0.075) * 3.8]])("a wall %s leaves the room on its own side", (_, x, expected) => {
      const m = office();
      m.ok(across("part", x));
      expect(bounds(m).open).toBeUndefined();
      expect(area(m)).toBeCloseTo(expected, 6);
    });

    it("a free-standing wall over the point bounds nothing", () => {
      const m = office();
      m.ok(line("stub", { x: 1500, y: 2000 }, { x: 4500, y: 2000 }));
      expect(bounds(m).open).toBeUndefined();
      expect(area(m)).toBeCloseTo(WHOLE, 6);
    });

    it("the loose end of a wall that also bounds the room is not in the way", () => {
      // The wall closes a corner room to the south-west and runs on, free, over the point.
      const m = office([wall("up", { x: 2000, y: 0 }, { x: 2000, y: 2000 })]);
      m.ok(line("long", { x: 0, y: 2000 }, { x: 4000, y: 2000 }, 200));
      expect(bounds(m).boundary.map((b) => b.elementId)).toContain("long");
      expect(bounds(m).open).toBeUndefined();
      // As it always was: a wall with a loose end bounds by its far face only.
      expect(area(m)).toBeCloseTo(WHOLE - 2 * 1.8, 6);
    });

    it("nor is the joined end of that wall, where the room runs up to its far face", () => {
      const m = office([wall("up", { x: 2000, y: 0 }, { x: 2000, y: 2000 })], { x: 1000, y: 2000 });
      m.ok(line("long", { x: 0, y: 2000 }, { x: 4000, y: 2000 }, 200));
      expect(bounds(m).open).toBeUndefined();
      // The same room as from clear floor beside the wall.
      expect(area(m)).toBeCloseTo(WHOLE - 2 * 1.8, 6);
    });

    it("a wall set not to bound rooms, over the point, changes nothing", () => {
      const m = office([wall("part", { x: 9000, y: 0 }, { x: 9000, y: 4000 }, { values: { room_bounding: false } })]);
      m.ok({ type: "move_wall", wallId: "part", delta: { x: -6000, y: 0 } });
      expect(bounds(m).open).toBeUndefined();
      expect(area(m)).toBeCloseTo(WHOLE, 6);
    });

    it("a separation line beside the point still bounds", () => {
      const m = office([{ id: "sep", kind: "space_separator", version: 1, authoredRev: {}, levelId: L1, start: { x: 2990, y: 0 }, end: { x: 2990, y: 4000 } } as unknown as BimElement]);
      expect(area(m)).toBeCloseTo((6 - 2.99 - 0.1) * 3.8, 6);
      m.ok({ type: "move_wall", wallId: "w-e", delta: { x: 500, y: 0 } });
      expect(bounds(m).open).toBeUndefined();
      expect(area(m)).toBeCloseTo((6.5 - 2.99 - 0.1) * 3.8, 6);
    });
  });
});

describe("placing a room at a point inside a wall", () => {
  const place = (seed: { x: number; y: number }) => ({ type: "place_space_in_walls", spaceId: "s-1", levelId: "L1", seed });
  const words = (id: string) => `That point is inside wall ${id}. Click inside the room, clear of its walls`;

  it.each([
    ["an outer wall", { x: 6000, y: 2000 }, "w-e"],
    ["an outer wall, off its middle", { x: 6050, y: 2000 }, "w-e"],
    ["a partition", { x: 3000, y: 1000 }, "part"],
    ["a partition, under its door", { x: 3000, y: 2000 }, "part"],
  ])("%s: refused, naming it", (_, seed, id) => {
    const m = new Log(modelWith([...box("w", 0, 0, 6000, 4000), wall("part", { x: 3000, y: 0 }, { x: 3000, y: 4000 })], ID));
    m.ok({ type: "create_hosted", elementId: "door", kind: "opening", openingType: "door", mark: "D1", hostId: "part", s: 2000, side: 1, size: { widthMm: 900, heightMm: 2100 } });
    expect(m.refused(place(seed))).toBe(words(id));
    m.ok(place({ x: 1000, y: 2000 }));
    expect(area(m, "s-1")).toBeCloseTo(2.8 * 3.8, 6);
  });

  it("a free-standing wall under the click still makes the room around it", () => {
    const m = new Log(modelWith([...box("w", 0, 0, 6000, 4000), wall("stub", { x: 1500, y: 2000 }, { x: 4500, y: 2000 })], ID));
    m.ok(place(POINT));
    expect(area(m, "s-1")).toBeCloseTo(WHOLE, 6);
  });

  it("retracing a room whose point is covered is refused, saying which wall to move", () => {
    const m = office();
    m.ok(across("part", 3000));
    expect(m.refused({ type: "edit_space", spaceId: "s-101", retrace: true })).toBe(covered("part"));
  });

  it("the plain reader other checks use still answers for a point in a wall", () => {
    const m = modelWith([...box("w", 0, 0, 6000, 4000), wall("part", { x: 3000, y: 0 }, { x: 3000, y: 4000 }, { thickness: 150 })]);
    const at = (x: number) => {
      const found = withPackSet(BUILTINS, () => previewRoomFromWalls(m.elements, L1, { x, y: 2000 }));
      return found.ok ? Math.round(found.areaM2 * 100) / 100 : found.message;
    };
    expect([at(3000), at(6000)]).toEqual([0.57, 26.04]);
  });
});

/** A 200 mm wall over the point with a 50 mm furring wall on each face: every edge of the middle wall's footprint is shared. */
describe("a wall furred on both faces, over the point", () => {
  // Shared edges are kept for the id that sorts first, so the middle wall is tried first, between and last.
  const orders = [["a-mid", "b-fur", "c-fur"], ["b-mid", "a-fur", "c-fur"], ["z-mid", "a-fur", "b-fur"]] as const;
  const furred = (mid: string, west: string, east: string, gap = 0) => [
    { ...across(mid, 3000), size: { thicknessMm: 200, heightMm: 3000 } },
    { ...across(west, 2875 - gap), size: { thicknessMm: 50, heightMm: 3000 } },
    { ...across(east, 3125 + gap), size: { thicknessMm: 50, heightMm: 3000 } },
  ];
  const inTheWay = (m: Log, mid: string) => {
    expect(area(m)).toBeCloseTo(WHOLE, 6);
    expect(findings(m).map((f) => f.words)).toEqual([covered(mid)]);
  };

  it.each(orders)("%s with %s and %s, in one batch", (...ids) => {
    const m = office();
    m.ok({ type: "batch_edits", label: "Furred wall", commands: furred(...ids) });
    inTheWay(m, ids[0]);
  });

  it.each(orders)("%s, then %s, then %s: the warning stays", (...ids) => {
    const m = office();
    for (const command of furred(...ids)) {
      m.ok(command);
      inTheWay(m, ids[0]);
    }
  });

  it.each(orders)("%s with %s and %s: a click there is refused, naming the middle wall", (...ids) => {
    const m = new Log(modelWith(box("w", 0, 0, 6000, 4000), ID));
    for (const command of furred(...ids)) m.ok(command);
    expect(m.refused({ type: "place_space_in_walls", spaceId: "s-1", levelId: "L1", seed: POINT })).toBe(`That point is inside wall ${ids[0]}. Click inside the room, clear of its walls`);
  });

  it.each([["overlapping it by 10 mm", -10], ["held 20 mm off it", 20]])("furring %s", (_, gap) => {
    const m = office();
    m.ok({ type: "batch_edits", label: "Furred wall", commands: furred("z-mid", "a-fur", "b-fur", gap) });
    inTheWay(m, "z-mid");
  });

  it.each(orders)("%s is not proposed as a room (with %s and %s)", (...ids) => {
    const m = new Log(modelWith(box("w", 0, 0, 6000, 4000), ID));
    for (const command of furred(...ids)) m.ok(command);
    const found = withPackSet(BUILTINS, () => detectRoomsFromWalls(m.head.elements, L1));
    expect(found.map((r) => r.areaM2.toFixed(2))).toEqual(["10.45", "10.45"]);
  });

  it.each(["a-stub", "z-stub"])("a short wall (%s) standing against another, over the point, bounds nothing", (id) => {
    const m = office([wall("part", { x: 3200, y: 0 }, { x: 3200, y: 4000 })]);
    const before = area(m);
    m.ok(line(id, { x: 3000, y: 1500 }, { x: 3000, y: 2500 }, 200));
    expect(bounds(m).open).toBeUndefined();
    expect(area(m)).toBeCloseTo(before, 6);
  });
});

describe("splitting a room where a wall fills the middle of one part", () => {
  const split = (x: number) => ({ type: "split_space", spaceId: "s-101", separatorId: "sep", childIds: ["s-a", "s-b"], line: { start: { x, y: -100 }, end: { x, y: 4100 } } });
  const m = () => office([wall("spur", { x: 3500, y: 2000 }, { x: 6000, y: 2000 })], { x: 1000, y: 2000 });

  it("is refused, naming the wall and what to do", () => {
    expect(m().refused(split(3500))).toBe("Can't split Office 101 there: the middle of one part is inside wall spur. Draw the line clear of that wall, or move the wall, then split again");
  });

  it("clear of the wall, as the message says, it splits", () => {
    const log = m();
    log.ok(split(3000));
    expect(area(log, "s-a") + area(log, "s-b")).toBeCloseTo(WHOLE, 6);
  });
});

it("traces a clear point just once when multiple layers cover one another", () => {
  const layers = Array.from({ length: 5 }, (_, i) => 3000 + 200 * i);
  const m = modelWith(layers.flatMap((x, i) => ["a", "b"].map((copy) =>
    wall(copy + i, { x, y: 0 }, { x, y: 4000 }))), ID);
  const probed: number[] = [];
  withPackSet(BUILTINS, () => {
    wallsOverPoint(m.elements, L1, [], POINT, (p) => {
      probed.push(p.x);
      return { ok: false };
    });
  });
  expect(probed.sort((a, b) => a - b)).toEqual([2899, 3901]);
});
