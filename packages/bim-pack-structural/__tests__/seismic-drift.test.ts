// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * `struct.asce7_seismic_drift` (#76, #2318) through the real registry
 * (`runPackCalc`) with the first-party set in force, plus its live calculation
 * sheet block (`CALC_SHEET_POINT`).
 *
 * Covers ASCE/SEI 7-22 §12.8.6 (Eq. 12.8-15 amplified deflection δ_x, story
 * drift Δ_x, drift ratio Δ_x/h_sx), Table 12.12-1 allowable story drift Δ_a,
 * and §12.8.7 P-Delta stability coefficient θ (Eq. 12.8-16), upper limit
 * θ_max = min(0.5/(β·C_d), 0.25) (Eq. 12.8-17), all three stability regimes
 * (`not_required`, `amplify`, `potentially_unstable`) plus `not_checked`,
 * amplified drift check a_d = 1/(1-θ), θ_max = 0.25 cap, θ_max < 0.10 high-Cd
 * edge case, non-monotonic displacement refusal, and live sheet block rendering.
 */
import { evaluateCalcSheet, renderCalcSheet } from "@permitzip/bim-kernel/calc-sheets";
import { PackSet, installedFirstPartyPacks, runPackCalc } from "@permitzip/bim-pack";
import {
  ASCE7_22_DRIFT_EQ,
  SEISMIC_DRIFT_CALC,
  SEISMIC_DRIFT_INPUTS_NOTE,
  SEISMIC_DRIFT_REFERENCES,
  seismicDriftSheetOptions,
  seismicDriftSheetSpec,
  type SeismicDriftResult,
} from "../src";

const SET = PackSet.create([...installedFirstPartyPacks()]);
const SRC = "synthetic structural test basis";
const s = (value: number) => ({ value, source: SRC });

type Run = Extract<ReturnType<typeof runPackCalc>, { ok: true }>["run"];
function run(calc: string, inputs: unknown): Run {
  const r = runPackCalc(SET, { calc, inputs });
  if (!r.ok) throw new Error(r.reason);
  return r.run;
}
function refused(calc: string, inputs: unknown): string {
  const r = runPackCalc(SET, { calc, inputs });
  if (r.ok) throw new Error(`${calc} ran on inputs it should refuse`);
  return r.reason;
}
const value = (r: Run, key: string) => r.values.find((v) => v.key === key)?.value;
const unit = (r: Run, key: string) => r.values.find((v) => v.key === key)?.unit;

