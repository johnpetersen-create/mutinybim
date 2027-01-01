/**
 * @jest-environment node
 */
import { builtinCalcRegistry, compareReferenceCase } from "@permitzip/bim-calc";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, type ModelState } from "@permitzip/bim-kernel";
import { evaluateCalcSheet, renderCalcSheet } from "@permitzip/bim-kernel/calc-sheets";
import {
  CHILLER_PLANT_CALC_ID,
  CHILLER_PLANT_REFERENCES,
  CHILLER_PLANT_SHEET,
  chillerPlantCalc,
  chillerPlantInputsFromOptions,
  chillerPlantInputSchema,
  chillerPlantSheetOptions,
  chillerPlantSheetSpec,
  computeIplvEer,
  computeIplvKwPerTon,
  lookupAshrae901ChillerLimit,
  propyleneGlycolProperties,
  runChillerPlant,
  type ChillerPlantResult,
} from "../src";

installFirstPartyAddOns();
const registry = builtinCalcRegistry();
const EMPTY_MODEL: ModelState = { modelId: "m-test", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };

describe("mech.chiller_plant — ASHRAE Ch. 43, AHRI 550/590 & 90.1-2022 Table 6.8.1-3", () => {
  it("matches every hand-worked reference case pinned to 1.0.0", () => {
    expect(CHILLER_PLANT_REFERENCES.length).toBeGreaterThanOrEqual(4);
    for (const ref of CHILLER_PLANT_REFERENCES) {
      expect(ref.version).toBe("1.0.0");
      const r = registry.run({ calc: ref.calc, inputs: ref.inputs });
      if (!r.ok) throw new Error(`${ref.label}: ${r.reason}`);
      const mismatches = compareReferenceCase(ref, r.run.values);
      expect(mismatches).toEqual([]);
    }
  });

  it("satisfies exact algebraic equivalence between AHRI 550/590 4-point kW/ton and 4-point EER IPLV", () => {
    const kw = [0.56, 0.44, 0.34, 0.28] as const;
    const eer = kw.map((v) => 12 / v) as [number, number, number, number];
    const iplvKw = computeIplvKwPerTon(kw[0], kw[1], kw[2], kw[3]);
    const iplvEer = computeIplvEer(eer[0], eer[1], eer[2], eer[3]);
    expect(12 / iplvEer).toBeCloseTo(iplvKw, 10);

    const runKw = runChillerPlant(
      chillerPlantInputSchema.parse({
        design_cooling_tons: 1000,
        redundancy: "N+1",
        chiller_count: 3,
        chiller_type: "water_cooled_centrifugal",
        compliance_path: "path_b",
        kw_per_ton_100: kw[0],
        kw_per_ton_75: kw[1],
        kw_per_ton_50: kw[2],
        kw_per_ton_25: kw[3],
      }),
    );
    const runEer = runChillerPlant(
      chillerPlantInputSchema.parse({
        design_cooling_tons: 1000,
        redundancy: "N+1",
        chiller_count: 3,
        chiller_type: "water_cooled_centrifugal",
        compliance_path: "path_b",
        eer_100: eer[0],
        eer_75: eer[1],
        eer_50: eer[2],
        eer_25: eer[3],
      }),
    );
    expect(runKw.detail.iplvKwPerTon).toBeCloseTo(runEer.detail.iplvKwPerTon, 10);
    expect(runKw.detail.iplvEer).toBeCloseTo(runEer.detail.iplvEer, 10);
    expect(runKw.detail.iplvCop).toBeCloseTo(runEer.detail.iplvCop, 10);
    expect(runKw.detail.fullLoadCop).toBeCloseTo(runEer.detail.fullLoadCop, 10);
  });

  it("looks up every ASHRAE 90.1-2022 Table 6.8.1-3 bracket for air-cooled, positive displacement, and centrifugal chillers", () => {
    // Air-cooled (< 150 and >= 150 tons)
    expect(lookupAshrae901ChillerLimit("air_cooled_with_condenser", 100, "path_a")).toMatchObject({ flLimit: 10.1, iplvLimit: 13.7, metric: "eer" });
    expect(lookupAshrae901ChillerLimit("air_cooled_with_condenser", 100, "path_b")).toMatchObject({ flLimit: 9.7, iplvLimit: 15.8, metric: "eer" });
    expect(lookupAshrae901ChillerLimit("air_cooled_with_condenser", 150, "path_a")).toMatchObject({ flLimit: 10.1, iplvLimit: 14.0, metric: "eer" });
    expect(lookupAshrae901ChillerLimit("air_cooled_with_condenser", 250, "path_b")).toMatchObject({ flLimit: 9.7, iplvLimit: 16.1, metric: "eer" });

    // Water-cooled positive displacement (< 75, 75-150, 150-300, 300-600, >= 600)
    expect(lookupAshrae901ChillerLimit("water_cooled_positive_displacement", 50, "path_a")).toMatchObject({ flLimit: 0.75, iplvLimit: 0.6 });
    expect(lookupAshrae901ChillerLimit("water_cooled_positive_displacement", 50, "path_b")).toMatchObject({ flLimit: 0.78, iplvLimit: 0.5 });
    expect(lookupAshrae901ChillerLimit("water_cooled_positive_displacement", 100, "path_a")).toMatchObject({ flLimit: 0.72, iplvLimit: 0.56 });
    expect(lookupAshrae901ChillerLimit("water_cooled_positive_displacement", 100, "path_b")).toMatchObject({ flLimit: 0.75, iplvLimit: 0.49 });
    expect(lookupAshrae901ChillerLimit("water_cooled_positive_displacement", 200, "path_a")).toMatchObject({ flLimit: 0.66, iplvLimit: 0.54 });
    expect(lookupAshrae901ChillerLimit("water_cooled_positive_displacement", 200, "path_b")).toMatchObject({ flLimit: 0.68, iplvLimit: 0.44 });
    expect(lookupAshrae901ChillerLimit("water_cooled_positive_displacement", 400, "path_a")).toMatchObject({ flLimit: 0.61, iplvLimit: 0.52 });
    expect(lookupAshrae901ChillerLimit("water_cooled_positive_displacement", 400, "path_b")).toMatchObject({ flLimit: 0.625, iplvLimit: 0.41 });
    expect(lookupAshrae901ChillerLimit("water_cooled_positive_displacement", 700, "path_a")).toMatchObject({ flLimit: 0.56, iplvLimit: 0.5 });
    expect(lookupAshrae901ChillerLimit("water_cooled_positive_displacement", 700, "path_b")).toMatchObject({ flLimit: 0.585, iplvLimit: 0.38 });

    // Water-cooled centrifugal (< 150, 150-300, 300-400, 400-600, >= 600)
    expect(lookupAshrae901ChillerLimit("water_cooled_centrifugal", 120, "path_a")).toMatchObject({ flLimit: 0.61, iplvLimit: 0.55 });
    expect(lookupAshrae901ChillerLimit("water_cooled_centrifugal", 120, "path_b")).toMatchObject({ flLimit: 0.695, iplvLimit: 0.44 });
    expect(lookupAshrae901ChillerLimit("water_cooled_centrifugal", 250, "path_a")).toMatchObject({ flLimit: 0.61, iplvLimit: 0.55 });
    expect(lookupAshrae901ChillerLimit("water_cooled_centrifugal", 250, "path_b")).toMatchObject({ flLimit: 0.635, iplvLimit: 0.4 });
    expect(lookupAshrae901ChillerLimit("water_cooled_centrifugal", 350, "path_a")).toMatchObject({ flLimit: 0.56, iplvLimit: 0.52 });
    expect(lookupAshrae901ChillerLimit("water_cooled_centrifugal", 350, "path_b")).toMatchObject({ flLimit: 0.595, iplvLimit: 0.39 });
    expect(lookupAshrae901ChillerLimit("water_cooled_centrifugal", 500, "path_a")).toMatchObject({ flLimit: 0.56, iplvLimit: 0.5 });
    expect(lookupAshrae901ChillerLimit("water_cooled_centrifugal", 500, "path_b")).toMatchObject({ flLimit: 0.585, iplvLimit: 0.38 });
    expect(lookupAshrae901ChillerLimit("water_cooled_centrifugal", 800, "path_a")).toMatchObject({ flLimit: 0.56, iplvLimit: 0.5 });
    expect(lookupAshrae901ChillerLimit("water_cooled_centrifugal", 800, "path_b")).toMatchObject({ flLimit: 0.585, iplvLimit: 0.38 });
  });

  it("handles 3x50% redundancy, diversity_factor, explicit per_chiller_tons check, and undersized plant refusal", () => {
    const sized = runChillerPlant(
      chillerPlantInputSchema.parse({
        design_cooling_tons: 1200,
        diversity_factor: 0.85,
        redundancy: "3x50%",
        chiller_type: "water_cooled_centrifugal",
        compliance_path: "path_a",
        full_load_kw_per_ton: 0.55,
        iplv_kw_per_ton: 0.48,
      }),
    );
    expect(sized.detail.netDesignTons).toBeCloseTo(1020, 4);
    expect(sized.detail.totalChillers).toBe(3);
    expect(sized.detail.activeChillers).toBe(2);
    expect(sized.detail.standbyChillers).toBe(1);
    expect(sized.detail.perChillerTons).toBeCloseTo(510, 4);
    expect(sized.detail.firmCapacityTons).toBeCloseTo(1020, 4);
    expect(sized.detail.firmCapacityRatio).toBeCloseTo(1.0, 4);
    expect(sized.detail.passes).toBe(true);

    // Undersized explicit per_chiller_tons fails capacity check
    const undersized = runChillerPlant(
      chillerPlantInputSchema.parse({
        design_cooling_tons: 600,
        redundancy: "N",
        chiller_count: 2,
        per_chiller_tons: 250,
        chiller_type: "water_cooled_centrifugal",
        compliance_path: "path_a",
        full_load_kw_per_ton: 0.58,
        iplv_kw_per_ton: 0.52,
      }),
    );
    expect(undersized.detail.capacityAdequate).toBe(false);
    expect(undersized.detail.passes).toBe(false);
    expect(undersized.issues.some((i) => i.severity === "error" && i.message.includes("below net design cooling load"))).toBe(true);
  });

  it("emits high-ambient derating warning for air-cooled chillers above 95 °F and freeze warning for <38 °F pure water", () => {
    const hot = runChillerPlant(
      chillerPlantInputSchema.parse({
        design_cooling_tons: 200,
        redundancy: "N",
        chiller_count: 1,
        chiller_type: "air_cooled_with_condenser",
        compliance_path: "path_b",
        full_load_eer: 9.8,
        iplv_eer: 16.5,
        ambient_db_f: 105,
        chw_supply_f: 36,
        chw_return_f: 48,
        glycol_pct: 0,
        voltage_v: 480,
      }),
    );
    expect(hot.detail.cwGpmPerTon).toBeNull();
    expect(hot.detail.plantCwGpm).toBeNull();
    expect(hot.detail.highAmbientDerateApplies).toBe(true);
    expect(hot.detail.ratingBasis).toBe("NPLV");
    expect(hot.detail.peakKva).toBeNull();
    expect(hot.detail.peakAmps3Ph).toBeNull();
    expect(hot.issues.some((i) => i.severity === "warning" && i.message.includes("95 °F"))).toBe(true);
    expect(hot.issues.some((i) => i.severity === "warning" && i.message.includes("freeze-protection"))).toBe(true);
    expect(hot.issues.some((i) => i.severity === "warning" && i.message.includes("without power_factor"))).toBe(true);
  });

  it("interpolates aqueous propylene glycol properties across 0–50%", () => {
    const w = propyleneGlycolProperties(0);
    expect(w.fluidFactor).toBeCloseTo(500, 4);
    const pg25 = propyleneGlycolProperties(25);
    expect(pg25.specificGravity).toBeCloseTo((1.017 + 1.026) / 2, 4);
    expect(pg25.specificHeatBtuLbF).toBeCloseTo((0.94 + 0.916) / 2, 4);
    const pg50 = propyleneGlycolProperties(50);
    expect(pg50.fluidFactor).toBeCloseTo(500 * 1.041 * 0.834, 2);
  });

  it("refuses malformed, conflicting, or partial efficiency/load inputs cleanly", () => {
    expect(chillerPlantInputSchema.safeParse({ chiller_type: "water_cooled_centrifugal", full_load_kw_per_ton: 0.55, iplv_kw_per_ton: 0.45 }).success).toBe(false);
    expect(
      chillerPlantInputSchema.safeParse({
        design_cooling_tons: 500,
        design_cooling_mbh: 6000,
        chiller_type: "water_cooled_centrifugal",
        full_load_kw_per_ton: 0.55,
        iplv_kw_per_ton: 0.45,
      }).success,
    ).toBe(false);
    expect(
      chillerPlantInputSchema.safeParse({
        design_cooling_tons: 500,
        redundancy: "2x67%",
        chiller_count: 3,
        chiller_type: "water_cooled_centrifugal",
        full_load_kw_per_ton: 0.55,
        iplv_kw_per_ton: 0.45,
      }).success,
    ).toBe(false);
    expect(
      chillerPlantInputSchema.safeParse({
        design_cooling_tons: 500,
        chiller_type: "water_cooled_centrifugal",
        kw_per_ton_100: 0.55,
        kw_per_ton_75: 0.44,
      }).success,
    ).toBe(false);
    expect(
      chillerPlantInputSchema.safeParse({
        design_cooling_tons: 500,
        chiller_type: "water_cooled_centrifugal",
        full_load_kw_per_ton: 0.55,
        iplv_kw_per_ton: 0.45,
        full_load_eer: 21,
        iplv_eer: 26,
      }).success,
    ).toBe(false);
    expect(
      chillerPlantInputSchema.safeParse({
        design_cooling_tons: 500,
        chiller_type: "water_cooled_centrifugal",
        full_load_kw_per_ton: 0.55,
        iplv_kw_per_ton: 0.45,
        chw_supply_f: 56,
        chw_return_f: 44,
      }).success,
    ).toBe(false);
  });

  it("renders a live CALC_SHEET_POINT block matching runChillerPlant and sanitizes pipe characters", () => {
    const opts = chillerPlantSheetOptions(
      {
        design_cooling_tons: 1000,
        redundancy: "N+1",
        chiller_count: 3,
        chiller_type: "water_cooled_centrifugal",
        compliance_path: "path_b",
        kw_per_ton_100: 0.56,
        kw_per_ton_75: 0.44,
        kw_per_ton_50: 0.34,
        kw_per_ton_25: 0.28,
        power_factor: 0.92,
        voltage_v: 480,
      },
      "CHW Plant | North Wing",
    );
    expect(opts.mark).toBe("CHW Plant / North Wing");
    const spec = chillerPlantSheetSpec({ options: opts });
    if ("refused" in spec) throw new Error(spec.refused);
    expect(spec.title).not.toContain("|");
    expect(spec.title).toContain("CHW Plant / North Wing");
    const ev = evaluateCalcSheet(EMPTY_MODEL, spec, { tables: { table: () => null }, limits: {} });
    if ("refused" in ev) throw new Error(ev.refused);
    expect(ev.missing).toEqual([]);
    expect(ev.values.installed_tons).toBeCloseTo(1500, 2);
    expect(ev.values.peak_kw).toBeCloseTo(560, 2);
    expect(ev.values.plant_chw_gpm).toBeCloseTo(2000, 2);
    const rendered = renderCalcSheet(spec, ev);
    expect(rendered.text).toContain("ASHRAE 90.1-2022 Table 6.8.1-3");
    expect(rendered.text).toContain("PASS");

    // Refuses unknown sheet options
    const bad = chillerPlantInputsFromOptions({ ...opts, bogus_opt: 42 });
    expect("refused" in bad && bad.refused).toContain("bogus_opt");

    // Registered CalcSheetTemplateRow builds identically
    const fromTemplate = CHILLER_PLANT_SHEET.build(EMPTY_MODEL, { options: opts });
    expect(fromTemplate).toEqual(spec);

    // Calc plugin matches direct example run
    const r = registry.run({ calc: CHILLER_PLANT_CALC_ID, inputs: chillerPlantCalc.info.example });
    if (!r.ok) throw new Error(r.reason);
    const detail = r.run.detail as ChillerPlantResult;
    expect(detail.passes).toBe(true);
    expect(detail.peakKw).toBeCloseTo(560, 2);
  });
});
