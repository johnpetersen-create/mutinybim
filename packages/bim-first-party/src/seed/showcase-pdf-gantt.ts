// SPDX-License-Identifier: Apache-2.0
import type { Command, ModelState } from "@permitzip/bim-kernel";
import { pdfGanttSourceOf, reviewPdfGantt, type PdfGanttPageRegion, type PdfGanttReview } from "@permitzip/bim-kernel/schedules";

/**
 * G-949 (#2357): a programme read from a PDF Gantt chart by dates a person confirmed on the page.
 *
 * A synthetic one-page programme, a vector PDF at 1:50, is linked on Level 2 well east of the building and shown only
 * in the sheet's own plan. Three bands: Survey and Slab pour, whose ends sit on printed week lines, and Equipment
 * delivery, whose bar runs past the last printed week, so its end stays pending. The layout below is what a person
 * would write after reading the page; the table is `reviewPdfGantt` run on it against the linked page while the seed
 * runs (the script kit's `documents.reviewPdfGantt`, example `pdf-gantt-anchors`). Nothing reads the bars: every date
 * in the table is one the layout states.
 */
export const PDF_GANTT_SHEET = "sheet-g949-pdf-gantt";
export const PDF_GANTT_PLAN = "view-g949-pdf-gantt-page";
export const PDF_GANTT_TABLE = "sched-g949-pdf-gantt";
export const PDF_GANTT_UNDERLAY = "underlay-g949-programme";
/** The saved digest of the synthetic programme page (a fixed placeholder, like the other synthetic Showcase pages). */
export const PDF_GANTT_DIGEST = `sha256:${"6d0a".repeat(16)}`;
/** Where the page's PDF origin lands in the model, in millimetres. */
const AT = { x: 1_180_000, y: -760_000 } as const;
const PT_MM = (25.4 / 72) * 50;

/** The printed page, in PDF points with y up. */
const PAGE = { width: 480, height: 160 } as const;
const WEEK_X = [120, 200, 280, 360, 440] as const;
const WEEKS = ["02 FEB", "09 FEB", "16 FEB", "23 FEB", "02 MAR"] as const;
const BANDS = [
  { id: "survey", label: "Survey", y: 95, from: 120, to: 200 },
  { id: "slab-pour", label: "Slab pour", y: 70, from: 200, to: 360 },
  { id: "equipment-delivery", label: "Equipment delivery", y: 45, from: 280, to: 450 },
] as const;

/** A small box around one bar end, as fractions of the page from its top left. */
function at(x: number, y: number): PdfGanttPageRegion {
  const f = (n: number) => Math.round(n * 1000) / 1000;
  return { kind: "pdf_page", page: 1, region: { left: f((x - 6) / PAGE.width), top: f(1 - (y + 8) / PAGE.height), right: f((x + 6) / PAGE.width), bottom: f(1 - (y - 8) / PAGE.height) } };
}

/** The layout a person writes after reading the page: two bands confirmed, one end still pending. */
export const PDF_GANTT_LAYOUT = {
  source: { underlayId: PDF_GANTT_UNDERLAY },
  rows: [
    { id: "survey", label: "Survey", start: { state: "confirmed", locator: at(120, 95), date: "2026-02-02" }, endExclusive: { state: "confirmed", locator: at(200, 95), date: "2026-02-09" } },
    { id: "slab-pour", label: "Slab pour", start: { state: "confirmed", locator: at(200, 70), date: "2026-02-09" }, endExclusive: { state: "confirmed", locator: at(360, 70), date: "2026-02-23" } },
    { id: "equipment-delivery", label: "Equipment delivery", start: { state: "confirmed", locator: at(280, 45), date: "2026-02-16" }, endExclusive: { state: "pending", locator: at(450, 45) } },
  ],
} as const;

const COLUMNS = [
  { key: "label", label: "BAND" },
  { key: "id", label: "ROW ID" },
  { key: "start", label: "START" },
  { key: "end", label: "END (EXCLUSIVE)" },
  { key: "status", label: "STATUS" },
  { key: "note", label: "WAITING FOR / REASON" },
];

/** The table's rows, straight from the review. */
export function pdfGanttTableRows(review: PdfGanttReview): { label: string; id: string; start: string; end: string; status: string; note: string }[] {
  return review.rows.map((row) => ({
    label: row.label ?? "—",
    id: row.id ?? `row ${row.index}`,
    start: row.start ?? "",
    end: row.endExclusive ?? "",
    status: row.status.toUpperCase(),
    note: row.reason ?? (row.pending ?? []).map((name) => (name === "start" ? "start date" : "end date")).join(", "),
  }));
}

/** The review the sheet prints: the layout above, checked against the linked page on this model. */
export function showcasePdfGanttReview(model: ModelState): PdfGanttReview {
  const source = pdfGanttSourceOf(model.elements[PDF_GANTT_UNDERLAY]);
  if (!source || source.sourceDigest !== PDF_GANTT_DIGEST) throw new Error("G-949 needs the programme page used to confirm its dates.");
  return reviewPdfGantt({ rows: PDF_GANTT_LAYOUT.rows }, source);
}

