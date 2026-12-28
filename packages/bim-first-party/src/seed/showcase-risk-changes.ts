// SPDX-License-Identifier: Apache-2.0
import type { Command } from "@permitzip/bim-kernel";
import { RISK_REPORT_ROOMS } from "./showcase-risk-report";

/**
 * G-947: where the latest changes landed, beside the design risk of G-940
 * (#2282, with the version change of #2274). The same three rooms on
 * Level 2. Issue 2 added the second crossing in the plant room and the
 * crossing above the rooms, and renumbered the office. Each changed element
 * is counted once in the room it stands in, else on its level, beside that
 * room's open clashes and questions, as `checks.riskReport` gives it with
 * `changes`. The plan draws a heavy dashed box round each room that took a
 * change and labels it with both counts, so it prints black on white.
 *
 * The Showcase keeps no saved versions, so the change list is stated here.
 * A script reads it between two saved versions with `cost.versionDelta` and
 * passes it on (the design-risk-changes example).
 */
export const RISK_CHANGES_SHEET = "sheet-g947-risk-changes";
export const RISK_CHANGES_PLAN = "view-g947-risk-changes";
export const RISK_CHANGES_ISSUES = { from: "Issue 1", to: "Issue 2" } as const;
/** What Issue 2 changed: the plant room's second crossing, the crossing above the rooms and the office. */
export const RISK_CHANGES_ELEMENTS: readonly string[] = ["g940-supply-b-s1", "g940-return-b-s1", "g940-supply-c-s1", "g940-return-c-s1", RISK_REPORT_ROOMS.office];

/** Per bucket, as the report gives it: findings, then the changed elements that landed there. Most findings first. */
export const RISK_CHANGES_BUCKETS = [
  { key: `room:${RISK_REPORT_ROOMS.plant}`, label: "G940-1 Plant", findings: 3, changed: 2 },
  { key: "level:L2", label: "Level 2 (no room)", findings: 1, changed: 2 },
  { key: `room:${RISK_REPORT_ROOMS.store}`, label: "G940-2 Store", findings: 1, changed: 0 },
  { key: `room:${RISK_REPORT_ROOMS.office}`, label: "G940-3 Office", findings: 0, changed: 1 },
] as const;

const FT = 304.8;
const X0 = 920_000;
const Y0 = -620_000;
const at = (xFt: number, yFt: number) => ({ x: X0 + Math.round(xFt * FT), y: Y0 + Math.round(yFt * FT) });
/** G-940's group: the rooms and crossing ducts, shown only where a view asks for them. */
const GROUP = "group-g940-design-risk";

const ROOMS = [
  { x: 0, text: ["G940-1 PLANT", "3 FINDINGS", "2 CHANGED"], changed: true },
  { x: 20, text: ["G940-2 STORE", "1 FINDING", "NOT CHANGED"], changed: false },
  { x: 40, text: ["G940-3 OFFICE", "NO FINDINGS", "1 CHANGED"], changed: true },
] as const;

/** The plan, its boxes and labels, the note and sheet G-947. Run after G-940's commands. */
export function showcaseRiskChangesSheet(): readonly Command[] {
  const heavy = { pattern: "dashed", weight: "heavy" } as const;
  const box = (id: string, min: { x: number; y: number }, max: { x: number; y: number }, lineStyle?: typeof heavy): Command => ({
    type: "add_drawing_item", itemId: id, ownerId: RISK_CHANGES_PLAN, shape: "rect", points: [min, max], ...(lineStyle ? { lineStyle } : {}),
  });
  return [
    {
      type: "create_view", viewId: RISK_CHANGES_PLAN, name: "Design risk: where Issue 2 changed", viewType: "floor_plan",
      crop: { min: at(-4, -12), max: at(64, 40) },
      props: { level: "Level 2", discipline: "mechanical", scale: 144, showLineCodes: false, groupDisplay: { [GROUP]: "show" }, hiddenCategories: ["run_labels", "space_labels"] },
    },
    ...ROOMS.flatMap(({ x, changed }, i): Command[] => [
      box(`g947-room-${i}`, at(x, 0), at(x + 20, 20)),
      ...(changed ? [box(`g947-changed-${i}`, at(x + 1, 1), at(x + 19, 19), heavy)] : []),
    ]),
    // The crossing above the rooms is on the level but in no room.
    box("g947-changed-level", at(26, 28), at(34, 36), heavy),
    ...ROOMS.map(({ x, text }, i): Command => ({
      type: "create_text_note", itemId: `g947-label-${i}`, ownerId: RISK_CHANGES_PLAN, at: at(x + 1, -1), width: 38, textSize: 2.2,
      paragraphs: text.map((t, j) => ({ runs: [{ text: t, ...(j === 0 ? { bold: true } : {}) }] })),
    })),
    {
      type: "create_text_note", itemId: "g947-label-level", ownerId: RISK_CHANGES_PLAN, at: at(35, 37), width: 38, textSize: 2.2,
      paragraphs: [{ runs: [{ text: "LEVEL 2, NO ROOM", bold: true }] }, { runs: [{ text: "1 FINDING, 2 CHANGED" }] }],
    },
    { type: "create_sheet", sheetId: RISK_CHANGES_SHEET, number: "G-947", name: "ISSUE 2 RISK REVIEW", discipline: "general", group: "General", sortOrder: 947, titleBlock: "ansi_b_mutinybim" },
    { type: "place_viewport", viewportId: "vp-g947-plan", sheetId: RISK_CHANGES_SHEET, viewId: RISK_CHANGES_PLAN, center: { x: 252, y: 165 } },
    {
      type: "create_text_note", itemId: "note-g947-risk-changes", ownerId: RISK_CHANGES_SHEET, at: { x: 19, y: 20 }, width: 150, textSize: 2.5,
      paragraphs: [
        { runs: [{ text: "SHOWCASE: WHERE THE LATEST CHANGES LANDED, BESIDE THE RISK", bold: true }] },
        { runs: [{ text: "The rooms of G-940. Issue 2 added the plant room's second duct crossing and the crossing above the rooms, and renumbered the office. Each changed element is counted once in the room it stands in, else on its level, beside the open clashes and questions there. Counts side by side: no score, the reader ranks." }] },
        { runs: [{ text: "BY ROOM, MOST FINDINGS FIRST", bold: true }] },
        ...RISK_CHANGES_BUCKETS.map((b) => ({ runs: [{ text: `${b.label}: ${b.findings} ${b.findings === 1 ? "finding" : "findings"}, ${b.changed} changed.` }] })),
        { runs: [{ text: "READ IT ON THE SHEET", bold: true }] },
        { runs: [{ text: "A heavy dashed box marks each place a change landed. The plant room took changes and holds the most findings: look there first. The office changed but holds no findings." }] },
        { runs: [{ text: "This model keeps no saved versions, so the change list is stated here. A script reads it between two saved versions with cost.versionDelta and passes it to checks.riskReport as changes. The design-risk-changes example runs both." }] },
      ],
    },
  ];
}
