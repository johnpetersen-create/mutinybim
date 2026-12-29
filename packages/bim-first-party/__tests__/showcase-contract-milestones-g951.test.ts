/**
 * @jest-environment node
 *
 * Showcase sheet G-951 (#2347): which chiller supply milestones have their
 * documents and an accepted review on record. One milestone is accepted, one
 * is missing its factory test report and one has a rejected commissioning
 * certificate. The note prints the same read a script gets.
 */
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { buildSheetSceneFor, sceneToSvg, sheetProof } from "@permitzip/bim-kernel";
import { CONTRACT_MILESTONES_SHEET, contractMilestoneLines, showcaseContractMilestonesReview } from "../src/seed/showcase-contract-milestones";

describe("Showcase G-951: contract milestone evidence", () => {
  const m = createShowcaseDemoModel();
  const r = showcaseContractMilestonesReview();

  it("reads one accepted, one missing and one rejected milestone", () => {
    expect(r.rows.map((row) => [row.id, row.trigger, row.status, row.missing])).toEqual([
      ["MS-1 Advance", "advance", "accepted_evidence_recorded", []],
      ["MS-2 Delivery", "delivery", "documents_missing", ["factory test report"]],
      ["MS-3 Commissioning", "commissioning", "rejected", []],
    ]);
    expect(r.shares).toMatchObject({ totalBasisPoints: 9000, overScope: false });
    expect(r.rows.every((row) => !row.invoiceCreated && !row.milestoneMarkedComplete && !row.amountWorkedOut)).toBe(true);
  });

  it("keeps a fractional contract share on the printed line", () => {
    const changed = { ...r, rows: [{ ...r.rows[0]!, shareBasisPoints: 1255 }] };
    expect(contractMilestoneLines(changed).rows[0]).toContain("12.55 % of scope");
  });

  it("prints the totals and every milestone on the sheet", () => {
    expect(m.elements[CONTRACT_MILESTONES_SHEET]?.kind).toBe("sheet");
    const printed = sceneToSvg(buildSheetSceneFor(m, CONTRACT_MILESTONES_SHEET, { projectName: "Showcase" })).replace(/\u00a0/g, " ");
    const lines = contractMilestoneLines(r);
    expect(lines.totals).toBe("3 milestones · 1 accepted evidence recorded · 1 documents missing · 1 rejected · 0 awaiting decision · 0 evidence changed");
    for (const text of ["3 milestones", "ACCEPTED EVIDENCE RECORDED", "DOCUMENTS MISSING", "factory test report: missing", "REJECTED", "no invoice is created", "contract-milestones"]) expect(printed).toContain(text.toUpperCase());
    expect(sheetProof(m, CONTRACT_MILESTONES_SHEET, { projectName: "Showcase" }).findings).toEqual([]);
  });
});
