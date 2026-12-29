/**
 * @jest-environment node
 *
 * A floor plan for each floor that has something a plan draws
 * (`levelFloorPlans`): which floors get one, what they are called, and the one
 * box they share. What "would draw it" means is compared with the drawing
 * itself. Fails without the function: there is nothing that makes them.
 */
import { DEFAULT_SETTINGS, asElementId, asRevision, buildViewScene, commandSchema, executeCommand, levelFloorPlans, type BimElement, type LevelFloorPlans, type ModelState, type ViewElement } from "../src";

const META = { version: 1, authoredRev: {} };
const on = (level: string) => ({ level, zone: "Z1", discipline: "architecture" });

const level = (id: string, name: string, elevationMm: number) => ({ ...META, id, kind: "level", name, elevationMm, partition: { level: "*", zone: "*", discipline: "*" } });
const wall = (id: string, at: string, x = 0, y = 0, baseOffset = 0) => ({ ...META, id, kind: "wall", partition: on(at), start: { x, y }, end: { x: x + 6000, y }, thickness: 200, height: 3000, baseOffset });
const slab = (id: string, at: string) => ({ ...META, id, kind: "slab", partition: on(at), outline: [{ x: 0, y: 0 }, { x: 6000, y: 0 }, { x: 6000, y: 5000 }, { x: 0, y: 5000 }], thickness: 250 });
const grid = (id: string, at = "Level 1") => ({ ...META, id, kind: "grid", partition: on(at), name: "A", start: { x: 0, y: 0 }, end: { x: 9000, y: 0 } });
const column = (id: string, at: string, x = 1000) => ({ ...META, id, kind: "column", partition: on(at), position: { x, y: 1000 }, size: { x: 400, y: 400 }, height: 3000, rotation: 0 });

const roof = (id: string, at: string, baseOffsetMm: number) => ({ ...META, id, kind: "architecture.roof", partition: on(at), levelId: LEVEL_IDS[at], outline: slab("", at).outline, thicknessMm: 300, baseOffsetMm, slope: { directionDeg: 90, rise: 0 } });
const LEVEL_IDS: Record<string, string> = { "Level 1": "L1", "Level 2": "L2", "Level 3": "L3" };

function modelOf(...records: readonly { readonly id: string }[]): ModelState {
  const elements = Object.fromEntries(records.map((r) => [r.id, { ...r, id: asElementId(r.id) }])) as unknown as Record<string, BimElement>;
  return { modelId: "floors", revision: asRevision(1), elements, connections: [], settings: DEFAULT_SETTINGS };
}

const physical = (model: ModelState) => Object.keys(model.elements).filter((id) => model.elements[id]?.kind !== "level");
const plansOf = (model: ModelState, ids: Iterable<string> = physical(model)) => levelFloorPlans(model, { elementIds: ids });
const names = (made: LevelFloorPlans) => made.commands.map((c) => c.name);

function run(model: ModelState, command: unknown): ModelState {
  const r = executeCommand(model, commandSchema.parse(command));
  if (!r.ok) throw new Error(r.error.message);
  return { ...r.model, revision: asRevision(model.revision + 1) };
}
const make = (model: ModelState, made = plansOf(model)) => run(model, { type: "batch_documents", commands: made.commands });

const viewOf = (model: ModelState, name: string): ViewElement => {
  const view = Object.values(model.elements).find((e): e is ViewElement => e.kind === "view" && e.name === name);
  if (!view) throw new Error(`no view ${name}`);
  return view;
};

/** The lines and fills a plan really prints. */
const inkOf = (model: ModelState, name: string) => buildViewScene(model, viewOf(model, name).id).scene.primitives.filter((p) => p.kind !== "text").length;

const FLOORS = [level("L1", "Level 1", 0), level("L2", "Level 2", 3500), level("L3", "Level 3", 7000)];

