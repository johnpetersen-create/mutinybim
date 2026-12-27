// SPDX-License-Identifier: Apache-2.0
import type { Command } from "@permitzip/bim-kernel";
import { RISER_CAP_SHEET } from "./showcase-duct-riser-cap";

const FT = 304.8;

export const TURNED_PLAN = "view-m206-turned-plan";
export const TURNED_PLAN_DEG = -30;

/**
 * M-206, plan 3: the Level 1 HVAC around the stair, turned 30 degrees on the
 * page. Every word prints upright, and the room names, sizes and marks keep
 * clear of each other as they do on the same plan drawn square.
 */
export const showcaseTurnedPlan = (): readonly Command[] => [
  {
    type: "create_view",
    viewId: TURNED_PLAN,
    name: "Level 1 HVAC, turned 30 degrees",
    viewType: "floor_plan",
    crop: { min: { x: 20 * FT, y: 0 }, max: { x: 45 * FT, y: 20 * FT } },
    props: { level: "Level 1", scale: 48, viewTemplateId: "vt-mech-hvac", hiddenCategories: ["grids"], orientation: "working_angle", workingAngleDeg: TURNED_PLAN_DEG },
  },
  { type: "create_text_note", itemId: "note-m206-on-the-plan", ownerId: TURNED_PLAN, at: { x: 27 * FT, y: 5 * FT }, width: 40, paragraphs: [{ runs: [{ text: "A NOTE ON A TURNED PLAN" }] }] },
  { type: "place_viewport", viewportId: "vp-m206-turned-plan", sheetId: RISER_CAP_SHEET, viewId: TURNED_PLAN, center: { x: 675, y: 270 }, scale: 48 },
  {
    type: "create_text_note",
    itemId: "note-m206-turned-plan",
    ownerId: RISER_CAP_SHEET,
    at: { x: 565, y: 425 },
    width: 220,
    paragraphs: [
      { runs: [{ text: "A PLAN TURNED ON THE PAGE", bold: true }] },
      { runs: [{ text: "The plan is turned 30 degrees and its words stay upright. Each name, number, size and mark is placed by the room it takes up on the page, so they keep clear of each other as on the square plan. A note placed on the plan prints there too." }] },
    ],
  },
];
