/**
 * @jest-environment node
 *
 * Ten States Standards Ch. 40 & WEF MOP FD-4 sanitary sewer lift station wet
 * well and force main sizing (`civil.sanitary_lift_station`), including live
 * `CALC_SHEET_POINT` block conformance and input validation refusals.
 */
import { PackSet, runPackCalc, withPackSet } from "@permitzip/bim-pack";
import { DEFAULT_SETTINGS, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { calcSheetRowProblems, calcSheetTemplates } from "@permitzip/bim-kernel/calc-sheets";
import {
  CIVIL_PACK,
  SANITARY_LIFT_STATION_CALC_ID,
  SANITARY_LIFT_STATION_EXAMPLE,
  SANITARY_LIFT_STATION_SHEET,
  SANITARY_LIFT_STATION_SHEET_ID,
  resolveForceMainIdIn,
  runSanitaryLiftStation,
  sanitaryLiftStationInput,
  sanitaryLiftStationInputsFromOptions,
  sanitaryLiftStationSheetOptions,
  sanitaryLiftStationSheetSpec,
  selectNemaMotorHp,
} from "../src";

const CIVIL_SET = PackSet.create([CIVIL_PACK]);

const EMPTY_MODEL: ModelState = {
  modelId: "lift-station-test",
  revision: 1 as Revision,
  elements: {},
  connections: [],
  settings: DEFAULT_SETTINGS,
};

describe("civil.sanitary_lift_station physics and Ten States / WEF MOP FD-4 checks", () => {
  it("sizes standard municipal duplex lift station with dual-C TDH, wet well cycle/retention, elevations, and buoyancy PASS", () => {
    const res = runPackCalc(CIVIL_SET, {
      calc: SANITARY_LIFT_STATION_CALC_ID,
      inputs: SANITARY_LIFT_STATION_EXAMPLE,
    });
    if (!res.ok) throw new Error(res.reason);
    const d = runSanitaryLiftStation(sanitaryLiftStationInput.parse(SANITARY_LIFT_STATION_EXAMPLE)).detail;

    expect(d.status).toBe("PASS");
    expect(d.failedChecks).toEqual([]);
    expect(d.redundancyOk).toBe(true);
    expect(d.firmCapacityGpm).toBeCloseTo(300, 3);
    expect(d.pipeIdIn).toBeCloseTo(6.134, 3);
    expect(d.velocitySingleFps).toBeCloseTo(3.257, 2);
    expect(d.velocityPeakFps).toBeCloseTo(3.257, 2);
    expect(d.scouringVelocityOk).toBe(true);
    expect(d.maxVelocityOk).toBe(true);
    expect(d.forceMainSepticityRisk).toBe(false);
    expect(d.staticLiftFt).toBeCloseTo(30, 3);
    expect(d.frictionLossAgedFt).toBeCloseTo(9.96, 2);
    expect(d.frictionLossNewFt).toBeCloseTo(8.59, 2);
    expect(d.tdhAgedFt).toBeGreaterThan(d.tdhNewFt);
    expect(d.tdhAgedFt).toBeCloseTo(40.7, 2);
    expect(d.selectedMotorHp).toBe(7.5);
    expect(d.governingMinCycleMin).toBe(10);
    expect(d.actualMinCycleMin).toBeCloseTo(12.53, 1);
    expect(d.retentionTimeMin).toBeCloseTo(9.4, 1);
    expect(d.highWaterAlarmElevFt).toBeCloseTo(86.5, 2);
    expect(d.influentFreeboardFt).toBeCloseTo(1.0, 2);
    expect(d.buoyancyEvaluated).toBe(true);
    expect(d.flotationFs).toBeCloseTo(1.449, 2);
    expect(d.flotationOk).toBe(true);
    expect(d.requiredBallastKips).toBe(0);
    expect(d.requiredSubmergedConcreteCy).toBe(0);
  });

  it("supports average_daily_flow_gpd with Harmon peaking (population), default PF=3.0, explicit PF, and I/I allowance", () => {
    const base = {
      force_main_length_ft: 800,
      force_main_diameter_in: 6,
      wet_well_diameter_ft: 8,
      bottom_elev_ft: 80,
      influent_invert_elev_ft: 90,
      discharge_invert_ft: 110,
    };

    const withPop = runSanitaryLiftStation(
      sanitaryLiftStationInput.parse({ ...base, average_daily_flow_gpd: 144000, population: 4000, ii_allowance_gpm: 50 }),
    ).detail;
    // Q_avg = 100 gpm; Harmon(4,000) = 1 + 14/(4 + 2) = 3.3333; peak = 333.33 + 50 = 383.33 gpm
    expect(withPop.averageFlowGpm).toBeCloseTo(100, 3);
    expect(withPop.peakingFactor).toBeCloseTo(3.3333, 3);
    expect(withPop.designPeakGpm).toBeCloseTo(383.333, 2);

    const defaultPf = runSanitaryLiftStation(
      sanitaryLiftStationInput.parse({ ...base, average_daily_flow_gpd: 144000 }),
    ).detail;
    expect(defaultPf.peakingFactor).toBe(3.0);
    expect(defaultPf.designPeakGpm).toBeCloseTo(300, 3);

    const explicitPf = runSanitaryLiftStation(
      sanitaryLiftStationInput.parse({ ...base, average_daily_flow_gpd: 144000, peaking_factor: 2.5 }),
    ).detail;
    expect(explicitPf.peakingFactor).toBe(2.5);
    expect(explicitPf.designPeakGpm).toBeCloseTo(250, 3);
  });

  it("handles triplex_50_50_50 firm capacity and flags simplex as failing Ten States §42.31 redundancy", () => {
    const triplex = runSanitaryLiftStation(
      sanitaryLiftStationInput.parse({
        peak_flow_gpm: 600,
        average_flow_gpm: 200,
        pump_configuration: "triplex_50_50_50",
        force_main_length_ft: 1000,
        force_main_diameter_in: 6,
        pipe_material: "dip_class52",
        wet_well_area_ft2: 80,
        bottom_elev_ft: 80,
        influent_invert_elev_ft: 90,
        discharge_invert_ft: 115,
      }),
    ).detail;
    expect(triplex.totalPumpCount).toBe(3);
    expect(triplex.dutyPumpCount).toBe(2);
    expect(triplex.standbyPumpCount).toBe(1);
    expect(triplex.singlePumpCapacityGpm).toBeCloseTo(300, 3);
    expect(triplex.firmCapacityGpm).toBeCloseTo(600, 3);
    expect(triplex.redundancyOk).toBe(true);
    expect(triplex.velocitySingleFps).toBeCloseTo(3.23, 2);
    expect(triplex.velocityPeakFps).toBeCloseTo(6.46, 2);
    expect(triplex.status).toBe("PASS");

    const simplex = runSanitaryLiftStation(
      sanitaryLiftStationInput.parse({
        ...SANITARY_LIFT_STATION_EXAMPLE,
        pump_configuration: "simplex",
      }),
    ).detail;
    expect(simplex.firmCapacityGpm).toBe(0);
    expect(simplex.redundancyOk).toBe(false);
    expect(simplex.failedChecks).toContain("ten_states_redundancy");
    expect(simplex.warnings.some((w) => /Simplex.*residential\/grinder/i.test(w))).toBe(true);
    expect(simplex.status).toBe("FAIL");
  });

  it("checks raw_sewage >= 4 in vs grinder_effluent >= 2 in, high-point ARV, max velocity, and force main septicity", () => {
    const rawSmall = runSanitaryLiftStation(
      sanitaryLiftStationInput.parse({
        peak_flow_gpm: 80,
        average_flow_gpm: 25,
        wastewater_type: "raw_sewage",
        force_main_length_ft: 500,
        force_main_diameter_in: 3,
        pipe_material: "pvc_sdr21",
        wet_well_diameter_ft: 6,
        bottom_elev_ft: 80,
        influent_invert_elev_ft: 90,
        discharge_invert_ft: 100,
      }),
    ).detail;
    expect(rawSmall.minDiameterOk).toBe(false);
    expect(rawSmall.failedChecks).toContain("min_force_main_diameter");

    const grinderOk = runSanitaryLiftStation(
      sanitaryLiftStationInput.parse({
        peak_flow_gpm: 45,
        average_flow_gpm: 15,
        wastewater_type: "grinder_effluent",
        force_main_length_ft: 500,
        force_main_diameter_in: 2,
        pipe_material: "hdpe_dr11",
        wet_well_diameter_ft: 5,
        bottom_elev_ft: 80,
        influent_invert_elev_ft: 90,
        discharge_invert_ft: 100,
      }),
    ).detail;
    expect(grinderOk.minDiameterOk).toBe(true);
    expect(grinderOk.pipeIdIn).toBeCloseTo(1.943, 3);
    expect(grinderOk.status).toBe("PASS");

    // High-point ARV + > 8 ft/s erosion + > 2 hr force main detention check
    const highVelAndArv = runSanitaryLiftStation(
      sanitaryLiftStationInput.parse({
        peak_flow_gpm: 400,
        average_flow_gpm: 50,
        force_main_length_ft: 15000,
        force_main_diameter_in: 4,
        pipe_id_in: 4.0,
        wet_well_diameter_ft: 8,
        bottom_elev_ft: 80,
        pump_off_elev_ft: 82,
        influent_invert_elev_ft: 92,
        discharge_invert_ft: 110,
        high_point_elev_ft: 125,
      }),
    ).detail;
    expect(highVelAndArv.airReleaseValveRequired).toBe(true);
    expect(highVelAndArv.staticLiftFt).toBeCloseTo(43, 2); // 125 - 82
    expect(highVelAndArv.velocityPeakFps).toBeGreaterThan(8.0);
    expect(highVelAndArv.maxVelocityOk).toBe(false);
    expect(highVelAndArv.forceMainDetentionHr).toBeGreaterThan(2.0);
    expect(highVelAndArv.forceMainSepticityRisk).toBe(true);
  });

  it("auto-selects 15 min cycle time for motors >= 50 HP and flags short cycle, >30 min retention, surcharge, and flotation FS < 1.25", () => {
    // Large motor >= 50 HP -> 15 min cycle time
    const large = runSanitaryLiftStation(
      sanitaryLiftStationInput.parse({
        peak_flow_gpm: 800,
        average_flow_gpm: 300,
        force_main_length_ft: 3000,
        force_main_diameter_in: 8,
        wet_well_diameter_ft: 12,
        bottom_elev_ft: 50,
        pump_off_elev_ft: 52,
        influent_invert_elev_ft: 62,
        discharge_invert_ft: 172,
      }),
    ).detail;
    expect(large.selectedMotorHp).toBe(75);
    expect(large.governingMinCycleMin).toBe(15);
    expect(large.actualMinCycleMin).toBeGreaterThanOrEqual(15);
    expect(large.status).toBe("PASS");

    // Failing wet well: short cycle + submergence failure + low flotation FS
    const failing = runSanitaryLiftStation(
      sanitaryLiftStationInput.parse({
        peak_flow_gpm: 300,
        average_flow_gpm: 100,
        force_main_length_ft: 1200,
        force_main_diameter_in: 6,
        wet_well_diameter_ft: 8,
        active_depth_ft: 1.0,
        bottom_elev_ft: 80,
        pump_off_elev_ft: 80.5,
        influent_invert_elev_ft: 83.0,
        discharge_invert_ft: 110,
        rim_elev_ft: 95,
        groundwater_elev_ft: 94,
        structure_weight_kips: 40,
      }),
    ).detail;
    expect(failing.cycleTimeOk).toBe(false);
    expect(failing.submergenceOk).toBe(false);
    expect(failing.noSurchargeOk).toBe(false);
    expect(failing.flotationOk).toBe(false);
    expect(failing.requiredBallastKips!).toBeGreaterThan(0);
    expect(failing.requiredSubmergedConcreteCy!).toBeGreaterThan(0);
    // Verify submerged concrete formula: adding requiredSubmergedConcreteCy*27 ft3 brings FS to exactly 1.25.
    const addedFt3 = failing.requiredSubmergedConcreteCy! * 27;
    const newDead = failing.structureWeightKips! + 0.15 * addedFt3;
    const newBuoy = failing.buoyantForceKips! + 0.0624 * addedFt3;
    expect(newDead / newBuoy).toBeCloseTo(1.25, 4);

    // Groundwater below base slab -> no uplift -> flotation PASS
    const dryGwt = runSanitaryLiftStation(
      sanitaryLiftStationInput.parse({
        ...SANITARY_LIFT_STATION_EXAMPLE,
        groundwater_elev_ft: 75,
      }),
    ).detail;
    expect(dryGwt.buoyantForceKips).toBe(0);
    expect(dryGwt.flotationFs).toBeNull();
    expect(dryGwt.flotationOk).toBe(true);
  });

  it("refuses invalid or ambiguous inputs cleanly via Zod schema", () => {
    expect(
      runPackCalc(CIVIL_SET, {
        calc: SANITARY_LIFT_STATION_CALC_ID,
        inputs: {
          ...SANITARY_LIFT_STATION_EXAMPLE,
          average_daily_flow_gpd: 144000, // both modes
        },
      }).ok,
    ).toBe(false);

    expect(
      runPackCalc(CIVIL_SET, {
        calc: SANITARY_LIFT_STATION_CALC_ID,
        inputs: {
          ...SANITARY_LIFT_STATION_EXAMPLE,
          average_flow_gpm: 400, // avg > peak
        },
      }).ok,
    ).toBe(false);

    expect(
      runPackCalc(CIVIL_SET, {
        calc: SANITARY_LIFT_STATION_CALC_ID,
        inputs: {
          ...SANITARY_LIFT_STATION_EXAMPLE,
          wet_well_area_ft2: 50, // both diameter and area
        },
      }).ok,
    ).toBe(false);

    const { rim_elev_ft: _omitRim, ...noRimWithGwt } = SANITARY_LIFT_STATION_EXAMPLE;
    expect(
      runPackCalc(CIVIL_SET, {
        calc: SANITARY_LIFT_STATION_CALC_ID,
        inputs: noRimWithGwt,
      }).ok,
    ).toBe(false);

    // Helper functions check
    expect(selectNemaMotorHp(5.73)).toBe(7.5);
    expect(selectNemaMotorHp(520)).toBe(550);
    expect(resolveForceMainIdIn(5, "hdpe_dr11").pipeIdIn).toBeCloseTo(5 * (1 - 2 / 11), 3);
  });
});

describe("civil.sanitary_lift_station live CALC_SHEET_POINT block", () => {
  it("registers cleanly in calcSheetTemplates and passes conformance", () => {
    expect(calcSheetRowProblems([SANITARY_LIFT_STATION_SHEET])).toEqual([]);
    const tpl = withPackSet(CIVIL_SET, () => calcSheetTemplates()).find((t) => t.id === SANITARY_LIFT_STATION_SHEET_ID);
    expect(tpl).toBeDefined();
    expect(tpl?.discipline).toBe("civil");
  });

  it("round-trips options and builds a complete sheet spec with zero pipe characters in cells", () => {
    const built = sanitaryLiftStationSheetOptions(SANITARY_LIFT_STATION_EXAMPLE);
    if ("refused" in built) throw new Error(built.refused);
    const decoded = sanitaryLiftStationInputsFromOptions(built.options);
    if ("refused" in decoded) throw new Error(decoded.refused);

    const spec = SANITARY_LIFT_STATION_SHEET.build(EMPTY_MODEL, {
      options: built.options,
    });
    if ("refused" in spec) throw new Error(spec.refused);

    expect(spec.template).toBe(SANITARY_LIFT_STATION_SHEET_ID);
    expect(spec.title).toContain("LS-1");
    expect(spec.steps.length).toBe(5);
    expect(spec.sections?.length).toBe(5);
    expect(spec.result.label).toContain("PASS");
    for (const section of spec.sections ?? []) {
      for (const row of section.rows) {
        for (const cell of row) {
          expect(cell).not.toContain("|");
        }
      }
    }
  });

  it("refuses unknown or incomplete options cleanly", () => {
    const unknown = sanitaryLiftStationSheetSpec({
      options: { ...SANITARY_LIFT_STATION_EXAMPLE, bogus_option: 42 },
    });
    expect("refused" in unknown && unknown.refused).toMatch(/bogus_option/);

    const incomplete = sanitaryLiftStationSheetSpec({
      options: { force_main_length_ft: 1000 },
    });
    expect("refused" in incomplete && incomplete.refused).toMatch(/incomplete|invalid/i);
  });
});
