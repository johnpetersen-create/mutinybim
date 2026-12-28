// SPDX-License-Identifier: Apache-2.0
import { fixtureSymbolsFromLinework, type FixtureSymbol } from "@permitzip/bim-calc";
import { measureIn, type Measure } from "@permitzip/bim-units";
import type { Command } from "@permitzip/bim-kernel";

/**
 * P-115: plumbing fixture and locker symbols read from a linked architectural sheet (the script kit's
 * `plumbing.readFixtureSymbols`, example `fixture-symbols`).
 *
 * A synthetic A-102 staff-room plan, a vector PDF at 1:50, is linked on Level 1 well west of the building and
 * shown only in the sheet's own plan. Its fixture layer holds a double-bowl sink, a lavatory, a water closet, a
 * shower tray, a floor drain and a bank of six lockers. The table on the sheet is what the read returns;
 * `showcase-fixture-symbols.test.ts` in the script kit reads the seeded link and fails when they disagree.
 */
export const FIXTURE_SYMBOLS_SHEET = "sheet-p115-linked-fixture-symbols";
export const FIXTURE_SYMBOLS_PLAN_VIEW = "view-p115-linked-fixture-symbols";
export const FIXTURE_SYMBOLS_TABLE = "sched-p115-linked-fixture-symbols";
export const FIXTURE_SYMBOLS_UNDERLAY = "underlay-p115-staff-room";
export const FIXTURE_SYMBOLS_LAYER = "A-FIXT";
/** Where the sheet's PDF origin lands in the model, in millimetres. */
export const FIXTURE_SYMBOLS_AT = { x: -120000, y: -10000 } as const;

/** Model millimetres per PDF point at 1:50. */
const MM_PER_PT = (25.4 / 72) * 50;
/** A plan point in millimetres, as a PDF point (the room's corner 100 pt in from the sheet's). */
const pt = (xMm: number, yMm: number) => ({ x: 100 + xMm / MM_PER_PT, y: 100 + yMm / MM_PER_PT });

type Segment = readonly [number, number, number, number, number];
const WALL = 0;
const FIXT = 1;
const line = (layer: number, a: readonly [number, number], b: readonly [number, number]): Segment => {
  const p = pt(a[0], a[1]);
  const q = pt(b[0], b[1]);
  return [p.x, p.y, q.x, q.y, layer];
};
const box = (layer: number, x: number, y: number, w: number, h: number): Segment[] => [
  line(layer, [x, y], [x + w, y]),
  line(layer, [x + w, y], [x + w, y + h]),
  line(layer, [x + w, y + h], [x, y + h]),
  line(layer, [x, y + h], [x, y]),
];
/** A circle the way a PDF reader hands it over: sixteen short connected lines. */
const circle = (cx: number, cy: number, r: number): Segment[] =>
  Array.from({ length: 16 }, (_, i) => {
    const a = (i * Math.PI) / 8;
    const b = ((i + 1) * Math.PI) / 8;
    return line(FIXT, [cx + r * Math.cos(a), cy + r * Math.sin(a)], [cx + r * Math.cos(b), cy + r * Math.sin(b)]);
  });
/** A crossed outline with a central drain: a shower tray or, smaller, a floor drain. */
const crossed = (x: number, y: number, r: number): Segment[] => [
  ...box(FIXT, x - r, y - r, 2 * r, 2 * r),
  line(FIXT, [x - r, y - r], [x + r, y + r]),
  line(FIXT, [x + r, y - r], [x - r, y + r]),
  ...circle(x, y, 30),
];

