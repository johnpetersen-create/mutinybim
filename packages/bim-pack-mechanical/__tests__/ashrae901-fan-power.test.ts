// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * Unit and live-sheet tests for `mech.ashrae901_fan_power` (ANSI/ASHRAE/IES
 * Standard 90.1-2022 §6.5.3.1 Tables 6.5.3.1-1 & 6.5.3.1-2 / IECC 2021
 * §C403.8.1 Tables C403.8.1(1) & C403.8.1(2)).
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { builtinCalcRegistry, runReferenceCase } from "@permitzip/bim-calc";
import { asRevision, DEFAULT_SETTINGS, type ModelState } from "@permitzip/bim-kernel";
import { evaluateCalcSheet, renderCalcSheet } from "@permitzip/bim-kernel/calc-sheets";
import {
  ASHRAE901_FAN_POWER_CALC_ID,
  ASHRAE901_FAN_POWER_REFERENCES,
  ASHRAE901_FAN_POWER_SHEET,
  ashrae901FanPower,
  ashrae901FanPowerInputSchema,
  ashrae901FanPowerInputsFromOptions,
  ashrae901FanPowerSheetOptions,
  ashrae901FanPowerSheetSpec,
  nemaPremiumMotorEfficiency,
  runAshrae901FanPower,
  type Ashrae901FanPowerInput,
} from "../src";

installFirstPartyAddOns();
const registry = builtinCalcRegistry();

const EMPTY_MODEL: ModelState = {
  modelId: "test-fan-power",
  revision: asRevision(0),
  elements: {},
  connections: [],
  settings: DEFAULT_SETTINGS,
};

function solve(input: Ashrae901FanPowerInput) {
  return ashrae901FanPower(ashrae901FanPowerInputSchema.parse(input));
}

describe("mech.ashrae901_fan_power reference cases and registration", () => {
  it("is registered in the builtin calc registry with all 5 hand-worked reference cases passing", () => {
    const entry = registry.get(ASHRAE901_FAN_POWER_CALC_ID);
    expect(entry).toBeDefined();
    expect(entry?.info.version).toBe("1.0.0");
    expect(entry?.info.domain).toBe("mechanical");
    expect(entry?.references?.length).toBe(5);
    for (const ref of ASHRAE901_FAN_POWER_REFERENCES) {
      const res = runReferenceCase(registry, ref);
      expect(res.ok).toBe(true);
      if (res.ok) expect(res.mismatches).toEqual([]);
    }
  });
});

describe("Table 6.5.3.1-1 / Table C403.8.1(1) options and system types", () => {
  it("computes exact base factors for CV and VAV under Option 1 and Option 2", () => {
    const base = { design_supply_cfm: 10_000 };
    expect(solve({ ...base, system_type: "constant_volume", compliance_option: "option1_nameplate_hp" }).allowableHp).toBeCloseTo(11.0, 6);
    expect(solve({ ...base, system_type: "variable_volume", compliance_option: "option1_nameplate_hp" }).allowableHp).toBeCloseTo(15.0, 6);
    expect(solve({ ...base, system_type: "constant_volume", compliance_option: "option2_bhp" }).allowableHp).toBeCloseTo(9.4, 6);
    expect(solve({ ...base, system_type: "variable_volume", compliance_option: "option2_bhp" }).allowableHp).toBeCloseTo(13.0, 6);
  });

  it("ignores pressure drop adjustment A under Option 1 and emits a warning", () => {
    const out = runAshrae901FanPower(
      ashrae901FanPowerInputSchema.parse({
        system_type: "variable_volume",
        compliance_option: "option1_nameplate_hp",
        design_supply_cfm: 10_000,
        pressure_drop_adjustments: [{ kind: "particulate_filtration_merv13_15" }],
        fans: [{ name: "SF-1", role: "supply", airflow_cfm: 10_000, nameplate_hp: 15 }],
      }),
    );
    expect(out.detail.allowableHp).toBeCloseTo(15.0, 6);
    expect(out.detail.appliedAdjustmentABhp).toBe(0);
    expect(out.detail.computedAdjustmentABhp).toBeCloseTo((0.9 * 10_000) / 4131, 6);
    expect(out.detail.passes).toBe(true);
    expect(out.issues.some((i) => i.severity === "warning" && i.message.includes("Option 1"))).toBe(true);
  });

  it("returns NOT_CHECKED with explicit warning when fans are omitted", () => {
    const out = runAshrae901FanPower(
      ashrae901FanPowerInputSchema.parse({
        system_type: "variable_volume",
        compliance_option: "option2_bhp",
        design_supply_cfm: 10_000,
      }),
    );
    expect(out.detail.status).toBe("NOT_CHECKED");
    expect(out.detail.passes).toBeNull();
    expect(out.detail.actualHp).toBeNull();
    expect(out.detail.utilization).toBeNull();
    expect(out.issues.some((i) => i.severity === "warning" && i.message.startsWith("Not checked:"))).toBe(true);
  });

  it("flags small-system exemption when total motor nameplate <= 5 hp", () => {
    const out = runAshrae901FanPower(
      ashrae901FanPowerInputSchema.parse({
        system_type: "constant_volume",
        compliance_option: "option2_bhp",
        design_supply_cfm: 4_000,
        fans: [{ name: "SF-1", role: "supply", airflow_cfm: 4_000, bhp: 3.5, nameplate_hp: 5 }],
      }),
    );
    expect(out.detail.smallSystemExempt).toBe(true);
    expect(out.issues.some((i) => i.severity === "info" && i.message.includes("<= 5 hp"))).toBe(true);
  });
});

