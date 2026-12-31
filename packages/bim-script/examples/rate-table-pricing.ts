// SPDX-License-Identifier: Apache-2.0
/**
 * Price the model with unit rates pasted from a spreadsheet, without retyping them as code.
 *
 * `cost.sourceFromTable` reads CSV or tab-separated text with a header row into a private price list. Every unit is
 * checked against the measure it prices, a spelling like "LF" is read only through your own `unitSpellings`, and
 * every row it can't use is listed with its row number and why. Optional breakdown columns (`material`, `laborHours`,
 * `laborRate`, `equipment`, ...) populate `CostRateBreakdown` and report any disagreement with the unit rate in
 * `report.breakdownGaps`. With `coverage: true`, `report.coverage` lists the model codes the table has no row for
 * (`unmatchedModelKeys`) and accepted table rows nothing in the model uses (`unusedTableRows`). The table is pinned
 * by its digest; nothing is written to the model. Then `cost.price` prices as with any other book. Showcase sheet
 * G-953 shows the same table.
 *
 * Run: npm run example -- rate-table-pricing
 */
import { cost, defineScript } from "@permitzip/bim-script";

// A short, invented rate table (fictional rates, not from any published rate book).
// On purpose: "SY" isn't in unitSpellings, 27 11 16 has a blank rate, 22 30 00 has a breakdown that adds up to $9,000
// against a $9,250 unit rate (flagged by breakdownGaps), and 09 91 00 is unused by the model (listed in unusedTableRows).
const TABLE = [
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

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    // The table is text in the script: paste yours over TABLE. (A text parameter holds at most 400 characters.)
    const imported = cost.sourceFromTable(ctx, TABLE, {
      id: "gc-unit-rates",
      party: { kind: "gc", id: READER, label: "Example GC" },
      basis: "estimate",
      currency: "USD",
      effectiveDate: "2027-03-01",
      visibility: { kind: "party_only" },
      columns: {
        code: "Code", description: "Item", measure: "Measure", per: "Unit", rate: "Rate",
        breakdown: { material: "Material", laborHours: "LaborHrs", laborRate: "LaborRate", equipment: "Equipment" },
      },
      target: { system: "firm:csi_2018" },
      // Your own spellings, shown back in report.spellings. Anything else must already be a bim-units code.
      unitSpellings: { LF: "ft", SF: "ft2", CY: "yd3", EA: "ea" },
      coverage: true,
    });
    ctx.report("Rate table import", {
      rows: imported.report.rows,
      accepted: imported.report.accepted,
      rounded: imported.report.rounded,
      // Keep this beside the table: pass it back as `digest` to refuse a changed table on a later run.
      digest: imported.report.digest,
      rejected: imported.report.rejected.map((r) => `row ${r.row} (${r.code}): ${r.why}`),
      spellings: imported.report.spellings.map((s) => `${s.from} → ${s.to}`),
      breakdownGaps: (imported.report.breakdownGaps ?? []).map((g) => `${g.code}: gap ${g.gapMinor} minor`),
      unmatchedModelKeys: (imported.report.coverage?.unmatchedModelKeys ?? []).map((k) => k.key),
      unusedTableRows: (imported.report.coverage?.unusedTableRows ?? []).map((r) => `row ${r.row} (${r.code})`),
    });

    // Price with the imported table, as with any other book. Lines the table has no rate for are named, never $0.
    const priced = cost.price(ctx, imported.source.id, READER, { sources: [imported.source] });
    ctx.report("Priced with the table", {
      coverage: priced.coverage.status,
      priced: [...new Set(priced.lines.map((l) => `${l.code} ${l.measure}`))].sort(),
      // The table's codes are CSI MasterFormat ones: these are the CSI codes the model measures with no row in the table.
      noRate: [...new Set(priced.noRate.filter((l) => l.system === "firm:csi_2018").map((l) => l.code))].sort(),
      breakdownGaps: (priced.breakdownGaps ?? []).map((g) => g.code),
      hasBreakdownTotals: priced.breakdownTotals !== undefined,
      total: priced.total,
    });

    // Remove one rate from a private copy of the table without changing any work.
    // The smaller subtotal cannot be described as a saving.
    const code = "03 30 00";
    if (priced.lines.some(line => line.code === code)) {
      const baseline = cost.captureBaseline(ctx, priced);
      const rates = imported.source.rates().filter(rate => rate.classification?.code !== code);
      const current = { ...imported.source, rates: () => rates };
      const { repriced } = cost.auditIntegrity(ctx, baseline, { sources: [current], reader: READER });
      ctx.report("Remove the concrete rate", {
        code, change: repriced?.costDelta ?? "not given",
        missing: repriced?.notCompared?.map(row => ({ code: row.code, reason: row.reason })),
        recorded: baseline.covered !== undefined,
      });
    }
  },
});
