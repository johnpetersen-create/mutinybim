// SPDX-License-Identifier: Apache-2.0
import type { Command } from "@permitzip/bim-kernel";

/**
 * P-114: fixture tags and a fixture schedule read from two linked vector PDFs (the script kit's
 * `documents.readDrawingTags` and `documents.readDrawingSchedule`, example `plumbing-plan-tags`).
 *
 * A synthetic P-101 plumbing plan of a 4 x 3 m toilet room, at 1:50, and its P-601 fixture schedule are
 * linked on Level 1 well west of the building and shown only in the sheet's own plan. The plan's text
 * carries four fixture tags and a floor drain tag the schedule has no row for. The table on the sheet is
 * what the two reads return; `showcase-fixture-tags.test.ts` in the script kit reads the seeded links and
 * fails when this table and the reads disagree.
 */
export const FIXTURE_TAGS_SHEET = "sheet-p114-linked-fixture-tags";
export const FIXTURE_TAGS_PLAN_VIEW = "view-p114-linked-fixture-plan";
export const FIXTURE_TAGS_TABLE = "sched-p114-linked-fixture-tags";
export const FIXTURE_TAGS_PLAN = "underlay-p114-plumbing-plan";
export const FIXTURE_TAGS_SCHEDULE = "underlay-p114-fixture-schedule";
/** Where the plan's PDF origin lands in the model, in millimetres. */
export const FIXTURE_TAGS_PLAN_AT = { x: -120000, y: 0 } as const;
const SCHEDULE_AT = { x: FIXTURE_TAGS_PLAN_AT.x + 6000, y: FIXTURE_TAGS_PLAN_AT.y } as const;

/** Model millimetres per PDF point at 1:50. */
const MM_PER_PT = (25.4 / 72) * 50;
/** A plan point in millimetres, as a PDF point (the room's corner 100 pt in from the sheet's). */
const pt = (xMm: number, yMm: number) => ({ x: 100 + xMm / MM_PER_PT, y: 100 + yMm / MM_PER_PT });

const ROOM: readonly (readonly [number, number, number, number])[] = [
  [0, 0, 4000, 3000], // the room
  [400, 2300, 400, 700], // WC-1
  [1400, 2300, 400, 700], // WC-2
  [2800, 2550, 500, 450], // LAV-1
  [3300, 300, 600, 500], // SK-1
  [1950, 1450, 100, 100], // the floor drain
];
const segments = ROOM.flatMap(([x, y, w, h]) => {
  const c = [pt(x, y), pt(x + w, y), pt(x + w, y + h), pt(x, y + h)];
  return c.map((p, i) => {
    const q = c[(i + 1) % 4] ?? p;
    return [p.x, p.y, q.x, q.y, 0] as const;
  });
});

/** The tags on the plan, as drawn: mark and where its text sits on the plan in millimetres. */
const PLAN_TAGS: readonly (readonly [string, number, number])[] = [
  ["WC-1", 600, 2100],
  ["WC-2", 1600, 2100],
  ["LAV-1", 3050, 2350],
  ["SK-1", 3600, 1000],
  ["FD-1", 2000, 1300],
];
const ROOM_NAME = ["TOILET 101", 1500, 700] as const;

/** The P-601 rows: prefix and fixture, at their source y in PDF points. */
const SCHEDULE_ROWS: readonly (readonly [string, string, number])[] = [
  ["WC", "Water closet", 60],
  ["LAV", "Lavatory", 40],
  ["SK", "Sink", 20],
];

const bounds = (xs: readonly number[], ys: readonly number[]) => ({ minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys) });

/** One row of the P-114 table. */
// A type alias, not an interface, so a row stays assignable to a static schedule's string record.
export type FixtureTagRow = { mark: string; fixture: string; x: string; y: string; layer: string };

/** The table's rows: one per tag the schedule maps, then the tags it does not. */
export function showcaseFixtureTagRows(): FixtureTagRow[] {
  const fixture = new Map(SCHEDULE_ROWS.map(([prefix, name]) => [prefix, name]));
  return PLAN_TAGS.map(([mark, xMm, yMm]) => {
    const prefix = mark.split("-")[0] ?? mark;
    const p = pt(xMm, yMm);
    const name = fixture.get(prefix);
    return {
      mark,
      fixture: name ?? "Not on P-601: listed in notes, not counted",
      x: String(Math.round(FIXTURE_TAGS_PLAN_AT.x + p.x * MM_PER_PT)),
      y: String(Math.round(FIXTURE_TAGS_PLAN_AT.y + p.y * MM_PER_PT)),
      layer: "PDF-TEXT",
    };
  }).sort((a, b) => Number(a.fixture.startsWith("Not")) - Number(b.fixture.startsWith("Not")) || a.mark.localeCompare(b.mark, "en", { numeric: true }));
}

/** The prefixes and fixtures P-601 lists, as `documents.readDrawingSchedule` returns its rows. */
export function showcaseFixtureScheduleRows(): readonly (readonly [string, string])[] {
  return SCHEDULE_ROWS.map(([prefix, name]) => [prefix, name] as const);
}

const COLUMNS = [
  { key: "mark", label: "TAG ON P-101" },
  { key: "fixture", label: "FIXTURE ON P-601" },
  { key: "x", label: "MODEL X (MM)" },
  { key: "y", label: "MODEL Y (MM)" },
  { key: "layer", label: "LAYER" },
];

