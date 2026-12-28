// SPDX-License-Identifier: Apache-2.0
import type { Command } from "@permitzip/bim-kernel";

export const ELECTRICAL_RISER_FIT_SHEET = "sheet-e206";
/** The service from MDP with every load it feeds, fitted to the width asked. */
export const ELECTRICAL_RISER_FIT_VIEW = "view-e206-riser";
/** The widest the riser may draw, mm. */
export const ELECTRICAL_RISER_FIT_WIDTH_MM = 420;

/**
 * E-206: the building's own service drawn by level as a live electrical riser
 * that is no wider than asked. Its loads print inside their boxes, each
 * breaker beside its own line, and a line that wraps ends on a letter.
 */
export function showcaseElectricalRiserFit(): readonly Command[] {
  return [
    {
      type: "create_view",
      viewId: ELECTRICAL_RISER_FIT_VIEW,
      name: "MDP service riser, fitted",
      viewType: "detail",
      props: { discipline: "electrical", diagram: { kind: "electrical_riser", hints: { roots: ["mdp"], showLoads: true, maxWidthMm: ELECTRICAL_RISER_FIT_WIDTH_MM } } },
    },
    { type: "create_sheet", sheetId: ELECTRICAL_RISER_FIT_SHEET, number: "E-206", name: "ELECTRICAL RISER FITTED TO ITS SHEET", discipline: "electrical", group: "Electrical", sortOrder: 509 },
    { type: "place_viewport", viewportId: "vp-e206-riser", sheetId: ELECTRICAL_RISER_FIT_SHEET, viewId: ELECTRICAL_RISER_FIT_VIEW, center: { x: 260, y: 185 } },
    {
      type: "create_text_note",
      itemId: "note-e206-riser",
      ownerId: ELECTRICAL_RISER_FIT_SHEET,
      at: { x: 500, y: 60 },
      width: 210,
      paragraphs: [
        { runs: [{ text: "SHOWCASE: AN ELECTRICAL RISER THAT FITS ITS SHEET", bold: true }] },
        { runs: [{ text: `The service from MDP by level, with every load it feeds, no wider than ${ELECTRICAL_RISER_FIT_WIDTH_MM} mm. Each box is as tall as the name in it. Each breaker prints beside its own line.` }] },
        { runs: [{ text: "Where the riser wraps, a line ends on a letter. Find the same letter on the row below, beside the name of the panel it comes from." }] },
        { runs: [{ text: `Script: documents.diagram(ctx, { kind: "electrical_riser", maxWidthMm: ${ELECTRICAL_RISER_FIT_WIDTH_MM}, hints: { showLoads: true, roots: ["<service id>"] } }). Add minLoadRatingA to draw only the larger loads. See electrical-riser-fit.` }] },
      ],
    },
  ];
}
