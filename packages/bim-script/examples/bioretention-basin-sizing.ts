// SPDX-License-Identifier: Apache-2.0
/**
 * Stormwater bioretention / rain garden & infiltration basin sizing via
 * `civil.bioretentionBasin` and `civil.bioretentionBasinBlock`
 * (`civil.bioretention_basin`, v1.0.0) per CWP / Maryland & Virginia
 * Stormwater Design Manuals (Simple Method WQv) and FHWA HEC-22 (Modified
 * Darcy filtration, native subsoil draindown, perforated underdrain Manning
 * capacity, emergency overflow weir, and seasonal groundwater separation).
 *
 * Places two side-by-side live calculation blocks on sheet `C-501`:
 * - `BIO-1`: Commercial parking lot full-infiltration bioretention cell -> PASS
 * - `BIO-2`: Urban vertical-walled planter box with 6 in underdrain over clay -> PASS
 * Also reports clay-without-underdrain and high-groundwater-table fail benchmarks.
 *
 * Run it: `npm run example -- bioretention-basin-sizing`
 */
import { civil, defineScript, documents, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: {},
  parameters: { sheet: { type: "text", label: "Number of the new civil calc sheet", default: "C-501", maxLength: 20 } },
  run(ctx, params) {
    ctx.label("Stormwater bioretention & infiltration basin calc sheet (BIO-1 & BIO-2)");
    ctx.note({
      publicNote:
        "Evaluate stormwater Water Quality Volume (WQv), multi-layer storage, Modified Darcy filtration, native subsoil exfiltration draindown, perforated underdrain capacity, emergency overflow weir, and groundwater separation via civil.bioretentionBasin, and place side-by-side live BIO-1 (full infiltration) and BIO-2 (underdrained urban planter) blocks on sheet C-501.",
    });

    const bio1Inputs = {
      mark: "BIO-1",
      facility_mode: "bioretention_full_infiltration" as const,
      drainage_area_acres: 1.5,
      impervious_pct: 75,
      water_quality_rainfall_in: 1.2,
      basin_bottom_area_sf: 2700,
      side_slope_h_to_v: 3,
      ponding_depth_ft: 0.75,
      media_depth_ft: 2.5,
      media_porosity: 0.25,
      stone_depth_ft: 1.0,
      stone_porosity: 0.4,
      freeboard_ft: 0.5,
      media_k_in_per_hr: 1.5,
      subsoil_infiltration_in_per_hr: 2.4,
      infiltration_safety_factor: 2.0,
      water_table_depth_ft: 8.0,
    };

    const bio2Inputs = {
      mark: "BIO-2",
      facility_mode: "bioretention_underdrain" as const,
      drainage_area_acres: 0.5,
      impervious_pct: 90,
      water_quality_rainfall_in: 1.0,
      basin_bottom_area_sf: 1200,
      side_slope_h_to_v: 0,
      ponding_depth_ft: 0.5,
      media_depth_ft: 2.0,
      media_porosity: 0.25,
      stone_depth_ft: 1.0,
      stone_porosity: 0.4,
      freeboard_ft: 0.5,
      media_k_in_per_hr: 1.5,
      subsoil_infiltration_in_per_hr: 0.15,
      infiltration_safety_factor: 2.0,
      underdrain_dia_in: 6,
      underdrain_slope_pct: 0.5,
      underdrain_manning_n: 0.012,
      overflow_weir_length_ft: 3.0,
      peak_inflow_cfs: 2.5,
      overflow_head_ft: 0.5,
      water_table_depth_ft: 7.0,
    };

    const bio1 = civil.bioretentionBasin(ctx, bio1Inputs);
    const bio2 = civil.bioretentionBasin(ctx, bio2Inputs);

    const clayFail = civil.bioretentionBasin(ctx, {
      mark: "BIO-CLAY",
      facility_mode: "bioretention_full_infiltration",
      drainage_area_acres: 1.0,
      impervious_pct: 80,
      water_quality_rainfall_in: 1.2,
      basin_bottom_area_sf: 1200,
      subsoil_infiltration_in_per_hr: 0.2,
      max_total_drain_hr: 72,
      water_table_depth_ft: 8.0,
    });

    const gwtFail = civil.bioretentionBasin(ctx, {
      mark: "BIO-GWT",
      facility_mode: "bioretention_full_infiltration",
      drainage_area_acres: 0.5,
      impervious_pct: 70,
      water_quality_rainfall_in: 1.0,
      basin_bottom_area_sf: 1000,
      ponding_depth_ft: 0.5,
      media_depth_ft: 2.0,
      stone_depth_ft: 1.0,
      freeboard_ft: 0.5,
      subsoil_infiltration_in_per_hr: 2.0,
      water_table_depth_ft: 4.5,
    });

    const sheet = documents.sheet(ctx, {
      number: params.sheet,
      name: "STORMWATER BIORETENTION & INFILTRATION BASIN SIZING",
      discipline: "civil",
    });

    const block1 = civil.bioretentionBasinBlock({
      ...bio1Inputs,
      title: "BIO-1 FULL-INFILTRATION BIORETENTION CELL",
    });
    const block2 = civil.bioretentionBasinBlock({
      ...bio2Inputs,
      title: "BIO-2 UNDERDRAINED URBAN PLANTER BOX",
    });

    documents.placeCalcBlock(ctx, sheet, block1.template, { x: units.mm(22), y: units.mm(22) }, {
      title: block1.title,
      options: block1.options,
      textSize: units.mm(2.1),
    });
    documents.placeCalcBlock(ctx, sheet, block2.template, { x: units.mm(425), y: units.mm(22) }, {
      title: block2.title,
      options: block2.options,
      textSize: units.mm(2.1),
    });

    const refCount = ctx.calcs().find((c) => c.id === "civil.bioretention_basin")?.references.count ?? 0;

    ctx.report("Stormwater bioretention basin summary", {
      sheet: params.sheet,
      reference_cases: refCount,
      bio1_full_infiltration: {
        status: bio1.status,
        required_wqv_ft3: Math.round(bio1.detail.requiredWqvFt3 * 10) / 10,
        provided_storage_ft3: Math.round(bio1.detail.totalProvidedStorageFt3 * 10) / 10,
        storage_ratio: Math.round(bio1.detail.storageRatio * 1000) / 1000,
        surface_draindown_hr: bio1.detail.surfaceDraindownHr,
        total_draindown_hr: bio1.detail.totalDraindownHr,
        groundwater_separation_ft: bio1.detail.groundwaterSeparationFt,
      },
      bio2_urban_planter: {
        status: bio2.status,
        required_wqv_ft3: Math.round(bio2.detail.requiredWqvFt3 * 10) / 10,
        provided_storage_ft3: Math.round(bio2.detail.totalProvidedStorageFt3 * 10) / 10,
        underdrain_capacity_cfs: bio2.detail.underdrainCapacityCfs,
        overflow_capacity_cfs: bio2.detail.overflowCapacityCfs,
        total_draindown_hr: bio2.detail.totalDraindownHr,
      },
      clay_no_underdrain: {
        status: clayFail.status,
        underdrain_required: clayFail.detail.underdrainRequired,
        total_draindown_hr: clayFail.detail.totalDraindownHr,
        failed_checks: clayFail.detail.failedChecks,
      },
      high_water_table_edge: {
        status: gwtFail.status,
        groundwater_separation_ft: gwtFail.detail.groundwaterSeparationFt,
        failed_checks: gwtFail.detail.failedChecks,
      },
    });
  },
});
