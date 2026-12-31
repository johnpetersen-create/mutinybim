// SPDX-License-Identifier: Apache-2.0
/**
 * Terzaghi 1D primary consolidation settlement, time-rate (Tv / U / t50 / t90),
 * overconsolidation ratio (OCR), and secondary compression creep per USACE
 * EM 1110-1-1904 and FHWA-NHI-06-088 (GEC-5), using `civil.soilConsolidation`
 * and `civil.soilConsolidationBlock`.
 *
 * Places two side-by-side live calculation blocks on a new civil geotechnical
 * sheet (`C-520`):
 * 1. Boring `B-1` — Normally consolidated soft marine clay (20 ft thick, double
 *    drainage, Cc = 0.35, allowable = 12.0 in) -> PASS
 * 2. Boring `B-2` — Overconsolidated stiff clay staying elastic below sigma'_p
 *    (15 ft thick, OCR = 3.0, Cr = 0.04, allowable = 1.0 in) -> PASS
 *
 * Also reports two design-check comparisons (`B-3` yielding clay requiring
 * preload/surcharge and `B-4-ORG` 50-year organic clay creep).
 *
 * Run it: `npm run example -- soil-consolidation-settlement`
 */
import { civil, defineScript, documents, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: {},
  parameters: {
    sheet: { type: "text", label: "Number of the new civil sheet", default: "C-520", maxLength: 20 },
  },
  run(ctx, params) {
    ctx.label("Terzaghi 1D soil consolidation settlement sheet (B-1 Soft Clay & B-2 Stiff OC Clay)");
    ctx.note({
      publicNote:
        "Evaluate Terzaghi 1D primary consolidation settlement, time-rate (t50/t90), OCR stress regimes, and secondary compression creep per USACE EM 1110-1-1904 / FHWA GEC-5 via civil.soilConsolidation, and place side-by-side live calculation blocks for borings B-1 (soft NC marine clay) and B-2 (stiff OC clay) on sheet C-520.",
    });

    const sheet = documents.sheet(ctx, {
      number: params.sheet,
      name: "SOIL CONSOLIDATION SETTLEMENT (TERZAGHI 1D)",
      discipline: "civil",
      group: "Civil",
    });

    const b1Block = civil.soilConsolidationBlock(ctx, {
      sheet,
      at: { x: units.mm(20), y: units.mm(20) },
      textSize: units.mm(2.0),
      inputs: {
        mark: "B-1 Soft Clay",
        layer_thickness_ft: 20,
        initial_void_ratio: 1.1,
        compression_index_cc: 0.35,
        initial_effective_stress_psf: 1200,
        delta_stress_psf: 800,
        drainage: "double",
        cv_ft2_per_day: 0.08,
        elapsed_time_years: 1.0,
        allowable_total_settlement_in: 12.0,
      },
    });

    const b2Block = civil.soilConsolidationBlock(ctx, {
      sheet,
      at: { x: units.mm(420), y: units.mm(20) },
      textSize: units.mm(2.0),
      inputs: {
        mark: "B-2 Stiff OC Clay",
        layer_thickness_ft: 15,
        initial_void_ratio: 0.9,
        compression_index_cc: 0.25,
        recompression_index_cr: 0.04,
        initial_effective_stress_psf: 1500,
        preconsolidation_pressure_psf: 4500,
        delta_stress_psf: 1200,
        drainage: "double",
        cv_ft2_per_day: 0.12,
        elapsed_time_years: 1.0,
        allowable_total_settlement_in: 1.0,
      },
    });

    const yieldingSurcharge = civil.soilConsolidation(ctx, {
      mark: "B-3 Yielding Clay",
      layer_thickness_ft: 18,
      initial_void_ratio: 0.95,
      compression_index_cc: 0.32,
      recompression_index_cr: 0.06,
      initial_effective_stress_psf: 1000,
      preconsolidation_pressure_psf: 1600,
      delta_stress_psf: 1800,
      drainage: "single",
      cv_ft2_per_day: 0.05,
      elapsed_time_years: 1.0,
      allowable_total_settlement_in: 2.0,
    });

    const organicCreep = civil.soilConsolidation(ctx, {
      mark: "B-4 Organic Clay (50 yr)",
      layer_thickness_ft: 12,
      initial_void_ratio: 1.4,
      compression_index_cc: 0.4,
      initial_effective_stress_psf: 900,
      delta_stress_psf: 500,
      drainage: "double",
      cv_ft2_per_day: 0.25,
      elapsed_time_years: 1.0,
      secondary_compression_index_ca: 0.015,
      design_life_years: 50,
      allowable_total_settlement_in: 12.0,
    });

    const refCount = ctx.calcs().find((c) => c.id === "civil.soil_consolidation")?.references.count ?? 0;

    ctx.report("Soil consolidation settlement summary", {
      sheet: params.sheet,
      reference_cases: refCount,
      b1_soft_clay: {
        blockId: b1Block.itemId,
        regime: b1Block.result.consolidationRegime,
        primary_in: b1Block.result.primarySettlementIn,
        t90_yr: b1Block.result.timeTo90PctYears,
        degree_1yr_pct: b1Block.result.degreeAtElapsedPct,
        status: b1Block.result.status,
      },
      b2_stiff_oc_clay: {
        blockId: b2Block.itemId,
        regime: b2Block.result.consolidationRegime,
        ocr: b2Block.result.ocr,
        primary_in: b2Block.result.primarySettlementIn,
        t90_yr: b2Block.result.timeTo90PctYears,
        status: b2Block.result.status,
      },
      b3_yielding_surcharge: {
        regime: yieldingSurcharge.consolidationRegime,
        primary_in: yieldingSurcharge.primarySettlementIn,
        residual_1yr_in: yieldingSurcharge.residualTotalSettlementIn,
        surcharge_recommended: yieldingSurcharge.surchargeRecommended,
        status: yieldingSurcharge.status,
      },
      b4_organic_creep: {
        primary_in: organicCreep.primarySettlementIn,
        secondary_in: organicCreep.secondarySettlementIn,
        total_in: organicCreep.totalSettlementIn,
        status: organicCreep.status,
      },
    });
  },
});
