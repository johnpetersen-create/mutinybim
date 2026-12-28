// SPDX-License-Identifier: Apache-2.0
/**
 * A one-page site summary for Parcel B-1: zoning fit, yield, cost and carbon, each figure
 * with its source and state, as on Showcase sheet G-011. Every zoning control is stated with
 * its source. Floors outside the parcel prevent a parcel FAR comparison. The pro forma
 * assumptions are PLACEHOLDERS. They stay in the script. The
 * amounts print as "withheld" unless you turn showAmounts on. Carbon reads "not estimated".
 * The page gives no verdict. Print Proof then checks the page and gives its print hash.
 * It reads the model's first parcel; on a model with none, the zoning block says so.
 *
 * npm run example -- site-summary-sheet
 */
import { defineScript, documents, type ProFormaInput, type SiteSummarySheetSpec } from "@permitzip/bim-script";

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

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {
    showAmounts: { type: "boolean", label: "Print the cost amounts", default: false },
  },
  run(ctx, { showAmounts }) {
    ctx.label("One-page site summary for Parcel B-1");
    ctx.note({ publicNote: "Print zoning fit, yield, cost and carbon for Parcel B-1 on one sheet, each figure with its source and state, and proof the page." });
    const page = documents.siteSummarySheet(ctx, { number: "G-011A", name: "SITE SUMMARY (SCRIPT)", sources, proForma, showAmounts });
    ctx.report("Blocks", page.blocks.map((b) => ({ block: b.name, state: b.state, rows: b.rows.map((r) => `${r.label}: ${r.value} (${r.state})`) })));
    const proof = documents.proofSheet(ctx, page.sheetId);
    ctx.report(`Sheet ${proof.sheetNumber}: ${proof.counts.collision} collision(s), ${proof.counts.note_overhang} note overhang(s)`, proof.counts);
    ctx.report(`Sheet ${proof.sheetNumber} print hash`, proof.printHash);
  },
});
