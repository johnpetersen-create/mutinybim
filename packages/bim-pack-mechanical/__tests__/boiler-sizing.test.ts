/**
 * @jest-environment node
 *
 * Unit & integration tests for `mech.boiler_sizing` (v1.0.0): ASHRAE Ch. 32
 * commercial heating boiler plant sizing, ASHRAE 90.1-2022 Table 6.8.1-6
 * minimum efficiency checks, NFPA 54 / IFGC high-altitude derating, condensing
 * return-water dew-point check, glycol-corrected hydronic flow, steam rate,
 * fuel/electrical demand, turndown/short-cycling, and live `CALC_SHEET_POINT`.
 */
import { builtinCalcRegistry, canonicalJson, runReferenceCase } from "@permitzip/bim-calc";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, type ModelState } from "@permitzip/bim-kernel";
import { evaluateCalcSheet } from "@permitzip/bim-kernel/calc-sheets";
import {
  BOILER_SIZING_CALC_ID,
  BOILER_SIZING_REFERENCES,
  BOILER_SIZING_SHEET,
  BOILER_SIZING_SHEET_ID,
  boilerSizingCalc,
  boilerSizingInputSchema,
  boilerSizingInputsFromOptions,
  boilerSizingSheetOptions,
  boilerSizingSheetSpec,
  runBoilerSizing,
  type BoilerSizingDetail,
} from "../src";

installFirstPartyAddOns();
const registry = builtinCalcRegistry();

const EMPTY_MODEL: ModelState = {
  modelId: "test-boiler",
  revision: 0 as ModelState["revision"],
  elements: {},
  connections: [],
  settings: DEFAULT_SETTINGS,
};

