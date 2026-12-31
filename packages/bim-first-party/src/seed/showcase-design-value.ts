// SPDX-License-Identifier: Apache-2.0
import type { Command } from "@permitzip/bim-kernel";
import { DESIGN_VALUE_SHEET_ID } from "@permitzip/bim-pack-thermal";
import { DESIGN_OPTIONS } from "./showcase-design-options";

/**
 * G-977: a design value report. Two Showcase decisions, each a Storybook
 * record, with the change it made: triple glazing on every window, and RTU-1
 * run as a heat pump, both from the model as it stands. The table is a live
 * calculation block: each time the sheet is drawn, the elements and
 * quantities each decision changes, its annual energy change (the analytical
 * annual estimate) and its energy cost at the made-up prices on the block are
 * read from the model, so an edit to a window or the unit reprints it and an
 * undo prints it as before. The block opts in to amounts and the note labels
 * the prices made up. First cost, and so payback, read "not compared":
 * prices are private and a shared sheet has no reader. Carbon reads "not
 * compared" until #2147.
 */

export const DESIGN_VALUE_SHEET = "sheet-g977-design-value";
export const DESIGN_VALUE_BLOCK = "calc-g977-design-value";
export const DESIGN_VALUE_NOTE = "note-g977-design-value";
export const DESIGN_VALUE_RECORDS = ["det-g977-glazing", "det-g977-heat-pump"] as const;
/** Made-up prices, labelled so on the sheet. */
export const DESIGN_VALUE_PRICE = { currency: "USD", electricityPerKwh: 0.14, fuelPerKwh: 0.04 } as const;

/** The two decisions as the block stores them: each from the model as it stands to one G-975 option. */
export const DESIGN_VALUE_DECISIONS = [
  { recordId: DESIGN_VALUE_RECORDS[0], from: "model", to: DESIGN_OPTIONS[0] },
  { recordId: DESIGN_VALUE_RECORDS[1], from: "model", to: DESIGN_OPTIONS[1] },
] as const;

/** The two decision records, the sheet, its note and the live block. */
export function showcaseDesignValueSheet(): readonly Command[] {
  const options: Record<string, string | number | boolean> = {
    ...Object.fromEntries(DESIGN_VALUE_DECISIONS.map((d, i) => [`decision${i + 1}`, JSON.stringify(d)])),
    ...DESIGN_VALUE_PRICE,
    showAmounts: true,
  };
  return [
    {
      type: "record_determination", determinationId: DESIGN_VALUE_RECORDS[0], subject: { kind: "model" }, key: "design_decision.glazing",
      title: "Triple glazing on every window", value: "triple glazing",
      reasoning: "Demonstration record: the design team chose triple glazing (U 1.0 W/m²K, SHGC 0.25) over the double glazing modelled. G-977 reads what it changed.",
      decidedBy: "Showcase Seed", confidence: "medium",
    },
    {
      type: "record_determination", determinationId: DESIGN_VALUE_RECORDS[1], subject: { kind: "model" }, key: "design_decision.heating",
      title: "RTU-1 run as a heat pump", value: "heat pump",
      reasoning: "Demonstration record: the design team chose to run RTU-1 as a heat pump (cooling COP 4.4, heating COP 3.6). G-977 reads what it changed.",
      decidedBy: "Showcase Seed", confidence: "medium",
    },
    { type: "create_sheet", sheetId: DESIGN_VALUE_SHEET, number: "G-977", name: "DESIGN VALUE REPORT", discipline: "general", group: "General", sortOrder: 977, titleBlock: "ansi_b_mutinybim" },
    {
      type: "create_text_note", itemId: DESIGN_VALUE_NOTE, ownerId: DESIGN_VALUE_SHEET, at: { x: 19, y: 20 }, width: 96, textSize: 2.3,
      paragraphs: [
        { runs: [{ text: "SHOWCASE: DESIGN VALUE REPORT", bold: true }] },
        { runs: [{ text: "Two design decisions, each a Storybook record, with what it changed: triple glazing on every window, and RTU-1 run as a heat pump. Each is read from the model as it stands to the option chosen." }] },
        { runs: [{ text: "The table is live. Each row reads the same model: the elements and quantities the decision changes, then the annual energy change from the analytical annual estimate. Edit a window or RTU-1 and it reprints." }] },
        { runs: [{ text: `MADE-UP PRICES: electricity ${DESIGN_VALUE_PRICE.electricityPerKwh} and fuel ${DESIGN_VALUE_PRICE.fuelPerKwh} ${DESIGN_VALUE_PRICE.currency} per kWh, for illustration only. This block opts in to printing amounts; without that they read "not shown".`, bold: true }] },
        { runs: [{ text: "First cost and payback say \"not compared\": prices are private to each company and this sheet has no reader. Carbon: no data yet. Anything not read says why, never zero." }] },
        { runs: [{ text: "Totals add each decision as read on its own and name any left out. There is no blended value score." }] },
        { runs: [{ text: "Run it: documents.designValue(ctx, { decisions, cost: { source }, energyPrice }) prices first cost with your own book and gives a simple payback; documents.placeDesignValue puts this table on a sheet. The design-value-report example runs both." }] },
      ],
    },
    {
      type: "add_field_block", itemId: DESIGN_VALUE_BLOCK, sheetId: DESIGN_VALUE_SHEET, at: { x: 122, y: 20 }, textSize: 1.85,
      block: { template: "Design value report", title: "DESIGN VALUE REPORT", calc: { template: DESIGN_VALUE_SHEET_ID, options }, graphics: { maxWidthMm: 222 } },
    },
  ];
}
