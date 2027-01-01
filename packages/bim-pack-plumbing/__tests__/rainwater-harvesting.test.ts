// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * Verification of `plumbing.rainwater_harvesting` (ARCSA/ASPE/ANSI 63-2020,
 * CSA B805, and IPC 2021 Chapter 13):
 * - All 4 pinned synthetic reference cases via the real builtinCalcRegistry
 * - Conservation of mass on the periodic monthly balance
 * - Periodic balance independence from initial_storage_fraction
 * - Commercial cistern increment rounding & auto-sizing
 * - Potable makeup air-gap rate pass/fail check
 * - Explicit runoff_coeff override vs roof_surface lookup
 * - Strict input refusals (missing roof surface/coeff, conflicting demand modes,
 *   zero annual demand, wrong array length)
 * - Live calc-sheet template evaluation, rendering, option round-trip, and
 *   zero divergence with CALC_POINT
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { builtinCalcRegistry, runReferenceCase } from "@permitzip/bim-calc";
import { evaluateCalcSheet, renderCalcSheet } from "@permitzip/bim-kernel/calc-sheets";
import {
  GAL_PER_IN_SF,
  RAINWATER_HARVESTING_CALC_ID,
  RAINWATER_HARVESTING_REFERENCES,
  RAINWATER_HARVESTING_TEMPLATE,
  ROOF_RUNOFF_COEFFS,
  rainwaterHarvestingInputsFromOptions,
  rainwaterHarvestingSheetOptions,
  rainwaterHarvestingSheetSpec,
  roundCommercialCisternGal,
  type RainwaterHarvestingDetail,
} from "../src";

installFirstPartyAddOns();
const registry = builtinCalcRegistry();

const SEATTLE_INPUTS = RAINWATER_HARVESTING_REFERENCES[0]!.inputs as Record<string, unknown>;
const ATLANTA_INPUTS = RAINWATER_HARVESTING_REFERENCES[1]!.inputs as Record<string, unknown>;
const ARID_INPUTS = RAINWATER_HARVESTING_REFERENCES[2]!.inputs as Record<string, unknown>;

