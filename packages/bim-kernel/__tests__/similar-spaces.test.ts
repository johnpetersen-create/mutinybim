/**
 * @jest-environment node
 *
 * #2265 first slice: "rooms like this one". Office A and Office C are built
 * from their walls (C and its Store D a copy of A and Store B 20 m east,
 * each office's door in the wall it shares with its store). Outline spaces stand beside them: one the same size
 * as A with no walls, one drawn but with no ceiling height, one only typed.
 * Identical rooms rank first, a property a room lacks is named as missing and
 * never counts as a match, and changing a weight changes the order.
 */
import { asElementId, executeCommand, type BimElement, type ModelState } from "../src";
import { similarSpaces, similarSpaceWeightsProblem, type SimilarSpaces } from "../src/spaces/similar-spaces";
import { Log } from "./a13a-fixtures";
import { modelWith, wall } from "./a13b-fixtures";

const OFFICE = { libraryId: "test", useId: "office", name: "Office" };
const STORE = { libraryId: "test", useId: "storage", name: "Storage" };
const ALL = { use: 1, area: 1, aspect: 1, ceilingHeight: 1, exteriorWallLength: 1, doors: 1 } as const;

function door(id: string, hostId: string, at: { x: number; y: number }): BimElement {
  return { id: asElementId(id), kind: "opening", version: 1, authoredRev: {}, partition: { level: "Level 1", zone: "A", discipline: "architecture" }, openingType: "door", mark: id, hostId, offset: 2000, width: 900, height: 2100, position: at } as unknown as BimElement;
}

/** Four walls around (x0, 0)–(x0 + 6000, 4000) and a door in the east wall. */
function officeWalls(p: string, x0: number, east = true): BimElement[] {
  return [
    wall(`${p}-s`, { x: x0, y: 0 }, { x: x0 + 6000, y: 0 }, { wallType: "Exterior 8in" }),
    wall(`${p}-w`, { x: x0, y: 4000 }, { x: x0, y: 0 }, { wallType: "Exterior 8in" }),
    wall(`${p}-n`, { x: x0 + 6000, y: 4000 }, { x: x0, y: 4000 }, { wallType: "Exterior 8in" }),
    ...(east ? [wall(`${p}-e`, { x: x0 + 6000, y: 0 }, { x: x0 + 6000, y: 4000 })] : []),
    door(`${p}-door`, `${p}-e`, { x: x0 + 6000, y: 2000 }),
  ];
}

function outlineSpace(id: string, number: string, extra: Record<string, unknown>): BimElement {
  return { id: asElementId(id), kind: "space", version: 1, authoredRev: {}, number, name: number, levelId: asElementId("L1"), origin: { kind: "drawn" }, ...extra } as unknown as BimElement;
}
const rect = (x0: number, y0: number, w: number, h: number) => ({ kind: "outline", outline: [{ x: x0, y: y0 }, { x: x0 + w, y: y0 }, { x: x0 + w, y: y0 + h }, { x: x0, y: y0 + h }] });

function campus(): Log {
  const m = new Log(
    modelWith(
      [
        ...officeWalls("A", 0),
        wall("B-s", { x: 6000, y: 0 }, { x: 10000, y: 0 }),
        wall("B-e", { x: 10000, y: 0 }, { x: 10000, y: 4000 }),
        wall("B-n", { x: 10000, y: 4000 }, { x: 6000, y: 4000 }),
        ...officeWalls("C", 20000),
        wall("D-s", { x: 26000, y: 0 }, { x: 30000, y: 0 }),
        wall("D-e", { x: 30000, y: 0 }, { x: 30000, y: 4000 }),
        wall("D-n", { x: 30000, y: 4000 }, { x: 26000, y: 4000 }),
        outlineSpace("o-twin", "201", { bounds: rect(40000, 0, 5800, 3800), use: OFFICE, ceilingHeightMm: 3000 }),
        outlineSpace("o-noceiling", "202", { bounds: rect(50000, 0, 5800, 3800), use: OFFICE }),
        outlineSpace("o-typed", "203", { bounds: { kind: "none" }, use: OFFICE, ceilingHeightMm: 3000 }),
      ],
      "similar-spaces",
    ),
  );
  m.ok({ type: "place_space_in_walls", spaceId: "s-a", levelId: "L1", seed: { x: 3000, y: 2000 }, number: "101", name: "Office A", use: OFFICE });
  m.ok({ type: "place_space_in_walls", spaceId: "s-b", levelId: "L1", seed: { x: 8000, y: 2000 }, number: "102", name: "Store B", use: STORE });
  m.ok({ type: "place_space_in_walls", spaceId: "s-c", levelId: "L1", seed: { x: 23000, y: 2000 }, number: "103", name: "Office C", use: OFFICE });
  m.ok({ type: "place_space_in_walls", spaceId: "s-d", levelId: "L1", seed: { x: 28000, y: 2000 }, number: "104", name: "Store D", use: STORE });
  for (const spaceId of ["s-a", "s-b", "s-c", "s-d"]) m.ok({ type: "edit_space", spaceId, ceilingHeightMm: 3000 });
  return m;
}

