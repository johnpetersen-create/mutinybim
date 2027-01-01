/**
 * @jest-environment node
 *
 * Doors and windows keep their place in plan when an end of their wall slides
 * along the wall to follow a joined neighbour, by the same rule as wall-face
 * parts. A door is stored as a distance from its wall's start, so a start that
 * slid has to be measured from again. In a wall that turns, that is itself
 * moved, or whose two ends both moved, the stored distance stays.
 *
 * Fails on the previous code: only the wall whose own end was dragged measured
 * its doors again, so doors in the walls that followed slid along with the start.
 */
import { applyChangeset, asElementId, commandSchema, planCommit, withUpgradePolicy, type BimElement, type Changeset, type ModelState, type Vec2 } from "../src";
import { LINE_JOIN_POINT } from "../src/joins/point";
import { bindModelPacks, contribute, definePack, PackSet, unbindModelPacks } from "../src/packs";
import { element, Log, twoLevels } from "./a13a-fixtures";
import { modelWith, wall as modelWall } from "./a13b-fixtures";

const ROOM: Vec2[] = [
  { x: 0, y: 0 },
  { x: 6000, y: 0 },
  { x: 6000, y: 4000 },
  { x: 0, y: 4000 },
];

/** South w-1 (west to east), east w-2, north w-3 (east to west), west w-4 (north to south). */
function room(): Log {
  const m = twoLevels("doors-follow");
  m.ok({ type: "create_elements", idPrefix: "w", kind: "wall", levelId: "L1", points: ROOM, closed: true, size: { thicknessMm: 200 } });
  return m;
}

const hosted = (m: Log, id: string, hostId: string, s: number, extra: Record<string, unknown> = {}): void => {
  m.ok({ type: "create_hosted", elementId: id, kind: "opening", openingType: "door", mark: id.toUpperCase(), hostId, s, side: 1, size: { widthMm: 900, heightMm: 2100 }, ...extra });
};
const wall = (m: Log, id: string, start: Vec2, end: Vec2): void => {
  m.ok({ type: "create_element", elementId: id, kind: "wall", levelId: "L1", placement: { kind: "line", start, end }, size: { thicknessMm: 200 } });
};
const door = (model: ModelState, id: string): { offset: number; position: Vec2 } => {
  const el = element(model, id);
  if (el.kind !== "opening") throw new Error(`${id} is not an opening`);
  return { offset: el.offset, position: el.position };
};
const line = (model: ModelState, id: string): [Vec2, Vec2] => {
  const el = element(model, id);
  if (el.kind !== "wall") throw new Error(`${id} is not a wall`);
  return [el.start, el.end];
};

