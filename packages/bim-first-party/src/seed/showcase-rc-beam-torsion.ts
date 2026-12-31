// SPDX-License-Identifier: Apache-2.0
import type { Command } from "@permitzip/bim-kernel";
import { RC_BEAM_TORSION_SHEET_ID } from "@permitzip/bim-pack-structural";

/**
 * S-705: the ACI 318-19 torsion check as a live block, on a beam with a flange
 * so thin that counting it would lower Acp^2/pcp. The block says it was left out.
 * The inputs are synthetic and describe no building drawn in this model.
 */

export const RC_BEAM_TORSION_SHOWCASE_SHEET = "sheet-s705-torsion-flange";
export const RC_BEAM_TORSION_SHOWCASE_BLOCK = "calc-s705-torsion-flange";
export const RC_BEAM_TORSION_SHOWCASE_NOTE = "note-s705-torsion-flange";

export const RC_BEAM_TORSION_SHOWCASE_OPTIONS = {
  mark: "Synthetic beam, thin flange",
  web_width_in: 12, total_depth_in: 24, effective_depth_in: 21.5,
  flange_width_in: 36, flange_thickness_in: 2, flange_sides: 1,
  fc_psi: 4000, vu_kips: 20, tu_kip_ft: 30, torsion_type: "compatibility",
  provided_stirrup_spacing_in: 5, provided_stirrup_leg_area_in2: 0.2,
  provided_al_in2: 2, provided_al_bar_dia_in: 0.5, provided_al_spacing_in: 9,
  material_source: "Synthetic value for the Showcase",
} as const;

export function showcaseRcBeamTorsionSheet(): readonly Command[] {
  return [
    { type: "create_sheet", sheetId: RC_BEAM_TORSION_SHOWCASE_SHEET, number: "S-705", name: "CONCRETE BEAM TORSION", discipline: "structure", group: "Structural", sortOrder: 379.9, titleBlock: "ansi_b_mutinybim" },
    {
      type: "create_text_note", itemId: RC_BEAM_TORSION_SHOWCASE_NOTE, ownerId: RC_BEAM_TORSION_SHOWCASE_SHEET, at: { x: 19, y: 20 }, width: 112, textSize: 2.4,
      paragraphs: [
        { runs: [{ text: "SHOWCASE: A THIN FLANGE IN A TORSION CHECK", bold: true }] },
        { runs: [{ text: "The slab extends 36 in past one face of the beam. At 2 in thick, only 8 in of the overhang enters the comparison. It adds too little area for the extra perimeter." }] },
        { runs: [{ text: "ACI 318-19 9.2.4.4 leaves a flange like that out, so the block checks the web alone and says so." }] },
        { runs: [{ text: "SYNTHETIC CASE: every size, strength and force is typed on the block. They describe no building drawn in this model.", bold: true }] },
        { runs: [{ text: "Change the slab thickness to 6 in. The block now counts an 18 in overhang and updates the design torque." }] },
        { runs: [{ text: "Run it: structural.rcBeamTorsion gives the same answer, and structural.rcBeamTorsionBlock with documents.placeCalcBlock puts this block on a sheet." }] },
      ],
    },
    {
      type: "add_field_block", itemId: RC_BEAM_TORSION_SHOWCASE_BLOCK, sheetId: RC_BEAM_TORSION_SHOWCASE_SHEET, at: { x: 138, y: 20 }, textSize: 2.0,
      block: { template: "Concrete beam torsion (ACI 318-19)", title: "CONCRETE BEAM TORSION (SYNTHETIC CASE)", calc: { template: RC_BEAM_TORSION_SHEET_ID, options: { ...RC_BEAM_TORSION_SHOWCASE_OPTIONS } } },
    },
  ];
}
