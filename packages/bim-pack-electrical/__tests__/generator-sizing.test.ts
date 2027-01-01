/**
 * @jest-environment node
 *
 * `electrical.generator_sizing` (NFPA 110 / NEC 700-702 / IEEE Std 446 /
 * ISO 8528): site environmental derating, multi-step load sequencing, NEMA
 * MG 1 / NEC Table 430.7(B) motor locked-rotor starting, nonlinear UPS harmonic
 * oversizing, alternator subtransient voltage dip, ISO 8528-5 frequency dip
 * screening, NFPA 110 fuel tank runtime sizing, fail-closed validation, and
 * live calculation sheet block parity.
 */
import { builtinCalcRegistry, runReferenceCase } from "@permitzip/bim-calc";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { CALC_OPTION_LENGTH, calcSheetTemplate, evaluateCalcSheet, renderCalcSheet } from "@permitzip/bim-kernel/calc-sheets";
import {
  GENERATOR_SIZING_CALC_ID,
  GENERATOR_SIZING_REFERENCES,
  GENERATOR_SIZING_SHEET_ID,
  NEMA_CODE_LETTER_KVA_PER_HP,
  MOTOR_STARTING_METHOD_FACTORS,
  generatorSizingInputsFromOptions,
  generatorSizingSheetOptions,
  generatorSizingSheetSpec,
  type GeneratorSizingInput,
  type GeneratorSizingResult,
} from "../src";

installFirstPartyAddOns();
const registry = builtinCalcRegistry();

function runCalc(inputs: Record<string, unknown>) {
  return registry.run({ calc: GENERATOR_SIZING_CALC_ID, inputs });
}

const BASE_INPUT: GeneratorSizingInput = {
  voltage_v: 480,
  phases: 3,
  duty: "standby",
  fuel: "diesel",
  rated_pf: 0.8,
  max_voltage_dip_pct: 20,
  max_freq_dip_pct: 10,
  xd_double_prime_pu: { value: 0.15, source: "Alternator datasheet (unit test basis)" },
  altitude_ft: 500,
  ambient_temp_f: 90,
  selected_gen_kw: 400,
  steps: [
    {
      label: "Step 1: Life Safety",
      loads: [
        { id: "ltg1", label: "Emergency Lighting", load_kind: "resistive_lighting", running_kw: 40, running_pf: 1.0 },
        { id: "fp1", label: "50 HP Fire Pump", load_kind: "motor", hp: 50, motor_efficiency: 0.9, running_pf: 0.85, nema_code_letter: "G", starting_method: "across_the_line", starting_pf: 0.4 },
      ],
    },
    {
      label: "Step 2: UPS & General",
      loads: [
        { id: "ups1", label: "Critical UPS", load_kind: "ups_nonlinear", running_kw: 80, running_pf: 0.95, harmonic_oversize_factor: 1.25 },
        { id: "gen1", label: "General Standby", load_kind: "general_kva", running_kw: 30, running_pf: 0.85 },
      ],
    },
  ],
};

describe("electrical.generator_sizing reference cases", () => {
  it("carries 4 hand-worked reference cases pinned to 1.0.0 and all pass", () => {
    expect(GENERATOR_SIZING_REFERENCES).toHaveLength(4);
    for (const ref of GENERATOR_SIZING_REFERENCES) {
      expect(ref.version).toBe("1.0.0");
      const res = runReferenceCase(registry, ref);
      expect(res.ok).toBe(true);
      if (res.ok) expect(res.mismatches).toEqual([]);
    }
  });
});

