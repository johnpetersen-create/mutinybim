// SPDX-License-Identifier: Apache-2.0
/**
 * Design options side by side: one small office unit as it stands (double
 * glazing) against triple glazing, and against a window type the price book,
 * carbon factor set and maintenance rate book have no entries for.
 *
 * `checks.compareOptions` reads every column from the same model revision:
 * energy is `thermal.compareScenarios` (the analytical annual estimate), the
 * quantity changes come from the model, first cost prices the baseline and
 * each option's forked model with this script's own book, embodied carbon
 * applies caller-supplied attributed factors, and annual maintenance applies
 * caller-supplied maintenance rates (and handover care when present). Prices,
 * carbon factors and maintenance rates stay in this script; none are stored.
 * An option missing a rate or factor reads "not compared" with the reason,
 * never $0 or 0 kgCO2e. Ranking is per metric; there is no blended score.
 *
 * `documents.placeOptionComparison` puts the same comparison on a sheet as a
 * live block: it is drawn from the model each time, so an edit to a window
 * reprints it. Private first cost, carbon factors and maintenance rates read
 * "not compared" there, since a shared sheet has no reader for private data.
 *
 * Run it: `npm run example -- design-options-side-by-side`.
 */
import {
  building,
  checks,
  defineScript,
  documents,
  units,
  type CostSourceDef,
  type DesignOptionCarbonSource,
  type DesignOptionMaintenanceRate,
  type ScenarioOverlay,
} from "@permitzip/bim-script";

const { mm } = units;
// Clear of the building in the Showcase demo.
const at = (x: number, y: number) => ({ x: mm(250000 + x), y: mm(240000 + y) });

const DOUBLE = "dso-window-double";
const TRIPLE = "dso-window-triple";
const SPECIAL = "dso-window-special";

/** A made-up price book: a rate per window type, by count. It has no rate for the special window. */
const book: CostSourceDef = {
  id: "dso-estimate",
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
      provenance: { ownedBy: { party: "owner-1" }, source: "dso-estimate", date: "2026-12-01" },
    })),
};

/** Illustrative caller-supplied embodied carbon factors (A1-A3, kgCO2e per window). No factor for the special window. */
const carbonSource: DesignOptionCarbonSource = {
  id: "dso-carbon-illustrative",
  label: "Illustrative synthetic glazing factors",
  effectiveDate: "2026-12-01",
  module: "A1-A3",
  factors: [
    { id: "epd-double", typeId: DOUBLE, measure: "qto.count", per: "ea", kgCo2ePerUnit: 140, source: "Illustrative synthetic EPD (double glazing)" },
    { id: "epd-triple", typeId: TRIPLE, measure: "qto.count", per: "ea", kgCo2ePerUnit: 210, source: "Illustrative synthetic EPD (triple glazing)" },
  ],
};

/** Illustrative caller-supplied annual maintenance rates per window (minor units/yr). No rate for the special window. */
const maintenanceRates: readonly DesignOptionMaintenanceRate[] = [
  { typeId: DOUBLE, annualCostMinor: 6_500, source: "Illustrative synthetic FM schedule (double glazing)" },
  { typeId: TRIPLE, annualCostMinor: 4_500, source: "Illustrative synthetic FM schedule (triple glazing)" },
];

const options: ScenarioOverlay[] = [
  { scenario: { id: "triple", label: "Triple glazing", kind: "alternative" }, selectors: [{ where: { typeId: DOUBLE }, typeId: TRIPLE }] },
  { scenario: { id: "special", label: "Special window", kind: "alternative" }, selectors: [{ where: { typeId: DOUBLE }, typeId: SPECIAL }] },
];

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    ctx.note({ publicNote: "Compare a synthetic office unit's double glazing with two window options on energy, quantities, first cost, embodied carbon and annual maintenance." });
    // Only seed an unlocated model. Station references and coordinates may
    // already determine the climate even without a typed climate zone.
    const site = building.siteLocation(ctx);
    if (!site.climate && !site.location) building.setSiteLocation(ctx, { climate: { climateZone: "4A" } });
    for (const [typeId, name, u, shgc] of [[DOUBLE, "Double glazed window", 2.8, 0.4], [TRIPLE, "Triple glazed window", 1.0, 0.25], [SPECIAL, "Special glazed window", 0.8, 0.2]] as const) {
      ctx.edit({ type: "create_element_type", typeId, name, forKinds: ["opening"], values: { "architecture.thermal_transmittance": u, "architecture.shgc": shgc } });
    }
    const level = building.level(ctx, { name: "Options level", elevation: mm(0) });
    const outline = [at(0, 0), at(9000, 0), at(9000, 7000), at(0, 7000)];
    const walls = building.walls(ctx, { level, points: outline, closed: true, thickness: mm(278), height: mm(3000), values: { "material.layer_set": "architecture.ext_wall_stucco_r20", "architecture.is_external": true } });
    building.roof(ctx, { level, form: "flat", baseOffset: mm(3000), points: outline, values: { "material.layer_set": "architecture.roof_standing_seam_r30" } });
    for (const along of [1500, 4500, 7500]) building.window(ctx, { wall: walls.element(1), along: mm(along), width: mm(1800), height: mm(1500), sill: mm(900), typeId: DOUBLE });
    building.spaceInWalls(ctx, { level, inside: at(4500, 3500), number: "101", name: "Office" });

    const table = checks.compareOptions(ctx, {
      options,
      cost: { source: book },
      carbon: { source: carbonSource },
      maintenance: { currency: "USD", sourceId: "dso-fm-illustrative", rates: maintenanceRates },
    });
    const usd = (minor: number) => `$${(minor / 100).toLocaleString("en-US")}`;
    ctx.report("Design options side by side", {
      basis: table.basis,
      rows: [table.baseline, ...table.rows].map((r) => ({
        option: r.label,
        euiKbtuFt2: r.energy ? Number(r.energy.siteEuiKbtuPerFt2Yr.toFixed(2)) : "not compared",
        annualEnergyCost: r.energy ? `$${Math.round(r.energy.annualEnergyCostUsd)}` : "not compared",
        firstCost: r.cost ? usd(r.cost.totalMinor) : "not compared",
        costDelta: r.cost ? usd(r.cost.deltaMinor) : "not compared",
        embodiedCarbonKg: r.carbon ? r.carbon.totalKgCo2e : "not compared",
        carbonDeltaKg: r.carbon ? r.carbon.deltaKgCo2e : "not compared",
        annualMaintenance: r.maintenance?.annualCost ? `${usd(r.maintenance.annualCost.totalMinorPerYr)}/yr` : "not compared",
        maintenanceDelta: r.maintenance?.annualCost ? `${usd(r.maintenance.annualCost.deltaMinorPerYr)}/yr` : "not compared",
        changed: r.changedIds.length,
        notCompared: r.notCompared.map((n) => `${n.metric}: ${n.reason}`),
      })),
      rankedBy: table.rankedBy,
    });
    const sheet = documents.sheet(ctx, { number: "M-262", name: "Design options side by side" });
    documents.placeOptionComparison(ctx, sheet, { options, at: { x: mm(40), y: mm(30) } });
    const triple = table.rows.find((r) => r.option === "triple");
    ctx.label(`Triple glazing: ${triple?.cost ? usd(triple.cost.deltaMinor) : "cost not compared"} first cost, ${triple?.carbon ? `+${triple.carbon.deltaKgCo2e} kgCO2e` : "carbon not compared"}, ${triple?.maintenance?.annualCost ? `${usd(triple.maintenance.annualCost.deltaMinorPerYr)}/yr` : "maintenance not compared"}; special window: cost not compared`);
  },
});
