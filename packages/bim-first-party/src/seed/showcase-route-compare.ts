// SPDX-License-Identifier: Apache-2.0
import type { Command, ModelState } from "@permitzip/bim-kernel";
import { showcaseTable } from "./showcase-table";

/**
 * M-155: four busway routes past one wall, compared by `routes.comparePreview`,
 * and the one it ranks first drawn. The sheet's test asks the kit again in
 * this model and holds the drawn busway and the table to its answer.
 * Synthetic, far outside the campus and hidden in every other view. Mirrors
 * the route-options-compare example.
 */
const X0 = 580_000;
const Y0 = 240_000;
const at = (dx: number, dy: number) => ({ x: X0 + dx, y: Y0 + dy });

export const ROUTE_COMPARE_GROUP = "group-m155-route-compare";
export const ROUTE_COMPARE_SHEET = "sheet-m155";
export const ROUTE_COMPARE_TABLE = "note-m155-choices";
export const ROUTE_COMPARE_NOTE = "note-m155-basis";
export const ROUTE_COMPARE_WALL = "m155-wall";
export const ROUTE_COMPARE_RUN = "m155-busway";
const PLAN = "view-m155-plan";

const detour = (dy: number) => [at(1000, 0), at(1000, dy), at(5000, dy), at(5000, 0)];

/** What was asked, for the sheet's test to ask again. */
export const ROUTE_COMPARE_ASK = {
  system: { id: "sys-m155-busway", kind: "electrical.busway_path", name: "Busway (M-155 demo)" },
  size: { shape: "rect", width: 200, height: 120 }, elevationMm: 2800, clearanceMm: 300,
  start: at(0, 0), end: at(6000, 0),
  choices: [
    { id: "direct", via: [] },
    { id: "shallow", via: detour(1700) },
    { id: "north", via: detour(2500) },
    { id: "diagonal", via: [at(1500, 0), at(3000, 2500), at(4500, 0)] },
  ],
} as const;

/** The rows as printed: what the kit answers in this model. */
export const ROUTE_COMPARE_ROWS = [
  { choice: "direct", result: "Blocked: runs into the wall", length: "6.00", straight: "6.00", fittings: "0" },
  { choice: "shallow", result: "Too close: 100 mm from the wall", length: "9.40", straight: "8.60", fittings: "4" },
  { choice: "north", result: "Clear, ranked 1, drawn here", length: "11.00", straight: "10.20", fittings: "4" },
  { choice: "diagonal", result: "Refused: the busway bend is 90° only", length: "-", straight: "-", fittings: "-" },
] as const;

export function showcaseRouteCompare(): readonly Command[] {
  const { system, size, elevationMm, start, end, choices } = ROUTE_COMPARE_ASK;
  const north = choices[2];
  return [
    {
      type: "create_element", elementId: ROUTE_COMPARE_WALL, kind: "wall", levelId: "L1", size: { thicknessMm: 200, heightMm: 3600 },
      placement: { kind: "line", start: at(3000, -1500), end: at(3000, 1500) },
    },
    { type: "route_run", idPrefix: ROUTE_COMPARE_RUN, levelId: "L1", domain: "profile", size, system, elevationMm, points: [start, ...north.via, end] },
  ];
}

/** The group, plan, sheet, table and note. Run after `showcaseRouteCompare`. */
export function showcaseRouteCompareSheet(model: ModelState): readonly Command[] {
  const ids = Object.values(model.elements).filter((el) => el.id.startsWith("m155-")).map((el) => el.id);
  const lines = [
    "EACH CHOICE WAS BUILT ON A COPY WITH THE SAME ENDS, HEIGHT, SYSTEM AND 200 X 120 MM SECTION, THEN MEASURED AGAINST THE WALL.",
    "CLEAR CHOICES RANK BY LENGTH ALONG THE CENTRELINE, THEN FITTING COUNT. A TIE HAS NO WINNER. THE 300 MM CLEARANCE IS AN EXAMPLE INPUT.",
    "ONLY THE WALL NAMED WAS MEASURED. A PERSON PICKS THE ROUTE.",
    "SUPPORTS, BUSWAY RATINGS, STOCK LENGTHS AND CODE RULES ARE NOT CHECKED.",
  ];
  return [
    { type: "create_group", groupId: ROUTE_COMPARE_GROUP, name: "M-155 Route options", description: "A busway taken past a wall. Shown only on M-155.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", ids, groupId: ROUTE_COMPARE_GROUP },
    {
      type: "create_view", viewId: PLAN, name: "Busway past a wall", viewType: "floor_plan", crop: { min: at(-600, -2000), max: at(6600, 3200) },
      props: { level: "Level 1", discipline: "electrical", scale: 25, showLineCodes: false, groupDisplay: { [ROUTE_COMPARE_GROUP]: "show" } },
    },
    { type: "create_sheet", sheetId: ROUTE_COMPARE_SHEET, number: "M-155", name: "ROUTE OPTIONS COMPARED", discipline: "mechanical", group: "Mechanical", sortOrder: 455 },
    { type: "place_viewport", viewportId: "vp-m155-plan", sheetId: ROUTE_COMPARE_SHEET, viewId: PLAN, center: { x: 402, y: 330 } },
    showcaseTable(ROUTE_COMPARE_SHEET, ROUTE_COMPARE_TABLE, 5, 45, 45, 520, "200 X 120 MM BUSWAY PAST A WALL, 300 MM CLEAR", [
      "Choice | Result | Length (m) | Straight (m) | Fittings",
      ...ROUTE_COMPARE_ROWS.map((r) => `${r.choice} | ${r.result} | ${r.length} | ${r.straight} | ${r.fittings}`),
    ]),
    {
      type: "create_text_note", itemId: ROUTE_COMPARE_NOTE, ownerId: ROUTE_COMPARE_SHEET, at: { x: 45, y: 125 }, width: 520, textSize: 3.2,
      paragraphs: [{ runs: [{ text: "BASIS AND LIMITS", bold: true }] }, ...lines.map((text, i) => ({ runs: [{ text: `${i + 1}. ${text}` }] }))],
    },
  ];
}
