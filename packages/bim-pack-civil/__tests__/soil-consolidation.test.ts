// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * Unit tests for `civil.soil_consolidation` (v1.0.0) and its live calculation
 * sheet block (`CALC_SHEET_POINT`) per USACE EM 1110-1-1904 & FHWA GEC-5.
 */
import { calcSheetRowProblems, calcSheetTemplates, evaluateCalcSheet, renderCalcSheet } from "@permitzip/bim-kernel/calc-sheets";
import { installedFirstPartyPacks, PackSet, runPackCalc, withPackSet } from "@permitzip/bim-pack";
import {
  boussinesqCenterInfluenceFactor,
  SOIL_CONSOLIDATION_CALC_ID,
  SOIL_CONSOLIDATION_REFERENCES,
  SOIL_CONSOLIDATION_SHEET,
  SOIL_CONSOLIDATION_SHEET_ID,
  soilConsolidationSheetOptions,
  soilConsolidationSheetSpec,
  terzaghiDegreeOfConsolidation,
  terzaghiTimeFactorForDegree,
  twoToOneInfluenceFactor,
  type SoilConsolidationDetail,
  type SoilConsolidationInput,
} from "../src";

const set = PackSet.create(installedFirstPartyPacks());

function runCalc(inputs: Record<string, unknown>) {
  return runPackCalc(set, { calc: SOIL_CONSOLIDATION_CALC_ID, inputs });
}

describe("civil.soil_consolidation — Terzaghi 1D math & stress distribution", () => {
  it("matches exact Terzaghi Fourier series benchmarks Tv(50%) = 0.197 and Tv(90%) = 0.848", () => {
    expect(terzaghiDegreeOfConsolidation(0)).toBe(0);
    expect(terzaghiTimeFactorForDegree(0.5)).toBeCloseTo(0.19673, 4);
    expect(terzaghiTimeFactorForDegree(0.9)).toBeCloseTo(0.84809, 4);
    expect(terzaghiDegreeOfConsolidation(0.196731)).toBeCloseTo(0.5, 4);
    expect(terzaghiDegreeOfConsolidation(0.848085)).toBeCloseTo(0.9, 4);
    // Round-trip accuracy across full consolidation range
    for (const u of [0.05, 0.2, 0.5, 0.75, 0.9, 0.95, 0.99]) {
      const tv = terzaghiTimeFactorForDegree(u);
      expect(terzaghiDegreeOfConsolidation(tv)).toBeCloseTo(u, 6);
    }
  });

  it("computes 2:1 and Boussinesq/Newmark rectangular footing center stress influence factors", () => {
    // 10 ft x 10 ft footing at z = 10 ft:
    // 2:1 -> (10*10) / (20*20) = 0.25
    expect(twoToOneInfluenceFactor(10, 10, 10)).toBeCloseTo(0.25, 6);
    // Boussinesq center under square B/z = 1 -> m = n = 0.5 -> I_center = 4 * 0.08403 = 0.3361
    expect(boussinesqCenterInfluenceFactor(10, 10, 10)).toBeCloseTo(0.3361, 3);
    // Shallow depth (m = n = 2.0, where m^2 + n^2 + 1 = 9 < m^2*n^2 = 16 -> branch shift +pi!)
    const iShallow = boussinesqCenterInfluenceFactor(20, 20, 5);
    expect(iShallow).toBeGreaterThan(0.9);
    expect(iShallow).toBeLessThan(1.0);
    // Depth z = 0 -> I = 1.0
    expect(twoToOneInfluenceFactor(10, 10, 0)).toBe(1);
    expect(boussinesqCenterInfluenceFactor(10, 10, 0)).toBe(1);
  });
});

