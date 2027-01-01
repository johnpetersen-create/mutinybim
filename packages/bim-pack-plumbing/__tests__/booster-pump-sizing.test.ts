/**
 * @jest-environment node
 *
 * ASPE Vol. 2 Ch. 5 & IPC 604.3 / 604.8 domestic water booster pump sizing
 * (`plumbing.booster_pump_sizing`): hand-worked reference cases, all five
 * lead/lag arrangements, Hunter WSFU demand curves, IPC 604.8 PRV zoning,
 * cavitation NPSHa vs NPSHr, Boyle's Law hydropneumatic tank sizing,
 * street-pressure-sufficient boundary, strict validation, and live sheet block.
 */
import { builtinCalcRegistry, canonicalJson } from "@permitzip/bim-calc";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { calcSheetTemplate } from "@permitzip/bim-kernel/calc-sheets";
import {
  BOOSTER_PUMP_SIZING_CALC_ID,
  BOOSTER_PUMP_SIZING_REFERENCES,
  BOOSTER_PUMP_SIZING_SHEET_ID,
  atmosphericPressurePsi,
  boosterPumpSizingInputSchema,
  boosterPumpSizingInputsFromOptions,
  boosterPumpSizingSheetOptions,
  boosterPumpSizingSheetSpec,
  hunterDemandGpm,
  runBoosterPumpSizing,
  waterVaporPressurePsi,
  type BoosterArrangement,
  type BoosterPumpSizingDetail,
} from "../src";

installFirstPartyAddOns();
const registry = builtinCalcRegistry();

describe("plumbing.booster_pump_sizing reference cases", () => {
  it.each(BOOSTER_PUMP_SIZING_REFERENCES.map((c) => [c.label, c] as const))(
    "%s",
    (_label, refCase) => {
      const res = registry.run({ calc: BOOSTER_PUMP_SIZING_CALC_ID, inputs: refCase.inputs });
      if (!res.ok) throw new Error(res.reason);
      expect(res.run.calc.version).toBe(refCase.version);
      const byKey = new Map(res.run.values.map((v) => [v.key, v]));
      for (const [key, expected] of Object.entries(refCase.expect)) {
        const actual = byKey.get(key);
        expect(actual).toBeDefined();
        if (typeof expected.value === "number") {
          expect(typeof actual?.value).toBe("number");
          const tol = "tol" in expected && typeof expected.tol === "number" ? expected.tol : 0.01;
          expect(Math.abs((actual?.value as number) - expected.value)).toBeLessThanOrEqual(tol);
          if (expected.unit !== undefined) expect(actual?.unit).toBe(expected.unit);
        } else {
          expect(actual?.value).toBe(expected.value);
        }
      }
    },
  );

  it("is deterministic across input key ordering", () => {
    const base = BOOSTER_PUMP_SIZING_REFERENCES[0]!.inputs as Record<string, unknown>;
    const reversed = Object.fromEntries(Object.entries(base).reverse());
    const a = registry.run({ calc: BOOSTER_PUMP_SIZING_CALC_ID, inputs: base });
    const b = registry.run({ calc: BOOSTER_PUMP_SIZING_CALC_ID, inputs: reversed });
    if (!a.ok || !b.ok) throw new Error("Expected both runs to succeed");
    expect(a.run.runKey).toBe(b.run.runKey);
    expect(canonicalJson(a.run)).toBe(canonicalJson(b.run));
  });
});

