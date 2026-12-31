/**
 * @jest-environment node
 *
 * Geotechnical slope stability (`civil.slope_stability`, v1.0.0) physics,
 * convergence, reference cases, validation refusals, and live sheet block tests.
 */
import { calcSheetRowProblems, calcSheetSpecProblems, evaluateCalcSheet, renderCalcSheet } from "@permitzip/bim-kernel/calc-sheets";
import { asRevision, DEFAULT_SETTINGS, type ModelState } from "@permitzip/bim-kernel";
import { PackSet, runPackCalc } from "@permitzip/bim-pack";
import { CIVIL_PACK } from "../src/pack";
import {
  BISHOP_MIN_M_ALPHA,
  evaluateCircularSlip,
  SLOPE_STABILITY_CALC_ID,
  SLOPE_STABILITY_REFERENCES,
  SLOPE_STABILITY_SHEET,
  slopeStabilityInputsFromOptions,
  slopeStabilitySheetOptions,
  slopeStabilitySheetSpec,
  solveSlopeStability,
  WATER_UNIT_WEIGHT_PCF,
} from "../src/slope-stability";

const civilSet = PackSet.create([CIVIL_PACK]);

const emptyModel: ModelState = {
  modelId: "slope-stability-test",
  revision: asRevision(0),
  elements: {},
  connections: [],
  settings: DEFAULT_SETTINGS,
};

