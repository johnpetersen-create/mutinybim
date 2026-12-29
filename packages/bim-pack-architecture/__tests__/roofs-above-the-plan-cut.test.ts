/**
 * @jest-environment node
 *
 * A plan is cut at its cut plane and looks down from it, so a roof wholly above that plane isn't on the floor below:
 * not its outline, ridge, slope arrow or pitch text. A ceiling plan shows the ceilings, not the roof over them. A roof
 * the cut passes through or that lies below it draws as it always did, and so does every roof on a roof level's plan.
 *
 * Fails before the change: a roof stored on Level 1 at 10 ft printed on every Level 1 plan, cut at 4 ft.
 */
import { buildViewPickIndex, buildViewScene, commandSchema, DEFAULT_SETTINGS, executeCommand, explainPlanVisibility, pickAt, visibleViewLevelElements, withUpgradePolicy, type Command, type ModelState, type Primitive, type Revision, type ViewElement } from "@permitzip/bim-kernel";
import { PackSet, withPackSet } from "@permitzip/bim-kernel/packs";
import { ARCHITECTURE_PACK } from "../src";

const FT = 304.8;
const inPack = <T>(fn: () => T): T => withPackSet(PackSet.create([ARCHITECTURE_PACK]), () => withUpgradePolicy(() => true, fn));