describe("doors in a wall that follows its neighbour", () => {
  it.each([
    ["move_wall", { type: "move_wall", wallId: "w-4", delta: { x: 1000, y: 0 } }],
    ["move_elements", { type: "move_elements", ids: ["w-4"], delta: { x: 1000, y: 0 } }],
    ["move_line_end", { type: "move_line_end", elementId: "w-4", end: "end", to: { x: 1000, y: 0 } }],
  ])("%s keeps them where they are, and Undo restores the record", (_name, command) => {
    const m = room();
    hosted(m, "d", "w-1", 3000);
    hosted(m, "win", "w-1", 4500, { openingType: "window", size: { widthMm: 600, heightMm: 1200 } });
    const before = m.head;
    const cs = m.ok(command);
    expect(line(m.head, "w-1")).toEqual([{ x: 1000, y: 0 }, { x: 6000, y: 0 }]);
    expect(door(m.head, "d")).toEqual({ offset: 2000, position: { x: 3000, y: 0 } });
    expect(door(m.head, "win")).toEqual({ offset: 3500, position: { x: 4500, y: 0 } });
    expect(cs.authored).toContainEqual({ elementId: "d", field: "offset", value: 2000 });
    m.ok({ type: "undo", revision: cs.revision });
    for (const id of ["w-1", "d", "win"]) {
      const { version: _a, authoredRev: _b, ...now } = element(m.head, id);
      const { version: _c, authoredRev: _d, ...was } = element(before, id);
      expect(now).toEqual(was);
    }
  });

  it("leaves the offset alone when only the end follows, fractions included", () => {
    const m = room();
    hosted(m, "d", "w-1", 3000.25);
    m.ok({ type: "move_wall", wallId: "w-2", delta: { x: 1000, y: 0 } });
    expect(line(m.head, "w-1")[1]).toEqual({ x: 7000, y: 0 });
    expect(door(m.head, "d")).toEqual({ offset: 3000.25, position: { x: 3000.25, y: 0 } });
  });

  it("keeps a fractional offset's place when the start follows", () => {
    const m = room();
    hosted(m, "d", "w-1", 3000.25);
    m.ok({ type: "move_wall", wallId: "w-4", delta: { x: 1000, y: 0 } });
    expect(door(m.head, "d")).toEqual({ offset: 2000.25, position: { x: 3000.25, y: 0 } });
  });

  it("keeps a door in a wall teed onto the moved wall's face", () => {
    const m = room();
    wall(m, "tee", { x: 100, y: 2000 }, { x: 5900, y: 2000 });
    hosted(m, "d", "tee", 3000);
    m.ok({ type: "move_wall", wallId: "w-4", delta: { x: -500, y: 0 } });
    expect(line(m.head, "tee")[0]).toEqual({ x: -400, y: 2000 });
    expect(door(m.head, "d")).toEqual({ offset: 3500, position: { x: 3100, y: 2000 } });
  });

  it.each([
    { wallId: "w-4", start: 500, dx: -1000, offset: 500 },
    { wallId: "w-2", start: 5500, dx: 1000, offset: 6500 },
  ])("moves a selected door into the span opened by $wallId", ({ wallId, start, dx, offset }) => {
    const m = room();
    hosted(m, "d", "w-1", start);
    hosted(m, "still", "w-1", 3000);
    const cs = m.ok({ type: "move_elements", ids: [wallId, "d"], delta: { x: dx, y: 0 } });
    expect(door(m.head, "d")).toEqual({ offset, position: { x: start + dx, y: 0 } });
    expect(door(m.head, "still").position.x).toBe(3000);
    expect(cs.authored.filter((a) => a.elementId === "d" && a.field === "offset")).toEqual([{ elementId: "d", field: "offset", value: offset }]);
    m.ok({ type: "undo", revision: cs.revision });
    expect(door(m.head, "d")).toEqual({ offset: start, position: { x: start, y: 0 } });
    expect(door(m.head, "still").position.x).toBe(3000);
  });

  it("moves a selected door by its own move once, then measures it from the new start", () => {
    const m = room();
    hosted(m, "d", "w-1", 3000);
    const cs = m.ok({ type: "move_elements", ids: ["w-4", "d"], delta: { x: 1000, y: 0 } });
    expect(door(m.head, "d")).toEqual({ offset: 3000, position: { x: 4000, y: 0 } });
    expect(cs.authored.filter((a) => a.elementId === "d" && a.field === "offset")).toEqual([{ elementId: "d", field: "offset", value: 3000 }]);
  });

  it("keeps the distance when both ends follow in one move", () => {
    const m = room();
    hosted(m, "d", "w-1", 3000);
    m.ok({ type: "move_elements", ids: ["w-2", "w-4"], delta: { x: 1000, y: 0 } });
    expect(line(m.head, "w-1")).toEqual([{ x: 1000, y: 0 }, { x: 7000, y: 0 }]);
    expect(door(m.head, "d")).toEqual({ offset: 3000, position: { x: 4000, y: 0 } });
  });

  it("does nothing to them when the walls are disjoined", () => {
    const m = room();
    hosted(m, "d", "w-1", 3000);
    m.ok({ type: "move_wall", wallId: "w-4", delta: { x: 1000, y: 0 }, disjoin: true });
    expect(door(m.head, "d")).toEqual({ offset: 3000, position: { x: 3000, y: 0 } });
  });
});

