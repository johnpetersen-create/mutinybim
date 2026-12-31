// SPDX-License-Identifier: Apache-2.0
/**
 * A printable Change Summary sheet with opt-in pricing, embodied carbon A1-A3
 * deltas, Print Proof, and drawing-set attachment (#2274).
 *
 * Reads the quantity change for the Showcase C-101 storm network with
 * `cost.quantityChange` (use `cost.versionDelta` identically for two saved
 * versions on a model server). Evaluates an illustrative private price book
 * with `cost.priceDelta` and an illustrative A1-A3 factor source with
 * `cost.carbonDelta` — both stay in memory and are never stored in the model.
 *
 * By default (`showAmounts: false`), monetary amounts are withheld from the
 * printed sheet. Set `showAmounts: true` to opt in to printing the priced
 * columns and subtotal; unpriced and unfactored lines are called out explicitly
 * and never silently zeroed. Attaches the new sheet to a saved drawing set and
 * runs `documents.proofSheet` to verify zero collisions and zero overhangs.
 *
 * Run it: npm run example -- change-summary-sheet --showcase
 */
import {
  cost,
  defineScript,
  documents,
  type DeltaCarbonFactorSourceDef,
  type CostSourceDef,
} from "@permitzip/bim-script";

const PARTY = { kind: "gc" as const, id: "illustrative-gc", label: "Illustrative Estimator (Made Up)" };

// PLACEHOLDER rates for illustration only. Replace with your own private price book.
const ILLUSTRATIVE_BOOK: CostSourceDef = {
  id: "illustrative-storm-book",
  party: PARTY,
  visibility: { kind: "party_only" },
  basis: "estimate",
  currency: "USD",
  effectiveDate: "2026-12-01",
  rates: () => [
    {
      groupKey: "class:civil.storm_inlet",
      measure: "qto.count",
      per: "ea",
      unitRate: { minor: 420_000, currency: "USD" },
      provenance: { ownedBy: { party: PARTY.id }, source: "Illustrative (made up)", date: "2026-12-01" },
    },
    {
      groupKey: "class:civil.manhole",
      measure: "qto.count",
      per: "ea",
      unitRate: { minor: 680_000, currency: "USD" },
      provenance: { ownedBy: { party: PARTY.id }, source: "Illustrative (made up)", date: "2026-12-01" },
    },
    {
      classId: "mep.pipe",
      measure: "qto.length",
      per: "ft",
      unitRate: { minor: 12_500, currency: "USD" },
      provenance: { ownedBy: { party: PARTY.id }, source: "Illustrative (made up)", date: "2026-12-01" },
    },
    // Outfall is intentionally left unpriced so the sheet calls it out instead of printing $0.
  ],
};

// PLACEHOLDER A1-A3 carbon factors for illustration only. Replace with project EPDs or ICE/EC3 data.
const ILLUSTRATIVE_CARBON: DeltaCarbonFactorSourceDef = {
  id: "illustrative-a1-a3-2026",
  source: "Illustrative A1-A3 factors (made up)",
  version: "2026.1",
  effectiveDate: "2026-12-01",
  factors: () => [
    {
      id: "fac-inlet",
      groupKey: "class:civil.storm_inlet",
      measure: "qto.count",
      per: "ea",
      kgCO2ePerUnit: 480,
      module: "A1-A3",
      description: "Precast concrete storm inlet (illustrative)",
    },
    {
      id: "fac-manhole",
      groupKey: "class:civil.manhole",
      measure: "qto.count",
      per: "ea",
      kgCO2ePerUnit: 920,
      module: "A1-A3",
      description: "Precast concrete manhole (illustrative)",
    },
    {
      id: "fac-rcp",
      classId: "mep.pipe",
      measure: "qto.length",
      per: "m",
      kgCO2ePerUnit: 64,
      module: "A1-A3",
      description: "Reinforced concrete storm pipe per metre (illustrative)",
    },
    // Outfall is intentionally left unfactored so the sheet reports partial coverage honestly.
  ],
};

export default defineScript({
  kind: "layout",
  reads: { all: true },
  notes: {
    publicNote:
      "Build a printable Change Summary sheet with optional opt-in pricing, embodied carbon A1-A3 delta, drawing-set attachment, and Print Proof.",
  },
  parameters: {
    added: {
      type: "text",
      label: "Elements the later issue added (ids, comma-separated)",
      default: "ci-1,ci-2,smh-1,of-1,st-101-s1,st-102-s1,st-103-s1",
      maxLength: 400,
    },
    from: { type: "text", label: "Earlier issue name", default: "Issue 1 (before storm)", maxLength: 80 },
    to: { type: "text", label: "Later issue name", default: "Issue 2 (storm network)", maxLength: 80 },
    showAmounts: { type: "boolean", label: "Opt in to print cost amounts on the sheet", default: false },
  },
  run(ctx, { added, from, to, showAmounts }) {
    const ids = added
      .split(",")
      .map((id) => id.trim())
      .filter((id) => id !== "");
    const change = cost.quantityChange(ctx, { added: ids });
    if (change.present.length === 0) {
      ctx.label("None of the named elements is in this model: nothing placed");
      ctx.report("Change summary", { created: false, reason: "None of the named elements exist in this model." });
      return;
    }

    const priced = cost.priceDelta(ctx, change.lines, ILLUSTRATIVE_BOOK.id, PARTY.id, {
      sources: [ILLUSTRATIVE_BOOK],
    });
    const carbon = cost.carbonDelta(change.lines, ILLUSTRATIVE_CARBON);

    // Ensure a drawing set exists to attach the Change Summary sheet to.
    const existingSheets = documents.sheets(ctx, { order: "number" });
    const baseSheets = existingSheets.slice(0, 2).map((s) => s.id);
    const setId = documents.sheetSet(ctx, {
      name: "Issue 2 Revised Set",
      purpose: "Revised drawing set with Change Summary",
      sheets: baseSheets,
    });

    const page = documents.changeSummarySheet(ctx, {
      number: "G-936A",
      name: "CHANGE SUMMARY (OPT-IN COST & CARBON)",
      change,
      from,
      to,
      priced,
      showAmounts,
      carbon,
      sheetSet: setId,
    });

    const proof = documents.proofSheet(ctx, page.sheetId);
    ctx.label(`Change Summary sheet ${page.number} (${page.cost.state}, carbon ${page.carbon.state})`);
    ctx.report("Change summary", {
      sheetId: page.sheetId,
      sheetNumber: page.number,
      elements: page.elements,
      costState: page.cost.state,
      costTotal: page.cost.totalText,
      unpricedLines: page.cost.unpricedLabels,
      carbonState: page.carbon.state,
      carbonTotalKgCO2e: page.carbon.totalKgCO2e,
      unfactoredLines: page.carbon.unfactoredLabels,
      attachedSheetSet: page.sheetSet,
      proofCounts: proof.counts,
      printHash: proof.printHash,
    });
  },
});
