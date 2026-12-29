// SPDX-License-Identifier: Apache-2.0
import { findVectorMarks, type Command, type UnderlayVectorSegment, type UnderlayVectorText, type VectorMarkRegion, type VectorMarkSearch, type VectorMarkTransform } from "@permitzip/bim-kernel";

/**
 * G-959 (#2356): find every copy of a picked symbol on a linked vector PDF page, or in one room of it.
 *
 * A synthetic one-page PDF, E-602 Device Layout, is linked on Level 1 well away from the building and shown only
 * in the sheet's own plan. Its SYMBOL layer draws the exemplar (A, the same lopsided pentagon as G-958) and eleven
 * other marks across two rooms drawn on a ROOM layer: moved copies, two turned a quarter turn, one mirrored, one
 * with its apex moved, one with a leader line drawn onto it, and one straddling the wall between the rooms. The
 * tables are what `documents.findUnderlayVectorMarks` returns for the whole page and for room 102 alone;
 * `showcase-vector-mark-search.test.ts` in the script kit reads the seeded link and fails when they disagree.
 * The read counts and places nothing.
 */
export const VECTOR_SEARCH_SHEET = "sheet-g959-vector-search";
export const VECTOR_SEARCH_PLAN_VIEW = "view-g959-vector-search";
export const VECTOR_SEARCH_SUMMARY = "sched-g959-vector-search-summary";
export const VECTOR_SEARCH_COPIES = "sched-g959-vector-search-copies";
export const VECTOR_SEARCH_UNDERLAY = "underlay-g959-device-layout";
/** Where the PDF's origin lands in the model, in millimetres: below G-958's page. */
export const VECTOR_SEARCH_AT = { x: -200000, y: -110000 } as const;
/** Room 102 on the page, in points. The ROOM layer draws it; the search region is the same box. */
export const VECTOR_SEARCH_ROOM_102: VectorMarkRegion = { minX: 220, minY: 20, maxX: 420, maxY: 180 };
const ROOM_101: VectorMarkRegion = { minX: 0, minY: 20, maxX: 220, maxY: 180 };

type Pt = readonly [number, number];
const MARK: readonly Pt[] = [[0, 0], [24, 0], [24, 10], [8, 18], [0, 10]];
const move = (pts: readonly Pt[], dx: number, dy: number): Pt[] => pts.map(([x, y]) => [x + dx, y + dy]);
const turned = MARK.map(([x, y]): Pt => [-y, x]);

/** Every mark on the SYMBOL layer, in page order. A is the exemplar. */
export const VECTOR_SEARCH_MARKS: readonly { readonly label: string; readonly drawn: string; readonly points: readonly Pt[] }[] = [
  { label: "A", drawn: "Exemplar", points: move(MARK, 30, 200) },
  { label: "1", drawn: "Moved", points: move(MARK, 40, 120) },
  { label: "2", drawn: "Moved", points: move(MARK, 110, 120) },
  { label: "3", drawn: "Moved", points: move(MARK, 40, 50) },
  { label: "4", drawn: "Turned 90°", points: move(turned, 140, 50) },
  { label: "5", drawn: "Across the wall", points: move(MARK, 205, 90) },
  { label: "6", drawn: "Moved", points: move(MARK, 240, 120) },
  { label: "7", drawn: "Moved", points: move(MARK, 320, 120) },
  { label: "8", drawn: "Mirrored", points: move(MARK.map(([x, y]): Pt => [-x, y]), 400, 120) },
  { label: "9", drawn: "Turned 90°", points: move(turned, 262, 50) },
  { label: "10", drawn: "Apex moved", points: move([[0, 0], [24, 0], [24, 10], [12, 18], [0, 10]], 300, 50) },
  { label: "11", drawn: "Leader drawn onto it", points: move(MARK, 360, 50) },
];
/** The exemplar is the first mark's five segments. */
export const VECTOR_SEARCH_EXEMPLAR: readonly number[] = [0, 1, 2, 3, 4];

const loop = (pts: readonly Pt[], layer: number): UnderlayVectorSegment[] =>
  pts.map(([x, y], i) => { const [bx, by] = pts[(i + 1) % pts.length] ?? [x, y]; return [x, y, bx, by, layer] as const; });
const box = (r: VectorMarkRegion): Pt[] => [[r.minX, r.minY], [r.maxX, r.minY], [r.maxX, r.maxY], [r.minX, r.maxY]];

