// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * Comprehensive verification of `plumbing.fire_pump_nfpa20` (NFPA 20-2022):
 *  - Standard rating selection (Table 4.28(a)), 140% target vs 150% ceiling
 *  - Direct suction and hydrant Q^1.85 flow-test interpolation
 *  - 3-point quadratic curve, churn <= 140%, overload >= 65%, and churn working-pressure check
 *  - Electric motor (Ch. 9 / NEC Art. 695 FLA, LRA, 125% feeder) & diesel engine (Ch. 11 derating & fuel tank)
 *  - Table 4.28(a) minimum pipe/fitting/valve sizes & §4.15.3.1 15 ft/s suction velocity check
 *  - Jockey pump & controller pressure setpoints (§4.26 & Annex A.4.26)
 *  - Live `plumbing.fire_pump_nfpa20` sheet block & script-kit round-trip (`fire-pump-nfpa20` example)
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { builtinCalcRegistry, runReferenceCase } from "@permitzip/bim-calc";
import {
  BLOCKS_CALC_FEATURE,
  DEFAULT_SETTINGS,
  executeCommand,
  withUpgradePolicy,
  type ModelState,
  type Revision,
} from "@permitzip/bim-kernel";
import { calcSheetSpecProblems, placeCalcSheet } from "@permitzip/bim-kernel/calc-sheets";
import {
  defineScript,
  plumbing,
  runScript,
  searchReference,
  sliceModel,
  type ScriptOutput,
} from "@permitzip/bim-script";
import firePumpExample from "../../bim-script/examples/fire-pump-nfpa20";
import {
  FIRE_PUMP_NFPA20_CALC_ID,
  FIRE_PUMP_NFPA20_REFERENCES,
  FIRE_PUMP_NFPA20_SHEET_ID,
  NFPA20_TABLE_4_28_A,
  firePumpNfpa20InputsFromOptions,
  firePumpNfpa20SheetOptions,
  firePumpNfpa20SheetSpec,
  runFirePumpNfpa20,
  type FirePumpNfpa20Result,
} from "../src";

installFirstPartyAddOns();
const registry = builtinCalcRegistry();

