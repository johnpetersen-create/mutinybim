/**
 * @jest-environment node
 *
 * Gate: the coordination lint tells the truth about a moving part's travel.
 *
 * Written against upstream main 737b7925 (9 Dec 2026), where cases 1, 2, 3a, 3b and 4 fail and the
 * fixture checks and both controls pass. All eleven pass on the fork commit 9e855bc8, which carries
 * the unlanded fixes. Synthetic inputs only: the kernel's folding-leaves example and one made-up block.
 *
 * What it holds a fix to:
 *   1. A full check and a per-edit check agree about travel, however far the obstacle or the edit is
 *      from the parked part.
 *   2. A travel the kernel marks `uncertified` is tested against its proven reach, and the finding says so.
 *   3. A travel with no proven reach, or one that could not be posed at all, is said. Never silence.
 *   4. A travel that is proven clear stays silent (the controls), so a fix cannot pass by flagging everything.
 *
 * Version 2 (9 Dec 2026) adds the "only the bounding boxes overlap" group: an obstacle whose own solid is
 * clear of the proven travel box is not reported, however its bounding box lies, and one that crosses the
 * box still is. On main those four pass. On astra/travel-lint-truth 5df7a34f and on the fork commit
 * 9e855bc8 the two "clear" ones fail.
 */
