/**
 * @jest-environment node
 *
 * Unit and contract tests for `plumbing.sump_ejector_pump` (IPC 2021 §712,
 * ASPE Vol. 2, Hydraulic Institute, ASME A17.1) and its live calc sheet block.
 */
import { asRevision, DEFAULT_SETTINGS, renderCalcBlock, type ModelState } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { builtinCalcRegistry } from "@permitzip/bim-calc";
import {
  SUMP_EJECTOR_PUMP_CALC_ID,
  SUMP_EJECTOR_PUMP_EXAMPLE,
  SUMP_EJECTOR_PUMP_REFERENCES,
  SUMP_EJECTOR_PUMP_SHEET_ID,
  SumpEjectorInputError,
  dfuToPeakGpm,
  runSumpEjectorPump,
  selectNemaMotorHp,
  sumpEjectorPumpInputFromOptions,
  sumpEjectorPumpSheetOptions,
  sumpEjectorPumpSheetSpec,
  type SumpEjectorPumpInput,
} from "../src";

installFirstPartyAddOns();

const EMPTY_MODEL: ModelState = {
  modelId: "sump-ejector-unit-test",
  revision: asRevision(0),
  elements: {},
  connections: [],
  settings: DEFAULT_SETTINGS,
};

describe("plumbing.sump_ejector_pump engineering solver", () => {
  it("runs all 4 reference cases cleanly via builtinCalcRegistry", () => {
    const registry = builtinCalcRegistry();
    expect(SUMP_EJECTOR_PUMP_REFERENCES).toHaveLength(4);
    for (const ref of SUMP_EJECTOR_PUMP_REFERENCES) {
      const res = registry.run({ calc: SUMP_EJECTOR_PUMP_CALC_ID, inputs: ref.inputs });
      if (!res.ok) throw new Error(`${ref.label}: ${res.reason}`);
      expect(res.run.issues.filter((i) => i.severity === "error")).toEqual([]);
      const statusVal = res.run.values.find((v) => v.key === "status")?.value;
      expect(statusVal).toBe(ref.expect.status?.value);
    }
  });

  it("handles DFU-to-GPM curve interpolation and linear extrapolation above 5000 DFU", () => {
    expect(dfuToPeakGpm(0)).toEqual({ gpm: 0, extrapolated: false });
    expect(dfuToPeakGpm(60)).toEqual({ gpm: 54, extrapolated: false });
    expect(dfuToPeakGpm(55).gpm).toBeCloseTo(52.5, 4);
    const over = dfuToPeakGpm(6000);
    expect(over.extrapolated).toBe(true);
    expect(over.gpm).toBeGreaterThan(600);
  });

  it("selects standard NEMA motor HP and lowers default starts/hr limit to 6 above 5 HP", () => {
    expect(selectNemaMotorHp(0.4)).toEqual({ hp: 0.5, aboveTable: false });
    expect(selectNemaMotorHp(4.9)).toEqual({ hp: 5, aboveTable: false });
    expect(selectNemaMotorHp(5.1)).toEqual({ hp: 7.5, aboveTable: false });
    expect(selectNemaMotorHp(35)).toEqual({ hp: 35, aboveTable: true });

    const highHead = runSumpEjectorPump({
      service_type: "clear_water_sump",
      inflow_gpm: 150,
      pump_arrangement: "duplex",
      pump_design_gpm: 180,
      discharge_pipe_in: 4,
      discharge_material: "sch40_steel",
      static_lift_ft: 85,
      discharge_length_ft: 120,
      pit_diameter_in: 48,
      inlet_invert_below_rim_ft: 3,
      drawdown_depth_ft: 2.5,
    });
    expect(highHead.detail.power.motorHp).toBeGreaterThan(5);
    expect(highHead.detail.basin.maxStartsPerHour).toBe(6);
  });

  it("combines subsoil area and elevator pit inflow sources and flags velocity > 8 fps", () => {
    const res = runSumpEjectorPump({
      service_type: "clear_water_sump",
      subsoil_area_sf: 10_000, // 20 gpm
      elevator_pit_count: 1, // 50 gpm -> total 70 gpm
      pump_arrangement: "duplex",
      pump_design_gpm: 90,
      discharge_pipe_in: 2, // ID 2.067" -> V = 0.4085 * 90 / 2.067^2 = 8.605 fps > 8.0 fps
      discharge_material: "sch40_pvc",
      static_lift_ft: 15,
      discharge_length_ft: 40,
      pit_diameter_in: 36,
      inlet_invert_below_rim_ft: 2.5,
      drawdown_depth_ft: 2.0,
    });
    expect(res.detail.inflow.subsoilGpm).toBeCloseTo(20, 3);
    expect(res.detail.inflow.elevatorGpm).toBe(50);
    expect(res.detail.inflow.peakInflowGpm).toBeCloseTo(70, 3);
    expect(res.detail.hydraulics.dischargeVelocityFps).toBeGreaterThan(8.0);
    expect(res.detail.status).toBe("FAIL");
    expect(res.detail.checks.find((c) => c.code === "max_velocity")?.status).toBe("FAIL");
  });

  it("enforces IPC §712.3.3.1 3-in discharge for WC sewage ejector unless grinder pump", () => {
    const base: SumpEjectorPumpInput = {
      service_type: "sewage_ejector",
      inflow_gpm: 25,
      pump_arrangement: "duplex",
      pump_design_gpm: 30,
      discharge_pipe_in: 2,
      discharge_material: "sch40_pvc",
      static_lift_ft: 14,
      discharge_length_ft: 40,
      pit_diameter_in: 36,
      inlet_invert_below_rim_ft: 2.5,
      drawdown_depth_ft: 1.5,
    };
    const nonGrinder = runSumpEjectorPump(base);
    expect(nonGrinder.detail.status).toBe("FAIL");
    expect(nonGrinder.detail.checks.find((c) => c.code === "discharge_pipe_min_size")?.status).toBe("FAIL");

    const grinder = runSumpEjectorPump({ ...base, is_grinder_pump: true });
    expect(grinder.detail.status).toBe("PASS");
    expect(grinder.detail.checks.find((c) => c.code === "discharge_pipe_min_size")?.status).toBe("PASS");
  });

  it("flags IPC §712.2 / §712.3.2 missing valves, cover, vent, alarm, undersized pit, and >30 min sewage detention", () => {
    const missingAppurtenances = runSumpEjectorPump({
      ...SUMP_EJECTOR_PUMP_EXAMPLE,
      pit_diameter_in: 16,
      has_check_valve: false,
      has_isolation_valve: false,
      has_gas_tight_cover: false,
      has_dedicated_vent: false,
      has_high_water_alarm: false,
    });
    expect(missingAppurtenances.detail.status).toBe("FAIL");
    expect(missingAppurtenances.detail.checks.find((c) => c.code === "pit_min_dimensions")?.status).toBe("FAIL");
    expect(missingAppurtenances.detail.checks.find((c) => c.code === "discharge_valves")?.status).toBe("FAIL");
    expect(missingAppurtenances.detail.checks.find((c) => c.code === "sewage_cover_and_vent")?.status).toBe("FAIL");
    expect(missingAppurtenances.detail.checks.find((c) => c.code === "high_water_alarm")?.status).toBe("FAIL");

    const longDetention = runSumpEjectorPump({
      ...SUMP_EJECTOR_PUMP_EXAMPLE,
      average_inflow_gpm: 3.0, // 141 gal / 3 gpm = 47 min > 30 min
    });
    expect(longDetention.detail.status).toBe("PASS");
    expect(longDetention.detail.checks.find((c) => c.code === "sewage_detention_advisory")?.status).toBe("WARN");
  });

  it("refuses zero inflow with SumpEjectorInputError", () => {
    expect(() =>
      runSumpEjectorPump({
        service_type: "clear_water_sump",
        discharge_pipe_in: 2,
        static_lift_ft: 10,
        discharge_length_ft: 30,
        inlet_invert_below_rim_ft: 2,
      }),
    ).toThrow(SumpEjectorInputError);
  });
});

