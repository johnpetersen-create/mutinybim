/**
 * @jest-environment node
 *
 * The live plan leaves out the roof its printed drawing leaves out: one wholly above the plan's cut. Its cut is raised
 * over everything on the level, so before the change a Level 1 roof covered the rooms of an open Level 1 plan.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, visibleViewLevelElements, type ModelState, type ViewElement } from "@permitzip/bim-kernel";
import { Log } from "../../bim-kernel/__tests__/a13a-fixtures";
import { liveViewRangeExcludes } from "../src/live-display";

installFirstPartyAddOns();

const FT = 304.8;
const outline = [{ x: 0, y: 0 }, { x: 9000, y: 0 }, { x: 9000, y: 6000 }, { x: 0, y: 6000 }];

function hidesRoof(baseFt: number, viewType: string, props: object = {}, template?: object): boolean {
  const m = new Log({ modelId: "live-roof", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS });
  m.ok({ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
  m.ok({ type: "create_element", elementId: "roof", levelId: "L1", kind: "architecture.roof", placement: { kind: "area", outline }, size: { thicknessMm: 250 }, values: { "architecture.base_offset_mm": baseFt * FT } });
  m.ok({ type: "create_view", viewId: "v", name: "Plan", viewType, props: { level: "Level 1", ...props } });
  if (template) {
    m.ok({ type: "create_view_template", viewTemplateId: "vt", name: "Plans", locks: ["view_range"], props: template });
    m.ok({ type: "set_view_properties", viewId: "v", props: { viewTemplateId: "vt" } });
  }
  const roof = m.head.elements.roof!;
  const view = m.head.elements.v as ViewElement;
  const live = liveViewRangeExcludes(m.head, view, true)?.(roof) ?? false;
  expect(live).toBe(!visibleViewLevelElements(m.head, view).includes(roof));
  expect(liveViewRangeExcludes(m.head, view, false)).toBeNull();
  return live;
}

describe("the live plan and a roof on its own level", () => {
  it("hides the roof above a floor plan's cut and keeps one the cut reaches", () => {
    expect(hidesRoof(10, "floor_plan")).toBe(true);
    expect(hidesRoof(3, "floor_plan")).toBe(false);
    expect(hidesRoof(10, "floor_plan", { cutHeightMm: 20 * FT })).toBe(false);
    expect(hidesRoof(10, "floor_plan", {}, { cutHeightMm: 20 * FT })).toBe(false);
  });

  it("hides the roof over a ceiling plan, which its 9 ft cut can cross", () => {
    expect(hidesRoof(10, "ceiling_plan")).toBe(true);
    expect(hidesRoof(8, "ceiling_plan")).toBe(true);
  });
});
