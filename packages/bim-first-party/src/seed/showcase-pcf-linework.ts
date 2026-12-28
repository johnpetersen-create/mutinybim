// SPDX-License-Identifier: Apache-2.0
import type { Command } from "@permitzip/bim-kernel";

export const PCF_LINEWORK_SHEET = "sheet-p118-pcf-linework";
export const PCF_LINEWORK_BLOCK = "block-p118-pcf-linework";
/** The linked plant-area drawing whose frame places the PCF's pipes. */
export const PCF_LINEWORK_DRAWING = "p118-plant-area-dxf";
/** Where the drawing's 0,0 lands in the model: away from the campus and every other sheet's drawing. */
export const PCF_LINEWORK_AT = { x: -320_000, y: 720_000 } as const;

/**
 * A short synthetic PCF, as an Isogen-style export writes it: one pipeline in
 * millimetres with bore in inches, three straight pipes, an elbow (not read
 * yet) and a pipe whose end point is malformed (reported, not guessed).
 */
export const PCF_LINEWORK_TEXT = [
  "ISOGEN-FILES ISOGEN.FLS",
  "UNITS-BORE INCH",
  "UNITS-CO-ORDS MM",
  "PIPELINE-REFERENCE CW-118",
  "PIPE",
  "    END-POINT 1000 2000 3000 4",
  "    END-POINT 7000 2000 3000 4",
  "    ITEM-CODE PIPE-4-CS",
  "ELBOW",
  "    END-POINT 7000 2000 3000 4",
  "    END-POINT 7152 2152 3000 4",
  "PIPE",
  "    END-POINT 7152 2152 3000 4",
  "    END-POINT 7152 6152 3000 4",
  "PIPE",
  "    END-POINT 7152 6152 3000 2",
  "    END-POINT 7152 6152 6000 2",
  "PIPE",
  "    END-POINT 7152 6152 6000 2",
  "    END-POINT 7152 6152 NORTH 2",
  "MATERIALS",
  "ITEM-CODE PIPE-4-CS",
  "    DESCRIPTION PIPE, CARBON STEEL (ILLUSTRATIVE)",
].join("\n");

/**
 * P-118 (#2388): straight pipes read from a PCF piping file as reference
 * linework, nothing placed. A hidden, calibrated plant-area DXF on Level 1
 * gives the frame; a live `pcf_linework` block (the read
 * `documents.pcfLinework` makes) reads the stored text through that frame each
 * time the sheet draws, so moving the drawing reprints the model coordinates
 * and deleting it prints why.
 */
export function showcasePcfLineworkSheet(): readonly Command[] {
  const SHEET = PCF_LINEWORK_SHEET;
  return [
    {
      type: "place_underlay", underlayId: PCF_LINEWORK_DRAWING, levelId: "L1",
      source: { format: "dxf", provider: "local.cad", ref: "showcase/P-118_CW-118_plant_area_synthetic.dxf", name: "P-118_CW-118_plant_area_synthetic.dxf" },
      placement: { kind: "level", levelId: "L1" },
      displayMode: "background", colorMode: "halftone", opacityPct: 50,
      calibration: { method: "cad_units", unit: "mm" },
      modelAt: { ...PCF_LINEWORK_AT },
      vectors: {
        cadUnit: "mm",
        layers: [{ name: "P-GRID", color: "#64748b", visible: true }],
        segments: [[0, 0, 10_000, 0, 0], [0, 0, 0, 8000, 0]],
        bounds: { minX: 0, minY: 0, maxX: 10_000, maxY: 8000 },
      },
    },
    { type: "edit_underlay", underlayId: PCF_LINEWORK_DRAWING, hidden: true },
    { type: "create_sheet", sheetId: SHEET, number: "P-118", name: "PCF PIPE RUNS", discipline: "plumbing", group: "Plumbing", sortOrder: 618, titleBlock: "iso_a2_mutinybim" },
    {
      type: "create_text_note", itemId: "note-p118-pcf-linework", ownerId: SHEET, at: { x: 19, y: 21 }, width: 318, textSize: 2.5,
      paragraphs: [
        { runs: [{ text: "PIPING READ FROM A PCF FILE AS REFERENCE LINEWORK: STRAIGHT PIPES ONLY, NOTHING PLACED.  /  SYNTHETIC", bold: true }] },
        { runs: [{ text: "The table reads pipeline CW-118 from a short synthetic PCF each time the sheet prints, with the same read as documents.pcfLinework. Each straight pipe shows its line in the file, its end points in model millimetres and its nominal bore as written and in mm. The file's coordinate and bore units are kept separate and never assumed." }] },
        { runs: [{ text: "The pipes are placed through the frame of the linked plant-area drawing on Level 1 (P-118_CW-118_plant_area_synthetic.dxf, hidden): its origin lands on the drawing's model origin. Move or recalibrate the drawing and the coordinates reprint; delete it and the table says so." }] },
        { runs: [{ text: "Not read, by count and line: the elbow (fittings come later) and a pipe whose end point is malformed. Nothing is guessed. Run the pcf-linework example to read a PCF from a script." }] },
      ],
    },
    {
      type: "add_field_block", itemId: PCF_LINEWORK_BLOCK, sheetId: SHEET, at: { x: 19, y: 70 }, textSize: 2.2,
      block: {
        template: "CW-118 PCF reference linework",
        title: "CW-118 PCF REFERENCE LINEWORK",
        table: { kind: "pcf_linework", title: "CW-118 PCF REFERENCE LINEWORK", text: PCF_LINEWORK_TEXT, underlayId: PCF_LINEWORK_DRAWING },
      },
    },
  ];
}