describe("ISO 8528 environmental derating", () => {
  it("applies 3.5%/1,000 ft for turbocharged diesel and 4.0%/1,000 ft for naturally aspirated or natural gas above 3,300 ft", () => {
    const turbo = runCalc({
      ...BASE_INPUT,
      fuel: "diesel",
      altitude_ft: 6300,
      ambient_temp_f: 104,
    });
    if (!turbo.ok) throw new Error(turbo.reason);
    const td = turbo.run.detail as GeneratorSizingResult;
    expect(td.aspiration).toBe("turbocharged");
    expect(td.altitudeDeratePct).toBeCloseTo(10.5, 4);
    expect(td.ambientDeratePct).toBe(0);
    expect(td.siteDerateFactor).toBeCloseTo(0.895, 4);

    const ng = runCalc({
      ...BASE_INPUT,
      fuel: "natural_gas",
      altitude_ft: 6300,
      ambient_temp_f: 114,
    });
    if (!ng.ok) throw new Error(ng.reason);
    const nd = ng.run.detail as GeneratorSizingResult;
    expect(nd.aspiration).toBe("naturally_aspirated");
    expect(nd.altitudeDeratePct).toBeCloseTo(12.0, 4);
    expect(nd.ambientDeratePct).toBeCloseTo(1.0, 4);
    expect(nd.siteDerateFactor).toBeCloseTo(0.88 * 0.99, 6);
  });

  it("allows explicit naturally_aspirated override on diesel", () => {
    const res = runCalc({
      ...BASE_INPUT,
      fuel: "diesel",
      aspiration: "naturally_aspirated",
      altitude_ft: 5300,
      ambient_temp_f: 77,
    });
    if (!res.ok) throw new Error(res.reason);
    const d = res.run.detail as GeneratorSizingResult;
    expect(d.altitudeDeratePct).toBeCloseTo(8.0, 4);
    expect(d.siteDerateFactor).toBeCloseTo(0.92, 4);
  });
});

describe("motor starting methods, NEMA code letters & alternator voltage dip", () => {
  it("applies exact starting method kVA reduction factors and supports explicit lra_kva_per_hp & starting_kva_multiplier", () => {
    for (const [method, factor] of Object.entries(MOTOR_STARTING_METHOD_FACTORS)) {
      const res = runCalc({
        voltage_v: 480,
        phases: 3,
        steps: [
          {
            loads: [
              { id: "m1", label: "100 HP Motor", load_kind: "motor", hp: 100, nema_code_letter: "G", starting_method: method },
            ],
          },
        ],
      });
      if (!res.ok) throw new Error(res.reason);
      const d = res.run.detail as GeneratorSizingResult;
      expect(d.steps[0]?.loads[0]?.startingKva).toBeCloseTo(100 * NEMA_CODE_LETTER_KVA_PER_HP.G * factor, 4);
    }

    const custom = runCalc({
      voltage_v: 480,
      phases: 3,
      steps: [
        {
          loads: [
            { id: "m_custom", label: "Custom Motor", load_kind: "motor", running_kw: 74.57, motor_efficiency: 1.0, lra_kva_per_hp: 5.0, starting_kva_multiplier: 0.6 },
          ],
        },
      ],
    });
    if (!custom.ok) throw new Error(custom.reason);
    const cd = custom.run.detail as GeneratorSizingResult;
    expect(cd.steps[0]?.loads[0]?.hp).toBeCloseTo(100, 4);
    expect(cd.steps[0]?.loads[0]?.startingKva).toBeCloseTo(300, 4);
  });

  it("supports explicit selected_gen_skva override and verifies voltage dip formula identity", () => {
    const res = runCalc({
      voltage_v: 480,
      phases: 3,
      max_voltage_dip_pct: 20,
      xd_double_prime_pu: 0.15,
      selected_gen_kw: 250,
      selected_gen_skva: 800,
      steps: [
        {
          loads: [
            { id: "m1", label: "Motor", load_kind: "motor", hp: 100, lra_kva_per_hp: 8.0, starting_method: "across_the_line" },
          ],
        },
      ],
    });
    if (!res.ok) throw new Error(res.reason);
    const d = res.run.detail as GeneratorSizingResult;
    // When step starting kVA == selected_gen_skva (800 kVA), voltage dip equals max_voltage_dip_pct (20%) identically!
    expect(d.steps[0]?.voltageDipPct).toBeCloseTo(20.0, 4);
    expect(d.voltageDipPass).toBe(true);
  });

  it("returns passes: null with Not checked warning when selected_gen_kw is omitted", () => {
    const { selected_gen_kw: _omit, ...noGen } = BASE_INPUT;
    const res = runCalc(noGen as unknown as Record<string, unknown>);
    if (!res.ok) throw new Error(res.reason);
    const d = res.run.detail as GeneratorSizingResult;
    expect(d.selectedGenKw).toBeNull();
    expect(d.selectedGenPass).toBeNull();
    expect(d.passes).toBeNull();
    expect(res.run.issues.some((i) => i.severity === "warning" && i.message.includes("Not checked"))).toBe(true);
  });

  it("warns when NEMA Code Letter V is used", () => {
    const res = runCalc({
      voltage_v: 480,
      phases: 3,
      steps: [{ loads: [{ id: "mv", label: "High LRA Motor", load_kind: "motor", hp: 10, nema_code_letter: "V" }] }],
    });
    if (!res.ok) throw new Error(res.reason);
    expect(res.run.issues.some((i) => i.severity === "warning" && i.message.includes("Code Letter V"))).toBe(true);
  });
});

