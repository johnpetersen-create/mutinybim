// SPDX-License-Identifier: Apache-2.0
import { reviewVectorMarks, type Command, type UnderlayVectorSegment, type UnderlayVectorText, type VectorMarkReview, type VectorMarkTransform } from "@permitzip/bim-kernel";

/**
 * G-958 (#2356): is this mark on a linked vector PDF a copy of the one I picked?
 *
 * A synthetic one-page PDF, E-601 Device Marks, is linked on Level 1 well away from the building and shown only
 * in the sheet's own plan. Its SYMBOL layer draws one exemplar mark (A) and five candidates: the same mark moved
 * and drawn the other way round (B), turned a quarter turn (C), half as big again (D), mirrored (E), and one with
 * its apex moved (F). The table is what `documents.reviewUnderlayVectorMarks` says about each, first with nothing
 * allowed and then with all three transforms allowed; `showcase-vector-marks.test.ts` in the script kit reads the
 * seeded link and fails when they disagree. The read counts and places nothing.
 */
export const VECTOR_MARKS_SHEET = "sheet-g958-vector-marks";
export const VECTOR_MARKS_PLAN_VIEW = "view-g958-vector-marks";
export const VECTOR_MARKS_TABLE = "sched-g958-vector-marks";
export const VECTOR_MARKS_UNDERLAY = "underlay-g958-device-marks";
/** Where the PDF's origin lands in the model, in millimetres. */
export const VECTOR_MARKS_AT = { x: -200000, y: -60000 } as const;
export const VECTOR_MARKS_ALL: readonly VectorMarkTransform[] = ["quarter_turn", "uniform_scale", "mirror"];

type Pt = readonly [number, number];
/** The exemplar: a closed, lopsided pentagon, so no turn or mirror maps it onto itself. Page points, y up. */
const MARK: readonly Pt[] = [[0, 0], [24, 0], [24, 10], [8, 18], [0, 10]];
const move = (pts: readonly Pt[], dx: number, dy: number): Pt[] => pts.map(([x, y]) => [x + dx, y + dy]);

/** Each mark as drawn on the page, with the label printed under it. */
export const VECTOR_MARK_CANDIDATES: readonly { readonly label: string; readonly drawn: string; readonly points: readonly Pt[] }[] = [
  { label: "A", drawn: "Exemplar", points: move(MARK, 30, 40) },
  { label: "B", drawn: "Moved, drawn the other way round", points: move([...MARK].reverse(), 90, 40) },
  { label: "C", drawn: "Turned 90°", points: move(MARK.map(([x, y]) => [-y, x]), 168, 40) },
  { label: "D", drawn: "1.5 times the size", points: move(MARK.map(([x, y]) => [x * 1.5, y * 1.5]), 200, 40) },
  { label: "E", drawn: "Mirrored", points: move(MARK.map(([x, y]) => [-x, y]), 290, 40) },
  { label: "F", drawn: "Apex moved", points: move([[0, 0], [24, 0], [24, 10], [12, 18], [0, 10]], 320, 40) },
];

const SEGMENTS: readonly UnderlayVectorSegment[] = VECTOR_MARK_CANDIDATES.flatMap(({ points }) =>
  points.map(([x, y], i) => { const [bx, by] = points[(i + 1) % points.length] ?? [x, y]; return [x, y, bx, by, 0] as const; }));
/** The segment indexes of each mark, in page order: five to a mark. */
export const VECTOR_MARK_SEGMENTS: readonly (readonly number[])[] = VECTOR_MARK_CANDIDATES.map((_, m) => [0, 1, 2, 3, 4].map((i) => m * 5 + i));
const TEXTS: readonly UnderlayVectorText[] = VECTOR_MARK_CANDIDATES.map(({ label, points }) => ({
  x: Math.min(...points.map((p) => p[0])), y: 26, text: label, height: 6, layerIndex: 1,
}));

const fmt = (r: VectorMarkReview) => ({
  status: r.status.replace(/_/g, " "),
  transform: "transform" in r ? r.transform.replace(/_/g, " ") + (r.transforms.includes("uniform_scale") ? ` ×${r.scale}` : "") : "—",
});

export type VectorMarkRow = { mark: string; drawn: string; segments: string; nothingAllowed: string; allAllowed: string; transform: string; reason: string };

/** Seed the table from the same reader the kit uses, on the same segments. */
export function showcaseVectorMarkRows(): VectorMarkRow[] {
  const page = vectors();
  const [exemplar = [], ...candidates] = VECTOR_MARK_SEGMENTS;
  return candidates.map((candidate, i) => {
    const { label, drawn } = VECTOR_MARK_CANDIDATES[i + 1] ?? { label: "?", drawn: "?" };
    const spec = { exemplar, candidate };
    const none = reviewVectorMarks(page, spec);
    const all = reviewVectorMarks(page, { ...spec, allow: VECTOR_MARKS_ALL });
    if (all.status === "unavailable") throw new Error("G-958: " + all.reason);
    return {
      mark: label, drawn, segments: `${candidate[0]}-${candidate[candidate.length - 1]}`,
      nothingAllowed: fmt(none).status, allAllowed: fmt(all).status, transform: fmt(all).transform, reason: all.reason,
    };
  });
}

