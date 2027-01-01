// SPDX-License-Identifier: Apache-2.0
/**
 * ASHRAE Handbook—HVAC Systems & Equipment Ch. 40 cooling tower thermal duty,
 * circulation flow, water mass balance (evaporation, drift, blowdown, make-up
 * water & pipe size), water chemistry TDS check, ASHRAE 90.1-2022 Table 6.8.1-7
 * fan gpm/hp check, and cold-water basin draindown check
 * (`mech.cooling_tower_sizing`) via `mechanical.coolingTowerSizing` and
 * `mechanical.coolingTowerBlock`, placed as a live calculation block on a new
 * sheet.
 *
 * Run it: `npm run example -- cooling-tower-sizing`
 */
import { defineScript, documents, mechanical, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: {},
  parameters: { sheet: { type: "text", label: "Number of the new sheet", default: "M-490", maxLength: 20 } },
  run(ctx, params) {
    ctx.label("Cooling tower thermal duty, water balance & ASHRAE 90.1 fan check on a new sheet");
    ctx.note({
      publicNote:
        "Run ASHRAE Ch. 40 cooling tower thermal duty, water mass balance, TDS chemistry, ASHRAE 90.1 Table 6.8.1-7 fan efficiency, and basin draindown sizing via mechanical.coolingTowerSizing, and place live calculation blocks on a new mechanical sheet.",
    });

    const plantTower = {
      chiller_tons: 500,
      ewt_f: 95,
      lwt_f: 85,
      wet_bulb_f: 78,
      cells: 2,
      redundancy: "n_plus_1" as const,
      evap_latent_fraction: 0.85,
      drift_rate_pct: 0.005,
      cycles_of_concentration: 5.0,
      makeup_tds_ppm: 250,
      max_basin_tds_ppm: 1500,
      peak_hours_per_day: 10,
      tower_type: "open_axial" as const,
      fan_hp_total: 30,
      piping_draindown_gal: 600,
      basin_volume_gal: 2500,
    };

    const result = mechanical.coolingTowerSizing(ctx, plantTower);
    const checked = ctx.calcs().find((c) => c.id === "mech.cooling_tower_sizing")?.references.count ?? 0;

    ctx.report("Cooling tower sizing (CT-1, 500-ton 2-cell N+1)", {
      passes: result.passes,
      heat_rejection_btuh: result.detail.heatRejectionBtuh,
      cti_nominal_tons: result.detail.ctiNominalTons,
      range_f: result.detail.rangeF,
      approach_f: result.detail.approachF,
      effectiveness_pct: result.detail.effectivenessPct,
      design_flow_gpm: result.detail.designFlowGpm,
      installed_cells: result.detail.installedCells,
      flow_per_cell_gpm: result.detail.flowPerCellGpm,
      evaporation_gpm: result.detail.evaporationGpm,
      drift_gpm: result.detail.driftGpm,
      blowdown_gpm: result.detail.blowdownGpm,
      makeup_gpm: result.detail.makeupGpm,
      makeup_gpd: result.detail.makeupGpd,
      recommended_makeup_pipe_in: result.detail.recommendedMakeupPipeIn,
      fan_gpm_per_hp: result.detail.fanGpmPerHp,
      fan_power_pass: result.detail.fanPowerPass,
      water_chemistry_pass: result.detail.waterChemistryPass,
      basin_pass: result.detail.basinPass,
      reference_cases: checked,
    });

    const block = mechanical.coolingTowerBlock({ ...plantTower, mark: "CT-1 (500-Ton Plant)" });
    const sheet = documents.sheet(ctx, { number: params.sheet, name: "COOLING TOWER SIZING & WATER BALANCE" });
    documents.placeCalcBlock(ctx, sheet, block.template, { x: units.mm(25), y: units.mm(20) }, {
      title: block.title,
      options: block.options,
    });
  },
});