describe("struct.asce7_seismic_drift (ASCE 7-22 §12.8.6, Table 12.12-1 & §12.8.7)", () => {
  const PASSING_3STORY = {
    cd: s(4.0),
    ie: s(1.0),
    allowable_drift_ratio: s(0.02),
    stories: [
      { name: "Story 1", story_height_ft: 15, elastic_displacement_in: 0.45, gravity_load_px_kip: 1500, story_shear_vx_kip: 300 },
      { name: "Story 2", story_height_ft: 12, elastic_displacement_in: 0.9, gravity_load_px_kip: 1000, story_shear_vx_kip: 240 },
      { name: "Story 3 (Roof)", story_height_ft: 12, elastic_displacement_in: 1.26, gravity_load_px_kip: 500, story_shear_vx_kip: 120 },
    ],
  };

  it("passing 3-story building (θ <= 0.10 not_required, β defaults to 1.0 with §12.8.7 citation): hand check", () => {
    const r = run("struct.asce7_seismic_drift", PASSING_3STORY);
    expect([value(r, "beta_used"), unit(r, "beta_used")]).toEqual([1, "ratio"]);
    expect([value(r, "theta_max"), unit(r, "theta_max")]).toEqual([0.125, "ratio"]);
    expect([value(r, "story_1_delta_x_in"), unit(r, "story_1_delta_x_in")]).toEqual([1.8, "in"]);
    expect(value(r, "story_1_drift_in")).toBe(1.8);
    expect(value(r, "story_1_drift_ratio")).toBe(0.01);
    expect(value(r, "story_1_theta")).toBe(0.0125);
    expect(value(r, "story_1_pdelta_status")).toBe("not_required");
    expect(value(r, "story_1_amplification_factor")).toBe(1);
    expect(value(r, "story_1_allowable_drift_in")).toBe(3.6);
    expect(value(r, "story_1_drift_utilization")).toBe(0.5);
    expect(value(r, "story_1_drift_pass")).toBe(true);

    expect(value(r, "story_2_delta_x_in")).toBe(3.6);
    expect(value(r, "story_2_drift_in")).toBe(1.8);
    expect(value(r, "story_2_drift_ratio")).toBe(0.0125);
    expect(value(r, "story_2_theta")).toBeCloseTo(0.013, 4);
    expect(value(r, "story_2_drift_utilization")).toBe(0.625);

    expect(value(r, "story_3_delta_x_in")).toBe(5.04);
    expect(value(r, "story_3_drift_in")).toBe(1.44);
    expect(value(r, "story_3_drift_ratio")).toBe(0.01);
    expect(value(r, "story_3_theta")).toBeCloseTo(0.0104, 4);

    expect(value(r, "max_drift_in")).toBe(1.8);
    expect(value(r, "max_drift_ratio")).toBe(0.0125);
    expect(value(r, "max_drift_utilization")).toBe(0.625);
    expect(value(r, "governing_pdelta_status")).toBe("not_required");
    expect(value(r, "drift_passes")).toBe(true);
    expect(value(r, "pdelta_passes")).toBe(true);
    expect(value(r, "passes")).toBe(true);

    // Conservative default β = 1.0 citation is recorded explicitly.
    expect(r.citations.some((c) => c.text === "ASCE 7-22 §12.8.7 conservative default (β = 1.0)")).toBe(true);
    expect(r.citations.some((c) => c.detail === "C_d = 4" && c.clause === SRC)).toBe(true);
    expect(r.issues.some((i) => i.severity === "info" && i.message === SEISMIC_DRIFT_INPUTS_NOTE)).toBe(true);
    expect(r.issues.filter((i) => i.severity === "error")).toEqual([]);
    expect(r.issues.filter((i) => i.severity === "warning")).toEqual([]);
    expect(JSON.stringify(r).toLowerCase()).not.toContain("licensed");
  });

  it("0.10 < θ <= θ_max amplify regime computes a_d = 1/(1-θ) and checks amplified drift against Δ_a", () => {
    const r = run("struct.asce7_seismic_drift", {
      cd: s(2.5),
      ie: s(1.0),
      beta: s(1.0),
      allowable_drift_ratio: s(0.02),
      stories: [
        { name: "Story 1", story_height_ft: 12, elastic_displacement_in: 1.008, gravity_load_px_kip: 4000, story_shear_vx_kip: 200 },
        { name: "Story 2", story_height_ft: 12, elastic_displacement_in: 1.728, gravity_load_px_kip: 2000, story_shear_vx_kip: 120 },
      ],
    });
    expect(value(r, "theta_max")).toBe(0.2);
    // Story 1 unamplified drift is 2.52 in <= 2.88 in, but θ = 0.14 => a_d = 1/0.86 = 1.1628 => Δ_amp = 2.9302 in > 2.88 in (FAIL).
    expect(value(r, "story_1_drift_in")).toBe(2.52);
    expect(value(r, "story_1_theta")).toBe(0.14);
    expect(value(r, "story_1_pdelta_status")).toBe("amplify");
    expect(value(r, "story_1_amplification_factor")).toBeCloseTo(1 / 0.86, 4);
    expect(value(r, "story_1_design_drift_in")).toBeCloseTo(2.52 / 0.86, 4);
    expect(value(r, "story_1_drift_utilization")).toBeCloseTo(2.52 / 0.86 / 2.88, 4);
    expect(value(r, "story_1_drift_pass")).toBe(false);

    expect(value(r, "story_2_pdelta_status")).toBe("not_required");
    expect(value(r, "story_2_drift_pass")).toBe(true);

    expect(value(r, "governing_pdelta_status")).toBe("amplify");
    expect(value(r, "drift_passes")).toBe(false);
    expect(value(r, "pdelta_passes")).toBe(true);
    expect(value(r, "passes")).toBe(false);
    expect(r.issues.some((i) => i.severity === "warning" && i.message.includes("multiplied by a_d"))).toBe(true);
    expect(r.issues.some((i) => i.severity === "error" && i.message.includes("exceeds allowable drift"))).toBe(true);
  });

  it("θ > θ_max classifies potentially_unstable and caps θ_max at 0.25 when 0.5/(β·C_d) > 0.25", () => {
    const r = run("struct.asce7_seismic_drift", {
      cd: s(2.0),
      ie: s(1.25),
      beta: s(0.8),
      allowable_drift_ratio: s(0.015),
      stories: [{ name: "Story 1", story_height_ft: 12, elastic_displacement_in: 1.44, gravity_load_px_kip: 6000, story_shear_vx_kip: 200 }],
    });
    const detail = r.detail as SeismicDriftResult;
    expect(detail.thetaMaxUncapped).toBeCloseTo(0.3125, 6);
    expect(detail.thetaMaxCapped).toBe(true);
    expect(value(r, "theta_max")).toBe(0.25);
    expect(value(r, "story_1_theta")).toBe(0.3);
    expect(value(r, "story_1_pdelta_status")).toBe("potentially_unstable");
    expect(value(r, "story_1_amplification_factor")).toBeNull();
    expect(value(r, "governing_pdelta_status")).toBe("potentially_unstable");
    expect(value(r, "pdelta_passes")).toBe(false);
    expect(value(r, "passes")).toBe(false);
    expect(r.issues.some((i) => i.severity === "error" && i.message.includes("potentially unstable"))).toBe(true);
  });

  it("flags potentially_unstable when θ_max < 0.10 (high C_d, e.g. C_d = 6.5, β = 1.0 => θ_max = 0.0769) and θ_max < θ <= 0.10", () => {
    // θ_1 = 2600 * 1.44 * 1.0 / (100 * 144 * 6.5) = 0.04? Let's pick P_x = 5500, V_x = 100, Δ_xe = 0.22 => Δ = 1.43 in:
    // θ = 5500 * 0.22 / (100 * 144) = 0.08403 in (0.07692, 0.10]!
    const r = run("struct.asce7_seismic_drift", {
      cd: s(6.5),
      ie: s(1.0),
      allowable_drift_ratio: s(0.02),
      stories: [{ name: "Story 1", story_height_ft: 12, elastic_displacement_in: 0.22, gravity_load_px_kip: 5500, story_shear_vx_kip: 100 }],
    });
    expect(value(r, "theta_max")).toBeCloseTo(0.5 / 6.5, 4);
    expect(value(r, "story_1_theta")).toBeCloseTo(0.084, 4);
    expect(value(r, "story_1_pdelta_status")).toBe("potentially_unstable");
    expect(value(r, "pdelta_passes")).toBe(false);
    expect(value(r, "passes")).toBe(false);
  });

  it("drift-only run (omitting allowable_drift_ratio and P_x/V_x) returns null / not_checked with explicit Not checked warnings", () => {
    const r = run("struct.asce7_seismic_drift", {
      cd: s(5.5),
      ie: s(1.0),
      stories: [
        { name: "Level 2", story_height_ft: 14, elastic_displacement_in: 0.35 },
        { name: "Roof", story_height_ft: 12, elastic_displacement_in: 0.65 },
      ],
    });
    expect(value(r, "max_drift_in")).toBe(1.925);
    expect(value(r, "max_drift_ratio")).toBeCloseTo(1.925 / 168, 5);
    expect(value(r, "max_drift_utilization")).toBeNull();
    expect(unit(r, "max_drift_utilization")).toBeNull();
    expect(value(r, "max_theta")).toBeNull();
    expect(unit(r, "max_theta")).toBeNull();
    expect(value(r, "max_amplification_factor")).toBeNull();
    expect(value(r, "governing_pdelta_status")).toBe("not_checked");
    expect(value(r, "drift_passes")).toBeNull();
    expect(value(r, "pdelta_passes")).toBeNull();
    expect(value(r, "passes")).toBeNull();

    const warnings = r.issues.filter((i) => i.severity === "warning").map((i) => i.message);
    expect(warnings.some((m) => m.startsWith("Not checked: allowable_drift_ratio was not given"))).toBe(true);
    expect(warnings.some((m) => m.startsWith("Not checked: gravity_load_px_kip and story_shear_vx_kip were omitted"))).toBe(true);
  });

  it("supports mixed P-Delta coverage across stories and zero-drift rigid stories without fabricating values", () => {
    const r = run("struct.asce7_seismic_drift", {
      cd: s(4.0),
      ie: s(1.0),
      allowable_drift_ratio: s(0.02),
      stories: [
        { name: "Story 1", story_height_ft: 12, elastic_displacement_in: 0.3, gravity_load_px_kip: 1200, story_shear_vx_kip: 240 },
        { name: "Story 2 (Rigid)", story_height_ft: 12, elastic_displacement_in: 0.3 },
      ],
    });
    expect(value(r, "story_1_pdelta_status")).toBe("not_required");
    expect(value(r, "story_2_drift_in")).toBe(0);
    expect(value(r, "story_2_theta")).toBeNull();
    expect(value(r, "story_2_pdelta_status")).toBe("not_checked");
    expect(value(r, "drift_passes")).toBe(true);
    expect(value(r, "pdelta_passes")).toBeNull();
    expect(value(r, "passes")).toBeNull();
    expect(r.issues.some((i) => i.severity === "warning" && i.message.includes("Story 2 (Rigid)"))).toBe(true);
  });

  it("cites ASCE 7-22 equation numbers from one table", () => {
    expect(ASCE7_22_DRIFT_EQ).toEqual({
      deltaX: "12.8-15",
      theta: "12.8-16",
      thetaMax: "12.8-17",
      allowableDrift: "Table 12.12-1",
    });
    const r = run("struct.asce7_seismic_drift", PASSING_3STORY);
    const clauses = r.values.flatMap((v) => v.cite.map((c) => c.clause));
    expect(clauses).toContain("§12.8.6, Eq. 12.8-15");
    expect(clauses).toContain("§12.12.1, Table 12.12-1");
    expect(clauses).toContain("§12.8.7, Eq. 12.8-16");
    expect(clauses).toContain("§12.8.7, Eq. 12.8-17");
  });

  it("refuses non-monotonic displacements, bare unsourced coefficients, half-supplied P_x/V_x, β > 1, duplicate names and empty stories", () => {
    // Non-monotonic elastic displacement
    expect(
      refused("struct.asce7_seismic_drift", {
        ...PASSING_3STORY,
        stories: [
          { name: "Story 1", story_height_ft: 12, elastic_displacement_in: 0.8 },
          { name: "Story 2", story_height_ft: 12, elastic_displacement_in: 0.6 },
        ],
      }),
    ).toContain("Non-monotonic elastic displacement");

    // Bare unsourced cd
    expect(refused("struct.asce7_seismic_drift", { ...PASSING_3STORY, cd: 4.0 })).toContain("cd");
    // Blank source
    expect(refused("struct.asce7_seismic_drift", { ...PASSING_3STORY, ie: { value: 1.0, source: "" } })).toContain("Say where this value came from");
    // β > 1
    expect(refused("struct.asce7_seismic_drift", { ...PASSING_3STORY, beta: s(1.1) })).toContain("beta");
    // Half-supplied P_x without V_x
    expect(
      refused("struct.asce7_seismic_drift", {
        ...PASSING_3STORY,
        stories: [{ name: "Story 1", story_height_ft: 12, elastic_displacement_in: 0.4, gravity_load_px_kip: 1000 }],
      }),
    ).toContain("requires both gravity_load_px_kip and story_shear_vx_kip");
    // Duplicate story names
    expect(
      refused("struct.asce7_seismic_drift", {
        ...PASSING_3STORY,
        stories: [
          { name: "Story 1", story_height_ft: 12, elastic_displacement_in: 0.4 },
          { name: "story 1", story_height_ft: 12, elastic_displacement_in: 0.8 },
        ],
      }),
    ).toContain("Duplicate story name");
    // Empty stories
    expect(refused("struct.asce7_seismic_drift", { ...PASSING_3STORY, stories: [] })).toContain("stories");
  });
});