/** Sheet P-114: the two linked PDFs, the plan they are shown in, and what the reads return. */
export function showcaseFixtureTagsSheet(): Command[] {
  const planTexts = [...PLAN_TAGS, ROOM_NAME].map(([text, xMm, yMm]) => ({ ...pt(xMm, yMm), text, height: 7, layerIndex: 1 }));
  const cell = (x: number, y: number, text: string) => ({ x, y, text, height: 7, layerIndex: 0 });
  const scheduleTexts = [cell(10, 80, "PREFIX"), cell(70, 80, "FIXTURE"), ...SCHEDULE_ROWS.flatMap(([prefix, name, y]) => [cell(10, y, prefix), cell(70, y, name)])];
  const pdf = (underlayId: string, name: string) => ({
    type: "place_underlay",
    underlayId,
    levelId: "L1",
    source: { format: "pdf", provider: "local.cad", ref: `showcase/${name}`, page: 1, name },
    placement: { kind: "level", levelId: "L1" },
    viewOnlyId: FIXTURE_TAGS_PLAN_VIEW,
    displayMode: "background",
    colorMode: "preserve",
    calibration: { method: "stated_scale", scale: "1:50" },
    opacityPct: 70,
    locked: true,
  });
  const allX = segments.flatMap((s) => [s[0], s[2]]).concat(planTexts.map((t) => t.x));
  const allY = segments.flatMap((s) => [s[1], s[3]]).concat(planTexts.map((t) => t.y));
  const crop = { min: { x: FIXTURE_TAGS_PLAN_AT.x, y: FIXTURE_TAGS_PLAN_AT.y }, max: { x: SCHEDULE_AT.x + 200 * MM_PER_PT + 1500, y: FIXTURE_TAGS_PLAN_AT.y + 5500 } };
  return [
    {
      type: "create_view", viewId: FIXTURE_TAGS_PLAN_VIEW, name: "Linked plumbing plan and fixture schedule", viewType: "floor_plan", crop,
      props: { level: "Level 1", discipline: "plumbing", scale: 48, showLineCodes: false },
    } as Command,
    {
      ...pdf(FIXTURE_TAGS_PLAN, "P-101 Plumbing Plan.pdf"),
      modelAt: { ...FIXTURE_TAGS_PLAN_AT },
      vectors: { layers: [{ name: "PDF-VECTOR" }, { name: "PDF-TEXT" }], segments, texts: planTexts, bounds: bounds(allX, allY) },
    } as Command,
    {
      ...pdf(FIXTURE_TAGS_SCHEDULE, "P-601 Fixture Schedule.pdf"),
      modelAt: { ...SCHEDULE_AT },
      vectors: { layers: [{ name: "TABLE" }], segments: [[0, 0, 200, 0, 0]], texts: scheduleTexts, bounds: { minX: 0, minY: 0, maxX: 200, maxY: 80 } },
    } as Command,
    {
      type: "create_view", viewId: FIXTURE_TAGS_TABLE, name: "Fixture tags read from P-101 and P-601", viewType: "schedule",
      props: {
        discipline: "plumbing",
        scheduleV2: {
          name: "FIXTURE TAGS READ FROM THE LINKED P-101 AND P-601",
          source: { kind: "static", columns: COLUMNS.map((c) => ({ ...c })), rows: showcaseFixtureTagRows() },
          columns: COLUMNS.map((c) => ({ id: c.key, kind: "field" as const, path: c.key, heading: c.label })),
          filters: [], sort: [], groups: [], grandTotals: false, itemize: true,
          presentation: { kind: "list" },
          display: { textSizeMm: 2.3, emptyText: "—" },
          footerNotes: [
            "documents.readDrawingSchedule reads P-601's body by its column edges; documents.readDrawingTags reads the prefixes it lists from P-101.",
            "FD-1 has no P-601 row, so it is not asked for: the read lists it in its notes and counts nothing. Positions go through each PDF's 1:50 scale and placement.",
          ],
        },
      },
    } as Command,
    { type: "create_sheet", sheetId: FIXTURE_TAGS_SHEET, number: "P-114", name: "FIXTURE TAGS FROM A LINKED PLAN", discipline: "plumbing", group: "Plumbing", sortOrder: 614 },
    {
      type: "create_text_note", itemId: "note-p114-linked-fixture-tags", ownerId: FIXTURE_TAGS_SHEET, at: { x: 45, y: 55 }, width: 520,
      paragraphs: [
        { runs: [{ text: "SHOWCASE: FIXTURE TAGS READ FROM A LINKED PLUMBING PLAN (PLAN AND TABLE BELOW)", bold: true }] },
        { runs: [{ text: "P-101 is a vector PDF of a toilet room at 1:50 with tags WC-1, WC-2, LAV-1 and SK-1, and a floor drain tagged FD-1. P-601 is its fixture schedule. Both are linked on Level 1 and shown only in this plan." }] },
        { runs: [{ text: "A script reads P-601's rows with documents.readDrawingSchedule, then reads the tags for the prefixes it lists with documents.readDrawingTags: each with its mark, where its text sits in the model and a count per mark. The reads place nothing. The plumbing-plan-tags example then places one fixture per tag and compares the marks in a model schedule." }] },
      ],
    },
    { type: "place_viewport", viewportId: "vp-p114-linked-fixture-plan", sheetId: FIXTURE_TAGS_SHEET, viewId: FIXTURE_TAGS_PLAN_VIEW, center: { x: 230, y: 330 }, scale: 48 },
    { type: "place_viewport", viewportId: "vp-p114-linked-fixture-tags", sheetId: FIXTURE_TAGS_SHEET, viewId: FIXTURE_TAGS_TABLE, center: { x: 580, y: 330 }, title: "none" },
  ];
}