/** Mark 11's top-right corner, where its leader line starts. */
const LEADER: UnderlayVectorSegment = [384, 60, 404, 72, 0];
const SEGMENTS: readonly UnderlayVectorSegment[] = [
  ...VECTOR_SEARCH_MARKS.flatMap(({ points }) => loop(points, 0)),
  LEADER,
  ...loop(box(ROOM_101), 1),
  ...loop(box(VECTOR_SEARCH_ROOM_102), 1),
];
const TEXTS: readonly UnderlayVectorText[] = [
  ...VECTOR_SEARCH_MARKS.map(({ label, points }) => ({
    x: Math.min(...points.map((p) => p[0])), y: Math.min(...points.map((p) => p[1])) - 9, text: label, height: 6, layerIndex: 2,
  })),
  { x: 6, y: 168, text: "ROOM 101", height: 7, layerIndex: 2 },
  { x: 226, y: 168, text: "ROOM 102", height: 7, layerIndex: 2 },
];

export function vectorSearchPage() {
  const xs = SEGMENTS.flatMap((s) => [s[0], s[2]]);
  const ys = SEGMENTS.flatMap((s) => [s[1], s[3]]);
  return {
    layers: [{ name: "SYMBOL" }, { name: "ROOM" }, { name: "TEXT" }],
    segments: [...SEGMENTS],
    texts: [...TEXTS],
    bounds: { minX: Math.min(...xs), minY: Math.min(...ys) - 12, maxX: Math.max(...xs), maxY: Math.max(...ys) },
  };
}

/** The three searches the sheet shows, in table order. */
export const VECTOR_SEARCHES: readonly { readonly name: string; readonly allow: readonly VectorMarkTransform[]; readonly region?: VectorMarkRegion }[] = [
  { name: "Whole page, nothing allowed", allow: [] },
  { name: "Whole page, quarter turn allowed", allow: ["quarter_turn"] },
  { name: "Room 102 only, nothing allowed", allow: [], region: VECTOR_SEARCH_ROOM_102 },
];

const labelOf = (segments: readonly number[]) => VECTOR_SEARCH_MARKS[Math.floor((segments[0] ?? 0) / 5)]?.label ?? "?";

function searched(allow: readonly VectorMarkTransform[], region?: VectorMarkRegion): Extract<VectorMarkSearch, { status: "searched" }> {
  const r = findVectorMarks(vectorSearchPage(), { exemplar: VECTOR_SEARCH_EXEMPLAR, allow, ...(region ? { region } : {}) });
  if (r.status !== "searched") throw new Error("G-959: " + r.reason);
  return r;
}

export type VectorSearchSummaryRow = { search: string; copies: string; marks: string; needsOptIn: string; notCopies: number; otherShapes: number; crossingRegion: number };

/** Seed the summary from the same reader the kit uses, on the same page. */
export function showcaseVectorSearchSummary(): VectorSearchSummaryRow[] {
  return VECTOR_SEARCHES.map(({ name, allow, region }) => {
    const r = searched(allow, region);
    return {
      search: name, copies: String(r.copies.length), marks: r.copies.map((c) => labelOf(c.segments)).join(", ") || "—",
      needsOptIn: r.needsOptIn.map((c) => labelOf(c.segments)).join(", ") || "—",
      notCopies: r.notCopies, otherShapes: r.otherShapes, crossingRegion: r.crossingRegion,
    };
  });
}

export type VectorSearchCopyRow = { mark: string; drawn: string; segments: string; at: string; status: string; transform: string };

/** Every copy the whole-page search lists, counted or waiting for an opt-in, in its reading order. */
export function showcaseVectorSearchCopies(): VectorSearchCopyRow[] {
  const r = searched([]);
  return [...r.copies.map((c) => ({ c, status: "counts" })), ...r.needsOptIn.map((c) => ({ c, status: "needs opt in" }))].map(({ c, status }) => {
    const label = labelOf(c.segments);
    return {
      mark: label, drawn: VECTOR_SEARCH_MARKS.find((m) => m.label === label)?.drawn ?? "?",
      segments: `${c.segments[0]}-${c.segments[c.segments.length - 1]}`, at: `${c.at.x}, ${c.at.y}`,
      status, transform: c.transform.replace(/_/g, " "),
    };
  });
}

const SUMMARY_COLUMNS = [
  { key: "search", label: "SEARCH" },
  { key: "copies", label: "COPIES" },
  { key: "marks", label: "WHICH" },
  { key: "needsOptIn", label: "NEEDS OPT IN" },
  { key: "notCopies", label: "NOT COPIES" },
  { key: "otherShapes", label: "OTHER SHAPES" },
  { key: "crossingRegion", label: "ACROSS EDGE" },
];
const COPY_COLUMNS = [
  { key: "mark", label: "MARK" },
  { key: "drawn", label: "AS DRAWN" },
  { key: "segments", label: "SEGMENTS" },
  { key: "at", label: "CENTRE (PT)" },
  { key: "status", label: "NOTHING ALLOWED" },
  { key: "transform", label: "TRANSFORM" },
];

/** Model millimetres per PDF point at 1:50. */
const MM_PER_PT = (25.4 / 72) * 50;

