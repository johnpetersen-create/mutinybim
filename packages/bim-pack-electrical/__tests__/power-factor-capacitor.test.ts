// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * Unit, engineering edge-case, and live sheet-block tests for
 * `electrical.power_factor_capacitor` (IEEE Std 1036-2020 & NEC 2023 Art. 460).
 */
import { builtinCalcRegistry, runReferenceCase } from "@permitzip/bim-calc";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import {
  POWER_FACTOR_CAPACITOR_CALC_ID,
  POWER_FACTOR_CAPACITOR_REFERENCES,
  POWER_FACTOR_CAPACITOR_SHEET,
  POWER_FACTOR_CAPACITOR_SHEET_ID,
  powerFactorCapacitorInputSchema,
  powerFactorCapacitorInputsFromOptions,
  powerFactorCapacitorSheetOptions,
  powerFactorCapacitorSheetSpec,
  selectStandardBankKvar,
  solvePowerFactorCapacitor,
  type PowerFactorCapacitorDetail,
} from "../src";

installFirstPartyAddOns();
const registry = builtinCalcRegistry();

describe("electrical.power_factor_capacitor — IEEE 1036-2020 & NEC 2023 Art. 460", () => {
  it("registers in CALC_POINT with 4 hand-worked reference cases pinned to v1.0.0", () => {
    const reg = registry.get(POWER_FACTOR_CAPACITOR_CALC_ID);
    expect(reg).toBeDefined();
    expect(reg?.info.version).toBe("1.0.0");
    expect(reg?.info.domain).toBe("electrical");
    expect(reg?.info.codeFamily).toBeNull();
    expect(reg?.info.needsModel).toBe(false);
    expect(POWER_FACTOR_CAPACITOR_REFERENCES).toHaveLength(4);
    expect(POWER_FACTOR_CAPACITOR_REFERENCES.some((c) => c.edge === true)).toBe(true);
    for (const ref of POWER_FACTOR_CAPACITOR_REFERENCES) {
      const res = runReferenceCase(registry, ref);
      expect(res.ok).toBe(true);
      if (res.ok) expect(res.mismatches).toEqual([]);
    }
  });

  it("auto-selects standard commercial 3-phase banks and step multiples above 3000 kvar", () => {
    expect(selectStandardBankKvar(12)).toBe(15);
    expect(selectStandardBankKvar(284.16)).toBe(300);
    expect(selectStandardBankKvar(337.05)).toBe(400);
    expect(selectStandardBankKvar(3000)).toBe(3000);
    expect(selectStandardBankKvar(3050)).toBe(3300);
  });

  it("flags harmonic resonance hazard when h_r lies within +/-0.5 of 5th/7th/11th/13th even below 15% nonlinear load", () => {
    // 2500 kVA, 5.75% Z -> MVA_sc = 43.478 MVA; 900 kvar -> h_r = 6.95 (within 0.5 of 7th)
    // Use 1600 kW at 0.80 -> 0.95 PF -> Q_req = 674.1 -> auto bank = 750 kvar;
    // Choose explicit short_circuit_mva = 36.75 -> h_r = sqrt(36750 / 750) = 7.00 exactly!
    const parsed = powerFactorCapacitorInputSchema.parse({
      real_power_kw: 1600,
      existing_pf: 0.8,
      target_pf: 0.95,
      system_voltage_v: 480,
      short_circuit_mva: 36.75,
      nonlinear_load_pct: 5,
      detuning_reactor_pct: 0,
    });
    const out = solvePowerFactorCapacitor(parsed);
    expect(out.detail.selectedKvar).toBe(750);
    expect(out.detail.parallelResonanceOrder).toBeCloseTo(7.0, 2);
    expect(out.detail.detuningRequired).toBe(true);
    expect(out.detail.harmonicResonanceHazard).toBe(true);
    expect(out.detail.status).toBe("FAIL");
    expect(out.detail.failedChecks).toContain("harmonic_resonance_hazard");
  });

  it("computes MVA_sc from available_fault_ka and screens 5.67% and 14% detuning reactors at 50 Hz", () => {
    // 480 V, 40 kA -> MVA_sc = sqrt(3) * 480 * 40 / 1000 = 33.255 MVA
    const d567 = solvePowerFactorCapacitor(
      powerFactorCapacitorInputSchema.parse({
        real_power_kw: 500,
        existing_pf: 0.75,
        target_pf: 0.95,
        system_voltage_v: 480,
        frequency_hz: 50,
        available_fault_ka: 40,
        nonlinear_load_pct: 25,
        detuning_reactor_pct: 5.67,
      }),
    ).detail;
    expect(d567.shortCircuitSource).toBe("available_fault_ka");
    expect(d567.shortCircuitMva).toBeCloseTo(33.255, 2);
    expect(d567.seriesTunedOrder).toBeCloseTo(4.2, 2);
    expect(d567.seriesTunedFrequencyHz).toBeCloseTo(210.0, 1);
    expect(d567.capacitorVoltageV).toBeCloseTo(480 / (1 - 0.0567), 1);
    expect(d567.recommendedCapVoltageV).toBe(525);
    expect(d567.status).toBe("PASS");

    const d14 = solvePowerFactorCapacitor(
      powerFactorCapacitorInputSchema.parse({
        real_power_kw: 500,
        existing_pf: 0.75,
        target_pf: 0.95,
        system_voltage_v: 480,
        frequency_hz: 60,
        available_fault_ka: 40,
        nonlinear_load_pct: 40,
        detuning_reactor_pct: 14,
      }),
    ).detail;
    expect(d14.seriesTunedOrder).toBeCloseTo(2.673, 2);
    expect(d14.capacitorVoltageV).toBeCloseTo(558.14, 1);
    expect(d14.recommendedCapVoltageV).toBe(600);
    expect(d14.status).toBe("PASS");
  });

  it("flags steady-state bus voltage rise warning above 3% and fails under-sized provided_kvar", () => {
    // 500 kVA tx, 6% Z, 300 kvar bank -> deltaV = 300 * 6 / 500 = 3.6% (> 3% warning)
    const highRise = solvePowerFactorCapacitor(
      powerFactorCapacitorInputSchema.parse({
        real_power_kw: 400,
        existing_pf: 0.7,
        target_pf: 0.95,
        system_voltage_v: 480,
        transformer_kva: 500,
        transformer_z_pct: 6,
      }),
    );
    expect(highRise.detail.busVoltageRisePct).toBeCloseTo(3.6, 2);
    expect(highRise.detail.voltageRiseWarning).toBe(true);
    expect(highRise.issues.some((i) => i.severity === "warning" && i.message.includes("3.6%"))).toBe(true);

    // Under-sized override: 600 kW, 0.78 -> 0.95 requires 284.2 kvar; providing 100 kvar fails target_pf_not_met
    const undersized = solvePowerFactorCapacitor(
      powerFactorCapacitorInputSchema.parse({
        real_power_kw: 600,
        existing_pf: 0.78,
        target_pf: 0.95,
        system_voltage_v: 480,
        provided_kvar: 100,
      }),
    );
    expect(undersized.detail.status).toBe("FAIL");
    expect(undersized.detail.targetPfMet).toBe(false);
    expect(undersized.detail.failedChecks).toContain("target_pf_not_met");
  });

  it("rejects target_pf <= existing_pf, out-of-range PF, and unknown keys", () => {
    expect(
      powerFactorCapacitorInputSchema.safeParse({
        real_power_kw: 500,
        existing_pf: 0.95,
        target_pf: 0.95,
        system_voltage_v: 480,
      }).success,
    ).toBe(false);
    expect(
      powerFactorCapacitorInputSchema.safeParse({
        real_power_kw: 500,
        existing_pf: 0.35,
        target_pf: 0.95,
        system_voltage_v: 480,
      }).success,
    ).toBe(false);
    expect(
      powerFactorCapacitorInputSchema.safeParse({
        real_power_kw: 500,
        existing_pf: 0.8,
        target_pf: 0.95,
        system_voltage_v: 480,
        unknown_field: 1,
      }).success,
    ).toBe(false);
  });

  it("builds a consistent live CALC_SHEET_POINT block and refuses unknown options", () => {
    expect(POWER_FACTOR_CAPACITOR_SHEET.id).toBe(POWER_FACTOR_CAPACITOR_SHEET_ID);
    const built = powerFactorCapacitorSheetOptions({
      mark: "CAP-1",
      real_power_kw: 600,
      existing_pf: 0.78,
      target_pf: 0.95,
      system_voltage_v: 480,
      transformer_kva: 1500,
      transformer_z_pct: 5.75,
    });
    expect("options" in built).toBe(true);
    if (!("options" in built)) return;

    const spec = powerFactorCapacitorSheetSpec({ options: built.options });
    expect("refused" in spec).toBe(false);
    if ("refused" in spec) return;
    expect(spec.template).toBe(POWER_FACTOR_CAPACITOR_SHEET_ID);
    expect(spec.title).toContain("CAP-1");
    expect(spec.sections).toHaveLength(3);

    // Script/registry and sheet block share the exact same solver output
    const regRun = registry.run({
      calc: POWER_FACTOR_CAPACITOR_CALC_ID,
      inputs: {
        mark: "CAP-1",
        real_power_kw: 600,
        existing_pf: 0.78,
        target_pf: 0.95,
        system_voltage_v: 480,
        transformer_kva: 1500,
        transformer_z_pct: 5.75,
      },
    });
    expect(regRun.ok).toBe(true);
    if (regRun.ok) {
      const detail = regRun.run.detail as PowerFactorCapacitorDetail;
      const selectedInput = spec.inputs.find((i) => i.key === "selected_kvar");
      expect(selectedInput?.bind).toEqual({ from: "typed", value: detail.selectedKvar });
    }

    // Unknown option is refused cleanly
    const refused = powerFactorCapacitorInputsFromOptions({ ...built.options, bogusOption: 123 });
    expect("refused" in refused).toBe(true);
  });
});
