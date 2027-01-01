// SPDX-License-Identifier: Apache-2.0
/**
 * IEEE Std 519-2022 harmonic distortion (Table 1 voltage THD, Table 2 current
 * TDD and odd/even harmonic limits across I_SC/I_L tiers) and IEEE C57.110-2018
 * transformer K-factor, F_HL derating, and 3-phase 4-wire wye triplen neutral
 * current (`electrical.harmonic_distortion_ieee519`) via
 * `electrical.harmonicDistortionCheck` and `electrical.harmonicDistortionBlock`,
 * plus a live calculation block placed on a new sheet.
 *
 * Representative presets (6-pulse / 12-pulse / 18-pulse VFD, SMPS data center)
 * are illustrative engineering baselines; verify against manufacturer harmonic
 * data or field measurements before permit issue.
 *
 * Run it: `npm run example -- harmonic-distortion-ieee519`
 */
import { defineScript, documents, electrical, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: {},
  parameters: { sheet: { type: "text", label: "Number of the new sheet", default: "E-703", maxLength: 20 } },
  run(ctx, params) {
    ctx.label("IEEE 519-2022 harmonic distortion & K-factor derating on a new sheet");
    ctx.note({
      publicNote:
        "Run IEEE 519-2022 Table 1/2 voltage THD and current TDD checks plus IEEE C57.110-2018 K-factor transformer derating via electrical.harmonicDistortionCheck on synthetic PCC inputs, compare 6-pulse vs 18-pulse VFD and SMPS triplen neutral oversizing, and place the live calculation block on a new sheet.",
    });

    const vfd18Inputs = {
      bus_voltage_v: 480,
      max_demand_load_current_a: 400,
      short_circuit_current_a: 24000,
      system_type: "3ph_4w_wye" as const,
      load_preset: "vfd_18_pulse" as const,
      voltage_harmonics: [
        { order: 17, pct_of_fundamental: 0.8 },
        { order: 19, pct_of_fundamental: 0.6 },
      ],
      eddy_current_loss_factor: 0.15,
      transformer_kva: 500,
    };

    const passing = electrical.harmonicDistortionCheck(ctx, vfd18Inputs);
    const checked = ctx.calcs().find((c) => c.id === "electrical.harmonic_distortion_ieee519")?.references.count ?? 0;

    ctx.report("18-pulse VFD PCC study (IEEE 519-2022 / C57.110-2018)", {
      status: passing.status,
      governing_limit: passing.governingLimit,
      isc_il_ratio: passing.detail.iscIlRatio,
      tdd_pct: passing.detail.tddPct,
      tdd_limit_pct: passing.detail.currentTier.tddLimitPct,
      thd_v_pct: passing.detail.thdVPct,
      k_factor: passing.detail.kFactor,
      f_hl: passing.detail.harmonicLossFactorFhl,
      recommended_k_rating: passing.detail.recommendedKRating,
      i_max_pu: passing.detail.iMaxPu,
      derated_kva: passing.detail.transformerDeratedKva,
      reference_cases: checked,
    });

    const vfd6 = electrical.harmonicDistortionCheck(ctx, {
      bus_voltage_v: 480,
      max_demand_load_current_a: 500,
      short_circuit_current_a: 7500,
      system_type: "3ph_4w_wye",
      load_preset: "vfd_6_pulse",
      voltage_harmonics: [
        { order: 5, pct_of_fundamental: 3.2 },
        { order: 7, pct_of_fundamental: 2.1 },
      ],
      eddy_current_loss_factor: 0.15,
      transformer_kva: 750,
    });

    const smps = electrical.harmonicDistortionCheck(ctx, {
      bus_voltage_v: 208,
      max_demand_load_current_a: 200,
      fundamental_current_a: 150,
      short_circuit_current_a: 12000,
      system_type: "3ph_4w_wye",
      current_harmonics: [
        { order: 2, amps: 6 },
        { order: 3, amps: 90 },
        { order: 5, amps: 60 },
        { order: 9, amps: 15 },
      ],
      eddy_current_loss_factor: 0.1,
    });

    ctx.report("Nonlinear load comparison (6-pulse VFD vs SMPS triplen neutral)", {
      vfd_6_pulse: {
        status: vfd6.status,
        tdd_pct: vfd6.detail.tddPct,
        k_factor: vfd6.detail.kFactor,
        k_rating: vfd6.detail.recommendedKRating,
        derated_kva: vfd6.detail.transformerDeratedKva,
        governing_limit: vfd6.governingLimit,
      },
      smps_triplen_neutral: {
        status: smps.status,
        tdd_pct: smps.detail.tddPct,
        thd_i_pct: smps.detail.thdIPct,
        triplen_neutral_a: smps.detail.triplenNeutralCurrentA,
        neutral_to_phase_pct: smps.detail.neutralToPhasePct,
        neutral_oversizing_required: smps.detail.neutralOversizingRequired,
        failing_orders: smps.detail.failingCurrentHarmonicOrders,
      },
    });

    // Place the live calculation sheet block via electrical.harmonicDistortionBlock + documents.placeCalcBlock.
    const block = electrical.harmonicDistortionBlock({ ...vfd18Inputs, mark: "MDP-1 18-Pulse VFD" });
    const sheet = documents.sheet(ctx, { number: params.sheet, name: "HARMONIC DISTORTION & K-FACTOR (SYNTHETIC)" });
    documents.placeCalcBlock(ctx, sheet, block.template, { x: units.mm(25), y: units.mm(20) }, {
      title: block.title,
      options: block.options,
    });
  },
});
