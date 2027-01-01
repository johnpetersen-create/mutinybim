// SPDX-License-Identifier: Apache-2.0
/**
 * ASHRAE Fundamentals Ch. 31 & Systems Ch. 13/23 hydronic glycol solution
 * properties, freeze/burst protection, coil capacity derating, hydraulic head
 * correction, and pump brake horsepower penalty (`mech.hydronic_glycol_derating`),
 * with a live calculation block placed on sheet M-508.
 *
 * Run it: `npm run example -- hydronic-glycol-derating`
 */
import { defineScript, documents, mechanical, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { calc: ["mech.hydronic_glycol_derating"] },
  parameters: {
    sheet: { type: "text", label: "Sheet number for the live glycol derating block", default: "M-508", maxLength: 20 },
  },
  run(ctx, params) {
    ctx.label("ASHRAE hydronic glycol properties, coil derating & pump head/BHP on M-508");
    ctx.note({
      publicNote:
        "Evaluate ASHRAE Ch. 31 / Ch. 13 & 23 hydronic glycol properties, freeze/burst protection, coil capacity derating, hydraulic head correction, pump BHP penalty, and loop glycol charge on synthetic reference loops, and place the live calculation block on sheet M-508.",
    });

    // Primary design loop: 30% vol propylene glycol chilled water loop (1200 MBH, 45°F, 12°F dT)
    const chwSpec = {
      mark: "CHW-1",
      glycol_type: "propylene" as const,
      concentration_pct: 30,
      mean_fluid_temp_f: 45,
      load_mbh: 1200,
      delta_t_f: 12,
      base_water_head_ft: 60,
      pump_efficiency: 0.72,
      min_ambient_f: 15,
      system_volume_gal: 1100,
      application: "chilled_water" as const,
    };
    const chw = mechanical.hydronicGlycolDerating(ctx, chwSpec);

    // Secondary comparison: 50% vol propylene glycol snowmelt loop with 20°F cold-start viscosity check
    const snowmelt = mechanical.hydronicGlycolDerating(ctx, {
      mark: "SM-1",
      glycol_type: "propylene",
      concentration_pct: 50,
      mean_fluid_temp_f: 90,
      load_mbh: 600,
      delta_t_f: 20,
      base_water_head_ft: 55,
      pump_efficiency: 0.72,
      min_ambient_f: -10,
      cold_start_temp_f: 20,
      system_volume_gal: 440,
      application: "snowmelt",
    });

    ctx.report("Hydronic glycol derating (CHW-1, 30% PG at 45 F)", {
      status: chw.status,
      freezePointF: chw.detail.freezePointF,
      burstPointF: chw.detail.burstPointF,
      cGlycol: Number(chw.detail.glycolFluidFactor.toFixed(2)),
      gpmWater: Number(chw.detail.gpmWater.toFixed(2)),
      gpmGlycol: Number(chw.detail.gpmGlycol.toFixed(2)),
      flowRatio: Number(chw.detail.flowRatio.toFixed(4)),
      coilCapacityFactor: Number(chw.detail.coilCapacityFactor.toFixed(4)),
      headFactor: Number(chw.detail.headFactor.toFixed(4)),
      glycolHeadFt: chw.detail.glycolHeadFt !== null ? Number(chw.detail.glycolHeadFt.toFixed(2)) : null,
      bhpWater: chw.detail.bhpWater !== null ? Number(chw.detail.bhpWater.toFixed(3)) : null,
      bhpGlycol: chw.detail.bhpGlycol !== null ? Number(chw.detail.bhpGlycol.toFixed(3)) : null,
      bhpIncreasePct: Number(chw.detail.bhpIncreasePct.toFixed(1)),
      pureGlycolGal: chw.detail.charge?.pureGlycolGal ?? null,
      drums55Gal: chw.detail.charge?.drums55Gal ?? null,
    });

    ctx.report("Snowmelt cold-start comparison (SM-1, 50% PG at 90 F / 20 F start)", {
      status: snowmelt.status,
      operatingMuCp: Number(snowmelt.detail.muCp.toFixed(2)),
      operatingBhpRatio: Number(snowmelt.detail.bhpRatio.toFixed(4)),
      coldStartMuCp: snowmelt.detail.coldStart ? Number(snowmelt.detail.coldStart.muCp.toFixed(2)) : null,
      coldStartHeadFactor: snowmelt.detail.coldStart ? Number(snowmelt.detail.coldStart.headFactor.toFixed(4)) : null,
      coldStartBhpRatio: snowmelt.detail.coldStart ? Number(snowmelt.detail.coldStart.bhpRatio.toFixed(4)) : null,
    });

    const block = mechanical.hydronicGlycolBlock(chwSpec);
    const sheetNumber = (params.sheet ?? "M-508").trim() || "M-508";
    const sheet = documents.sheet(ctx, {
      number: sheetNumber,
      name: "HYDRONIC GLYCOL PROPERTIES & DERATING",
    });
    documents.placeCalcBlock(
      ctx,
      sheet,
      block.template,
      { x: units.mm(25), y: units.mm(20) },
      {
        title: "CHW-1 HYDRONIC GLYCOL PROPERTIES & DERATING (ASHRAE CH. 31 / 13 / 23)",
        options: block.options,
        textSize: units.mm(2.2),
      },
    );
  },
});
