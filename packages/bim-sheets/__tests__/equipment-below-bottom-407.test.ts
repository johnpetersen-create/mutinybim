/**
 * @jest-environment node
 *
 * Equipment under the slab on its own level's plan (#407). A plan with no bottom draws everything on its level. Once the
 * plan, or its template, has a bottom, a sump wholly below it goes, and only a deeper view brought it back, with
 * whatever else was down there. `equipmentBelowBottom` brings back this level's equipment alone.
 */
import { inflateSync } from "node:zlib";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import {
  buildSheetSceneFor, buildViewPickIndex, commandSchema, executeCommand, explainPlanVisibility, planViewRangeExcludes, resolveViewElement, sceneToSvg, visibleViewLevelElements, withUpgradePolicy,
  DEFAULT_SETTINGS, VIEW_EQUIPMENT_BELOW_FEATURE, type ModelState, type PartTypeDefinition, type ViewElement,
} from "@permitzip/bim-kernel";
import { renderSheetPdf } from "../src/pdf";

installFirstPartyAddOns();

const FT = 304.8;
type Step = Record<string, unknown> & { type: string };
const attempt = (m: ModelState, command: Step, reads: (feature: string) => boolean = () => true) => withUpgradePolicy(reads, () => executeCommand(m, commandSchema.parse(command)));
function run(m: ModelState, ...commands: Step[]): ModelState {
  return commands.reduce((model, command) => {
    const r = attempt(model, command);
    if (!r.ok) throw new Error(`${command.type}: ${r.error.message}`);
    return { ...r.model, revision: (model.revision + 1) as ModelState["revision"] };
  }, m);
}
const type: PartTypeDefinition = {
  familyName: "Synthetic sump", typeName: "2 ft cube", category: "mechanical_equipment", typeParams: [], typeValues: {}, instanceParams: [], connectors: [],
  geometry: [{ kind: "box", center: [0, 0, FT], size: [2 * FT, 2 * FT, 2 * FT] }], symbol: [{ kind: "rect", center: [0, 0], size: [2 * FT, 2 * FT] }],
  tagFields: ["mark"], source: { kind: "builtin", libraryVersion: "demo" },
};
/**
 * Level 1 over a basement 12 ft down. On Level 1: a pump on the slab, one just under it (top 6 in. down), one deep (top
 * 6 ft down) and a pipe 4 ft down. In the basement: a unit near its ceiling, at the same height as the ones under Level 1.
 */
