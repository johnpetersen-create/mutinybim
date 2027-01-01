// SPDX-License-Identifier: Apache-2.0
/**
 * A one-page site summary for Parcel B-1: zoning fit, yield, cost, embodied carbon (A1 to A3),
 * optional side-by-side design options and an optional design risk block (`checks.riskReport`),
 * each figure with its source and state, as on Showcase sheet G-011. Every zoning control is
 * stated with its source. Floors outside the parcel prevent a parcel FAR comparison. The pro
 * forma and carbon assumptions are PLACEHOLDERS and stay in the script (never stored in the
 * model). Amounts print as "withheld" unless you turn showAmounts on. When includeCarbon is
 * false, site carbon reads "not estimated". Turn includeOptions on to print a separate unverified
 * A1–A3 comparison (it counts slab area only, so changing the glass leaves that estimate unchanged).
 * Turn includeRisk on to add the optional Design Risk block (counts by source, unlocated findings,
 * highest-density rooms/levels side by side, no score). Turn metric on for m²/m/kgCO2e/m²/100 m²
 * display, or refresh on to update an existing sheet in place. The page gives no verdict. Print
 * Proof checks the page and gives its print hash; issue for decision via the drawing-set flow
 * (purpose: "decision").
 *
 * npm run example -- site-summary-sheet --showcase
 */
import { checks, defineScript, documents, type ProFormaInput, type SiteSummaryCarbonSpec, type SiteSummarySheetSpec } from "@permitzip/bim-script";

const TABLE = "Synthetic C-2 zoning table (made-up figures)";
const usd = (dollars: number) => ({ minor: Math.round(dollars * 100), currency: "USD" });

const sources: SiteSummarySheetSpec["sources"] = {
  far: { source: "FAR limit stored on the parcel, not yet checked against the code" },
  impervious: { source: `${TABLE}, impervious coverage`, verified: true },
  openSpace: { source: `${TABLE}, open space`, verified: true },
  parking: { source: `${TABLE}, parking ratio`, verified: true },
  ada: { source: "2010 ADA 208.2 table", verified: true },
  setbacks: { source: `${TABLE}, yards`, verified: true },
  easements: { source: "Synthetic plat easements (made up)", verified: true },
};

// PLACEHOLDER assumptions, for illustration only. Replace every figure with your own.
const proForma: ProFormaInput = {
  currency: "USD",
  columns: "none",
  capRate: 0.06,
  vacancy: 0.05,
  opex: { shareOfIncome: 0.35 },
  softCostShare: 0.25,
  land: usd(2_500_000),
  uses: {
    residential: { label: "Residential", hardCost: { amount: usd(190), per: "ft2" }, rent: { amount: usd(2_400), per: "unit", period: "month" }, units: 24 },
    parking_garage: { label: "Structured parking", hardCost: { amount: usd(24_000), per: "stall" }, rent: { amount: usd(80), per: "stall", period: "month" } },
    office_space: { label: "Office", hardCost: { amount: usd(240), per: "ft2" }, rent: { amount: usd(36), per: "ft2", period: "year" } },
  },
  ignore: ["struct.roof_ordinary", "corridor"],
};

// PLACEHOLDER A1–A3 factors, for illustration only. Never stored in the model.
const illustrativeCarbon: SiteSummaryCarbonSpec = {
  source: "Illustrative A1–A3 material factors (made-up figures)",
  version: "demo-1",
  verified: false,
  factors: {
    "architecture.concrete_slab": { kgCO2ePerUnit: 0.14, declaredUnit: "kg", densityKgPerM3: 2400 },
    "architecture.concrete": { kgCO2ePerUnit: 0.14, declaredUnit: "kg", densityKgPerM3: 2400 },
    "architecture.cmu_concrete": { kgCO2ePerUnit: 0.12, declaredUnit: "kg", densityKgPerM3: 1900 },
    "architecture.gypsum_partition": { kgCO2ePerUnit: 0.24, declaredUnit: "kg", densityKgPerM3: 800 },
  },
};

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {
    showAmounts: { type: "boolean", label: "Print the cost amounts", default: false },
    metric: { type: "boolean", label: "Metric display (m², m, kgCO2e/m², 100 m²)", default: false },
    includeOptions: { type: "boolean", label: "Compare glazing options using an illustrative slab factor", default: false },
    includeCarbon: { type: "boolean", label: "Include illustrative A1–A3 embodied carbon", default: false },
    includeRisk: { type: "boolean", label: "Include optional design risk block (clashes and open questions)", default: false },
    refresh: { type: "boolean", label: "Refresh existing sheet in place", default: false },
  },
  run(ctx, { showAmounts, metric, includeCarbon, includeOptions, includeRisk, refresh }) {
    ctx.label("One-page site summary for Parcel B-1");
    ctx.note({ publicNote: "Print zoning fit, yield, cost, carbon and optional design risk for Parcel B-1 on one sheet, each figure with its source and state, and proof the page." });
    const options = includeOptions ? checks.compareOptions(ctx, {
      options: [{
        scenario: { id: "triple-glazing", label: "Triple glazing", kind: "alternative" },
        selectors: [{ where: { classId: "arch.window" }, values: { "architecture.thermal_transmittance": 1.0, "architecture.shgc": 0.25 } }],
      }],
      metrics: ["carbon"],
      carbon: { source: {
        id: "Illustrative slab area only",
        factors: [{ materialId: "architecture.concrete_slab", kgCo2ePerUnit: 10, per: "m2", source: "Made up" }],
      } },
    }) : undefined;
    const page = documents.siteSummarySheet(ctx, {
      ...(options ? { options } : {}),
      number: "G-011A",
      name: "SITE SUMMARY (SCRIPT)",
      sources,
      proForma,
      showAmounts,
      units: metric ? "metric" : "imperial",
      refresh,
      ...(includeCarbon ? { carbon: illustrativeCarbon } : {}),
      ...(includeRisk ? { risk: true } : {}),
    });
    ctx.report("Blocks", page.blocks.map((b) => ({ block: b.name, state: b.state, rows: b.rows.map((r) => `${r.label}: ${r.value} (${r.state})`) })));
    const proof = documents.proofSheet(ctx, page.sheetId);
    ctx.report(`Sheet ${proof.sheetNumber}: ${proof.counts.collision} collision(s), ${proof.counts.note_overhang} note overhang(s)`, proof.counts);
    ctx.report(`Sheet ${proof.sheetNumber} print hash`, proof.printHash);
  },
});
