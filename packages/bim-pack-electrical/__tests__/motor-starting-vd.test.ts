/**
 * @jest-environment node
 */
// SPDX-License-Identifier: Apache-2.0
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { builtinCalcRegistry, canonicalJson } from "@permitzip/bim-calc";
import { asRevision, DEFAULT_SETTINGS, type ModelState } from "@permitzip/bim-kernel";
import {
  MOTOR_STARTING_VD_CALC_ID,
  MOTOR_STARTING_VD_CALC_VERSION,
  MOTOR_STARTING_VD_REFERENCES,
  MOTOR_STARTING_VD_SHEET_ID,
  MOTOR_STARTING_VD_TEMPLATE,
  MOTOR_STARTER_TYPES,
  NEC_CODE_LETTER_TABLE,
  NEMA_CODE_LETTERS,
  MotorStartingVdInputError,
  motorStartingVdInputFromOptions,
  motorStartingVdSheetOptions,
  motorStartingVdSheetSpec,
  runMotorStartingVd,
} from "@permitzip/bim-pack-electrical";

installFirstPartyAddOns();
const registry = builtinCalcRegistry();

describe("electrical.motor_starting_vd (IEEE Std 399 / NEC 430.7(B) / NEMA MG 1)", () => {
  it("is registered in the calc registry with 4 reference cases pinned to 1.0.0", () => {
    const plugin = registry.get(MOTOR_STARTING_VD_CALC_ID);
    expect(plugin).not.toBeNull();
    expect(plugin?.info.version).toBe(MOTOR_STARTING_VD_CALC_VERSION);
    expect(plugin?.info.domain).toBe("electrical");
    expect(plugin?.references?.length).toBe(4);
    expect(MOTOR_STARTING_VD_REFERENCES.some((r) => r.edge === true)).toBe(true);
  });

  it("is deterministic across input key ordering", () => {
    const inputs = {
      motor_hp: 75,
      system_voltage_v: 480,
      nema_code_letter: "G" as const,
      starter_type: "dol" as const,
      transformer_kva: 1500,
      transformer_z_pct: 5.75,
      feeder_length_ft: 120,
      feeder_r_ohm_per_kft: 0.1,
      feeder_x_ohm_per_kft: 0.054,
    };
    const reversed = Object.fromEntries(Object.entries(inputs).reverse());
    const a = registry.run({ calc: MOTOR_STARTING_VD_CALC_ID, inputs });
    const b = registry.run({ calc: MOTOR_STARTING_VD_CALC_ID, inputs: reversed });
    if (!a.ok || !b.ok) throw new Error("expected both runs to succeed");
    expect(a.run.runKey).toBe(b.run.runKey);
    expect(canonicalJson(a.run)).toBe(canonicalJson(b.run));
  });

  it("covers every NEC Table 430.7(B) code letter A..V monotonically and warns on Code V", () => {
    let prev = 0;
    for (const letter of NEMA_CODE_LETTERS) {
      const entry = NEC_CODE_LETTER_TABLE[letter];
      expect(entry.designKvaPerHp).toBeGreaterThan(prev);
      prev = entry.designKvaPerHp;
    }
    expect(NEC_CODE_LETTER_TABLE.F.designKvaPerHp).toBe(5.59);
    expect(NEC_CODE_LETTER_TABLE.G.designKvaPerHp).toBe(6.29);
    expect(NEC_CODE_LETTER_TABLE.H.designKvaPerHp).toBe(7.09);
    expect(NEC_CODE_LETTER_TABLE.J.designKvaPerHp).toBe(7.99);

    const codeV = runMotorStartingVd({
      motor_hp: 50,
      system_voltage_v: 480,
      nema_code_letter: "V",
      transformer_kva: 1500,
    });
    expect(codeV.issues.some((i) => i.message.includes("Code V"))).toBe(true);
  });

  it("supports explicit locked_rotor_amps, lra_multiplier, and medium-voltage 4160 V FLA estimation", () => {
    const byLra = runMotorStartingVd({
      motor_hp: 1000,
      system_voltage_v: 4160,
      locked_rotor_amps: 720,
      transformer_kva: 5000,
      transformer_z_pct: 6.0,
      transformer_xr_ratio: 10.0,
    });
    expect(byLra.detail.motor.lockedRotorAmps).toBeCloseTo(720, 1);
    expect(byLra.detail.motor.flaBasis).toContain("Estimated FLA");
    expect(byLra.detail.selected.busVoltageDipPct).toBeGreaterThan(3);
    expect(byLra.detail.selected.busVoltageDipPct).toBeLessThan(8);
    expect(byLra.detail.selected.status).toBe("PASS");

    const byMult = runMotorStartingVd({
      motor_hp: 100,
      system_voltage_v: 480,
      lra_multiplier: 6.5,
      transformer_kva: 1500,
    });
    expect(byMult.detail.motor.flaA).toBe(124);
    expect(byMult.detail.motor.lockedRotorAmps).toBeCloseTo(124 * 6.5, 1);
  });

  it("evaluates all 8 starter types with expected line current and torque scaling", () => {
    const out = runMotorStartingVd({
      motor_hp: 250,
      system_voltage_v: 480,
      nema_code_letter: "G",
      starter_type: "dol",
      current_limit_pct: 300,
      vfd_current_factor: 1.25,
      transformer_kva: 1000,
      transformer_z_pct: 5.75,
      utility_fault_mva: 15,
      feeder_length_ft: 300,
      feeder_r_ohm_per_kft: 0.054,
      feeder_x_ohm_per_kft: 0.052,
      parallel_sets: 2,
    });
    expect(out.detail.starterComparison.map((r) => r.starterType)).toEqual([...MOTOR_STARTER_TYPES]);
    const byType = new Map(out.detail.starterComparison.map((r) => [r.starterType, r]));
    expect(byType.get("dol")?.lineCurrentFactor).toBe(1);
    expect(byType.get("part_winding")?.lineCurrentFactor).toBe(0.65);
    expect(byType.get("part_winding")?.torqueFactor).toBe(0.48);
    expect(byType.get("autotransformer_80")?.lineCurrentFactor).toBeCloseTo(0.64, 4);
    expect(byType.get("autotransformer_65")?.lineCurrentFactor).toBeCloseTo(0.4225, 4);
    expect(byType.get("autotransformer_50")?.lineCurrentFactor).toBeCloseTo(0.25, 4);
    expect(byType.get("wye_delta")?.lineCurrentFactor).toBeCloseTo(1 / 3, 4);
    expect(byType.get("soft_starter")?.startingCurrentRatedA).toBeCloseTo(302 * 3, 1);
    expect(byType.get("vfd")?.startingCurrentRatedA).toBeCloseTo(302 * 1.25, 1);
    expect(byType.get("vfd")?.startingPf).toBe(0.95);
    expect(out.detail.selected.status).toBe("FAIL");
    expect(out.detail.recommendedStarter).toBe("autotransformer_65");
  });

  it("accounts for pre-existing running load and shared lighting flicker limit", () => {
    const noPre = runMotorStartingVd({
      motor_hp: 100,
      system_voltage_v: 480,
      nema_code_letter: "G",
      starter_type: "dol",
      transformer_kva: 750,
      transformer_z_pct: 5.75,
      shared_lighting_bus: true,
    });
    expect(noPre.detail.limits.maxBusDipPct).toBe(5);
    expect(noPre.detail.selected.status).toBe("PASS");

    const withPre = runMotorStartingVd({
      motor_hp: 100,
      system_voltage_v: 480,
      nema_code_letter: "G",
      starter_type: "dol",
      transformer_kva: 750,
      transformer_z_pct: 5.75,
      pre_existing_load_kva: 500,
      shared_lighting_bus: true,
    });
    expect(withPre.detail.impedances.preStartBusVoltagePu).toBeLessThan(1);
    expect(withPre.detail.selected.busVoltageDipPct).toBeGreaterThan(noPre.detail.selected.busVoltageDipPct);
    expect(withPre.detail.selected.incrementalBusDipPct).toBeLessThan(withPre.detail.selected.busVoltageDipPct);
    expect(withPre.detail.selected.status).toBe("FAIL");
    expect(withPre.detail.recommendedStarter).not.toBe("dol");
  });

  it("enforces min_starting_torque_ratio and upgrades recommendation when reduced-voltage torque is insufficient", () => {
    const out = runMotorStartingVd({
      motor_hp: 250,
      system_voltage_v: 480,
      nema_code_letter: "G",
      starter_type: "autotransformer_65",
      transformer_kva: 1000,
      transformer_z_pct: 5.75,
      utility_fault_mva: 15,
      feeder_length_ft: 300,
      feeder_r_ohm_per_kft: 0.054,
      feeder_x_ohm_per_kft: 0.052,
      parallel_sets: 2,
      min_starting_torque_ratio: 0.5,
    });
    expect(out.detail.selected.busDipPass).toBe(true);
    expect(out.detail.selected.terminalDipPass).toBe(true);
    expect(out.detail.selected.torquePass).toBe(false);
    expect(out.detail.selected.status).toBe("FAIL");
    expect(out.detail.recommendedStarter).toBe("vfd");
  });

  it("refuses invalid inputs fail-closed", () => {
    expect(() =>
      runMotorStartingVd({
        motor_hp: 75,
        system_voltage_v: 480,
        transformer_kva: 1500,
        feeder_length_ft: 100,
      }),
    ).toThrow(MotorStartingVdInputError);

    expect(() =>
      runMotorStartingVd({
        motor_hp: 75,
        system_voltage_v: 480,
        transformer_kva: 500,
        pre_existing_load_kva: 900,
      }),
    ).toThrow(MotorStartingVdInputError);
  });

  it("round-trips calc sheet options and builds a valid live sheet block spec", () => {
    const input = {
      motor_label: "CHWP-1",
      motor_hp: 75,
      system_voltage_v: 480,
      nema_code_letter: "G" as const,
      starter_type: "dol" as const,
      transformer_kva: 1500,
      transformer_z_pct: 5.75,
      transformer_xr_ratio: 6.0,
      feeder_length_ft: 120,
      feeder_r_ohm_per_kft: 0.1,
      feeder_x_ohm_per_kft: 0.054,
      parallel_sets: 1,
      current_limit_pct: 300,
      vfd_current_factor: 1.25,
      utility_xr_ratio: 15,
      pre_existing_load_kva: 0,
      pre_existing_load_pf: 0.85,
      shared_lighting_bus: false,
      max_terminal_dip_pct: 20,
    };
    const opts = motorStartingVdSheetOptions(input, { mark: "CHWP-1" });
    const decoded = motorStartingVdInputFromOptions(opts);
    expect("refused" in decoded).toBe(false);
    if ("refused" in decoded) return;
    expect(decoded.mark).toBe("CHWP-1");
    expect(decoded.input.motor_hp).toBe(75);

    const emptyModel: ModelState = {
      modelId: "test",
      revision: asRevision(0),
      elements: {},
      connections: [],
      settings: DEFAULT_SETTINGS,
    };
    const spec = MOTOR_STARTING_VD_TEMPLATE.build(emptyModel, {
      options: opts,
    });
    expect("refused" in spec).toBe(false);
    if ("refused" in spec) return;
    expect(spec.template).toBe(MOTOR_STARTING_VD_SHEET_ID);
    expect(spec.title).toContain("CHWP-1");
    expect(spec.title).toContain("PASS");
    expect(spec.sections?.length).toBeGreaterThanOrEqual(3);

    const bad = motorStartingVdSheetSpec({
      options: { unknownKey: "x" },
    });
    expect("refused" in bad).toBe(true);
  });
});
