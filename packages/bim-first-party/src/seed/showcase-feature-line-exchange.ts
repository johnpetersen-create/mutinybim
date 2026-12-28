// SPDX-License-Identifier: Apache-2.0
import type { Command } from "@permitzip/bim-kernel";
import { FEATURE_LINE_EXCHANGE_SHEET_ID } from "@permitzip/bim-pack-civil";

/**
 * C-112: the C-101 grading feature lines as an IFC file states them. The table is a live calculation block
 * (`civil.feature_line_exchange`): each time the sheet draws or prints it reads the same face the IFC export writes
 * from, so each line's points, heights and 3D length are the ones in the file. Edit a line, delete it, or undo, and
 * the sheet follows: a line with no stated height at a point, or a named line that is gone, is listed with the reason
 * and no curve, as the export leaves it.
 */
export const FEATURE_LINE_EXCHANGE_SHEET = "sheet-c112";
export const FEATURE_LINE_EXCHANGE_BLOCK = "c112-exchange";
/** The C-101 grading lines: building pad, north curb, south swale and the ADA entry walk. */
export const FEATURE_LINE_EXCHANGE_LINES = ["fl-building-pad", "fl-north-curb", "fl-south-swale", "fl-ada-walk"] as const;

export function showcaseFeatureLineExchange(): readonly Command[] {
  const sheetId = FEATURE_LINE_EXCHANGE_SHEET;
  const note = (id: string, y: number, size: number, paragraphs: readonly { readonly text: string; readonly bold?: boolean }[]): Command => ({
    type: "create_text_note", itemId: "c112-" + id, ownerId: sheetId, at: { x: 45, y }, width: 700,
    textSize: size, paragraphs: paragraphs.map((p) => ({ runs: [{ text: p.text, bold: p.bold === true }] })),
  });
  return [
    { type: "create_sheet", sheetId, number: "C-112", name: "FEATURE LINES IN AN IFC FILE", discipline: "civil", group: "Civil", sortOrder: 62 },
    note("title", 42, 6, [{ text: "GRADING FEATURE LINES   /   What another program reads from the IFC file", bold: true }]),
    note("scope", 62, 3.5, [{ text: "The IFC export writes each C-101 grading line as a 3D polyline (IfcPolyline, Axis / Curve3D representation), placed in its storey, with every point at its stated height. A line with a point whose height is not stated keeps its name in the file with no placement or curve, and the export says which line and why." }]),
    {
      type: "add_field_block", itemId: FEATURE_LINE_EXCHANGE_BLOCK, sheetId, at: { x: 45, y: 90 }, textSize: 2.4,
      block: {
        template: "Feature lines in an IFC file", title: "C-101 GRADING LINES AS 3D CURVES (LIVE FROM THE MODEL)",
        calc: { template: FEATURE_LINE_EXCHANGE_SHEET_ID, options: { featureLineIds: FEATURE_LINE_EXCHANGE_LINES.join(",") } },
      },
    },
    note("replay", 470, 3.5, [{ text: "Heights are project elevations. The table is read again each time the sheet draws or prints. Run the feature-line-ifc-curves example (civil.featureLineExchange) to read the same curves from a script before exporting." }]),
  ];
}
