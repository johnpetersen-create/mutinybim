// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * Tests for `civil.gravity_sewer` (Ten States Standards Ch. 30 & ASCE MOP 60 /
 * WEF FD-5) and its live calculation sheet block.
 */
import { PackSet, installedFirstPartyPacks, runPackCalc } from "@permitzip/bim-pack";
import { calcSheetRowProblems, calcSheetTemplates } from "@permitzip/bim-kernel/calc-sheets";
import {
  GRAVITY_SEWER_ID,
  GRAVITY_SEWER_REFERENCES,
  GRAVITY_SEWER_SHEET,
  gravitySewerInputsFromOptions,
  gravitySewerSheetOptions,
  gravitySewerSheetSpec,
  solveGravitySewer,
  type GravitySewerDetail,
} from "../src";

const CIVIL_SET = PackSet.create(installedFirstPartyPacks());
const runCalc = (inputs: unknown) =>
  runPackCalc(CIVIL_SET, { calc: GRAVITY_SEWER_ID, inputs });

describe("civil.gravity_sewer solver & registry", () => {
  it("runs all 4 hand-worked reference cases deterministically through the calc registry", () => {
    expect(GRAVITY_SEWER_REFERENCES).toHaveLength(4);
    expect(GRAVITY_SEWER_REFERENCES.some((c) => c.edge)).toBe(true);

    for (const ref of GRAVITY_SEWER_REFERENCES) {
      const a = runCalc(ref.inputs);
      const b = runCalc(ref.inputs);
      if (!a.ok || !b.ok) throw new Error(a.ok ? (b.ok ? "" : b.reason) : a.reason);
      expect(a.run.runKey).toBe(b.run.runKey);
      expect(JSON.stringify(a.run)).toBe(JSON.stringify(b.run));
    }
  });

  it("passes 8 in collector main at 0.45% slope with 120,000 gpd ADF + Harmon peaking", () => {
    const res = runCalc({
      pipe_diameter_in: 8,
      slope_ft_per_ft: 0.0045,
      average_daily_flow_gpd: 120000,
      manning_n: 0.013,
    });
    if (!res.ok) throw new Error(res.reason);
    const d = res.run.detail as GravitySewerDetail;
    expect(d.flow.peakingFactor).toBeCloseTo(3.7476, 3);
    expect(d.flow.peakDesignFlowCfs).toBeCloseTo(0.6958, 3);
    expect(d.hydraulics.fullCapacityCfs).toBeCloseTo(0.8106, 3);
    expect(d.hydraulics.fullVelocityFps).toBeCloseTo(2.3222, 3);
    expect(d.hydraulics.depthRatio).toBeCloseTo(0.7137, 3);
    expect(d.hydraulics.peakVelocityFps).toBeCloseTo(2.6106, 3);
    expect(d.hydraulics.tractiveForcePsf).toBeCloseTo(0.0558, 4);
    expect(d.hydraulics.flowRegime).toBe("subcritical");
    expect(d.pipe.recommendedDiameterIn).toBe(8);
    expect(d.checks.minSlopeOk).toBe(true);
    expect(d.checks.capacityOk).toBe(true);
    expect(d.checks.minVelocityOk).toBe(true);
    expect(d.checks.maxVelocityOk).toBe(true);
    expect(d.checks.tractiveForceOk).toBe(true);
    expect(d.status).toBe("pass");
  });

  it("fails flat undersized 8 in sewer at 0.20% slope and recommends 10 in pipe", () => {
    const res = runCalc({
      pipe_diameter_in: 8,
      slope_ft_per_ft: 0.002,
      average_daily_flow_gpd: 90000,
    });
    if (!res.ok) throw new Error(res.reason);
    const d = res.run.detail as GravitySewerDetail;
    expect(d.checks.minSlopeOk).toBe(false);
    expect(d.checks.minVelocityOk).toBe(false);
    expect(d.checks.capacityOk).toBe(false);
    expect(d.checks.tractiveForceOk).toBe(false);
    expect(d.pipe.recommendedDiameterIn).toBe(10);
    expect(d.status).toBe("fail");
    expect(res.run.issues.filter((i) => i.severity === "error").length).toBeGreaterThanOrEqual(4);
  });

  it("passes 18 in trunk interceptor at 0.18% slope with 2.2 MGD peak flow (max d/D = 0.80)", () => {
    const res = runCalc({
      pipe_diameter_in: 18,
      slope_ft_per_ft: 0.0018,
      peak_design_flow_mgd: 2.2,
    });
    if (!res.ok) throw new Error(res.reason);
    const d = res.run.detail as GravitySewerDetail;
    expect(d.hydraulics.maxDepthRatio).toBe(0.8);
    expect(d.hydraulics.depthRatio).toBeCloseTo(0.6545, 3);
    expect(d.hydraulics.peakVelocityFps).toBeCloseTo(2.7775, 3);
    expect(d.hydraulics.tractiveForcePsf).toBeCloseTo(0.0487, 4);
    expect(d.pipe.minSlopeFtPerFt).toBeCloseTo(0.0012, 5);
    expect(d.status).toBe("pass");
  });

  it("flags steep 10 in hillside sewer (14% slope) for excessive velocity, supercritical flow, and >= 2.0 ft drop manhole", () => {
    const res = runCalc({
      pipe_diameter_in: 10,
      slope_ft_per_ft: 0.14,
      peak_design_flow_cfs: 4.5,
      drop_height_ft: 3.5,
    });
    if (!res.ok) throw new Error(res.reason);
    const d = res.run.detail as GravitySewerDetail;
    expect(d.hydraulics.peakVelocityFps).toBeGreaterThan(15.0);
    expect(d.hydraulics.flowRegime).toBe("supercritical");
    expect(d.hydraulics.froudeNumber).toBeGreaterThan(4.0);
    expect(d.checks.maxVelocityOk).toBe(false);
    expect(d.profile.dropManholeRequired).toBe(true);
    expect(d.status).toBe("fail");
    expect(res.run.issues.some((i) => i.severity === "error" && i.message.includes("maximum limit"))).toBe(true);
    expect(res.run.issues.some((i) => i.severity === "warning" && i.message.includes("drop pipe"))).toBe(true);
    expect(res.run.issues.some((i) => i.severity === "warning" && i.message.includes("Supercritical"))).toBe(true);
  });

  it("derives slope from inverts + run_length, handles population + I/I, cover check, and > 10 fps warning", () => {
    const derived = solveGravitySewer({
      design_population: 1500,
      infiltration_inflow_gpd: 25000,
      pipe_diameter_in: 10,
      upstream_invert_ft: 112.0,
      downstream_invert_ft: 110.5,
      run_length_ft: 300,
      cover_depth_ft: 2.2,
      min_cover_ft: 3.0,
    });
    expect(derived.detail.pipe.slopeSource).toBe("inverts");
    expect(derived.detail.pipe.slopeFtPerFt).toBeCloseTo(0.005, 6);
    expect(derived.detail.flow.infiltrationInflowGpd).toBe(25000);
    expect(derived.detail.checks.coverOk).toBe(false);
    expect(derived.detail.status).toBe("fail");

    // Steep slope giving V between 10 and 15 fps passes max velocity with abrasion/anchorage warning.
    const steepWarn = solveGravitySewer({
      pipe_diameter_in: 8,
      slope_ft_per_ft: 0.08,
      peak_design_flow_cfs: 2.0,
    });
    expect(steepWarn.detail.hydraulics.peakVelocityFps).toBeGreaterThan(10.0);
    expect(steepWarn.detail.hydraulics.peakVelocityFps).toBeLessThan(15.0);
    expect(steepWarn.detail.checks.maxVelocityOk).toBe(true);
    expect(steepWarn.issues.some((i) => i.severity === "warning" && i.message.includes("10.0 ft/s"))).toBe(true);
  });

  it("refuses conflicting flow modes, adverse invert slopes, and invalid velocity bounds", () => {
    // Missing flow entirely
    expect(runCalc({ pipe_diameter_in: 8, slope_ft_per_ft: 0.005 }).ok).toBe(false);

    // Mixing direct peak flow and ADF
    expect(
      runCalc({
        pipe_diameter_in: 8,
        slope_ft_per_ft: 0.005,
        peak_design_flow_cfs: 0.6,
        average_daily_flow_gpd: 100000,
      }).ok,
    ).toBe(false);

    // Mixing cfs and gpm direct peak flow
    expect(
      runCalc({
        pipe_diameter_in: 8,
        slope_ft_per_ft: 0.005,
        peak_design_flow_cfs: 0.6,
        peak_design_flow_gpm: 250,
      }).ok,
    ).toBe(false);

    // Adverse slope from inverts
    expect(
      runCalc({
        pipe_diameter_in: 8,
        upstream_invert_ft: 100.0,
        downstream_invert_ft: 101.0,
        run_length_ft: 200,
        peak_design_flow_cfs: 0.5,
      }).ok,
    ).toBe(false);

    // min_velocity_fps >= max_velocity_fps
    expect(
      runCalc({
        pipe_diameter_in: 8,
        slope_ft_per_ft: 0.005,
        peak_design_flow_cfs: 0.5,
        min_velocity_fps: 10,
        max_velocity_fps: 8,
      }).ok,
    ).toBe(false);
  });
});

