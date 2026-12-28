// SPDX-License-Identifier: Apache-2.0
import type { Command } from "@permitzip/bim-kernel";

/**
 * G-926: an IFC file of chosen pieces, not the whole model. Two samples from the Showcase campus share Level 1: the
 * studio's floor slab with one supply duct segment, and the data hall's mat slab with one cable tray segment. Each is
 * written to its own file by the `campus-ifc` script example. A file holds exactly the chosen slabs and run segments,
 * their storey and the site; the duct's insulation comes with it as a covering. The table's rows are checked against
 * real exports of the Showcase by the IFC tests, so they say what the files hold.
 */
const SHEET = "sheet-g926-ifc-chosen";
const TABLE = "view-g926-ifc-chosen";
const PLAN = "view-g926-ifc-chosen-plan";
export const IFC_CHOSEN_SHOWCASE_SHEET = SHEET;
export const IFC_CHOSEN_SHOWCASE_TABLE = TABLE;
export const IFC_CHOSEN_SHOWCASE_PLAN = PLAN;

/** The two samples, as the `campus-ifc` example names them. */
export const IFC_CHOSEN_SAMPLES = [
  { name: "studio", building: "Studio", elements: ["slab-l1-main", "sa-main-s3"], writtenAs: "IfcSlab, IfcDuctSegment and the duct's insulation as an IfcCovering" },
  { name: "data-hall", building: "Data hall", elements: ["slab-dh-l1", "show-hall-tray-s1"], writtenAs: "IfcSlab and IfcCableCarrierSegment" },
] as const;

/** Paper widths, mm: 295 in all, inside the ANSI B drawing area. */
const COLUMNS = [
  { key: "file", label: "FILE", widthMm: 40 },
  { key: "building", label: "BUILDING", widthMm: 25 },
  { key: "chosen", label: "CHOSEN IDS", widthMm: 60 },
  { key: "writtenAs", label: "WRITTEN AS", widthMm: 90 },
  { key: "context", label: "ALSO IN THE FILE", widthMm: 80 },
];

/** The table's rows: one per sample file. */
export function showcaseIfcChosenRows(): Record<string, string>[] {
  return IFC_CHOSEN_SAMPLES.map((s) => ({
    file: `${s.name}-sample.ifc`,
    building: s.building,
    chosen: s.elements.join(", "),
    writtenAs: s.writtenAs,
    context: "Level 1 storey and the site. No rooms, walls or other building.",
  }));
}

/** Sheet G-926: two IFC files of chosen slabs and run segments, one per building. */
export function showcaseIfcChosenSheet(): Command[] {
  const name = "IFC of chosen pieces: two samples";
  return [
    {
      type: "create_view", viewId: TABLE, name, viewType: "schedule",
      props: {
        discipline: "general",
        scheduleV2: {
          name,
          source: { kind: "static", columns: COLUMNS.map(({ key, label }) => ({ key, label })), rows: showcaseIfcChosenRows() },
          columns: COLUMNS.map((c) => ({ id: c.key, kind: "field" as const, path: c.key, heading: c.label, widthMm: c.widthMm })),
          filters: [], sort: [], groups: [], grandTotals: false, itemize: true,
          presentation: { kind: "list" },
          display: { textSizeMm: 1.6, emptyText: "—" },
          footerNotes: [
            "Refused in words, with nothing written: an id that isn't a slab or run segment, a copy inside a repeated group, a piece with no valid level, or a piece the writer couldn't write.",
            "A whole-model IFC export is unchanged.",
          ],
        },
      },
    },
    // Both buildings on Level 1, so a reader sees what each file leaves out.
    { type: "create_view", viewId: PLAN, name: "IFC of chosen pieces: Level 1, both buildings", viewType: "floor_plan", crop: { min: { x: -2000, y: -3000 }, max: { x: 73000, y: 25000 } }, props: {
      level: "Level 1", discipline: "architecture", showReferenceDisciplines: [],
      // At campus scale, room labels and section references hide the studio footprint.
      hiddenCategories: ["tags", "dimensions", "opening_tags", "run_labels", "part_marks", "space_labels", "explicit_tags", "grids", "rooms",
        "electrical_devices", "lighting_fixtures", "electrical_equipment", "air_terminal", "equipment", "pipe"],
    } },
    { type: "create_sheet", sheetId: SHEET, number: "G-926", name: "IFC OF CHOSEN PIECES", discipline: "general", group: "General", sortOrder: 926, titleBlock: "ansi_b_mutinybim" },
    {
      type: "create_text_note", itemId: "note-g926-ifc-chosen", ownerId: SHEET, at: { x: 19, y: 21 }, width: 320, textSize: 2.5,
      paragraphs: [
        { runs: [{ text: "SEND ONE PIECE, NOT THE CAMPUS: AN IFC FILE OF CHOSEN SLABS AND RUN SEGMENTS.", bold: true }] },
        { runs: [{ text: "Both buildings stand on Level 1. Run the campus-ifc script example and set write_files to write one file per building. Each holds only the chosen pieces, their storey and the site, written as they are in a full export." }] },
        { runs: [{ text: "In a script: documents.exportModel(ctx, { format: \"ifc\", scope: { elements: [\"slab-dh-l1\", \"show-hall-tray-s1\"] } })." }] },
      ],
    },
    { type: "place_viewport", viewportId: "vp-g926-ifc-chosen", sheetId: SHEET, viewId: TABLE, center: { x: 180, y: 72 }, title: "none" },
    { type: "place_viewport", viewportId: "vp-g926-ifc-chosen-plan", sheetId: SHEET, viewId: PLAN, center: { x: 180, y: 185 }, scale: 300, title: "none" },
    {
      type: "create_text_note", itemId: "note-g926-ifc-chosen-plan", ownerId: SHEET, at: { x: 30, y: 98 }, width: 300, textSize: 2.2,
      paragraphs: [
        { runs: [{ text: "LEVEL 1, BOTH BUILDINGS. LEFT: STUDIO, SLAB-L1-MAIN AND DUCT SA-MAIN-S3. RIGHT: DATA HALL, SLAB-DH-L1 AND TRAY SHOW-HALL-TRAY-S1.", bold: true }] },
        { runs: [{ text: "Each file takes one slab and one run segment from this plan. Everything else drawn here stays out of it." }] },
      ],
    },
  ];
}