import { exampleFoldingLeaves, isPartModel3, partClearances, type BimElement, type PartInstance, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { LintEngine, lintEdit, type Finding, type LintBlockFinding } from "../src";
import { config, engineFor, Model } from "./fixtures";

const DOOR_TYPE = "gate-door-type";
const DOOR = "gate-door";
const BLOCK = "gate-block";
const PIVOT = { x: 10_000, y: 10_000 };
/** 40 m from the pivot on each axis: outside every reach in this file. */
const FAR = { x: 50_000, y: 50_000 };
/** The pair lies along +y at 90°. This point is 1.5 m up the swing and clear of the parked (flat) pair. */
const IN_SWING = { x: PIVOT.x - 20, y: PIVOT.y + 1_500 };

type Travel = "certified" | "uncertified_with_reach" | "uncertified_no_reach" | "refused";

/**
 * The folding-leaves example with its closure removed, so the pivot alone drives a rigid pair.
 * - certified: the pivot is a straight line in the driver.
 * - uncertified_with_reach: the pivot returns to flat at every tested state of a 4-step sweep.
 * - uncertified_no_reach: the pivot's axis reads the driver, so no reach can be shown.
 * - refused: one step turns the pivot past its 90° limit, so the sweep cannot be posed.
 */
function door(travel: Travel, opts: { readonly leafMm?: number; readonly to?: number } = {}): PartTypeDefinition {
  const base = exampleFoldingLeaves();
  if (!base.model || !isPartModel3(base.model)) throw new Error("the folding-leaves example is no longer a schema 3 part");
  const steps = travel === "uncertified_with_reach" ? 4 : travel === "refused" ? 1 : undefined;
  const angle = travel === "uncertified_with_reach" ? "90 * sin(fold_q * 720)" : travel === "refused" ? "180 * fold_q" : "90 * fold_q";
  return {
    ...base,
    typeValues: { ...base.typeValues, ...(opts.leafMm !== undefined ? { leaf_width: opts.leafMm } : {}) },
    positions: base.positions?.map((p) => (p.sweep ? { ...p, sweep: { ...p.sweep, to: opts.to ?? 1, ...(steps !== undefined ? { steps } : {}) } } : p)),
    model: {
      ...base.model,
      closures: [],
      joints: base.model.joints.map((j) => {
        if (j.kind !== "revolute") return j;
        if (j.id !== "pivot") return { ...j, value: 0 };
        const axis = travel === "uncertified_no_reach" ? { ...j.axis, at: { ...j.axis.at, x: { formula: "0 * fold_q" } } } : j.axis;
        return { ...j, axis, value: { formula: angle } };
      }),
    },
  };
}

const block: PartTypeDefinition = {
  familyName: "Gate", typeName: "Block", category: "generic", typeParams: [], typeValues: {}, instanceParams: [],
  geometry: [{ kind: "box", center: [0, 0, 500], size: [300, 300, 1000] }], symbol: [{ kind: "rect", center: [0, 0], size: [300, 300] }],
  connectors: [], tagFields: [], source: { kind: "builtin", libraryVersion: "gate" },
};

/** A thin 8 m bar: turned 45°, its bounding box is far larger than the bar. */
const bar: PartTypeDefinition = {
  familyName: "Gate", typeName: "Bar", category: "generic", typeParams: [], typeValues: {}, instanceParams: [],
  geometry: [{ kind: "box", center: [0, 0, 500], size: [8000, 100, 1000] }], symbol: [{ kind: "rect", center: [0, 0], size: [8000, 100] }],
  connectors: [], tagFields: [], source: { kind: "builtin", libraryVersion: "gate" },
};
const BAR = "gate-bar";

function scene(def: PartTypeDefinition, blockAt: { readonly x: number; readonly y: number }, doorTurnDeg = 0): Model {
  const m = new Model();
  // Raw records: this fixture commits with no peer features, so the write gate (rightly) refuses a schema 3 type.
  m.put(
    { id: DOOR_TYPE, version: 1, authoredRev: {}, kind: "part_type", definition: def } as unknown as BimElement,
    { id: DOOR, version: 1, authoredRev: {}, kind: "part", typeId: DOOR_TYPE, levelId: "lvl-1", position: PIVOT, rotationDeg: doorTurnDeg, offsetMm: 0, mark: "FD-1", values: {} } as unknown as BimElement,
  );
  m.ok({ type: "place_part", partId: BLOCK, typeId: "gate-block-type", partType: block, levelId: "lvl-1", position: blockAt, offsetMm: 0, mark: "BLK-1" });
  return m;
}

const cfg = config({ ruleset: "issue" });
const aboutDoor = (findings: readonly Finding[]): Finding[] => findings.filter((f) => f.elementIds.includes(DOOR));
const key = (rule: string, ids: readonly string[]): string => `${rule}|${[...ids].sort().join(",")}`;
const keysOf = (findings: readonly Finding[]): string[] => aboutDoor(findings).map((f) => key(f.rule, f.elementIds)).sort();
const blockKeys = (rows: readonly LintBlockFinding[]): string[] => rows.filter((r) => r.ids.includes(DOOR)).map((r) => key(r.rule, r.ids)).sort();

/** One saved edit, linted both ways: the per-edit block, and what a full check gained across it. */
function edit(m: Model, change: (m: Model) => readonly string[]): { readonly perEdit: string[]; readonly gained: string[]; readonly after: Finding[] } {
  const engine = new LintEngine();
  engine.build(m.head);
  const before = m.head;
  const had = new Set(keysOf(engine.check({ config: cfg })));
  const changedIds = change(m);
  // Compare geometry independently of runner speed. The expiry control below exercises deferral.
  const lint = lintEdit(engine, { before, after: m.head, changedIds, options: { config: cfg }, budgetMs: Number.POSITIVE_INFINITY });
  expect(lint.status).toBe("ok");
  const after = engineFor(m.head).check({ config: cfg });
  return { perEdit: blockKeys(lint.new), gained: keysOf(after).filter((k) => !had.has(k)), after };
}

const moveBlock = (to: { readonly x: number; readonly y: number }) => (m: Model): readonly string[] => {
  const at = (m.head.elements[BLOCK] as PartInstance).position;
  return m.ok({ type: "move_elements", ids: [BLOCK], delta: { x: to.x - at.x, y: to.y - at.y } });
};

describe("the fixtures are what they say (kernel, passes on main)", () => {
  const travelOf = (def: PartTypeDefinition) => {
    const m = scene(def, FAR);
    return partClearances(m.head, m.head.elements[DOOR] as PartInstance).find((z) => z.id === "travel.swept");
  };
  it("certified: a box with no uncertified mark", () => {
    const zone = travelOf(door("certified"));
    expect(zone).toBeDefined();
    expect(zone?.uncertified).toBeUndefined();
  });
  it("uncertified with reach: marked, with a reach", () => {
    const zone = travelOf(door("uncertified_with_reach"));
    expect(zone?.uncertified).toBeDefined();
    expect(zone?.reach).toBeDefined();
  });
  it("uncertified without reach: marked, no reach", () => {
    const zone = travelOf(door("uncertified_no_reach"));
    expect(zone?.uncertified).toBeDefined();
    expect(zone?.reach).toBeUndefined();
  });
  it("refused: no swept zone at all", () => expect(travelOf(door("refused"))).toBeUndefined());
});

describe("controls: a proven-clear travel stays silent (passes on main)", () => {
  for (const travel of ["certified", "uncertified_with_reach"] as const) {
    it(`${travel}: nothing within reach, no finding about the door, before or after a far-away edit`, () => {
      const m = scene(door(travel), FAR);
      expect(aboutDoor(engineFor(m.head).check({ config: cfg }))).toEqual([]);
      const { perEdit, gained } = edit(m, moveBlock({ x: FAR.x + 2_000, y: FAR.y }));
      expect(gained).toEqual([]);
      expect(perEdit).toEqual([]);
    });
  }
});

describe("only the bounding boxes overlap (passes on main; the two clear cases fail on 5df7a34f)", () => {
  const placeBar = (m: Model, at: { readonly x: number; readonly y: number }): readonly string[] =>
    m.ok({ type: "place_part", partId: BAR, typeId: "gate-bar-type", partType: bar, levelId: "lvl-1", position: at, rotationDeg: 45, offsetMm: 0, mark: "BAR-1" });
  const names = (findings: readonly Finding[], other: string): Finding[] => aboutDoor(findings).filter((f) => f.elementIds.includes(other));

  it("clear: a diagonal bar over 1 m from the travel box is not reported, in a full check or as an edit", () => {
    // The bar runs along y = x - 4000 from the pivot; the travel box's nearest corner is about 1.1 m from it.
    const m = scene(door("certified"), FAR);
    const { perEdit, gained, after } = edit(m, (model) => placeBar(model, { x: PIVOT.x + 3_500, y: PIVOT.y - 500 }));
    expect(aboutDoor(after)).toEqual([]);
    expect(gained).toEqual([]);
    expect(perEdit).toEqual([]);
  });

  it("clear: a block half a metre outside the travel of a door turned 45° is not reported", () => {
    const m = scene(door("certified"), FAR, 45);
    const { perEdit, gained, after } = edit(m, moveBlock({ x: PIVOT.x + 1_400, y: PIVOT.y + 300 }));
    expect(aboutDoor(after)).toEqual([]);
    expect(gained).toEqual([]);
    expect(perEdit).toEqual([]);
  });

  it("crossing: a diagonal bar through the travel box is still reported", () => {
    // Along y = x + 1000 from the pivot: through the travel box, and clear of the parked (flat) pair.
    const m = scene(door("certified"), FAR);
    const { perEdit, gained, after } = edit(m, (model) => placeBar(model, { x: PIVOT.x + 700, y: PIVOT.y + 1_700 }));
    expect(names(after, BAR).length).toBeGreaterThan(0);
    expect(gained).toEqual([key("clearance-intrusion", [DOOR, BAR])]);
    expect(perEdit).toEqual(gained);
  });

  it("crossing: a block inside the travel of a door turned 45° is still reported", () => {
    // IN_SWING, turned 45° about the pivot with the door.
    const m = scene(door("certified"), FAR, 45);
    const { perEdit, gained, after } = edit(m, moveBlock({ x: PIVOT.x - 1_075, y: PIVOT.y + 1_047 }));
    expect(names(after, BLOCK).length).toBeGreaterThan(0);
    expect(gained).toEqual([key("clearance-intrusion", [DOOR, BLOCK])]);
    expect(perEdit).toEqual(gained);
  });
});

describe("gate (fails on main 737b7925)", () => {
  it("case 1: an obstacle moved into the far end of a long certified travel is new in the per-edit check", () => {
    // 5 m leaves reach 10 m from the pivot; the default scope radius is 10 ft.
    const m = scene(door("certified", { leafMm: 5_000 }), FAR);
    const { perEdit, gained } = edit(m, moveBlock({ x: PIVOT.x - 20, y: PIVOT.y + 9_000 }));
    expect(gained).toEqual([key("clearance-intrusion", [DOOR, BLOCK])]);
    expect(perEdit).toEqual(gained);
  });

  it("case 2: an uncertified travel is tested against its proven reach, and says it is uncertified", () => {
    const standing = scene(door("uncertified_with_reach"), IN_SWING);
    const hits = aboutDoor(engineFor(standing.head).check({ config: cfg })).filter((f) => f.elementIds.includes(BLOCK));
    expect(hits.length).toBeGreaterThan(0);
    for (const hit of hits) expect(hit.message).toMatch(/uncertified/i);

    const { perEdit, gained } = edit(scene(door("uncertified_with_reach"), FAR), moveBlock(IN_SWING));
    expect(gained.length).toBeGreaterThan(0);
    expect(perEdit).toEqual(gained);
  });

  for (const [label, travel] of [["3a: a travel with no proven reach", "uncertified_no_reach"], ["3b: a travel that cannot be posed", "refused"]] as const) {
    it(`case ${label} is said on the part itself, with nothing nearby`, () => {
      const m = scene(door(travel), FAR);
      const said = aboutDoor(engineFor(m.head).check({ config: cfg }));
      expect(said.length).toBeGreaterThan(0);
      for (const f of said) {
        expect(f.elementIds).not.toContain(BLOCK);
        expect(f.message).toMatch(/no proven (travel )?reach|not checked|can't be checked/i);
      }
    });
  }

  const widenTravel = (model: Model): readonly string[] => {
    // What `save_part_types` reports as changed: the type alone (kernel part-model/commands.ts).
    const type = model.head.elements[DOOR_TYPE] as Extract<BimElement, { kind: "part_type" }>;
    model.put({ ...type, version: type.version + 1, definition: door("certified", { to: 1 }) });
    return [DOOR_TYPE];
  };

  it("defers an expired type edit and keeps the widened travel for the next full scan", () => {
    const m = scene(door("certified", { to: 0.2 }), IN_SWING);
    const engine = new LintEngine();
    const before = m.head;
    engine.build(before);
    const changedIds = widenTravel(m);
    const block = lintEdit(engine, { before, after: m.head, changedIds, options: { config: cfg }, budgetMs: -1 });
    expect(block.status).toBe("deferred");
    expect(block.reason).toMatch(/budget/i);
    expect(block.new).toEqual([]);
    expect(block.resolved).toEqual([]);
    expect(engine.revision).toBe(m.head.revision);
    expect(keysOf(engine.check({ config: cfg }))).toContain(key("clearance-intrusion", [DOOR, BLOCK]));
  });

  it("case 4: a type whose travel is widened onto an obstacle is new in the per-edit check", () => {
    const m = scene(door("certified", { to: 0.2 }), IN_SWING);
    const { perEdit, gained } = edit(m, widenTravel);
    expect(gained).toEqual([key("clearance-intrusion", [DOOR, BLOCK])]);
    expect(perEdit).toEqual(gained);
  });
});
