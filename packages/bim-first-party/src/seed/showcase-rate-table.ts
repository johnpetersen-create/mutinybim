// SPDX-License-Identifier: Apache-2.0
import { costSourceFromTable, measureDefs, priceTakeoff, type Command, type CostRateTableImport, type ModelState, type PricedTakeoff } from "@permitzip/bim-kernel";

/**
 * G-953: unit rates from a pasted table (#2305), imported with every unit checked and every rejected row listed,
 * then used to price the campus model's own quantities.
 *
 * The invented table below is the one the rate-table-pricing example imports: one unit ("SY") that isn't a code
 * or one of the caller's spellings, and one row with a blank rate, both on purpose. The sheet prints the import
 * report and which codes the table priced and which the model measures with no rate. No amount prints, and no
 * money is stored in the model: the price list lives only while the Showcase is built, as in a reader's process.
 */
export const RATE_TABLE_SHEET = "sheet-g953-rate-table";

/** Fictional rates, not from any published rate book. */
export const SHOWCASE_RATE_TABLE = [
  "Code,Item,Measure,Unit,Rate",
  "03 30 00,Cast-in-place concrete,qto.volume,CY,685.00",
  "05 12 00,Structural steel framing,qto.length,LF,145.00",
  "22 30 00,Domestic water heaters,qto.count,EA,9250",
  "23 74 00,Packaged rooftop units,qto.count,EA,24250",
  "26 24 00,Switchboards,qto.count,EA,85000",
  "26 25 00,Enclosed bus assemblies,qto.length,LF,420.005",
  "27 11 16,Cabinets and racks,qto.count,EA,",
  "26 05 19,Building wire,qto.length,SY,2.10",
].join("\n");

const READER = "gc-1";

/** The import and the pricing G-953 prints, worked when the Showcase is built. */
export function showcaseRateTable(model: ModelState): { readonly imported: CostRateTableImport; readonly priced: PricedTakeoff } {
  const imported = costSourceFromTable(SHOWCASE_RATE_TABLE, {
    id: "gc-unit-rates", party: { kind: "gc", id: READER, label: "Example GC" }, basis: "estimate", currency: "USD",
    effectiveDate: "2027-03-01", visibility: { kind: "party_only" },
    columns: { code: "Code", description: "Item", measure: "Measure", per: "Unit", rate: "Rate" },
    target: { system: "firm:csi_2018" }, unitSpellings: { LF: "ft", CY: "yd3", EA: "ea" },
  }, measureDefs());
  const priced = priceTakeoff(model, imported.source.id, READER, { sources: [imported.source] });
  return { imported, priced };
}

/** Sheet G-953: the import report, then the codes the table priced on the campus model and those it has no rate for. */
export function showcaseRateTableSheet(model: ModelState): Command[] {
  const { imported, priced } = showcaseRateTable(model);
  const { report } = imported;
  const csi = (system: string, code: string) => (system === "firm:csi_2018" ? code : `${system}:${code}`);
  const pricedCodes = [...new Set(priced.lines.map((l) => `${csi(l.system, l.code)} | ${l.measure} | ${l.per}`))].sort();
  const noRate = [...new Map(priced.noRate.filter((l) => l.system === "firm:csi_2018").map((l) => [l.code, l])).values()].sort((a, b) => a.code.localeCompare(b.code));
  return [
    { type: "create_sheet", sheetId: RATE_TABLE_SHEET, number: "G-953", name: "PASTED UNIT RATES", discipline: "general", group: "General", sortOrder: 953, titleBlock: "ansi_b_mutinybim" },
    {
      type: "create_text_note", itemId: "note-g953-rate-table", ownerId: RATE_TABLE_SHEET, at: { x: 19, y: 21 }, width: 300, textSize: 2.5,
      paragraphs: [
        { runs: [{ text: "A PRICE LIST FROM A PASTED TABLE OF UNIT RATES   (FICTIONAL RATES)", bold: true }] },
        { runs: [{ text: "An estimator's table (code, item, measure, unit, rate) read into a private price list. Every unit is checked against the measure it prices; LF, CY and EA are read only through the caller's own spellings. A row it can't use is listed by row number and left out, never priced at zero." }] },
        { runs: [{ text: `${report.rows} rows read, ${report.accepted} accepted, ${report.rejected.length} rejected, ${report.rounded} rate rounded to whole cents. Pinned as ${report.digest.slice(0, 23)}... Coverage of the campus model: ${priced.coverage.status}. Codes only; no amount is printed and nothing is stored in the model.` }] },
        { runs: [{ text: "A script does the same with cost.sourceFromTable, then cost.price (the rate-table-pricing example)." }] },
      ],
    },
    {
      type: "add_field_block", itemId: "block-g953-import", sheetId: RATE_TABLE_SHEET, at: { x: 19, y: 64 }, textSize: 2.4,
      block: {
        title: "IMPORT REPORT", graphics: { maxWidthMm: 300 },
        template: [
          "Row | Code | Why it was left out",
          ...report.rejected.map((r) => `${r.row} | ${r.code} | ${r.why}`),
          "Section: Spellings read through the caller's map",
          "Spelling | Unit code | Rows",
          ...report.spellings.map((s) => `${s.from} | ${s.to} | ${s.rows.join(", ")}`),
          "Section: Codes the table priced on the campus model",
          "Code | Measure | Per",
          ...pricedCodes,
          "Section: Codes the model measures that the table has no rate for",
          "Code | Elements measured",
          ...noRate.map((l) => `${l.code} | ${l.elementCount}`),
        ].join("\n"),
      },
    },
  ];
}