describe("doors in a wall that is itself moved", () => {
  it("ride with it, and a whole room keeps every offset", () => {
    const m = room();
    hosted(m, "d", "w-1", 3000);
    hosted(m, "e", "w-3", 2000);
    const cs = m.ok({ type: "move_elements", ids: ["w-1", "w-2", "w-3", "w-4"], delta: { x: 700, y: -300 } });
    expect(door(m.head, "d")).toEqual({ offset: 3000, position: { x: 3700, y: -300 } });
    expect(door(m.head, "e")).toEqual({ offset: 2000, position: { x: 4700, y: 3700 } });
    expect(cs.authored.some((a) => a.field === "offset")).toBe(false);
  });

  it.each([
    ["one end stays", 4000, { x: 500, y: 300 }, 4500],
    ["both ends stay", 5900, { x: 500, y: 300 }, 5900],
  ])("keep their distance when %s on a still wall's face", (_name, endX, delta, endNow) => {
    const m = room();
    wall(m, "tee", { x: 100, y: 2000 }, { x: endX, y: 2000 });
    hosted(m, "d", "tee", 2000);
    const cs = m.ok({ type: "move_wall", wallId: "tee", delta });
    expect(line(m.head, "tee")).toEqual([{ x: 100, y: 2300 }, { x: endNow, y: 2300 }]);
    expect(door(m.head, "d")).toEqual({ offset: 2000, position: { x: 2100, y: 2300 } });
    expect(cs.authored.some((a) => a.field === "offset")).toBe(false);
  });

  it.each([-1, -300])("are not refused beside the held end when the wall is moved %s mm along itself", (x) => {
    const m = room();
    wall(m, "tee", { x: 100, y: 2000 }, { x: 4000, y: 2000 });
    hosted(m, "d", "tee", 450);
    m.ok({ type: "move_wall", wallId: "tee", delta: { x, y: 300 } });
    expect(door(m.head, "d")).toEqual({ offset: 450, position: { x: 550, y: 2300 } });
  });

  it("keep their offset when the wall slides across the face it stops on", () => {
    const m = room();
    wall(m, "tee", { x: 100, y: 2000 }, { x: 4000, y: 2000 });
    hosted(m, "d", "tee", 2000);
    m.ok({ type: "move_wall", wallId: "tee", delta: { x: 0, y: 300 } });
    expect(door(m.head, "d")).toEqual({ offset: 2000, position: { x: 2100, y: 2300 } });
  });
});

describe("doors in a wall that turns", () => {
  /** Wall a from the origin, its end at the corner with b. */
  function corner(lengthMm: number): Log {
    const m = twoLevels("turn");
    wall(m, "a", { x: 0, y: 0 }, { x: lengthMm, y: 0 });
    wall(m, "b", { x: lengthMm, y: 0 }, { x: lengthMm, y: -3000 });
    return m;
  }

  it("keep their distance, and come back exactly after ten turns out and back", () => {
    const m = corner(5000);
    hosted(m, "d", "a", 3000);
    for (let i = 0; i < 10; i++) {
      m.ok({ type: "move_wall", wallId: "b", delta: { x: 0, y: 1000 } });
      expect(door(m.head, "d").offset).toBe(3000);
      m.ok({ type: "move_wall", wallId: "b", delta: { x: 0, y: -1000 } });
    }
    expect(door(m.head, "d")).toEqual({ offset: 3000, position: { x: 3000, y: 0 } });
  });

  it("keep two touching doors touching, not overlapping", () => {
    const m = corner(5000);
    hosted(m, "d", "a", 2000);
    hosted(m, "e", "a", 2900);
    m.ok({ type: "move_wall", wallId: "b", delta: { x: 0, y: 1500 } });
    expect([door(m.head, "d").offset, door(m.head, "e").offset]).toEqual([2000, 2900]);
  });

  it.each([500, 2700, 30000])("are not refused when the wall turns by %s mm over 4 m", (y) => {
    const m = corner(4000);
    hosted(m, "d", "a", 1000);
    m.ok({ type: "move_wall", wallId: "b", delta: { x: 0, y } });
    expect(door(m.head, "d").offset).toBe(1000);
  });

  it("keep their distance when the start follows partly sideways", () => {
    const m = room();
    hosted(m, "d", "w-1", 3000);
    m.ok({ type: "move_wall", wallId: "w-4", delta: { x: 1000, y: 200 } });
    expect(line(m.head, "w-1")).toEqual([{ x: 1000, y: 200 }, { x: 6000, y: 0 }]);
    expect(door(m.head, "d").offset).toBe(3000);
  });

  it("are refused, not shifted along, when the turned wall is too short for them", () => {
    const m = room();
    hosted(m, "d", "w-1", 3000);
    m.refused({ type: "move_wall", wallId: "w-2", delta: { x: 1139 - 6000, y: 1626 } });
    m.refused({ type: "move_line_end", elementId: "w-1", end: "end", to: { x: 1139, y: 1626 }, disjoin: true });
  });
});

