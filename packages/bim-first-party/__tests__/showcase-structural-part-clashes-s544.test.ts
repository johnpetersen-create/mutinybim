/** @jest-environment node */
import { buildSheetSceneFor, sceneToSvg, sheetProof } from "@permitzip/bim-kernel";
import { openScheduleWithFallback } from "@permitzip/bim-kernel/schedules";
import { evaluateClashReport } from "@permitzip/bim-script";
import { createShowcaseDemoModel, showcaseInUnits } from "../src/seed/showcase";
import { STRUCTURAL_PART_CLASH_IDS as IDS, STRUCTURAL_PART_CLASH_GROUP, STRUCTURAL_PART_CLASH_SHEET } from "../src/seed/showcase-structural-part-clashes";

const model = createShowcaseDemoModel("showcase-s544");
const ids = Object.values(IDS);

it("finds the tendon through the tie rod on S-544, and nothing else there", () => {
  const asked = evaluateClashReport(model, { types: ["structural_parts"], ids, involving: true, detail: "full" });
  expect(asked.findings).toMatchObject([{ rule: "structural-part-clash", severity: "error", elementIds: [IDS.through, IDS.tendon] }]);
  expect(evaluateClashReport(model, { ids, involving: true, types: ["hard", "self", "structure"] }).total).toBe(0);
});

it("prints the sheet cleanly", () => {
  const page = sceneToSvg(buildSheetSceneFor(model, STRUCTURAL_PART_CLASH_SHEET, { projectName: "Showcase" })).replace(/\u00a0/g, " ");
  for (const text of ["PT-1", "TR-1", "TR-2", "PR-2", "STRUCTURAL PART CHECK"]) expect(page).toContain(text);
  for (const units of ["imperial", "metric"] as const) {
    expect(sheetProof(showcaseInUnits(model, units), STRUCTURAL_PART_CLASH_SHEET, { projectName: "Showcase" }).findings).toEqual([]);
  }
});

it("keeps the five structural samples off both campus quantity reports", () => {
  for (const id of ids) expect(model.elements[id]?.groupId).toBe(STRUCTURAL_PART_CLASH_GROUP);
  for (const viewId of ["view-sched-campus-takeoff", "view-quantity-handoff"]) {
    const view = model.elements[viewId];
    if (view?.kind !== "view" || !view.props?.scheduleV2) throw new Error(`Missing schedule ${viewId}`);
    const rows = openScheduleWithFallback(model, view.props.scheduleV2, { viewId, revision: model.revision }).rows();
    const listed = (rows.rowElementIds ?? rows.elementIds).flat();
    expect(listed.length).toBeGreaterThan(0);
    for (const id of ids) expect(listed).not.toContain(id);
  }
});