describe("mech.boiler_sizing calc & reference cases", () => {
  it("registers in builtinCalcRegistry at version 1.0.0 and runs all 5 reference cases", () => {
    const reg = registry.get(BOILER_SIZING_CALC_ID);
    expect(reg?.info.id).toBe("mech.boiler_sizing");
    expect(reg?.info.version).toBe("1.0.0");
    expect(BOILER_SIZING_REFERENCES).toHaveLength(5);
    for (const ref of BOILER_SIZING_REFERENCES) {
      const res = runReferenceCase(registry, ref);
      if (!res.ok) throw new Error(res.reason);
      expect(res.mismatches).toEqual([]);
    }
  });

  it("is deterministic across input key order", () => {
    const a = registry.run({
      calc: BOILER_SIZING_CALC_ID,
      inputs: {
        design_load_mbh: 1200,
        redundancy: "2x67%",
        boiler_type: "gas_condensing_hw",
        thermal_efficiency: 0.94,
        supply_water_temp_f: 160,
        return_water_temp_f: 120,
      },
    });
    const b = registry.run({
      calc: BOILER_SIZING_CALC_ID,
      inputs: {
        return_water_temp_f: 120,
        supply_water_temp_f: 160,
        thermal_efficiency: 0.94,
        boiler_type: "gas_condensing_hw",
        redundancy: "2x67%",
        design_load_mbh: 1200,
      },
    });
    if (!a.ok || !b.ok) throw new Error("determinism run failed");
    expect(a.run.runKey).toBe(b.run.runKey);
    expect(canonicalJson(a.run)).toBe(canonicalJson(b.run));
  });

  it("checks ASHRAE 90.1-2022 Table 6.8.1-6 brackets across gas HW, gas steam, oil HW, and > 2,500 MBH", () => {
    // Gas HW > 2,500 MBH requires >= 85% Ec (comparing Et conservatively)
    const largeGasFail = runBoilerSizing(
      boilerSizingInputSchema.parse({
        design_load_mbh: 3000,
        redundancy: "N",
        boiler_type: "gas_non_condensing_hw",
        thermal_efficiency: 0.84,
      }),
    );
    expect(largeGasFail.detail.minEfficiencyRequired).toBe(0.85);
    expect(largeGasFail.detail.efficiencyMetric).toBe("Ec");
    expect(largeGasFail.detail.efficiencyCheck).toBe("FAIL");
    expect(largeGasFail.detail.passes).toBe(false);
    expect(largeGasFail.issues.some((i) => i.severity === "error" && i.message.includes("Table 6.8.1-6"))).toBe(true);

    // Gas steam 300-2,500 MBH requires >= 81% Et; > 2,500 MBH requires >= 82% Et
    const steamPass = runBoilerSizing(
      boilerSizingInputSchema.parse({
        design_load_mbh: 1000,
        redundancy: "N+1",
        boiler_count: 2,
        boiler_type: "gas_steam",
        thermal_efficiency: 0.81,
        steam_pressure_psig: 15,
      }),
    );
    expect(steamPass.detail.minEfficiencyRequired).toBe(0.81);
    expect(steamPass.detail.efficiencyCheck).toBe("PASS");
    expect(steamPass.detail.steamHfgBtuLb).toBeCloseTo(945.5, 1);
    expect(steamPass.detail.perBoilerSteamLbHr).toBeCloseTo(1000000 / 945.5, 1);
    expect(steamPass.detail.perBoilerFlowGpm).toBeNull();
    expect(steamPass.detail.passes).toBe(true);

    const largeSteamFail = runBoilerSizing(
      boilerSizingInputSchema.parse({
        design_load_mbh: 2400,
        redundancy: "N",
        boiler_type: "gas_steam",
        thermal_efficiency: 0.81,
      }),
    );
    // 2400 / 0.81 = 2962.96 MBH > 2,500 MBH => requires 82% Et
    expect(largeSteamFail.detail.perBoilerSeaLevelInputMbh).toBeGreaterThan(2500);
    expect(largeSteamFail.detail.minEfficiencyRequired).toBe(0.82);
    expect(largeSteamFail.detail.efficiencyCheck).toBe("FAIL");

    // Oil HW 300-2,500 MBH requires >= 84% Et; > 2,500 MBH requires >= 86% Ec
    const oilPass = runBoilerSizing(
      boilerSizingInputSchema.parse({
        design_load_mbh: 1400,
        redundancy: "N+1",
        boiler_count: 2,
        boiler_type: "oil_hw",
        thermal_efficiency: 0.84,
      }),
    );
    expect(oilPass.detail.minEfficiencyRequired).toBe(0.84);
    expect(oilPass.detail.efficiencyCheck).toBe("PASS");
    // 1400 / 0.84 = 1666.67 MBH; 1,666,667 / 140,000 = 11.90 GPH per boiler
    expect(oilPass.detail.perBoilerOilGph).toBeCloseTo(11.9, 1);
    expect(oilPass.detail.plantOilGph).toBeCloseTo(23.81, 1);
    expect(oilPass.detail.passes).toBe(true);
  });

  it("handles altitude-compensated premix condensing boilers (altitude_derate_pct_per_1000ft = 0) at 5,280 ft", () => {
    const compensated = runBoilerSizing(
      boilerSizingInputSchema.parse({
        design_load_mbh: 1200,
        redundancy: "2x67%",
        boiler_type: "gas_condensing_hw",
        elevation_ft: 5280,
        altitude_derate_pct_per_1000ft: 0,
      }),
    );
    expect(compensated.detail.altitudeDerateFactor).toBe(1.0);
    expect(compensated.detail.perBoilerSeaLevelInputMbh).toBe(compensated.detail.perBoilerSiteInputMbh);
    expect(compensated.issues.some((i) => i.severity === "info" && i.message.includes("Zero altitude derating"))).toBe(true);
  });

  it("emits condensing dew-point warning, condensate neutralizer note, and short-cycling warning when triggered", () => {
    const res = runBoilerSizing(
      boilerSizingInputSchema.parse({
        design_load_mbh: 800,
        redundancy: "N",
        boiler_type: "gas_condensing_hw",
        supply_water_temp_f: 180,
        return_water_temp_f: 145,
        turndown_ratio: 4,
        min_building_load_mbh: 120,
      }),
    );
    expect(res.detail.condensingRisk).toBe(true);
    expect(res.detail.shortCyclingRisk).toBe(true);
    expect(res.issues.some((i) => i.severity === "warning" && i.message.includes("dew point"))).toBe(true);
    expect(res.issues.some((i) => i.severity === "warning" && i.message.includes("Short-cycling risk"))).toBe(true);
    expect(res.issues.some((i) => i.severity === "warning" && i.message.includes("Single-boiler"))).toBe(true);
    expect(res.issues.some((i) => i.severity === "info" && i.message.includes("neutralizer"))).toBe(true);
  });

  it("validates invalid combinations cleanly", () => {
    expect(boilerSizingInputSchema.safeParse({ design_load_mbh: 500, redundancy: "N+1", boiler_count: 1, boiler_type: "gas_condensing_hw" }).success).toBe(false);
    expect(boilerSizingInputSchema.safeParse({ design_load_mbh: 500, redundancy: "2x67%", boiler_count: 3, boiler_type: "gas_condensing_hw" }).success).toBe(false);
    expect(boilerSizingInputSchema.safeParse({ design_load_mbh: 500, redundancy: "custom", boiler_type: "gas_condensing_hw" }).success).toBe(false);
    expect(boilerSizingInputSchema.safeParse({ design_load_mbh: 500, boiler_type: "gas_condensing_hw", supply_water_temp_f: 140, return_water_temp_f: 150 }).success).toBe(false);
    expect(boilerSizingInputSchema.safeParse({ design_load_mbh: 500, boiler_type: "gas_condensing_hw", supply_water_temp_f: 160, return_water_temp_f: 120, delta_t_f: 25 }).success).toBe(false);
  });

  it("supports custom redundancy and snowmelt + explicit fluid_sg/fluid_cp overrides", () => {
    const res = runBoilerSizing(
      boilerSizingInputSchema.parse({
        design_load_mbh: 900,
        snowmelt_load_mbh: 300,
        redundancy: "custom",
        boiler_count: 4,
        per_boiler_output_mbh: 400,
        boiler_type: "gas_condensing_hw",
        supply_water_temp_f: 150,
        delta_t_f: 30,
        fluid_sg: 1.03,
        fluid_cp: 0.85,
      }),
    );
    expect(res.detail.totalNetLoadMbh).toBe(1200);
    expect(res.detail.installedCapacityMbh).toBe(1600);
    expect(res.detail.firmCapacityMbh).toBe(1200);
    expect(res.detail.returnWaterTempF).toBe(120);
    expect(res.detail.condensingRisk).toBe(false);
    expect(res.detail.perBoilerFlowGpm).toBeCloseTo(400_000 / (500 * 1.03 * 0.85 * 30), 2);
    expect(res.detail.passes).toBe(true);
  });
});

