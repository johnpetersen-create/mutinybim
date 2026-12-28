// SPDX-License-Identifier: Apache-2.0
/**
 * Design value report: what each design decision changed. One small office
 * unit as built (double glazing), and three recorded decisions taken on it:
 * triple glazing, a window type the price book has no rate for, and a
 * cheaper shading film that changes values only.
 *
 * `documents.designValue` reads each decision from one model revision: first
 * cost with this script's own book, annual energy from the analytical annual
 * estimate (`thermal.compareScenarios`), annual energy cost at this script's
 * own energy prices, and a simple payback. The book and the prices are made
 * up and stay in the script; neither is stored. A column that can't be read
 * says "not compared" with the reason, never $0. No saving reads "never",
 * not an infinite number of years. Totals name the decisions left out.
 *
 * `documents.placeDesignValue` puts the report on a sheet as a live block. It
 * opts in to amounts and stores the made-up energy prices on the block; the
 * note beside it says they are made up. First cost reads "not compared"
 * there, since a shared sheet has no reader for a private book.
 *
 * Run it: `npm run example -- design-value-report`.
 */
import { building, defineScript, documents, units, type CostSourceDef, type ScenarioOverlay } from "@permitzip/bim-script";

const { mm } = units;
// Clear of the building in the Showcase demo.
const at = (x: number, y: number) => ({ x: mm(270000 + x), y: mm(240000 + y) });

const DOUBLE = "dvr-window-double";
const TRIPLE = "dvr-window-triple";
const SPECIAL = "dvr-window-special";

/** A made-up price book: a rate per window type, by count. It has no rate for the special window. */
const book: CostSourceDef = {
  id: "dvr-estimate",
  party: { kind: "owner", id: "owner-1", label: "Owner" },
  basis: "estimate",
  currency: "USD",
  effectiveDate: "2026-12-01",
  visibility: { kind: "party_only" },
  rates: () =>
    ([[DOUBLE, 85_000], [TRIPLE, 125_000]] as const).map(([typeId, minor]) => ({
      typeId,
      unitRate: { minor, currency: "USD" },
      measure: "qto.count",
      per: "ea",
      provenance: { ownedBy: { party: "owner-1" }, source: "dvr-estimate", date: "2026-12-01" },
    })),
};
/** Made-up energy prices, per kWh. */
const energyPrice = { currency: "USD", electricityPerKwh: 0.14, fuelPerKwh: 0.04 };

const triple: ScenarioOverlay = { scenario: { id: "triple", label: "Triple glazing", kind: "alternative" }, selectors: [{ where: { typeId: DOUBLE }, typeId: TRIPLE }] };
const special: ScenarioOverlay = { scenario: { id: "special", label: "Special window", kind: "alternative" }, selectors: [{ where: { typeId: DOUBLE }, typeId: SPECIAL }] };
const film: ScenarioOverlay = { scenario: { id: "film", label: "Shading film", kind: "alternative" }, selectors: [{ where: { typeId: DOUBLE }, values: { "architecture.shgc": 0.3 } }] };

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    ctx.note({ publicNote: "Report what three recorded window decisions changed in first cost, energy and payback on a synthetic office unit." });
    const site = building.siteLocation(ctx);
    if (!site.climate && !site.location) building.setSiteLocation(ctx, { climate: { climateZone: "4A" } });
    for (const [typeId, name, u, shgc] of [[DOUBLE, "Double glazed window", 2.8, 0.4], [TRIPLE, "Triple glazed window", 1.0, 0.25], [SPECIAL, "Special glazed window", 0.8, 0.2]] as const) {
      ctx.edit({ type: "create_element_type", typeId, name, forKinds: ["opening"], values: { "architecture.thermal_transmittance": u, "architecture.shgc": shgc } });
    }
    const level = building.level(ctx, { name: "Value level", elevation: mm(0) });
    const outline = [at(0, 0), at(9000, 0), at(9000, 7000), at(0, 7000)];
    const walls = building.walls(ctx, { level, points: outline, closed: true, thickness: mm(278), height: mm(3000), values: { "material.layer_set": "architecture.ext_wall_stucco_r20", "architecture.is_external": true } });
    building.roof(ctx, { level, form: "flat", baseOffset: mm(3000), points: outline, values: { "material.layer_set": "architecture.roof_standing_seam_r30" } });
    for (const along of [1500, 4500, 7500]) building.window(ctx, { wall: walls.element(1), along: mm(along), width: mm(1800), height: mm(1500), sill: mm(900), typeId: DOUBLE });
    building.spaceInWalls(ctx, { level, inside: at(4500, 3500), number: "101", name: "Office" });

    // Each decision is a Storybook record; the report reads what it changed.
    const decided = [["dvr-dec-triple", "Triple glazing on the south windows"], ["dvr-dec-special", "Special window on the south wall"], ["dvr-dec-film", "Shading film instead of new windows"]] as const;
    for (const [determinationId, title] of decided) {
      ctx.edit({ type: "record_determination", determinationId, subject: { kind: "model" }, key: `design_decision.${determinationId}`, title, value: title, reasoning: "Example decision on a synthetic office unit.", decidedBy: "Example", confidence: "medium" });
    }
    const decisions = [
      { recordId: "dvr-dec-triple", from: "model" as const, to: triple },
      { recordId: "dvr-dec-special", from: "model" as const, to: special },
      { recordId: "dvr-dec-film", from: "model" as const, to: film },
    ];

    const value = documents.designValue(ctx, { decisions, cost: { source: book }, energyPrice });
    const usd = (major: number) => `$${Math.round(major).toLocaleString("en-US")}`;
    const payback = (p: (typeof value.rows)[number]["payback"]) => (!p ? "not compared" : p.kind === "years" ? `${p.years.toFixed(1)} years` : p.kind === "no_saving" ? "never (no saving)" : "no extra first cost");
    ctx.report("Design value report", {
      basis: value.basis,
      rows: value.rows.map((r) => ({
        decision: r.label,
        firstCost: r.firstCost ? usd(r.firstCost.deltaMinor / 100) : "not compared",
        annualKwh: r.annualEnergy ? Math.round(r.annualEnergy.deltaKwh) : "not compared",
        annualEnergyCost: r.annualEnergyCost ? usd(r.annualEnergyCost.delta) : "not compared",
        payback: payback(r.payback),
        notCompared: r.notCompared.filter((n) => n.column !== "carbon").map((n) => `${n.column}: ${n.reason}`),
      })),
      totals: {
        firstCost: value.totals.firstCost.value ? usd(value.totals.firstCost.value.deltaMinor / 100) : "not compared",
        firstCostLeftOut: value.totals.firstCost.leftOut,
        payback: value.totals.payback.value ? payback(value.totals.payback.value) : "not compared",
        paybackLeftOut: value.totals.payback.leftOut,
      },
    });
    const sheet = documents.sheet(ctx, { number: "G-296", name: "Design value report" });
    ctx.edit({ type: "create_text_note", itemId: ctx.id("dvr-prices"), ownerId: sheet, at: { x: 20, y: 20 }, width: 160, paragraphs: [{ runs: [{ text: "MADE-UP ENERGY PRICES: electricity 0.14 and fuel 0.04 USD per kWh, for illustration only.", bold: true }] }] });
    documents.placeDesignValue(ctx, sheet, { decisions, at: { x: mm(20), y: mm(40) }, energyPrice, showAmounts: true });
    const t = value.rows[0];
    ctx.label(`Triple glazing: ${t?.firstCost ? usd(t.firstCost.deltaMinor / 100) : "cost not compared"} first cost, payback ${payback(t?.payback)}`);
  },
});
