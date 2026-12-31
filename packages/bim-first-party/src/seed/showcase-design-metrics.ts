// SPDX-License-Identifier: Apache-2.0
import { builtinFormTemplate, type Command } from "@permitzip/bim-kernel";

export const DESIGN_METRICS_SHOWCASE_SHEET = "sheet-g012-design-metrics";
export const DESIGN_METRICS_SHOWCASE_VIEW = "view-g012-design-metrics";

/**
 * G-012 prints the campus's live design metrics (#2295): gross floor area by
 * use and by level, the floors left out and why, and element counts, read
 * from the model each time it prints. The same read feeds the editor's
 * metrics strip and `documents.designMetrics`. Cost is never on the sheet:
 * cost assumptions stay in the reader's session.
 */
export function showcaseDesignMetricsSheet(): Command[] {
  const kind = "architecture.design_metrics";
  const SHEET = DESIGN_METRICS_SHOWCASE_SHEET;
  return [
    {
      type: "create_view", viewId: DESIGN_METRICS_SHOWCASE_VIEW, name: "Design metrics", viewType: "schedule",
      props: { discipline: "architecture", formSchedule: { kind, template: builtinFormTemplate(kind), textSizeMm: 1.8 } },
    },
    { type: "create_sheet", sheetId: SHEET, number: "G-012", name: "DESIGN METRICS", discipline: "general", group: "General", sortOrder: 12, titleBlock: "ansi_b_mutinybim" },
    {
      type: "create_text_note", itemId: "note-g012-design-metrics", ownerId: SHEET, at: { x: 19, y: 21 }, width: 320, textSize: 2.5,
      paragraphs: [
        { runs: [{ text: "LIVE DESIGN METRICS: AREA BY USE AND LEVEL, AND COUNTS.", bold: true }] },
        { runs: [{ text: "Read from the model each time it prints. In the editor, open Metrics at the foot of the 3D view: the strip shows the same figures and moves as you edit. A floor with no use counts in the total and by level, not by use; a floor with no area is named, never counted as zero. A floor that was there before the job counts in the area and is listed as existing: rates per area and embodied carbon leave it out. Cost is not printed here: bind your own rates or a price list in the strip or with documents.designMetrics; it stays in your session. The design-metrics example edits a floor and prints the change." }] },
      ],
    },
    { type: "place_viewport", viewportId: "vp-g012-design-metrics", sheetId: SHEET, viewId: DESIGN_METRICS_SHOWCASE_VIEW, center: { x: 210, y: 150 }, title: "none" },
  ];
}
