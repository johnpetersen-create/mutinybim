/**
 * Massing compare: the three massing options on Showcase Lot M-1 (the bar, the
 * L and the podium with a tower of C-121), side by side in one read and one
 * table. Each row is the option's own massing fit against the same lot,
 * setback zone and controls: gross floor area, storeys, height, lot coverage,
 * pass or fail, and the breach furthest over its limit. Units and cost come
 * from cost.proForma on each option's group with the PLACEHOLDER assumptions
 * below; the options hold no modelled dwellings, so units read "not available"
 * with the reason. Then the same table goes on a new sheet as a live block.
 * The zoning figures and the assumptions are made up.
 *
 * Run: npm run example -- massing-compare --showcase
 */
import { civil, defineScript, documents, units, type ProFormaInput } from "@permitzip/bim-script";

const ft = units.ft;
const table = "Synthetic zoning table for the Showcase massing lot (made-up figures)";
const controls = {
  maxHeight: { value: ft(75), source: table + ", maximum height", verified: true },
  maxFar: { fromParcel: true, verified: true },
  maxCoveragePct: { value: 60, source: table + ", maximum lot coverage", verified: true },
} as const;
const options = ["massing-opt-bar", "massing-opt-l", "massing-opt-tower"];
const usd = (dollars: number) => ({ minor: Math.round(dollars * 100), currency: "USD" });

// PLACEHOLDER assumptions, for illustration only. Replace every figure with your own.
const proForma: Omit<ProFormaInput, "groups"> = {
  currency: "USD",
  columns: "none",
  capRate: 0.055,
  vacancy: 0.05,
  opex: { shareOfIncome: 0.35 },
  softCostShare: 0.25,
  uses: {
    retail: { label: "Retail", hardCost: { amount: usd(210), per: "ft2" }, rent: { amount: usd(38), per: "ft2", period: "year" } },
    residential: { label: "Residential", hardCost: { amount: usd(185), per: "ft2" }, rent: { amount: usd(36), per: "ft2", period: "year" } },
  },
};
const sf = (m: Parameters<typeof units.in_>[0] | null) => (m === null ? null : Math.round(units.in_(m, "ft2")));

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: { sheet: { type: "text", label: "Number of the new sheet", default: "C-139", maxLength: 20 } },
  notes: { publicNote: "Compare the three massing options on Lot M-1 in one table and place the live table on a sheet." },
  run(ctx, { sheet: number }) {
    ctx.label("Massing options on Lot M-1, compared in one table");
    const cmp = civil.compareMassing(ctx, "massing-lot", { options, controls, target: units.of("area", 40_000, "ft2"), proForma });
    // On a model without Lot M-1 every row is blocked and says why; the sheet needs something to read.
    if (cmp.rows.some((r) => r.state !== "blocked")) {
      const sheet = documents.sheet(ctx, { number, name: "MASSING OPTIONS COMPARED (LIVE)", discipline: "civil" });
      civil.placeMassingComparison(ctx, sheet, { x: units.mm(45), y: units.mm(60) }, "massing-lot", { options, controls, target: units.of("area", 40_000, "ft2") }, { title: "LOT M-1 MASSING OPTIONS" });
    }
    ctx.report("Massing options compared", {
      revision: cmp.basis.revision,
      rows: cmp.rows.map((r) => ({
        option: r.label,
        grossSf: sf(r.grossArea),
        storeys: r.storeys,
        coveragePct: r.coveragePct === null ? null : Math.round(r.coveragePct * 10) / 10,
        envelope: r.envelope === "inside" ? "pass" : r.envelope === "outside" ? "fail" : "unknown",
        worstBreach: r.worstBreach?.message ?? null,
        units: r.units,
        totalDevelopmentCostUsd: r.cost ? Math.round(r.cost.totalDevelopmentCost.minor / 100) : null,
        notAvailable: r.notAvailable.map((n) => `${n.column}: ${n.reason}`),
      })),
    });
  },
});