describe("NFPA 110 fuel & tank runtime sizing", () => {
  it("sizes diesel tank with 10% unusable margin and supports full_load vs operating fuel_load_basis", () => {
    const op = runCalc({ ...BASE_INPUT, runtime_hours: 48, fuel_load_basis: "operating", selected_tank_gal: 1000 });
    const fl = runCalc({ ...BASE_INPUT, runtime_hours: 48, fuel_load_basis: "full_load", selected_tank_gal: 1000 });
    if (!op.ok || !fl.ok) throw new Error("expected valid runs");
    const dop = op.run.detail as GeneratorSizingResult;
    const dfl = fl.run.detail as GeneratorSizingResult;
    expect(dop.fuelSizing.requiredUsableFuelGal).toBeCloseTo(dop.totalRunningKw * 0.072 * 48, 3);
    expect(dop.fuelSizing.requiredGrossTankGal).toBeCloseTo((dop.fuelSizing.requiredUsableFuelGal as number) / 0.9, 3);
    expect(dop.fuelSizing.fuelTankPass).toBe(true);
    expect(dfl.fuelSizing.requiredUsableFuelGal).toBeCloseTo(400 * 0.072 * 48, 3);
    expect(dfl.fuelSizing.requiredGrossTankGal).toBeGreaterThan(1000);
    expect(dfl.fuelSizing.fuelTankPass).toBe(false);
    expect(dfl.passes).toBe(false);
  });

  it("computes natural gas flow in scfh and total volume in scf", () => {
    const res = runCalc({ ...BASE_INPUT, fuel: "natural_gas", runtime_hours: 24 });
    if (!res.ok) throw new Error(res.reason);
    const d = res.run.detail as GeneratorSizingResult;
    expect(d.fuelSizing.operatingFuelRateScfh).toBeCloseTo(d.totalRunningKw * 10.5, 2);
    expect(d.fuelSizing.fullLoadFuelRateScfh).toBeCloseTo(400 * 10.5, 2);
    expect(d.fuelSizing.totalGasVolumeScf).toBeCloseTo(d.totalRunningKw * 10.5 * 24, 1);
    expect(d.fuelSizing.requiredGrossTankGal).toBeNull();
  });
});

