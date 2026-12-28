// SPDX-License-Identifier: Apache-2.0
import type { Command } from "@permitzip/bim-kernel";
import { GROUPED_FINDINGS_SHEET_ID } from "@permitzip/bim-pack-architecture";

/**
 * Sheet G-957 (#2351): the coordination findings of the whole Showcase grouped
 * by rule and level, and under the groups the first page of one group's
 * findings (hard clashes on Level 2, five to a page) with the line that says
 * how many more remain. One live block: the lint pass runs on every read, so
 * an edit that adds or clears a clash changes the counts and the page. The
 * same rows come from `checks.groupedClashReport` with `page`, and its `next`
 * reads the page after; the grouped-clash-pages example reads two pages.
 */

export const GROUPED_FINDINGS_SHEET = "sheet-g957-grouped-findings";
export const GROUPED_FINDINGS_BLOCK = "calc-g957-grouped-findings";
/** The group the sheet pages through, as `groups` names it, and its page size. */
export const GROUPED_FINDINGS_PAGE = { rule: "clash-hard", level: "Level 2", limit: 5 } as const;

export function showcaseGroupedFindingsSheet(): readonly Command[] {
  return [
    { type: "create_sheet", sheetId: GROUPED_FINDINGS_SHEET, number: "G-957", name: "CLASH PAGES", discipline: "general", group: "General", sortOrder: 957, titleBlock: "ansi_b_mutinybim" },
    {
      type: "add_field_block", itemId: GROUPED_FINDINGS_BLOCK, sheetId: GROUPED_FINDINGS_SHEET, at: { x: 180, y: 18 }, textSize: 1.4,
      block: { template: "Grouped coordination findings", title: "GROUPED FINDINGS AND ONE PAGE (LIVE)", calc: { template: GROUPED_FINDINGS_SHEET_ID, options: { ...GROUPED_FINDINGS_PAGE } } },
    },
    {
      type: "create_text_note", itemId: "note-g957-grouped-findings", ownerId: GROUPED_FINDINGS_SHEET, at: { x: 19, y: 20 }, width: 150, textSize: 2.4,
      paragraphs: [
        { runs: [{ text: "SHOWCASE: GROUPED FINDINGS, A PAGE AT A TIME", bold: true }] },
        { runs: [{ text: "The coordination rule set runs over the whole model each time this sheet is drawn. Right: one line per rule and level with its count, then the first page of one group, hard clashes on Level 2, five to a page, and how many more remain." }] },
        { runs: [{ text: "The order is the same on every read: worst first, then by finding id. Add or clear a clash and the counts and the page change; undo and the sheet prints as before." }] },
        { runs: [{ text: "READ THE NEXT PAGE", bold: true }] },
        { runs: [{ text: "checks.groupedClashReport(ctx, { page: { group: { rule: \"clash-hard\", level: \"Level 2\" }, limit: 5 } }) gives the same page. Pass its page.next back as page.after for the one after it. A cursor from an older revision is refused as stale, not read as a shifted page." }] },
        { runs: [{ text: "The grouped-clash-pages example reads the grouped table and two pages of one rule. Linked models are not checked." }] },
      ],
    },
  ];
}
