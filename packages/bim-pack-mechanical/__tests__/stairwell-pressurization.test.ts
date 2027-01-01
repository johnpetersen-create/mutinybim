/**
 * @jest-environment node
 *
 * Comprehensive unit tests for `mech.stairwell_pressurization_nfpa92`
 * (NFPA 92-2024 / IBC 2021 §909.20 / ASHRAE Handbook of Smoke Control
 * Engineering) and its live calculation sheet block (`CALC_SHEET_POINT`).
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { builtinCalcRegistry, canonicalJson, runReferenceCase } from "@permitzip/bim-calc";
import { DEFAULT_SETTINGS, type ModelState } from "@permitzip/bim-kernel";
import { calcSheetTemplate, evaluateCalcSheet, renderCalcSheet } from "@permitzip/bim-kernel/calc-sheets";
import {
  ASHRAE_STACK_EFFECT_COEFF,
  NFPA92_DOOR_FORCE_K,
  NFPA92_MAX_DP_CAP_INWC,
  NFPA92_MIN_DP_SPRINKLERED_INWC,
  NFPA92_MIN_DP_UNSPRINKLERED_INWC,
  NFPA92_ORIFICE_COEFF_IP,
  STAIRWELL_PRESSURIZATION_CALC_ID,
  STAIRWELL_PRESSURIZATION_REFERENCES,
  STAIRWELL_PRESSURIZATION_SHEET_ID,
  STAIRWELL_PRESSURIZATION_VERSION,
  WALL_LEAKAGE_RATIOS,
  stairwellPressurizationInputsFromOptions,
  stairwellPressurizationSheetOptions,
  type StairwellPressurizationResult,
} from "../src";

installFirstPartyAddOns();
const registry = builtinCalcRegistry();

const EMPTY_MODEL: ModelState = {
  modelId: "test-stairwell-pressurization",
  revision: 0 as ModelState["revision"],
  elements: {},
  connections: [],
  settings: DEFAULT_SETTINGS,
};

function valMap(values: readonly { readonly key: string; readonly value: unknown }[]): Record<string, unknown> {
  return Object.fromEntries(values.map((v) => [v.key, v.value]));
}

describe("mech.stairwell_pressurization_nfpa92", () => {
  it("is registered in builtinCalcRegistry at version 1.0.0 with 4 traced reference cases", () => {
    const reg = registry.get(STAIRWELL_PRESSURIZATION_CALC_ID);
    expect(reg).toBeDefined();
    expect(reg?.info.version).toBe(STAIRWELL_PRESSURIZATION_VERSION);
    expect(reg?.info.domain).toBe("mechanical");
    expect(reg?.info.needsModel).toBe(false);
    expect(reg?.references?.length).toBe(4);
    expect(STAIRWELL_PRESSURIZATION_REFERENCES.filter((r) => r.edge).length).toBeGreaterThanOrEqual(1);
  });

  it.each(STAIRWELL_PRESSURIZATION_REFERENCES.map((c) => [c.label, c] as const))(
    "reference case passes: %s",
    (_label, reference) => {
      const result = runReferenceCase(registry, reference);
      if (!result.ok) throw new Error(result.reason);
      expect(result.mismatches).toEqual([]);
    },
  );

  it("verifies NFPA 92 Eq. 4.4.2.2 door opening force and 0.35 in. w.g. advisory cap", () => {
    // Low closer force (5 lbf) and higher max door force (35 lbf) -> Eq. 4.4.2.2 exceeds 0.35 cap
    const r = registry.run({
      calc: STAIRWELL_PRESSURIZATION_CALC_ID,
      inputs: {
        stories: 4,
        door_closer_force_lbf: 5,
        max_door_force_lbf: 35,
        door_width_in: 36,
        door_height_in: 84,
        door_handle_setback_in: 3,
      },
    });
    if (!r.ok) throw new Error(r.reason);
    const v = valMap(r.run.values);
    const expectedDoorDp = (2 * (35 - 5) * (3 - 0.25)) / (NFPA92_DOOR_FORCE_K * 3 * 21);
    expect(v.max_allowable_dp_door_inwc as number).toBeCloseTo(expectedDoorDp, 4);
    expect(expectedDoorDp).toBeGreaterThan(NFPA92_MAX_DP_CAP_INWC);
    expect(v.max_allowable_dp_inwc).toBe(NFPA92_MAX_DP_CAP_INWC);
    expect(r.run.issues.some((i) => i.severity === "info" && i.message.includes("0.35"))).toBe(true);
    const detail = r.run.detail as StairwellPressurizationResult;
    expect(detail.pressures.maxDpGovernedBy).toBe("nfpa92_cap");
  });

  it("switches 20-story winter high-rise from FAIL (single injection) to PASS (multiple injection)", () => {
    const base = {
      stories: 20,
      floor_to_floor_ft: 12,
      sprinklered: true,
      outdoor_temp_f: 0,
      indoor_temp_f: 70,
      open_doors_count: 1,
    };
    const single = registry.run({ calc: STAIRWELL_PRESSURIZATION_CALC_ID, inputs: { ...base, multiple_injection: false } });
    const multi = registry.run({ calc: STAIRWELL_PRESSURIZATION_CALC_ID, inputs: { ...base, multiple_injection: true } });
    if (!single.ok || !multi.ok) throw new Error("Expected both runs to succeed");

    const vs = valMap(single.run.values);
    const vm = valMap(multi.run.values);

    expect(vs.status).toBe("fail");
    expect(vs.relief_damper_or_multi_injection_required).toBe(true);
    expect(vs.multi_injection_advisory).toBe(true);
    expect(vs.relief_damper_area_sf as number).toBeGreaterThan(3);
    expect(vs.actual_door_force_lbf as number).toBeGreaterThan(30);

    expect(vm.status).toBe("pass");
    expect(vm.injection_zones).toBe(7); // ceil(20 / 3)
    expect(vm.relief_damper_or_multi_injection_required).toBe(false);
    expect(vm.multi_injection_advisory).toBe(false);
    expect(vm.relief_damper_area_sf).toBe(0);
    expect(vm.actual_door_force_lbf as number).toBeLessThan(30);
    expect(multi.run.issues.filter((i) => i.severity === "error")).toEqual([]);
  });

  it("separates NFPA barrier defaults from the sprinklered IBC stair alternative", () => {
    const check = (more: Record<string, unknown>) => registry.run({ calc: STAIRWELL_PRESSURIZATION_CALC_ID, inputs: {
      stories: 4, outdoor_temp_f: 70, indoor_temp_f: 70, pressure_basis: "ibc_stair", ...more,
    } });
    const low = check({ target_min_dp_inwc: 0.05 });
    const design = check({});
    if (!low.ok || !design.ok) throw Error("Expected both pressure comparisons");
    expect(valMap(low.run.values).status).toBe("fail");
    expect(valMap(design.run.values).peak_dp_inwc).toBe(0.1);
    expect(check({ sprinklered: false }).ok).toBe(false);
    expect(check({ open_doors_count: 5, stair_doors_per_floor: 1 }).ok).toBe(false);
  });

  it("bounds floor pressures and both gradients for uneven injection zones", () => {
    for (const outdoor_temp_f of [0, 110]) {
      const result = registry.run({ calc: STAIRWELL_PRESSURIZATION_CALC_ID, inputs: {
        stories: 20, floor_to_floor_ft: 12, multiple_injection: true, indoor_temp_f: 70, outdoor_temp_f,
      } });
      if (!result.ok) throw Error(result.reason);
      const { floors, pressures } = result.run.detail as StairwellPressurizationResult;
      for (const floor of floors) {
        expect(floor.dpInWc).toBeGreaterThanOrEqual(pressures.minDesignDpInWc);
        expect(floor.dpInWc).toBeLessThanOrEqual(pressures.peakDpInWc);
        expect(Number.isFinite(floor.closedLeakageCfm)).toBe(true);
      }
    }
  });

  it("supports wall_leakage_class presets (tight, average, loose) and refuses conflicting ratio", () => {
    const tight = registry.run({
      calc: STAIRWELL_PRESSURIZATION_CALC_ID,
      inputs: { stories: 6, wall_leakage_class: "tight" },
    });
    const loose = registry.run({
      calc: STAIRWELL_PRESSURIZATION_CALC_ID,
      inputs: { stories: 6, wall_leakage_class: "loose" },
    });
    if (!tight.ok || !loose.ok) throw new Error("Preset runs failed");

    const vt = valMap(tight.run.values);
    const vl = valMap(loose.run.values);
    expect(vt.wall_leakage_area_per_floor_sf as number).toBeCloseTo(44 * 12 * WALL_LEAKAGE_RATIOS.tight, 4);
    expect(vl.wall_leakage_area_per_floor_sf as number).toBeCloseTo(44 * 12 * WALL_LEAKAGE_RATIOS.loose, 4);
    expect(vl.required_supply_cfm as number).toBeGreaterThan(vt.required_supply_cfm as number);

    const conflict = registry.run({
      calc: STAIRWELL_PRESSURIZATION_CALC_ID,
      inputs: { stories: 6, wall_leakage_class: "tight", wall_leakage_ratio: 0.0012 },
    });
    expect(conflict.ok).toBe(false);
    if (!conflict.ok) expect(conflict.reason).toMatch(/Conflicting wall_leakage_class/);
  });

  it("handles neutral climate (T_out = T_in) and closed-door-only mode (open_doors_count = 0)", () => {
    const r = registry.run({
      calc: STAIRWELL_PRESSURIZATION_CALC_ID,
      inputs: {
        stories: 5,
        outdoor_temp_f: 70,
        indoor_temp_f: 70,
        open_doors_count: 0,
      },
    });
    if (!r.ok) throw new Error(r.reason);
    const v = valMap(r.run.values);
    expect(v.status).toBe("pass");
    expect(v.stack_dp_inwc).toBe(0);
    expect(v.peak_dp_inwc).toBe(NFPA92_MIN_DP_SPRINKLERED_INWC);
    expect(v.open_door_airflow_cfm).toBe(0);
    expect(v.open_door_velocity_fpm).toBeNull();
    const detail = r.run.detail as StairwellPressurizationResult;
    expect(detail.climate.stackDirection).toBe("neutral");
    const expectedClosed = 5 * NFPA92_ORIFICE_COEFF_IP * detail.geometry.totalClosedLeakageAreaPerFloorSf * Math.sqrt(0.05);
    expect(v.closed_door_leakage_cfm as number).toBeCloseTo(expectedClosed, 0);
  });

  it("flags an error when target_min_dp_inwc is below NFPA 92 Table 4.4.2.1.1 code minimum", () => {
    const r = registry.run({
      calc: STAIRWELL_PRESSURIZATION_CALC_ID,
      inputs: {
        stories: 5,
        sprinklered: false,
        target_min_dp_inwc: 0.05, // below 0.10 unsprinklered min
      },
    });
    if (!r.ok) throw new Error(r.reason);
    const v = valMap(r.run.values);
    expect(v.status).toBe("fail");
    expect(r.run.issues.some((i) => i.severity === "error" && i.message.includes(NFPA92_MIN_DP_UNSPRINKLERED_INWC.toFixed(2)))).toBe(true);
  });

  it("refuses out-of-range and physically invalid inputs with clear errors", () => {
    expect(registry.run({ calc: STAIRWELL_PRESSURIZATION_CALC_ID, inputs: { stories: 1 } }).ok).toBe(false);
    expect(registry.run({ calc: STAIRWELL_PRESSURIZATION_CALC_ID, inputs: { stories: 81 } }).ok).toBe(false);
    expect(registry.run({ calc: STAIRWELL_PRESSURIZATION_CALC_ID, inputs: { stories: 5, door_closer_force_lbf: 20, max_door_force_lbf: 18 } }).ok).toBe(false);
    expect(registry.run({ calc: STAIRWELL_PRESSURIZATION_CALC_ID, inputs: { stories: 5, extra_field: 1 } }).ok).toBe(false);
  });

  it("is deterministic across input key order and matches ASHRAE stack constant", () => {
    const a = registry.run({
      calc: STAIRWELL_PRESSURIZATION_CALC_ID,
      inputs: { stories: 10, outdoor_temp_f: 10, indoor_temp_f: 70, sprinklered: true },
    });
    const b = registry.run({
      calc: STAIRWELL_PRESSURIZATION_CALC_ID,
      inputs: { sprinklered: true, indoor_temp_f: 70, outdoor_temp_f: 10, stories: 10 },
    });
    if (!a.ok || !b.ok) throw new Error("Expected deterministic runs to succeed");
    expect(canonicalJson(a.run)).toBe(canonicalJson(b.run));
    expect(a.run.runKey).toBe(b.run.runKey);
    const expectedStack = ASHRAE_STACK_EFFECT_COEFF * (1 / (10 + 459.67) - 1 / (70 + 459.67)) * 120;
    expect(valMap(a.run.values).stack_dp_inwc as number).toBeCloseTo(expectedStack, 4);
  });
});

describe("mech.stairwell_pressurization_nfpa92 live calc sheet block", () => {
  it("builds, evaluates, and renders with zero unresolved references and matches solver values", () => {
    const template = calcSheetTemplate(STAIRWELL_PRESSURIZATION_SHEET_ID);
    expect(template).not.toBeNull();
    expect(template?.discipline).toBe("mechanical");

    const options = stairwellPressurizationSheetOptions(
      {
        stair_name: "Stair A",
        stories: 8,
        floor_to_floor_ft: 12,
        sprinklered: true,
        outdoor_temp_f: 15,
        indoor_temp_f: 70,
        open_doors_count: 1,
      },
      "STAIR A",
    );

    const spec = template!.build(EMPTY_MODEL, { options });
    expect("refused" in spec).toBe(false);
    if ("refused" in spec) return;

    const ev = evaluateCalcSheet({ elements: EMPTY_MODEL.elements }, spec, { tables: { table: () => null }, limits: {} });
    expect("refused" in ev).toBe(false);
    if ("refused" in ev) return;

    const rendered = renderCalcSheet(spec, ev);
    expect(rendered.unresolved).toEqual([]);
    expect(ev.values.shaft_height).toBeCloseTo(96, 2);
    expect(ev.values.door_area).toBeCloseTo(21, 2);
    expect(ev.values.max_dp_door).toBeCloseTo(0.3022, 3);
    expect(ev.values.actual_force).toBeCloseTo(24.535, 1);
    expect(ev.values.required_supply).toBeCloseTo(8159.6, 0);
    expect(rendered.text).toContain("STAIR A");
    expect(rendered.text).toContain("PASS");
  });

  it("samples tall-building floor profiles compactly (<= 10 rows) and refuses unknown options", () => {
    const template = calcSheetTemplate(STAIRWELL_PRESSURIZATION_SHEET_ID)!;
    const spec = template.build(EMPTY_MODEL, {
      options: stairwellPressurizationSheetOptions({ stories: 40, outdoor_temp_f: 0, multiple_injection: true }),
    });
    expect("refused" in spec).toBe(false);
    if ("refused" in spec) return;
    const floorSection = spec.sections?.find((s) => s.title.includes("Floor Pressure"));
    expect(floorSection).toBeDefined();
    expect(floorSection!.rows.length).toBeLessThanOrEqual(10);

    const unknown = stairwellPressurizationInputsFromOptions({ stories: 8, bogus_option: 123 });
    expect("refused" in unknown).toBe(true);
    if ("refused" in unknown) expect(unknown.refused).toContain("bogus_option");

    const invalid = template.build(EMPTY_MODEL, { options: { stories: 1 } });
    expect("refused" in invalid).toBe(true);
  });
});
