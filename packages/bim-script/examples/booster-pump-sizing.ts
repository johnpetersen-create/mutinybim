// SPDX-License-Identifier: Apache-2.0
/**
 * Run with npm run example -- booster-pump-sizing
 * Sizes a domestic water booster pump system per ASPE Vol. 2 Ch. 5 and IPC 604.3 / 604.8,
 * comparing a 10-story triplex 50/50/50 tower package against a WSFU-derived duplex 100/100
 * low-rise package, then places the live calculation block on a plumbing sheet.
 */
import { defineScript, documents, plumbing, units, type BoosterPumpSizingSpec } from "@permitzip/bim-script";

const { mm } = units;

export default defineScript({
  kind: "layout",
  reads: { kinds: ["sheet", "drawing_item"] },
  parameters: {
    sheet: { type: "text", label: "Number of the new sheet", default: "P-511", maxLength: 20 },
  },
  run(ctx, params) {
    ctx.note({
      publicNote:
        "Size domestic water booster pump packages per ASPE Vol. 2 Ch. 5 and IPC 604.3/604.8, and place the live calculation block on a plumbing sheet.",
    });

    const towerSpec: BoosterPumpSizingSpec = {
      mark: "BP-1",
      design_flow_gpm: 180,
      min_suction_psi: 45,
      max_suction_psi: 60,
      pump_elevation_ft: 0,
      suction_friction_loss_psi: 2,
      highest_fixture_elevation_ft: 110,
      min_fixture_residual_psi: 25,
      meter_loss_psi: 6,
      rpz_loss_psi: 12,
      piping_friction_loss_psi: 15,
      safety_margin_psi: 5,
      lowest_fixture_elevation_ft: 0,
      max_allowed_pressure_psi: 80,
      arrangement: "triplex_50_50_50",
      pump_efficiency: 0.7,
      motor_efficiency: 0.9,
      site_elevation_ft: 0,
      water_temp_f: 60,
      npshr_ft: 10,
      npsh_margin_ft: 2,
      min_cycle_minutes: 4,
      low_flow_shutdown_gpm: 25,
      cut_in_psi: 111,
      cut_out_psi: 126,
      precharge_psi: 109,
    };

    const lowRiseSpec: BoosterPumpSizingSpec = {
      mark: "BP-2",
      total_wsfu: 300,
      system_type: "flush_valve",
      min_suction_psi: 40,
      max_suction_psi: 45,
      highest_fixture_elevation_ft: 50,
      min_fixture_residual_psi: 25,
      meter_loss_psi: 4,
      rpz_loss_psi: 10,
      piping_friction_loss_psi: 8,
      lowest_fixture_elevation_ft: 0,
      arrangement: "duplex_100_100",
    };

    const tower = plumbing.boosterPumpSizing(ctx, towerSpec);
    const lowRise = plumbing.boosterPumpSizing(ctx, lowRiseSpec);

    ctx.report("Tower booster package (BP-1, triplex 50/50/50)", {
      status: tower.status,
      designFlowGpm: tower.detail.designFlowGpm,
      requiredDischargePsi: tower.detail.requiredDischargePsi,
      boostPsi: tower.detail.boostPsi,
      tdhFt: tower.detail.tdhFt,
      maxStaticLowestPsi: tower.detail.maxStaticLowestPsi,
      prvRequired: tower.detail.prvRequired,
      pumpFlowGpm: tower.detail.pumpFlowGpm,
      firmCapacityGpm: tower.detail.firmCapacityGpm,
      bhpPerPump: tower.detail.bhpPerPump,
      selectedMotorHp: tower.detail.selectedMotorHp,
      motorInputKwPerPump: tower.detail.motorInputKwPerPump,
      npshaFt: tower.detail.npshaFt,
      cavitationOk: tower.detail.cavitationOk,
      tankDrawdownGal: tower.detail.tankDrawdownGal,
      tankTotalGal: tower.detail.tankTotalGal,
    });

    ctx.report("Low-rise booster package (BP-2, 300 WSFU duplex 100/100)", {
      status: lowRise.status,
      designFlowGpm: lowRise.detail.designFlowGpm,
      tdhFt: lowRise.detail.tdhFt,
      prvRequired: lowRise.detail.prvRequired,
      selectedMotorHp: lowRise.detail.selectedMotorHp,
      cavitationOk: lowRise.detail.cavitationOk,
    });

    const sheet = documents.sheet(ctx, {
      number: params.sheet,
      name: "DOMESTIC WATER BOOSTER PUMP SIZING",
      discipline: "plumbing",
    });

    const block = plumbing.boosterPumpSizingBlock(towerSpec);
    documents.placeCalcBlock(ctx, sheet, block.template, { x: mm(25), y: mm(25) }, {
      title: "DOMESTIC WATER BOOSTER PUMP SIZING - BP-1",
      options: block.options,
    });

    ctx.label("Domestic water booster pump sizing calculation placed on sheet");
  },
});