function read(model: ModelState, to: string, weights: Record<string, number>, limit?: number): SimilarSpaces {
  const r = similarSpaces(model.elements, asElementId(to), { weights, ...(limit !== undefined ? { limit } : {}) });
  if ("refused" in r) throw new Error(r.refused);
  return r;
}

describe("similar spaces (#2265)", () => {
  let model: ModelState;
  beforeAll(() => {
    model = campus().head;
  });

  it("ranks an identical room first, with every property at 1", () => {
    const r = read(model, "s-a", ALL);
    expect(r.query.traits.doors).toEqual({ value: 1 });
    expect(r.query.wallTypes).toEqual(["Exterior 8in", "Partition"]);
    expect(r.results[0]?.spaceId).toBe("s-c");
    expect(r.results[0]?.weighted).toBe(1);
    expect(r.results[0]?.properties.map((p) => [p.name, p.close])).toEqual([["use", 1], ["area", 1], ["aspect", 1], ["ceilingHeight", 1], ["exteriorWallLength", 1], ["doors", 1]]);
    expect(r.results[0]?.missing).toEqual([]);
    expect(r.compared).toBe(6);
  });

  it("names a property a room can't give as missing, with the reason, and never counts it as a match", () => {
    const r = read(model, "s-a", ALL, 50);
    const twin = r.results.find((m) => m.spaceId === "o-twin");
    // Same use, size, shape and ceiling, but no walls: 4 of 6 properties match.
    expect(twin?.weighted).toBe(round(4 / 6));
    expect(twin?.missing).toEqual(["exteriorWallLength", "doors"]);
    expect(twin?.properties.find((p) => p.name === "doors")).toMatchObject({ query: 1, match: null, close: null, missing: { side: "match", reason: expect.stringMatching(/not bounded by walls/) } });
    const typed = r.results.find((m) => m.spaceId === "o-typed");
    expect(typed?.properties.find((p) => p.name === "area")?.missing).toEqual({ side: "match", reason: "not drawn yet" });
    const noCeiling = r.results.find((m) => m.spaceId === "o-noceiling");
    expect(noCeiling?.properties.find((p) => p.name === "ceilingHeight")?.missing).toEqual({ side: "match", reason: "no ceiling height set" });
    // From the other side: the query lacks it, both lack it.
    const fromTwin = read(model, "o-twin", { doors: 1, ceilingHeight: 1 }, 50);
    expect(fromTwin.results.find((m) => m.spaceId === "s-a")?.properties.find((p) => p.name === "doors")?.missing?.side).toBe("query");
    expect(fromTwin.results.find((m) => m.spaceId === "o-noceiling")?.properties.find((p) => p.name === "doors")?.missing?.side).toBe("both");
    expect(fromTwin.results.find((m) => m.spaceId === "o-noceiling")?.weighted).toBe(0);
  });

  it("changing a weight changes the order as expected", () => {
    const byUse = read(model, "s-a", { use: 1 }, 50).results.map((m) => m.spaceId);
    expect(byUse.slice(-2)).toEqual(["s-b", "s-d"]);
    // Store B has one exterior wall and the same door; on exterior length and doors alone the outline offices fall below it.
    const byEdges = read(model, "s-a", { exteriorWallLength: 1, doors: 1 }, 50).results.map((m) => m.spaceId);
    expect(byEdges.slice(0, 2)).toEqual(["s-c", "s-b"]);
    // A zero weight leaves a property out of the comparison altogether.
    const r = read(model, "s-a", { use: 1, doors: 0 });
    expect(r.weights).toEqual({ use: 1 });
    expect(r.results[0]?.properties.map((p) => p.name)).toEqual(["use"]);
  });

  it("lists what a match has that the query doesn't: wall types and open questions", () => {
    const asked = executeCommand(model, { type: "add_question", questions: [{ questionId: "q-c", number: "Q-9", text: "Is C's door rated?", askOf: "Architect", anchor: { point: { levelId: "L1", position: { x: 23000, y: 1000 } } } }] });
    if (!asked.ok) throw new Error(asked.error.message);
    const r = read(asked.model, "s-b", { use: 1 }, 50);
    const c = r.results.find((x) => x.spaceId === "s-c");
    expect(c?.extra.wallTypes).toEqual(["Exterior 8in"]);
    expect(c?.extra.openQuestions).toEqual([{ id: "q-c", number: "Q-9", text: "Is C's door rated?" }]);
    expect(r.results.find((x) => x.spaceId === "s-a")?.extra.openQuestions).toEqual([]);
  });

  it("lists the part types placed in a match that the query has none of", () => {
    const elements = { ...model.elements } as Record<string, BimElement>;
    const raw = (el: Record<string, unknown>) => ({ version: 1, authoredRev: {}, ...el }) as unknown as BimElement;
    elements["pt-desk"] = raw({ id: "pt-desk", kind: "part_type", definition: { familyName: "Desk", typeName: "1500 x 750" } });
    elements["pt-sink"] = raw({ id: "pt-sink", kind: "part_type", definition: { familyName: "Sink", typeName: "Lab" } });
    const part = (id: string, typeId: string, x: number) => raw({ id, kind: "part", typeId, levelId: "L1", position: { x, y: 3000 }, offsetMm: 0, rotationDeg: 0, mark: id, values: {} });
    elements["desk-a"] = part("desk-a", "pt-desk", 3000);
    elements["desk-c"] = part("desk-c", "pt-desk", 23000);
    elements["sink-c"] = part("sink-c", "pt-sink", 24000);
    elements["lost-c"] = part("lost-c", "pt-gone", 25000);
    const r = similarSpaces(elements, asElementId("s-a"), { weights: { use: 1 } });
    if ("refused" in r) throw new Error(r.refused);
    expect(r.query.partTypes).toEqual(["Desk: 1500 x 750"]);
    expect(r.results.find((x) => x.spaceId === "s-c")?.extra.partTypes).toEqual(["pt-gone (type not in the model)", "Sink: Lab"]);
  });

  it("reports a wall that is gone as unreadable instead of dropping its edge", () => {
    const elements = { ...model.elements } as Record<string, BimElement>;
    delete elements["C-n"];
    const r = similarSpaces(elements, asElementId("s-a"), { weights: ALL, limit: 50 });
    if ("refused" in r) throw new Error(r.refused);
    const c = r.results.find((x) => x.spaceId === "s-c");
    expect(c?.properties.find((p) => p.name === "exteriorWallLength")?.missing).toEqual({ side: "match", reason: "1 of its 4 edges name an element that is gone" });
    expect(c?.weighted).toBeLessThan(1);
  });

  it("leaves out the spaces the query sits inside, and says so", () => {
    const elements = { ...model.elements } as Record<string, BimElement>;
    elements["s-suite"] = outlineSpace("s-suite", "100", { name: "Suite", bounds: rect(-100, -100, 10200, 4200) });
    elements["s-a"] = { ...(elements["s-a"] as BimElement), parentId: asElementId("s-suite") } as BimElement;
    const m = { head: { ...model, elements } };
    const r = read(m.head, "s-a", ALL, 50);
    expect(r.results.map((x) => x.spaceId)).not.toContain("s-suite");
    expect(r.excluded).toEqual([{ spaceId: "s-suite", number: "100", name: "Suite", reason: "the query sits inside it" }]);
    expect(read(m.head, "s-suite", ALL, 50).excluded).toEqual([{ spaceId: "s-a", number: "101", name: "Office A", reason: "it sits inside the query" }]);
  });

  it("refuses an unknown space, a non-space, empty or bad weights and a bad limit, in words", () => {
    const refused = (to: string, weights: unknown, limit?: number) => {
      const r = similarSpaces(model.elements, asElementId(to), { weights: weights as Record<string, number>, ...(limit !== undefined ? { limit } : {}) });
      return "refused" in r ? r.refused : null;
    };
    expect(refused("nope", ALL)).toBe("There is no space nope.");
    expect(refused("A-s", ALL)).toBe("A-s is a wall, not a space.");
    expect(refused("s-a", undefined)).toMatch(/Give the weights/);
    expect(refused("s-a", {})).toMatch(/at least one weight above 0/);
    expect(refused("s-a", { use: 0 })).toMatch(/at least one weight above 0/);
    expect(refused("s-a", { colour: 1 })).toMatch(/no property "colour"/);
    expect(refused("s-a", { area: -1 })).toMatch(/0 or above/);
    expect(refused("s-a", { area: Number.NaN })).toMatch(/0 or above/);
    expect(refused("s-a", ALL, 0)).toMatch(/1 to 50/);
    expect(refused("s-a", ALL, 51)).toMatch(/1 to 50/);
    expect(refused("s-a", ALL, 2.5)).toMatch(/1 to 50/);
    expect(similarSpaceWeightsProblem([1])).toMatch(/object/);
  });

  it("keeps the limit and orders ties by number", () => {
    const r = read(model, "s-a", { ceilingHeight: 1 }, 2);
    expect(r.results.map((x) => x.number)).toEqual(["102", "103"]);
    expect(r.compared).toBe(6);
  });
});

