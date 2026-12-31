// SPDX-License-Identifier: Apache-2.0
import type { Command } from "@permitzip/bim-kernel";
import { CONSTRUCTABILITY_SHEET_ID } from "@permitzip/bim-pack-architecture";
import { WALL_HEAD_GAP_GROUP } from "./showcase-wall-head-gap";

/**
 * Sheet G-955: the details that often become RFIs, as a live block. The
 * constructability rule set runs over the whole Showcase on every read and
 * the block prints its findings by level and category, the first findings,
 * each rule's state and what it could not judge. Nothing on the sheet is
 * written at seed time: edit the model and the sheet redraws. The plan shows
 * the A-202 partition heads, where three of the wall top gaps are.
 */

export const CONSTRUCTABILITY_SHEET = "sheet-g955-constructability";
export const CONSTRUCTABILITY_BLOCK = "calc-g955-constructability";
export const CONSTRUCTABILITY_PLAN = "view-g955-partition-heads";

const FT = 304.8;
// The A-202 bay (showcase-wall-head-gap.ts).
const X0 = 500_000;
const Y0 = 460_000;
const at = (xFt: number, yFt: number) => ({ x: Math.round(X0 + xFt * FT), y: Math.round(Y0 + yFt * FT) });

export function showcaseConstructabilitySheet(): readonly Command[] {
  return [
    {
      type: "create_view", viewId: CONSTRUCTABILITY_PLAN, name: "Constructability: partition heads", viewType: "floor_plan",
      crop: { min: at(-4, -4), max: at(40, 16) },
      props: { level: "Level 1", scale: 96, discipline: "architecture", groupDisplay: { [WALL_HEAD_GAP_GROUP]: "show" } },
    },
    { type: "create_sheet", sheetId: CONSTRUCTABILITY_SHEET, number: "G-955", name: "CONSTRUCTABILITY REVIEW", discipline: "general", group: "General", sortOrder: 955, titleBlock: "ansi_b_mutinybim" },
    { type: "place_viewport", viewportId: "vp-g955-plan", sheetId: CONSTRUCTABILITY_SHEET, viewId: CONSTRUCTABILITY_PLAN, center: { x: 100, y: 205 } },
    {
      type: "add_field_block", itemId: CONSTRUCTABILITY_BLOCK, sheetId: CONSTRUCTABILITY_SHEET, at: { x: 180, y: 14 }, textSize: 1.25,
      block: { graphics: { cellPaddingMm: 0.55 }, template: "Constructability review", title: "DETAILS THAT OFTEN BECOME RFIS (LIVE)", calc: { template: CONSTRUCTABILITY_SHEET_ID, options: { rows: 5 } } },
    },
    {
      type: "create_text_note", itemId: "note-g955-constructability", ownerId: CONSTRUCTABILITY_SHEET, at: { x: 19, y: 20 }, width: 150, textSize: 2.4,
      paragraphs: [
        { runs: [{ text: "SHOWCASE: CONSTRUCTABILITY REVIEW", bold: true }] },
        { runs: [{ text: "The constructability rule set runs over the whole model each time this sheet is drawn: wall tops short of the structure, ceilings through the roof, slab openings, service clearances, blocked doors, unsupported equipment and open duct and pipe ends." }] },
        { runs: [{ text: "Each finding is counted once, under its rule's category and its level. The block also lists the rules that did not run and what they could not judge, so a zero is never read as a pass." }] },
        { runs: [{ text: "READ IT ON THE SHEET", bold: true }] },
        { runs: [{ text: "Right: the live counts and the first findings. Below: the A-202 partition heads, where P-1 stops short of the slab and P-3 short of the roof." }] },
        { runs: [{ text: "Run it: checks.constructability(ctx, { levels: [\"Level 1\"] }) gives the same review; documents.addQuestion raises an RFI on a finding. The constructability-review example runs both." }] },
        { runs: [{ text: "Coordination and buildability findings, not a code check." }] },
      ],
    },
  ];
}
