/**
 * @jest-environment node
 *
 * Defaults follow a metric model (#659, #823). A drafted dimension whose style
 * names no units, a tag style with no units and the sheet's scale bar print
 * millimetres on a metric model. Units a style names from the other system
 * read as their pair (feet and inches print millimetres on a metric model),
 * and the same model in feet and inches prints exactly as it did. Display
 * only: no stored value or style changes.
 */
import {
  buildSheetScene,
  buildSheetSceneFor,
  commandSchema,
  DEFAULT_SETTINGS,
  demoSheetDefinition,
  executeCommand,
  exampleFloorDrain,
  organizationOf,
  tagLines,
  type ModelState,
  type Primitive,
} from "../src";

const FT = 304.8;

function run(model: ModelState, command: Record<string, unknown> & { type: string }): ModelState {
  const r = executeCommand(model, commandSchema.parse(command));
  if (!r.ok) throw new Error(`${command.type} refused: ${r.error.message}`);
  return { ...r.model, revision: (model.revision + 1) as ModelState["revision"] };
}

const metric = (m: ModelState): ModelState => run(m, { type: "set_model_unit_system", unitSystem: "metric", expected: "imperial" });

const texts = (prims: readonly Primitive[]): string[] => prims.flatMap((p) => (p.kind === "text" ? [p.text] : []));

/** A plan of Level 1 on sheet A-101, with three drafted 20'-0" (6 096 mm) dimensions: no style, a style with no units, and one that names feet and inches. */
function planWithDraftedDimensions(): ModelState {
  let m: ModelState = { modelId: "metric-defaults", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  m = run(m, { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
  m = run(m, { type: "place_part", partId: "fd-1", typeId: "test.drain", partType: exampleFloorDrain(), levelId: "L1", discipline: "plumbing", position: { x: 0, y: 0 }, mark: "FD-1" });
  m = run(m, { type: "create_view", viewId: "v-plan", name: "Level 1", viewType: "floor_plan", props: { level: "Level 1", scale: 48 }, crop: { min: { x: -5 * FT, y: -10 * FT }, max: { x: 30 * FT, y: 30 * FT } } });
  m = run(m, { type: "create_sheet", sheetId: "s-1", number: "A-101", name: "Plan" });
  m = run(m, { type: "place_viewport", viewportId: "vp-1", sheetId: "s-1", viewId: "v-plan", center: { x: 300, y: 250 } });
  const line = (y: number) => [{ x: 0, y: y * FT }, { x: 20 * FT, y: y * FT }];
  m = run(m, { type: "add_drawing_item", itemId: "dim-plain", ownerId: "v-plan", shape: "dimension", points: line(4), dim: { kind: "linear", direction: "horizontal", offsetMm: 6 } });
  m = run(m, { type: "add_drawing_item", itemId: "dim-arrow", ownerId: "v-plan", shape: "dimension", points: line(12), dim: { kind: "linear", direction: "horizontal", offsetMm: 6, style: { terminator: "arrow" } } });
  m = run(m, { type: "add_drawing_item", itemId: "dim-ftin", ownerId: "v-plan", shape: "dimension", points: line(20), dim: { kind: "linear", direction: "horizontal", offsetMm: 6, style: { units: "ft_in" } } });
  return m;
}

const sheetTexts = (m: ModelState) => texts(buildSheetSceneFor(m, "s-1", { projectName: "Metric defaults" }).primitives);
const count = (list: readonly string[], text: string) => list.filter((t) => t === text).length;

describe("a drafted dimension whose style names no units", () => {
  it("prints whole millimetres on a metric model, a style that names feet and inches too", () => {
    const printed = sheetTexts(metric(planWithDraftedDimensions()));
    expect(count(printed, "6096")).toBe(3);
    expect(count(printed, `20'-0"`)).toBe(0);
  });

  it("still prints feet and inches on an imperial model", () => {
    const printed = sheetTexts(planWithDraftedDimensions());
    expect(count(printed, `20'-0"`)).toBe(3);
    expect(printed).not.toContain("6096");
  });

  it("changes nothing stored: the dimension keeps the style it was given", () => {
    const m = metric(planWithDraftedDimensions());
    const item = m.elements["dim-arrow"];
    expect(item?.kind === "drawing_item" ? item.dim?.style : undefined).toEqual({ terminator: "arrow" });
  });
});

describe("a tag style with no units", () => {
  /** One 12'-6" (3 810 mm) duct, and two tag styles that print its length: one with no units, one in feet and inches. */
  function ductWithStyles(): ModelState {
    let m: ModelState = { modelId: "metric-tag", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
    m = run(m, { type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 });
    m = run(m, {
      type: "route_run", idPrefix: "trunk", levelId: "lvl-1", domain: "duct", size: { shape: "rect", width: 14 * 25.4, height: 10 * 25.4 }, elevationMm: 10 * FT,
      system: { id: "sys-sa", kind: "supply_air", name: "Supply Air 1" }, points: [{ x: 0, y: 0 }, { x: 12.5 * FT, y: 0 }],
    });
    m = run(m, { type: "create_tag_style", styleId: "ts-len", name: "Length", lines: ["{length}"] });
    return run(m, { type: "create_tag_style", styleId: "ts-len-ftin", name: "Length (ft-in)", lines: ["{length}"], units: "ft_in" });
  }
  const segmentOf = (m: ModelState) => Object.values(m.elements).find((e) => e.kind === "run_segment")!.id;
  const tag = (m: ModelState, styleId: string) => tagLines(m, { elementId: segmentOf(m), template: "auto", leader: false, styleId });

  it("prints millimetres on a metric model, a style that names feet and inches too, and keeps that choice stored", () => {
    const m = metric(ductWithStyles());
    // As a style set to millimetres prints them.
    expect(tag(m, "ts-len")).toEqual(["3810"]);
    expect(tag(m, "ts-len-ftin")).toEqual(["3810"]);
    // The choice is stored, so it is not read as "no units".
    expect(organizationOf(m).tagStyleById.get("ts-len-ftin")?.entry.units).toBe("ft_in");
    expect(organizationOf(m).tagStyleById.get("ts-len")?.entry.units).toBeUndefined();
  });

  it("still prints feet and inches on an imperial model", () => {
    const m = ductWithStyles();
    expect(tag(m, "ts-len")).toEqual([`12'-6"`]);
    expect(tag(m, "ts-len-ftin")).toEqual([`12'-6"`]);
  });
});

describe("the sheet's scale bar", () => {
  const model = (): ModelState => ({ modelId: "metric-bar", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS });

  it("prints 3 000 mm on a metric model, with the bar 3 m long at the view's scale", () => {
    const def = demoSheetDefinition();
    const scene = buildSheetScene(metric(model()), def);
    const printed = texts(scene.primitives);
    expect(printed).toContain("3 000 mm");
    expect(printed).not.toContain(`10'-0"`);
    const bar = scene.primitives.find((p) => p.kind === "line" && p.pen === "heavy");
    expect(bar?.kind === "line" ? bar.b.x - bar.a.x : 0).toBeCloseTo(3000 / def.scale, 6);
  });

  it(`still prints 10'-0" on an imperial model`, () => {
    const def = demoSheetDefinition();
    const scene = buildSheetScene(model(), def);
    expect(texts(scene.primitives)).toContain(`10'-0"`);
    const bar = scene.primitives.find((p) => p.kind === "line" && p.pen === "heavy");
    expect(bar?.kind === "line" ? bar.b.x - bar.a.x : 0).toBeCloseTo((10 * FT) / def.scale, 6);
  });
});