function round(v: number): number {
  return Math.round(v * 1000) / 1000;
}

describe("current space evidence", () => {
  const base = campus().head;
  const rooms = (extra: BimElement[]) => ({ ...base, elements: { ...base.elements, ...Object.fromEntries(extra.map((el) => [el.id, el])) } });

  it("keeps independent pinned uses distinct and normalizes only the arithmetic", () => {
    const other = outlineSpace("other", "901", { bounds: { kind: "none" }, use: { ...OFFICE, libraryId: "another" }, ceilingHeightMm: 1200 });
    const m = rooms([other]);
    const scores = (w: number) => read(m, "o-typed", { use: w, ceilingHeight: w }, 50).results.map((r) => [r.spaceId, r.weighted]);
    expect(read(m, "o-typed", { use: 1 }).query.traits.use.value).toBe("office");
    expect(scores(1e308)).toEqual(scores(1));
    expect(scores(1)).toContainEqual(["other", 0.2]);
    const tiny = read(m, "o-typed", { ceilingHeight: Number.MIN_VALUE }, 50);
    expect(tiny.results.find((r) => r.spaceId === "other")?.weighted).toBe(0.4);
    expect(tiny.weights.ceilingHeight).toBe(Number.MIN_VALUE);
  });

  it("does not rank an open boundary using the retained outline", () => {
    const room = base.elements["s-a"];
    if (room?.kind !== "space" || room.bounds.kind !== "bounded") throw new Error("Expected a bounded space");
    const opened = rooms([{ ...room, bounds: { ...room.bounds, open: { near: { x: 0, y: 0 } } } }]);
    const traits = read(opened, "s-a", ALL).query.traits;
    for (const item of [traits.area, traits.aspect, traits.exteriorWallLength, traits.doors]) expect(item.value).toBeNull();
  });

  it("uses a drawn ceiling before the room height and reports partial coverage", () => {
    const ceiling = (width: number) => ({ id: "ceiling", kind: "ceiling", levelId: "L1", version: 1, authoredRev: {},
      form: "flat", heightMm: 2400, outline: rect(40000, 0, width, 3800).outline }) as unknown as BimElement;
    expect(read(rooms([ceiling(5800)]), "o-twin", ALL).query.traits.ceilingHeight.value).toBe(2400);
    expect(read(rooms([ceiling(3000)]), "o-twin", ALL).query.traits.ceilingHeight.value).toBeNull();
  });
});