describe("Table 6.5.3.1-2 / Table C403.8.1(2) pressure drop adjustments", () => {
  it("evaluates every credit and deduction kind accurately", () => {
    const cfm = 4131; // Makes A_i numerically equal to effectivePdInWg!
    const res = solve({
      system_type: "variable_volume",
      compliance_option: "option2_bhp",
      design_supply_cfm: cfm,
      pressure_drop_adjustments: [
        { kind: "fully_ducted_return_or_exhaust" }, // +0.50
        { kind: "fully_ducted_return_or_exhaust", laboratory_high_plume: true }, // +2.15
        { kind: "return_exhaust_airflow_control" }, // +0.50
        { kind: "exhaust_filters_scrubbers_particulate", pressure_drop_inwg: 1.25 }, // +1.25
        { kind: "particulate_filtration_merv9_12" }, // +0.50
        { kind: "particulate_filtration_merv13_15" }, // +0.90
        { kind: "particulate_filtration_merv16_hepa", clean_filter_pd_inwg: 0.75 }, // 2 * 0.75 = +1.50
        { kind: "carbon_gas_phase_filtration", clean_filter_pd_inwg: 0.4 }, // +0.40
        { kind: "biosafety_cabinet_or_fume_hood", pressure_drop_inwg: 1.1 }, // +1.10
        { kind: "energy_recovery_device", erv_effectiveness: 0.75, airstreams: 1 }, // 2.2*0.75 - 0.5 = +1.15
        { kind: "energy_recovery_device", erv_effectiveness: 0.2, airstreams: 2 }, // 2.2*0.2 - 0.5 = -0.06 -> clamped 0.00
        { kind: "coil_runaround_loop", airstreams: 2 }, // 0.60 * 2 = +1.20
        { kind: "evaporative_humidifier_cooler", pressure_drop_inwg: 0.35 }, // +0.35
        { kind: "sound_attenuation_section" }, // +0.15
        { kind: "deduction_systems_without_central_heating" }, // -0.30
        { kind: "deduction_systems_without_central_cooling" }, // -0.60
        { kind: "deduction_systems_with_electric_resistance_heat" }, // -0.20
      ],
    });

    const expectedPds = [0.5, 2.15, 0.5, 1.25, 0.5, 0.9, 1.5, 0.4, 1.1, 1.15, 0, 1.2, 0.35, 0.15, -0.3, -0.6, -0.2];
    expect(res.adjustments.map((a) => Number(a.adjustmentBhp.toFixed(6)))).toEqual(expectedPds);
    expect(res.positiveCreditBhp).toBeCloseTo(11.65, 6);
    expect(res.deductionBhp).toBeCloseTo(-1.1, 6);
    expect(res.appliedAdjustmentABhp).toBeCloseTo(10.55, 6);
    expect(res.allowableHp).toBeCloseTo(4131 * 0.0013 + 10.55, 6);
  });
});

