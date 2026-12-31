// SPDX-License-Identifier: Apache-2.0
import { costSourceFromTable, measureDefs, priceTakeoff, type Command, type CostRateTableImport, type ModelState, type PricedTakeoff } from "@permitzip/bim-kernel";

/**
 * G-953: unit rates from a pasted table (#2305), imported with every unit checked, optional breakdown columns
 * verified against their unit rates, model coverage summarized (unmatched model codes and unused table rows),
 * and every rejected row listed, then used to price the campus model's own quantities.
 *
 * The invented table below is the one the rate-table-pricing example imports: one unit ("SY") that isn't a code
 * or one of the caller's spellings, one row with a blank rate, one row whose breakdown disagrees with its unit
 * rate (flagged by breakdownGaps), and one accepted row not used by the campus model (listed in unusedTableRows).
 * No amount prints, and no money is stored in the model: the price list lives only while the Showcase is built,
 * as in a reader's process.
 */
export const RATE_TABLE_SHEET = "sheet-g953-rate-table";

/** Fictional rates, not from any published rate book. */
export const SHOWCASE_RATE_TABLE = [
  "Code,Item,Measure,Unit,Rate,Material,LaborHrs,LaborRate,Equipment",
  "03 30 00,Cast-in-place concrete,qto.volume,CY,685.00,380.00,2.0,115.00,75.00",
  "05 12 00,Structural steel framing,qto.length,LF,145.00,85.00,0.5,100.00,10.00",
  "22 30 00,Domestic water heaters,qto.count,EA,9250,7000,15,120,200",
  "23 74 00,Packaged rooftop units,qto.count,EA,24250,,,,",
  "26 24 00,Switchboards,qto.count,EA,85000,,,,",
  "26 25 00,Enclosed bus assemblies,qto.length,LF,420.005,,,,",
  "09 91 00,Exterior painting,qto.area,SF,4.50,,,,",
  "27 11 16,Cabinets and racks,qto.count,EA,,,,,",
  "26 05 19,Building wire,qto.length,SY,2.10,,,,",
].join("\n");

const READER = "gc-1";

/** The import and the pricing G-953 prints, worked when the Showcase is built. */
export function showcaseRateTable(model: ModelState): { readonly imported: CostRateTableImport; readonly priced: PricedTakeoff } {
  const imported = costSourceFromTable(SHOWCASE_RATE_TABLE, {
    id: "gc-unit-rates", party: { kind: "gc", id: READER, label: "Example GC" }, basis: "estimate", currency: "USD",
    effectiveDate: "2027-03-01", visibility: { kind: "party_only" },
    columns: {
      code: "Code", description: "Item", measure: "Measure", per: "Unit", rate: "Rate",
      breakdown: { material: "Material", laborHours: "LaborHrs", laborRate: "LaborRate", equipment: "Equipment" },
    },
    target: { system: "firm:csi_2018" }, unitSpellings: { LF: "ft", SF: "ft2", CY: "yd3", EA: "ea" },
    coverage: true,
  }, measureDefs(), model);
  const priced = priceTakeoff(model, imported.source.id, READER, { sources: [imported.source] });
  return { imported, priced };
}

/** Sheet G-953: the import report, breakdown gaps, model coverage (matched, unmatched, unused rows), with no amounts. */
export function showcaseRateTableSheet(model: ModelState): Command[] {
  const { imported, priced } = showcaseRateTable(model);
  const { report } = imported;
  const csi = (system: string, code: string) => (system === "firm:csi_2018" ? code : `${system}:${code}`);
  const pricedCodes = [...new Set(priced.lines.map((l) => `${csi(l.system, l.code)} | ${l.measure} | ${l.per}`))].sort();
  const unmatched = report.coverage?.unmatchedModelKeys ?? [];
  const unused = report.coverage?.unusedTableRows ?? [];
  const gaps = report.breakdownGaps ?? [];
  return [
    { type: "create_sheet", sheetId: RATE_TABLE_SHEET, number: "G-953", name: "PASTED UNIT RATES", discipline: "general", group: "General", sortOrder: 953, titleBlock: "ansi_b_mutinybim" },
    {
      type: "create_text_note", itemId: "note-g953-rate-table", ownerId: RATE_TABLE_SHEET, at: { x: 19, y: 21 }, width: 320, textSize: 2.4,
      paragraphs: [
        { runs: [{ text: "A PRICE LIST FROM A PASTED TABLE OF UNIT RATES   (FICTIONAL RATES)", bold: true }] },
        { runs: [{ text: "An estimator's table (code, item, measure, unit, rate, plus optional material/labor/equipment breakdown) read into a private price list. Every unit is checked against the measure it prices; LF, SF, CY and EA are read only through the caller's own spellings. A row it can't use is listed by row number and left out, never priced at zero." }] },
        { runs: [{ text: `${report.rows} rows read, ${report.accepted} accepted, ${report.rejected.length} rejected, ${report.rounded} rate rounded to whole cents, ${gaps.length} breakdown gap. Pinned as ${report.digest.slice(0, 23)}... Coverage of the campus model: ${priced.coverage.status} (${report.coverage?.matchedModelKeys ?? 0} of ${report.coverage?.modelKeys ?? 0} coded groups matched, ${unused.length} unused table row). Codes only; no amount is printed and nothing is stored in the model.` }] },
        { runs: [{ text: "Run rate-table-pricing to pin this price and remove the 03 30 00 concrete rate. The audit names the missing code and withholds the change because the work is unchanged." }] },
      ],
    },
    {
      type: "add_field_block", itemId: "block-g953-import", sheetId: RATE_TABLE_SHEET, at: { x: 19, y: 60 }, textSize: 2.2,
      block: {
        title: "IMPORT REPORT & COVERAGE", graphics: { maxWidthMm: 320 },
        template: [
          "Row | Code | Why it was left out",
          ...report.rejected.map((r) => `${r.row} | ${r.code} | ${r.why}`),
          "Section: Spellings read through the caller's map",
          "Spelling | Unit code | Rows",
          ...report.spellings.map((s) => `${s.from} | ${s.to} | ${s.rows.join(", ")}`),
          ...(gaps.length > 0
            ? [
                "Section: Breakdown checks (unit rate vs material + labor + equipment parts)",
                "Code | Measure | Finding",
                ...gaps.map((g) => `${g.code} | ${g.measure} | ${g.gapMinor !== null && g.gapMinor > 0 ? "unit rate exceeds breakdown parts" : "breakdown parts exceed unit rate"}`),
              ]
            : []),
          "Section: Codes the table priced on the campus model",
          "Code | Measure | Per",
          ...pricedCodes,
          "Section: Unmatched model codes (measured by model, no row in table)",
          "Code | Measures | Elements",
          ...unmatched.map((u) => `${u.key} | ${u.measures.join(", ")} | ${u.elementCount}`),
          ...(unused.length > 0
            ? [
                "Section: Unused table rows (accepted, matched nothing in model)",
                "Row | Code | Measure | Per",
                ...unused.map((u) => `${u.row} | ${u.code} | ${u.measure} | ${u.per}`),
              ]
            : []),
        ].join("\n"),
      },
    },
  ];
}
