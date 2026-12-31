/**
 * @jest-environment node
 *
 * Showcase sheet M-157 (#2346): SUB-26-01's Rev 0 and Rev 1 bills compared
 * line by line, against the same selection and catalog as M-156. CRAH-1 is
 * unchanged, CRAH-2 moved to the high-density coil and is now outside its
 * tested range, the CDU line is new and not in the selection, and the busway
 * line is gone. Rev 0's CRAH cut sheet had expired by the review date; Rev
 * 1's CDU datasheet is not valid yet. The note prints the same read a script
 * gets.
 */
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { buildSheetSceneFor, compareSubmittalRevisions, sceneToSvg, sheetProof } from "@permitzip/bim-kernel";
import { SUBMITTAL_REVISIONS_NOTE, SUBMITTAL_REVISIONS_SHEET, submittalRevisionLines, submittalRevisionsInput } from "../src/seed/showcase-submittal-revisions";

describe("Showcase M-157: two revisions of SUB-26-01 compared", () => {
  const m = createShowcaseDemoModel();
  const delta = compareSubmittalRevisions(m.elements, submittalRevisionsInput(m));

  it("reads each line's change and what it means against the selection and rating", () => {
    expect(delta).toMatchObject({ link: "same_record", previous: { submittalId: "sub-campus-26-01", revision: "Rev 0" }, current: { revision: "Rev 1" } });
    expect(delta.lines.map((l) => [l.id, l.change, l.effect])).toEqual([
      ["1", "unchanged", "neutral"],
      ["2", "changed", "worsens"],
      ["3", "added", "worsens"],
      ["4", "removed", "neutral"],
    ]);
    expect(delta.lines[1]?.fields).toEqual([{ field: "variantId", previous: "crah-150-cw", current: "crah-150-hd" }]);
    expect(delta.lines[1]?.current).toMatchObject({ selection: "matches_selection", rating: "outside_tested_range" });
    expect(delta.noLongerBilled.length).toBeGreaterThan(0);
    expect(delta.noLongerBilled.every((s) => "partId" in s.ref && s.ref.partId.startsWith("show-hall-busway"))).toBe(true);
    expect(delta.coverDisagrees).toEqual({ previous: 0, current: 1 });
    expect(delta.documents.map((d) => [d.id, d.validityTransition, d.previous?.atReviewDate ?? null, d.current?.atReviewDate ?? null])).toEqual([
      ["crah-cut-sheet", "renewed", "expired", "valid"],
      ["cdu-datasheet", "added", null, "not_yet_valid"],
      ["busway-cut-sheet", "removed", "valid", null],
    ]);
    expect(delta.pageDigests?.totals).toMatchObject({
      previousPages: 4,
      currentPages: 5,
      unchanged: 2,
      changed: 1,
      added: 2,
      removed: 1,
      duplicatePagesWithinCurrent: 1,
      identicalGroups: 2,
    });
  });

  it("prints the totals, every line and every document on the sheet", () => {
    expect(m.elements[SUBMITTAL_REVISIONS_SHEET]?.kind).toBe("sheet");
    const scene = buildSheetSceneFor(m, SUBMITTAL_REVISIONS_SHEET, { projectName: "Showcase" });
    const printed = sceneToSvg(scene).replace(/\u00a0/g, " ");
    const lines = submittalRevisionLines(delta);
    expect(lines.rows).toHaveLength(4);
    expect(lines.documents).toHaveLength(3);
    for (const text of ["1 ADDED", "CHANGED", "WORSENS", "REMOVED", "EXPIRED", "NOT YET VALID", "NO LONGER BILLED", "PINNED PAGES (SHA384)", "SUBMITTAL-REVISIONS"]) expect(printed.toUpperCase()).toContain(text);
    expect(scene.textBlocks?.some((b) => b.itemId === SUBMITTAL_REVISIONS_NOTE)).toBe(true);
    // The note fits the sheet: nothing off the paper or over the title block.
    expect(sheetProof(m, SUBMITTAL_REVISIONS_SHEET, { projectName: "Showcase" }).findings).toEqual([]);
  });
});
