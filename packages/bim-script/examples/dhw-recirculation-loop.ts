// SPDX-License-Identifier: Apache-2.0
/**
 * Run with npm run example -- dhw-recirculation-loop
 * Sizes a 4-story hotel copper domestic hot water (DHW) recirculation loop per
 * ASPE Vol. 2 / ASHRAE 90.1-2022 Table 6.8.3-1 / IECC C404.4, verifies copper
 * erosion-corrosion velocity and pump TDH, and places a live calculation block
 * on sheet P-509.
 */
import { defineScript, documents, plumbing, units } from "@permitzip/bim-script";

const { ft, mm } = units;

export default defineScript({
  kind: "layout",
  reads: { kinds: ["sheet"], calc: ["plumbing.dhw_recirculation_loop"] },
  parameters: {
    sheet: { type: "text", label: "Number of the new sheet", default: "P-509", maxLength: 20 },
  },
  run(ctx, params) {
    ctx.note({
      publicNote:
        "Calculate ASPE Vol. 2 / ASHRAE 90.1-2022 DHW recirculation loop cylindrical heat loss, circulator flow and TDH, pipe insulation compliance, and copper erosion-corrosion velocity, then place the live calculation block on sheet " +
        params.sheet +
        ".",
    });

    const loopSpec = {
      loopName: "4-Story Hotel DHW Loop A",
      basis: "ASPE Vol. 2 / ASHRAE 90.1-2022 Table 6.8.3-1 / IECC C404.4",
      supplyTemp: units.of("temperature", 140, "degF"),
      allowableDeltaTF: 10,
      fittingAllowancePct: 30,
      staticBalancingLoss: ft(5),
      pumpEfficiency: 0.45,
      operatingHoursPerDay: 24,
      segments: [
        { id: "S-MAIN", nominalSizeIn: 2 as const, length: ft(250), pipeMaterial: "copper_l" as const, insulationThicknessIn: 1.5 as const, insulationK: 0.27, ambientTemp: 70, segmentRole: "supply_main" as const },
        { id: "S-RISER", nominalSizeIn: 1.25 as const, length: ft(150), pipeMaterial: "copper_l" as const, insulationThicknessIn: 1 as const, insulationK: 0.27, ambientTemp: 70, segmentRole: "supply_riser" as const },
        { id: "R-RISER", nominalSizeIn: 0.75 as const, length: ft(150), pipeMaterial: "copper_l" as const, insulationThicknessIn: 1 as const, insulationK: 0.27, ambientTemp: 70, segmentRole: "return_riser" as const },
        { id: "R-MAIN", nominalSizeIn: 0.75 as const, length: ft(250), pipeMaterial: "copper_l" as const, insulationThicknessIn: 1 as const, insulationK: 0.27, ambientTemp: 70, segmentRole: "return_main" as const },
      ],
    };

    const res = plumbing.dhwRecirculationLoop(ctx, loopSpec);
    if (!res.ok) throw new Error(res.reason);
    const val = (key: string) => res.run.values.find((v) => v.key === key)?.value;
    ctx.report("DHW Recirculation Loop Summary", {
      status: val("status"),
      totalHeatLossBtuh: val("total_heat_loss_btuh"),
      requiredPumpGpm: val("required_pump_gpm"),
      totalDynamicHeadFt: val("total_dynamic_head_ft"),
      governingReturnVelocityFps: val("governing_return_velocity_fps"),
      insulationCompliant: val("insulation_compliant"),
      velocityCompliant: val("velocity_compliant"),
      pumpInputW: val("pump_input_w"),
      annualStandbyLossMmbtu: val("annual_standby_loss_mmbtu"),
    });

    const sheet = documents.sheet(ctx, { number: params.sheet, name: "DHW RECIRCULATION LOOP CALCULATION" });
    const block = plumbing.dhwRecirculationLoopBlock({ ...loopSpec, mark: "RP-1" });
    documents.placeCalcBlock(ctx, sheet, block.template, { x: mm(25), y: mm(25) }, { options: block.options });
    ctx.label(`DHW recirculation loop calculation placed on ${params.sheet}`);
  },
});
