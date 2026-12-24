/**
 * @jest-environment node
 *
 * Roof trim drawn as placed parts (rakes, flashing, eave closures, gutters, downspout heads, a skylight or hatch) follows
 * the roof's rule once it is classed `arch.roof_part`: wholly above a plan's cut it is off that plan, whatever the plan's
 * discipline. A part nobody classed draws as it always did, so a light or a diffuser overhead stays on the plan.
 *
 * Fails before the change: no class a part could take said so, and a rake at 12 ft printed on a power plan cut at 4 ft.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import {
  buildViewPickIndex, buildViewScene, DEFAULT_SETTINGS, elementClass, elementViewCategory, explainPlanVisibility, pickAt, visibleViewLevelElements,
  type ModelState, type PartTypeDefinition, type Primitive, type ViewElement,
} from "@permitzip/bim-kernel";
import { Log } from "../../bim-kernel/__tests__/a13a-fixtures";
import { ROOF_PART_CLASS_ID } from "../src";

installFirstPartyAddOns();

const FT = 304.8;
type Raw = Parameters<Log["ok"]>[0];

function run(commands: readonly Raw[], start?: ModelState): ModelState {
  const log = new Log(start ?? { modelId: "roof-parts-cut", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS });
  for (const c of commands) log.ok(c);
  return log.head;
}

const level = (levelId: string, name: string, ft: number): Raw => ({ type: "create_level", levelId, name, elevationMm: ft * FT });
const LEVELS = [level("L1", "Level 1", 0), level("L2", "Level 2", 14), level("RF", "Roof", 28)];
const MID = { x: 4500, y: 3000 };
/** A bar 20 ft long whose solid spans `[lowFt, highFt]` from the part's insertion point, with a plan symbol. */
const bar = (lowFt: number, highFt: number, category: PartTypeDefinition["category"]): PartTypeDefinition => ({
  familyName: "Test bar", typeName: `${lowFt} to ${highFt} ${category}`, category, typeParams: [], typeValues: {}, instanceParams: [], connectors: [], tagFields: ["mark"],
  geometry: [{ kind: "box", center: [0, 0, ((lowFt + highFt) / 2) * FT], size: [6000, 100, (highFt - lowFt) * FT] }],
  symbol: [{ kind: "rect", center: [0, 0], size: [6000, 100] }],
  source: { kind: "builtin", libraryVersion: "test" },
});
interface PartOptions { readonly low?: number; readonly high?: number; readonly levelId?: string; readonly classId?: string | null; readonly category?: PartTypeDefinition["category"] }
const part = (atFt: number, { low = 0, high = 0.5, levelId = "L1", classId = ROOF_PART_CLASS_ID, category = "generic" }: PartOptions = {}): Raw[] => [
  { type: "place_part", partId: "trim", typeId: "t-trim", partType: bar(low, high, category), levelId, position: MID, offsetMm: atFt * FT, mark: "RK-1" },
  ...(classId ? [{ type: "set_element_class", elementIds: ["trim"], classId } as Raw] : []),
];
const plan = (props: object = {}, viewType = "floor_plan"): Raw => ({
  type: "create_view", viewId: "plan", name: "Plan", viewType, crop: { min: { x: -1000, y: -1000 }, max: { x: 10000, y: 7000 } }, props: { level: "Level 1", scale: 50, discipline: "electrical", ...props },
});
const set = (props: object): Raw => ({ type: "set_view_properties", viewId: "plan", props });
const viewOf = (m: ModelState) => m.elements.plan as ViewElement;
const prims = (m: ModelState): readonly Primitive[] => buildViewScene(m, "plan").scene.primitives;
const report = (m: ModelState) => explainPlanVisibility(m, "plan")!;

/** Printing, the element list and picking give the same answer about the part, the model's only element with linework. */
function expectPart(m: ModelState, shows: boolean): void {
  expect(prims(m).length > 0).toBe(shows);
  expect(visibleViewLevelElements(m, viewOf(m)).some((e) => e.id === "trim")).toBe(shows);
  expect(pickAt(buildViewPickIndex(m, viewOf(m)), { x: MID.x, y: MID.y + 50 }, 60)).toEqual(shows ? ["trim"] : []);
}

