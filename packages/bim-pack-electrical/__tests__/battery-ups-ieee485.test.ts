// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { builtinCalcRegistry, runReferenceCase } from "@permitzip/bim-calc";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import {
  BATTERY_UPS_IEEE485_CALC_ID,
  BATTERY_UPS_IEEE485_CALC_VERSION,
  BATTERY_UPS_IEEE485_REFERENCES,
  BATTERY_UPS_IEEE485_SHEET_ID,
  batteryUpsIeee485InputsFromOptions,
  batteryUpsIeee485SheetOptions,
  batteryUpsIeee485SheetSpec,
  interpolateKt,
  peukertC8Factor,
  runBatteryUpsIeee485,
  type BatteryUpsIeee485Input,
} from "../src";

installFirstPartyAddOns();
const registry = builtinCalcRegistry();

describe("electrical.battery_ups_ieee485", () => {
  it("runs all four pinned v1.0.0 reference cases through the registry with zero mismatches", () => {
    expect(BATTERY_UPS_IEEE485_REFERENCES).toHaveLength(4);
    for (const ref of BATTERY_UPS_IEEE485_REFERENCES) {
      expect(ref.calc).toBe(BATTERY_UPS_IEEE485_CALC_ID);
      expect(ref.version).toBe(BATTERY_UPS_IEEE485_CALC_VERSION);
      const result = runReferenceCase(registry, ref);
      expect(result.ok).toBe(true);
      if (result.ok) expect(result.mismatches).toEqual([]);
    }
  });

  it("evaluates every IEEE 485 §6.2 duty-cycle section and picks the true governing section", () => {
    // High initial 1-min surge followed by light continuous load -> Section 1 can govern when initial surge dominates
    const surgeFirst = runBatteryUpsIeee485({
      mode: "dc_stationary",
      chemistry: "vla_flooded",
      nominal_v: 125,
      min_system_v: 105,
      max_system_v: 140,
      periods: [
        { duration_min: 1, load_a: 500 },
        { duration_min: 59, load_a: 2 },
      ],
    });
    expect(surgeFirst.detail.sections).toHaveLength(2);
    expect(surgeFirst.detail.governingSection).toBe(1);
    expect(surgeFirst.detail.sections[0]!.uncorrectedAh).toBeGreaterThan(surgeFirst.detail.sections[1]!.uncorrectedAh);

    // Late breaker-close surge at end of 3-hour outage -> Section 3 governs with higher C8 requirement than raw Ah
    const lateSurge = runBatteryUpsIeee485({
      mode: "dc_stationary",
      chemistry: "vla_flooded",
      nominal_v: 125,
      min_system_v: 105,
      max_system_v: 140,
      periods: [
        { duration_min: 60, load_a: 20 },
        { duration_min: 119, load_a: 15 },
        { duration_min: 1, load_a: 180 },
      ],
    });
    expect(lateSurge.detail.governingSection).toBe(3);
    expect(lateSurge.detail.ahUncorrected).toBeGreaterThan(lateSurge.detail.ahRaw);
  });

  it("interpolates Kt monotonically from 32 F to 120 F across all four chemistries", () => {
    for (const chem of ["vla_flooded", "vlra_agm", "nicd", "lithium_lfp"] as const) {
      expect(interpolateKt(chem, 77)).toBeCloseTo(1.0, 6);
      expect(interpolateKt(chem, 32)).toBeGreaterThan(1.1);
      expect(interpolateKt(chem, 52.5)).toBeGreaterThan(interpolateKt(chem, 65));
      expect(interpolateKt(chem, 65)).toBeGreaterThan(interpolateKt(chem, 77));
      expect(interpolateKt(chem, 77)).toBeGreaterThanOrEqual(interpolateKt(chem, 120));
    }
    // Lead-acid Table 1 exact interpolation check at 62.5 F (midpoint of 60 F = 1.11 and 65 F = 1.08 -> 1.095)
    expect(interpolateKt("vla_flooded", 62.5)).toBeCloseTo(1.095, 5);
  });

  it("flags cell voltage window conflicts when n_cells_min > n_cells_max", () => {
    const conflict = runBatteryUpsIeee485({
      mode: "ac_ups",
      chemistry: "vlra_agm",
      ups_load_kw: 100,
      dc_bus_v: 480,
      min_system_v: 420,
      max_system_v: 528,
      eod_v_per_cell: 1.75,
      float_v_per_cell: 2.25, // 240 cells * 2.25 = 540 V > 528 V max_system_v
      runtime_min: 15,
    });
    expect(conflict.detail.nCellsMin).toBe(240);
    expect(conflict.detail.nCellsMax).toBe(234);
    expect(conflict.detail.windowConflict).toBe(true);
    expect(conflict.detail.status).toBe("FAIL");
    expect(conflict.detail.failedChecks).toContain("voltage_window");
    expect(conflict.issues.some((x) => x.severity === "error" && x.message.includes("window conflict"))).toBe(true);
  });

  it("supports IEEE Std 1115 Ni-Cd banks with appropriate voltage, Peukert k=1.10, and K_chg=1.15", () => {
    const nicd = runBatteryUpsIeee485({
      mode: "dc_stationary",
      chemistry: "nicd",
      nominal_v: 125,
      min_system_v: 105,
      max_system_v: 140,
      load_a: 25,
      runtime_min: 120,
      ambient_temp_f: 50,
      recharge_hours: 10,
      continuous_dc_load_a: 10,
      provided_ah_per_string: 100,
    });
    expect(nicd.detail.nCellsMin).toBe(96);
    expect(nicd.detail.nCellsMax).toBe(100);
    expect(nicd.detail.windowConflict).toBe(false);
    expect(nicd.detail.peukertK).toBe(1.1);
    expect(nicd.detail.rechargeEfficiencyFactor).toBe(1.15);
    expect(nicd.detail.ktFactor).toBeCloseTo(1.09, 4);
    expect(nicd.detail.emitsHydrogen).toBe(true);
    expect(nicd.detail.qVentCfm).toBeGreaterThan(0);
    expect(nicd.detail.status).toBe("PASS");
  });

  it("compares Peukert C8 derating between LiFePO4 (k=1.03) and VRLA AGM (k=1.18) and warns on >4 parallel strings", () => {
    const common = {
      mode: "ac_ups" as const,
      ups_load_kw: 250,
      ups_load_pf: 0.9,
      inverter_efficiency: 0.94,
      dc_bus_v: 480,
      max_system_v: 540,
      runtime_min: 30,
      ambient_temp_f: 77,
      design_margin: 1.1,
      aging_factor: 1.0,
      parallel_strings: 5,
    };
    const lfp = runBatteryUpsIeee485({ ...common, chemistry: "lithium_lfp" });
    const vrla = runBatteryUpsIeee485({ ...common, chemistry: "vlra_agm", float_v_per_cell: 2.25 });

    expect(peukertC8Factor(0.5, 1.03)).toBeLessThan(peukertC8Factor(0.5, 1.18));
    expect(lfp.detail.ahUncorrected).toBeLessThan(vrla.detail.ahUncorrected);
    expect(lfp.detail.parallelStringsWarning).toBe(true);
    expect(lfp.issues.some((x) => x.severity === "warning" && x.message.includes("5 parallel strings"))).toBe(true);
    expect(lfp.detail.qVentCfm).toBe(0);
    expect(vrla.detail.qVentCfm).toBeGreaterThan(0);
  });

  it("warns on elevated ambient temperature (>85 F) and high charger current (>400 A) and computes recharge heat rejection", () => {
    const hotBig = runBatteryUpsIeee485({
      mode: "dc_stationary",
      chemistry: "vla_flooded",
      nominal_v: 250,
      load_kw: 200,
      runtime_min: 180,
      ambient_temp_f: 100,
      recharge_hours: 6,
      continuous_dc_load_a: 50,
    });
    expect(hotBig.detail.chargerAmpsMin).toBeGreaterThan(400);
    expect(hotBig.detail.chargerStandardA).toBeGreaterThanOrEqual(hotBig.detail.chargerAmpsMin);
    expect(hotBig.detail.heatRejectionBtuh).toBeGreaterThan(0);
    expect(hotBig.issues.some((x) => x.severity === "warning" && x.message.includes("100 F"))).toBe(true);
    expect(hotBig.issues.some((x) => x.severity === "warning" && x.message.includes("400 A"))).toBe(true);
  });

  it("refuses invalid input combinations cleanly through Zod validation", () => {
    const bad1 = registry.run({
      calc: BATTERY_UPS_IEEE485_CALC_ID,
      inputs: { mode: "ac_ups", chemistry: "vlra_agm", ups_load_kw: 100, runtime_min: 15 },
    });
    expect(bad1.ok).toBe(false);
    if (!bad1.ok) expect(bad1.reason).toContain("dc_bus_v");

    const bad2 = registry.run({
      calc: BATTERY_UPS_IEEE485_CALC_ID,
      inputs: {
        mode: "dc_stationary",
        chemistry: "vla_flooded",
        nominal_v: 125,
        load_a: 50,
        runtime_min: 60,
        periods: [{ duration_min: 60, load_a: 50 }],
      },
    });
    expect(bad2.ok).toBe(false);
  });

  it("round-trips multi-period and UPS sheet block options and refuses unknown/gapped block options", () => {
    const input = BATTERY_UPS_IEEE485_REFERENCES[0]!.inputs as BatteryUpsIeee485Input;
    const built = batteryUpsIeee485SheetOptions(input);
    expect("options" in built).toBe(true);
    if (!("options" in built)) throw new Error(built.refused);

    expect(built.options.p1_duration_min).toBe(1);
    expect(built.options.p1_load_a).toBe(120);
    expect(built.options.p3_duration_min).toBe(120);
    expect(built.options.p3_load_a).toBe(15);

    const spec = batteryUpsIeee485SheetSpec({ options: built.options });
    expect("refused" in spec).toBe(false);
    if ("refused" in spec) throw new Error(spec.refused);
    expect(spec.template).toBe(BATTERY_UPS_IEEE485_SHEET_ID);
    expect(spec.sections).toHaveLength(2);
    expect(spec.sections![0]!.rows).toHaveLength(3);
    expect(spec.result?.label).toContain("PASS");

    const unknownOpt = batteryUpsIeee485InputsFromOptions({ ...built.options, bogus_key: 1 });
    expect("refused" in unknownOpt).toBe(true);

    const gappedPeriod = batteryUpsIeee485InputsFromOptions({
      mode: "dc_stationary",
      chemistry: "vla_flooded",
      nominal_v: 125,
      p1_duration_min: 10,
      p1_load_a: 50,
      p3_duration_min: 20,
      p3_load_a: 25,
    });
    expect("refused" in gappedPeriod).toBe(true);
  });
});
