/**
 * @jest-environment node
 *
 * Showcase sheet M-154 (#2303): live submittal coverage schedule for the data
 * hall's mechanical equipment, linked with stored BOM lead times. The CDU type
 * (20 wk lead time) has no submittal on purpose (`LONG LEAD — NO SUBMITTAL`),
 * SUB-26-02 Rev 1 drops the rejected CRAH-3 coil, resends the chillers (32 wk,
 * pending -> `LONG LEAD — OPEN`) and names an exhaust fan type the design no
 * longer has. The live schedule updates automatically when submittals change.
 */
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { buildSheetSceneFor, commandSchema, executeCommand, sceneToSvg, sheetProof, submittalCoverage, withUpgradePolicy, type Actor, type Command } from "@permitzip/bim-kernel";
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { BILL_OF_MATERIALS_LONG_LEAD_WEEKS } from "../src/seed/showcase-bill-of-materials";
import { DC_CDU_LIQUID, DC_CHILLER_AIR, DC_CRAH_UNIT } from "../src/seed/showcase-data-hall-parts";
import { SUBMITTAL_COVERAGE_REV0, SUBMITTAL_COVERAGE_REV1, SUBMITTAL_COVERAGE_RETIRED_TYPE, SUBMITTAL_COVERAGE_SCOPE, SUBMITTAL_COVERAGE_SHEET, SUBMITTAL_COVERAGE_VIEW, submittalCoverageLines } from "../src/seed/showcase-submittal-coverage";

const GC: Actor = { id: "user-gc", name: "Contractor PM", kind: "human" };

describe("Showcase M-154: mechanical submittal coverage", () => {
  const m = createShowcaseDemoModel();
  const cov = submittalCoverage(m.elements, SUBMITTAL_COVERAGE_SCOPE, { longLeadOverWeeks: BILL_OF_MATERIALS_LONG_LEAD_WEEKS });

  it("reads each in-scope type and the CRAH section, with one long-lead type not submitted and one open", () => {
    expect(cov.entries.map((e) => [e.ref, e.covered, e.approved, e.leadTime?.weeks ?? null, e.longLead])).toEqual([
      [{ typeId: DC_CRAH_UNIT.id }, "submittal", true, 26, true],
      [{ typeId: DC_CDU_LIQUID.id }, null, false, 20, true],
      [{ typeId: DC_CHILLER_AIR.id }, "submittal", false, 32, true],
      [{ requirementRef: "CSI 23 64 26" }, "submittal", true, null, false],
    ]);
    expect(cov.totals).toEqual({ inScope: 4, submitted: 3, approved: 2, open: 1, notSubmitted: 1 });
    expect(cov.longLeadOverWeeks).toBe(12);
    expect(cov.longLeadWithoutSubmittal.map((e) => e.ref)).toEqual([{ typeId: DC_CDU_LIQUID.id }]);
    expect(cov.longLeadOpen.map((e) => e.ref)).toEqual([{ typeId: DC_CHILLER_AIR.id }]);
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

  it("prints the live schedule, long-lead flags and summary note on M-154 with 0 sheetProof findings", () => {
    const sheet = m.elements[SUBMITTAL_COVERAGE_SHEET];
    const view = m.elements[SUBMITTAL_COVERAGE_VIEW];
    expect(sheet?.kind).toBe("sheet");
    expect(view).toMatchObject({ kind: "view", viewType: "schedule" });
    const printed = sceneToSvg(buildSheetSceneFor(m, SUBMITTAL_COVERAGE_SHEET, { projectName: "Showcase" })).replace(/\u00a0/g, " ");
    const lines = submittalCoverageLines(cov);
    expect(lines.totals).toBe("4 in scope · 3 submitted · 2 approved · 1 open · 1 not submitted");
    for (const text of [
      "4 IN SCOPE",
      "NOT SUBMITTED",
      "LONG LEAD",
      "NO SUBMITTAL",
      "SUBMITTED, APPROVED",
      "SUBMITTED, OPEN",
      "DROPPED ON RESUBMITTAL: CRAH-3 ALTERNATE COIL",
      "SUBMITTAL-COVERAGE",
    ]) expect(printed).toContain(text);
    // Live schedule + note fit cleanly on the sheet with 0 proof findings.
    expect(sheetProof(m, SUBMITTAL_COVERAGE_SHEET, { projectName: "Showcase" }).findings).toEqual([]);
  });

  it("updates M-154 live schedule when a submittal is added for the uncovered CDU type", () => {
    const next = withModelStatePacks(m, () => {
      const cmd = commandSchema.parse({
        type: "add_submittal",
        submittalId: "sub-campus-cdu-live",
        title: "SUB-26-03 — Liquid CDUs",
        revision: "Rev 0",
        offeredFor: { typeIds: [DC_CDU_LIQUID.id] },
        items: [{ id: "cdu", label: "CDU-1 and CDU-2", offeredFor: { typeIds: [DC_CDU_LIQUID.id] } }],
      } as Command);
      const r = withUpgradePolicy(() => true, () => executeCommand(m, cmd, { actorId: GC.id, actor: GC, at: "2026-12-29T12:00:00.000Z" }));
      if (!r.ok) throw new Error(r.error.message);
      return r.model;
    });
    const printed = sceneToSvg(buildSheetSceneFor(next, SUBMITTAL_COVERAGE_SHEET, { projectName: "Showcase" })).replace(/\u00a0/g, " ");
    expect(printed).toContain("SUB-26-03");
    expect(printed).not.toContain("NO SUBMITTAL");
  });
});
