// SPDX-License-Identifier: Apache-2.0
/**
 * ASHRAE / REHVA Guidebook No. 5 active and passive chilled beam cooling sizing,
 * induced air balance, DOAS latent decoupling, and dew-point condensation safety
 * margin (`mech.chilled_beam_sizing`) via `mechanical.chilledBeamSizing` and
 * `mechanical.chilledBeamBlock`, placing a live calculation block on sheet M-509.
 *
 * Demonstrates:
 * 1. Active chilled beam open-office zone (75 °F / 50% RH, 58 °F EWT, 4×8 ft beams, PASS)
 * 2. Condensation failure when room humidity rises to 60% RH (60.3 °F DP > 58 °F EWT, FAIL)
 * 3. Latent-capacity deficit where DOAS cannot handle 6,500 Btu/h latent load (resulting DP 62.3 °F, FAIL)
 * 4. Passive chilled beam perimeter/lab zone (induction_ratio = 0, separate DOAS, 4×10 ft beams, PASS)
 *
 * Run it: `npm run example -- chilled-beam-sizing`
 */
import { defineScript, documents, mechanical, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: {},
  parameters: {
    sheet: { type: "text", label: "Number of the new sheet", default: "M-509", maxLength: 20 },
  },
  run(ctx, params) {
    ctx.label("Chilled beam condensation & sizing calculation on sheet M-509");
    ctx.note({
      publicNote:
        "Run ASHRAE / REHVA Guidebook No. 5 active and passive chilled beam sizing via mechanical.chilledBeamSizing on synthetic office and lab cases, and place the live calculation block on sheet M-509.",
    });

    const officeSpec = {
      mark: "ACB-1",
      mode: "active" as const,
      room_db_f: 75,
      room_rh_pct: 50,
      elevation_ft: 0,
      space_sensible_btuh: 12_000,
      space_latent_btuh: 2_400,
      primary_air_cfm: 250,
      primary_air_db_f: 55,
      primary_air_dp_f: 46,
      induction_ratio: 4.0,
      nozzle_static_in_wg: 0.5,
      ewt_f: 58,
      water_delta_t_f: 4,
      min_condensation_margin_f: 2.0,
      beam_length_ft: 8,
      beam_count: 4,
    };

    const activeOffice = mechanical.chilledBeamSizing(ctx, officeSpec);
    const condensationFail = mechanical.chilledBeamSizing(ctx, {
      ...officeSpec,
      mark: "ACB-2",
      room_rh_pct: 60,
    });
    const latentDeficit = mechanical.chilledBeamSizing(ctx, {
      ...officeSpec,
      mark: "ACB-3",
      space_latent_btuh: 6_500,
    });
    const passiveLab = mechanical.chilledBeamSizing(ctx, {
      mark: "PCB-1",
      mode: "passive",
      room_db_f: 75,
      room_rh_pct: 50,
      elevation_ft: 0,
      space_sensible_btuh: 6_000,
      space_latent_btuh: 1_200,
      primary_air_cfm: 120,
      primary_air_db_f: 60,
      primary_air_dp_f: 48,
      induction_ratio: 0,
      ewt_f: 58,
      water_delta_t_f: 4,
      min_condensation_margin_f: 2.0,
      beam_length_ft: 10,
      beam_count: 4,
    });

    const refCount = ctx.calcs().find((c) => c.id === "mech.chilled_beam_sizing")?.references.count ?? 0;
    ctx.report("Chilled beam sizing (ASHRAE / REHVA)", {
      activeOffice: {
        status: activeOffice.status,
        roomDpF: Math.round(activeOffice.detail.roomDpF * 100) / 100,
        condensationMarginF: Math.round(activeOffice.detail.condensationMarginF * 100) / 100,
        qCoilReqBtuh: Math.round(activeOffice.detail.qCoilReqBtuh),
        totalSupplyCfm: activeOffice.detail.totalSupplyCfm,
        dischargeDbF: activeOffice.detail.dischargeDbF !== null ? Math.round(activeOffice.detail.dischargeDbF * 100) / 100 : null,
        totalChwGpm: Math.round(activeOffice.detail.totalChwGpm * 1000) / 1000,
        beamChwGpm: Math.round(activeOffice.detail.beamChwGpm * 1000) / 1000,
        utilizationPct: activeOffice.detail.beamUtilizationPct !== null ? Math.round(activeOffice.detail.beamUtilizationPct * 100) / 100 : null,
      },
      condensationFail: {
        status: condensationFail.status,
        roomDpF: Math.round(condensationFail.detail.roomDpF * 100) / 100,
        condensationRisk: condensationFail.detail.condensationRisk,
        condensationMarginF: Math.round(condensationFail.detail.condensationMarginF * 100) / 100,
      },
      latentDeficit: {
        status: latentDeficit.status,
        latentBalancePass: latentDeficit.detail.latentBalancePass,
        latentSurplusBtuh: Math.round(latentDeficit.detail.latentSurplusBtuh),
        resultingRoomDpF: latentDeficit.detail.resultingRoomDpF !== null ? Math.round(latentDeficit.detail.resultingRoomDpF * 100) / 100 : null,
        secondaryCondensationRisk: latentDeficit.detail.secondaryCondensationRisk,
      },
      passiveLab: {
        status: passiveLab.status,
        qCoilReqBtuh: Math.round(passiveLab.detail.qCoilReqBtuh),
        requiredBeamCount: passiveLab.detail.requiredBeamCount,
        dischargeDbF: passiveLab.detail.dischargeDbF !== null ? Math.round(passiveLab.detail.dischargeDbF * 100) / 100 : null,
        totalChwGpm: Math.round(passiveLab.detail.totalChwGpm * 1000) / 1000,
      },
      reference_cases: refCount,
    });

    const block = mechanical.chilledBeamBlock(officeSpec);
    const sheet = documents.sheet(ctx, { number: params.sheet || "M-509", name: "CHILLED BEAM SIZING (SYNTHETIC CASE)" });
    documents.placeCalcBlock(ctx, sheet, block.template, { x: units.mm(25), y: units.mm(20) }, {
      title: block.title,
      options: block.options,
    });
  },
});