describe("plumbing.booster_pump_sizing physics & staging", () => {
  it.each([
    ["simplex", 1, 1, 0, 180, 0],
    ["duplex_50_50", 2, 2, 0, 90, 90],
    ["duplex_100_100", 2, 1, 1, 180, 180],
    ["triplex_50_50_50", 3, 2, 1, 90, 180],
    ["triplex_33_33_33", 3, 3, 0, 60, 120],
  ] as readonly [BoosterArrangement, number, number, number, number, number][])(
    "arrangement %s: total=%d duty=%d standby=%d q_pump=%d firm=%d",
    (arrangement, totalPumps, dutyPumps, standbyPumps, expectedPumpGpm, expectedFirmGpm) => {
      const parsed = boosterPumpSizingInputSchema.parse({
        design_flow_gpm: 180,
        min_suction_psi: 45,
        highest_fixture_elevation_ft: 100,
        min_fixture_residual_psi: 25,
        meter_loss_psi: 5,
        rpz_loss_psi: 10,
        piping_friction_loss_psi: 12,
        arrangement,
      });
      const { detail } = runBoosterPumpSizing(parsed);
      expect(detail.totalPumps).toBe(totalPumps);
      expect(detail.dutyPumps).toBe(dutyPumps);
      expect(detail.standbyPumps).toBe(standbyPumps);
      expect(detail.pumpFlowGpm).toBeCloseTo(expectedPumpGpm, 2);
      expect(detail.firmCapacityGpm).toBeCloseTo(expectedFirmGpm, 2);
      expect(detail.selectedMotorHp).not.toBeNull();
      expect((detail.selectedMotorHp ?? 0) >= detail.bhpPerPump).toBe(true);
    },
  );

  it("supports Hunter's curve for both flush_valve and flush_tank including high WSFU > 500", () => {
    expect(hunterDemandGpm(100, "flush_valve").gpm).toBeCloseTo(67, 1);
    expect(hunterDemandGpm(100, "flush_tank").gpm).toBeCloseTo(54, 1);
    expect(hunterDemandGpm(1000, "flush_valve").gpm).toBeCloseTo(208, 1);
    expect(hunterDemandGpm(1000, "flush_tank").gpm).toBeCloseTo(208, 1);
    expect(hunterDemandGpm(6000, "flush_valve").beyondRange).toBe(true);

    const parsed = boosterPumpSizingInputSchema.parse({
      total_wsfu: 200,
      system_type: "flush_tank",
      min_suction_psi: 40,
      highest_fixture_elevation_ft: 60,
      meter_loss_psi: 4,
      rpz_loss_psi: 10,
      piping_friction_loss_psi: 8,
    });
    const { detail } = runBoosterPumpSizing(parsed);
    expect(detail.flowSource).toBe("hunter_wsfu");
    expect(detail.designFlowGpm).toBeCloseTo(77, 1);
    // Flush tank defaults to 15 psi minimum residual per IPC Table 604.3 when omitted
    expect(detail.minFixtureResidualPsi).toBe(15);
  });

  it("applies service_factor_margin when selecting next standard NEMA motor HP", () => {
    // At base case BHP ~ 5.07 hp -> 7.5 hp at SF 1.0; with SF 1.5 -> 7.605 hp -> 10 hp NEMA motor
    const base = BOOSTER_PUMP_SIZING_REFERENCES[0]!.inputs as Record<string, unknown>;
    const res = registry.run({
      calc: BOOSTER_PUMP_SIZING_CALC_ID,
      inputs: { ...base, service_factor_margin: 1.5 },
    });
    if (!res.ok) throw new Error(res.reason);
    const detail = res.run.detail as BoosterPumpSizingDetail;
    expect(detail.requiredMotorHp).toBeGreaterThan(7.5);
    expect(detail.selectedMotorHp).toBe(10);
  });

  it("handles negative pump elevation (pump below street main) and non-zero lowest fixture elevation", () => {
    const parsed = boosterPumpSizingInputSchema.parse({
      design_flow_gpm: 100,
      min_suction_psi: 40,
      max_suction_psi: 50,
      pump_elevation_ft: -10, // pump in basement 10 ft below street -> +4.335 psi static gain
      highest_fixture_elevation_ft: 80,
      min_fixture_residual_psi: 25,
      lowest_fixture_elevation_ft: 20, // lowest served fixture 20 ft above pump -> -8.67 psi
      arrangement: "duplex_50_50",
    });
    const { detail } = runBoosterPumpSizing(parsed);
    expect(detail.minSuctionAtPumpPsi).toBeCloseTo(44.335, 3);
    expect(detail.maxStaticLowestPsi).toBeCloseTo(detail.requiredDischargePsi + 10 - 20 * 0.4335, 3);
  });

  it("computes altitude barometric pressure, ASME vapor pressure, and multi-zone PRV guidance > 150 psi", () => {
    expect(atmosphericPressurePsi(0)).toBeCloseTo(14.696, 3);
    expect(atmosphericPressurePsi(5000)).toBeCloseTo(12.23, 1);
    expect(waterVaporPressurePsi(60)).toBeCloseTo(0.2563, 4);
    expect(waterVaporPressurePsi(140)).toBeCloseTo(2.892, 3);

    const parsed = boosterPumpSizingInputSchema.parse({
      design_flow_gpm: 250,
      min_suction_psi: 50,
      max_suction_psi: 65,
      highest_fixture_elevation_ft: 260,
      min_fixture_residual_psi: 25,
      meter_loss_psi: 8,
      rpz_loss_psi: 12,
      piping_friction_loss_psi: 18,
      arrangement: "triplex_50_50_50",
    });
    const { detail } = runBoosterPumpSizing(parsed);
    expect(detail.maxStaticLowestPsi).toBeGreaterThan(150);
    expect(detail.prvRequired).toBe(true);
    expect(detail.prvThresholdElevationFt).toBeGreaterThan(200);
    expect(detail.pressureZoneRecommendation).toContain("two-stage PRVs");
  });

  it("supports VFD low_flow_shutdown_gpm for compact hydropneumatic tank sizing", () => {
    const parsed = boosterPumpSizingInputSchema.parse({
      design_flow_gpm: 180,
      min_suction_psi: 45,
      highest_fixture_elevation_ft: 110,
      min_fixture_residual_psi: 25,
      meter_loss_psi: 6,
      rpz_loss_psi: 12,
      piping_friction_loss_psi: 15,
      arrangement: "triplex_50_50_50",
      min_cycle_minutes: 4,
      low_flow_shutdown_gpm: 15,
      cut_in_psi: 106,
      cut_out_psi: 121,
      precharge_psi: 104,
    });
    const { detail } = runBoosterPumpSizing(parsed);
    expect(detail.tankDrawdownGal).toBeCloseTo(15, 2);
    const expectedA = 1 - (104 + 14.696) / (121 + 14.696);
    expect(detail.tankAcceptanceFactor).toBeCloseTo(expectedA, 4);
    expect(detail.tankTotalGal).toBeCloseTo(15 / expectedA, 1);
  });

  it("refuses invalid input combinations cleanly", () => {
    expect(boosterPumpSizingInputSchema.safeParse({ min_suction_psi: 40, highest_fixture_elevation_ft: 60 }).success).toBe(false);
    expect(
      boosterPumpSizingInputSchema.safeParse({
        design_flow_gpm: 100,
        total_wsfu: 100,
        system_type: "flush_valve",
        min_suction_psi: 40,
        highest_fixture_elevation_ft: 60,
      }).success,
    ).toBe(false);
    expect(
      boosterPumpSizingInputSchema.safeParse({
        total_wsfu: 100,
        min_suction_psi: 40,
        highest_fixture_elevation_ft: 60,
      }).success,
    ).toBe(false);
    expect(
      boosterPumpSizingInputSchema.safeParse({
        design_flow_gpm: 100,
        min_suction_psi: 60,
        max_suction_psi: 45,
        highest_fixture_elevation_ft: 60,
      }).success,
    ).toBe(false);
    expect(
      boosterPumpSizingInputSchema.safeParse({
        design_flow_gpm: 100,
        min_suction_psi: 40,
        highest_fixture_elevation_ft: 60,
        cut_in_psi: 90,
        cut_out_psi: 85,
      }).success,
    ).toBe(false);
    expect(
      boosterPumpSizingInputSchema.safeParse({
        design_flow_gpm: 100,
        min_suction_psi: 40,
        highest_fixture_elevation_ft: 60,
        unknown_field: 123,
      }).success,
    ).toBe(false);
  });
});

