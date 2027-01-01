// SPDX-License-Identifier: Apache-2.0
/**
 * IEEE Std 399 (Brown Book) & NEC Table 430.7(B) / NEMA MG 1 motor starting
 * voltage dip, locked-rotor inrush, and reduced-voltage starter sizing study.
 *
 * Evaluates a 75 HP chiller pump (DOL on a 1500 kVA transformer) and a 250 HP
 * chiller compressor (DOL failure vs 65% autotransformer compliance on a
 * 1000 kVA transformer with 15 MVA utility source and 300 ft feeder), and
 * places two live `electrical.motor_starting_vd` calculation blocks side by
 * side on sheet E-709.
 *
 * Run with: `npm run example -- motor-starting-voltage-dip`.
 */
import { defineScript, documents, electrical, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { kinds: ["sheet", "drawing_item"] },
  parameters: {},
  notes: {
    publicNote:
      "Run IEEE Std 399 motor starting voltage dip calculations for CHWP-1 (75 HP DOL) and CH-1 (250 HP DOL vs 65% autotransformer) and place live calc blocks on sheet E-709.",
  },
  run(ctx) {
    ctx.note({
      publicNote:
        "IEEE Std 399 / NEC Table 430.7(B) motor starting voltage dip study placed on sheet E-709: CHWP-1 passes across-the-line (DOL); CH-1 fails DOL (15.16% bus dip, 79.44% terminal V) and passes with a 65% autotransformer starter (7.28% bus dip, 90.14% terminal V).",
    });

    const sheet = documents.sheet(ctx, {
      number: "E-709",
      name: "MOTOR STARTING VOLTAGE DIP",
      discipline: "electrical",
    });

    const chwp1Block = electrical.motorStartingVdBlock(ctx, {
      sheet,
      at: { x: units.mm(25), y: units.mm(25) },
      mark: "CHWP-1",
      textSize: units.mm(2.2),
      inputs: {
        motor_label: "CHWP-1 75 HP Chiller Pump",
        motor_hp: 75,
        system_voltage_v: 480,
        nema_code_letter: "G",
        starter_type: "dol",
        transformer_kva: 1500,
        transformer_z_pct: 5.75,
        transformer_xr_ratio: 6.0,
        feeder_length_ft: 120,
        feeder_r_ohm_per_kft: 0.1,
        feeder_x_ohm_per_kft: 0.054,
        parallel_sets: 1,
      },
    });

    const ch1Dol = electrical.motorStartingVd(ctx, {
      motor_label: "CH-1 250 HP Compressor (DOL Check)",
      motor_hp: 250,
      system_voltage_v: 480,
      nema_code_letter: "G",
      starter_type: "dol",
      transformer_kva: 1000,
      transformer_z_pct: 5.75,
      transformer_xr_ratio: 6.0,
      utility_fault_mva: 15,
      utility_xr_ratio: 15.0,
      feeder_length_ft: 300,
      feeder_r_ohm_per_kft: 0.054,
      feeder_x_ohm_per_kft: 0.052,
      parallel_sets: 2,
    });

    const ch1AutoBlock = electrical.motorStartingVdBlock(ctx, {
      sheet,
      at: { x: units.mm(425), y: units.mm(25) },
      mark: "CH-1",
      textSize: units.mm(2.2),
      inputs: {
        motor_label: "CH-1 250 HP Compressor (65% Autotransformer)",
        motor_hp: 250,
        system_voltage_v: 480,
        nema_code_letter: "G",
        starter_type: "autotransformer_65",
        transformer_kva: 1000,
        transformer_z_pct: 5.75,
        transformer_xr_ratio: 6.0,
        utility_fault_mva: 15,
        utility_xr_ratio: 15.0,
        feeder_length_ft: 300,
        feeder_r_ohm_per_kft: 0.054,
        feeder_x_ohm_per_kft: 0.052,
        parallel_sets: 2,
      },
    });

    ctx.report("Motor starting voltage dip study", {
      sheet: "E-709",
      chwp1Dol: {
        status: chwp1Block.result.status,
        busVoltageDipPct: chwp1Block.result.busVoltageDipPct,
        terminalVoltagePct: chwp1Block.result.terminalVoltagePct,
        effectiveTorqueRatio: chwp1Block.result.effectiveTorqueRatio,
      },
      ch1Dol: {
        status: ch1Dol.status,
        busVoltageDipPct: ch1Dol.busVoltageDipPct,
        terminalVoltagePct: ch1Dol.terminalVoltagePct,
        recommendedStarter: ch1Dol.recommendedStarter,
      },
      ch1Autotransformer65: {
        status: ch1AutoBlock.result.status,
        busVoltageDipPct: ch1AutoBlock.result.busVoltageDipPct,
        terminalVoltagePct: ch1AutoBlock.result.terminalVoltagePct,
        effectiveTorqueRatio: ch1AutoBlock.result.effectiveTorqueRatio,
      },
    });

    ctx.label("Place IEEE Std 399 motor starting voltage dip blocks on sheet E-709");
  },
});
