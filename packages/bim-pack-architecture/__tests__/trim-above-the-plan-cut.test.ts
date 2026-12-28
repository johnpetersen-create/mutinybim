/**
 * @jest-environment node
 *
 * Trim swept along a path follows the roof's rule (`hiddenAboveCut`): a gutter, fascia, cornice or crown wholly above a
 * plan's cut is not on the floor below. A base, a chair rail, anything the cut touches or looks down on, and every sweep
 * on a roof level's plan draw as they always did.
 *
 * Fails before the change: a cornice at 9 ft printed on a plan cut at 4 ft.
 */
import { buildViewPickIndex, buildViewScene, commandSchema, DEFAULT_SETTINGS, executeCommand, explainPlanVisibility, pickAt, visibleViewLevelElements, withUpgradePolicy, type Command, type ModelState, type Primitive, type Revision, type ViewElement } from "@permitzip/bim-kernel";
import { PackSet, withPackSet } from "@permitzip/bim-kernel/packs";
import { ARCHITECTURE_PACK, encodeSweepPoints } from "../src";

const FT = 304.8;
const IN = 25.4;
const inPack = <T>(fn: () => T): T => withPackSet(PackSet.create([ARCHITECTURE_PACK]), () => withUpgradePolicy(() => true, fn));

function run(commands: readonly unknown[], start?: ModelState): ModelState {
  return inPack(() => {
    let cur: ModelState = start ?? { modelId: "trim-cut", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
    for (const command of commands) {
      const res = executeCommand(cur, commandSchema.parse(command) as Command);
      if (!res.ok) throw new Error(res.error.message);
      cur = { ...res.model, revision: (cur.revision + 1) as Revision };
    }
    return cur;
  });
}

const level = (levelId: string, name: string, ft: number) => ({ type: "create_level", levelId, name, elevationMm: ft * FT });
const LEVELS = [level("L1", "Level 1", 0), level("L2", "Level 2", 14)];
const LOOP = [{ x: 0, y: 0 }, { x: 12000, y: 0 }, { x: 12000, y: 8000 }, { x: 0, y: 8000 }];
const EDGE = { x: 6000, y: 50 };
/** Trim 4 in. deep, its section from `lowIn` to `highIn` above a path at `baseFt`: round the loop, or along its south side. */
const trim = (baseFt: number, { lowIn = 0, highIn = 6, levelId = "L1", loop = true } = {}) => ({
  type: "create_element", elementId: "trim", levelId, kind: "architecture.sweep",
  placement: loop ? { kind: "polyline", points: LOOP, closed: true } : { kind: "line", start: LOOP[0], end: LOOP[1] },
  values: {
    "architecture.sweep_section": encodeSweepPoints([{ x: 0, y: lowIn * IN }, { x: 4 * IN, y: lowIn * IN }, { x: 4 * IN, y: highIn * IN }, { x: 0, y: highIn * IN }]),
    "architecture.base_offset_mm": baseFt * FT, mark: "TR-1",
  },
});
const plan = (props: object = {}, viewType = "floor_plan") => ({
  type: "create_view", viewId: "plan", name: "Plan", viewType, crop: { min: { x: -1000, y: -1000 }, max: { x: 13000, y: 9000 } }, props: { level: "Level 1", scale: 50, ...props },
});
const set = (props: object) => ({ type: "set_view_properties", viewId: "plan", props });

const viewOf = (m: ModelState) => m.elements.plan as ViewElement;
const prims = (m: ModelState): readonly Primitive[] => inPack(() => buildViewScene(m, "plan").scene.primitives);

/** Printing, the element list and picking give the same answer about the trim, the model's only element with linework. */
function expectTrim(m: ModelState, shows: boolean): void {
  expect(prims(m).length > 0).toBe(shows);
  expect(inPack(() => visibleViewLevelElements(m, viewOf(m)).some((e) => e.id === "trim"))).toBe(shows);
  expect(inPack(() => pickAt(buildViewPickIndex(m, viewOf(m)), EDGE, 100))).toEqual(shows ? ["trim"] : []);
}

describe("trim above a plan's cut plane", () => {
  it.each([["a crown or gutter at 9 ft", 9], ["trim whose underside is an inch over the cut", 4 + 1 / 12]])("leaves off %s", (_, baseFt) => {
    expectTrim(run([...LEVELS, trim(baseFt), plan()]), false);
    expectTrim(run([...LEVELS, trim(baseFt, { loop: false }), plan()]), false);
    // Architecture's own plans too, as for a roof.
    expectTrim(run([...LEVELS, trim(baseFt), plan({ discipline: "architecture", showReferenceDisciplines: ["all"] })]), false);
  });

  it.each([["a base on the floor", 0], ["a chair rail at 3 ft", 3], ["trim that starts at the cut", 4], ["trim the cut passes through", 3.75], ["a band below the floor", -1]])("keeps %s", (_, baseFt) => {
    expectTrim(run([...LEVELS, trim(baseFt), plan()]), true);
  });

  it("measures the section, not the path it hangs from", () => {
    // A cornice hung from a path at 10 ft that reaches down to 3 ft, and one that stops at 9 ft.
    expectTrim(run([...LEVELS, trim(10, { lowIn: -84, highIn: 0 }), plan()]), true);
    expectTrim(run([...LEVELS, trim(10, { lowIn: -12, highIn: 0 }), plan()]), false);
  });

  it("draws the same trim again where the plan is cut above it, and on a roof level's plan", () => {
    const low = run([...LEVELS, trim(9), plan()]);
    const back = run([set({ cutHeightMm: 12 * FT })], low);
    expectTrim(back, true);
    expect(prims(back)).toEqual(prims(run([...LEVELS, trim(0), plan()])));
    expectTrim(run([...LEVELS, level("RF", "Low Roof", 24), trim(8, { levelId: "RF" }), plan({ level: "Low Roof" })]), true);
  });

  it("changes nothing a ceiling plan prints", () => {
    const ceiling = { type: "create_ceiling", ceilings: [{ ceilingId: "clg", levelId: "L1", form: "flat", heightMm: 9 * FT, outline: LOOP }] };
    const rcp = plan({}, "ceiling_plan");
    const without = prims(run([...LEVELS, ceiling, rcp]));
    expect(without.length).toBeGreaterThan(0);
    for (const baseFt of [0, 3, 8.5, 10]) expect(prims(run([...LEVELS, ceiling, trim(baseFt), rcp]))).toEqual(without);
  });

  it("takes the trim's placed tag with it, and the plan's report says why", () => {
    const tag = { type: "add_drawing_item", itemId: "tag", ownerId: "plan", shape: "tag", points: [{ x: 4000, y: 3000 }], tag: { elementId: "trim", template: "mark", leader: false } };
    const report = (m: ModelState) => inPack(() => explainPlanVisibility(m, "plan"));
    const high = run([...LEVELS, trim(9), plan({ cutHeightMm: 12 * FT }), tag]);
    expect(report(high)).toMatchObject({ elements: [{ id: "trim", drawn: true }], tags: [{ hostDrawn: true, drawn: true }] });
    const low = run([set({ cutHeightMm: 4 * FT })], high);
    expect(prims(low)).toEqual([]);
    expect(report(low)).toMatchObject({ elements: [{ id: "trim", drawn: false, reason: "above the cut plane" }], tags: [{ hostDrawn: false, drawn: false }] });
  });
});

describe("an opening in a roof above the cut", () => {
  const hole = [{ x: 4000, y: 3000 }, { x: 5000, y: 3000 }, { x: 5000, y: 4000 }, { x: 4000, y: 4000 }];
  const roof = (baseFt: number) => ({ type: "create_element", elementId: "roof", levelId: "L1", kind: "architecture.roof", placement: { kind: "area", outline: LOOP, holes: [hole] }, size: { thicknessMm: 250 }, values: { "architecture.base_offset_mm": baseFt * FT, "architecture.roof_form": "flat" } });

  it("goes with its roof, and comes back with it", () => {
    expect(prims(run([...LEVELS, roof(10), plan()]))).toEqual([]);
    const shown = prims(run([...LEVELS, roof(10), plan({ cutHeightMm: 25 * FT })]));
    const solid = prims(run([...LEVELS, { ...roof(10), placement: { kind: "area", outline: LOOP } }, plan({ cutHeightMm: 25 * FT })]));
    expect(shown.length).toBeGreaterThan(solid.length);
  });
});