/** Sheet G-949: the linked programme page, and the bands read from it by confirmed dates. */
export function showcasePdfGanttPlate(model: ModelState, run: (m: ModelState, commands: readonly Command[]) => ModelState): ModelState {
  const { width, height } = PAGE;
  const rect = (x0: number, y0: number, x1: number, y1: number): [number, number, number, number, number][] =>
    [[x0, y0, x1, y0, 1], [x1, y0, x1, y1, 1], [x1, y1, x0, y1, 1], [x0, y1, x0, y0, 1]];
  const segments: [number, number, number, number, number][] = [
    ...rect(0, 0, width, height).map(([a, b, c, d]): [number, number, number, number, number] => [a, b, c, d, 0]),
    [0, 128, width, 128, 0],
    ...WEEK_X.map((x): [number, number, number, number, number] => [x, 20, x, 128, 0]),
    ...BANDS.flatMap((band) => rect(band.from, band.y - 6, band.to, band.y + 6)),
  ];
  const texts = [
    { x: 10, y: 140, text: "PROGRAMME, ISSUE 1 (SYNTHETIC, FOR THE SHOWCASE)", height: 9, layerIndex: 2 },
    ...WEEK_X.map((x, i) => ({ x: x + 3, y: 116, text: WEEKS[i] ?? "", height: 7, layerIndex: 2 })),
    ...BANDS.map((band) => ({ x: 10, y: band.y - 3, text: band.label.toUpperCase(), height: 7, layerIndex: 2 })),
  ];
  const linked = run(model, [
    {
      type: "create_view", viewId: PDF_GANTT_PLAN, name: "Linked programme page", viewType: "floor_plan",
      crop: { min: { x: AT.x - 500, y: AT.y - 500 }, max: { x: AT.x + width * PT_MM + 500, y: AT.y + height * PT_MM + 500 } },
      props: { level: "Level 2", discipline: "architecture", scale: 48 },
    },
    {
      type: "place_underlay", underlayId: PDF_GANTT_UNDERLAY, levelId: "L2",
      source: { format: "pdf", provider: "local.cad", ref: "showcase/Programme issue 1 (synthetic).pdf", page: 1, name: "Programme issue 1 (synthetic).pdf", sourceDigest: PDF_GANTT_DIGEST },
      placement: { kind: "level", levelId: "L2" }, viewOnlyId: PDF_GANTT_PLAN, displayMode: "background", colorMode: "preserve",
      calibration: { method: "stated_scale", scale: "1:50" }, modelAt: { ...AT },
      vectors: {
        layers: [{ name: "G-GRID", color: "#64748b" }, { name: "G-BAR", color: "#0f172a" }, { name: "G-ANNO", color: "#334155" }],
        segments,
        texts,
        bounds: { minX: 0, minY: 0, maxX: width, maxY: height },
      },
      opacityPct: 90, locked: true,
    },
  ] as Command[]);
  const review = showcasePdfGanttReview(linked);
  return run(linked, [
    {
      type: "create_view", viewId: PDF_GANTT_TABLE, name: "Programme bands read by confirmed dates", viewType: "schedule",
      props: {
        discipline: "general",
        scheduleV2: {
          name: "PROGRAMME BANDS BY CONFIRMED DATES (documents.reviewPdfGantt)",
          source: { kind: "static", columns: COLUMNS.map((c) => ({ ...c })), rows: pdfGanttTableRows(review) },
          columns: COLUMNS.map((c) => ({ id: c.key, kind: "field" as const, path: c.key, heading: c.label })),
          filters: [], sort: [], groups: [], grandTotals: false, itemize: true,
          presentation: { kind: "list" },
          display: { textSizeMm: 2.2, emptyText: "—" },
          footerNotes: [review.summary, "Every date is one a person read on the page and wrote in the layout. Nothing reads the bars."],
        },
      },
    },
    { type: "create_sheet", sheetId: PDF_GANTT_SHEET, number: "G-949", name: "PDF GANTT CHART", discipline: "general", group: "Coordination", sortOrder: 949, titleBlock: "ansi_b_mutinybim" },
    {
      type: "create_text_note", itemId: "note-g949-pdf-gantt", ownerId: PDF_GANTT_SHEET, at: { x: 19, y: 21 }, width: 320, textSize: 2.5,
      paragraphs: [
        { runs: [{ text: "A PROGRAMME FROM A PDF GANTT, BY DATES A PERSON CONFIRMED ON THE PAGE", bold: true }] },
        { runs: [{ text: "The contractor's programme came as a PDF (plan, below the table; synthetic). A person wrote one row per band: where on the page each end sits and the date read there, or pending when the page does not say. Equipment delivery runs past the last printed week, so its end is pending." }] },
        { runs: [{ text: "Run the pdf-gantt-anchors script example to get the same review. It reads no pixels, guesses no dates and edits nothing, so there is nothing to approve. Turning confirmed bands into construction stages is a later step." }] },
      ],
    },
    { type: "place_viewport", viewportId: "vp-g949-pdf-gantt-page", sheetId: PDF_GANTT_SHEET, viewId: PDF_GANTT_PLAN, center: { x: 128, y: 170 }, scale: 48 },
    { type: "place_viewport", viewportId: "vp-g949-pdf-gantt", sheetId: PDF_GANTT_SHEET, viewId: PDF_GANTT_TABLE, center: { x: 175, y: 92 }, title: "none" },
  ] as Command[]);
}
