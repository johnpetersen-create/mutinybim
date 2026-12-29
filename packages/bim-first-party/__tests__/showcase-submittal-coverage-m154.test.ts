/**
 * @jest-environment node
 *
 * Showcase sheet M-154 (#2303): submittal coverage for the data hall's
 * mechanical equipment. The CDU type has no submittal on purpose, SUB-26-02
 * Rev 1 drops the rejected CRAH-3 coil, resends the chillers (pending again)
 * and names an exhaust fan type the design no longer has. The note prints the
 * same read a script gets.
 */
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { buildSheetSceneFor, sceneToSvg, sheetProof, submittalCoverage } from "@permitzip/bim-kernel";
import { DC_CDU_LIQUID, DC_CHILLER_AIR, DC_CRAH_UNIT } from "../src/seed/showcase-data-hall-parts";
import { SUBMITTAL_COVERAGE_REV0, SUBMITTAL_COVERAGE_REV1, SUBMITTAL_COVERAGE_RETIRED_TYPE, SUBMITTAL_COVERAGE_SCOPE, SUBMITTAL_COVERAGE_SHEET, submittalCoverageLines } from "../src/seed/showcase-submittal-coverage";

describe("Showcase M-154: mechanical submittal coverage", () => {
  const m = createShowcaseDemoModel();
  const cov = submittalCoverage(m.elements, SUBMITTAL_COVERAGE_SCOPE);

  it("reads each in-scope type and the CRAH section, with one type not submitted", () => {
    expect(cov.entries.map((e) => [e.ref, e.covered, e.approved])).toEqual([
      [{ typeId: DC_CRAH_UNIT.id }, "submittal", true],
      [{ typeId: DC_CDU_LIQUID.id }, null, false],
      [{ typeId: DC_CHILLER_AIR.id }, "submittal", false],
      [{ requirementRef: "CSI 23 64 26" }, "submittal", true],
    ]);
    expect(cov.totals).toEqual({ inScope: 4, submitted: 3, approved: 2, open: 1, notSubmitted: 1 });
    expect(cov.entries[0]?.divergenceIds).toEqual(["div-campus-crah-plenum"]);
  });

  it("lists the dropped coil, the pending items and the item naming a removed type", () => {
    expect(cov.supersededIds).toEqual([SUBMITTAL_COVERAGE_REV0]);
    expect(cov.droppedOnResubmittal.map((d) => [d.submittalId, d.itemId, d.lastState, d.toRevision])).toEqual([[SUBMITTAL_COVERAGE_REV0, "item-crah3-coil", "rejected", "Rev 1"]]);
    expect(cov.notReviewed.map((n) => [n.submittalId, n.itemId])).toEqual([
      ["sub-campus-26-01", "item-busway"],
      [SUBMITTAL_COVERAGE_REV1, "item-chillers"],
      [SUBMITTAL_COVERAGE_REV1, "item-exhaust-fan"],
    ]);
    expect(cov.notInDesign.map((n) => [n.itemId, n.why, n.missing])).toEqual([["item-exhaust-fan", "not_in_model", [SUBMITTAL_COVERAGE_RETIRED_TYPE]]]);
  });

  it("prints the totals and every row on the sheet", () => {
    const sheet = m.elements[SUBMITTAL_COVERAGE_SHEET];
    expect(sheet?.kind).toBe("sheet");
    const printed = sceneToSvg(buildSheetSceneFor(m, SUBMITTAL_COVERAGE_SHEET, { projectName: "Showcase" })).replace(/\u00a0/g, " ");
    const lines = submittalCoverageLines(cov);
    expect(lines.totals).toBe("4 in scope · 3 submitted · 2 approved · 1 open · 1 not submitted");
    for (const text of ["4 IN SCOPE", "NOT SUBMITTED", "DROPPED ON RESUBMITTAL: CRAH-3 ALTERNATE COIL", "SUBMITTAL-COVERAGE"]) expect(printed).toContain(text);
    // The note fits the sheet: nothing off the paper or over the title block.
    expect(sheetProof(m, SUBMITTAL_COVERAGE_SHEET, { projectName: "Showcase" }).findings).toEqual([]);
  });
});
