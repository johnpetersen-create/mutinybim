// SPDX-License-Identifier: Apache-2.0
import type { Command } from "@permitzip/bim-kernel";

/**
 * G-940: where the design is weakest. Three 20 x 20 ft rooms on Level 2,
 * far outside the campus: the plant room has two duct crossings and an open
 * question, the store an open question pinned to a point, the office
 * nothing. A third crossing stands on the level but in no room. One plan
 * shows the ducts and rooms; the other, of the same area, hatches each room by
 * findings per 1,000 sf (crosshatch for the densest, then diagonal, then dots,
 * so it prints black on white) and labels it with its counts. The note lists
 * the buckets as `checks.riskReport` gives them. There is no score: the reader
 * ranks.
 */
const FT = 304.8;
const IN = 25.4;
const X0 = 920_000;
const Y0 = -620_000;
const mm = (ft: number) => Math.round(ft * FT);
const at = (xFt: number, yFt: number) => ({ x: X0 + mm(xFt), y: Y0 + mm(yFt) });
const square = (x: number, y: number) => [at(x, y), at(x + 20, y), at(x + 20, y + 20), at(x, y + 20)];

export const RISK_REPORT_SHEET = "sheet-g940-design-risk";
export const RISK_REPORT_PLAN = "view-g940-risk-plan";
export const RISK_REPORT_MODEL_PLAN = "view-g940-model-plan";
export const RISK_REPORT_LEVEL = "L2";
export const RISK_REPORT_ROOMS = { plant: "g940-room-plant", store: "g940-room-store", office: "g940-room-office" } as const;
export const RISK_REPORT_QUESTIONS = { duct: "g940-q-duct", ceiling: "g940-q-ceiling" } as const;
const GROUP = "group-g940-design-risk";
const CROSSINGS = { a: { x: 5, y: 5 }, b: { x: 15, y: 15 }, c: { x: 30, y: 32 } } as const;
/** Half the length of each crossing duct, ft. */
const ARM = 3;
/** The crossing ducts are isolated runs: kept out of the building's air schematics. */
export const RISK_REPORT_SYSTEMS: readonly string[] = Object.keys(CROSSINGS).flatMap((k) => [`sys-g940-supply-${k}`, `sys-g940-return-${k}`]);
/** The supply duct of the plant room's first crossing: the open question is about it. */
export const RISK_REPORT_PLANT_DUCT = "g940-supply-a-s1";

/**
 * What the sheet hatches, per room: findings per 1,000 sf from the risk report
 * (plant 3 in 400 sf, store 1 in 400 sf, office none) and the hatch drawn:
 * crosshatch above two thirds of the densest, diagonal above one third, dots below.
 */
export const RISK_REPORT_SHADING = {
  [RISK_REPORT_ROOMS.plant]: { density: 7.5, hatch: "crosshatch" },
  [RISK_REPORT_ROOMS.store]: { density: 2.5, hatch: "dots" },
  [RISK_REPORT_ROOMS.office]: { density: 0, hatch: null },
} as const;

/** The rooms, the crossing ducts and the two open questions. */
export function showcaseRiskReport(): readonly Command[] {
  const size = { shape: "rect", width: Math.round(20 * IN), height: Math.round(12 * IN) } as const;
  const duct = (tag: string, which: "supply" | "return", from: { x: number; y: number }, to: { x: number; y: number }): Command => ({
    type: "route_run", idPrefix: `g940-${which}-${tag}`, levelId: RISK_REPORT_LEVEL, domain: "duct", size, elevationMm: mm(9),
    system: { id: `sys-g940-${which}-${tag}`, kind: which === "supply" ? "supply_air" : "return_air", name: `G-940 ${which} ${tag}` },
    points: [at(from.x, from.y), at(to.x, to.y)],
  });
  return [
    { type: "create_group", groupId: GROUP, name: "G-940 Design Risk", description: "Three rooms with duct crossings and open questions; shown only on G-940.", defaultVisibility: "hide" },
    {
      type: "add_architecture", levelId: RISK_REPORT_LEVEL, walls: [], openings: [], casework: [],
      rooms: [
        { roomId: RISK_REPORT_ROOMS.plant, number: "G940-1", name: "Plant", outline: square(0, 0) },
        { roomId: RISK_REPORT_ROOMS.store, number: "G940-2", name: "Store", outline: square(20, 0) },
        { roomId: RISK_REPORT_ROOMS.office, number: "G940-3", name: "Office", outline: square(40, 0) },
      ],
    },
    ...Object.entries(CROSSINGS).flatMap(([tag, c]) => [
      duct(tag, "supply", { x: c.x - ARM, y: c.y }, { x: c.x + ARM, y: c.y }),
      duct(tag, "return", { x: c.x, y: c.y - ARM }, { x: c.x, y: c.y + ARM }),
    ]),
    {
      type: "add_question",
      questions: [
        { questionId: RISK_REPORT_QUESTIONS.duct, number: "G940-Q1", text: "Can the supply duct drop 6 in. in the plant room?", askOf: "Mechanical", anchor: { elementIds: [RISK_REPORT_PLANT_DUCT] } },
        { questionId: RISK_REPORT_QUESTIONS.ceiling, number: "G940-Q2", text: "Is the store ceiling at 9 ft?", askOf: "Architect", anchor: { point: { levelId: RISK_REPORT_LEVEL, position: at(30, 10) } } },
      ],
    },
  ];
}