describe("plumbing.sump_ejector_pump live calc sheet block", () => {
  it("round-trips options, builds CalcSheetSpec, and renders without unresolved tokens", () => {
    const options = sumpEjectorPumpSheetOptions(SUMP_EJECTOR_PUMP_EXAMPLE, { mark: "SE-1" });
    const decoded = sumpEjectorPumpInputFromOptions(options);
    expect("refused" in decoded).toBe(false);
    if ("refused" in decoded) throw new Error(decoded.refused);
    expect(decoded.mark).toBe("SE-1");
    expect(decoded.input.drainage_fixture_units_dfu).toBe(60);

    const spec = sumpEjectorPumpSheetSpec({ options });
    expect("refused" in spec).toBe(false);
    if ("refused" in spec) throw new Error(spec.refused);
    expect(spec.title).toContain("SE-1");
    expect(spec.title).toContain("(PASS)");

    const rendered = renderCalcBlock(EMPTY_MODEL, { template: SUMP_EJECTOR_PUMP_SHEET_ID, options }, undefined);
    expect(rendered.unresolved).toEqual([]);
    expect(rendered.text).toContain("Section: Pump Hydraulics & Motor Selection");
    expect(rendered.text).toContain("Section: Basin Geometry, Detention & Cycle-Time Analysis");
    expect(rendered.text).toContain("Section: IPC 2021 §712 & ASPE Vol. 2 Compliance Checks");
    // Ensure no table cell contains a pipe delimiter that would truncate rendered sheet columns.
    for (const section of spec.sections ?? []) {
      for (const row of section.rows) {
        for (const cell of row) {
          expect(cell).not.toContain("|");
        }
      }
    }
    expect(rendered.text).toContain("Duplex alt. 50.6 gal");
    expect(rendered.text).toContain("Pump-On 3.50 ft");
    expect(rendered.text).toContain("Avg-inflow detention 10.4 min");
  });

  it("refuses unknown options or missing payload fail-closed", () => {
    expect(sumpEjectorPumpInputFromOptions({ bogus: "1" })).toHaveProperty("refused");
    expect(sumpEjectorPumpInputFromOptions({})).toHaveProperty("refused");
    expect(sumpEjectorPumpInputFromOptions({ se0: "{not-json" })).toHaveProperty("refused");
  });
});
