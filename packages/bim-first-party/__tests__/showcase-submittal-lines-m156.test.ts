/**
 * @jest-environment node
 *
 * Showcase sheet M-156 (#2346): SUB-26-01's bill lines against what the
 * submittal is offered for and the catalog ratings at the CRAH design
 * condition. CRAH-1 matches and meets, CRAH-2 matches but the design
 * condition is outside its tested range, the CDU line is not in the
 * selection, the cover names a different variant for CRAH-2, and the busway
 * SUB-26-01 is offered for has no bill line. The note prints the same read a
 * script gets.
 */
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { buildSheetSceneFor, sceneToSvg, sheetProof, submittalLineReview } from "@permitzip/bim-kernel";
import { SUBMITTAL_LINES_NOTE, SUBMITTAL_LINES_SHEET, submittalLineReviewLines, submittalLinesInput } from "../src/seed/showcase-submittal-lines";

describe("Showcase M-156: submittal lines against the selection and ratings", () => {
  const m = createShowcaseDemoModel();
  const review = submittalLineReview(m.elements, submittalLinesInput());

  it("reads each line's selection and rating", () => {
    expect(review.submittal).toMatchObject({ id: "sub-campus-26-01", revision: "Rev 1" });
    expect(review.lines.map((l) => [l.id, l.selection, l.rating.status])).toEqual([
      ["1", "matches_selection", "meets"],
      ["2", "matches_selection", "outside_tested_range"],
      ["3", "not_in_selection", "not_checked"],
    ]);
    expect(review.lines[0]?.rating.rated?.minimum).toBe(152);
    expect(review.selectionNotInBill.length).toBeGreaterThan(0);
    expect(review.selectionNotInBill.every((s) => "partId" in s.ref)).toBe(true);
    expect(review.coverDisagrees).toEqual([{ lineId: "2", field: "variantId", cover: "crah-150-cw", bill: "crah-150-hd" }]);
  });

  it("prints the totals and every row on the sheet", () => {
    expect(m.elements[SUBMITTAL_LINES_SHEET]?.kind).toBe("sheet");
    const printed = sceneToSvg(buildSheetSceneFor(m, SUBMITTAL_LINES_SHEET, { projectName: "Showcase" })).replace(/\u00a0/g, " ");
    const lines = submittalLineReviewLines(review);
    expect(lines.rows).toHaveLength(3);
    for (const text of ["3 lines", "MATCHES SELECTION", "OUTSIDE TESTED RANGE", "NOT IN SELECTION", "Cover and bill disagree on line 2", "supplier-submittal"]) expect(printed).toContain(text);
    expect(buildSheetSceneFor(m, SUBMITTAL_LINES_SHEET, { projectName: "Showcase" }).textBlocks?.some((b) => b.itemId === SUBMITTAL_LINES_NOTE)).toBe(true);
    // The note fits the sheet: nothing off the paper or over the title block.
    expect(sheetProof(m, SUBMITTAL_LINES_SHEET, { projectName: "Showcase" }).findings).toEqual([]);
  });
});
