// SPDX-License-Identifier: Apache-2.0
import { builtinFormTemplate, type Command } from "@permitzip/bim-kernel";

export const METRICS_PACKAGE_SHOWCASE_SHEET = "sheet-g997-metrics-package";
export const METRICS_PACKAGE_SHOWCASE_VIEW = "view-g997-metrics-package";

/**
 * G-997 prints the starter metric set (#2298) read from the model each time
 * it prints: slab plan area, rooms, open and all questions, and the site's
 * energy use intensity, which Showcase has no saved run for, so it reads NOT
 * AVAILABLE with the reason. The footer gives the values digest. The
 * metrics-package example computes a set with its digests and writes the
 * JSON file.
 */
export function showcaseMetricsPackageSheet(): Command[] {
  const kind = "architecture.metrics_package";
  const SHEET = METRICS_PACKAGE_SHOWCASE_SHEET;
  return [
    {
      type: "create_view", viewId: METRICS_PACKAGE_SHOWCASE_VIEW, name: "Metrics package (starter set)", viewType: "schedule",
      props: { discipline: "architecture", formSchedule: { kind, template: builtinFormTemplate(kind), textSizeMm: 1.8 } },
    },
    { type: "create_sheet", sheetId: SHEET, number: "G-997", name: "METRICS PACKAGE", discipline: "general", group: "General", sortOrder: 997, titleBlock: "ansi_b_mutinybim" },
    {
      type: "create_text_note", itemId: "note-g997-metrics-package", ownerId: SHEET, at: { x: 19, y: 21 }, width: 320, textSize: 2.5,
      paragraphs: [
        { runs: [{ text: "AGREED METRICS, EACH WITH ITS SOURCE AND A DIGEST.", bold: true }] },
        { runs: [{ text: "A metric set is data the parties agree: each metric names a read of the model and its options. Each row is read from the model now. A value the model can't give says why and is never filled in: Showcase has no saved energy run, so the site EUI reads NOT AVAILABLE. Two parties computing the same set on the same saved revision get the same digest. The metrics-package example writes the package with documents.exportModel(ctx, { format: \"metrics-json\", metrics })." }] },
      ],
    },
    { type: "place_viewport", viewportId: "vp-g997-metrics-package", sheetId: SHEET, viewId: METRICS_PACKAGE_SHOWCASE_VIEW, center: { x: 210, y: 140 }, title: "none" },
  ];
}