describe("mech.boiler_sizing live CALC_SHEET_POINT block", () => {
  it("matches CALC_POINT values exactly, evaluates formulas, and sanitizes pipe characters", () => {
    const rawInput = {
      design_load_mbh: 2400,
      piping_pickup_factor: 1.1,
      dhw_indirect_load_mbh: 300,
      redundancy: "N+1" as const,
      boiler_count: 3,
      boiler_type: "gas_non_condensing_hw" as const,
      thermal_efficiency: 0.85,
      supply_water_temp_f: 180,
      return_water_temp_f: 150,
      elevation_ft: 5280,
      altitude_derate_pct_per_1000ft: 4,
      turndown_ratio: 5,
      min_building_load_mbh: 350,
    };
    const options = boilerSizingSheetOptions(rawInput, "Hospital | Central Plant");
    const spec = boilerSizingSheetSpec({ options });
    expect("refused" in spec).toBe(false);
    if ("refused" in spec) throw new Error(spec.refused);

    expect(spec.title).not.toContain("|");
    expect(spec.title).toContain("Hospital / Central Plant");

    const evaluation = evaluateCalcSheet(EMPTY_MODEL, spec, { tables: { table: () => null }, limits: {} });
    expect("refused" in evaluation).toBe(false);
    if ("refused" in evaluation) throw new Error(evaluation.refused);
    expect(evaluation.missing).toEqual([]);

    const direct = registry.run({ calc: BOILER_SIZING_CALC_ID, inputs: rawInput });
    if (!direct.ok) throw new Error(direct.reason);
    const detail = direct.run.detail as BoilerSizingDetail;

    expect(evaluation.values.gross_output).toBeCloseTo(detail.grossOutputMbh, 1);
    expect(evaluation.values.installed_cap).toBeCloseTo(detail.installedCapacityMbh, 1);
    expect(evaluation.values.unit_site_input).toBeCloseTo(detail.perBoilerSiteInputMbh, 1);
    expect(evaluation.values.unit_sl_input).toBeCloseTo(detail.perBoilerSeaLevelInputMbh, 1);
    expect(evaluation.values.plant_sl_input).toBeCloseTo(detail.plantSeaLevelInputMbh, 0);
    expect(evaluation.values.min_unit_output).toBeCloseTo(detail.minSingleBoilerOutputMbh, 1);

    // Every printed section row is pipe-free
    for (const sec of spec.sections ?? []) {
      for (const row of sec.rows) {
        for (const cell of row) expect(cell).not.toContain("|");
      }
    }

    // Template row builds the same spec
    expect(BOILER_SIZING_SHEET.id).toBe(BOILER_SIZING_SHEET_ID);
    expect(BOILER_SIZING_SHEET.discipline).toBe("mechanical");
    const built = BOILER_SIZING_SHEET.build(EMPTY_MODEL, { options });
    expect(built).toEqual(spec);
  });

  it("refuses unknown options and invalid option payloads", () => {
    const unknown = boilerSizingInputsFromOptions({ design_load_mbh: 1200, boiler_type: "gas_condensing_hw", bogus_opt: 1 });
    expect("refused" in unknown && unknown.refused).toContain("bogus_opt");

    const bad = boilerSizingSheetSpec({ options: { design_load_mbh: -10, boiler_type: "gas_condensing_hw" } });
    expect("refused" in bad && bad.refused).toContain("design_load_mbh");
  });

  it("calc plugin example runs with zero errors", () => {
    const res = registry.run({ calc: BOILER_SIZING_CALC_ID, inputs: boilerSizingCalc.info.example });
    if (!res.ok) throw new Error(res.reason);
    expect(res.run.issues.filter((i) => i.severity === "error")).toEqual([]);
  });
});