describe("doors in the wall whose own end is dragged", () => {
  it("are measured again to whole mm, and refused beside a turning end, as before", () => {
    const m = twoLevels("dragged");
    wall(m, "a", { x: 0, y: 0 }, { x: 5000, y: 0 });
    hosted(m, "d", "a", 2000);
    m.ok({ type: "move_line_end", elementId: "a", end: "end", to: { x: 5000, y: 1500 } });
    expect(door(m.head, "d").offset).toBe(1916);
    const tight = room();
    hosted(tight, "d", "w-1", 450);
    expect(tight.refused({ type: "move_line_end", elementId: "w-1", end: "end", to: { x: 3441, y: 4915 }, disjoin: true })).toBe("door D would no longer fit in Wall w-1; drag the end less far, or move door D first");
  });
});

describe("a door and a switch beside it", () => {
  /** A switch on the wall's face. */
  const mount = (m: Log, id: string, elementId: string, stationMm: number): void => {
    m.ok({
      type: "place_part",
      partId: id,
      typeId: `type-${id}`,
      levelId: "L1",
      position: { x: 0, y: 0 },
      mark: id.toUpperCase(),
      offsetMm: 1200,
      host: { kind: "wall_face", elementId, stationMm, side: -1, faceOffsetMm: 0 },
      partType: {
        familyName: "Switch", typeName: id, category: "generic", hosting: "wall_face", typeParams: [], typeValues: {}, instanceParams: [], connectors: [],
        geometry: [{ kind: "box", center: [0, -20, 0], size: [80, 40, 100] }], symbol: [{ kind: "rect", center: [0, 0], size: [80, 40], pen: "medium" }], tagFields: ["mark"], source: { kind: "script" },
      },
    });
  };
  const gap = (m: Log): number => {
    const sw = element(m.head, "sw");
    if (sw.kind !== "part" || sw.host?.kind !== "wall_face") throw new Error("sw is not on a wall face");
    return sw.host.stationMm - door(m.head, "d").offset;
  };

  it.each([
    ["the start slides", "w-1", { type: "move_wall", wallId: "w-4", delta: { x: 1000, y: 0 } }],
    ["the end slides", "w-1", { type: "move_wall", wallId: "w-2", delta: { x: 1000, y: 0 } }],
    ["the wall turns", "w-1", { type: "move_wall", wallId: "w-2", delta: { x: 0, y: 3000 } }],
    ["the start slides and turns", "w-1", { type: "move_wall", wallId: "w-4", delta: { x: 1000, y: 200 } }],
    ["both ends follow", "w-1", { type: "move_elements", ids: ["w-2", "w-4"], delta: { x: 700, y: 0 } }],
    ["the wall itself is moved with an end held", "tee", { type: "move_wall", wallId: "tee", delta: { x: 500, y: 300 } }],
  ])("stay the same distance apart when %s", (_name, host, command) => {
    const m = room();
    wall(m, "tee", { x: 100, y: 2000 }, { x: 4000, y: 2000 });
    hosted(m, "d", host, 2000);
    mount(m, "sw", host, 2650);
    m.ok(command);
    expect(gap(m)).toBe(650);
  });
});

