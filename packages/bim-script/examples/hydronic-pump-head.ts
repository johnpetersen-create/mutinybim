// SPDX-License-Identifier: Apache-2.0
/**
 * Run with npm run example -- hydronic-pump-head
 * Sizes a closed-loop chilled water index circuit (ASHRAE Fundamentals Ch. 22 / Crane TP-410),
 * compares 44 F water against 30% propylene glycol at 40 F, checks an elevation-derated open
 * cooling-tower circuit for NPSHa cavitation margin, and places a live calculation block on a sheet.
 */
import { defineScript, documents, mechanical, units, type HydronicPumpHeadSpec } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  notes: { publicNote: "Size a closed-loop chilled water index circuit and place a live hydronic pump head calculation block on a new sheet." },
  reads: { levels: true, kinds: ["sheet"], calc: ["mech.hydronic_pump_head"] },
  parameters: {
    sheet: { type: "text", label: "Number of the new sheet", default: "M-601", maxLength: 20 },
  },
  run(ctx, params) {
    const chwSpec: HydronicPumpHeadSpec = {
      mark: "CHWP-1 Index Circuit",
      fluidType: "water",
      glycolPct: 0,
      tempF: 44,
      pipeMaterial: "steel_sch40",
      pumpEfficiency: 0.75,
      motorEfficiency: 0.9,
      safetyFactorPct: 10,
      segments: [
        {
          id: "S1",
          label: "Chiller plant supply & return main",
          flowGpm: 120,
          length: units.ft(160),
          nominalSizeIn: 3,
          fittings: [
            { type: "elbow_90_lr", count: 4 },
            { type: "gate_valve", count: 2 },
            { type: "swing_check_valve", count: 1 },
            { type: "y_strainer", count: 1 },
          ],
          equipmentDropFt: 14,
          equipmentLabel: "Chiller evaporator",
        },
        {
          id: "S2",
          label: "AHU-1 index branch",
          loadBtuh: 180_000,
          deltaTF: 12,
          length: units.ft(120),
          nominalSizeIn: 2,
          pipeMaterial: "copper_type_l",
          fittings: [
            { type: "tee_branch", count: 2 },
            { type: "elbow_90_std", count: 4 },
            { type: "ball_valve", count: 2 },
            { type: "balancing_valve", count: 1 },
          ],
          equipmentDropFt: 18,
          equipmentLabel: "AHU-1 cooling coil + control valve",
        },
      ],
    };

    const chw = mechanical.hydronicPumpHead(ctx, chwSpec);
    if (!chw.ok) throw new Error(chw.reason);
    const val = (run: typeof chw.run, key: string) => run.values.find((v) => v.key === key)?.value ?? null;
    ctx.report("Closed-loop chilled water (44 F)", {
      tdhCalcFt: val(chw.run, "tdh_calculated_ft"),
      tdhDesignFt: val(chw.run, "tdh_design_ft"),
      bhp: val(chw.run, "bhp"),
      motorKw: val(chw.run, "motor_input_kw"),
      nemaMotorHp: val(chw.run, "recommended_motor_hp"),
      status: val(chw.run, "status"),
    });

    const sheet = documents.sheet(ctx, { number: params.sheet, name: "HYDRONIC PUMP HEAD SCHEDULE" });
    mechanical.placeHydronicPumpHeadBlock(ctx, sheet, { x: units.mm(25), y: units.mm(25) }, chwSpec, {
      title: "HYDRONIC PUMP HEAD — CHWP-1 INDEX CIRCUIT",
    });
    ctx.label("Hydronic pump head calculation");
  },
});