describe("NEMA MG 1 motor efficiencies, drive & VFD defaults, and validation", () => {
  it("looks up NEMA Premium efficiencies across fractional, standard, and large motors", () => {
    expect(nemaPremiumMotorEfficiency(0.5)).toEqual({ standardHp: 0.5, efficiency: 0.8, fractional: true });
    expect(nemaPremiumMotorEfficiency(1)).toEqual({ standardHp: 1, efficiency: 0.855, fractional: false });
    expect(nemaPremiumMotorEfficiency(12)).toEqual({ standardHp: 15, efficiency: 0.924, fractional: false });
    expect(nemaPremiumMotorEfficiency(25)).toEqual({ standardHp: 25, efficiency: 0.936, fractional: false });
    expect(nemaPremiumMotorEfficiency(300)).toEqual({ standardHp: 250, efficiency: 0.962, fractional: false });
  });

  it("applies default direct/belt drive efficiency and VFD rules per system type", () => {
    const res = solve({
      system_type: "variable_volume",
      compliance_option: "option2_bhp",
      design_supply_cfm: 10_000,
      fans: [
        { name: "DirectVfd", role: "supply", airflow_cfm: 10_000, total_static_pressure_inwg: 3.0, fan_total_efficiency: 0.7 },
        { name: "BeltNoVfd", role: "relief", airflow_cfm: 5_000, total_static_pressure_inwg: 1.0, fan_total_efficiency: 0.65, drive_type: "belt", has_vfd: false },
      ],
    });
    expect(res.fans[0]!.driveEfficiency).toBe(0.97);
    expect(res.fans[0]!.hasVfd).toBe(true);
    expect(res.fans[0]!.vfdEfficiency).toBe(0.97);
    expect(res.fans[1]!.driveEfficiency).toBe(0.95);
    expect(res.fans[1]!.hasVfd).toBe(false);
    expect(res.fans[1]!.vfdEfficiency).toBe(1.0);
  });

  it("rejects invalid inputs cleanly via Zod schema", () => {
    // Missing nameplate_hp under Option 1
    expect(
      ashrae901FanPowerInputSchema.safeParse({
        system_type: "constant_volume",
        compliance_option: "option1_nameplate_hp",
        design_supply_cfm: 10_000,
        fans: [{ name: "SF-1", role: "supply", airflow_cfm: 10_000, bhp: 8 }],
      }).success,
    ).toBe(false);

    // Missing bhp/SP under Option 2
    expect(
      ashrae901FanPowerInputSchema.safeParse({
        system_type: "variable_volume",
        compliance_option: "option2_bhp",
        design_supply_cfm: 10_000,
        fans: [{ name: "SF-1", role: "supply", airflow_cfm: 10_000, nameplate_hp: 15 }],
      }).success,
    ).toBe(false);

    // SP given without fan_total_efficiency
    expect(
      ashrae901FanPowerInputSchema.safeParse({
        system_type: "variable_volume",
        compliance_option: "option2_bhp",
        design_supply_cfm: 10_000,
        fans: [{ name: "SF-1", role: "supply", airflow_cfm: 10_000, total_static_pressure_inwg: 4.0 }],
      }).success,
    ).toBe(false);

    // Duplicate fan names
    expect(
      ashrae901FanPowerInputSchema.safeParse({
        system_type: "constant_volume",
        compliance_option: "option1_nameplate_hp",
        design_supply_cfm: 10_000,
        fans: [
          { name: "SF-1", role: "supply", airflow_cfm: 5_000, nameplate_hp: 5 },
          { name: "sf-1", role: "return", airflow_cfm: 5_000, nameplate_hp: 3 },
        ],
      }).success,
    ).toBe(false);

    // Fixed credit given explicit pressure_drop_inwg
    expect(
      ashrae901FanPowerInputSchema.safeParse({
        system_type: "variable_volume",
        compliance_option: "option2_bhp",
        design_supply_cfm: 10_000,
        pressure_drop_adjustments: [{ kind: "particulate_filtration_merv13_15", pressure_drop_inwg: 0.9 }],
      }).success,
    ).toBe(false);

    // ERV missing erv_effectiveness
    expect(
      ashrae901FanPowerInputSchema.safeParse({
        system_type: "variable_volume",
        compliance_option: "option2_bhp",
        design_supply_cfm: 10_000,
        pressure_drop_adjustments: [{ kind: "energy_recovery_device" }],
      }).success,
    ).toBe(false);
  });
});

