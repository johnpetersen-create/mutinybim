// SPDX-License-Identifier: Apache-2.0
/**
 * ASHRAE Handbook—HVAC Systems and Equipment Ch. 32 & ASHRAE 90.1-2022
 * Table 6.8.1-6 commercial heating boiler plant sizing (`mech.boiler_sizing`)
 * via `mechanical.boilerSizing` and `mechanical.boilerSizingBlock`, plus live
 * calculation blocks placed on a new mechanical calculation sheet.
 *
 * Demonstrates:
 * 1. 1,200 MBH office 2x67% gas condensing HW plant at 160/120 °F (PASS).
 * 2. 2,400 MBH hospital N+1 (3 boilers) at 5,280 ft Denver altitude with
 *    4%/1,000 ft NFPA 54 / IFGC derating, 1.10 pickup, and 300 MBH DHW (PASS).
 * 3. 800 MBH high-return-temp (150 °F > 130 °F dew point) condensing plant
 *    with 30% glycol and part-load short-cycling warning.
 *
 * Run it: `npm run example -- boiler-plant-sizing`
 */
import { defineScript, documents, mechanical, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: {},
  parameters: {
    sheet: { type: "text", label: "Number of the new sheet", default: "M-505", maxLength: 20 },
  },
  run(ctx, params) {
    ctx.label("Commercial heating boiler plant sizing on a new sheet");
    ctx.note({
      publicNote:
        "Run ASHRAE Ch. 32 & 90.1-2022 Table 6.8.1-6 boiler plant sizing (2x67% condensing office plant, 5,280 ft Denver N+1 hospital plant, and high-return-temp condensing/short-cycling warning case) and place live calculation blocks on a new sheet.",
    });

    const officeInputs = {
      design_load_mbh: 1200,
      piping_pickup_factor: 1.0,
      redundancy: "2x67%" as const,
      boiler_type: "gas_condensing_hw" as const,
      thermal_efficiency: 0.94,
      supply_water_temp_f: 160,
      return_water_temp_f: 120,
      elevation_ft: 0,
      turndown_ratio: 10,
      min_building_load_mbh: 120,
    };

    const denverHospitalInputs = {
      design_load_mbh: 2400,
      piping_pickup_factor: 1.1,
      dhw_indirect_load_mbh: 300,
      redundancy: "N+1" as const,
      boiler_count: 3,
      boiler_type: "gas_non_condensing_hw" as const,
      thermal_efficiency: 0.85,
      supply_water_temp_f: 180,
      return_water_temp_f: 150,
      elevation_ft: 5280,
      altitude_derate_pct_per_1000ft: 4,
      turndown_ratio: 5,
      min_building_load_mbh: 350,
    };

    const warningInputs = {
      design_load_mbh: 800,
      redundancy: "N+1" as const,
      boiler_count: 2,
      boiler_type: "gas_condensing_hw" as const,
      thermal_efficiency: 0.92,
      supply_water_temp_f: 170,
      return_water_temp_f: 150,
      glycol_pct: 30,
      turndown_ratio: 5,
      min_building_load_mbh: 100,
    };

    const office = mechanical.boilerSizing(ctx, officeInputs);
    const denver = mechanical.boilerSizing(ctx, denverHospitalInputs);
    const warning = mechanical.boilerSizing(ctx, warningInputs);
    const refCount = ctx.calcs().find((c) => c.id === "mech.boiler_sizing")?.references.count ?? 0;

    ctx.report("Office 2x67% gas condensing HW plant (1,200 MBH)", {
      passes: office.passes,
      efficiency_check: office.efficiencyCheck,
      per_boiler_output_mbh: office.detail.perBoilerOutputMbh,
      installed_capacity_mbh: office.detail.installedCapacityMbh,
      firm_capacity_mbh: office.detail.firmCapacityMbh,
      plant_gas_cfh: office.detail.plantGasCfh,
      per_boiler_gpm: office.detail.perBoilerFlowGpm,
      plant_condensate_gph: office.detail.plantCondensateGph,
      plant_turndown: office.detail.plantEffectiveTurndown,
      reference_cases: refCount,
    });

    ctx.report("Denver 5,280 ft hospital N+1 plant (2,400 MBH + 300 DHW)", {
      passes: denver.passes,
      gross_output_mbh: denver.detail.grossOutputMbh,
      altitude_derate_factor: denver.detail.altitudeDerateFactor,
      per_boiler_site_input_mbh: denver.detail.perBoilerSiteInputMbh,
      per_boiler_sea_level_input_mbh: denver.detail.perBoilerSeaLevelInputMbh,
      plant_sea_level_input_mbh: denver.detail.plantSeaLevelInputMbh,
      per_boiler_gpm: denver.detail.perBoilerFlowGpm,
    });

    ctx.report("High return-temp condensing & short-cycling warning case", {
      condensing_risk: warning.detail.condensingRisk,
      short_cycling_risk: warning.detail.shortCyclingRisk,
      per_boiler_gpm_30pct_glycol: warning.detail.perBoilerFlowGpm,
      warnings: warning.calculation.ok
        ? warning.calculation.run.issues.filter((i) => i.severity === "warning").map((i) => i.message)
        : [],
    });

    const sheet = documents.sheet(ctx, { number: params.sheet, name: "HEATING BOILER PLANT SIZING (ASHRAE CH. 32)" });
    const officeBlock = mechanical.boilerSizingBlock({ ...officeInputs, mark: "Office 2x67% Condensing HW" });
    const denverBlock = mechanical.boilerSizingBlock({ ...denverHospitalInputs, mark: "Denver Hospital N+1 (5,280 ft)" });

    documents.placeCalcBlock(ctx, sheet, officeBlock.template, { x: units.mm(25), y: units.mm(20) }, {
      title: officeBlock.title,
      options: officeBlock.options,
    });
    documents.placeCalcBlock(ctx, sheet, denverBlock.template, { x: units.mm(240), y: units.mm(20) }, {
      title: denverBlock.title,
      options: denverBlock.options,
    });
  },
});
