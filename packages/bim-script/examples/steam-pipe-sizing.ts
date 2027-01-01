// SPDX-License-Identifier: Apache-2.0
/**
 * ASHRAE Handbook—Fundamentals Ch. 22 saturated steam supply and condensate
 * return pipe sizing (`mech.steam_pipe_sizing`) via `mechanical.steamPipeSizing`
 * and `mechanical.steamPipeSizingBlock`, placing live calculation blocks on a
 * new mechanical calculation sheet.
 *
 * Demonstrates:
 * 1. 15 psig low-pressure 2,500 lb/hr steam main auto-sizing (ASME B36.10M Sch 40).
 * 2. 100 psig 8,000 lb/hr steam main with 5 psig dry-gravity Sch 80 condensate
 *    return and adiabatic flash steam calculation.
 * 3. 5 psig counterflow riser converted from 150 MBH thermal load under the
 *    2,000 fpm ASHRAE Table 16 counterflow limit.
 * 4. Undersized 2 in. Sch 40 check (FAIL) showing velocity and pressure-drop diagnostics.
 *
 * Run it: `npm run example -- steam-pipe-sizing`
 */
import { defineScript, documents, mechanical, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: {},
  parameters: { sheet: { type: "text", label: "Number of the new sheet", default: "M-504", maxLength: 20 } },
  run(ctx, params) {
    ctx.label("Saturated steam & condensate pipe sizing on a new sheet");
    ctx.note({
      publicNote:
        "Size saturated steam supply and condensate return piping per ASHRAE Ch. 22 and ASME B36.10M via mechanical.steamPipeSizing and place live calculation blocks on a new sheet.",
    });

    const lpMainSpec = {
      inlet_psig: 15,
      steam_lb_hr: 2500,
      schedule: "sch40" as const,
      service: "main" as const,
      equiv_length_ft: 150,
    };
    const lpMain = mechanical.steamPipeSizing(ctx, lpMainSpec);

    const hpMainReturnSpec = {
      inlet_psig: 100,
      steam_lb_hr: 8000,
      schedule: "sch40" as const,
      service: "main" as const,
      equiv_length_ft: 300,
      return_type: "dry_gravity" as const,
      return_schedule: "sch80" as const,
      trap_downstream_psig: 5,
      return_dp_grade_psi_per_100ft: 0.125 as const,
    };
    const hpMainReturn = mechanical.steamPipeSizing(ctx, hpMainReturnSpec);

    const counterflowRiser = mechanical.steamPipeSizing(ctx, {
      inlet_psig: 5,
      load_mbh: 150,
      schedule: "sch40",
      service: "riser_counterflow",
      equiv_length_ft: 60,
    });

    const undersizedCheck = mechanical.steamPipeSizing(ctx, {
      inlet_psig: 15,
      steam_lb_hr: 2500,
      schedule: "sch40",
      service: "main",
      nominal_pipe_in: 2,
      equiv_length_ft: 200,
    });

    const checked = ctx.calcs().find((c) => c.id === "mech.steam_pipe_sizing")?.references.count ?? 0;

    ctx.report("Saturated steam & condensate pipe sizing (ASHRAE Ch. 22)", {
      lp_main: {
        passes: lpMain.passes,
        nominal_pipe_in: lpMain.nominalPipeIn,
        velocity_fpm: Math.round(lpMain.detail.supply.velocityFpm),
        dp_babcock_psi_per_100ft: Number(lpMain.detail.supply.dpBabcockPsiPer100Ft.toFixed(4)),
        dp_darcy_psi_per_100ft: Number(lpMain.detail.supply.dpDarcyPsiPer100Ft.toFixed(4)),
        outlet_psig: Number(lpMain.detail.supply.outletPsig.toFixed(3)),
      },
      hp_main_with_return: {
        passes: hpMainReturn.passes,
        supply_pipe_in: hpMainReturn.nominalPipeIn,
        return_pipe_in: hpMainReturn.returnNominalPipeIn,
        flash_steam_pct: hpMainReturn.detail.flash ? Number(hpMainReturn.detail.flash.flashFractionPct.toFixed(2)) : null,
        flash_steam_cfm: hpMainReturn.detail.flash ? Number(hpMainReturn.detail.flash.flashSteamCfm.toFixed(1)) : null,
      },
      counterflow_riser: {
        passes: counterflowRiser.passes,
        steam_lb_hr: Number(counterflowRiser.detail.steamLbHr.toFixed(2)),
        nominal_pipe_in: counterflowRiser.nominalPipeIn,
        velocity_fpm: Math.round(counterflowRiser.detail.supply.velocityFpm),
      },
      undersized_check: {
        passes: undersizedCheck.passes,
        velocity_fpm: Math.round(undersizedCheck.detail.supply.velocityFpm),
        outlet_psig: Number(undersizedCheck.detail.supply.outletPsig.toFixed(2)),
      },
      reference_cases: checked,
    });

    const lpBlock = mechanical.steamPipeSizingBlock({ ...lpMainSpec, mark: "LP-STM-1 (15 psig)" });
    const hpBlock = mechanical.steamPipeSizingBlock({ ...hpMainReturnSpec, mark: "HP-STM-1 + SCR-1" });

    const sheet = documents.sheet(ctx, { number: params.sheet, name: "STEAM & CONDENSATE PIPE SIZING (ASHRAE CH. 22)" });
    documents.placeCalcBlock(ctx, sheet, lpBlock.template, { x: units.mm(25), y: units.mm(20) }, {
      title: lpBlock.title,
      options: lpBlock.options,
    });
    documents.placeCalcBlock(ctx, sheet, hpBlock.template, { x: units.mm(25), y: units.mm(185) }, {
      title: hpBlock.title,
      options: hpBlock.options,
    });
  },
});