describe("a floor plan for each floor", () => {
  it("gives each level its own plan id, the same every time, even when the level ids are as long as an id may be", () => {
    const long = (end: string) => `imp.v1.${"x".repeat(192)}${end}`;
    const [one, two] = [long("1"), long("2")];
    expect(one).toHaveLength(200);
    const model = modelOf(level(one, "Level 1", 0), level(two, "Level 2", 3500), wall("w1", "Level 1"), wall("w2", "Level 2"));
    const ids = plansOf(model).commands.map((c) => c.viewId ?? "");
    expect(new Set(ids).size).toBe(2);
    for (const id of ids) expect(id).toMatch(/^floor-plan-.{1,189}$/);
    expect(plansOf(model).commands.map((c) => c.viewId)).toEqual(ids);
    expect(plansOf(make(model)).commands).toEqual([]);
  });

  it("makes one for each floor with something on it, lowest first, showing every trade", () => {
    const model = modelOf(FLOORS[2]!, FLOORS[0]!, FLOORS[1]!, wall("w1", "Level 1"), wall("w2", "Level 2"));
    const made = plansOf(model);
    expect(names(made)).toEqual(["Level 1 plan", "Level 2 plan"]);
    expect(made.passedOver).toEqual([]);
    const after = make(model, made);
    const view = viewOf(after, "Level 2 plan");
    expect(view).toMatchObject({ viewType: "floor_plan", props: { scale: 48, level: "Level 2", levelElevationMm: 3500 } });
    expect(view.props?.discipline).toBeUndefined();
    for (const id of Object.keys(model.elements)) expect(after.elements[id]).toBe(model.elements[id]);
  });

  it("gives them the settings the same command gives a plan made by hand", () => {
    const model = modelOf(FLOORS[0]!, wall("w1", "Level 1"));
    const after = run(make(model), { type: "create_view", viewId: "hand", name: "By hand", viewType: "floor_plan", props: { scale: 48, level: "Level 1", levelElevationMm: 0 } });
    expect(viewOf(after, "Level 1 plan").props).toEqual(viewOf(after, "By hand").props);
  });

  it("only draws what stands on its own floor", () => {
    const model = modelOf(...FLOORS, wall("w1", "Level 1", 0, 0), wall("w2", "Level 2", 0, 4000));
    const after = make(model);
    const lonely = (id: string, name: string) => {
      const { [id]: _gone, ...rest } = after.elements;
      return inkOf({ ...after, elements: rest }, name);
    };
    expect(lonely("w2", "Level 1 plan")).toBe(inkOf(after, "Level 1 plan"));
    expect(lonely("w1", "Level 1 plan")).toBeLessThan(inkOf(after, "Level 1 plan"));
    expect(lonely("w1", "Level 2 plan")).toBe(inkOf(after, "Level 2 plan"));
  });

  it("makes none twice, and none for a floor that has a floor plan already", () => {
    const model = modelOf(...FLOORS, wall("w1", "Level 1"), wall("w2", "Level 2"));
    const own = run(model, { type: "create_view", viewId: "mine", name: "Ground", viewType: "floor_plan", props: { level: "LEVEL 01", levelElevationMm: 0 } });
    const made = plansOf(own);
    expect(names(made)).toEqual(["Level 2 plan"]);
    expect(plansOf(make(own, made))).toMatchObject({ commands: [], passedOver: [] });
  });

  it("a ceiling plan is not that floor's floor plan", () => {
    const model = modelOf(FLOORS[0]!, wall("w1", "Level 1"));
    const other = run(model, { type: "create_view", viewId: "c", name: "Ceilings", viewType: "ceiling_plan", props: { level: "Level 1" } });
    expect(names(plansOf(other))).toEqual(["Level 1 plan"]);
  });

  it("leaves a plan someone renamed, moved to another level or deleted as it is", () => {
    const model = make(modelOf(...FLOORS, wall("w1", "Level 1"), wall("w2", "Level 2"), wall("w3", "Level 3")));
    const [a, b, c] = ["Level 1 plan", "Level 2 plan", "Level 3 plan"].map((n) => viewOf(model, n).id);
    let after = run(model, { type: "rename_view", viewId: a, name: "Ground floor" });
    after = run(after, { type: "set_view_properties", viewId: b, props: { level: "Level 1", levelElevationMm: 0 } });
    after = run(after, { type: "delete_view", viewId: c });
    expect(plansOf(after)).toMatchObject({ commands: [], passedOver: [] });
  });

  it("reports a reserved ID taken by a non-plan instead of silently skipping its floor", () => {
    const made = plansOf(modelOf(...FLOORS, wall("floor-plan-L1", "Level 1"), wall("w2", "Level 2")));
    expect(names(made)).toEqual(["Level 2 plan"]);
    expect(made.passedOver).toEqual([{ level: "Level 1", reason: expect.stringContaining("another record") }]);
  });

  it("steps round a name that is taken", () => {
    const model = run(modelOf(...FLOORS, wall("w1", "Level 1")), { type: "create_view", viewId: "x", name: "level 1 PLAN", viewType: "detail" });
    expect(names(plansOf(model))).toEqual(["Level 1 plan 2"]);
    expect(viewOf(make(model), "Level 1 plan 2").props?.level).toBe("Level 1");
  });

  it("two levels at one height are one floor", () => {
    const model = modelOf(FLOORS[0]!, level("L1b", "Ground slab", 2), wall("w1", "Level 1"), slab("s1", "Ground slab"));
    expect(plansOf(model).commands).toHaveLength(1);
  });

  it.each([
    ["names that differ only by a sign", ["Level -1", "Level 1", "Level 2"]],
    ["numbers below and above the ground", ["-2", "-1", "0", "1", "2"]],
    ["heights for names", ["-3.50", "0.00", "+3.50"]],
    ["names without a Latin letter or digit", ["地下", "一层", "二层", "屋顶"]],
    ["Greek names", ["Ισόγειο", "Όροφος"]],
  ])("gives every floor its plan: %s", (_what, floors) => {
    const model = modelOf(...floors.flatMap((name, i) => [level(`L${i}`, name, i * 3500), wall(`w${i}`, name)]));
    const made = plansOf(model);
    expect(made.commands.map((c) => c.props?.level)).toEqual(floors);
    expect(made.passedOver).toEqual([]);
    expect(plansOf(make(model, made))).toMatchObject({ commands: [], passedOver: [] });
  });

  it.each([
    ["Level -1", "Level 1"],
    ["地下", "一层"],
    ["Ισόγειο", "Όροφος"],
  ])("keeps the work of %s separate from %s in the printed plans", (below, above) => {
    const after = make(modelOf(level("LB", below, -3500), level("L1", above, 0),
      wall("base-wall", below), wall("ground-wall", above, 0, 2500)));
    const { "base-wall": _base, ...ground } = after.elements;
    const { "ground-wall": _ground, ...basement } = after.elements;
    expect(inkOf(after, below + " plan")).toBeGreaterThan(0);
    expect(inkOf(after, above + " plan")).toBeGreaterThan(0);
    expect(inkOf({ ...after, elements: basement }, below + " plan")).toBe(inkOf(after, below + " plan"));
    expect(inkOf({ ...after, elements: ground }, above + " plan")).toBe(inkOf(after, above + " plan"));
  });

  describe("a floor plan someone made by hand", () => {
    const hand = (model: ModelState, props: object) => run(model, { type: "create_view", viewId: "mine", name: "By hand", viewType: "floor_plan", props });
    const basement = modelOf(level("LB", "Level -1", -3500), level("L1", "Level 1", 0), wall("wb", "Level -1"), wall("w1", "Level 1"));

    it("covers the level it names, and not one with a name like it, with or without a stored height", () => {
      expect(names(plansOf(hand(basement, { level: "Level 1" })))).toEqual(["Level -1 plan"]);
      expect(names(plansOf(hand(basement, { level: "Level 1", levelElevationMm: 0 })))).toEqual(["Level -1 plan"]);
    });

    it("of a level that is gone covers the floor at its stored height", () => {
      expect(names(plansOf(hand(basement, { level: "Cellar", levelElevationMm: -3500 })))).toEqual(["Level 1 plan"]);
    });

    it("of a level that is gone, with no height, never makes a floor go without a word", () => {
      const made = plansOf(hand(basement, { level: "LEVEL 01" }));
      expect(made.commands).toEqual([]);
      expect(made.passedOver.map((p) => p.level)).toEqual(["Level -1", "Level 1"]);
      for (const p of made.passedOver) expect(p.reason).toContain('"By hand" may be its plan already');
      expect(names(plansOf(hand(basement, { level: "Annex" })))).toEqual(["Level -1 plan", "Level 1 plan"]);
      const chinese = modelOf(level("a", "一层", 0), level("b", "二层", 3500), wall("wa", "一层"), wall("wb", "二层"));
      expect(plansOf(hand(chinese, { level: "地下" })).commands).toHaveLength(2);
    });
  });

  it("passes over a floor whose name a view can't keep, and makes the rest", () => {
    const long = "The mezzanine over the loading dock and stores";
    const made = plansOf(modelOf(FLOORS[0]!, level("LX", long, 3500), wall("w1", "Level 1"), wall("w2", long)));
    expect(names(made)).toEqual(["Level 1 plan"]);
    expect(made.passedOver).toEqual([{ level: long, reason: expect.stringContaining("40 characters") }]);
  });
});

