// SPDX-License-Identifier: Apache-2.0
import type { Command, ScenarioOverlay } from "@permitzip/bim-kernel";
import { DESIGN_OPTION_SHEET_ID } from "@permitzip/bim-pack-thermal";

/**
 * G-975: design options side by side. Two options over the Showcase as it
 * stands: triple glazing on every window, and RTU-1 run as a heat pump. The
 * table is a live calculation block: each time the sheet is drawn, energy
 * (the analytical annual estimate), quantity changes and the rows that can't
 * be compared are read from the model, so editing a window or the unit
 * reprints it and an undo prints it as before. First cost reads "not
 * compared": prices are private and a shared sheet has no reader. Carbon and
 * maintenance read "not compared" until MutinyBIM has data for them.
 */

export const DESIGN_OPTIONS_SHEET = "sheet-g975-design-options";
export const DESIGN_OPTIONS_BLOCK = "calc-g975-design-options";
export const DESIGN_OPTIONS_NOTE = "note-g975-design-options";

/** The two options, as stored overlays. Selectors keep each one short enough for a block option. */
export const DESIGN_OPTIONS: readonly [ScenarioOverlay, ScenarioOverlay] = [
  {
    scenario: { id: "triple-glazing", label: "Triple glazing", kind: "alternative" },
    selectors: [{ where: { classId: "arch.window" }, values: { "architecture.thermal_transmittance": 1.0, "architecture.shgc": 0.25 } }],
  },
  {
    scenario: { id: "heat-pump-b", label: "Heat pump B (RTU-1)", kind: "alternative" },
    overrides: [{ elementId: "rtu-1", values: { cooling_cop: 4.4, heating_cop: 3.6 } }],
  },
];

/** The sheet, its note and the live block. */
export function showcaseDesignOptionsSheet(): readonly Command[] {
  const options = Object.fromEntries(DESIGN_OPTIONS.map((o, i) => [`option${i + 1}`, JSON.stringify(o)]));
  return [
    { type: "create_sheet", sheetId: DESIGN_OPTIONS_SHEET, number: "G-975", name: "DESIGN OPTIONS SIDE BY SIDE", discipline: "general", group: "General", sortOrder: 975, titleBlock: "ansi_b_mutinybim" },
    {
      type: "create_text_note", itemId: DESIGN_OPTIONS_NOTE, ownerId: DESIGN_OPTIONS_SHEET, at: { x: 19, y: 20 }, width: 120, textSize: 2.5,
      paragraphs: [
        { runs: [{ text: "SHOWCASE: DESIGN OPTIONS SIDE BY SIDE", bold: true }] },
        { runs: [{ text: "The model as it stands against two options: triple glazing on every window (U 1.0 W/m²K, SHGC 0.25) and RTU-1 run as a heat pump (cooling COP 4.4, heating COP 3.6)." }] },
        { runs: [{ text: "The table is live. Each column reads the same model: energy from the analytical annual estimate, then the elements and quantities each option changes. Edit a window or RTU-1 and it reprints." }] },
        { runs: [{ text: "Anything that can't be read for a column says \"not compared\" and why, never zero. First cost, carbon factors and maintenance rates stay private to the caller through checks.compareOptions; handover maintenance reads modeled asset care when compared parts carry it." }] },
        { runs: [{ text: "Ranked per metric only. There is no blended score." }] },
        { runs: [{ text: "IF THE TENDER REQUIRES THESE IN ORDER", bold: true }] },
        { runs: [{ text: `Save Main. Make a copy for ${DESIGN_OPTIONS[0].scenario.label}. From its saved revision make a second copy adding ${DESIGN_OPTIONS[1].scenario.label}.` }] },
        { runs: [{ text: "Use the saved ids and revisions in ordered-variants. Choose neither, glazing alone or both. Heat pump alone skips a step. Only a reader with access to each chosen copy can verify the sequence." }] },
        { runs: [{ text: "Run it: checks.compareOptions(ctx, { options, cost: { source } }) prices the options with your own book; documents.placeOptionComparison puts this table on a sheet. The design-options-side-by-side example runs both." }] },
      ],
    },
    {
      type: "add_field_block", itemId: DESIGN_OPTIONS_BLOCK, sheetId: DESIGN_OPTIONS_SHEET, at: { x: 150, y: 20 }, textSize: 1.9,
      block: { template: "Design options side by side", title: "DESIGN OPTIONS SIDE BY SIDE", calc: { template: DESIGN_OPTION_SHEET_ID, options } },
    },
  ];
}