describe("doors that no longer fit", () => {
  it.each([
    ["the start", "w-4", { x: 2800, y: 0 }],
    ["the end", "w-2", { x: -2800, y: 0 }],
  ])("refuses in words when %s follows past the door, and changes nothing", (_name, wallId, delta) => {
    const m = room();
    hosted(m, "d", "w-1", 3000);
    const before = m.head;
    for (const command of [{ type: "move_wall", wallId, delta }, { type: "move_elements", ids: [wallId], delta }]) {
      expect(m.refused(command)).toBe("door D would no longer fit in Wall w-1, whose end follows this move; move it less far, move door D first, or disjoin the walls");
    }
    expect(m.head).toBe(before);
    m.ok({ type: "move_wall", wallId, delta, disjoin: true });
  });

  it("refuses when the larger hole around it would run past the end", () => {
    const m = room();
    hosted(m, "d", "w-1", 3000, { values: { "opening.cut_start_mm": 300 } });
    expect(m.refused({ type: "move_wall", wallId: "w-4", delta: { x: 2400, y: 0 } })).toBe("The hole around door D would run past the end of Wall w-1, whose end follows this move; move it less far, move door D first, or disjoin the walls");
    m.ok({ type: "move_wall", wallId: "w-4", delta: { x: 2250, y: 0 } });
    expect(door(m.head, "d")).toEqual({ offset: 750, position: { x: 3000, y: 0 } });
  });

  it("refuses when the neighbour passes the wall's other end, which would turn the wall round", () => {
    const m = room();
    hosted(m, "d", "w-1", 3000);
    expect(m.refused({ type: "move_wall", wallId: "w-2", delta: { x: -12000, y: 0 } })).toMatch(/^door D would no longer fit in Wall w-1/);
  });

  it.each(["move_line_end", "move_wall"] as const)("uses the jamb tolerance when %s shortens the wall", (type) => {
    const m = room();
    hosted(m, "d", "w-1", 3000);
    const shorten = (x: number) => type === "move_line_end"
      ? { type, elementId: "w-1", end: "end" as const, to: { x, y: 0 }, disjoin: true }
      : { type, wallId: "w-2", delta: { x: x - 6000, y: 0 } };
    const before = m.head;
    expect(m.refused(shorten(3449.4))).toMatch(/would no longer fit/);
    expect(m.head).toBe(before);
    m.ok(shorten(3449.6));
    expect(door(m.head, "d").offset).toBeCloseTo(type === "move_line_end" ? 2999.6 : 3000, 3);
  });

  it("takes a door exactly up to the end", () => {
    const m = room();
    hosted(m, "d", "w-1", 3000);
    m.ok({ type: "move_wall", wallId: "w-4", delta: { x: 2550, y: 0 } });
    expect(door(m.head, "d")).toEqual({ offset: 450, position: { x: 3000, y: 0 } });
  });
});

