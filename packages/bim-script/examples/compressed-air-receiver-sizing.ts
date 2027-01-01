// SPDX-License-Identifier: Apache-2.0
/**
 * ASPE Vol. 3 Ch. 4 & CAGI compressed air receiver tank storage volume,
 * compressor duty-cycle SCFM / BHP, refrigerated/desiccant dryer sizing, and
 * distribution header velocity & Harris friction loss sizing via
 * `plumbing.compressedAirReceiver` and `plumbing.compressedAirReceiverBlock`
 * (`plumbing.compressed_air_receiver`, v1.0.0).
 *
 * Places two side-by-side live calculation blocks on sheet `P-513`:
 * - `CA-1`: Lab instrument air with heatless desiccant dryer (15% purge) -> PASS
 * - `CA-2`: Undersized shop receiver, overloaded compressor & 1.5 in header -> FAIL
 * Also reports a surge-governed VSD benchmark and a 5,000 ft high-altitude benchmark.
 *
 * Run it: `npm run example -- compressed-air-receiver-sizing`
 */
import { defineScript, documents, plumbing, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["sheet"], calc: ["plumbing.compressed_air_receiver"] },
  parameters: {
    sheet: {
      type: "text",
      label: "Number of the new plumbing compressed air calc sheet",
      default: "P-513",
      maxLength: 20,
    },
  },
  run(ctx, params) {
    ctx.label("ASPE / CAGI compressed air receiver & header calc sheet (CA-1 & CA-2)");
    ctx.note({
      publicNote:
        "Size compressed air receiver tanks, check compressor duty cycle and BHP, account for heatless desiccant dryer purge air, and verify distribution header velocity and Harris friction loss via plumbing.compressedAirReceiver, placing side-by-side live CA-1 (Lab Instrument Air PASS) and CA-2 (Undersized Shop Receiver & Header FAIL) calculation blocks on sheet P-513.",
    });

    const ca1Inputs = {
      mark: "CA-1",
      average_demand_scfm: 80,
      peak_demand_scfm: 140,
      leakage_allowance_fraction: 0.1,
      future_growth_factor: 1.15,
      duty_cycle_fraction: 0.7,
      max_duty_cycle_fraction: 0.8,
      dryer_type: "desiccant_heatless" as const,
      control_mode: "load_unload" as const,
      receiver_pressure_psig: 120,
      min_system_pressure_psig: 95,
      atmospheric_pressure_psia: 14.7,
      storage_time_min: 2.0,
      provided_receiver_gal: 660,
      distribution_pipe_id_in: 2.067,
      equivalent_length_ft: 250,
      air_temperature_f: 68,
    };

    const ca2Inputs = {
      mark: "CA-2",
      average_demand_scfm: 130,
      peak_demand_scfm: 260,
      compressor_capacity_scfm: 180,
      leakage_allowance_fraction: 0.1,
      future_growth_factor: 1.15,
      duty_cycle_fraction: 0.7,
      max_duty_cycle_fraction: 0.8,
      dryer_type: "refrigerated" as const,
      control_mode: "load_unload" as const,
      receiver_pressure_psig: 115,
      min_system_pressure_psig: 95,
      atmospheric_pressure_psia: 14.7,
      storage_time_min: 2.0,
      provided_receiver_gal: 400,
      distribution_pipe_id_in: 1.61,
      equivalent_length_ft: 350,
      air_temperature_f: 80,
    };

    const surgeBenchmark = plumbing.compressedAirReceiver(ctx, {
      mark: "CA-SURGE",
      peak_demand_scfm: 320,
      compressor_capacity_scfm: 150,
      leakage_allowance_fraction: 0,
      future_growth_factor: 1.0,
      dryer_type: "refrigerated",
      control_mode: "vsd",
      receiver_pressure_psig: 125,
      min_system_pressure_psig: 95,
      storage_time_min: 2.5,
      provided_receiver_gal: 2100,
      distribution_pipe_id_in: 3.068,
      equivalent_length_ft: 400,
      air_temperature_f: 75,
    });

    const altitudeBenchmark = plumbing.compressedAirReceiver(ctx, {
      mark: "CA-ALT",
      average_demand_scfm: 60,
      peak_demand_scfm: 95,
      leakage_allowance_fraction: 0.08,
      future_growth_factor: 1.1,
      dryer_type: "refrigerated",
      control_mode: "modulating",
      receiver_pressure_psig: 100,
      min_system_pressure_psig: 85,
      atmospheric_pressure_psia: 12.2,
      storage_time_min: 1.5,
      distribution_pipe_id_in: 2.067,
      equivalent_length_ft: 200,
      air_temperature_f: 95,
    });

    const sheet = documents.sheet(ctx, {
      number: params.sheet,
      name: "COMPRESSED AIR RECEIVER & HEADER SIZING",
      discipline: "plumbing",
    });

    const placed1 = plumbing.compressedAirReceiverBlock(ctx, {
      sheet,
      at: { x: units.mm(22), y: units.mm(22) },
      mark: "CA-1",
      title: "CA-1 LAB INSTRUMENT AIR (HEATLESS DESICCANT DRYER) - PASS",
      inputs: ca1Inputs,
      textSize: units.mm(2.0),
    });

    const placed2 = plumbing.compressedAirReceiverBlock(ctx, {
      sheet,
      at: { x: units.mm(425), y: units.mm(22) },
      mark: "CA-2",
      title: "CA-2 SHOP AIR (UNDERSIZED RECEIVER & HEADER) - FAIL",
      inputs: ca2Inputs,
      textSize: units.mm(2.0),
    });

    const refCount = ctx.calcs().find((c) => c.id === "plumbing.compressed_air_receiver")?.references.count ?? 0;

    ctx.report("Compressed air receiver sizing summary", {
      sheet: params.sheet,
      reference_cases: refCount,
      ca1_lab_instrument_air: {
        itemId: placed1.itemId,
        status: placed1.result.status,
        design_peak_scfm: placed1.result.designPeakScfm,
        dryer_purge_scfm: placed1.result.dryerPurgeScfm,
        required_compressor_scfm: placed1.result.requiredCompressorScfm,
        required_receiver_gal: placed1.result.requiredReceiverGal,
        recommended_receiver_gal: placed1.result.recommendedReceiverGal,
        header_velocity_fps: placed1.result.headerVelocityFps,
        header_friction_psi: placed1.result.headerFrictionPsi,
        estimated_bhp: placed1.result.estimatedCompressorBhp,
      },
      ca2_undersized_shop_air: {
        itemId: placed2.itemId,
        status: placed2.result.status,
        actual_duty_cycle: placed2.result.actualDutyCycleFraction,
        required_receiver_gal: placed2.result.requiredReceiverGal,
        provided_receiver_gal: placed2.result.providedReceiverGal,
        header_velocity_fps: placed2.result.headerVelocityFps,
        header_friction_psi: placed2.result.headerFrictionPsi,
        failed_checks: placed2.result.failedChecks,
      },
      surge_vsd_benchmark: {
        status: surgeBenchmark.status,
        governing_basis: surgeBenchmark.governingReceiverBasis,
        required_receiver_gal: surgeBenchmark.requiredReceiverGal,
        recommended_receiver_gal: surgeBenchmark.recommendedReceiverGal,
      },
      high_altitude_benchmark: {
        status: altitudeBenchmark.status,
        required_receiver_gal: altitudeBenchmark.requiredReceiverGal,
        recommended_receiver_gal: altitudeBenchmark.recommendedReceiverGal,
        header_acfm: altitudeBenchmark.headerAcfm,
      },
    });
  },
});