describe("civil.soil_consolidation — 3-case settlement, Skempton-Bjerrum, creep & surcharge", () => {
  it("runs all 4 hand-worked reference cases pinned to v1.0.0", () => {
    expect(SOIL_CONSOLIDATION_REFERENCES).toHaveLength(4);
    expect(SOIL_CONSOLIDATION_REFERENCES.filter((r) => r.edge)).toHaveLength(1);
    for (const ref of SOIL_CONSOLIDATION_REFERENCES) {
      expect(ref.version).toBe("1.0.0");
      const r = runCalc(ref.inputs as Record<string, unknown>);
      expect(r.ok).toBe(true);
    }
  });

  it("evaluates Skempton-Bjerrum 3D pore-pressure correction factor mu", () => {
    const r = runCalc({
      layer_thickness_ft: 20,
      initial_void_ratio: 1.1,
      compression_index_cc: 0.35,
      initial_effective_stress_psf: 1200,
      delta_stress_psf: 800,
      skempton_bjerrum_mu: 0.7,
      drainage: "double",
      cv_ft2_per_day: 0.08,
      allowable_total_settlement_in: 12,
    });
    if (!r.ok) throw new Error(r.reason);
    const d = r.run.detail as SoilConsolidationDetail;
    expect(d.primarySettlementIn).toBeCloseTo(8.8739, 3);
    expect(d.skemptonCorrectedSettlementIn).toBeCloseTo(8.8739 * 0.7, 3);
    expect(d.totalSettlementIn).toBeCloseTo(d.skemptonCorrectedSettlementIn, 3);
  });

  it("supports footing stress distribution via both 2:1 and Boussinesq center methods", () => {
    const base = {
      layer_thickness_ft: 10,
      initial_void_ratio: 0.85,
      compression_index_cc: 0.28,
      initial_effective_stress_psf: 1200,
      footing_pressure_psf: 3000,
      footing_width_ft: 10,
      footing_length_ft: 10,
      depth_below_footing_ft: 10,
      drainage: "double",
      cv_ft2_per_day: 0.1,
      allowable_total_settlement_in: 6,
    };
    const r2to1 = runCalc({ ...base, stress_distribution_method: "two_to_one" });
    const rBouss = runCalc({ ...base, stress_distribution_method: "boussinesq_center" });
    if (!r2to1.ok) throw new Error(r2to1.reason);
    if (!rBouss.ok) throw new Error(rBouss.reason);
    const d1 = r2to1.run.detail as SoilConsolidationDetail;
    const d2 = rBouss.run.detail as SoilConsolidationDetail;
    expect(d1.deltaStressPsf).toBeCloseTo(750, 1);
    expect(d2.deltaStressPsf).toBeCloseTo(1008.3, 0);
    expect(d2.primarySettlementIn).toBeGreaterThan(d1.primarySettlementIn);
  });

  it("flags surcharge_recommended when post-construction residual settlement exceeds allowable_residual_settlement_in", () => {
    const r = runCalc({
      layer_thickness_ft: 20,
      initial_void_ratio: 1.1,
      compression_index_cc: 0.35,
      initial_effective_stress_psf: 1200,
      delta_stress_psf: 800,
      drainage: "double",
      cv_ft2_per_day: 0.08,
      elapsed_time_years: 1.0,
      allowable_total_settlement_in: 12.0,
      allowable_residual_settlement_in: 1.5,
    });
    if (!r.ok) throw new Error(r.reason);
    const d = r.run.detail as SoilConsolidationDetail;
    expect(d.totalSettlementOk).toBe(true);
    expect(d.residualSettlementOk).toBe(false);
    expect(d.surchargeRecommended).toBe(true);
    expect(d.status).toBe("FAIL");
    expect(d.failedChecks).toEqual(["residual_settlement"]);
  });

  it("refuses invalid or contradictory stress and overconsolidation inputs fail-closed", () => {
    // Missing both delta_stress_psf and footing stress
    expect(
      runCalc({
        layer_thickness_ft: 10,
        initial_void_ratio: 0.9,
        compression_index_cc: 0.3,
        initial_effective_stress_psf: 1000,
        cv_ft2_per_day: 0.1,
      }).ok,
    ).toBe(false);

    // Both delta_stress_psf and footing_pressure_psf provided
    expect(
      runCalc({
        layer_thickness_ft: 10,
        initial_void_ratio: 0.9,
        compression_index_cc: 0.3,
        initial_effective_stress_psf: 1000,
        delta_stress_psf: 500,
        footing_pressure_psf: 2000,
        footing_width_ft: 8,
        depth_below_footing_ft: 8,
        cv_ft2_per_day: 0.1,
      }).ok,
    ).toBe(false);

    // Overconsolidated (sigma'_p > sigma'_v0) without Cr
    expect(
      runCalc({
        layer_thickness_ft: 10,
        initial_void_ratio: 0.9,
        compression_index_cc: 0.3,
        initial_effective_stress_psf: 1000,
        preconsolidation_pressure_psf: 2500,
        delta_stress_psf: 500,
        cv_ft2_per_day: 0.1,
      }).ok,
    ).toBe(false);

    // Cr > Cc refused
    expect(
      runCalc({
        layer_thickness_ft: 10,
        initial_void_ratio: 0.9,
        compression_index_cc: 0.2,
        recompression_index_cr: 0.3,
        initial_effective_stress_psf: 1000,
        preconsolidation_pressure_psf: 2500,
        delta_stress_psf: 500,
        cv_ft2_per_day: 0.1,
      }).ok,
    ).toBe(false);
  });
});