describe("plumbing.rainwater_harvesting calc & physics", () => {

  it.each([1199, 1201])("balances seasonal carryover with %s gal of December rain", (annual) => {
    const res = registry.run({
      calc: RAINWATER_HARVESTING_CALC_ID,
      inputs: {
        catchment_area_sf: 1000, runoff_coeff: 1, filter_efficiency: 1,
        first_flush_gal_per_1000sf: 0,
        monthly_rainfall_in: [...Array(11).fill(0), annual * 12 / (1000 * 7.48052)],
        monthly_demand_gal: Array(12).fill(100),
        cistern_capacity_gal: 10000, usable_fraction: 0.85, initial_storage_fraction: 0.5,
      },
    });
    if (!res.ok) throw new Error(res.reason);
    const d = res.run.detail as RainwaterHarvestingDetail;
    expect(d.periodicStartStorageGal).toBe(annual < 1200 ? 1099 : 8500);
    expect(d.periodicEndStorageGal).toBe(d.periodicStartStorageGal);
    expect(d.annualRainwaterUsedGal).toBe(Math.min(1200, annual));
    expect(d.annualPotableMakeupGal).toBe(Math.max(0, 1200 - annual));
    expect(d.annualOverflowGal).toBe(Math.max(0, annual - 1200));
  });

  it.each([0, 0.5, 1])("does not count initial fill %s as renewable yield", (initial) => {
    const res = registry.run({
      calc: RAINWATER_HARVESTING_CALC_ID,
      inputs: {
        catchment_area_sf: 1000, runoff_coeff: 1, filter_efficiency: 1,
        monthly_rainfall_in: Array(12).fill(0), monthly_demand_gal: Array(12).fill(100),
        cistern_capacity_gal: 10000, usable_fraction: 0.85, initial_storage_fraction: initial,
        target_potable_offset_pct: 90,
      },
    });
    if (!res.ok) throw new Error(res.reason);
    const d = res.run.detail as RainwaterHarvestingDetail;
    expect(d.annualRainwaterUsedGal).toBe(0);
    expect(d.annualPotableMakeupGal).toBe(1200);
    expect(d.offsetTargetPass).toBe(false);
    expect(d.year2StartStorageGal).toBe(Math.max(0, initial * 8500 - 1200));
    expect(d.year2EndStorageGal).toBe(Math.max(0, initial * 8500 - 2400));
    expect(d.months[0]?.startStorageGal).toBe(0);
    expect(d.months[11]?.endStorageGal).toBe(0);
  });
  it("runs all 4 pinned synthetic reference cases cleanly through the registry", () => {
    expect(RAINWATER_HARVESTING_REFERENCES).toHaveLength(4);
    for (const ref of RAINWATER_HARVESTING_REFERENCES) {
      const res = runReferenceCase(registry, ref);
      if (!res.ok) throw new Error(res.reason);
      expect(res.mismatches).toEqual([]);
    }
  });

  it("uses exact rainfall conversion 7.48052 / 12 and ARCSA/ASPE 63 roof runoff coefficients", () => {
    expect(GAL_PER_IN_SF).toBeCloseTo(0.623377, 6);
    expect(ROOF_RUNOFF_COEFFS).toEqual({
      metal_standing_seam: 0.95,
      membrane_tpo_epdm: 0.9,
      asphalt_shingle: 0.85,
      gravel_ballasted: 0.75,
      green_roof: 0.4,
    });
  });

  it("conserves mass across all 12 steady-state months and is insensitive to Year-1 initial_storage_fraction", () => {
    const lowInit = registry.run({
      calc: RAINWATER_HARVESTING_CALC_ID,
      inputs: { ...SEATTLE_INPUTS, initial_storage_fraction: 0.0 },
    });
    const highInit = registry.run({
      calc: RAINWATER_HARVESTING_CALC_ID,
      inputs: { ...SEATTLE_INPUTS, initial_storage_fraction: 1.0 },
    });
    if (!lowInit.ok || !highInit.ok) throw new Error("Expected both runs to succeed");
    const dLow = lowInit.run.detail as RainwaterHarvestingDetail;
    const dHigh = highInit.run.detail as RainwaterHarvestingDetail;

    // periodic balance is independent of starting inventory.
    expect(dLow.periodicStartStorageGal).toBe(dHigh.periodicStartStorageGal);
    expect(dLow.annualRainwaterUsedGal).toBe(dHigh.annualRainwaterUsedGal);
    expect(dLow.annualPotableMakeupGal).toBe(dHigh.annualPotableMakeupGal);
    expect(dLow.annualOverflowGal).toBe(dHigh.annualOverflowGal);
    expect(dLow.potableOffsetPct).toBe(dHigh.potableOffsetPct);

    // Exact mass conservation: inflow + start = used + overflow + end; used + makeup = demand.
    expect(dLow.annualYieldGal + dLow.periodicStartStorageGal).toBeCloseTo(
      dLow.annualRainwaterUsedGal + dLow.annualOverflowGal + dLow.periodicEndStorageGal,
      0,
    );
    expect(dLow.annualRainwaterUsedGal + dLow.annualPotableMakeupGal).toBeCloseTo(dLow.annualDemandGal, 0);
    expect(dLow.annualGrossHarvestGal).toBeCloseTo(dLow.annualYieldGal + dLow.annualFirstFlushDivertedGal, 0);
    expect(dLow.months).toHaveLength(12);
    expect(dLow.complianceNotes.length).toBeGreaterThanOrEqual(4);
  });

  it("rounds recommended gross cistern volume to standard commercial tank increments", () => {
    expect(roundCommercialCisternGal(1200)).toBe(1500);
    expect(roundCommercialCisternGal(5000)).toBe(5000);
    expect(roundCommercialCisternGal(8500)).toBe(9000);
    expect(roundCommercialCisternGal(27863.8)).toBe(30000);
    expect(roundCommercialCisternGal(183903.4)).toBe(185000);
  });

  it("supports explicit runoff_coeff override and checks potable makeup air-gap rate pass/fail", () => {
    const customC = registry.run({
      calc: RAINWATER_HARVESTING_CALC_ID,
      inputs: {
        catchment_area_sf: 25_000,
        runoff_coeff: 0.82,
        monthly_rainfall_in: [3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3],
        toilet_urinal_gpd: 2400,
        operating_days_per_month: 22,
        makeup_supply_gpm: 2.0, // required = 2400 / 480 = 5.0 gpm -> FAIL
      },
    });
    if (!customC.ok) throw new Error(customC.reason);
    const d = customC.run.detail as RainwaterHarvestingDetail;
    expect(d.runoffCoeff).toBe(0.82);
    expect(d.runoffCoeffSource).toBe("explicit");
    expect(d.requiredMakeupGpm).toBe(5);
    expect(d.makeupSupplyPass).toBe(false);
    expect(d.pass).toBe(false);
    expect(customC.run.issues.some((i) => i.message.includes("air-gap"))).toBe(true);
  });

  it("refuses invalid or ambiguous inputs in plain words", () => {
    const noSurface = registry.run({
      calc: RAINWATER_HARVESTING_CALC_ID,
      inputs: {
        catchment_area_sf: 10_000,
        monthly_rainfall_in: Array(12).fill(2),
        toilet_urinal_gpd: 500,
      },
    });
    expect(noSurface.ok).toBe(false);
    if (!noSurface.ok) expect(noSurface.reason).toMatch(/roof_surface|runoff_coeff/);

    const bothDemands = registry.run({
      calc: RAINWATER_HARVESTING_CALC_ID,
      inputs: {
        catchment_area_sf: 10_000,
        roof_surface: "membrane_tpo_epdm",
        monthly_rainfall_in: Array(12).fill(2),
        monthly_demand_gal: Array(12).fill(5000),
        toilet_urinal_gpd: 500,
      },
    });
    expect(bothDemands.ok).toBe(false);
    if (!bothDemands.ok) expect(bothDemands.reason).toMatch(/not both/);

    const zeroDemand = registry.run({
      calc: RAINWATER_HARVESTING_CALC_ID,
      inputs: {
        catchment_area_sf: 10_000,
        roof_surface: "membrane_tpo_epdm",
        monthly_rainfall_in: Array(12).fill(2),
        monthly_demand_gal: Array(12).fill(0),
      },
    });
    expect(zeroDemand.ok).toBe(false);
    if (!zeroDemand.ok) expect(zeroDemand.reason).toMatch(/greater than zero/);

    const wrongLen = registry.run({
      calc: RAINWATER_HARVESTING_CALC_ID,
      inputs: {
        catchment_area_sf: 10_000,
        roof_surface: "membrane_tpo_epdm",
        monthly_rainfall_in: [1, 2, 3],
        toilet_urinal_gpd: 500,
      },
    });
    expect(wrongLen.ok).toBe(false);
  });
});