describe("civil.gravity_sewer live calc sheet template", () => {
  it("registers cleanly in CALC_SHEET_POINT with zero conformance problems", () => {
    expect(calcSheetRowProblems([GRAVITY_SEWER_SHEET])).toEqual([]);
    const civilTemplates = calcSheetTemplates().filter((t) => t.discipline === "civil");
    expect(civilTemplates.some((t) => t.id === GRAVITY_SEWER_ID)).toBe(true);
  });

  it("round-trips options cleanly, produces pipe-free cells, and refuses unknown options", () => {
    const opts = gravitySewerSheetOptions(
      {
        pipe_diameter_in: 8,
        slope_ft_per_ft: 0.0045,
        average_daily_flow_gpd: 120000,
        cover_depth_ft: 4.5,
        drop_height_ft: 0.5,
        basis: "Collector Main | Phase 1",
      },
      "SS-1",
    );
    const parsed = gravitySewerInputsFromOptions(opts);
    expect("refused" in parsed).toBe(false);

    const spec = gravitySewerSheetSpec({ options: opts });
    expect("refused" in spec).toBe(false);
    if ("refused" in spec) return;
    expect(spec.title).toContain("SS-1");
    expect(spec.title).toContain("[PASS]");
    expect(spec.sections?.length).toBeGreaterThanOrEqual(2);
    for (const sec of spec.sections ?? []) {
      for (const row of sec.rows) {
        for (const cell of row) {
          expect(cell).not.toContain("|");
        }
      }
    }

    const refused = gravitySewerSheetSpec({
      options: { ...opts, bogus_option: 42 },
    });
    expect("refused" in refused).toBe(true);
    if ("refused" in refused) {
      expect(refused.refused).toContain("bogus_option");
    }
  });
});
