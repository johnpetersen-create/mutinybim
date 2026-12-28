// SPDX-License-Identifier: Apache-2.0
import { measuredRuns, type Command, type ModelState } from "@permitzip/bim-kernel";
import { reviewClearVision, type ClearVisionQuery } from "@permitzip/bim-pack-civil";

const FT = 304.8;

/** A made-up triangle at the campus's south-west lot corner. The sizes are sample inputs, not a rule. */
export const SHOWCASE_CLEAR_VISION: ClearVisionQuery = {
  corner: { xMm: -44 * FT, yMm: -36 * FT },
  ends: [{ xMm: -4 * FT, yMm: -36 * FT }, { xMm: -44 * FT, yMm: 4 * FT }],
  band: { bottomMm: 2.5 * FT, topMm: 8 * FT },
  above: { elevationMm: 0 },
  basis: "Sample triangle and band for the Showcase, not a rule",
};

/** C-104: what stands in a sample clear-vision triangle, read as `civil.clearVision` reads it. */
export function showcaseClearVisionNote(model: ModelState): Command {
  const review = reviewClearVision(model, SHOWCASE_CLEAR_VISION);
  if ("refused" in review) throw new Error(`Showcase: ${review.refused}`);
  const found = review.findings.map((f) => [
    { text: `${f.mark ?? f.id} ${f.status === "intrudes" ? "intrudes" : "may intrude"}, ` },
    ...measuredRuns`${f.inBandMm.bottom} to ${f.inBandMm.top} above grade.`,
  ]);
  const lines = [
    measuredRuns`Southwest lot corner, two ${40 * FT} legs, ${review.bandMm.bottom} to ${review.bandMm.top} above grade. Sample values, not a rule.`,
    ...(found.length > 0 ? found : [[{ text: "Nothing found in the band." }]]),
    [{ text: `${review.unassessed.length} not assessed. A tree is read as a cylinder of its stored height and spread. Script: civil.clearVision.` }],
  ];
  return {
    type: "create_text_note", itemId: "note-c104-clear-vision", ownerId: "sheet-c104", at: { x: 45, y: 500 }, width: 350, textSize: 3,
    paragraphs: [{ runs: [{ text: "CLEAR-VISION TRIANGLE", bold: true }] }, ...lines.map((runs) => ({ runs }))],
  };
}
