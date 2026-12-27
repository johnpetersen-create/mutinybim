/**
 * @jest-environment node
 *
 * The live plan leaves out the roof and trim its printed drawing leaves out: what is wholly above the plan's cut. Its cut is raised
 * over everything on the level, so before the change a Level 1 roof covered the rooms of an open Level 1 plan.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, visibleViewLevelElements, type ModelState, type ViewElement } from "@permitzip/bim-kernel";
import { Log } from "../../bim-kernel/__tests__/a13a-fixtures";
import { liveViewRangeExcludes } from "../src/live-display";

installFirstPartyAddOns();

const FT = 304.8;
type Raw = Parameters<Log["ok"]>[0];
const outline = [{ x: 0, y: 0 }, { x: 9000, y: 0 }, { x: 9000, y: 6000 }, { x: 0, y: 6000 }];

const ROOF = { kind: "architecture.roof", placement: { kind: "area", outline }, size: { thicknessMm: 250 } };
const TRIM = { kind: "architecture.sweep", placement: { kind: "polyline", points: outline, closed: true }, values: { "architecture.sweep_section": "0,0;100,0;100,150;0,150" } };

const hidesRoof = (baseFt: number, viewType: string, props: object = {}, template?: object) => hides(ROOF, baseFt, viewType, props, template);

/** A 6 in. box placed as a part, given a class or left without one. */
const part = (classId: string | null) => (baseFt: number): readonly Raw[] => [
  { type: "place_part", partId: "it", typeId: "t", levelId: "L1", position: { x: 3000, y: 0 }, offsetMm: baseFt * FT, partType: {
    familyName: "Test box", typeName: "6 in.", category: "generic", typeParams: [], typeValues: {}, instanceParams: [], connectors: [], tagFields: ["mark"],
    geometry: [{ kind: "box", center: [0, 0, 75], size: [150, 150, 150] }], symbol: [{ kind: "rect", center: [0, 0], size: [150, 150] }], source: { kind: "builtin", libraryVersion: "test" },
  } },
  ...(classId ? [{ type: "set_element_class", elementIds: ["it"], classId } as Raw] : []),
];

function hides(what: { readonly kind: string; readonly values?: object } | ((baseFt: number) => readonly Raw[]), baseFt: number, viewType: string, props: object = {}, template?: object): boolean {
  const m = new Log({ modelId: "live-roof", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS });
  m.ok({ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
  if (typeof what === "function") for (const c of what(baseFt)) m.ok(c);
  else m.ok({ type: "create_element", elementId: "it", levelId: "L1", ...what, values: { ...what.values, "architecture.base_offset_mm": baseFt * FT } });
  m.ok({ type: "create_view", viewId: "v", name: "Plan", viewType, props: { level: "Level 1", ...props } });
  if (template) {
    m.ok({ type: "create_view_template", viewTemplateId: "vt", name: "Plans", locks: ["view_range"], props: template });
    m.ok({ type: "set_view_properties", viewId: "v", props: { viewTemplateId: "vt" } });
  }
  const it = m.head.elements.it!;
  const view = m.head.elements.v as ViewElement;
  const live = liveViewRangeExcludes(m.head, view, true)?.(it) ?? false;
  expect(live).toBe(!visibleViewLevelElements(m.head, view).includes(it));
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

  it("hides a gutter above the cut and keeps a base and a chair rail", () => {
    expect(hides(TRIM, 9, "floor_plan")).toBe(true);
    expect(hides(TRIM, 0, "floor_plan")).toBe(false);
    expect(hides(TRIM, 3, "floor_plan")).toBe(false);
    expect(hides(TRIM, 9, "floor_plan", { cutHeightMm: 12 * FT })).toBe(false);
  });

  it("hides a part classed as a roof part above the cut, and no part that has no class", () => {
    expect(hides(part("arch.roof_part"), 9, "floor_plan")).toBe(true);
    expect(hides(part("arch.roof_part"), 3, "floor_plan")).toBe(false);
    expect(hides(part("arch.roof_part"), 9, "ceiling_plan")).toBe(true);
    expect(hides(part(null), 9, "floor_plan")).toBe(false);
  });
});