const SEGMENTS: readonly Segment[] = [
  ...box(WALL, 0, 0, 10000, 4000), // the room
  // Double-bowl kitchen sink: the counter outline, two bowls, a drain in each.
  ...box(FIXT, 1000, 200, 1200, 600), ...box(FIXT, 1060, 300, 500, 400), ...box(FIXT, 1640, 300, 500, 400),
  ...circle(1310, 500, 30), ...circle(1890, 500, 30),
  // A lavatory: a circular basin and drain centred in a vanity outline.
  ...box(FIXT, 2900, 275, 600, 450), ...circle(3200, 500, 160), ...circle(3200, 500, 30),
  // A water closet: a tank divider opposite a circular bowl and drain.
  ...box(FIXT, 4450, 275, 700, 450), line(FIXT, [4630, 275], [4630, 725]), ...circle(4900, 500, 160), ...circle(4900, 500, 35),
  ...crossed(6400, 500, 450), // a shower tray
  ...crossed(8000, 500, 75), // a floor drain
  // Six lockers, 300 mm wide and 450 mm deep, drawn as one outline split by five lines.
  ...box(FIXT, 3000, 3400, 1800, 450), ...[1, 2, 3, 4, 5].map((n) => line(FIXT, [3000 + 300 * n, 3400], [3000 + 300 * n, 3850])),
];

const PLACEMENT: Record<FixtureSymbol["kind"], string> = {
  sink: "Sink", lavatory: "Lavatory", locker_bank: "Counted separately",
  water_closet: "Water closet, flush tank", shower: "Shower", floor_drain: "Floor drain",
};

export type FixtureSymbolRow = { kind: string; x: string; y: string; width: string; depth: string; count: string; placedAs: string };

/** Seed the schedule from the same vector data and plumbing reader the kit uses. */
export function showcaseFixtureSymbolRows(): FixtureSymbolRow[] {
  const x = (pt: number) => Math.round((FIXTURE_SYMBOLS_AT.x + pt * MM_PER_PT) * 10) / 10;
  const y = (pt: number) => Math.round((FIXTURE_SYMBOLS_AT.y + pt * MM_PER_PT) * 10) / 10;
  const lines = SEGMENTS.filter(s => s[4] === FIXT).map(([ax, ay, bx, by]) => ({
    ax: x(ax), ay: y(ay), bx: x(bx), by: y(by),
  }));
  const read = fixtureSymbolsFromLinework(lines, mm => Math.round(mm) + " mm");
  if (read.notes.length) throw new Error("P-115: " + read.notes.join(" "));
  const mm = (v: Measure) => String(Math.round(measureIn(v, "mm")));
  return read.symbols.map(s => ({
    kind: s.kind, x: mm(s.at.x), y: mm(s.at.y), width: mm(s.width), depth: mm(s.depth),
    count: s.bowls !== undefined ? s.bowls + " bowls" : s.leaves !== undefined ? s.leaves + " leaves" : "",
    placedAs: s.bowls === 2 ? "Sink, two compartment" : PLACEMENT[s.kind],
  }));
}

const COLUMNS = [
  { key: "kind", label: "SYMBOL READ" },
  { key: "x", label: "MODEL X (MM)" },
  { key: "y", label: "MODEL Y (MM)" },
  { key: "width", label: "LONG SIDE (MM)" },
  { key: "depth", label: "SHORT SIDE (MM)" },
  { key: "count", label: "BOWLS OR LEAVES" },
  { key: "placedAs", label: "THE EXAMPLE PLACES" },
];