function emptyModel(): ModelState {
  const base: ModelState = {
    modelId: "nfpa20-test",
    revision: 0 as Revision,
    elements: {},
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
  return withUpgradePolicy(() => true, () => {
    const res = executeCommand(base, { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
    if (!res.ok) throw new Error(res.error.message);
    return res.model;
  });
}

function runCalc(inputs: Record<string, unknown>): FirePumpNfpa20Result {
  const res = registry.run({ calc: FIRE_PUMP_NFPA20_CALC_ID, inputs });
  if (!res.ok) throw new Error(res.reason);
  return res.run.detail as FirePumpNfpa20Result;
}

describe("plumbing.fire_pump_nfpa20 hand-worked reference cases", () => {
  it.each(FIRE_PUMP_NFPA20_REFERENCES.map((c) => [c.label, c] as const))("%s", (_label, ref) => {
    const result = runReferenceCase(registry, ref);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.mismatches).toEqual([]);
  });
});

describe("plumbing.fire_pump_nfpa20 physics & NFPA 20-2022 compliance", () => {
  it("auto-selects standard ratings within 140% target and warns when explicit rating operates at 145% (<= 150%)", () => {
    const auto = runCalc({
      demand_flow_gpm: 725,
      demand_pressure_psi: 120,
      suction_static_psi: 50,
      suction_residual_psi: 40,
    });
    // 725 / 1.40 = 517.9 -> selects 750 gpm (96.7%) rather than 500 gpm (145%)
    expect(auto.ratedFlowGpm).toBe(750);
    expect(auto.status).toBe("PASS");

    const explicit145 = runCalc({
      demand_flow_gpm: 725,
      demand_pressure_psi: 120,
      suction_static_psi: 50,
      suction_residual_psi: 40,
      rated_flow_gpm: 500,
    });
    expect(explicit145.ratedFlowGpm).toBe(500);
    expect(explicit145.operatingPct).toBeCloseTo(145, 1);
    expect(explicit145.operatingPointOk).toBe(true);
    expect(explicit145.operatingWithinTarget).toBe(false);
    expect(explicit145.warnings.some((w) => w.includes("140%"))).toBe(true);

    const over150 = runCalc({
      demand_flow_gpm: 800,
      demand_pressure_psi: 120,
      suction_static_psi: 50,
      suction_residual_psi: 40,
      rated_flow_gpm: 500,
      rated_pressure_psi: 100,
    });
    expect(over150.operatingPointOk).toBe(false);
    expect(over150.failedChecks).toContain("operating_point");
    expect(over150.status).toBe("FAIL");
  });

  it("interpolates hydrant flow test via Hazen-Williams Q^1.85 and enforces positive suction at 150% flow", () => {
    // Static 60 psi, residual 40 psi at 1,000 gpm -> at 750 gpm: 60 - 20*(0.75^1.85) = 48.25 psi
    // At 150% of 750 gpm (1,125 gpm): 60 - 20*(1.125^1.85) = 35.14 psi
    const ok = runCalc({
      demand_flow_gpm: 750,
      demand_pressure_psi: 125,
      flow_test: { static_psi: 60, residual_psi: 40, test_flow_gpm: 1000 },
    });
    expect(ok.suctionSource).toBe("flow_test");
    expect(ok.suctionStaticPsi).toBe(60);
    expect(ok.suctionResidualPsi).toBeCloseTo(60 - 20 * Math.pow(0.75, 1.85), 3);
    expect(ok.suctionPressure150Psi).toBeCloseTo(60 - 20 * Math.pow(1.125, 1.85), 3);
    expect(ok.suctionPositiveOk).toBe(true);

    // Weak municipal main: static 45, residual 15 at 800 gpm -> at 1,500 gpm (150% of 1,000): 45 - 30*(1500/800)^1.85 < 0!
    const negativeSuction = runCalc({
      demand_flow_gpm: 1000,
      demand_pressure_psi: 120,
      flow_test: { static_psi: 45, residual_psi: 15, test_flow_gpm: 800 },
      rated_flow_gpm: 1000,
    });
    expect(negativeSuction.suctionPressure150Psi).toBeLessThan(0);
    expect(negativeSuction.suctionPositiveOk).toBe(false);
    expect(negativeSuction.failedChecks).toContain("suction_positive_pressure");
    expect(negativeSuction.status).toBe("FAIL");

    // Local water purveyor 20 psi residual floor at 150% flow
    const purveyorFloor = runCalc({
      demand_flow_gpm: 750,
      demand_pressure_psi: 125,
      suction_static_psi: 55,
      suction_residual_psi: 40,
      min_suction_150_psi: 25,
    });
    expect(purveyorFloor.suctionPressure150Psi).toBeCloseTo(23.25, 1);
    expect(purveyorFloor.suctionPositiveOk).toBe(false);
    expect(purveyorFloor.failedChecks).toContain("suction_positive_pressure");
  });

  it("checks NFPA 20 §6.2 curve bounds (churn <= 140%, overload >= 65%) and demand pressure delivery", () => {
    const highChurn = runCalc({
      demand_flow_gpm: 750,
      demand_pressure_psi: 120,
      suction_static_psi: 40,
      suction_residual_psi: 35,
      rated_flow_gpm: 750,
      rated_pressure_psi: 90,
      churn_pressure_psi: 130, // 144.4% > 140%
      component_rating_psi: 300,
    });
    expect(highChurn.churnRatioOk).toBe(false);
    expect(highChurn.failedChecks).toContain("curve_churn_limit");

    const lowOverload = runCalc({
      demand_flow_gpm: 750,
      demand_pressure_psi: 120,
      suction_static_psi: 40,
      suction_residual_psi: 35,
      rated_flow_gpm: 750,
      rated_pressure_psi: 90,
      overload_pressure_psi: 54, // 60% < 65%
    });
    expect(lowOverload.overloadRatioOk).toBe(false);
    expect(lowOverload.failedChecks).toContain("curve_overload_limit");

    const shortHead = runCalc({
      demand_flow_gpm: 750,
      demand_pressure_psi: 140,
      suction_static_psi: 50,
      suction_residual_psi: 40,
      rated_flow_gpm: 750,
      rated_pressure_psi: 85, // 40 + 85 = 125 < 140
    });
    expect(shortHead.demandPressureOk).toBe(false);
    expect(shortHead.demandPressureMarginPsi).toBeCloseTo(-15, 2);
    expect(shortHead.failedChecks).toContain("demand_pressure_met");
  });

  it("flags churn overpressure on 175 psi components and passes when upgraded to 300 psi rating", () => {
    const fail175 = runCalc({
      demand_flow_gpm: 500,
      demand_pressure_psi: 155,
      suction_static_psi: 70,
      suction_residual_psi: 55,
      rated_flow_gpm: 500,
      component_rating_psi: 175,
    });
    expect(fail175.maxSystemPressurePsi).toBeCloseTo(190, 1);
    expect(fail175.pressureReliefOrHighRatingRequired).toBe(true);
    expect(fail175.status).toBe("FAIL");

    const pass300 = runCalc({
      demand_flow_gpm: 500,
      demand_pressure_psi: 155,
      suction_static_psi: 70,
      suction_residual_psi: 55,
      rated_flow_gpm: 500,
      component_rating_psi: 300,
    });
    expect(pass300.maxSystemPressurePsi).toBeCloseTo(190, 1);
    expect(pass300.pressureReliefOrHighRatingRequired).toBe(false);
    expect(pass300.status).toBe("PASS");
  });

  it("sizes electric motor (SF, FLA, LRA, 125% feeder) and diesel engine (altitude/temp derating & 1.10 gal/hp tank)", () => {
    // Sea-level cool diesel -> 0% derating
    const seaLevelDiesel = runCalc({
      demand_flow_gpm: 750,
      demand_pressure_psi: 125,
      suction_static_psi: 55,
      suction_residual_psi: 40,
      driver_type: "diesel",
      elevation_ft: 200,
      ambient_temp_f: 70,
    });
    expect(seaLevelDiesel.elevationDeratePct).toBe(0);
    expect(seaLevelDiesel.temperatureDeratePct).toBe(0);
    expect(seaLevelDiesel.totalDeratePct).toBe(0);
    expect(seaLevelDiesel.dieselDerateFactor).toBe(1);
    expect(seaLevelDiesel.requiredDriverHp).toBeCloseTo(seaLevelDiesel.bhpPeak, 2);
    expect(seaLevelDiesel.selectedDriverHp).toBe(60); // peak bhp 55.78 -> 60 hp
    expect(seaLevelDiesel.minFuelTankGal).toBeCloseTo(66.0, 2); // 1.10 * 60
    expect(seaLevelDiesel.fullLoadAmps).toBeNull();

    // Undersized explicit electric motor fails driver_capacity
    const underMotor = runCalc({
      demand_flow_gpm: 750,
      demand_pressure_psi: 125,
      suction_static_psi: 55,
      suction_residual_psi: 40,
      driver_type: "electric",
      driver_hp: 40, // required 48.51 hp
    });
    expect(underMotor.driverCapacityOk).toBe(false);
    expect(underMotor.failedChecks).toContain("driver_capacity");
    expect(underMotor.status).toBe("FAIL");
  });

  it("looks up NFPA 20 Table 4.28(a) sizes and auto-upsizes suction pipe when 150% velocity exceeds 15 ft/s", () => {
    expect(NFPA20_TABLE_4_28_A).toHaveLength(21);
    // 3,000 gpm demand / 1.40 = 2,143 -> auto-selects 2,500 gpm pump & 12" suction (above Table 4.28(a) 10" floor) to stay <= 15 ft/s
    const auto2500 = runCalc({
      demand_flow_gpm: 3000,
      demand_pressure_psi: 130,
      suction_static_psi: 45,
      suction_residual_psi: 45,
      component_rating_psi: 175,
    });
    expect(auto2500.ratedFlowGpm).toBe(2500);
    expect(auto2500.tableRow.suctionIn).toBe(10);
    expect(auto2500.tableRow.dischargeIn).toBe(10);
    expect(auto2500.tableRow.hoseValveCount).toBe(8);
    expect(auto2500.tableRow.testHeaderSupplyIn).toBe(10);
    expect(auto2500.selectedSuctionPipeIn).toBe(12);
    expect(auto2500.suctionVelocity150Fps).toBeLessThanOrEqual(15);
    expect(auto2500.suctionVelocityOk).toBe(true);
    expect(auto2500.status).toBe("PASS");

    // Undersized explicit suction pipe fails both Table 4.28(a) size and velocity
    const smallPipe = runCalc({
      demand_flow_gpm: 750,
      demand_pressure_psi: 125,
      suction_static_psi: 55,
      suction_residual_psi: 40,
      suction_pipe_in: 4, // Table 4.28(a) min is 6"
    });
    expect(smallPipe.suctionSizeOk).toBe(false);
    expect(smallPipe.suctionVelocityOk).toBe(false);
    expect(smallPipe.failedChecks).toEqual(expect.arrayContaining(["suction_pipe_size", "suction_velocity"]));
  });

  it("refuses conflicting or invalid inputs cleanly", () => {
    const both = registry.run({
      calc: FIRE_PUMP_NFPA20_CALC_ID,
      inputs: {
        demand_flow_gpm: 750,
        demand_pressure_psi: 125,
        suction_static_psi: 55,
        suction_residual_psi: 40,
        flow_test: { static_psi: 55, residual_psi: 40, test_flow_gpm: 750 },
      },
    });
    expect(both.ok).toBe(false);

    const inverted = registry.run({
      calc: FIRE_PUMP_NFPA20_CALC_ID,
      inputs: {
        demand_flow_gpm: 750,
        demand_pressure_psi: 125,
        suction_static_psi: 40,
        suction_residual_psi: 55,
      },
    });
    expect(inverted.ok).toBe(false);

    const nonStandardFlow = registry.run({
      calc: FIRE_PUMP_NFPA20_CALC_ID,
      inputs: {
        demand_flow_gpm: 750,
        demand_pressure_psi: 125,
        suction_static_psi: 55,
        suction_residual_psi: 40,
        rated_flow_gpm: 600,
      },
    });
    expect(nonStandardFlow.ok).toBe(false);
  });
});

describe("plumbing.fire_pump_nfpa20 live calc sheet block & script kit", () => {
  it("round-trips flat block options, refuses unknown options, and evaluates cleanly via placeCalcSheet", () => {
    const input = {
      mark: "FP-2D",
      demand_flow_gpm: 1200,
      demand_pressure_psi: 145,
      flow_test: { static_psi: 65, residual_psi: 48, test_flow_gpm: 1200 },
      driver_type: "diesel" as const,
      elevation_ft: 4300,
      ambient_temp_f: 97,
      component_rating_psi: 300,
    };
    const built = firePumpNfpa20SheetOptions(input);
    expect("refused" in built).toBe(false);
    if ("refused" in built) return;

    const restored = firePumpNfpa20InputsFromOptions(built.options);
    expect("refused" in restored).toBe(false);
    if ("refused" in restored) return;
    expect(runFirePumpNfpa20(restored.inputs as typeof input).detail).toEqual(runFirePumpNfpa20(input).detail);

    const unknown = firePumpNfpa20SheetSpec({ options: { ...built.options, bogusOption: 1 } });
    expect("refused" in unknown).toBe(true);

    const placed = placeCalcSheet(
      emptyModel(),
      FIRE_PUMP_NFPA20_SHEET_ID,
      { options: built.options },
      { tables: { table: () => null }, limits: { project: [], firm: [] } },
    );
    expect("refused" in placed).toBe(false);
    if ("refused" in placed) return;
    expect(calcSheetSpecProblems(placed.spec)).toEqual([]);
    expect(placed.spec.title).toContain("FP-2D");
    expect(placed.evaluation.values.p_max_sys).toBeCloseTo(203, 1);
    expect(placed.evaluation.values.p_fp_start).toBeCloseTo(188, 1);
  });

  it("executes the fire-pump-nfpa20 example script end-to-end and discovers the helpers in searchReference", async () => {
    const hits = searchReference("NFPA 20 fire pump churn jockey", 5).map((h) => h.name);
    expect(hits).toContain("plumbing.firePumpNfpa20");

    const model = emptyModel();
    const slice = sliceModel(model, firePumpExample.manifest.reads, [], [BLOCKS_CALC_FEATURE]);
    const out = (await runScript(firePumpExample, {
      slice,
      values: {},
      scriptHash: "sha256:fire-pump-nfpa20",
    })) as ScriptOutput;
    expect(out.kind).toBe("edits");
    const fp1 = out.report?.find((r) => r.label === "FP-1 Electric Fire Pump (NFPA 20)")?.value as Record<string, unknown>;
    const fp2 = out.report?.find((r) => r.label === "FP-2D Diesel Fire Pump (NFPA 20)")?.value as Record<string, unknown>;
    expect(fp1).toMatchObject({
      status: "PASS",
      ratedFlowGpm: 750,
      ratedPressurePsi: 85,
      maxSystemPressurePsi: 157,
      driverHp: 50,
      suctionPipeIn: 6,
      jockeyFlowGpm: 10,
      firePumpStartPsi: 142,
    });
    expect(fp2).toMatchObject({
      status: "PASS",
      ratedFlowGpm: 1000,
      ratedPressurePsi: 115,
      maxSystemPressurePsi: 203,
      totalDeratePct: 14,
      driverHp: 125,
      minFuelTankGal: 137.5,
      suctionPipeIn: 8,
    });

    // Apply edits cleanly onto the model
    if (out.kind === "edits") {
      let cur = model;
      withUpgradePolicy(() => true, () => {
        for (const batch of out.batches) {
          for (const cmd of batch.commands) {
            const applied = executeCommand(cur, cmd);
            expect(applied.ok ? "ok" : applied.error.message).toBe("ok");
            if (applied.ok) cur = applied.model;
          }
        }
      });
      const sheet = Object.values(cur.elements).find((e) => e.kind === "sheet" && e.number === "FP-502");
      expect(sheet).toBeDefined();
    }
  });

  it("refuses misspelled nested flow_test options on plumbing.firePumpNfpa20 and firePumpNfpa20Block", async () => {
    expect(() =>
      plumbing.firePumpNfpa20Block({
        demand_flow_gpm: 750,
        demand_pressure_psi: 125,
        flow_test: { static_psi: 60, residual_psi: 40, test_flow_gpm: 1000, typo_field: 1 } as never,
      }),
    ).toThrow(/typo_field/);

    const badScript = defineScript({
      kind: "layout",
      parameters: {},
      reads: { calc: ["plumbing.fire_pump_nfpa20"] },
      run(ctx) {
        plumbing.firePumpNfpa20(ctx, {
          demand_flow_gpm: 750,
          demand_pressure_psi: 125,
          suction_static_psi: 55,
          suction_residual_psi: 40,
          unknownKey: 1,
        } as never);
      },
    });
    const slice = sliceModel(emptyModel(), badScript.manifest.reads);
    await expect(runScript(badScript, { slice, values: {}, scriptHash: "sha256:bad-fp" })).rejects.toThrow(/unknownKey/);
  });
});
