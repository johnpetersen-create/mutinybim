// SPDX-License-Identifier: Apache-2.0
/**
 * Design value report: what each design decision changed. One small office
 * unit as built (double glazing), and three recorded decisions taken on it:
 * triple glazing, a window type the price book, carbon source and handover
 * maintenance fields lack data for, and a cheaper shading film that changes
 * values only.
 *
 * `documents.designValue` reads each decision from one model revision: first
 * cost with this script's own book, annual energy from the analytical annual
 * estimate (`thermal.compareScenarios`), annual energy cost at this script's
 * own energy prices, simple payback, EN 15978 A1-A3 embodied carbon from
 * caller-supplied factors, and annual maintenance cost from `#2263` handover
 * `maintenance_tasks` priced with caller service rates. Private books and
 * rates stay in the script; missing data reads "not compared" with the reason,
 * never zero. Totals name the decisions left out.
 *
 * `documents.placeDesignValue` puts the report on a sheet as a live block.
 * `documents.exportModel` with `format: "metrics-json"` exports the ledger
 * inside a digested performance metrics package (#2298).
 *
 * Run it: `npm run example -- design-value-report`.
 */
import {
  building,
  defineScript,
  documents,
  units,
  type CostSourceDef,
  type EmbodiedCarbonSource,
  type MaintenanceCostSource,
  type MetricSet,
  type ScenarioOverlay,
} from "@permitzip/bim-script";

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
/** Illustrative EN 15978 A1-A3 embodied carbon factors (missing SPECIAL on purpose). */
const carbonSource: EmbodiedCarbonSource = {
  id: "dvr-epd-2026",
  label: "Illustrative Window EPD Table",
  version: "2026.1",
  factors: [
    { id: "epd-win-double", typeId: DOUBLE, a1a3KgCo2e: 180, declaredUnit: "ea", source: "Illustrative EPD" },
    { id: "epd-win-triple", typeId: TRIPLE, a1a3KgCo2e: 230, declaredUnit: "ea", source: "Illustrative EPD" },
  ],
};
/** Made-up private service rates over handover `maintenance_tasks`. */
const maintenanceRates: MaintenanceCostSource = {
  currency: "USD",
  source: "Illustrative O&M Schedule",
  rates: [
    { task: "Inspect perimeter sealant", costPerVisit: 40 },
    { task: "Adjust triple-pane sash", costPerVisit: 30 },
  ],
};

const triple: ScenarioOverlay = { scenario: { id: "triple", label: "Triple glazing", kind: "alternative" }, selectors: [{ where: { typeId: DOUBLE }, typeId: TRIPLE }] };
const special: ScenarioOverlay = { scenario: { id: "special", label: "Special window", kind: "alternative" }, selectors: [{ where: { typeId: DOUBLE }, typeId: SPECIAL }] };
const film: ScenarioOverlay = { scenario: { id: "film", label: "Shading film", kind: "alternative" }, selectors: [{ where: { typeId: DOUBLE }, values: { "architecture.shgc": 0.3 } }] };

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    ctx.note({ publicNote: "Report what three recorded window decisions changed in first cost, energy, payback, A1-A3 carbon and annual maintenance on a synthetic office unit." });
    const site = building.siteLocation(ctx);
    if (!site.climate && !site.location) building.setSiteLocation(ctx, { climate: { climateZone: "4A" } });
    ctx.edit({
      type: "create_element_type", typeId: DOUBLE, name: "Double glazed window", forKinds: ["opening"],
      values: { "architecture.thermal_transmittance": 2.8, "architecture.shgc": 0.4, maintenance_tasks: "Inspect perimeter sealant | 12 | O&M 3.1" },
    });
    ctx.edit({
      type: "create_element_type", typeId: TRIPLE, name: "Triple glazed window", forKinds: ["opening"],
      values: { "architecture.thermal_transmittance": 1.0, "architecture.shgc": 0.25, maintenance_tasks: "Inspect perimeter sealant | 24 | O&M 3.2\nAdjust triple-pane sash | 12 | O&M 3.3" },
    });
    ctx.edit({
      type: "create_element_type", typeId: SPECIAL, name: "Special glazed window", forKinds: ["opening"],
      values: { "architecture.thermal_transmittance": 0.8, "architecture.shgc": 0.2 },
    });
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

    const value = documents.designValue(ctx, {
      decisions,
      cost: { source: book },
      energyPrice,
      carbon: { source: carbonSource },
      maintenance: maintenanceRates,
    });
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
        carbonKgCo2e: r.carbon ? Math.round(r.carbon.deltaKgCo2e) : "not compared",
        annualMaintenanceCost: r.annualMaintenanceCost ? `${usd(r.annualMaintenanceCost.delta)}/yr` : "not compared",
        notCompared: r.notCompared.map((n) => `${n.column}: ${n.reason}`),
      })),
      totals: {
        firstCost: value.totals.firstCost.value ? usd(value.totals.firstCost.value.deltaMinor / 100) : "not compared",
        firstCostLeftOut: value.totals.firstCost.leftOut,
        payback: value.totals.payback.value ? payback(value.totals.payback.value) : "not compared",
        paybackLeftOut: value.totals.payback.leftOut,
        carbonKgCo2e: value.totals.carbon.value ? Math.round(value.totals.carbon.value.deltaKgCo2e) : "not compared",
        carbonLeftOut: value.totals.carbon.leftOut,
        annualMaintenanceCost: value.totals.annualMaintenanceCost.value ? `${usd(value.totals.annualMaintenanceCost.value.delta)}/yr` : "not compared",
        annualMaintenanceLeftOut: value.totals.annualMaintenanceCost.leftOut,
      },
    });
    const sheet = documents.sheet(ctx, { number: "G-296", name: "Design value report" });
    ctx.edit({
      type: "create_text_note", itemId: ctx.id("dvr-prices"), ownerId: sheet, at: { x: 20, y: 20 }, width: 160,
      paragraphs: [{ runs: [{ text: "MADE-UP RATES: electricity 0.14 and fuel 0.04 USD/kWh; illustrative EPD factors and O&M visit rates, for demonstration only.", bold: true }] }],
    });
    documents.placeDesignValue(ctx, sheet, {
      decisions,
      at: { x: mm(20), y: mm(40) },
      energyPrice,
      carbon: { source: carbonSource },
      maintenance: maintenanceRates,
      showAmounts: true,
    });

    // Export the design value ledger in a performance metrics package (#2298).
    const metricSet: MetricSet = {
      id: "design-value-metrics",
      label: "Design value metrics",
      metrics: [
        { id: "openings", read: "elements.count", label: "Openings", kinds: ["opening"] },
        { id: "triple_carbon", read: "mech.design_value", label: "Triple glazing A1-A3 carbon delta", options: { decision: decisions[0], column: "carbon", carbon: { source: carbonSource } } },
        { id: "triple_energy", read: "mech.design_value", label: "Triple glazing annual energy delta", options: { decision: decisions[0], column: "annualEnergy" } },
      ],
    };
    documents.exportModel(ctx, {
      format: "metrics-json",
      metrics: metricSet,
      designValue: { decisions, carbon: { source: carbonSource } },
      fileName: "design-value-metrics.json",
      label: "Design value metrics package (JSON)",
    });

    const t = value.rows[0];
    ctx.label(`Triple glazing: ${t?.firstCost ? usd(t.firstCost.deltaMinor / 100) : "cost not compared"} first cost, payback ${payback(t?.payback)}`);
  },
});
