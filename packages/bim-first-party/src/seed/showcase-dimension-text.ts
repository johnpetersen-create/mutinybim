// SPDX-License-Identifier: Apache-2.0
import type { Command } from "@permitzip/bim-kernel";
import { FOUNDATION_ANCHORS_GROUP } from "./showcase-foundation-anchors";

/**
 * S-534: dimension text that stays readable, on the columns, footings and grid lines of S-520.
 *
 * - The plan has the same overall dimension three ways: its text on grid X2, where it prints by itself; moved along
 *   the line, clear of the grid; and left in the middle with an opaque background that breaks the grid behind it.
 * - The detail shows one footing. Its dimensions follow grid X1, whose ends are far outside the crop, and their
 *   extension lines start at the detail's edge.
 */

const FT = 304.8;
// S-520's own origin.
const at = (x: number, y: number) => ({ x: 390_000 + x * FT, y: 430_000 + y * FT });

export const DIMENSION_TEXT_SHEET = "sheet-s534";
export const DIMENSION_TEXT_PLAN = "view-s534-plan";
export const DIMENSION_TEXT_DETAIL = "view-s534-detail";

export function showcaseDimensionText(): readonly Command[] {
  const props = { level: "Level 1", discipline: "structure", groupDisplay: { [FOUNDATION_ANCHORS_GROUP]: "show" as const } };
  type Dim = Extract<Command, { type: "add_drawing_item" }>["dim"];
  const dim = (itemId: string, ownerId: string, points: { x: number; y: number }[], spec: NonNullable<Dim>): Command => ({ type: "add_drawing_item", itemId, ownerId, shape: "dimension", points, dim: spec });
  const overall = (itemId: string, offsetMm: number, more: Partial<NonNullable<Dim>> = {}): Command =>
    dim(itemId, DIMENSION_TEXT_PLAN, [at(0, 12), at(48, 12)], { kind: "linear", direction: "horizontal", refs: [{ elementId: "x-g1", anchor: "mid" }, { elementId: "x-g3", anchor: "mid" }], offsetMm, ...more });
  return [
    { type: "create_view", viewId: DIMENSION_TEXT_PLAN, name: "Overall dimension text", viewType: "floor_plan", crop: { min: at(-10, -10), max: at(58, 34) }, props: { ...props, scale: 48 } },
    overall("s534-overall", -24),
    overall("s534-overall-moved", 0, { textMoves: [{ along: 14 }] }),
    overall("s534-overall-masked", 24, { mask: true }),
    { type: "create_view", viewId: DIMENSION_TEXT_DETAIL, name: "Footing X-F1", viewType: "floor_plan", crop: { min: at(-5, -3.5), max: at(2.5, 3.5) }, props: { ...props, scale: 12 } },
    dim("s534-edge-to-grid", DIMENSION_TEXT_DETAIL, [at(-4, 0), at(0, 32)], { kind: "linear", direction: "horizontal", refs: [{ elementId: "x-f1", anchor: "edge_minx" }, { elementId: "x-g1", anchor: "end" }], offsetMm: -76 }),
    dim("s534-face-to-grid", DIMENSION_TEXT_DETAIL, [at(-1.5, 2.5), at(56, 0)], { kind: "linear", direction: "vertical", refs: [{ elementId: "x-f1", anchor: "edge_maxy" }, { elementId: "x-gA", anchor: "end" }], offsetMm: -92 }),
    { type: "create_sheet", sheetId: DIMENSION_TEXT_SHEET, number: "S-534", name: "DIMENSION TEXT AND CROPPED DETAILS", discipline: "structure", group: "Structural", sortOrder: 534 },
    { type: "place_viewport", viewportId: "vp-s534-plan", sheetId: DIMENSION_TEXT_SHEET, viewId: DIMENSION_TEXT_PLAN, center: { x: 285, y: 215 }, titleOffsetMm: { x: 0, y: 26 }, scale: 48 },
    { type: "place_viewport", viewportId: "vp-s534-detail", sheetId: DIMENSION_TEXT_SHEET, viewId: DIMENSION_TEXT_DETAIL, center: { x: 660, y: 215 }, titleOffsetMm: { x: 0, y: 40 }, scale: 12 },
    {
      type: "create_text_note", itemId: "note-s534", ownerId: DIMENSION_TEXT_SHEET, at: { x: 40, y: 450 }, width: 480, textSize: 2.3,
      paragraphs: [
        { runs: [{ text: "DIMENSION TEXT", bold: true }] },
        { runs: [{ text: "1. THE THREE OVERALL DIMENSIONS MEASURE THE SAME GRIDS. THE FIRST PRINTS ITS TEXT IN THE MIDDLE, ON GRID X2. THE SECOND HAS ITS TEXT MOVED ALONG THE LINE. THE THIRD HAS AN OPAQUE BACKGROUND, SO THE GRID BREAKS BEHIND IT." }] },
        { runs: [{ text: "2. THE FOOTING DETAIL'S DIMENSIONS FOLLOW GRIDS X1 AND XA, WHOSE ENDS ARE OUTSIDE THE DETAIL. THEIR EXTENSION LINES START AT THE DETAIL'S EDGE." }] },
      ],
    },
  ];
}
