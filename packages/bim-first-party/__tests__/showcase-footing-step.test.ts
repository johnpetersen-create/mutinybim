/**
 * @jest-environment node
 *
 * S-541: the typical footing step. The detail is drawn from the planner, the model holds the same step, and the
 * footing-step rule finds nothing wrong with it.
 */
import { buildSheetSceneFor, sceneToSvg, sheetProof, type ModelState } from "@permitzip/bim-kernel";
import { installedFirstPartyPacks, PackSet, runPackLint } from "@permitzip/bim-pack";
import { FOOTING_STEP_RULE_ID, findFootingSteps, readFootingSteps } from "@permitzip/bim-pack-structural";
import { createShowcaseDemoModel } from "../src/seed/showcase";
import { FOOTING_STEP_DETAIL_ID, FOOTING_STEP_DETAIL_VIEW, FOOTING_STEP_IDS, FOOTING_STEP_SHEET, footingStepDetailDefinition } from "../src/seed/showcase-footing-step";

const IN = 25.4;
let model: ModelState;
beforeAll(() => {
  model = createShowcaseDemoModel("footing-step-showcase");
});

describe("S-541 typical footing step", () => {
  it("holds a higher footing with a stepped bottom, 16 in. above a lower footing whose bottom it meets", () => {
    const high = model.elements[FOOTING_STEP_IDS.high];
    const mid = model.elements[FOOTING_STEP_IDS.mid];
    const low = model.elements[FOOTING_STEP_IDS.low];
    if (high?.kind !== "component" || mid?.kind !== "component" || low?.kind !== "component") throw new Error("the step's footings are missing");
    const steps = readFootingSteps(high.values);
    expect(steps.kind).toBe("ok");
    if (steps.kind !== "ok") return;
    [12, 20, 28].forEach((inches, i) => expect((steps.steps[i]?.thicknessMm ?? 0) / IN).toBeCloseTo(inches, 6));
    const top = (e: typeof high) => (e.placement?.kind === "point" ? e.placement.offsetMm : NaN);
    expect(top(high) - top(low)).toBeCloseTo(16 * IN, 6);
    expect(top(high) - 28 * IN).toBeCloseTo(top(low) - 12 * IN, 6);
    // The footing between the two risers is one drop lower and thicker than T by the drop still to come.
    expect(top(high) - top(mid)).toBeCloseTo(8 * IN, 6);
    expect((mid.values?.["struct.footing_thickness_mm"] as number) / IN).toBeCloseTo(20, 6);
  });

  it("is read as one step, and the footing-step rule finds nothing wrong with it", () => {
    const ours: readonly string[] = Object.values(FOOTING_STEP_IDS);
    const found = findFootingSteps(model.elements).filter((s) => ours.includes(s.highId));
    // Two risers: the higher footing to the one between, and that one to the lowest.
    expect(found).toHaveLength(2);
    const set = PackSet.create([...installedFirstPartyPacks()]);
    // S-629 deliberately includes a failed garden wall step, checked on that sheet.
    const findings = runPackLint(model, set).filter((f) => f.rule === FOOTING_STEP_RULE_ID && f.elementIds.some((id) => ours.includes(id)));
    expect(findings).toEqual([]);
  });

  it("draws the detail with the drops, the run and the notes of the typical step, and saves it as a reusable detail", () => {
    expect(sheetProof(model, FOOTING_STEP_SHEET).findings).toEqual([]);
    const svg = sceneToSvg(buildSheetSceneFor(model, FOOTING_STEP_SHEET, { projectName: "Showcase" })).replace(/\u00a0/g, " ").replace(/&quot;/g, '"').replace(/&#39;|&#x27;|&apos;/g, "'");
    const missing = ['TYP FOOTING STEP', "2X STEP", "MIN", "2'-0\" MAX", "STEPS SHALL ALIGN", "WITH CMU COURSING", "LAP LENGTH", "REF SCHED", "TYP FTG REINF", "TOF EL", "REF PLAN", 'TYP FOOTING STEP', "NOT A CODE REQUIREMENT"].filter((text) => !svg.includes(text));
    expect(missing).toEqual([]);
    const definition = footingStepDetailDefinition(model);
    expect(definition.id).toBe(FOOTING_STEP_DETAIL_ID);
    expect(Object.values(model.elements).filter((e) => e.kind === "drawing_item" && e.ownerId === FOOTING_STEP_DETAIL_VIEW).length).toBeGreaterThan(10);
  });
});