describe("plumbing.booster_pump_sizing live calc sheet template", () => {
  it("registers on CALC_SHEET_POINT, round-trips flat options, and builds a populated sheet spec", () => {
    const template = calcSheetTemplate(BOOSTER_PUMP_SIZING_SHEET_ID);
    expect(template).toBeDefined();
    expect(template?.discipline).toBe("plumbing");

    const built = boosterPumpSizingSheetOptions({
      mark: "BP-1",
      design_flow_gpm: 180,
      min_suction_psi: 45,
      max_suction_psi: 60,
      suction_friction_loss_psi: 2,
      highest_fixture_elevation_ft: 110,
      min_fixture_residual_psi: 25,
      meter_loss_psi: 6,
      rpz_loss_psi: 12,
      piping_friction_loss_psi: 15,
      safety_margin_psi: 5,
      arrangement: "triplex_50_50_50",
    });
    if ("refused" in built) throw new Error(built.refused);
    const decoded = boosterPumpSizingInputsFromOptions(built.options);
    if ("refused" in decoded) throw new Error(decoded.refused);
    expect(decoded.inputs.design_flow_gpm).toBe(180);
    expect(decoded.inputs.arrangement).toBe("triplex_50_50_50");

    const spec = boosterPumpSizingSheetSpec({ options: built.options });
    if ("refused" in spec) throw new Error(spec.refused);
    expect(spec.title).toContain("BP-1");
    expect(spec.sections).toHaveLength(3);
    expect(spec.steps.map((s) => s.key)).toEqual(["tdh_ft", "whp", "bhp"]);
    const allStrings = [
      spec.title,
      spec.result.label,
      ...spec.inputs.flatMap((inp) => [inp.label, inp.basis ?? ""]),
      ...spec.steps.map((st) => st.label),
      ...spec.citations.flatMap((c) => [c.section, c.note]),
      ...(spec.sections ?? []).flatMap((sec) => [sec.title, ...sec.headers, ...sec.rows.flat()]),
    ];
    for (const s of allStrings) expect(s).not.toContain("|");
  });

  it("refuses unknown sheet block options", () => {
    const bad = boosterPumpSizingInputsFromOptions({
      design_flow_gpm: 100,
      min_suction_psi: 40,
      highest_fixture_elevation_ft: 60,
      not_a_real_option: 9,
    });
    expect("refused" in bad && bad.refused).toContain("not_a_real_option");
  });
});