describe("CALC_SHEET_POINT live block (ashrae901FanPowerSheetSpec)", () => {
  it("evaluates and renders identically to the calc solver and sanitizes pipe delimiters", () => {
    const inputs: Ashrae901FanPowerInput = {
      system_name: "AHU-1 | East Wing",
      standard: "ashrae_90_1_2022",
      system_type: "variable_volume",
      compliance_option: "option2_bhp",
      design_supply_cfm: 20_000,
      pressure_drop_adjustments: [
        { kind: "fully_ducted_return_or_exhaust", cfm_d: 18_000, label: "Return | Fully Ducted" },
        { kind: "particulate_filtration_merv13_15" },
        { kind: "energy_recovery_device", erv_effectiveness: 0.7, airstreams: 2, cfm_d: 6_000 },
      ],
      fans: [
        {
          name: "SF-1 | Supply",
          role: "supply",
          airflow_cfm: 20_000,
          total_static_pressure_inwg: 4.5,
          fan_total_efficiency: 0.72,
          drive_type: "direct",
          nameplate_hp: 25,
          motor_efficiency: 0.936,
          has_vfd: true,
          vfd_efficiency: 0.97,
        },
        {
          name: "RF-1 | Return",
          role: "return",
          airflow_cfm: 18_000,
          total_static_pressure_inwg: 1.8,
          fan_total_efficiency: 0.68,
          drive_type: "belt",
          nameplate_hp: 10,
          motor_efficiency: 0.917,
          has_vfd: true,
          vfd_efficiency: 0.97,
        },
      ],
    };

    const options = ashrae901FanPowerSheetOptions(inputs, "AHU-1 | VAV");
    // Verify long fans array automatically chunked into fans_json_0, fans_json_1...
    expect(options.fans_json_0).toBeDefined();

    const spec = ASHRAE901_FAN_POWER_SHEET.build(EMPTY_MODEL, { options });
    expect("refused" in spec).toBe(false);
    if ("refused" in spec) return;

    expect(spec.title).not.toContain("|");
    for (const sec of spec.sections ?? []) {
      for (const row of sec.rows) {
        for (const c of row) expect(c).not.toContain("|");
      }
    }

    const evalCtx = { tables: { table: () => null }, limits: {} };
    const evaluation = evaluateCalcSheet(EMPTY_MODEL, spec, evalCtx);
    expect("refused" in evaluation).toBe(false);
    if ("refused" in evaluation) return;
    expect(evaluation.missing).toEqual([]);
    expect(evaluation.values.base_allowable_hp).toBeCloseTo(26.0, 4);
    expect(evaluation.values.allowable_hp).toBeCloseTo(35.557, 3);
    expect(evaluation.values.margin_hp).toBeCloseTo(7.3914, 3);
    expect(evaluation.values.utilization_pct).toBeCloseTo(79.2126, 2);

    const rendered = renderCalcSheet(spec, evaluation).text;
    expect(rendered).toContain("FAN SYSTEM POWER LIMITATION");
    expect(rendered).toContain("Pressure drop adjustments");
    expect(rendered).toContain("Fan system power schedule");
    expect(rendered).toContain("PASS");
  });

  it("refuses unknown options and conflicting JSON / piece keys", () => {
    const unknown = ashrae901FanPowerInputsFromOptions({
      system_type: "constant_volume",
      compliance_option: "option1_nameplate_hp",
      design_supply_cfm: 10_000,
      bogus_option: 123,
    });
    expect("refused" in unknown && unknown.refused).toContain("bogus_option");

    const conflict = ashrae901FanPowerSheetSpec({
      options: {
        system_type: "constant_volume",
        compliance_option: "option1_nameplate_hp",
        design_supply_cfm: 10_000,
        fans_json: "[]",
        fans_json_0: "[]",
      },
    });
    expect("refused" in conflict && conflict.refused).toContain("not both");
  });
});