const ROOM_LABELS = {
  [RISK_REPORT_ROOMS.plant]: { x: 0, text: ["G940-1 PLANT", "2 CLASHES", "1 QUESTION", "7.5 / 1,000 SF"] },
  [RISK_REPORT_ROOMS.store]: { x: 20, text: ["G940-2 STORE", "1 QUESTION", "2.5 / 1,000 SF"] },
  [RISK_REPORT_ROOMS.office]: { x: 40, text: ["G940-3 OFFICE", "NOTHING OPEN"] },
} as const;

/** G-940's two plans (the model, and the density map with its hatches and labels), the note and the sheet. Run after `showcaseRiskReport`, with the ids it added. */
export function showcaseRiskReportSheet(ids: readonly string[]): readonly Command[] {
  const fills = Object.entries(RISK_REPORT_SHADING).flatMap(([room, s], i): Command[] => {
    if (s.hatch === null) return [];
    return [{ type: "add_drawing_item", itemId: `g940-fill-${i}`, ownerId: RISK_REPORT_PLAN, shape: "region", points: square(ROOM_LABELS[room as keyof typeof ROOM_LABELS].x, 0), fill: { pattern: s.hatch } }];
  });
  // Give each plan the same boundaries, including the room without a hatch.
  const boundaries = [RISK_REPORT_MODEL_PLAN, RISK_REPORT_PLAN].flatMap((ownerId) =>
    Object.values(ROOM_LABELS).map(({ x }, i): Command => ({
      type: "add_drawing_item", itemId: `${ownerId}-room-${i}`, ownerId, shape: "rect",
      points: [at(x, 0), at(x + 20, 20)],
    })));
  // Keep the counts below the hatches so the darkest room stays legible.
  const labels = Object.values(ROOM_LABELS).map((l, i): Command => ({
    type: "create_text_note", itemId: `g940-label-${i}`, ownerId: RISK_REPORT_PLAN, at: at(l.x + 1, -1), width: 38, textSize: 2.2,
    paragraphs: l.text.map((text, j) => ({ runs: [{ text, ...(j === 0 ? { bold: true } : {}) }] })),
  }));
  const plan = (viewId: string, name: string): Command => ({
    type: "create_view", viewId, name, viewType: "floor_plan",
    crop: { min: at(-4, -12), max: at(64, 40) },
    props: {
      level: "Level 2", discipline: "mechanical", scale: 144, showLineCodes: false, groupDisplay: { [GROUP]: "show" },
      hiddenCategories: viewId === RISK_REPORT_MODEL_PLAN ? ["run_labels"] : ["run_labels", "space_labels"],
    },
  });
  return [
    { type: "assign_elements_to_group", ids: [...ids], groupId: GROUP },
    plan(RISK_REPORT_MODEL_PLAN, "Design risk: what is there"),
    plan(RISK_REPORT_PLAN, "Design risk by room"),
    ...fills,
    ...boundaries,
    ...labels,
    { type: "create_sheet", sheetId: RISK_REPORT_SHEET, number: "G-940", name: "DESIGN RISK BY ROOM", discipline: "general", group: "General", sortOrder: 940, titleBlock: "ansi_b_mutinybim" },
    { type: "place_viewport", viewportId: "vp-g940-model", sheetId: RISK_REPORT_SHEET, viewId: RISK_REPORT_MODEL_PLAN, center: { x: 91, y: 165 } },
    { type: "place_viewport", viewportId: "vp-g940-plan", sheetId: RISK_REPORT_SHEET, viewId: RISK_REPORT_PLAN, center: { x: 252, y: 165 } },
    {
      type: "create_text_note", itemId: "note-g940-design-risk", ownerId: RISK_REPORT_SHEET, at: { x: 19, y: 20 }, width: 150, textSize: 2.5,
      paragraphs: [
        { runs: [{ text: "SHOWCASE: WHERE THE DESIGN IS WEAKEST", bold: true }] },
        { runs: [{ text: "Open clashes and open questions, each counted once in the room it is in, else on its level. Counts and density side by side: no score, the reader ranks." }] },
        { runs: [{ text: "FINDINGS BY ROOM, MOST FIRST", bold: true }] },
        { runs: [{ text: "G940-1 Plant: 2 clashes, 1 open question, 7.5 per 1,000 sf." }] },
        { runs: [{ text: "Level 2 (no room): 1 clash, no area, so no density." }] },
        { runs: [{ text: "G940-2 Store: 0 clashes, 1 open question, 2.5 per 1,000 sf." }] },
        { runs: [{ text: "G940-3 Office: nothing open." }] },
        { runs: [{ text: "READ IT ON THE SHEET", bold: true }] },
        { runs: [{ text: "Left: the ducts and rooms. Right: the same area, each room hatched by findings per floor area: crosshatch the most, then diagonal, then dots. The crossing above the rooms is on the level but in no room." }] },
        { runs: [{ text: "Run it: checks.riskReport(ctx, { sources: [\"clashes\", \"questions:open\"] }) gives the buckets; drafting.region hatches them. The design-risk-report example runs both." }] },
      ],
    },
  ];
}