describe("plumbing.rainwater_harvesting live calc sheet block", () => {
  it("matches CALC_POINT numbers with zero divergence and renders PASS/FAIL tables cleanly", () => {
    for (const [label, rawInputs, expectedStatus] of [
      ["Seattle Office", SEATTLE_INPUTS, "PASS"],
      ["Atlanta Campus", ATLANTA_INPUTS, "PASS"],
      ["Arid Southwest", ARID_INPUTS, "FAIL"],
    ] as const) {
      const calcRes = registry.run({ calc: RAINWATER_HARVESTING_CALC_ID, inputs: rawInputs });
      if (!calcRes.ok) throw new Error(calcRes.reason);
      const detail = calcRes.run.detail as RainwaterHarvestingDetail;

      const flatOpts = rainwaterHarvestingSheetOptions(calcRes.run.inputs as Parameters<typeof rainwaterHarvestingSheetOptions>[0], label);
      const spec = rainwaterHarvestingSheetSpec({ options: flatOpts });
      if ("refused" in spec) throw new Error(spec.refused);

      const ev = evaluateCalcSheet({ elements: {} }, spec, { tables: { table: () => null }, limits: {} });
      if ("refused" in ev) throw new Error(ev.refused);

      expect(ev.values.potable_offset_pct).toBeCloseTo(detail.potableOffsetPct, 1);
      expect(ev.values.capture_efficiency_pct).toBeCloseTo(detail.captureEfficiencyPct, 1);
      expect(ev.values.usable_storage_gal).toBeCloseTo(detail.usableStorageGal, 1);

      const rendered = renderCalcSheet(spec, ev);
      expect(rendered.text).toContain(expectedStatus);
      expect(rendered.text).toContain("ARCSA/ASPE 63");
      expect(rendered.text).toContain("IPC 1301.4");
      expect(rendered.text).toContain("Jan");
      expect(rendered.text).toContain("Dec");
    }
  });

  it("exposes template metadata and refuses unknown or malformed block options", () => {
    expect(RAINWATER_HARVESTING_TEMPLATE.id).toBe(RAINWATER_HARVESTING_CALC_ID);
    expect(RAINWATER_HARVESTING_TEMPLATE.discipline).toBe("plumbing");

    const unknown = rainwaterHarvestingInputsFromOptions({ bogus_key: 123, monthly_rainfall_in_json: "[1,1,1,1,1,1,1,1,1,1,1,1]" });
    expect("refused" in unknown && unknown.refused).toContain("bogus_key");

    const missingRain = rainwaterHarvestingInputsFromOptions({ catchment_area_sf: 10000 });
    expect("refused" in missingRain && missingRain.refused).toContain("monthly_rainfall_in_json");

    const badJson = rainwaterHarvestingInputsFromOptions({ monthly_rainfall_in_json: "{not-json" });
    expect("refused" in badJson && badJson.refused).toContain("not valid JSON");
  });
});
