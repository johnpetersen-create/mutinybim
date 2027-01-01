// SPDX-License-Identifier: Apache-2.0
/**
 * ASHRAE 90.1-2022 §6.5.6.1 / AHRI 1060 ERV psychrometric sizing and live
 * calculation sheet block on sheet M-507.
 *
 * Evaluates a 3,000 cfm 100% outdoor-air desiccant enthalpy wheel (ERV-1)
 * under dual-season summer and winter design conditions in Climate Zone 4A,
 * checks mandatory ASHRAE 90.1-2022 Table 6.5.6.1-1 applicability and minimum
 * enthalpy recovery ratio, verifies winter exhaust frost threshold and preheat
 * requirements, balances core static fan power penalty against recovered
 * cooling capacity, and places a live calculation block on sheet M-507.
 *
 * Run it: `npm run example -- erv-psychrometric-sizing`.
 */
import { defineScript, documents, mechanical, units, type ErvPsychrometricSizingSpec } from "@permitzip/bim-script";

const ERV_SPEC: ErvPsychrometricSizingSpec = {
  mark: "ERV-1",
  device_type: "enthalpy_wheel",
  oa_cfm: 3000,
  ea_cfm: 3000,
  supply_cfm: 3000,
  elevation_ft: 0,
  sensible_effectiveness: 0.75,
  latent_effectiveness: 0.7,
  eatr_pct: 2,
  oacf: 1.02,
  climate_zone: "4A",
  operating_hours_per_year: 3500,
  cooling: { oa_db_f: 95, oa_wb_f: 75, ea_db_f: 75, ea_rh_pct: 50 },
  heating: { oa_db_f: 10, oa_rh_pct: 70, ea_db_f: 70, ea_rh_pct: 35 },
  oa_pd_inwg: 0.75,
  ea_pd_inwg: 0.75,
  fan_efficiency: 0.65,
  motor_efficiency: 0.9,
};

export default defineScript({
  kind: "layout",
  reads: { calc: ["mech.erv_psychrometric_sizing"], kinds: ["sheet", "drawing_item"] },
  parameters: {},
  notes: {
    publicNote: "Size ERV-1 across summer and winter design conditions and place its live ASHRAE 90.1 / AHRI 1060 calculation sheet block on M-507.",
  },
  run(ctx) {
    const sized = mechanical.ervPsychrometricSizing(ctx, ERV_SPEC);
    const block = mechanical.ervPsychrometricBlock(ERV_SPEC);

    const sheet = documents.sheet(ctx, {
      number: "M-507",
      name: "ERV PSYCHROMETRIC SIZING & RECOVERY",
      discipline: "mechanical",
    });

    documents.placeCalcBlock(
      ctx,
      sheet,
      block.template,
      { x: units.mm(25), y: units.mm(25) },
      { options: block.options },
    );

    ctx.report("ERV-1 psychrometric sizing", {
      sheet: "M-507",
      status: sized.status,
      coolingRecoveredTons: sized.detail.cooling ? Number(sized.detail.cooling.total_tons.toFixed(2)) : null,
      coolingErrNetPct: sized.detail.cooling ? Number((sized.detail.cooling.err_net * 100).toFixed(1)) : null,
      heatingRecoveredMbh: sized.detail.heating ? Number(sized.detail.heating.total_mbh.toFixed(2)) : null,
      frostRisk: sized.detail.frost.frost_risk,
      preheatMbh: Number(sized.detail.frost.preheat_mbh.toFixed(2)),
      fanPenaltyKw: Number(sized.detail.fan_balance.fan_penalty_kw.toFixed(3)),
      recoveryCop: Number(sized.detail.fan_balance.recovery_cop.toFixed(1)),
      codeCompliance: sized.detail.code_check.status,
    });
  },
});