describe("a part classed as a roof part, above a plan's cut", () => {
  it.each(["electrical", "mechanical", "plumbing", "structure", "architecture", undefined])("is off a floor plan cut at 4 ft (discipline %s), its own discipline's and one that asks for all included", (discipline) => {
    expectPart(run([...LEVELS, ...part(12), plan({ discipline })]), false);
    expectPart(run([...LEVELS, ...part(12), plan({ discipline, showReferenceDisciplines: ["all"] })]), false);
  });

  it.each([["at the cut", 4], ["through the cut", 3.75], ["below the cut", 1], ["below the floor", -1]])("draws where it stands %s", (_, ft) => {
    expectPart(run([...LEVELS, ...part(ft), plan()]), true);
  });

  it("measures the solid, not the insertion point: a downspout that runs down past the cut draws", () => {
    expectPart(run([...LEVELS, ...part(12, { low: -11.5 }), plan()]), true);
    expectPart(run([...LEVELS, ...part(0, { low: 12, high: 13 }), plan()]), false);
  });

  it("draws where the plan is cut above it, and on a roof level's plan", () => {
    expectPart(run([...LEVELS, ...part(12), plan({ cutHeightMm: 13 * FT })]), true);
    expectPart(run([...LEVELS, ...part(8, { levelId: "RF" }), plan({ level: "Roof" })]), true);
  });

  it("is off a ceiling plan where it is overhead, as the roof is", () => {
    expectPart(run([...LEVELS, ...part(8.5), plan({}, "ceiling_plan")]), false);
    expectPart(run([...LEVELS, ...part(12), plan({}, "ceiling_plan")]), false);
  });

  it("is what the class says, not what the part is: clearing the class draws it again", () => {
    const off = run([...LEVELS, ...part(12), plan()]);
    expectPart(run([{ type: "set_element_class", elementIds: ["trim"], classId: null }], off), true);
  });

  it("takes its placed tag with it, and the plan's report says why", () => {
    const tag: Raw = { type: "add_drawing_item", itemId: "tag", ownerId: "plan", shape: "tag", points: [{ x: 4000, y: 4000 }], tag: { elementId: "trim", template: "mark", leader: false } };
    const m = run([...LEVELS, ...part(12), plan(), tag]);
    expect(prims(m)).toEqual([]);
    expect(report(m)).toMatchObject({ elements: [{ id: "trim", drawn: false, reason: "above the cut plane" }], tags: [{ hostDrawn: false, drawn: false }] });
    // Not framing: no setting would bring it back.
    expect(report(m).findings.map((f) => f.code)).not.toContain("overhead_framing_left_out");
  });

  it("stays a generic model under Architecture: it takes no structure or equipment category", () => {
    const m = run([...LEVELS, ...part(12)]);
    expect(elementClass(m.elements, m.elements.trim!)).toBe(ROOF_PART_CLASS_ID);
    expect(elementViewCategory(m.elements, m.elements.trim!)).toBeNull();
    // Its class is a category of its own to hide.
    expectPart(run([...LEVELS, ...part(1), plan({ categoryOverrides: { [ROOF_PART_CLASS_ID]: { visible: false } } })]), false);
  });
});

describe("a part nobody classed, above a plan's cut", () => {
  it.each(["generic", "lighting_fixture", "air_terminal", "mechanical_equipment"] as const)("draws as it always did (%s)", (category) => {
    expectPart(run([...LEVELS, ...part(9, { classId: null, category }), plan({ discipline: undefined })]), true);
  });

  it("is counted by the plan's report when it is a generic model, with the class that takes it off", () => {
    const codes = (m: ModelState) => report(m).findings.filter((f) => f.code === "overhead_parts_drawn");
    const [found] = codes(run([...LEVELS, ...part(12, { classId: null }), plan()]));
    expect(found).toMatchObject({ severity: "info" });
    expect(found!.message).toMatch(/^1 generic part stands wholly above this plan's 4'-0" cut and still draws/);
    expect(found!.fix).toContain(ROOF_PART_CLASS_ID);
    // Not one that is classed, below the cut, hidden, off a high cut, or a light: a light overhead belongs on the plan.
    for (const quiet of [
      [...part(12), plan()], [...part(1, { classId: null }), plan()], [...part(12, { classId: null }), plan({ hiddenElementIds: ["trim"] })],
      [...part(12, { classId: null }), plan({ cutHeightMm: 13 * FT })], [...part(12, { classId: null, category: "lighting_fixture" }), plan()],
      [...part(12, { classId: null }), plan({}, "ceiling_plan")],
    ]) expect(codes(run([...LEVELS, ...quiet]))).toEqual([]);
    expect(codes(run([set({ cutHeightMm: 13 * FT })], run([...LEVELS, ...part(12, { classId: null }), plan()])))).toEqual([]);
  });
});