describe("civil.slope_stability physics and reference cases", () => {
  it("runs all 4 pinned synthetic reference cases through the calc registry with zero mismatches", () => {
    expect(SLOPE_STABILITY_REFERENCES).toHaveLength(4);
    for (const ref of SLOPE_STABILITY_REFERENCES) {
      const res = runPackCalc(civilSet, { calc: SLOPE_STABILITY_CALC_ID, inputs: ref.inputs });
      if (!res.ok) throw new Error(`${ref.label}: ${res.reason}`);
      for (const [key, expected] of Object.entries(ref.expect)) {
        const val = res.run.values.find((v) => v.key === key);
        expect(val).toBeDefined();
        if (typeof expected.value === "number" && "tol" in expected) {
          expect(typeof val?.value).toBe("number");
          expect(Math.abs((val?.value as number) - expected.value)).toBeLessThanOrEqual(expected.tol);
          expect(val?.unit).toBe(expected.unit ?? null);
        } else {
          expect(val?.value).toBe(expected.value);
        }
      }
    }
  });

  it("matches Bishop & Morgenstern (1960) benchmark (c'/gammaH=0.05, 2H:1V, phi'=30 deg, ru=0 -> ~1.888)", () => {
    const r = solveSlopeStability({
      mode: "circular_bishop",
      slope_height_ft: 20,
      horizontal_to_vertical: 2.0,
      c_psf: 120,
      phi_deg: 30,
      gamma_pcf: 120,
      ru: 0,
      kh: 0,
      n_slices: 20,
    });
    expect(r.fsStatic).toBeCloseTo(1.888, 1);
    expect(Math.abs(r.fsStatic - 1.888)).toBeLessThan(0.015);
    expect(r.circular?.governingResult.bishopConverged).toBe(true);
    expect(r.circular?.governingResult.minMAlpha).toBeGreaterThan(BISHOP_MIN_M_ALPHA);
  });

  it("satisfies exact moment balance and FS_bishop >= FS_fellenius on circular slip surfaces", () => {
    const r = solveSlopeStability({
      mode: "circular_bishop",
      slope_height_ft: 25,
      horizontal_to_vertical: 2.0,
      c_psf: 250,
      phi_deg: 28,
      gamma_pcf: 120,
      ru: 0.1,
      n_slices: 20,
    });
    const gov = r.circular!.governingResult;
    expect(gov.fsBishop).toBeGreaterThanOrEqual(gov.fsFellenius);
    expect(gov.resistingMomentBishopKipFtPerFt / gov.drivingMomentKipFtPerFt).toBeCloseTo(gov.fsBishop, 5);
    expect(gov.resistingMomentFelleniusKipFtPerFt / gov.drivingMomentKipFtPerFt).toBeCloseTo(gov.fsFellenius, 5);
    expect(gov.bishopIterations).toBeLessThanOrEqual(20);
    expect(gov.bishopConverged).toBe(true);
    expect(gov.slices).toHaveLength(20);
  });

  it("supports explicit slip circles and reproduces identical results whether using slope_angle_deg or horizontal_to_vertical", () => {
    const angleDeg = (Math.atan(1 / 2) * 180) / Math.PI;
    const byRatio = solveSlopeStability({
      mode: "circular_bishop",
      slope_height_ft: 25,
      horizontal_to_vertical: 2.0,
      c_psf: 250,
      phi_deg: 28,
      gamma_pcf: 120,
      ru: 0.1,
      slip_circle: { center_x_ft: 10, center_y_ft: 50, radius_ft: 51 },
    });
    const byAngle = solveSlopeStability({
      mode: "circular_bishop",
      slope_height_ft: 25,
      slope_angle_deg: angleDeg,
      c_psf: 250,
      phi_deg: 28,
      gamma_pcf: 120,
      ru: 0.1,
      slip_circle: { center_x_ft: 10, center_y_ft: 50, radius_ft: 51 },
    });
    expect(byRatio.circular?.searchMode).toBe("explicit");
    expect(byRatio.circular?.trialsEvaluated).toBe(1);
    expect(byRatio.fsStatic).toBeCloseTo(byAngle.fsStatic, 6);
    expect(byRatio.circular?.governingResult.fsFellenius).toBeCloseTo(byAngle.circular!.governingResult.fsFellenius, 6);
  });

  it("computes exact closed-form infinite slope with ru, parallel seepage ratio m, surcharge, and pseudostatic kh", () => {
    // 1. Parallel seepage m = 0.5, dry/moist cohesionless slope: FS = (1 - m * gamma_w / gamma) * tan(phi') / tan(beta)
    const beta = 20;
    const phi = 35;
    const gamma = 120;
    const m = 0.5;
    const expectedFsSeep = (1 - (m * WATER_UNIT_WEIGHT_PCF) / gamma) * (Math.tan((phi * Math.PI) / 180) / Math.tan((beta * Math.PI) / 180));
    const seep = solveSlopeStability({
      mode: "infinite_slope",
      slope_height_ft: 20,
      slope_angle_deg: beta,
      slip_depth_ft: 10,
      c_psf: 0,
      phi_deg: phi,
      gamma_pcf: gamma,
      seepage_depth_ratio: m,
    });
    expect(seep.fsStatic).toBeCloseTo(expectedFsSeep, 6);
    expect(seep.infinite?.seepageDepthRatio).toBe(m);

    // 2. Pseudostatic kh > 0 reduces infinite slope FS and enforces both static and seismic targets
    const seis = solveSlopeStability({
      mode: "infinite_slope",
      slope_height_ft: 20,
      slope_angle_deg: 20,
      slip_depth_ft: 8,
      c_psf: 100,
      phi_deg: 32,
      gamma_pcf: 120,
      ru: 0.1,
      kh: 0.15,
      surcharge_psf: 200,
    });
    expect(seis.fsSeismic).not.toBeNull();
    expect(seis.fsSeismic!).toBeLessThan(seis.fsStatic);
    expect(seis.infinite?.drivingShearSeismicPsf).toBeGreaterThan(seis.infinite!.drivingShearStaticPsf);
    expect(seis.infinite?.normalStressSeismicPsf).toBeLessThan(seis.infinite!.normalStressStaticPsf);
  });

  it("decreases circular FS monotonically as ru, kh, or crest surcharge increases", () => {
    const base = {
      mode: "circular_bishop" as const,
      slope_height_ft: 25,
      horizontal_to_vertical: 2.0,
      c_psf: 250,
      phi_deg: 28,
      gamma_pcf: 120,
      n_slices: 20,
    };
    const dry = solveSlopeStability({ ...base, ru: 0, kh: 0, surcharge_psf: 0 });
    const wet = solveSlopeStability({ ...base, ru: 0.3, kh: 0, surcharge_psf: 0 });
    const surcharged = solveSlopeStability({ ...base, ru: 0, kh: 0, surcharge_psf: 500 });
    const seismic = solveSlopeStability({ ...base, ru: 0, kh: 0.15, surcharge_psf: 0 });

    expect(wet.fsStatic).toBeLessThan(dry.fsStatic);
    expect(surcharged.fsStatic).toBeLessThan(dry.fsStatic);
    expect(seismic.fsSeismic!).toBeLessThan(seismic.fsStatic);
  });

  it("enforces the m_alpha > 0.2 guard during search and flags warning on extreme explicit circles", () => {
    // Deep slip circle with steep upslope exit on the left (negative alpha) lowers m_alpha
    const guarded = evaluateCircularSlip({
      heightFt: 25,
      slopeLengthFt: 50,
      surchargePsf: 0,
      cPsf: 250,
      phiDeg: 40,
      gammaPcf: 120,
      ru: 0,
      kh: 0,
      nSlices: 20,
      centerXFt: 45,
      centerYFt: 15,
      radiusFt: 55,
      enforceMAlphaGuard: true,
    });
    const unguarded = evaluateCircularSlip({
      heightFt: 25,
      slopeLengthFt: 50,
      surchargePsf: 0,
      cPsf: 250,
      phiDeg: 40,
      gammaPcf: 120,
      ru: 0,
      kh: 0,
      nSlices: 20,
      centerXFt: 45,
      centerYFt: 15,
      radiusFt: 55,
      enforceMAlphaGuard: false,
    });
    if (unguarded && unguarded.minMAlpha <= BISHOP_MIN_M_ALPHA) {
      expect(guarded).toBeNull();
      expect(unguarded.mAlphaGuardPassed).toBe(false);
    } else {
      // Every valid grid-search solution must respect m_alpha > 0.2
      const r = solveSlopeStability({
        mode: "circular_bishop",
        slope_height_ft: 25,
        horizontal_to_vertical: 2.0,
        c_psf: 250,
        phi_deg: 40,
        gamma_pcf: 120,
      });
      expect(r.circular!.governingResult.minMAlpha).toBeGreaterThan(BISHOP_MIN_M_ALPHA);
    }
  });

  it("is 100% deterministic across repeated runs", () => {
    const inputs = SLOPE_STABILITY_REFERENCES[2]!.inputs;
    const a = runPackCalc(civilSet, { calc: SLOPE_STABILITY_CALC_ID, inputs });
    const b = runPackCalc(civilSet, { calc: SLOPE_STABILITY_CALC_ID, inputs });
    if (!a.ok || !b.ok) throw new Error("expected deterministic run to succeed");
    expect(a.run.runKey).toBe(b.run.runKey);
    expect(JSON.stringify(a.run)).toBe(JSON.stringify(b.run));
  });

  it("refuses invalid input combinations cleanly", () => {
    const cases: readonly Record<string, unknown>[] = [
      // Missing both slope_angle_deg and horizontal_to_vertical
      { mode: "circular_bishop", slope_height_ft: 25, c_psf: 250, phi_deg: 28, gamma_pcf: 120 },
      // Both slope_angle_deg and horizontal_to_vertical given
      { mode: "circular_bishop", slope_height_ft: 25, slope_angle_deg: 30, horizontal_to_vertical: 2, c_psf: 250, phi_deg: 28, gamma_pcf: 120 },
      // infinite_slope without slip_depth_ft
      { mode: "infinite_slope", slope_height_ft: 25, slope_angle_deg: 22, c_psf: 50, phi_deg: 32, gamma_pcf: 120 },
      // circular_bishop with slip_depth_ft
      { mode: "circular_bishop", slope_height_ft: 25, slope_angle_deg: 22, slip_depth_ft: 8, c_psf: 50, phi_deg: 32, gamma_pcf: 120 },
      // Both ru > 0 and seepage_depth_ratio
      { mode: "infinite_slope", slope_height_ft: 25, slope_angle_deg: 22, slip_depth_ft: 8, c_psf: 50, phi_deg: 32, gamma_pcf: 120, ru: 0.2, seepage_depth_ratio: 0.5 },
      // Zero strength soil
      { mode: "circular_bishop", slope_height_ft: 25, horizontal_to_vertical: 2, c_psf: 0, phi_deg: 0, gamma_pcf: 120 },
      // Out-of-range ru (> 0.6)
      { mode: "circular_bishop", slope_height_ft: 25, horizontal_to_vertical: 2, c_psf: 250, phi_deg: 28, gamma_pcf: 120, ru: 0.8 },
      // Out-of-range kh (> 0.5)
      { mode: "circular_bishop", slope_height_ft: 25, horizontal_to_vertical: 2, c_psf: 250, phi_deg: 28, gamma_pcf: 120, kh: 0.6 },
    ];
    for (const inputs of cases) {
      const res = runPackCalc(civilSet, { calc: SLOPE_STABILITY_CALC_ID, inputs });
      expect(res.ok).toBe(false);
    }
  });
});