describe("doors that were already in trouble", () => {
  it("does not block a neighbour's move over a hole that already ran past the end, unless it would get worse", () => {
    const m = room();
    hosted(m, "d", "w-1", 700);
    // An older model can hold a hole that reaches past its wall's end.
    m.head = { ...m.head, elements: { ...m.head.elements, d: { ...element(m.head, "d"), values: { "opening.cut_start_mm": 400 } } as unknown as BimElement } };
    m.ok({ type: "move_wall", wallId: "w-2", delta: { x: 100, y: 0 } });
    expect(door(m.head, "d")).toEqual({ offset: 700, position: { x: 700, y: 0 } });
    m.ok({ type: "move_wall", wallId: "w-4", delta: { x: -100, y: 0 } });
    expect(door(m.head, "d")).toEqual({ offset: 800, position: { x: 700, y: 0 } });
    expect(m.refused({ type: "move_wall", wallId: "w-4", delta: { x: 200, y: 0 } })).toMatch(/The hole around door D would run past the end of Wall w-1/);
  });

  it("allows a slide at the start that leaves a pre-existing overrun at the far end unchanged", () => {
    const m = room();
    hosted(m, "d", "w-1", 5300);
    m.head = { ...m.head, elements: { ...m.head.elements, d: { ...element(m.head, "d"), values: { "opening.cut_end_mm": 400 } } as unknown as BimElement } };
    m.ok({ type: "move_wall", wallId: "w-4", delta: { x: 100, y: 0 } });
    expect(door(m.head, "d")).toEqual({ offset: 5200, position: { x: 5300, y: 0 } });
    expect(m.refused({ type: "move_wall", wallId: "w-2", delta: { x: -100, y: 0 } })).toMatch(/hole around door D/);
  });

  it("refuses to write a locked door, naming the neighbour's move and the way round it", () => {
    const m = room();
    hosted(m, "d", "w-1", 3000);
    m.ok({ type: "lock_elements", elementIds: ["d"], state: "existing", reason: "as surveyed" });
    const move = { type: "move_wall", wallId: "w-4", delta: { x: 1000, y: 0 } };
    expect(m.refused(move)).toBe("Door D is locked as existing conditions (as surveyed), so it can't be changed. Unlock it first, or disjoin the walls: Wall w-1 follows this move, which changes how far door D is from its start");
    // Its distance doesn't change here, so the lock has nothing to hold.
    m.ok({ type: "move_wall", wallId: "w-2", delta: { x: 1000, y: 0 } });
    m.ok({ ...move, disjoin: true });
  });

  it.each([
    ["follows", "w-1"],
    ["is moved", "w-4"],
  ])("names the wall, not the door, when the wall that %s is locked too", (_name, wallId) => {
    const m = room();
    hosted(m, "d", "w-1", 3000);
    m.ok({ type: "lock_elements", elementIds: ["d", wallId], state: "existing", reason: "as surveyed" });
    const words = `Wall ${wallId} is locked as existing conditions (as surveyed), so it can't be changed. Unlock it first`;
    expect(m.refused({ type: "move_wall", wallId: "w-4", delta: { x: 1000, y: 0 } })).toBe(words);
    expect(m.refused({ type: "move_line_end", elementId: "w-4", end: "end", to: { x: 1000, y: 0 } })).toBe(words);
    // Even when the door wouldn't fit either.
    expect(m.refused({ type: "move_wall", wallId: "w-4", delta: { x: 2800, y: 0 } })).toBe(words);
  });

  it("says the same when the door's category is locked", () => {
    const m = room();
    hosted(m, "d", "w-1", 3000);
    m.ok({ type: "lock_category", category: "doors_windows", locked: true });
    expect(m.refused({ type: "move_wall", wallId: "w-4", delta: { x: 1000, y: 0 } })).toMatch(/locked category .*Unlock the category first, or disjoin the walls: Wall w-1 follows this move/);
  });
});

describe("two people at once", () => {
  const moveDoor = { type: "move_elements", ids: ["d"], delta: { x: 500, y: 0 } };
  const moveNeighbour = { type: "move_wall", wallId: "w-4", delta: { x: 1000, y: 0 } };

  it.each([
    ["the neighbour is moved after the door", moveDoor, moveNeighbour, 3500],
    ["the door is moved after the neighbour", moveNeighbour, moveDoor, 2000],
  ])("conflict when %s from the same revision: both change the door's distance", (_name, first, second, offset) => {
    const m = room();
    hosted(m, "d", "w-1", 3000);
    const start = m.head;
    const commit = (who: string, head: ModelState, since: readonly Changeset[], command: unknown) =>
      withUpgradePolicy(
        () => true,
        () => planCommit(head, since, { idempotencyKey: `two-people-${who}`, baseRevision: start.revision, actor: { id: `human:${who}`, name: who, kind: "human" }, clientSessionId: who, command: commandSchema.parse(command) }, () => "2026-12-23T00:00:00.000Z"),
      );
    const one = commit("Bea", start, [], first);
    if (!one.ok) throw new Error(one.error.message);
    const two = commit("Al", one.model, [one.changeset], second);
    expect(two.ok ? "saved" : two.error).toMatchObject({ code: "conflict", message: "Bea changed d offset while you were editing" });
    expect(door(one.model, "d").offset).toBe(offset);
  });
});

describe("a diagonal wall", () => {
  it("brings a door back to the same offset after there-and-back moves, within the 0.001 mm the ends are stored to", () => {
    const m = twoLevels("diagonal");
    wall(m, "a", { x: 0, y: 0 }, { x: 5000, y: 3000 });
    wall(m, "b", { x: 0, y: 0 }, { x: -3000, y: 5000 });
    hosted(m, "d", "a", 3000);
    const at = door(m.head, "d").position;
    for (const x of [500, -500, 333, -333]) {
      m.ok({ type: "move_wall", wallId: "b", delta: { x, y: x * 0.6 } });
      expect(Math.hypot(door(m.head, "d").position.x - at.x, door(m.head, "d").position.y - at.y)).toBeLessThan(0.01);
    }
    expect(door(m.head, "d").offset).toBeCloseTo(3000, 2);
  });
});