function vectors() {
  const xs = SEGMENTS.flatMap((s) => [s[0], s[2]]);
  const ys = SEGMENTS.flatMap((s) => [s[1], s[3]]);
  return {
    layers: [{ name: "SYMBOL" }, { name: "TEXT" }],
    segments: [...SEGMENTS],
    texts: [...TEXTS],
    bounds: { minX: Math.min(...xs), minY: Math.min(...ys, 26), maxX: Math.max(...xs), maxY: Math.max(...ys) },
  };
}


const COLUMNS = [
  { key: "mark", label: "MARK" },
  { key: "drawn", label: "AS DRAWN" },
  { key: "segments", label: "SEGMENTS" },
  { key: "nothingAllowed", label: "NOTHING ALLOWED" },
  { key: "allAllowed", label: "ALL ALLOWED" },
  { key: "transform", label: "TRANSFORM" },
  { key: "reason", label: "WHY" },
];

/** Model millimetres per PDF point at 1:50. */
const MM_PER_PT = (25.4 / 72) * 50;

/** Sheet G-958: the linked marks page, the plan it is shown in, and what the read says about each candidate. */
export function showcaseVectorMarksSheet(): Command[] {
  const v = vectors();
  const crop = {
    min: { x: VECTOR_MARKS_AT.x + (v.bounds.minX - 15) * MM_PER_PT, y: VECTOR_MARKS_AT.y + (v.bounds.minY - 10) * MM_PER_PT },
    max: { x: VECTOR_MARKS_AT.x + (v.bounds.maxX + 15) * MM_PER_PT, y: VECTOR_MARKS_AT.y + (v.bounds.maxY + 10) * MM_PER_PT },
  };
  return [
    {
      type: "create_view", viewId: VECTOR_MARKS_PLAN_VIEW, name: "Linked E-601 device marks", viewType: "floor_plan", crop,
      props: { level: "Level 1", discipline: "general", scale: 24, showLineCodes: false },
    } as Command,
    {
      type: "place_underlay",
      underlayId: VECTOR_MARKS_UNDERLAY,
      levelId: "L1",
      source: { format: "pdf", provider: "local.cad", ref: "showcase/E-601 Device Marks.pdf", page: 1, name: "E-601 Device Marks.pdf" },
      placement: { kind: "level", levelId: "L1" },
      viewOnlyId: VECTOR_MARKS_PLAN_VIEW,
      displayMode: "background",
      colorMode: "preserve",
      calibration: { method: "stated_scale", scale: "1:50" },
      modelAt: { ...VECTOR_MARKS_AT },
      vectors: v,
      locked: true,
    } as Command,
    {
      type: "create_view", viewId: VECTOR_MARKS_TABLE, name: "Marks compared with A", viewType: "schedule",
      props: {
        discipline: "general",
        scheduleV2: {
          name: "IS EACH MARK A COPY OF MARK A?",
          source: { kind: "static", columns: COLUMNS.map((c) => ({ ...c })), rows: showcaseVectorMarkRows() },
          columns: COLUMNS.map((c) => ({ id: c.key, kind: "field" as const, path: c.key, heading: c.label })),
          filters: [], sort: [], groups: [], grandTotals: false, itemize: true,
          presentation: { kind: "list" },
          display: { textSizeMm: 2, emptyText: "—" },
          footerNotes: [
            "documents.reviewUnderlayVectorMarks compares the stored PDF segments exactly, in thousandths of a point: no snapping or simplifying.",
            "A moved copy always matches. A turned, scaled or mirrored copy is \"needs opt in\" until the script allows that transform. Scale is checked from 0.5x to 2x.",
          ],
        },
      },
    } as Command,
    { type: "create_sheet", sheetId: VECTOR_MARKS_SHEET, number: "G-958", name: "PDF SYMBOL MATCHES", discipline: "general", group: "General", sortOrder: 958, titleBlock: "ansi_b_mutinybim" },
    {
      type: "create_text_note", itemId: "note-g958-vector-marks", ownerId: VECTOR_MARKS_SHEET, at: { x: 19, y: 20 }, width: 320, textSize: 2.4,
      paragraphs: [
        { runs: [{ text: "SHOWCASE: IS THIS PDF MARK A COPY OF THE ONE I PICKED? (PLAN AND TABLE BELOW)", bold: true }] },
        { runs: [{ text: "E-601 is a vector PDF linked on Level 1 and shown only in this plan. Mark A is the exemplar. B to F are candidates: moved, turned, scaled, mirrored, and one with its apex moved." }] },
        { runs: [{ text: "documents.reviewUnderlayVectorMarks takes the segments of two marks and says match, needs opt in, no match or unavailable, with the reason. It counts and places nothing. The review-vector-mark-transforms example reads the same page." }] },
      ],
    },
    { type: "place_viewport", viewportId: "vp-g958-vector-marks", sheetId: VECTOR_MARKS_SHEET, viewId: VECTOR_MARKS_PLAN_VIEW, center: { x: 182, y: 95 }, scale: 24 },
    { type: "place_viewport", viewportId: "vp-g958-vector-marks-table", sheetId: VECTOR_MARKS_SHEET, viewId: VECTOR_MARKS_TABLE, center: { x: 180, y: 205 }, title: "none" },
  ];
}
