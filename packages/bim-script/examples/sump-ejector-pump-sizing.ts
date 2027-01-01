// SPDX-License-Identifier: Apache-2.0
/**
 * Run with npm run example -- sump-ejector-pump-sizing
 * Sizes a commercial basement duplex sewage ejector basin (60 DFU, 3" Sch 40 PVC,
 * 48" pit) and an ASME A17.1 duplex elevator pit clear-water sump (2 elevators @
 * 50 gpm each, 2.5" Sch 40 steel, 36" pit) per IPC 2021 §712 & ASPE Vol. 2, and
 * places live calculation sheet blocks on sheet P-510.
 */
import { defineScript, documents, plumbing, units, type SumpEjectorPumpSpec } from "@permitzip/bim-script";

const SEWAGE_EJECTOR_SE1: SumpEjectorPumpSpec = {
  service_type: "sewage_ejector",
  drainage_fixture_units_dfu: 60,
  pump_arrangement: "duplex",
  discharge_pipe_in: 3,
  discharge_material: "sch40_pvc",
  static_lift_ft: 18,
  discharge_length_ft: 65,
  minor_loss_k_total: 5.0,
  pit_diameter_in: 48,
  inlet_invert_below_rim_ft: 3.0,
  drawdown_depth_ft: 1.5,
  bottom_dead_depth_ft: 1.0,
};

const ELEVATOR_SUMP_SP1: SumpEjectorPumpSpec = {
  service_type: "clear_water_sump",
  elevator_pit_count: 2,
  pump_arrangement: "duplex",
  pump_design_gpm: 100,
  discharge_pipe_in: 2.5,
  discharge_material: "sch40_steel",
  static_lift_ft: 22,
  discharge_length_ft: 80,
  minor_loss_k_total: 5.0,
  pit_diameter_in: 36,
  inlet_invert_below_rim_ft: 2.0,
  drawdown_depth_ft: 2.0,
  bottom_dead_depth_ft: 1.0,
};

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["sheet"], calc: ["plumbing.sump_ejector_pump"] },
  parameters: {
    sheet: { type: "text", label: "Number of the plumbing calc sheet", default: "P-510", maxLength: 20 },
  },
  run(ctx, params) {
    ctx.note({
      publicNote:
        "Size commercial duplex sewage ejector SE-1 (60 DFU) and duplex elevator pit sump SP-1 (2 elevators per ASME A17.1) under IPC 2021 §712 & ASPE Vol. 2 and place live calc blocks on sheet P-510.",
    });

    const sheet = documents.sheet(ctx, {
      number: params.sheet,
      name: "SUMP & SEWAGE EJECTOR CALCULATIONS",
      discipline: "plumbing",
    });

    const se1 = plumbing.sumpEjectorPumpBlock(ctx, {
      sheet,
      at: { x: units.mm(25), y: units.mm(25) },
      mark: "SE-1",
      inputs: SEWAGE_EJECTOR_SE1,
      textSize: units.mm(2.2),
    });

    const sp1 = plumbing.sumpEjectorPumpBlock(ctx, {
      sheet,
      at: { x: units.mm(465), y: units.mm(25) },
      mark: "SP-1",
      inputs: ELEVATOR_SUMP_SP1,
      textSize: units.mm(2.2),
    });

    ctx.report("SE-1 Duplex Sewage Ejector", {
      status: se1.result.status,
      peakInflowGpm: se1.result.peakInflowGpm,
      pumpDesignGpm: se1.result.pumpDesignGpm,
      velocityFps: se1.result.dischargeVelocityFps,
      tdhFt: se1.result.tdhFt,
      motorHp: se1.result.motorHp,
      workingVolumeGal: se1.result.workingVolumeGal,
      startsPerHr: se1.result.worstCaseStartsPerHr,
      minRunTimeMin: se1.result.minRunTimeMin,
      detentionMin: se1.result.detentionMin,
      itemId: se1.itemId,
    });

    ctx.report("SP-1 Elevator Pit Sump", {
      status: sp1.result.status,
      peakInflowGpm: sp1.result.peakInflowGpm,
      pumpDesignGpm: sp1.result.pumpDesignGpm,
      velocityFps: sp1.result.dischargeVelocityFps,
      tdhFt: sp1.result.tdhFt,
      motorHp: sp1.result.motorHp,
      workingVolumeGal: sp1.result.workingVolumeGal,
      startsPerHr: sp1.result.worstCaseStartsPerHr,
      minRunTimeMin: sp1.result.minRunTimeMin,
      itemId: sp1.itemId,
    });

    ctx.label(`Sump & sewage ejector sizing blocks placed on ${params.sheet}`);
  },
});
