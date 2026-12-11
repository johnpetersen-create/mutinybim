/**
 * @jest-environment node
 *
 * #833: the Hunter curve placed on a sheet drew an empty frame. The plumbing
 * add-on never contributed its chart kinds to `kernel.chart_kind`; only the
 * editor registered them by hand (`registerChartKind`) on some paths, so a
 * host that installs the add-ons but never made that call (the model server,
 * scripts, exports) found no "plumbing.hunter_curve" and printed a frame with
 * no axes, no curve and no design point. This file never calls
 * `registerChartKind`: the add-on alone has to make the chart draw.
 */
import { CHART_KIND_POINT, DEFAULT_SETTINGS, asRevision, buildSheetSceneFor, chartKind, figurePrimitives, type ModelState, type Primitive, type Vec2 } from "@permitzip/bim-kernel";
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { HUNTER_CHART_KIND, PLUMBING_GAS_CONTRIBUTIONS } from "../src";

const pointsOf = (p: Primitive): Vec2[] => (p.kind === "line" ? [p.a, p.b] : p.kind === "rect" ? [p.at] : p.kind === "fill" || p.kind === "stroke" ? [...p.points] : [p.at]);
const within = (p: Primitive, min: Vec2, max: Vec2) => pointsOf(p).every((q) => q.x >= min.x - 0.5 && q.x <= max.x + 0.5 && q.y >= min.y - 0.5 && q.y <= max.y + 0.5);
const texts = (prims: readonly Primitive[]) => prims.flatMap((p) => (p.kind === "text" ? [p.text] : []));
/** Curve linework: solid or dashed series lines, not the halftone grid. */
const curveLines = (prims: readonly Primitive[]) => prims.filter((p) => p.kind === "line" && p.tone !== "halftone" && p.pen !== "medium");

function emptyModel(): ModelState {
  return { modelId: "hunter-empty", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
}

describe("#833 Hunter curve chart on a sheet", () => {
  it("is contributed by the plumbing add-on, so it resolves without any host registering it", () => {
    expect(PLUMBING_GAS_CONTRIBUTIONS.some((c) => c.pointId === CHART_KIND_POINT.id)).toBe(true);
    expect(chartKind(HUNTER_CHART_KIND.id)?.label).toBe(HUNTER_CHART_KIND.label);
    expect(chartKind("plumbing.friction_loss_chart")).not.toBeNull();
  });

  it("draws axes, every curve, the labels and both water systems' design points on Showcase sheet P-101", () => {
    const model = createShowcaseDemoModel();
    const figure = model.elements["fig-hunter-curve"];
    if (figure?.kind !== "drawing_item" || !figure.points[0] || !figure.points[1]) throw new Error("the Showcase has no Hunter curve figure");
    const min = { x: Math.min(figure.points[0].x, figure.points[1].x), y: Math.min(figure.points[0].y, figure.points[1].y) };
    const max = { x: Math.max(figure.points[0].x, figure.points[1].x), y: Math.max(figure.points[0].y, figure.points[1].y) };
    const scene = buildSheetSceneFor(model, "sheet-p101", { projectName: "Showcase" });
    const inFrame = scene.primitives.filter((p) => within(p, min, max));
    const words = texts(inFrame);
    expect(words.some((t) => /has no/.test(t))).toBe(false);
    expect(words).toEqual(expect.arrayContaining(["MODIFIED HUNTER'S CURVE", "Fixture units", "Gallons per minute"]));
    expect(words.filter((t) => t.startsWith("Curve ")).length).toBeGreaterThanOrEqual(4);
    // The curves themselves: many short pieces of linework inside the plot.
    expect(curveLines(inFrame).length).toBeGreaterThan(20);
    // Both axes.
    expect(inFrame.filter((p) => p.kind === "line" && p.pen === "medium").length).toBeGreaterThanOrEqual(2);
    // Each domestic water system's design point is labelled with its fixture units.
    expect(words.filter((t) => /WSFU/.test(t)).length).toBeGreaterThanOrEqual(2);
  });

  it("still draws the axes and all four ASHRAE curves on a model with no water system yet", () => {
    const min = { x: 10, y: 10 };
    const max = { x: 210, y: 150 };
    const prims = figurePrimitives(emptyModel(), { kind: "chart", chart: HUNTER_CHART_KIND.id }, min, max);
    const words = texts(prims);
    expect(words).toEqual(expect.arrayContaining(["Fixture units", "Gallons per minute"]));
    expect(words.filter((t) => t.startsWith("Curve ")).length).toBe(4);
    expect(curveLines(prims).length).toBeGreaterThan(20);
    for (const p of prims) expect(within(p, min, max)).toBe(true);
  });
});