describe("a door hard against the far corner of a diagonal wall", () => {
  it("is never refused, or moved by more than rounding, when the start slides away from it", () => {
    for (let i = 0; i < 40; i++) {
      const end = { x: 3000 + i * 37, y: 1000 + i * 53 };
      const length = Math.hypot(end.x, end.y);
      const m = twoLevels(`tight-${i}`);
      wall(m, "a", { x: 0, y: 0 }, end);
      wall(m, "b", { x: 0, y: 0 }, { x: -3000, y: 5000 });
      hosted(m, "d", "a", Math.floor((length - 450) * 1000) / 1000);
      const was = door(m.head, "d").position;
      const by = -(200 + i * 7) / length;
      m.ok({ type: "move_wall", wallId: "b", delta: { x: Math.round(end.x * by * 1000) / 1000, y: Math.round(end.y * by * 1000) / 1000 } });
      const now = door(m.head, "d").position;
      expect(Math.hypot(now.x - was.x, now.y - was.y)).toBeLessThan(0.004);
    }
  });
});

describe("what is attached to the door", () => {
  it("keeps its tag still, and its dimension the same", () => {
    const m = room();
    hosted(m, "d", "w-1", 3000);
    hosted(m, "e", "w-3", 3000);
    const base = { version: 1, authoredRev: {}, partition: { level: "Level 1", zone: "A", discipline: "architecture" } };
    const tag = { ...base, id: "t", kind: "tag", targetId: "d", offset: { x: 0, y: 500 }, position: { x: 3000, y: 500 }, text: "D" } as unknown as BimElement;
    const dim = { ...base, id: "dim", kind: "dimension", aId: "d", bId: "e", valueMm: 4000 } as unknown as BimElement;
    m.head = { ...m.head, elements: { ...m.head.elements, t: tag, dim } };
    m.ok({ type: "move_wall", wallId: "w-4", delta: { x: 1000, y: 0 } });
    expect(element(m.head, "t")).toMatchObject({ position: { x: 3000, y: 500 } });
    expect(element(m.head, "dim")).toMatchObject({ valueMm: 4000 });
  });
});

describe("a change recorded before this fix", () => {
  it("still replays to what it recorded, door included", () => {
    const m = room();
    hosted(m, "d", "w-1", 3000);
    const before = m.head;
    const cs = m.ok({ type: "move_wall", wallId: "w-4", delta: { x: 1000, y: 0 } });
    // The old record: the door kept its offset, so it stood 1000 mm further along.
    const slid = { ...element(m.head, "d"), offset: 3000, position: { x: 4000, y: 0 } } as BimElement;
    const recorded: Changeset = { ...cs, elements: cs.elements.map((el) => (el.id === "d" ? slid : el)), authored: cs.authored.filter((a) => a.elementId !== "d"), intents: cs.intents.filter((i) => !("elementId" in i && i.elementId === "d")) };
    expect(door(applyChangeset(before, recorded), "d")).toEqual({ offset: 3000, position: { x: 4000, y: 0 } });
  });
});

describe("any other line that hosts openings", () => {
  const ID = "doors-follow-addon";
  type Fence = { id: string; kind: "zz.fence"; start: Vec2; end: Vec2 };
  const fenceOf = (el: BimElement): Fence | null => {
    const r: unknown = el;
    return typeof r === "object" && r !== null && "kind" in r && r.kind === "zz.fence" ? (r as Fence) : null;
  };
  const PACK = definePack({ id: "zz", name: "Fence", version: "1.0.0", kernel: "^1.13.0" }, [
    contribute(LINE_JOIN_POINT, [
      {
        kind: "zz.fence",
        label: "Fence",
        styles: ["butt"],
        joinsWith: ["wall"],
        line: (el) => {
          const f = fenceOf(el);
          return f ? { start: f.start, end: f.end, widthMm: 50, levelId: asElementId("L1") } : null;
        },
        priority: () => 1,
        withLine: (el, l) => ({ ...el, start: l.start, end: l.end }) as BimElement,
      },
    ]),
  ]);
  afterEach(() => unbindModelPacks(ID));

  it("measures a gate again when the fence follows the wall it meets", () => {
    bindModelPacks(ID, PackSet.create([PACK]));
    const fence = { id: asElementId("f"), kind: "zz.fence", version: 1, authoredRev: {}, start: { x: 6000, y: 0 }, end: { x: 12000, y: 0 } } as unknown as BimElement;
    const m = new Log(modelWith([modelWall("W", { x: 6000, y: 0 }, { x: 6000, y: 4000 }), fence], ID));
    m.ok({ type: "create_hosted", elementId: "gate", kind: "opening", openingType: "door", mark: "G1", hostId: "f", s: 3000, side: 1, size: { widthMm: 900, heightMm: 2100 } });
    m.ok({ type: "move_wall", wallId: "W", delta: { x: 1000, y: 0 } });
    expect((m.head.elements.f as unknown as Fence).start).toEqual({ x: 7000, y: 0 });
    expect(door(m.head, "gate")).toEqual({ offset: 2000, position: { x: 9000, y: 0 } });
  });
});

