// SPDX-License-Identifier: Apache-2.0
import type { Command } from "@permitzip/bim-kernel";
import { RC_BEAM_SHEET_ID } from "@permitzip/bim-pack-structural";

/**
 * S-704: the ACI 318-19 concrete beam check as a live block, on a beam that
 * needs minimum stirrups and has none. Strength is fine, so the block prints
 * NOT PROVEN for the stirrups and for the beam, never a pass.
 * The inputs are synthetic and describe no building drawn in this model.
 */

export const RC_BEAM_SHOWCASE_SHEET = "sheet-s704-concrete-beam";
export const RC_BEAM_SHOWCASE_BLOCK = "calc-s704-concrete-beam";
export const RC_BEAM_SHOWCASE_NOTE = "note-s704-concrete-beam";

const SOURCE = "Synthetic value for the Showcase";

export const RC_BEAM_SHOWCASE_OPTIONS = {
  mark: "Synthetic beam, no stirrups",
  bw_in: 14, h_in: 24, d_in: 21.5,
  fc_psi: 4000, fc_psi_source: SOURCE,
  fy_psi: 60000, fy_psi_source: SOURCE,
  as_in2: 3,
  mu_kip_ft: 100,
  vu_kip: 18,
} as const;

export function showcaseRcBeamSheet(): readonly Command[] {
  return [
    { type: "create_sheet", sheetId: RC_BEAM_SHOWCASE_SHEET, number: "S-704", name: "CONCRETE BEAM STIRRUPS", discipline: "structure", group: "Structural", sortOrder: 379.8, titleBlock: "ansi_b_mutinybim" },
    {
      type: "create_text_note", itemId: RC_BEAM_SHOWCASE_NOTE, ownerId: RC_BEAM_SHOWCASE_SHEET, at: { x: 19, y: 20 }, width: 112, textSize: 2.4,
      paragraphs: [
        { runs: [{ text: "SHOWCASE: MINIMUM STIRRUPS IN A CONCRETE BEAM", bold: true }] },
        { runs: [{ text: "This beam is strong enough in bending and shear, but its shear is high enough that ACI 318-19 9.6.3.1 asks for minimum stirrups, and it has none." }] },
        { runs: [{ text: "ACI excuses a few kinds of beam, such as joists. The inputs can't show that this is one, so the block says NOT PROVEN, not PASS. A script reads INCOMPLETE." }] },
        { runs: [{ text: "SYNTHETIC CASE: every size, strength and force is typed on the block. They describe no building drawn in this model.", bold: true }] },
        { runs: [{ text: "Add #3 stirrups at 8 in and the same beam passes. Stirrup steel above 60,000 psi counts as 60,000 psi." }] },
        { runs: [{ text: "Run it: structural.rcBeamCheck gives the same answer, and structural.rcBeamBlock with documents.placeCalcBlock puts this block on a sheet." }] },
      ],
    },
    {
      type: "add_field_block", itemId: RC_BEAM_SHOWCASE_BLOCK, sheetId: RC_BEAM_SHOWCASE_SHEET, at: { x: 138, y: 20 }, textSize: 1.6,
      block: { template: "Concrete beam check (ACI 318-19)", title: "CONCRETE BEAM CHECK (SYNTHETIC CASE)", calc: { template: RC_BEAM_SHEET_ID, options: { ...RC_BEAM_SHOWCASE_OPTIONS } } },
    },
  ];
}
