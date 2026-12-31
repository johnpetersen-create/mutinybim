// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 */
import { calcSheetRowProblems, evaluateCalcSheet, renderCalcSheet } from "@permitzip/bim-kernel/calc-sheets";
import { PackSet, runPackCalc } from "@permitzip/bim-pack";
import {
  BIORETENTION_BASIN_CALC,
  BIORETENTION_BASIN_CALC_ID,
  BIORETENTION_BASIN_EXAMPLE,
  BIORETENTION_BASIN_REFERENCES,
  BIORETENTION_BASIN_SHEET,
  BIORETENTION_BASIN_SHEET_ID,
  bioretentionBasinSheetOptions,
  bioretentionBasinSheetSpec,
  CIVIL_PACK,
  type BioretentionBasinResult,
} from "../src";

const SET = PackSet.create([CIVIL_PACK]);

function runCalc(inputs: Record<string, unknown>) {
  return runPackCalc(SET, { calc: BIORETENTION_BASIN_CALC_ID, inputs });
}

describe("civil.bioretention_basin calc engine", () => {
  it("exposes v1.0.0 metadata and 4 hand-worked reference cases including 1 edge case", () => {
    expect(BIORETENTION_BASIN_CALC.info.id).toBe("civil.bioretention_basin");
    expect(BIORETENTION_BASIN_CALC.info.version).toBe("1.0.0");
    expect(BIORETENTION_BASIN_REFERENCES).toHaveLength(4);
    expect(BIORETENTION_BASIN_REFERENCES.filter((r) => r.edge)).toHaveLength(1);
    expect(BIORETENTION_BASIN_CALC.info.references).toEqual({ count: 4, kinds: { hand: 4 }, edges: 1 });
  });

  it("passes the commercial parking lot full-infiltration bioretention benchmark", () => {
    const res = runCalc(BIORETENTION_BASIN_EXAMPLE);
    if (!res.ok) throw new Error(res.reason);
    const d = res.run.detail as BioretentionBasinResult;
    expect(d.status).toBe("PASS");
    expect(d.overallPass).toBe(true);
    expect(d.failedChecks).toEqual([]);
    expect(d.runoffCoefficientRv).toBeCloseTo(0.725, 4);
    expect(d.requiredWqvFt3).toBeCloseTo(4737.15, 2);
    expect(d.surfacePondingStorageFt3).toBeCloseTo(2205.43, 1);
    expect(d.mediaPoreStorageFt3).toBeCloseTo(1687.5, 2);
    expect(d.stoneReservoirStorageFt3).toBeCloseTo(1080.0, 2);
    expect(d.totalProvidedStorageFt3).toBeCloseTo(4972.93, 1);
    expect(d.storageRatio).toBeCloseTo(1.0498, 3);
    expect(d.darcyRequiredAreaSf).toBeCloseTo(1373.09, 1);
    expect(d.designSubsoilInfiltrationInPerHr).toBeCloseTo(1.2, 4);
    expect(d.underdrainRequired).toBe(false);
    expect(d.surfaceDraindownHr).toBeCloseTo(8.17, 2);
    expect(d.totalDraindownHr).toBeCloseTo(18.42, 2);
    expect(d.groundwaterSeparationFt).toBeCloseTo(3.25, 2);
    expect(d.checks).toEqual({
      storageOk: true,
      pondingDepthOk: true,
      surfaceDraindownOk: true,
      totalDraindownOk: true,
      underdrainCapacityOk: true,
      groundwaterSeparationOk: true,
      overflowOk: null,
    });
    // Every CalcValue key must be strictly alphabetical snake_case with zero digits.
    for (const val of res.run.values) {
      expect(val.key).toMatch(/^[a-z]+(?:_[a-z]+)*$/);
      expect(val.cite.length).toBeGreaterThan(0);
    }
  });

  it("auto-sizes basin_bottom_area_sf when omitted and satisfies WQv + Darcy", () => {
    const res = runCalc({
      facility_mode: "bioretention_full_infiltration",
      drainage_area_acres: 1.5,
      impervious_pct: 75,
      water_quality_rainfall_in: 1.2,
      subsoil_infiltration_in_per_hr: 2.4,
      water_table_depth_ft: 8.0,
    });
    if (!res.ok) throw new Error(res.reason);
    const d = res.run.detail as BioretentionBasinResult;
    expect(d.autoSized).toBe(true);
    expect(d.basinBottomAreaSf).toBe(2570);
    expect(d.storageRatio).toBeGreaterThanOrEqual(1.0);
    expect(d.overallPass).toBe(true);
  });

  it("supports drainage_area_sf, explicit required_wqv_ft3 override, and media_k_ft_per_day", () => {
    const bySf = runCalc({
      facility_mode: "bioretention_full_infiltration",
      drainage_area_sf: 43560,
      impervious_pct: 50,
      water_quality_rainfall_in: 1.0,
      basin_bottom_area_sf: 1200,
      media_k_ft_per_day: 4.0,
      subsoil_infiltration_in_per_hr: 2.0,
    });
    if (!bySf.ok) throw new Error(bySf.reason);
    const dSf = bySf.run.detail as BioretentionBasinResult;
    expect(dSf.drainageAreaAcres).toBeCloseTo(1.0, 5);
    expect(dSf.mediaKInPerHr).toBeCloseTo(2.0, 4);
    expect(dSf.requiredWqvFt3).toBeCloseTo(1815.0, 1);
    expect(dSf.checks.groundwaterSeparationOk).toBeNull();
    expect(bySf.run.issues.some((i) => i.severity === "info" && i.message.includes("water_table_depth_ft"))).toBe(true);

    const byOverride = runCalc({
      required_wqv_ft3: 2500,
      subsoil_infiltration_in_per_hr: 2.0,
    });
    if (!byOverride.ok) throw new Error(byOverride.reason);
    const dOv = byOverride.run.detail as BioretentionBasinResult;
    expect(dOv.wqvSource).toBe("override");
    expect(dOv.requiredWqvFt3).toBe(2500);
    expect(dOv.autoSized).toBe(true);
    expect(dOv.overallPass).toBe(true);
  });

  it("flags tight clay without underdrain as FAIL with underdrainRequired and slow draindown", () => {
    const res = runCalc({
      facility_mode: "bioretention_full_infiltration",
      drainage_area_acres: 1.0,
      impervious_pct: 80,
      water_quality_rainfall_in: 1.2,
      basin_bottom_area_sf: 1200,
      subsoil_infiltration_in_per_hr: 0.2,
      max_total_drain_hr: 72,
    });
    if (!res.ok) throw new Error(res.reason);
    const d = res.run.detail as BioretentionBasinResult;
    expect(d.status).toBe("FAIL");
    expect(d.underdrainRequired).toBe(true);
    expect(d.checks.underdrainCapacityOk).toBe(false);
    expect(d.checks.storageOk).toBe(false);
    expect(d.checks.surfaceDraindownOk).toBe(false);
    expect(d.checks.totalDraindownOk).toBe(false);
    expect(d.totalDraindownHr).toBeGreaterThan(72);
  });

  it("evaluates urban planter with perforated underdrain and overflow weir (pass & undersized fail)", () => {
    const pass = runCalc({
      facility_mode: "bioretention_underdrain",
      drainage_area_acres: 0.5,
      impervious_pct: 90,
      water_quality_rainfall_in: 1.0,
      basin_bottom_area_sf: 1200,
      side_slope_h_to_v: 0,
      ponding_depth_ft: 0.5,
      media_depth_ft: 2.0,
      stone_depth_ft: 1.0,
      subsoil_infiltration_in_per_hr: 0.15,
      underdrain_dia_in: 6,
      underdrain_slope_pct: 0.5,
      overflow_weir_length_ft: 3.0,
      peak_inflow_cfs: 2.5,
      overflow_head_ft: 0.5,
      water_table_depth_ft: 7.0,
    });
    if (!pass.ok) throw new Error(pass.reason);
    const dPass = pass.run.detail as BioretentionBasinResult;
    expect(dPass.status).toBe("PASS");
    expect(dPass.underdrainRequired).toBe(true);
    expect(dPass.underdrainProvided).toBe(true);
    expect(dPass.checks.underdrainCapacityOk).toBe(true);
    expect(dPass.checks.overflowOk).toBe(true);
    expect(dPass.overflowCapacityCfs).toBeCloseTo(3.532, 2);

    const failWeir = runCalc({
      facility_mode: "bioretention_underdrain",
      drainage_area_acres: 0.5,
      impervious_pct: 90,
      water_quality_rainfall_in: 1.0,
      basin_bottom_area_sf: 1200,
      side_slope_h_to_v: 0,
      ponding_depth_ft: 0.5,
      media_depth_ft: 2.0,
      stone_depth_ft: 1.0,
      subsoil_infiltration_in_per_hr: 0.15,
      underdrain_dia_in: 4,
      underdrain_slope_pct: 0.5,
      overflow_weir_length_ft: 1.0,
      peak_inflow_cfs: 5.0,
      overflow_head_ft: 0.5,
    });
    if (!failWeir.ok) throw new Error(failWeir.reason);
    const dFail = failWeir.run.detail as BioretentionBasinResult;
    expect(dFail.status).toBe("FAIL");
    expect(dFail.checks.overflowOk).toBe(false);
    expect(dFail.failedChecks).toContain("overflow_weir");
  });

  it("supports infiltration_basin mode (0 ft media, 2.0 ft max ponding) and catches excessive ponding depth", () => {
    const basin = runCalc({
      facility_mode: "infiltration_basin",
      drainage_area_acres: 1.0,
      impervious_pct: 60,
      water_quality_rainfall_in: 1.0,
      ponding_depth_ft: 1.5,
      subsoil_infiltration_in_per_hr: 3.0,
      water_table_depth_ft: 7.0,
    });
    if (!basin.ok) throw new Error(basin.reason);
    const dBasin = basin.run.detail as BioretentionBasinResult;
    expect(dBasin.mediaDepthFt).toBe(0);
    expect(dBasin.stoneDepthFt).toBe(0);
    expect(dBasin.maxPondingDepthFt).toBe(2.0);
    expect(dBasin.overallPass).toBe(true);

    const tooDeep = runCalc({
      ...BIORETENTION_BASIN_EXAMPLE,
      ponding_depth_ft: 1.5,
    });
    if (!tooDeep.ok) throw new Error(tooDeep.reason);
    const dDeep = tooDeep.run.detail as BioretentionBasinResult;
    expect(dDeep.checks.pondingDepthOk).toBe(false);
    expect(dDeep.status).toBe("FAIL");
  });

  it("refuses mutually exclusive or incomplete inputs cleanly", () => {
    expect(runCalc({ drainage_area_acres: 1, drainage_area_sf: 43560, impervious_pct: 50, subsoil_infiltration_in_per_hr: 2 }).ok).toBe(false);
    expect(runCalc({ subsoil_infiltration_in_per_hr: 2 }).ok).toBe(false);
    expect(runCalc({ required_wqv_ft3: 1000, media_k_in_per_hr: 1.5, media_k_ft_per_day: 3.0, subsoil_infiltration_in_per_hr: 2 }).ok).toBe(false);
    expect(runCalc({ required_wqv_ft3: 1000, facility_mode: "bioretention_full_infiltration", media_depth_ft: 0, subsoil_infiltration_in_per_hr: 2 }).ok).toBe(false);
    expect(runCalc({ required_wqv_ft3: 1000, peak_inflow_cfs: 3.0, subsoil_infiltration_in_per_hr: 2 }).ok).toBe(false);
  });
});