describe("hosted openings and locks when a wall moves", () => {
  it.each([
    ["a joined end turns", { type: "move_wall", wallId: "w-4", delta: { x: 300, y: 100 } }],
    ["a neighbour's end is dragged", { type: "move_line_end", elementId: "w-2", end: "start", to: { x: 6000, y: 500 } }],
    ["both ends follow", { type: "move_elements", ids: ["w-2", "w-4"], delta: { x: 300, y: 0 } }],
    ["the host itself moves", { type: "move_wall", wallId: "w-1", delta: { x: 0, y: 300 }, disjoin: true }],
  ])("refuses before a locked window moves when %s", (_how, command) => {
    const m = room();
    hosted(m, "win", "w-1", 3000, { openingType: "window", size: { widthMm: 600, heightMm: 1200 } });
    m.ok({ type: "lock_elements", elementIds: ["win"], state: "issued", reason: "frame installed" });
    const before = m.head;
    expect(m.refused(command)).toMatch(/Window WIN is locked as issued work .*frame installed/);
    expect(m.head).toBe(before);
  });

  it("keeps a category-locked door still, and moving just the far end remains undoable", () => {
    const m = room();
    hosted(m, "d", "w-1", 3000);
    m.ok({ type: "lock_category", category: "doors_windows", locked: true });
    const original = element(m.head, "d");
    expect(m.refused({ type: "move_wall", wallId: "w-2", delta: { x: 100, y: 200 } })).toMatch(/locked category/);
    const change = m.ok({ type: "move_wall", wallId: "w-2", delta: { x: 100, y: 0 } });
    m.ok({ type: "undo", revision: change.revision });
    expect(element(m.head, "d")).toEqual(original);
  });

  it("keeps an off-axis fill, its rough cut and links through a joint move and undo", () => {
    const m = room();
    const values = { "opening.cut_start_mm": 100, "opening.cut_end_mm": 150, "opening.fill_offset_mm": 25 };
    hosted(m, "d", "w-1", 3000.25, { values });
    const before = element(m.head, "d");
    const change = m.ok({ type: "move_wall", wallId: "w-4", delta: { x: 1000, y: 0 } });
    expect(element(m.head, "d")).toMatchObject({ id: before.id, mark: "D", hostId: "w-1", values, offset: 2000.25, position: { x: 3000.25, y: 25 } });
    expect(m.refused({ type: "move_wall", wallId: "w-2", delta: { x: -2500, y: 0 } })).toMatch(/hole around door D/);
    m.ok({ type: "undo", revision: change.revision });
    expect(element(m.head, "d")).toMatchObject({ id: before.id, mark: "D", hostId: "w-1", values, offset: 3000.25, position: { x: 3000.25, y: 25 } });
  });
});

it("refuses a turned joint that would clip only the extended cut at the far jamb", () => {
  const m = room();
  hosted(m, "d", "w-1", 3000, { values: { "opening.cut_end_mm": 150 } });
  const before = m.head;
  expect(m.refused({ type: "move_wall", wallId: "w-2", delta: { x: -2500, y: 100 } })).toMatch(/hole around door D/);
  expect(m.head).toBe(before);
});