describe("civil.soil_consolidation — live calculation sheet block (CALC_SHEET_POINT)", () => {
  it("is registered on CALC_SHEET_POINT under civil with zero conformance problems", () => {
    const templates = withPackSet(set, () => calcSheetTemplates());
    expect(templates.some((t) => t.id === SOIL_CONSOLIDATION_SHEET_ID && t.discipline === "civil")).toBe(true);
    expect(calcSheetRowProblems([SOIL_CONSOLIDATION_SHEET])).toEqual([]);
  });

  it("evaluates cleanly with pipe-free cells, single-line headers, and zero unresolved tokens", () => {
    const sample: SoilConsolidationInput = {
      mark: "B-1 | North",
      layer_thickness_ft: 20,
      initial_void_ratio: 1.1,
      compression_index_cc: 0.35,
      initial_effective_stress_psf: 1200,
      delta_stress_psf: 800,
      drainage: "double",
      cv_ft2_per_day: 0.08,
      elapsed_time_years: 1.0,
      allowable_total_settlement_in: 12.0,
    };
    const encoded = soilConsolidationSheetOptions(sample);
    if ("refused" in encoded) throw new Error(encoded.refused);
    const spec = soilConsolidationSheetSpec({ options: encoded.options });
    if ("refused" in spec) throw new Error(spec.refused);

    // Every section header is single-line, every cell is pipe-free, zero unresolved tokens
    for (const sec of spec.sections ?? []) {
      for (const h of sec.headers) {
        expect(h).not.toContain("\n");
        expect(h).not.toContain("|");
      }
      for (const row of sec.rows) {
        for (const cell of row) {
          expect(cell).not.toContain("|");
          expect(cell).not.toContain("\n");
          expect(cell).not.toMatch(/\{[a-z_]+\}/);
        }
      }
    }

    const evaluated = evaluateCalcSheet({ elements: {} }, spec, { tables: { table: () => null }, limits: {} });
    if ("refused" in evaluated) throw new Error(evaluated.refused);
    expect(evaluated.values.total_settlement).toBeCloseTo(8.874, 2);
    expect(renderCalcSheet(spec, evaluated).text).toContain("PASS");
  });

  it("refuses unknown block options cleanly", () => {
    const res = soilConsolidationSheetSpec({
      options: { layer_thickness_ft: 10, bogus_key: 42 },
    });
    expect("refused" in res && res.refused).toContain("bogus_key");
  });
});