describe("civil.slope_stability live calculation sheet template", () => {
  it("passes calcSheetRowProblems and evaluates cleanly for circular (static & seismic) and infinite modes", () => {
    expect(calcSheetRowProblems([SLOPE_STABILITY_SHEET])).toEqual([]);

    for (const ref of SLOPE_STABILITY_REFERENCES) {
      const built = slopeStabilitySheetOptions(ref.inputs as never);
      expect("refused" in built).toBe(false);
      if ("refused" in built) throw new Error(built.refused);

      const rebuilt = slopeStabilityInputsFromOptions(built.options);
      expect("refused" in rebuilt).toBe(false);

      const spec = slopeStabilitySheetSpec({ options: built.options });
      expect("refused" in spec).toBe(false);
      if ("refused" in spec) throw new Error(spec.refused);
      expect(calcSheetSpecProblems(spec)).toEqual([]);

      const evaluated = evaluateCalcSheet(emptyModel, spec, { tables: { table: () => null }, limits: {} });
      expect("refused" in evaluated).toBe(false);
      if ("refused" in evaluated) throw new Error(evaluated.refused);
      expect(evaluated.values.fs_stat).toBeGreaterThan(0);
      expect(evaluated.values.static_ratio).toBeGreaterThan(0);
      const rendered = renderCalcSheet(spec, evaluated).text;
      expect(rendered).toContain("GEOTECHNICAL SLOPE STABILITY");
    }
  });

  it("refuses unknown sheet block options cleanly", () => {
    const res = slopeStabilitySheetSpec({
      options: { mode: "circular_bishop", bogus_option: 123 },
    });
    expect("refused" in res).toBe(true);
    if ("refused" in res) expect(res.refused).toContain("bogus_option");
  });
});