function building(): ModelState {
  const place = (partId: string, levelId: string, x: number, baseFt: number): Step => ({ type: "place_part", partId, typeId: "t", partType: type, levelId, position: { x: x * FT, y: 0 }, offsetMm: baseFt * FT, mark: partId.toUpperCase() });
  return run({ modelId: "m", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS },
    { type: "create_level", levelId: "b1", name: "Basement", elevationMm: -12 * FT },
    { type: "create_level", levelId: "l1", name: "Level 1", elevationMm: 0 },
    place("on", "l1", 0, 0), place("under", "l1", 5, -2.5), place("deep", "l1", 10, -8), place("lower", "b1", 15, 7),
    { type: "route_run", idPrefix: "drain", levelId: "l1", domain: "pipe", size: { shape: "pipe", nominalMm: 101.6, material: "pvc" }, elevationMm: -4 * FT, system: { id: "s", kind: "sanitary", name: "San" }, points: [{ x: 0, y: 5 * FT }, { x: 15 * FT, y: 5 * FT }] });
}
const PLAN = { level: "Level 1", scale: 48, cutHeightMm: 4 * FT };
const view = (m: ModelState): ViewElement => m.elements.v as ViewElement;
function withPlan(props: Record<string, unknown>, viewType = "floor_plan", before: Step[] = []): ModelState {
  return run(building(), ...before,
    { type: "create_view", viewId: "v", name: "Plan", viewType, crop: { min: { x: -5 * FT, y: -5 * FT }, max: { x: 20 * FT, y: 10 * FT } }, props: { ...PLAN, ...props } },
    { type: "create_sheet", sheetId: "s1", number: "P-1", name: "PLAN" },
    { type: "place_viewport", viewportId: "vp", sheetId: "s1", viewId: "v", center: { x: 300, y: 300 }, scale: 48 });
}
const NAMES = ["on", "under", "deep", "lower", "drain-s1"];
/** What each reader of the plan has: the printed sheet's marks, the pick index, and the list the live plan draws from. */
function shown(m: ModelState) {
  const drawn = new Set(visibleViewLevelElements(m, resolveViewElement(m.elements, view(m))).map((e) => e.id));
  const svg = sceneToSvg(buildSheetSceneFor(m, "s1", { projectName: "Test" }));
  const picks = buildViewPickIndex(m, view(m)).footprints;
  const parts = NAMES.filter((n) => n !== "drain-s1");
  expect(parts.filter((n) => svg.includes(`>${n.toUpperCase()}<`))).toEqual(parts.filter((n) => drawn.has(n as never)));
  expect(parts.filter((n) => picks.has(n))).toEqual(parts.filter((n) => drawn.has(n as never)));
  return NAMES.filter((n) => drawn.has(n as never));
}
/** The PDF's own drawing operators, without its file ids and dates. */
async function pdfLines(m: ModelState): Promise<string> {
  const { bytes } = await renderSheetPdf(buildSheetSceneFor(m, "s1", { projectName: "Test" }), { title: "P-1", snapshotSha256: "0".repeat(64), modelRevision: 1, renderer: "test" });
  const raw = Buffer.from(bytes).toString("latin1");
  return [...raw.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)].flatMap(([, body]) => {
    try { return [inflateSync(Buffer.from(body ?? "", "latin1")).toString("latin1")]; } catch { return []; }
  }).filter((s) => / l\n/.test(s) || / re\n/.test(s)).join("\n");
}
const finding = (m: ModelState) => explainPlanVisibility(m, "v")?.findings.find((f) => f.code === "equipment_below_bottom");

describe("what a plan shows of its own level below the slab", () => {
  it("is everything with no bottom, and only what reaches the bottom with one", () => {
    // The pipe goes on the plan of the floor its height is on, the basement's, whatever level it was routed from.
    expect(shown(withPlan({}))).toEqual(["on", "under", "deep"]);
    expect(shown(withPlan({ viewBottomMm: 0 }))).toEqual(["on"]);
    expect(shown(withPlan({ viewBottomMm: 0, viewDepthMm: 1 * FT }))).toEqual(["on", "under"]);
    // Deep enough for the deep one also opens up the basement.
    expect(shown(withPlan({ viewBottomMm: 0, viewDepthMm: 8 * FT }))).toEqual(NAMES);
  });

  it("adds this level's equipment, however deep, and nothing else, when asked", () => {
    expect(shown(withPlan({ viewBottomMm: 0, equipmentBelowBottom: true }))).toEqual(["on", "under", "deep"]);
    expect(shown(withPlan({ viewBottomMm: -1 * FT, viewDepthMm: 0, equipmentBelowBottom: true }))).toEqual(["on", "under", "deep"]);
    expect(shown(withPlan({ viewBottomMm: 0, equipmentBelowBottom: false }))).toEqual(["on"]);
  });

  it("still hides an element or category the view hides", () => {
    const m = run(withPlan({ viewBottomMm: 0, equipmentBelowBottom: true }), { type: "set_view_properties", viewId: "v", props: { hiddenElementIds: ["deep"] } });
    expect(shown(m)).toEqual(["on", "under"]);
  });

  it("is one test for the live plan too", () => {
    const m = withPlan({ viewBottomMm: 0, equipmentBelowBottom: true });
    const out = planViewRangeExcludes(m, view(m));
    expect(["on", "under", "deep", "drain-s1"].map((id) => out?.(m.elements[id] as never))).toEqual([false, false, false, true]);
  });

  it("prints the same in the PDF as on the sheet", async () => {
    const [off, on, unlimited] = await Promise.all([withPlan({ viewBottomMm: 0 }), withPlan({ viewBottomMm: 0, equipmentBelowBottom: true }), run(withPlan({ viewBottomMm: 0 }), { type: "delete_elements", ids: ["lower", "drain-s1"], policy: "cascade" }, { type: "set_view_properties", viewId: "v", props: { viewBottomMm: null } })].map(pdfLines));
    expect(off?.length).toBeGreaterThan(0);
    expect(on?.length).toBeGreaterThan(off?.length ?? 0);
    expect(on).toBe(unlimited);
  });
});