describe("civil.bioretention_basin live calc sheet block", () => {
  it("passes CalcSheetTemplateRow conformance and renders pipe-free, token-free tables", () => {
    expect(BIORETENTION_BASIN_SHEET.id).toBe(BIORETENTION_BASIN_SHEET_ID);
    expect(calcSheetRowProblems([BIORETENTION_BASIN_SHEET])).toEqual([]);
    const built = bioretentionBasinSheetOptions(BIORETENTION_BASIN_EXAMPLE);
    expect("refused" in built).toBe(false);
    if ("refused" in built) return;

    const spec = bioretentionBasinSheetSpec({ options: built.options });
    expect("refused" in spec).toBe(false);
    if ("refused" in spec) return;

    for (const sec of spec.sections ?? []) {
      for (const h of sec.headers) {
        expect(h).not.toContain("|");
        expect(h).not.toContain("\n");
      }
      for (const row of sec.rows) {
        for (const cell of row) {
          expect(cell).not.toContain("|");
          expect(cell).not.toContain("\n");
          expect(cell).not.toMatch(/\{[a-zA-Z0-9_]+\}/);
        }
      }
    }

    const evaluated = evaluateCalcSheet({ elements: {} }, spec, { tables: { table: () => null }, limits: {} });
    expect("refused" in evaluated).toBe(false);
    if ("refused" in evaluated) return;
    expect(evaluated.values.storage_ratio).toBeCloseTo(1.05, 1);
    expect(evaluated.values.total_storage).toBeCloseTo(4972.9, 0);
    const rendered = renderCalcSheet(spec, evaluated);
    expect(rendered.text).toContain("PASS");
    expect(rendered.text).not.toMatch(/\{[a-zA-Z0-9_]+\}/);
  });

  it("refuses unknown block options by name", () => {
    const refused = bioretentionBasinSheetSpec({
      options: { ...BIORETENTION_BASIN_EXAMPLE, badOptionName: 123 },
    });
    expect("refused" in refused && refused.refused).toContain("badOptionName");
  });
});