describe("a floor whose plan would open empty", () => {
  it("gets none, and is named: nothing on it, only a grid, or only a roof above the cut", () => {
    const model = modelOf(...FLOORS, wall("w1", "Level 1"), grid("g1"), grid("g2", "Level 2"), roof("r3", "Level 3", 2500));
    const made = levelFloorPlans(model, { elementIds: physical(model), levelIds: ["L2"] });
    expect(names(made)).toEqual(["Level 1 plan"]);
    expect(made.passedOver.map((p) => p.level)).toEqual(["Level 2", "Level 3"]);
  });

  it("looks at every object of a floor, not only the first ones", () => {
    const above = Array.from({ length: 40 }, (_, i) => roof(`a${i}`, "Level 2", 2500));
    expect(names(plansOf(modelOf(...FLOORS, ...above, wall("z", "Level 2"))))).toEqual(["Level 2 plan"]);
  });

  const cases: [string, readonly { readonly id: string }[]][] = [
    ["a wall", [wall("a", "Level 2")]],
    ["a wall above the cut", [wall("a", "Level 2", 0, 0, 2500)]],
    ["a wall below the floor", [wall("a", "Level 2", 0, 0, -3400)]],
    ["a floor slab", [slab("a", "Level 2")]],
    ["a column", [column("a", "Level 2")]],
    ["a roof standing above the cut", [roof("a", "Level 2", 2500)]],
    ["a roof the cut goes through", [roof("a", "Level 2", 1000)]],
    ["a roof under a floor", [roof("a", "Level 2", 0), column("b", "Level 2")]],
  ];
  it.each(cases)("agrees with the drawing: %s", (_what, records) => {
    const model = modelOf(...FLOORS, wall("w1", "Level 1", 0, 9000), ...records);
    const made = plansOf(model, records.map((r) => r.id));
    const drawn = run(model, { type: "create_view", viewId: "hand", name: "By hand", viewType: "floor_plan", crop: { min: { x: -5000, y: -5000 }, max: { x: 20000, y: 20000 } }, props: { level: "Level 2", levelElevationMm: 3500 } });
    const without = Object.fromEntries(Object.entries(drawn.elements).filter(([id]) => !records.some((r) => r.id === id)));
    const adds = inkOf(drawn, "By hand") > inkOf({ ...drawn, elements: without }, "By hand");
    expect(made.commands.length > 0).toBe(adds);
  });
});