describe("fail-closed input validation", () => {
  it("rejects empty steps, empty loads, and duplicate load IDs", () => {
    expect(runCalc({ ...BASE_INPUT, steps: [] }).ok).toBe(false);
    expect(runCalc({ ...BASE_INPUT, steps: [{ loads: [] }] }).ok).toBe(false);
    const dup = runCalc({
      voltage_v: 480,
      steps: [
        { loads: [{ id: "dup", label: "A", load_kind: "resistive_lighting", running_kw: 10 }] },
        { loads: [{ id: "DUP", label: "B", load_kind: "resistive_lighting", running_kw: 20 }] },
      ],
    });
    expect(dup.ok).toBe(false);
    if (!dup.ok) expect(dup.reason).toContain("Duplicate load id");
  });

  it("rejects out-of-range electrical, environmental, motor, and fuel parameters", () => {
    expect(runCalc({ ...BASE_INPUT, voltage_v: 0 }).ok).toBe(false);
    expect(runCalc({ ...BASE_INPUT, altitude_ft: -100 }).ok).toBe(false);
    expect(runCalc({ ...BASE_INPUT, rated_pf: 0 }).ok).toBe(false);
    expect(runCalc({ ...BASE_INPUT, rated_pf: 1.05 }).ok).toBe(false);
    expect(runCalc({ ...BASE_INPUT, xd_double_prime_pu: 0.05 }).ok).toBe(false);
    expect(runCalc({ ...BASE_INPUT, xd_double_prime_pu: 0.45 }).ok).toBe(false);
    expect(runCalc({ ...BASE_INPUT, max_voltage_dip_pct: 0 }).ok).toBe(false);
    expect(runCalc({ ...BASE_INPUT, max_voltage_dip_pct: 55 }).ok).toBe(false);
    expect(runCalc({ ...BASE_INPUT, selected_gen_kw: undefined, selected_gen_skva: 500 }).ok).toBe(false);
    expect(runCalc({ ...BASE_INPUT, selected_tank_gal: 500 }).ok).toBe(false);
    expect(runCalc({ ...BASE_INPUT, fuel: "natural_gas", runtime_hours: 24, selected_tank_gal: 500 }).ok).toBe(false);
    expect(
      runCalc({
        voltage_v: 480,
        steps: [{ loads: [{ id: "m1", label: "Motor", load_kind: "motor" }] }],
      }).ok,
    ).toBe(false);
    expect(
      runCalc({
        voltage_v: 480,
        steps: [{ loads: [{ id: "m1", label: "Motor", load_kind: "motor", hp: 50, nema_code_letter: "I" }] }],
      }).ok,
    ).toBe(false);
    expect(
      runCalc({
        voltage_v: 480,
        steps: [{ loads: [{ id: "m1", label: "Motor", load_kind: "motor", hp: 50, starting_method: "magic" }] }],
      }).ok,
    ).toBe(false);
  });
});

describe("live calculation sheet block (CALC_SHEET_POINT)", () => {
  it("is registered at CALC_SHEET_POINT, chunks long steps_json cleanly, and renders without pipe characters", () => {
    const tpl = calcSheetTemplate(GENERATOR_SIZING_SHEET_ID);
    expect(tpl).not.toBeNull();
    expect(tpl?.discipline).toBe("electrical");

    const options = generatorSizingSheetOptions(BASE_INPUT, "GEN-1");
    expect(JSON.stringify(BASE_INPUT.steps).length).toBeGreaterThan(CALC_OPTION_LENGTH);
    expect(options.steps_json).toBeUndefined();
    expect(typeof options.steps_json_0).toBe("string");

    const parsedBack = generatorSizingInputsFromOptions(options);
    expect("refused" in parsedBack).toBe(false);

    const spec = generatorSizingSheetSpec({ options });
    expect("refused" in spec).toBe(false);
    if ("refused" in spec) throw new Error(spec.refused);
    expect(spec.title).toContain("GEN-1");
    expect(spec.sections).toHaveLength(3);

    // Ensure no pipe characters in any table cell (PDF/SVG print safety).
    for (const sec of spec.sections ?? []) {
      for (const h of sec.headers) expect(h).not.toContain("|");
      for (const row of sec.rows) {
        for (const cell of row) expect(cell).not.toContain("|");
      }
    }

    // Evaluate and render through the kernel calc-sheet engine.
    const ev = evaluateCalcSheet({ elements: {} }, spec, { tables: { table: () => null }, limits: {} });
    expect("refused" in ev).toBe(false);
    if ("refused" in ev) throw new Error(ev.refused);
    const rendered = renderCalcSheet(spec, ev);
    expect(rendered.text).toContain("STANDBY & EMERGENCY GENERATOR SIZING");
    expect(rendered.text).toContain("PASS");

    // Verify numeric parity with CALC_POINT.
    const calcRes = runCalc(BASE_INPUT as unknown as Record<string, unknown>);
    if (!calcRes.ok) throw new Error(calcRes.reason);
    const detail = calcRes.run.detail as GeneratorSizingResult;
    expect(ev.values.required_kw_out).toBeCloseTo(detail.requiredNameplateKw, 4);
  });

  it("refuses unknown options or conflicting steps_json pieces", () => {
    const badKey = generatorSizingInputsFromOptions({ steps_json: "[]", bogus: 1 });
    expect("refused" in badKey).toBe(true);
    const conflict = generatorSizingInputsFromOptions({ steps_json: "[]", steps_json_0: "[]" });
    expect("refused" in conflict).toBe(true);
  });
});
