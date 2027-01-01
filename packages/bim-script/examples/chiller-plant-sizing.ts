// SPDX-License-Identifier: Apache-2.0
/**
 * ASHRAE Ch. 43 / AHRI 550/590 / ASHRAE 90.1-2022 Table 6.8.1-3 commercial
 * chiller plant sizing (`mech.chiller_plant`) via `mechanical.chillerPlantSizing`
 * and `mechanical.chillerPlantBlock`, placing live calculation blocks on a
 * mechanical schedule sheet (`M-506`).
 *
 * Run it: `npm run example -- chiller-plant-sizing`
 */
import { defineScript, documents, mechanical, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: {},
  parameters: { sheet: { type: "text", label: "Number of the new sheet", default: "M-506", maxLength: 20 } },
  run(ctx, params) {
    ctx.label("Commercial chiller plant sizing & ASHRAE 90.1-2022 compliance");
    ctx.note({
      publicNote:
        "Size a 1,000-ton N+1 water-cooled centrifugal chiller plant (Path B VSD 4-point IPLV) and a 300-ton 2x67% air-cooled chiller plant (Path A EER), check ASHRAE 90.1-2022 Table 6.8.1-3 compliance, compute CHW/CW hydronics and electrical demand, and place live calculation blocks on a mechanical sheet.",
    });

    const centralPlantSpec = {
      design_cooling_tons: 1000,
      diversity_factor: 1.0,
      redundancy: "N+1" as const,
      chiller_count: 3,
      chiller_type: "water_cooled_centrifugal" as const,
      compliance_path: "path_b" as const,
      kw_per_ton_100: 0.56,
      kw_per_ton_75: 0.44,
      kw_per_ton_50: 0.34,
      kw_per_ton_25: 0.28,
      chw_supply_f: 44,
      chw_return_f: 56,
      glycol_pct: 0,
      cw_entering_f: 85,
      cw_leaving_f: 95,
      power_factor: 0.92,
      voltage_v: 480,
    };

    const airCooledSpec = {
      design_cooling_tons: 300,
      redundancy: "2x67%" as const,
      chiller_type: "air_cooled_with_condenser" as const,
      compliance_path: "path_a" as const,
      full_load_eer: 10.4,
      iplv_eer: 14.8,
      chw_supply_f: 44,
      chw_return_f: 54,
      glycol_pct: 0,
      ambient_db_f: 95,
    };

    const central = mechanical.chillerPlantSizing(ctx, centralPlantSpec);
    const airCooled = mechanical.chillerPlantSizing(ctx, airCooledSpec);
    const checked = ctx.calcs().find((c) => c.id === "mech.chiller_plant")?.references.count ?? 0;

    ctx.report("Central Water-Cooled Centrifugal Plant (1,000 ton N+1, Path B)", {
      passes: central.passes,
      fl_kw_per_ton: central.detail.fullLoadKwPerTon,
      iplv_kw_per_ton: central.detail.iplvKwPerTon,
      limit_fl: central.detail.limit.flLimit,
      limit_iplv: central.detail.limit.iplvLimit,
      per_chiller_tons: central.detail.perChillerTons,
      firm_tons: central.detail.firmCapacityTons,
      peak_kw: central.detail.peakKw,
      peak_kva: central.detail.peakKva,
      peak_amps_3ph: central.detail.peakAmps3Ph,
      plant_chw_gpm: central.detail.plantChwGpm,
      plant_cw_gpm: central.detail.plantCwGpm,
      reference_cases: checked,
    });

    ctx.report("Annex Air-Cooled Chiller Plant (300 ton 2x67%, Path A)", {
      passes: airCooled.passes,
      fl_eer: airCooled.detail.fullLoadEer,
      iplv_eer: airCooled.detail.iplvEer,
      per_chiller_tons: airCooled.detail.perChillerTons,
      firm_tons: airCooled.detail.firmCapacityTons,
      plant_chw_gpm: airCooled.detail.plantChwGpm,
      plant_cw_gpm: airCooled.detail.plantCwGpm,
    });

    const centralBlock = mechanical.chillerPlantBlock({ ...centralPlantSpec, mark: "CH-1/2/3 Central Plant" });
    const annexBlock = mechanical.chillerPlantBlock({ ...airCooledSpec, mark: "ACCH-1/2 Annex Plant" });
    const sheet = documents.sheet(ctx, { number: params.sheet, name: "CHILLER PLANT SIZING & 90.1-2022 COMPLIANCE" });

    documents.placeCalcBlock(ctx, sheet, centralBlock.template, { x: units.mm(25), y: units.mm(20) }, {
      title: centralBlock.title,
      options: centralBlock.options,
    });
    documents.placeCalcBlock(ctx, sheet, annexBlock.template, { x: units.mm(25), y: units.mm(245) }, {
      title: annexBlock.title,
      options: annexBlock.options,
    });
  },
});
