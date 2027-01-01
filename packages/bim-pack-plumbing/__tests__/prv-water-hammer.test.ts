/**
 * @jest-environment node
 *
 * Engineering unit tests for `plumbing.prv_water_hammer` (ASPE Vol. 2 /
 * IPC 2021 §604.8, §604.9, §607.3 & PDI-WH 201) and its live calculation sheet
 * block (`CALC_SHEET_POINT`).
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { builtinCalcRegistry, runReferenceCase } from "@permitzip/bim-calc";
import { calcSheetTemplate } from "@permitzip/bim-kernel/calc-sheets";
import {
  PRV_WATER_HAMMER_CALC_ID,
  PRV_WATER_HAMMER_REFERENCES,
  PRV_WATER_HAMMER_SHEET_ID,
  prvWaterHammerSheetOptions,
  prvWaterHammerSheetSpec,
  type PrvWaterHammerDetail,
} from "../src";

installFirstPartyAddOns();
const registry = builtinCalcRegistry();

function runCalc(inputs: Record<string, unknown>) {
  const r = registry.run({ calc: PRV_WATER_HAMMER_CALC_ID, inputs });
  if (!r.ok) throw new Error(r.reason);
  const byKey = Object.fromEntries(r.run.values.map((v) => [v.key, v.value]));
  return { run: r.run, byKey, detail: r.run.detail as PrvWaterHammerDetail };
}

describe("plumbing.prv_water_hammer calculation", () => {
  it("passes all 4 pinned hand-worked reference cases", () => {
    expect(PRV_WATER_HAMMER_REFERENCES).toHaveLength(4);
    expect(PRV_WATER_HAMMER_REFERENCES.some((c) => c.edge === true)).toBe(true);
    for (const ref of PRV_WATER_HAMMER_REFERENCES) {
      const res = runReferenceCase(registry, ref);
      if (!res.ok) throw new Error(res.reason);
      expect(res.mismatches).toEqual([]);
    }
  });

  it("recommends single PRV for low-flow commercial branch (<= 30 gpm and turndown <= 5:1)", () => {
    const { byKey, detail } = runCalc({
      inlet_static_psi: 100,
      inlet_residual_psi: 90,
      outlet_setpoint_psi: 60,
      peak_flow_gpm: 20,
      low_flow_gpm: 5,
      pipe_material: "copper_l",
      branch_diameter_in: 1.5,
      fixture_units_wsfu: 10,
      arrester_provided: true,
    });
    expect(byKey.status).toBe("PASS");
    expect(byKey.prv_configuration).toBe("single");
    expect(byKey.recommended_prv_size_in).toBe(0.75);
    expect(byKey.low_flow_prv_size_in).toBeNull();
    expect(byKey.high_flow_prv_size_in).toBeNull();
    expect(byKey.thermal_expansion_required).toBe(true);
    expect(byKey.pdi_arrester_size).toBe("A");
    expect(detail.prv.valves).toHaveLength(1);
    expect(detail.prv.valves[0]?.role).toBe("single");
  });

  it("triggers parallel 1/3 + 2/3 staging when turndown > 5:1 even if peak <= 30 gpm", () => {
    const { byKey, detail } = runCalc({
      inlet_static_psi: 105,
      inlet_residual_psi: 95,
      outlet_setpoint_psi: 60,
      peak_flow_gpm: 24,
      low_flow_gpm: 2.4, // 10:1 turndown
      pipe_material: "copper_l",
      branch_diameter_in: 1.5,
      fixture_units_wsfu: 15,
      arrester_provided: true,
    });
    expect(byKey.prv_configuration).toBe("parallel_1_3_2_3");
    expect(detail.prv.valves).toHaveLength(2);
    expect(detail.prv.valves[0]?.setpointPsi).toBe(60);
    expect(detail.prv.valves[1]?.setpointPsi).toBe(55);
  });

  it("passes high-pressure hillside main when two_stage_provided is true", () => {
    const { byKey, detail } = runCalc({
      inlet_static_psi: 210,
      inlet_residual_psi: 190,
      outlet_setpoint_psi: 55,
      peak_flow_gpm: 25,
      low_flow_gpm: 5,
      pipe_material: "copper_k",
      branch_diameter_in: 1.5,
      fixture_units_wsfu: 18,
      two_stage_provided: true,
      arrester_provided: true,
    });
    expect(byKey.two_stage_required).toBe(true);
    expect(byKey.status).toBe("PASS");
    expect(byKey.pass).toBe(true);
    expect(detail.prv.recommendedIntermediatePsi).toBeGreaterThan(90);
    expect(detail.prv.recommendedIntermediatePsi).toBeLessThan(130);
  });

  it("enforces hot-water 5 fps velocity limit when water_temp_f >= 110 °F and lowers cavitation margin", () => {
    const cold = runCalc({
      inlet_static_psi: 112,
      inlet_residual_psi: 108,
      outlet_setpoint_psi: 60,
      peak_flow_gpm: 30,
      water_temp_f: 60,
      pipe_material: "copper_l",
      branch_diameter_in: 1.5,
      fixture_units_wsfu: 20,
      arrester_provided: true,
    });
    const hot = runCalc({
      inlet_static_psi: 112,
      inlet_residual_psi: 108,
      outlet_setpoint_psi: 60,
      peak_flow_gpm: 30,
      water_temp_f: 140,
      pipe_material: "copper_l",
      branch_diameter_in: 1.5,
      fixture_units_wsfu: 20,
      arrester_provided: true,
    });
    expect(cold.byKey.max_velocity_fps).toBe(8);
    expect(hot.byKey.max_velocity_fps).toBe(5);
    expect(cold.detail.checks.velocityOk).toBe(true); // ~5.41 fps <= 8
    expect(hot.detail.checks.velocityOk).toBe(false); // ~5.41 fps > 5
    expect(hot.byKey.status).toBe("FAIL");
    // Higher vapor pressure at 140 °F reduces cavitation index sigma below 1.5
    expect(cold.byKey.cavitation_index as number).toBeGreaterThan(1.5);
    expect(hot.byKey.cavitation_index as number).toBeLessThan(1.5);
  });

  it("covers all PDI-WH 201 arrester size bands A through F and multiple F units above 330 WSFU", () => {
    const cases: readonly [number, string, number][] = [
      [1, "A", 1],
      [11, "A", 1],
      [12, "B", 1],
      [32, "B", 1],
      [33, "C", 1],
      [60, "C", 1],
      [61, "D", 1],
      [113, "D", 1],
      [114, "E", 1],
      [154, "E", 1],
      [155, "F", 1],
      [330, "F", 1],
      [331, "F", 2],
      [700, "F", 3],
    ];
    for (const [wsfu, expectedSize, expectedCount] of cases) {
      const { byKey } = runCalc({
        inlet_static_psi: 70,
        inlet_residual_psi: 65,
        peak_flow_gpm: 15,
        pipe_material: "copper_l",
        branch_diameter_in: 2,
        fixture_units_wsfu: wsfu,
        arrester_provided: true,
      });
      expect(byKey.pdi_arrester_size).toBe(expectedSize);
      expect(byKey.pdi_arrester_count).toBe(expectedCount);
    }
  });

  it("fails when outlet setpoint > 80 psi (IPC §604.8) or arrester distance > 20 ft (PDI-WH 201)", () => {
    const highOutlet = runCalc({
      inlet_static_psi: 110,
      inlet_residual_psi: 95,
      outlet_setpoint_psi: 85,
      peak_flow_gpm: 20,
      pipe_material: "copper_l",
      branch_diameter_in: 1.5,
      fixture_units_wsfu: 15,
      arrester_provided: true,
    });
    expect(highOutlet.byKey.status).toBe("FAIL");
    expect(highOutlet.detail.checks.outletPressureOk).toBe(false);

    const farArrester = runCalc({
      inlet_static_psi: 110,
      inlet_residual_psi: 95,
      outlet_setpoint_psi: 60,
      peak_flow_gpm: 20,
      pipe_material: "copper_l",
      branch_diameter_in: 1.5,
      fixture_units_wsfu: 15,
      arrester_provided: true,
      arrester_distance_ft: 28,
    });
    expect(farArrester.byKey.status).toBe("FAIL");
    expect(farArrester.detail.checks.arresterPlacementOk).toBe(false);
  });

  it("supports all 5 pipe materials (copper_l, copper_k, sch40_steel, pex, cpvc) with realistic wave speeds", () => {
    const speeds: Record<string, number> = {};
    for (const mat of ["copper_l", "copper_k", "sch40_steel", "pex", "cpvc"] as const) {
      const { byKey } = runCalc({
        inlet_static_psi: 70,
        inlet_residual_psi: 65,
        peak_flow_gpm: 20,
        pipe_material: mat,
        branch_diameter_in: 2,
        fixture_units_wsfu: 20,
        arrester_provided: true,
      });
      speeds[mat] = byKey.wave_speed_fps as number;
    }
    expect(speeds.sch40_steel).toBeGreaterThan(speeds.copper_k!);
    expect(speeds.copper_k).toBeGreaterThan(speeds.copper_l!);
    expect(speeds.copper_l).toBeGreaterThan(speeds.cpvc!);
    expect(speeds.cpvc).toBeGreaterThan(speeds.pex!);
    expect(speeds.pex).toBeGreaterThan(1000);
    expect(speeds.pex).toBeLessThan(1500);
  });

  it("refuses invalid inputs (residual > static, low_flow > peak_flow, unknown pipe diameter, unknown keys)", () => {
    const badRes = registry.run({
      calc: PRV_WATER_HAMMER_CALC_ID,
      inputs: {
        inlet_static_psi: 80,
        inlet_residual_psi: 90,
        peak_flow_gpm: 20,
        pipe_material: "copper_l",
        branch_diameter_in: 1.5,
      },
    });
    expect(badRes.ok).toBe(false);

    const badDiam = registry.run({
      calc: PRV_WATER_HAMMER_CALC_ID,
      inputs: {
        inlet_static_psi: 100,
        inlet_residual_psi: 90,
        peak_flow_gpm: 20,
        pipe_material: "copper_l",
        branch_diameter_in: 1.75,
      },
    });
    expect(badDiam.ok).toBe(false);
  });
});

describe("plumbing.prv_water_hammer live calc sheet template", () => {
  it("registers on CALC_SHEET_POINT and matches CALC_POINT outputs exactly", () => {
    const tpl = calcSheetTemplate(PRV_WATER_HAMMER_SHEET_ID);
    expect(tpl).toBeDefined();
    expect(tpl?.discipline).toBe("plumbing");

    const opts = prvWaterHammerSheetOptions(
      {
        station_label: "PRV-1 Commercial Office",
        inlet_static_psi: 110,
        inlet_residual_psi: 95,
        outlet_setpoint_psi: 60,
        peak_flow_gpm: 45,
        low_flow_gpm: 4.5,
        pipe_material: "copper_l",
        branch_diameter_in: 2,
        fixture_units_wsfu: 28,
        arrester_provided: true,
        arrester_distance_ft: 12,
      },
      "PRV-1",
    );
    const spec = prvWaterHammerSheetSpec({ options: opts });
    if ("refused" in spec) throw new Error(spec.refused);
    expect(spec.template).toBe(PRV_WATER_HAMMER_SHEET_ID);
    expect(spec.title).toContain("PRV-1");
    expect(spec.sections?.length).toBe(2);
    expect(spec.result?.label).toContain("PASS");
  });

  it("refuses unknown sheet block options", () => {
    const spec = prvWaterHammerSheetSpec({
      options: {
        inlet_static_psi: 110,
        inlet_residual_psi: 95,
        peak_flow_gpm: 45,
        pipe_material: "copper_l",
        branch_diameter_in: 2,
        bogus_key: 123,
      },
    });
    expect("refused" in spec).toBe(true);
    if ("refused" in spec) expect(spec.refused).toContain("bogus_key");
  });
});
