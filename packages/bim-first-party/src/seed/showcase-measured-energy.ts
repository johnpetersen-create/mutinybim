// SPDX-License-Identifier: Apache-2.0
import type { Command } from "@permitzip/bim-kernel";
import { ENERGY_PERFORMANCE_SHEET, MEASURED_ENERGY_SHEET_ID, measuredEnergyBlockOptions, type MeasuredSeries } from "@permitzip/bim-pack-thermal";

/**
 * M-330: measured against predicted energy, month by month (#2297). Two
 * made-up utility years, labelled as synthetic: the electric service meter
 * (not modelled, so named by label) and gas meter GM-1 (a meter in the
 * model, read by id). Each block is a live calculation: the prediction is the
 * model's analytical annual estimate, read each time the sheet is drawn, so
 * an edit to a window or a unit reprints it and an undo prints it as before;
 * renaming GM-1 reprints the gas block too. July's electricity bill is
 * missing, so July prints as not compared. The estimate uses typical-year
 * weather and the bills are from 2026, so both blocks flag the weather.
 */

export const MEASURED_ENERGY_SHEET = "sheet-m330-measured-energy";
export const MEASURED_ENERGY_NOTE = "note-m330-measured-energy";
export const MEASURED_ELECTRICITY_BLOCK = "calc-m330-electricity";
export const MEASURED_GAS_BLOCK = "calc-m330-gas";

const year = (values: readonly (number | null)[]) => Object.fromEntries(values.map((v, i) => [`2026-${String(i + 1).padStart(2, "0")}`, v]));

/** The electric service meter's synthetic 2026. July's bill is missing. */
export const SHOWCASE_ELECTRICITY_2026: MeasuredSeries = {
  meter: "Electric service meter at MDP (synthetic)",
  fuel: "electricity",
  unit: "kWh",
  source: "utility-export-2026.csv (synthetic)",
  months: {
    ...year([3120, 3050, 3610, 4390, 5820, 7350, null, 8010, 6020, 4400, 3330, 3150]),
    "2026-02": { value: 3050, source: "bill-2026-02.pdf#p2 (synthetic)" },
  },
};

/** Gas meter GM-1's synthetic 2026, in therms. */
export const SHOWCASE_GAS_2026: MeasuredSeries = {
  meter: { element: "gm-1" },
  fuel: "natural_gas",
  unit: "therm",
  source: "gas-bills-2026.pdf (synthetic)",
  months: year([410, 350, 268, 131, 52, 12, 11, 10, 31, 128, 262, 438]),
};

/** The sheet, its note and the two live blocks. */
export function showcaseMeasuredEnergySheet(): readonly Command[] {
  return [
    { type: "create_sheet", sheetId: MEASURED_ENERGY_SHEET, number: "M-330", name: "MEASURED AGAINST PREDICTED ENERGY", discipline: "mechanical", group: "Mechanical", sortOrder: 330, titleBlock: "ansi_b_mutinybim" },
    {
      type: "create_text_note", itemId: MEASURED_ENERGY_NOTE, ownerId: MEASURED_ENERGY_SHEET, at: { x: 19, y: 20 }, width: 74, textSize: 2.1,
      paragraphs: [
        { runs: [{ text: "SHOWCASE: MEASURED AGAINST PREDICTED ENERGY", bold: true }] },
        { runs: [{ text: "SYNTHETIC READINGS. Both utility years on this sheet are made up to show the comparison. They are not the Showcase's bills.", bold: true }] },
        { runs: [{ text: "Each table lines one meter's 2026 readings up against the model's analytical annual estimate, month by month in kWh: predicted, measured, measured less predicted, and percent." }] },
        { runs: [{ text: "The predicted column is live. It is read from the model each time the sheet is drawn: edit a window or a unit and it reprints. GM-1 is read from the model by id." }] },
        { runs: [{ text: "A month without a reading prints as not compared, never as zero. July's electricity bill is missing. Totals add only the months compared." }] },
        { runs: [{ text: "The estimate uses typical-year weather; the readings are from 2026. Each table says so. Nothing is adjusted for weather." }] },
        { runs: [{ text: "The estimate counts heating and water heating as natural gas, so GM-1 is compared with that part." }] },
        { runs: [{ text: "Run it: thermal.compareMeasured(ctx, { predicted, measured }) compares an energy run's own monthly results; documents.placeMeasuredEnergy puts a meter on a sheet. The measured-energy example runs both." }] },
      ],
    },
    {
      type: "add_field_block", itemId: "calc-m330-performance", sheetId: MEASURED_ENERGY_SHEET, at: { x: 19, y: 151 }, textSize: 1.45,
      block: { template: "Energy performance", title: "ENERGY PERFORMANCE", calc: { template: ENERGY_PERFORMANCE_SHEET.id }, graphics: { maxWidthMm: 74 } },
    },
    {
      type: "add_field_block", itemId: MEASURED_ELECTRICITY_BLOCK, sheetId: MEASURED_ENERGY_SHEET, at: { x: 99, y: 20 }, textSize: 1.3,
      block: { template: "Measured against predicted energy", title: "ELECTRICITY, 2026 (SYNTHETIC)", calc: { template: MEASURED_ENERGY_SHEET_ID, options: measuredEnergyBlockOptions(SHOWCASE_ELECTRICITY_2026) }, graphics: { maxWidthMm: 112 } },
    },
    {
      type: "add_field_block", itemId: MEASURED_GAS_BLOCK, sheetId: MEASURED_ENERGY_SHEET, at: { x: 217, y: 20 }, textSize: 1.3,
      block: { template: "Measured against predicted energy", title: "NATURAL GAS AT GM-1, 2026 (SYNTHETIC)", calc: { template: MEASURED_ENERGY_SHEET_ID, options: measuredEnergyBlockOptions(SHOWCASE_GAS_2026) }, graphics: { maxWidthMm: 112 } },
    },
  ];
}