describe("reference cases are pinned to the calc version and pass against the real registry", () => {
  it("runs all 4 hand-worked reference cases within tolerance", () => {
    expect(SEISMIC_DRIFT_CALC.references).toEqual(SEISMIC_DRIFT_REFERENCES);
    expect(SEISMIC_DRIFT_REFERENCES).toHaveLength(4);
    for (const ref of SEISMIC_DRIFT_REFERENCES) {
      expect(ref.version).toBe(SEISMIC_DRIFT_CALC.info.version);
      expect(ref.source.kind).toBe("hand");
      const r = run(ref.calc, ref.inputs);
      for (const [k, exp] of Object.entries(ref.expect)) {
        const actual = value(r, k);
        if (typeof exp.value === "number") {
          expect(typeof actual).toBe("number");
          const tol = "tol" in exp && exp.tol !== undefined ? exp.tol : 1e-6;
          expect(Math.abs(Number(actual) - exp.value)).toBeLessThanOrEqual(tol);
        } else {
          expect(actual).toBe(exp.value);
        }
        if (exp.unit !== undefined) expect(unit(r, k)).toBe(exp.unit);
      }
    }
  });
});

describe("the live calculation sheet block agrees with ctx.calc and refuses bad options", () => {
  const ctx = { tables: { table: () => null }, limits: {} };
  const INPUTS = {
    cd: s(4.0),
    ie: s(1.0),
    allowable_drift_ratio: s(0.02),
    stories: [
      { name: "Story 1", story_height_ft: 15, elastic_displacement_in: 0.45, gravity_load_px_kip: 1500, story_shear_vx_kip: 300 },
      { name: "Story 2", story_height_ft: 12, elastic_displacement_in: 0.9, gravity_load_px_kip: 1000, story_shear_vx_kip: 240 },
      { name: "Story 3 (Roof)", story_height_ft: 12, elastic_displacement_in: 1.26, gravity_load_px_kip: 500, story_shear_vx_kip: 120 },
    ],
  };

  it("evaluates and renders story drift and P-Delta tables matching ctx.calc", () => {
    const opts = seismicDriftSheetOptions(INPUTS, "3-Story Frame");
    const spec = seismicDriftSheetSpec({ options: opts });
    if ("refused" in spec) throw new Error(spec.refused);
    expect(spec.title).toBe("Seismic story drift and P-Delta stability (ASCE 7-22 12.8.6 & 12.8.7) — 3-Story Frame");
    const ev = evaluateCalcSheet({ elements: {} }, spec, ctx);
    if ("refused" in ev) throw new Error(ev.refused);
    expect(ev.values.peak_drift_ratio).toBeCloseTo(0.0125, 6);
    expect(ev.values.peak_drift_utilization).toBeCloseTo(0.625, 4);
    expect(ev.values.theta_max_uncapped).toBeCloseTo(0.125, 4);
    const rendered = renderCalcSheet(spec, ev).text;
    expect(rendered).toContain("SEISMIC STORY DRIFT AND P-DELTA STABILITY");
    expect(rendered).toContain("Story drift check");
    expect(rendered).toContain("P-Delta stability check");
    expect(rendered).toContain("Eq. 12.8-15");
    expect(rendered).toContain("Eq. 12.8-16 and 12.8-17");
    expect(rendered).toContain("Table 12.12-1");
    expect(rendered).toContain("PASS");
  });

  it("chunks stories_json_0..N for taller buildings and shows Not checked when optional inputs omitted", () => {
    const tall = {
      cd: s(5.0),
      ie: s(1.0),
      stories: Array.from({ length: 10 }, (_, idx) => ({
        name: idx === 9 ? "Roof" : `Story ${idx + 1}`,
        story_height_ft: 12,
        elastic_displacement_in: Number(((idx + 1) * 0.2).toFixed(2)),
      })),
    };
    const opts = seismicDriftSheetOptions(tall, "10-Story Frame");
    expect(opts.stories_json).toBeUndefined();
    expect(opts.stories_json_0).toBeDefined();
    expect(opts.stories_json_1).toBeDefined();
    const spec = seismicDriftSheetSpec({ options: opts });
    if ("refused" in spec) throw new Error(spec.refused);
    expect(spec.citations.some((c) => c.note?.includes("Not checked: allowable_drift_ratio was not given"))).toBe(true);
    expect(spec.citations.some((c) => c.note?.includes("Not checked: gravity_load_px_kip and story_shear_vx_kip were not given"))).toBe(true);
    const ev = evaluateCalcSheet({ elements: {} }, spec, ctx);
    if ("refused" in ev) throw new Error(ev.refused);
    const direct = run("struct.asce7_seismic_drift", tall);
    expect(ev.values.peak_drift_ratio).toBeCloseTo(Number(value(direct, "max_drift_ratio")), 5);
  });

  it("refuses unknown options, missing stories_json, conflicting chunked+plain JSON, invalid JSON and missing sources", () => {
    const opts = seismicDriftSheetOptions(INPUTS);
    expect(seismicDriftSheetSpec({ options: { ...opts, bogus: 1 } })).toEqual({ refused: expect.stringContaining("doesn't take bogus") });
    expect(seismicDriftSheetSpec({ options: { cd: 4, cd_source: SRC, ie: 1, ie_source: SRC } })).toEqual({ refused: expect.stringContaining("requires stories_json") });
    expect(seismicDriftSheetSpec({ options: { ...opts, stories_json: "[]", stories_json_0: "[]" } })).toEqual({ refused: expect.stringContaining("not both") });
    expect(seismicDriftSheetSpec({ options: { ...opts, stories_json: "{bad" } })).toEqual({ refused: expect.stringContaining("valid JSON") });
    const { cd_source: _drop, ...noSource } = opts;
    expect(seismicDriftSheetSpec({ options: noSource })).toEqual({ refused: expect.stringContaining("cd.source") });
  });
});
