/**
 * @jest-environment node
 *
 * Showcase sheet P-120 (#2328): two cold water runs on Level 1 that don't meet, measured end to end the way
 * routes.measureEnds does, and an angular dimension at the low run's 45 degree offset.
 */
import { buildSheetSceneFor, buildViewScene, dimensionLabels, sceneToSvg, sheetProof, validateModel, type DrawingItem, type ModelState, type ViewElement } from "@permitzip/bim-kernel";
import { createShowcaseDemoModel } from "../src/seed";
import {
  HIGH_RUN_MAIN, HIGH_RUN_MM, HIGH_RUN_SECTION, RUN_END_MEASURE_ANGLE, RUN_END_MEASURE_FROM, RUN_END_MEASURE_NOTE, RUN_END_MEASURE_PLAN, RUN_END_MEASURE_SHEET, RUN_END_MEASURE_TO, runEndMeasureNumbers,
} from "../src/seed/showcase-run-end-measure";

const FT = 304.8;
let model: ModelState;
beforeAll(() => {
  model = createShowcaseDemoModel("showcase-run-end-measure");
}, 300_000);

describe("Showcase P-120: measure between run ends, and an angular plan dimension", () => {
  it("draws both runs, valid, with the two measured ends in the model", () => {
    for (const anchor of [RUN_END_MEASURE_FROM, RUN_END_MEASURE_TO]) expect(model.elements[anchor.elementId]?.kind).toBe("run_segment");
    expect(model.elements[RUN_END_MEASURE_SHEET]).toMatchObject({ kind: "sheet", number: "P-120" });
    expect(validateModel(model).filter((i) => i.elementIds.some((id) => String(id).startsWith("p120-")))).toEqual([]);
  });

  it("measures 2 ft 6 in in plan and 2 ft up between the ends, and 180 degrees between the runs", () => {
    const n = runEndMeasureNumbers(model);
    expect(n.planMm).toBeCloseTo(2.5 * FT, 6);
    // The seed rounds each run's height to whole millimetres.
    expect(n.heightMm).toBeCloseTo(2 * FT, 0);
    expect(n.distanceMm).toBeCloseTo(Math.hypot(2.5, 2) * FT, 0);
    expect(n.angleDeg).toBeCloseTo(180, 6);
  });

  it("joins a branch to a main 33 m above Level 1, and shows both in the section (#277)", () => {
    expect(model.elements[`${HIGH_RUN_MAIN}-s1`]).toMatchObject({ kind: "run_segment", levelId: "L1", start: { z: HIGH_RUN_MM } });
    const takeoffs = Object.values(model.elements).filter((el) => el.kind === "run_fitting" && el.host?.segmentId === `${HIGH_RUN_MAIN}-s1`);
    expect(takeoffs).toHaveLength(1);
    expect(model.elements["vp-p120-high-branch"]).toMatchObject({ kind: "viewport", sheetId: RUN_END_MEASURE_SHEET, viewId: HIGH_RUN_SECTION });
    // Paper runs down the page, in millimeters. The main is the top line, Level 1 is drawn 33 m below it at 1:96, and the branch hangs from the main.
    const drawn = buildViewScene(model, HIGH_RUN_SECTION).scene.primitives.flatMap((p) => (p.kind === "line" ? [[p.a.y, p.b.y] as const] : []));
    const main = Math.min(...drawn.flat()), levelOne = main + HIGH_RUN_MM / 96;
    const near = (a: number, b: number) => Math.abs(a - b) < 0.5;
    expect(drawn.some(([a, b]) => near(a, main) && near(b, main))).toBe(true);
    expect(drawn.some(([a, b]) => near(a, levelOne) && near(b, levelOne))).toBe(true);
    expect(drawn.some(([a, b]) => near(Math.min(a, b), main) && Math.max(a, b) > main + 10)).toBe(true);
    expect(sheetProof(model, RUN_END_MEASURE_SHEET, { projectName: "Showcase" }).findings).toEqual([]);
  });

  it("keeps the remote study off the building water riser", () => {
    expect(sheetProof(model, "sheet-p101").counts.viewport_overhang).toBe(0);
  });

  it("prints the 45 degree offset as an angular dimension, and quotes the numbers in the note", () => {
    const item = model.elements[RUN_END_MEASURE_ANGLE] as DrawingItem;
    expect(item.dim).toMatchObject({ kind: "angular" });
    const view = model.elements[RUN_END_MEASURE_PLAN] as ViewElement;
    expect(dimensionLabels(model, view, item)).toEqual(["45°"]);
    const scene = buildSheetSceneFor(model, RUN_END_MEASURE_SHEET, { projectName: "Showcase" });
    const title = scene.titleBlockFits?.find(fit => fit.field === "sheet_title");
    expect(title).toBeUndefined();
    expect(scene.primitives.some(p => p.kind === "text" && p.text === "PIPE ENDS & OFFSET ANGLE")).toBe(true);
    expect(scene.textBlocks?.some((block) => block.itemId === RUN_END_MEASURE_NOTE)).toBe(true);
    const printed = sceneToSvg(scene).replace(/\u00a0/g, " ");
    expect(printed).toContain("45°");
    expect(printed).toContain("2.50 ft (762 mm)");
    expect(printed).toContain("2.00 ft (610 mm)");
  });
});