describe("the setting", () => {
  it("comes from a template that sets the view range, and the report names the template", () => {
    const template = (props: Record<string, unknown>): Step => ({ type: "create_view_template", viewTemplateId: "t1", name: "Plumbing plans", locks: ["view_range"], props });
    const m = withPlan({ viewTemplateId: "t1" }, "floor_plan", [template({ viewBottomMm: 0, viewDepthMm: 0 })]);
    expect(shown(m)).toEqual(["on"]);
    expect(finding(m)?.fix).toContain("Set equipmentBelowBottom on its template Plumbing plans, which sets its view range");
    const after = run(m, { type: "update_view_template", viewTemplateId: "t1", props: { equipmentBelowBottom: true } });
    expect(shown(after)).toEqual(["on", "under", "deep"]);
    expect(finding(after)).toBeUndefined();
  });

  it("is refused on a ceiling plan and by an older server, and changes nothing", () => {
    const rcp = withPlan({ cutHeightMm: 8 * FT }, "ceiling_plan");
    const said = attempt(rcp, { type: "set_view_properties", viewId: "v", props: { equipmentBelowBottom: true } });
    expect(said.ok ? "" : said.error.message).toBe("Only floor plans can show equipment below their bottom.");
    const m = withPlan({ viewBottomMm: 0 });
    const old = attempt(m, { type: "set_view_properties", viewId: "v", props: { equipmentBelowBottom: true } }, (f) => f !== VIEW_EQUIPMENT_BELOW_FEATURE);
    expect(old.ok ? "" : old.error.message).toMatch(/older version/);
    expect(view(m).props?.equipmentBelowBottom).toBeUndefined();
  });
});

describe("why equipment is missing", () => {
  it("is said with each one's height, the bottom, and what to set", () => {
    const m = withPlan({ viewBottomMm: 0 });
    expect(finding(m)).toEqual({
      code: "equipment_below_bottom",
      severity: "setting",
      message: "2 pieces of equipment on this plan's level stand wholly below its bottom, at the level with its depth: UNDER (top 0'-6\" below the level), DEEP (top 6'-0\" below the level).",
      fix: `Set equipmentBelowBottom: it shows them and nothing from the floors below. To show everything down there, set viewDepthMm to ${Math.ceil(8 * FT)}.`,
    });
  });

  it("does not suggest a range change for equipment that would stay hidden by a group", () => {
    const m = withPlan({ viewBottomMm: 0 }, "floor_plan", [
      { type: "create_group", groupId: "omit", name: "Separate study", defaultVisibility: "hide" },
      { type: "assign_elements_to_group", ids: ["under", "deep"], groupId: "omit" },
    ]);
    expect(finding(m)).toBeUndefined();
    expect(shown(run(m, { type: "set_view_properties", viewId: "v", props: { equipmentBelowBottom: true } }))).toEqual(["on"]);
  });

  it("isn't said when nothing is hidden that way", () => {
    expect(finding(withPlan({}))).toBeUndefined();
    expect(finding(withPlan({ viewBottomMm: -9 * FT }))).toBeUndefined();
  });
});
