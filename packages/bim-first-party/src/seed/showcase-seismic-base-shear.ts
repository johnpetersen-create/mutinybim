// SPDX-License-Identifier: Apache-2.0
import type { Command } from "@permitzip/bim-kernel";
import { SEISMIC_BASE_SHEAR_SHEET_ID } from "@permitzip/bim-pack-structural";

/**
 * S-701 (#2318): the ASCE 7-22 equivalent lateral force base shear as a live
 * calculation block. Its inputs are the block's options, each table or site
 * value with its source; they are synthetic, labelled so, and describe no
 * building drawn in this model. The block prints the period, each limit on
 * Cs with the one that sets it, and V = Cs x W.
 */

export const SEISMIC_SHEET = "sheet-s701-seismic-base-shear";
export const SEISMIC_BLOCK = "calc-s701-seismic-base-shear";
export const SEISMIC_NOTE = "note-s701-seismic-base-shear";

const SITE = "Synthetic site value for the Showcase (use the project's hazard report)";
const TABLE = (where: string) => `${where} (example value)`;

/** The block's options: a 100 ft steel moment frame on a synthetic site, where the period limit (Eq. 12.8-3) sets Cs. */
export const SEISMIC_OPTIONS = {
  mark: "Synthetic 100 ft frame",
  sds_g: 1.0, sds_g_source: SITE,
  sd1_g: 0.6, sd1_g_source: SITE,
  s1_g: 0.5, s1_g_source: SITE,
  tl_s: 8, tl_s_source: SITE,
  r: 8, r_source: TABLE("ASCE 7-22 Table 12.2-1, steel special moment frame"),
  ie: 1.0, ie_source: TABLE("ASCE 7-22 Table 1.5-2, Risk Category II"),
  ct: 0.028, ct_source: TABLE("ASCE 7-22 Table 12.8-2, steel moment-resisting frame"),
  x: 0.8, x_source: TABLE("ASCE 7-22 Table 12.8-2, steel moment-resisting frame"),
  hn_ft: 100,
  w_kip: 6000,
} as const;

export function showcaseSeismicBaseShearSheet(): readonly Command[] {
  return [
    { type: "create_sheet", sheetId: SEISMIC_SHEET, number: "S-701", name: "SEISMIC BASE SHEAR (ASCE 7-22 ELF)", discipline: "structure", group: "Structural", sortOrder: 379.5, titleBlock: "ansi_b_mutinybim" },
    {
      type: "create_text_note", itemId: SEISMIC_NOTE, ownerId: SEISMIC_SHEET, at: { x: 19, y: 20 }, width: 120, textSize: 2.5,
      paragraphs: [
        { runs: [{ text: "SHOWCASE: SEISMIC BASE SHEAR", bold: true }] },
        { runs: [{ text: "The equivalent lateral force base shear of ASCE 7-22 12.8, as a live block. It works out the period, the seismic response coefficient Cs with each of its limits, and V = Cs x W." }] },
        { runs: [{ text: "SYNTHETIC CASE: the site values, the table coefficients, the height and the weight are typed on the block for illustration. They describe no building drawn in this model.", bold: true }] },
        { runs: [{ text: "Nothing is built in. Every site or table value goes in with its source, and the block prints that source beside it. A value without a source is refused. Leave out S1 and its floor reads \"not checked\", never zero." }] },
        { runs: [{ text: "Not checked here: whether ELF is permitted, redundancy, the vertical distribution of forces and drift. Compare the result with a hand calculation from the same inputs; the calc carries three worked by hand." }] },
        { runs: [{ text: "Run it: ctx.calc({ calc: \"struct.asce7_seismic_base_shear\", inputs }) gives the same numbers, and documents.placeCalcBlock puts this block on a sheet. The seismic-base-shear example runs both." }] },
      ],
    },
    {
      type: "add_field_block", itemId: SEISMIC_BLOCK, sheetId: SEISMIC_SHEET, at: { x: 150, y: 20 }, textSize: 1.9,
      block: { template: "Seismic base shear (ASCE 7-22 ELF)", title: "SEISMIC BASE SHEAR (SYNTHETIC CASE)", calc: { template: SEISMIC_BASE_SHEAR_SHEET_ID, options: { ...SEISMIC_OPTIONS } } },
    },
  ];
}