/** Sheet P-115: the linked staff-room sheet, the plan it is shown in, and what the read returns. */
export function showcaseFixtureSymbolsSheet(): Command[] {
  const xs = SEGMENTS.flatMap((s) => [s[0], s[2]]);
  const ys = SEGMENTS.flatMap((s) => [s[1], s[3]]);
  const origin = pt(0, 0);
  const crop = {
    min: { x: FIXTURE_SYMBOLS_AT.x + origin.x * MM_PER_PT - 500, y: FIXTURE_SYMBOLS_AT.y + origin.y * MM_PER_PT - 500 },
    max: { x: FIXTURE_SYMBOLS_AT.x + origin.x * MM_PER_PT + 10500, y: FIXTURE_SYMBOLS_AT.y + origin.y * MM_PER_PT + 4500 },
  };
  return [
    {
      type: "create_view", viewId: FIXTURE_SYMBOLS_PLAN_VIEW, name: "Linked staff-room sheet", viewType: "floor_plan", crop,
      props: { level: "Level 1", discipline: "plumbing", scale: 48, showLineCodes: false },
    } as Command,
    {
      type: "place_underlay",
      underlayId: FIXTURE_SYMBOLS_UNDERLAY,
      levelId: "L1",
      source: { format: "pdf", provider: "local.cad", ref: "showcase/A-102 Staff Room.pdf", page: 1, name: "A-102 Staff Room.pdf" },
      placement: { kind: "level", levelId: "L1" },
      viewOnlyId: FIXTURE_SYMBOLS_PLAN_VIEW,
      displayMode: "background",
      colorMode: "preserve",
      calibration: { method: "stated_scale", scale: "1:50" },
      modelAt: { ...FIXTURE_SYMBOLS_AT },
      vectors: {
        layers: [{ name: "A-WALL" }, { name: FIXTURE_SYMBOLS_LAYER }],
        segments: [...SEGMENTS],
        bounds: { minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys) },
      },
      opacityPct: 70,
      locked: true,
    } as Command,
    {
      type: "create_view", viewId: FIXTURE_SYMBOLS_TABLE, name: "Fixture symbols read from A-102", viewType: "schedule",
      props: {
        discipline: "plumbing",
        scheduleV2: {
          name: "FIXTURE AND LOCKER SYMBOLS READ FROM THE LINKED A-102",
          source: { kind: "static", columns: COLUMNS.map((c) => ({ ...c })), rows: showcaseFixtureSymbolRows() },
          columns: COLUMNS.map((c) => ({ id: c.key, kind: "field" as const, path: c.key, heading: c.label })),
          filters: [], sort: [], groups: [], grandTotals: false, itemize: true,
          presentation: { kind: "list" },
          display: { textSizeMm: 2.3, emptyText: "—" },
          footerNotes: [
            "plumbing.readFixtureSymbols reads the A-FIXT layer. A drain circle in an outline makes a sink, one bowl per drain; equal leaves and no drain make a locker bank.",
            "A water closet also gives the way to its tank, so the example turns the part to put its tank where the drawing shows it. Outlines it can't read are listed in notes, never guessed.",
          ],
        },
      },
    } as Command,
    { type: "create_sheet", sheetId: FIXTURE_SYMBOLS_SHEET, number: "P-115", name: "FIXTURE SYMBOLS FROM A LINKED SHEET", discipline: "plumbing", group: "Plumbing", sortOrder: 615 },
    {
      type: "create_text_note", itemId: "note-p115-linked-fixture-symbols", ownerId: FIXTURE_SYMBOLS_SHEET, at: { x: 45, y: 55 }, width: 520,
      paragraphs: [
        { runs: [{ text: "SHOWCASE: FIXTURE SYMBOLS READ FROM A LINKED ARCHITECTURAL SHEET (PLAN AND TABLE BELOW)", bold: true }] },
        { runs: [{ text: "A-102 is a vector PDF of a staff room at 1:50, linked on Level 1 and shown only in this plan. Its fixture layer draws a double-bowl sink, a lavatory, a water closet, a shower tray, a floor drain and six lockers." }] },
        { runs: [{ text: "plumbing.readFixtureSymbols tells them apart by their linework: the sink's bowls look like locker leaves, but its drain circles make it a sink. The read places nothing. The fixture-symbols example places the five fixtures, connects their waste to a branch and counts the lockers separately." }] },
      ],
    },
    { type: "place_viewport", viewportId: "vp-p115-linked-fixture-symbols", sheetId: FIXTURE_SYMBOLS_SHEET, viewId: FIXTURE_SYMBOLS_PLAN_VIEW, center: { x: 230, y: 330 }, scale: 48 },
    { type: "place_viewport", viewportId: "vp-p115-linked-fixture-symbols-table", sheetId: FIXTURE_SYMBOLS_SHEET, viewId: FIXTURE_SYMBOLS_TABLE, center: { x: 600, y: 330 }, title: "none" },
  ];
}