function run(commands: readonly unknown[], start?: ModelState): ModelState {
  return inPack(() => {
    let cur: ModelState = start ?? { modelId: "roof-cut", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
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
const OUTLINE = [{ x: 0, y: 0 }, { x: 12000, y: 0 }, { x: 12000, y: 8000 }, { x: 0, y: 8000 }];
const roof = (baseFt: number, form = "shed", levelId = "L1") => ({
  type: "create_element", elementId: "roof", levelId, kind: "architecture.roof", placement: { kind: "area", outline: OUTLINE }, size: { thicknessMm: 250 },
  values: { "architecture.base_offset_mm": baseFt * FT, "architecture.roof_form": form, ...(form === "flat" ? {} : { "architecture.slope_rise": 4 / 12, "architecture.slope_direction_deg": 90 }) },
});
const plan = (props: object = {}, viewType = "floor_plan") => ({
  type: "create_view", viewId: "plan", name: "Plan", viewType, crop: { min: { x: -1000, y: -1000 }, max: { x: 13000, y: 9000 } }, props: { level: "Level 1", scale: 50, ...props },
});
const set = (props: object) => ({ type: "set_view_properties", viewId: "plan", props });

const viewOf = (m: ModelState) => m.elements.plan as ViewElement;
const prims = (m: ModelState): readonly Primitive[] => inPack(() => buildViewScene(m, "plan").scene.primitives);
const texts = (m: ModelState): string[] => prims(m).flatMap((p) => (p.kind === "text" ? [p.text] : []));

/** Every surface that prints, lists or clicks the plan's elements gives the same answer about the roof, the model's only element with linework. */
function expectRoof(m: ModelState, shows: boolean): void {
  expect(prims(m).length > 0).toBe(shows);
  expect(inPack(() => visibleViewLevelElements(m, viewOf(m)).some((e) => e.id === "roof"))).toBe(shows);
  expect(inPack(() => pickAt(buildViewPickIndex(m, viewOf(m)), { x: 6000, y: 4000 }, 50))).toEqual(shows ? ["roof"] : []);
}

describe("a roof above a plan's cut plane", () => {
  it.each(["flat", "shed", "gable", "hip"])("leaves a %s roof 10 ft up off a Level 1 plan cut at 4 ft: lines, pitch and picking", (form) => {
    expectRoof(run([...LEVELS, roof(10, form), plan()]), false);
  });

  it("still draws a roof the cut passes through, touches, or looks down on", () => {
    // The eaves stand at 2 ft and the ridge rises past the 4 ft cut.
    const cut = run([...LEVELS, roof(2, "gable"), plan()]);
    expectRoof(cut, true);
    expect(texts(cut)).toEqual(["4 in 12"]);
    expectRoof(run([...LEVELS, roof(4, "flat"), plan()]), true);
    // An upper level's plan looks down on a lower roof filed there.
    expectRoof(run([...LEVELS, roof(-3, "shed", "L2"), plan({ level: "Level 2" })]), true);
  });

  it("draws the whole roof in a roof plan made on Level 1 by its high cut", () => {
    const low = run([...LEVELS, roof(10, "hip"), plan()]);
    const high = run([...LEVELS, roof(10, "hip"), plan({ cutHeightMm: 25 * FT })]);
    expectRoof(high, true);
    expect(texts(high)).toEqual(["4 in 12"]);
    // Raising the cut of a stored plan brings the roof back.
    expect(prims(run([set({ cutHeightMm: 25 * FT })], low))).toEqual(prims(high));
  });

  it("reads the cut from the plan's template", () => {
    const m = run([
      ...LEVELS, roof(10), plan({ cutHeightMm: 25 * FT }),
      { type: "create_view_template", viewTemplateId: "vt", name: "Floor plans", locks: ["view_range"], props: { cutHeightMm: 4 * FT } },
      set({ viewTemplateId: "vt" }),
    ]);
    expect(prims(m)).toEqual([]);
  });

  it("draws every roof on a roof level's plan, a higher roof filed there included", () => {
    expectRoof(run([...LEVELS, level("RF", "Low Roof", 24), roof(8, "shed", "RF"), plan({ level: "Low Roof" })]), true);
  });

  it("leaves off a roof above the view top, and one filed on the level above that reaches in", () => {
    expectRoof(run([...LEVELS, roof(3), plan({ cutHeightMm: 2 * FT, viewTopMm: 2.5 * FT, viewTopRef: "associated_level" })]), false);
    expectRoof(run([...LEVELS, level("RF", "Roof", 24), roof(-1, "shed", "RF"), plan({ level: "Level 2" })]), false);
  });

  it("is off a ceiling plan, over a ceiling or an open room, whether or not the 9 ft cut crosses it", () => {
    const ceiling = { type: "create_ceiling", ceilings: [{ ceilingId: "clg", levelId: "L1", form: "flat", heightMm: 7.5 * FT, outline: OUTLINE }] };
    const rcp = plan({}, "ceiling_plan");
    const without = prims(run([...LEVELS, ceiling, rcp]));
    expect(without.length).toBeGreaterThan(0);
    for (const base of [8, 10]) {
      expect(prims(run([...LEVELS, ceiling, roof(base), rcp]))).toEqual(without);
      expectRoof(run([...LEVELS, roof(base), rcp]), false);
    }
  });

  it("still hides the ductwork on top of it in a ceiling plan", () => {
    const duct = { type: "route_run", idPrefix: "sa", levelId: "L1", domain: "duct", size: { shape: "rect", width: 500, height: 300 }, elevationMm: 12.5 * FT, system: { id: "sys", kind: "supply_air", name: "Supply" }, points: [{ x: 2000, y: 4000 }, { x: 9000, y: 4000 }] };
    const rcp = plan({}, "ceiling_plan");
    const lines = (m: ModelState) => prims(m).filter((p) => p.kind === "line");
    expect(lines(run([...LEVELS, duct, rcp])).length).toBeGreaterThan(0);
    expect(lines(run([...LEVELS, duct, roof(10, "flat"), rcp]))).toEqual([]);
  });

  it("takes the roof's placed tag with it, and the plan's report says why", () => {
    const tag = { type: "add_drawing_item", itemId: "tag", ownerId: "plan", shape: "tag", points: [{ x: 4000, y: 3000 }], tag: { elementId: "roof", template: "auto", leader: false } };
    const report = (m: ModelState) => inPack(() => explainPlanVisibility(m, "plan"));
    const high = run([...LEVELS, roof(10), plan({ cutHeightMm: 25 * FT }), tag]);
    expect(report(high)).toMatchObject({ elements: [{ id: "roof", drawn: true, reason: "drawn" }], tags: [{ hostDrawn: true, drawn: true }] });
    const low = run([set({ cutHeightMm: 4 * FT })], high);
    expect(prims(low)).toEqual([]);
    expect(report(low)).toMatchObject({ elements: [{ id: "roof", drawn: false, reason: "above the cut plane" }], tags: [{ hostDrawn: false, drawn: false }] });
  });

  it("keeps a roof added later out of picks already measured", () => {
    const m = run([...LEVELS, plan()]);
    const index = inPack(() => buildViewPickIndex(m, viewOf(m)));
    const added = run([roof(10)], m);
    expect(inPack(() => pickAt(buildViewPickIndex(added, viewOf(added), index), { x: 6000, y: 4000 }, 50))).toEqual([]);
  });
});

it.each(["shed", "gable", "hip"])("preserves a 3/8 in 12 pitch on a %s roof", (form) => {
  const spec = roof(2, form);
  const low = { ...spec, values: { ...spec.values, "architecture.slope_rise": 0.375 / 12 } };
  expect(texts(run([...LEVELS, low, plan()]))).toContain("0.375 in 12");
  expect(texts(run([...LEVELS, spec, plan()]))).toContain("4 in 12");
});
