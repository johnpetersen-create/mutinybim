// SPDX-License-Identifier: Apache-2.0
import { defineScript, documents, plumbing, units } from "@permitzip/bim-script";

/**
 * NFPA 20-2022 stationary fire pump sizing, churn working-pressure audit,
 * electric & diesel driver selection, Table 4.28(a) piping, and jockey pump
 * controller setpoints — plus live calculation blocks on sheet FP-502.
 */
export default defineScript({
  kind: "layout",
  parameters: {},
  reads: { levels: true, kinds: ["sheet"], calc: ["plumbing.fire_pump_nfpa20"] },
  run(ctx) {
    // 1. Primary 750 gpm electric fire pump (480 V 3-phase, 175 psi components)
    const electricSpec = {
      mark: "FP-1",
      demand_flow_gpm: 750,
      demand_pressure_psi: 125,
      suction_static_psi: 55,
      suction_residual_psi: 40,
      driver_type: "electric" as const,
      voltage_v: 480,
      component_rating_psi: 175,
    };
    const electric = plumbing.firePumpNfpa20(ctx, electricSpec);

    // 2. High-elevation diesel fire pump fed from a hydrant flow test (300 psi high-pressure system)
    const dieselSpec = {
      mark: "FP-2D",
      demand_flow_gpm: 1200,
      demand_pressure_psi: 145,
      flow_test: { static_psi: 65, residual_psi: 48, test_flow_gpm: 1200 },
      driver_type: "diesel" as const,
      elevation_ft: 4300,
      ambient_temp_f: 97,
      component_rating_psi: 300,
    };
    const diesel = plumbing.firePumpNfpa20(ctx, dieselSpec);

    // 3. Place live calculation blocks onto sheet FP-502
    const sheet = documents.sheet(ctx, {
      number: "FP-502",
      name: "FIRE PUMP SIZING (NFPA 20)",
      discipline: "plumbing",
    });

    const electricBlock = plumbing.firePumpNfpa20Block(electricSpec);
    const dieselBlock = plumbing.firePumpNfpa20Block(dieselSpec);

    const b1 = documents.placeCalcBlock(
      ctx,
      sheet,
      electricBlock.template,
      { x: units.mm(25), y: units.mm(30) },
      { graphics: { maxWidthMm: 340 }, options: electricBlock.options },
    );
    const b2 = documents.placeCalcBlock(
      ctx,
      sheet,
      dieselBlock.template,
      { x: units.mm(395), y: units.mm(30) },
      { graphics: { maxWidthMm: 340 }, options: dieselBlock.options },
    );

    ctx.note({
      publicNote: "Sized FP-1 (750 gpm electric) and FP-2D (1,000 gpm diesel) per NFPA 20-2022 and placed live calculation blocks on sheet FP-502.",
    });

    ctx.report("FP-1 Electric Fire Pump (NFPA 20)", {
      status: electric.status,
      ratedFlowGpm: electric.detail.ratedFlowGpm,
      ratedPressurePsi: electric.detail.ratedPressurePsi,
      maxSystemPressurePsi: electric.detail.maxSystemPressurePsi,
      driverHp: electric.detail.selectedDriverHp,
      flaA: Math.round((electric.detail.fullLoadAmps ?? 0) * 10) / 10,
      lraA: Math.round((electric.detail.lockedRotorAmps ?? 0) * 10) / 10,
      suctionPipeIn: electric.detail.selectedSuctionPipeIn,
      suctionVelocity150Fps: Math.round(electric.detail.suctionVelocity150Fps * 100) / 100,
      jockeyFlowGpm: electric.detail.jockeyFlowGpm,
      firePumpStartPsi: electric.detail.firePumpStartPsi,
      blockId: b1,
    });

    ctx.report("FP-2D Diesel Fire Pump (NFPA 20)", {
      status: diesel.status,
      ratedFlowGpm: diesel.detail.ratedFlowGpm,
      ratedPressurePsi: diesel.detail.ratedPressurePsi,
      maxSystemPressurePsi: diesel.detail.maxSystemPressurePsi,
      totalDeratePct: diesel.detail.totalDeratePct,
      driverHp: diesel.detail.selectedDriverHp,
      minFuelTankGal: diesel.detail.minFuelTankGal,
      suctionPipeIn: diesel.detail.selectedSuctionPipeIn,
      blockId: b2,
    });
  },
});