describe("the box the plans share", () => {
  const cropOf = (made: LevelFloorPlans) => made.commands[0]!.crop!;

  it("is one box round the work on every floor and 3 m more, so they line up", () => {
    const made = plansOf(modelOf(...FLOORS, wall("w1", "Level 1", 0, 0), wall("w2", "Level 2", 10_000, 8000)));
    expect(made.commands.map((c) => c.crop)).toEqual([cropOf(made), cropOf(made)]);
    expect(cropOf(made)).toEqual({ min: { x: -3000, y: -3000 }, max: { x: 19_000, y: 11_000 } });
  });

  it("isn't taken from a ceiling plan of one floor", () => {
    const model = run(modelOf(...FLOORS, wall("w1", "Level 1"), wall("w2", "Level 2")), { type: "create_view", viewId: "c", name: "C", viewType: "ceiling_plan", crop: { min: { x: 0, y: 0 }, max: { x: 100, y: 100 } }, props: { level: "Level 1" } });
    const made = plansOf(model);
    expect(viewOf(make(model, made), "Level 1 plan").cropMax).toEqual(viewOf(make(model, made), "Level 2 plan").cropMax);
  });

  it("takes in linked work it is told of", () => {
    const made = levelFloorPlans(modelOf(...FLOORS, wall("w1", "Level 1")), { elementIds: ["w1"], linked: [{ minX: -9000, minY: 0, maxX: 0, maxY: 20_000 }] });
    expect(cropOf(made)).toEqual({ min: { x: -12_000, y: -3000 }, max: { x: 9000, y: 23_000 } });
  });

  it("isn't stretched by one object far away, and says one was left out", () => {
    const made = plansOf(modelOf(...FLOORS, wall("w1", "Level 1"), wall("w1b", "Level 1", 0, 5000), wall("w2", "Level 2"), wall("far", "Level 1", 4_000_000, 0), wall("far3", "Level 3", 0, 9000)));
    expect(cropOf(made).max.x).toBe(9000);
    expect(made.strays).toBe(1);
  });

  it("makes no plan of a floor that holds only the far object", () => {
    const made = plansOf(modelOf(...FLOORS, wall("w1", "Level 1"), wall("w2", "Level 1", 0, 3000), wall("far", "Level 2", 4_000_000, 0)));
    expect(names(made)).toEqual(["Level 1 plan"]);
    expect(made.passedOver).toEqual([{ level: "Level 2", reason: expect.stringContaining("far from the rest") }]);
  });

  it("keeps a second building, however far", () => {
    const made = plansOf(modelOf(...FLOORS, wall("a", "Level 1"), wall("b", "Level 1", 0, 3000), wall("c", "Level 1", 500_000, 0), wall("d", "Level 1", 500_000, 3000)));
    expect(cropOf(made).max.x).toBe(509_000);
    expect(made.strays).toBe(0);
  });

  it("leaves out a far group of ten objects at most, however large the model", () => {
    const walls = (n: number, id: string, x: number) => Array.from({ length: n }, (_, i) => wall(`${id}${i}`, "Level 1", x, i * 10));
    const ten = plansOf(modelOf(...FLOORS, ...walls(1500, "a", 0), ...walls(10, "far", 500_000)));
    expect([ten.strays, cropOf(ten).max.x]).toEqual([10, 9000]);
    const eleven = plansOf(modelOf(...FLOORS, ...walls(1500, "a", 0), ...walls(11, "far", 500_000)));
    expect([eleven.strays, cropOf(eleven).max.x]).toEqual([0, 509_000]);
  });
});
