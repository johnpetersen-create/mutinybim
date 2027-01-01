// SPDX-License-Identifier: Apache-2.0
/**
 * ARCSA/ASPE/ANSI 63-2020, CSA B805, and IPC Chapter 13 commercial rainwater
 * harvesting cistern sizing, first-flush diversion, steady-state 12-month
 * water balance, and potable water offset (`plumbing.rainwater_harvesting`) via
 * `plumbing.rainwaterHarvesting` and `plumbing.rainwaterHarvestingBlock`, plus
 * a live calculation sheet block placed on sheet P-507.
 *
 * Run it: `npm run example -- rainwater-harvesting`
 */
import { defineScript, documents, plumbing, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: {},
  parameters: {
    sheet: { type: "text", label: "Number of the new sheet", default: "P-507", maxLength: 20 },
  },
  run(ctx, params) {
    ctx.label("Rainwater harvesting cistern sizing and monthly water balance on a new sheet");
    ctx.note({
      publicNote:
        "Run ARCSA/ASPE 63-2020 rainwater harvesting cistern sizing and periodic monthly water balance via plumbing.rainwaterHarvesting across commercial office, auto-sized cooling-tower campus, and arid shortfall scenarios, then place the live calculation block on sheet P-507.",
    });

    const seattleOfficeSpec = {
      catchment_area_sf: 40_000,
      roof_surface: "membrane_tpo_epdm" as const,
      filter_efficiency: 0.9,
      first_flush_gal_per_1000sf: 10,
      storm_events_per_month: 4,
      monthly_rainfall_in: [5.6, 3.8, 3.9, 2.8, 1.9, 1.5, 0.7, 0.9, 1.6, 3.6, 6.2, 5.4],
      toilet_urinal_gpd: 1200,
      operating_days_per_month: 22,
      cistern_capacity_gal: 15_000,
      drought_reserve_days: 14,
      usable_fraction: 0.85,
      target_potable_offset_pct: 70,
      makeup_supply_gpm: 10,
    };

    const seattle = plumbing.rainwaterHarvesting(ctx, seattleOfficeSpec);
    const checked = ctx.calcs().find((c) => c.id === "plumbing.rainwater_harvesting")?.references.count ?? 0;

    ctx.report("Seattle office rainwater cistern (ARCSA/ASPE 63)", {
      pass: seattle.pass,
      potable_offset_pct: seattle.potableOffsetPct,
      capture_efficiency_pct: seattle.captureEfficiencyPct,
      annual_yield_gal: seattle.detail.annualYieldGal,
      annual_demand_gal: seattle.detail.annualDemandGal,
      annual_potable_makeup_gal: seattle.detail.annualPotableMakeupGal,
      annual_overflow_gal: seattle.detail.annualOverflowGal,
      peak_deficit_month: seattle.detail.peakDeficitMonth,
      recommended_cistern_gal: seattle.recommendedCisternGal,
      active_cistern_gal: seattle.activeCisternGal,
      required_makeup_gpm: seattle.detail.requiredMakeupGpm,
      reference_cases: checked,
    });

    const atlantaCampus = plumbing.rainwaterHarvesting(ctx, {
      catchment_area_sf: 80_000,
      roof_surface: "metal_standing_seam",
      filter_efficiency: 0.9,
      first_flush_gal_per_1000sf: 10,
      storm_events_per_month: 4,
      monthly_rainfall_in: [4.5, 4.4, 4.8, 3.6, 3.8, 4.2, 5.0, 4.1, 4.0, 3.3, 3.9, 4.3],
      cooling_tower_makeup_gpd: 2500,
      irrigation_monthly_gal: [0, 0, 20_000, 50_000, 95_000, 140_000, 175_000, 160_000, 95_000, 35_000, 0, 0],
      operating_days_per_month: 30,
      target_potable_offset_pct: 75,
    });

    ctx.report("Atlanta campus auto-sized cistern", {
      pass: atlantaCampus.pass,
      sizing_mode: atlantaCampus.detail.cisternSizingMode,
      recommended_cistern_gal: atlantaCampus.recommendedCisternGal,
      potable_offset_pct: atlantaCampus.potableOffsetPct,
      capture_efficiency_pct: atlantaCampus.captureEfficiencyPct,
    });

    const aridShortfall = plumbing.rainwaterHarvesting(ctx, {
      catchment_area_sf: 15_000,
      roof_surface: "asphalt_shingle",
      storm_events_per_month: [2, 2, 2, 1, 1, 0, 2, 3, 2, 1, 1, 2],
      monthly_rainfall_in: [0.9, 0.8, 0.9, 0.2, 0.1, 0.0, 0.9, 1.0, 0.6, 0.5, 0.6, 0.8],
      monthly_demand_gal: [12_000, 12_000, 14_000, 16_000, 18_000, 20_000, 20_000, 20_000, 18_000, 15_000, 13_000, 12_000],
      cistern_capacity_gal: 2500,
      target_potable_offset_pct: 50,
    });

    ctx.report("Arid southwest shortfall check", {
      pass: aridShortfall.pass,
      potable_offset_pct: aridShortfall.potableOffsetPct,
      annual_potable_makeup_gal: aridShortfall.detail.annualPotableMakeupGal,
      peak_deficit_month: aridShortfall.detail.peakDeficitMonth,
    });

    const block = plumbing.rainwaterHarvestingBlock({
      ...seattleOfficeSpec,
      mark: "CIS-1 Seattle Office",
    });
    const sheet = documents.sheet(ctx, {
      number: params.sheet,
      name: "RAINWATER HARVESTING CISTERN & WATER BALANCE",
    });
    documents.placeCalcBlock(ctx, sheet, block.template, { x: units.mm(25), y: units.mm(20) }, {
      title: block.title,
      options: block.options,
    });
  },
});
