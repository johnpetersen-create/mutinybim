/**
 * @jest-environment node
 *
 * The live plan leaves out the framing its printed drawing leaves out: beams, posts and trusses wholly above the cut of
 * another discipline's plan. Before the change, roof steel lay across the devices of an open Level 1 power plan.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { visibleViewLevelElements, type ViewElement } from "@permitzip/bim-kernel";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { liveViewRangeExcludes } from "../src/live-display";

installFirstPartyAddOns();

const FT = 304.8;
const start = { x: 0, y: 0 };
const end = { x: 9000, y: 0 };

function hidden(props: object, viewType = "floor_plan"): string[] {
  const m = twoLevels("live-framing");
  for (const [id, ft] of [["high", 10], ["low", 1]] as const) {
    m.ok({ type: "create_element", elementId: id, levelId: "L1", kind: "beam", classId: "struct.beam_steel", placement: { kind: "line", start, end }, size: { widthMm: 200, depthMm: 400 } });
    m.ok({ type: "set_element_placement", elementId: id, placement: { kind: "line", levelId: "L1", start, end, startOffsetMm: ft * FT, endOffsetMm: ft * FT, lateral: "center", vertical: "bottom" } });
  }
  m.ok({ type: "create_element", elementId: "post", levelId: "L1", kind: "column", classId: "struct.column_steel", placement: { kind: "point", position: start }, size: { widthMm: 250, depthMm: 250, heightMm: 10 * FT } });
  m.ok({ type: "create_view", viewId: "v", name: "Plan", viewType, props: { level: "Level 1", ...props } });
  const view = m.head.elements.v as ViewElement;
  const excludes = liveViewRangeExcludes(m.head, view, true);
  const out = ["high", "low", "post"].filter((id) => excludes?.(m.head.elements[id]!) ?? false);
  const printed = new Set<string>(visibleViewLevelElements(m.head, view).map((e) => e.id));
  expect(["high", "low", "post"].filter((id) => !printed.has(id))).toEqual(out);
  return out;
}

it("the live plan and the printed plan leave out the same framing", () => {
  expect(hidden({ discipline: "electrical" })).toEqual(["high"]);
  expect(hidden({ discipline: "electrical", cutHeightMm: 15 * FT })).toEqual([]);
  expect(hidden({ discipline: "electrical", showReferenceDisciplines: ["structure"] })).toEqual([]);
  expect(hidden({ discipline: "structure" })).toEqual([]);
  expect(hidden({})).toEqual([]);
  expect(hidden({ discipline: "electrical" }, "ceiling_plan")).toEqual([]);
});