function table(viewId: string, name: string, columns: readonly { key: string; label: string }[], rows: readonly Record<string, unknown>[], footerNotes: string[]): Command {
  return {
    type: "create_view", viewId, name, viewType: "schedule",
    props: {
      discipline: "general",
      scheduleV2: {
        name: name.toUpperCase(),
        source: { kind: "static", columns: columns.map((c) => ({ ...c })), rows },
        columns: columns.map((c) => ({ id: c.key, kind: "field" as const, path: c.key, heading: c.label })),
        filters: [], sort: [], groups: [], grandTotals: false, itemize: true,
        presentation: { kind: "list" },
        display: { textSizeMm: 2, emptyText: "—" },
        footerNotes,
      },
    },
  } as Command;
}

/** Sheet G-959: the linked layout page, the plan it is shown in, and what the search found. */
export function showcaseVectorMarkSearchSheet(): Command[] {
  const v = vectorSearchPage();
  const crop = {
    min: { x: VECTOR_SEARCH_AT.x + (v.bounds.minX - 10) * MM_PER_PT, y: VECTOR_SEARCH_AT.y + (v.bounds.minY - 6) * MM_PER_PT },
    max: { x: VECTOR_SEARCH_AT.x + (v.bounds.maxX + 10) * MM_PER_PT, y: VECTOR_SEARCH_AT.y + (v.bounds.maxY + 6) * MM_PER_PT },
  };
  return [
    {
      type: "create_view", viewId: VECTOR_SEARCH_PLAN_VIEW, name: "Linked E-602 device layout", viewType: "floor_plan", crop,
      props: { level: "Level 1", discipline: "general", scale: 48, showLineCodes: false },
    } as Command,
    {
      type: "place_underlay",
      underlayId: VECTOR_SEARCH_UNDERLAY,
      levelId: "L1",
      source: { format: "pdf", provider: "local.cad", ref: "showcase/E-602 Device Layout.pdf", page: 1, name: "E-602 Device Layout.pdf" },
      placement: { kind: "level", levelId: "L1" },
      viewOnlyId: VECTOR_SEARCH_PLAN_VIEW,
      displayMode: "background",
      colorMode: "preserve",
      calibration: { method: "stated_scale", scale: "1:50" },
      modelAt: { ...VECTOR_SEARCH_AT },
      vectors: v,
      locked: true,
    } as Command,
    table(VECTOR_SEARCH_SUMMARY, "Copies of mark A found", SUMMARY_COLUMNS, showcaseVectorSearchSummary(), [
      "documents.findUnderlayVectorMarks compares every run of SYMBOL segments that join on their own and have as many segments as A, exactly as the single-mark review does.",
      "Mark 11 has a leader drawn onto it, so it is one run with the leader and counts under other shapes. Mark 5 crosses room 102's edge, so the room search leaves it out.",
    ]),
    table(VECTOR_SEARCH_COPIES, "Each copy on the page", COPY_COLUMNS, showcaseVectorSearchCopies(), [
      "Centres are page points, PDF y up, top of the page first. A script also gets each centre in model millimetres when the drawing is calibrated and its level was read.",
    ]),
    { type: "create_sheet", sheetId: VECTOR_SEARCH_SHEET, number: "G-959", name: "PDF SYMBOL COUNT", discipline: "general", group: "General", sortOrder: 959, titleBlock: "ansi_b_mutinybim" },
    {
      type: "create_text_note", itemId: "note-g959-vector-search", ownerId: VECTOR_SEARCH_SHEET, at: { x: 19, y: 20 }, width: 320, textSize: 2.4,
      paragraphs: [
        { runs: [{ text: "SHOWCASE: FIND EVERY COPY OF A PDF SYMBOL ON THE PAGE OR IN ONE ROOM (PLAN AND TABLES BELOW)", bold: true }] },
        { runs: [{ text: "E-602 is a vector PDF linked on Level 1 and shown only in this plan. Mark A is the exemplar; 1 to 11 are drawn across rooms 101 and 102." }] },
        { runs: [{ text: "documents.findUnderlayVectorMarks returns each copy's segments, transform and centre, and counts what it compared and left out. It counts and places nothing. The count-vector-mark-copies example reads the same page." }] },
      ],
    },
    { type: "place_viewport", viewportId: "vp-g959-vector-search", sheetId: VECTOR_SEARCH_SHEET, viewId: VECTOR_SEARCH_PLAN_VIEW, center: { x: 100, y: 100 }, scale: 48 },
    { type: "place_viewport", viewportId: "vp-g959-vector-search-summary", sheetId: VECTOR_SEARCH_SHEET, viewId: VECTOR_SEARCH_SUMMARY, center: { x: 125, y: 200 }, title: "none" },
    { type: "place_viewport", viewportId: "vp-g959-vector-search-copies", sheetId: VECTOR_SEARCH_SHEET, viewId: VECTOR_SEARCH_COPIES, center: { x: 262, y: 112 }, title: "none" },
  ];
}
