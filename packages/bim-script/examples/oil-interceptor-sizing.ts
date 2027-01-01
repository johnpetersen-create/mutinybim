// SPDX-License-Identifier: Apache-2.0
/**
 * IPC §1003.4 / ASPE Vol. 2 / API Publication 421 sand and oil interceptor
 * sizing via `plumbing.oilInterceptor` and `plumbing.oilInterceptorBlock`,
 * placing two side-by-side live calculation blocks (`OI-1` Repair Garage and
 * `OI-2` Automated Car Wash Bay) on a new plumbing sheet.
 *
 * Demonstrates:
 * 1. OI-1 Commercial auto repair garage (2,500 sq ft, 25 gpm, 500 gal, 36 in depth) -> PASS
 * 2. OI-2 Automated car wash bay (1,200 sq ft, 75 gpm, 25% sediment, 250 gal undersized) -> FAIL
 * 3. Hydraulic elevator pit (180 gal hydraulic fluid reservoir, 50 gpm, 1,000 gal separator) -> PASS
 * 4. Shallow 18 in depth & 1.5 in vent code check on 600 sq ft service bay -> FAIL
 *
 * Run it: `npm run example -- oil-interceptor-sizing`
 */
import { defineScript, documents, plumbing, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { calc: ["plumbing.oil_interceptor"] },
  parameters: {
    sheet: { type: "text", label: "Number of the new sheet", default: "P-515", maxLength: 20 },
  },
  run(ctx, params) {
    const sheetNumber = params.sheet || "P-515";
    ctx.label("Sand and oil interceptor sizing blocks (OI-1 and OI-2) on a new plumbing sheet");
    ctx.note({
      publicNote:
        "Size sand and oil interceptors per IPC 1003.4, ASPE Vol. 2, and API 421 Stokes' Law via plumbing.oilInterceptor, and place two side-by-side live calculation sheet blocks (OI-1 Repair Garage PASS and OI-2 Car Wash Bay FAIL) on sheet " +
        sheetNumber +
        ".",
    });

    const repairGarageInputs = {
      service_mode: "repair_garage" as const,
      drained_area_sqft: 2500,
      design_flow_gpm: 25,
      oil_sg: 0.85,
      water_temp_f: 60,
      droplet_diameter_microns: 150,
      provided_volume_gal: 500,
      liquid_depth_in: 36,
      water_seal_in: 18,
      vent_diameter_in: 2,
    };

    const carWashInputs = {
      service_mode: "car_wash" as const,
      drained_area_sqft: 1200,
      design_flow_gpm: 75,
      sediment_storage_pct: 25,
      provided_volume_gal: 250,
      liquid_depth_in: 24,
      width_ft: 2.0,
      water_seal_in: 18,
      vent_diameter_in: 2,
    };

    const elevatorPit = plumbing.oilInterceptor(ctx, {
      service_mode: "hydraulic_elevator",
      elevator_oil_reservoir_gal: 180,
      design_flow_gpm: 50,
      provided_volume_gal: 1000,
      provided_oil_storage_gal: 250,
      liquid_depth_in: 48,
      water_seal_in: 18,
      vent_diameter_in: 2,
    });

    const shallowBay = plumbing.oilInterceptor(ctx, {
      service_mode: "repair_garage",
      drained_area_sqft: 600,
      design_flow_gpm: 10,
      provided_volume_gal: 250,
      liquid_depth_in: 18,
      water_seal_in: 18,
      vent_diameter_in: 1.5,
    });

    const sheet = documents.sheet(ctx, {
      number: sheetNumber,
      name: "SAND & OIL INTERCEPTOR SIZING",
      discipline: "plumbing",
    });

    const oi1 = plumbing.oilInterceptorBlock(ctx, {
      sheet,
      at: { x: units.mm(25), y: units.mm(25) },
      mark: "OI-1 Repair Garage",
      inputs: repairGarageInputs,
    });

    const oi2 = plumbing.oilInterceptorBlock(ctx, {
      sheet,
      at: { x: units.mm(445), y: units.mm(25) },
      mark: "OI-2 Car Wash Bay",
      inputs: carWashInputs,
    });

    const refCount = ctx.calcs().find((c) => c.id === "plumbing.oil_interceptor")?.references.count ?? 0;

    ctx.report("Sand and oil interceptor summary", {
      sheet: sheetNumber,
      reference_cases: refCount,
      oi1_repair_garage: {
        itemId: oi1.itemId,
        status: oi1.result.status,
        ipcMinVolumeGal: oi1.result.ipcMinVolumeGal,
        requiredVolumeGal: oi1.result.requiredVolumeGal,
        actualRetentionMin: oi1.result.actualRetentionMin,
        stokesRiseVelocityFpm: oi1.result.stokesRiseVelocityFpm,
        recommendedStandardSizeGal: oi1.result.recommendedStandardSizeGal,
      },
      oi2_car_wash_bay: {
        itemId: oi2.itemId,
        status: oi2.result.status,
        requiredVolumeGal: oi2.result.requiredVolumeGal,
        actualRetentionMin: oi2.result.actualRetentionMin,
        horizontalVelocityFpm: oi2.result.horizontalVelocityFpm,
        recommendedStandardSizeGal: oi2.result.recommendedStandardSizeGal,
      },
      elevator_pit: {
        status: elevatorPit.status,
        providedOilStorageGal: elevatorPit.providedOilStorageGal,
        requiredOilStorageGal: elevatorPit.requiredOilStorageGal,
        actualRetentionMin: elevatorPit.actualRetentionMin,
      },
      shallow_bay_edge: {
        status: shallowBay.status,
        depthOk: shallowBay.checks.depthOk,
        ventOk: shallowBay.checks.ventOk,
      },
    });
  },
});
