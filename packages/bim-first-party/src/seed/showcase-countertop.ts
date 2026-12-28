// SPDX-License-Identifier: Apache-2.0
import type { Command } from "@permitzip/bim-kernel";
import { COUNTERTOP_KIND, COUNTERTOP_SHEET_ID } from "@permitzip/bim-pack-architecture";

export const COUNTERTOP_SHOWCASE_SHEET = "sheet-a1143";
/** A kitchen corner, set away from the campus: a sink top, and an island whose cooktop isn't placed yet. */
export const COUNTERTOPS = ["a1143-ct1", "a1143-ct2"] as const;
const PLAN = "view-a1143-plan";
/** 1,100 ft east and 2,200 ft south of the campus corner. */
const at = (xMm: number, yMm: number) => ({ x: 335_280 + xMm, y: -670_560 + yMm });
const box = (x: number, y: number, w: number, d: number) => [at(x, y), at(x + w, y), at(x + w, y + d), at(x, y + d)];
const piece = (elementId: string, category: "casework" | "furniture", typeName: string, x: number, y: number, widthMm: number, depthMm: number, heightMm: number, offsetMm = 0): Command => ({
  type: "create_element", kind: "component", elementId, levelId: "L1", category, label: typeName, size: { widthMm, depthMm, heightMm },
  placement: { kind: "point", position: at(x, y), rotationDeg: 0 }, ...(offsetMm ? { baseOffsetMm: offsetMm } : {}),
});
const top = (elementId: string, mark: string, outline: ReturnType<typeof box>, hole: ReturnType<typeof box>, material: string): Command => ({
  type: "create_element", kind: COUNTERTOP_KIND, elementId, levelId: "L1", size: { thicknessMm: 30 }, placement: { kind: "area", outline, holes: [hole] },
  values: { "architecture.base_offset_mm": 860, "material.id": material, mark },
});
/** The limits are examples, and the sheet says so. */
export const COUNTERTOP_LIMITS = { maxReachMm: 250, minStripMm: 75 };

export function showcaseCountertops(): readonly Command[] {
  return [
    ...[0, 1, 2, 3].map((i) => piece(`a1143-base-${i + 1}`, "casework", "Base cabinet", 300 + 600 * i, 2700, 600, 600, 860)),
    piece("a1143-return", "casework", "Base cabinet", 300, 1950, 600, 900, 860),
    ...[0, 1].map((i) => piece(`a1143-island-${i + 1}`, "casework", "Island cabinet", 1950 + 900 * i, 600, 900, 600, 860)),
    // An L: along the back wall and down the return, 25 mm past the fronts.
    top(COUNTERTOPS[0], "CT-1", [at(0, 1475), at(625, 1475), at(625, 2375), at(2425, 2375), at(2425, 3000), at(0, 3000)], box(1140, 2470, 720, 420), "architecture.quartz_counter"),
    piece("a1143-sink", "furniture", "Sink", 1500, 2680, 700, 400, 200, 688),
    // The island reaches 300 mm past its cabinets for seating.
    top(COUNTERTOPS[1], "CT-2", box(1475, 0, 1850, 925), box(2110, 380, 580, 440), "architecture.marble_carrara"),
    {
      type: "create_view", viewId: PLAN, name: "Countertop plan", viewType: "floor_plan", crop: { min: at(-500, -500), max: at(3800, 3500) },
      props: { level: "Level 1", discipline: "architecture", scale: 32, detailLevel: "fine", hiddenCategories: ["grids"], componentFootprints: { casework: true, furniture: true } },
    },
    { type: "create_sheet", sheetId: COUNTERTOP_SHOWCASE_SHEET, number: "A-1143", name: "COUNTERTOPS", discipline: "architecture", group: "Architectural", sortOrder: 1143, titleBlock: "ansi_b_mutinybim" },
    { type: "place_viewport", viewportId: "vp-a1143-plan", sheetId: COUNTERTOP_SHOWCASE_SHEET, viewId: PLAN, center: { x: 95, y: 85 }, scale: 32 },
    {
      type: "create_text_note", itemId: "note-a1143", ownerId: COUNTERTOP_SHOWCASE_SHEET, at: { x: 22, y: 175 }, width: 145, textSize: 2.2,
      paragraphs: [
        { runs: [{ text: "COUNTERTOPS, WITH WHAT HOLDS THEM AND WHAT SITS IN THEM", bold: true }] },
        { runs: [{ text: "The table reads the cabinets, tops and fixtures each time this sheet draws. Move a cabinet or place the cooktop and it changes." }] },
        { runs: [{ text: "CT-2 is left with two things to find: it reaches past its cabinets for seating, and its cooktop isn't placed." }] },
        { runs: [{ text: "The longest reach and narrowest strip are examples. Use your fabricator's. Nothing here checks a top's strength." }] },
        { runs: [{ text: "Run the example countertop, or call building.countertop(ctx, spec)." }] },
      ],
    },
    {
      type: "add_field_block", itemId: "calc-a1143", sheetId: COUNTERTOP_SHOWCASE_SHEET, at: { x: 182, y: 20 }, textSize: 1.8,
      block: { template: "Countertops", title: "COUNTERTOPS (LIVE)", calc: { template: COUNTERTOP_SHEET_ID, options: { ids: COUNTERTOPS.join(", "), ...COUNTERTOP_LIMITS } } },
    },
  ];
}
