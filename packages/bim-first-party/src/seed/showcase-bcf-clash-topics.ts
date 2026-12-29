// SPDX-License-Identifier: Apache-2.0
import type { Command } from "@permitzip/bim-kernel";
import { BCF_CLASH_TOPICS_SHEET_ID } from "@permitzip/bim-pack-architecture";

/**
 * Sheet G-984 (#2273): the hard clashes on Level 2 as the BCF 3.0 topics the
 * `bcf` export writes for them, one live block: topic GUID, title, type and
 * priority, and each element's IFC GlobalId. The coordination pass runs on
 * every read, so clearing a clash changes the sheet. The clash-findings-bcf
 * example writes the same topics as a file with a camera on each clash.
 */

export const BCF_CLASH_TOPICS_SHEET = "sheet-g984-bcf-clash-topics";
export const BCF_CLASH_TOPICS_BLOCK = "calc-g984-bcf-clash-topics";
/** The findings the sheet lists, as checks.clashes and the example read them. */
export const BCF_CLASH_TOPICS_GROUP = { rule: "clash-hard", level: "Level 2", limit: 5 } as const;

export function showcaseBcfClashTopicsSheet(): readonly Command[] {
  return [
    { type: "create_sheet", sheetId: BCF_CLASH_TOPICS_SHEET, number: "G-984", name: "CLASHES AS BCF 3.0 TOPICS", discipline: "general", group: "General", sortOrder: 984, titleBlock: "ansi_b_mutinybim" },
    {
      type: "add_field_block", itemId: BCF_CLASH_TOPICS_BLOCK, sheetId: BCF_CLASH_TOPICS_SHEET, at: { x: 150, y: 18 }, textSize: 1.4,
      block: { template: "BCF clash topics", title: "HARD CLASHES ON LEVEL 2 AS BCF TOPICS (LIVE)", calc: { template: BCF_CLASH_TOPICS_SHEET_ID, options: { ...BCF_CLASH_TOPICS_GROUP, projectId: "local" } } },
    },
    {
      type: "create_text_note", itemId: "note-g984-bcf-clash-topics", ownerId: BCF_CLASH_TOPICS_SHEET, at: { x: 19, y: 20 }, width: 120, textSize: 2.4,
      paragraphs: [
        { runs: [{ text: "CLASHES AS BCF 3.0 TOPICS FOR A COORDINATION TOOL", bold: true }] },
        { runs: [{ text: "Right: the first hard clashes on Level 2, read from the coordination check each time this sheet is drawn, as the topics a BCF file carries. Clear a clash and its row goes." }] },
        { runs: [{ text: "Each topic is titled with the finding, typed Clash, its severity is the priority and its rule a label. Its elements are selected by the IFC GlobalIds the IFC export gives them. A linked-model element keeps its own file's GlobalId." }] },
        { runs: [{ text: "This example uses project id local. For another project, set the block’s projectId to the same id used by the IFC and BCF exports." }] },
        { runs: [{ text: "WRITE THE FILE", bold: true }] },
        { runs: [{ text: "documents.exportModel(ctx, { format: \"bcf\", findings: checks.clashes(ctx, { onlyRules: [\"clash-hard\"], level: \"Level 2\", maxFindings: 5 }) }). The clash-findings-bcf example does this. Each topic's viewpoint looks from the south-east at a 3 m box around the clash point." }] },
      ],
    },
  ];
}
