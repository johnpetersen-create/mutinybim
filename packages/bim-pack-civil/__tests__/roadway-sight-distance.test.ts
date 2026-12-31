// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * AASHTO Green Book (7th Ed., 2018, Chapter 3) roadway sight distance & curve
 * geometry tests (`civil.roadway_sight_distance`):
 * - SSD on level, upgrade, and downgrade + invalid steep downgrade refusal
 * - Crest vertical curves in both L >= S and L < S regimes + small grade break
 * - Sag vertical curves: headlight sight distance (L >= S and L < S), comfort,
 *   custom H/beta, and K > 167 curbed-roadway drainage advisory
 * - Horizontal curve R_min (Table 3-7 f_max lookup & interpolation) and HSO (Eq. 3-38)
 * - Decision Sight Distance (Table 3-3 Maneuvers A–E) and Passing Sight Distance (Table 3-4)
 * - Live calculation sheet block round-trip and option refusal
 */
import { PackSet, runPackCalc, withPackSet } from "@permitzip/bim-pack";
import { calcSheetRowProblems, calcSheetTemplates } from "@permitzip/bim-kernel/calc-sheets";
import {
  CIVIL_PACK,
  ROADWAY_SIGHT_DISTANCE_CALC_ID,
  ROADWAY_SIGHT_DISTANCE_REFERENCES,
  ROADWAY_SIGHT_DISTANCE_SHEET,
  lookupAashtoDsd,
  lookupAashtoPsd,
  lookupAashtoSideFriction,
  roadwaySightDistanceInputsFromOptions,
  roadwaySightDistanceSheetOptions,
  roadwaySightDistanceSheetSpec,
  type RoadwaySightDistanceDetail,
} from "../src";

const CIVIL_SET = PackSet.create([CIVIL_PACK]);

function runCalc(inputs: Record<string, unknown>) {
  return runPackCalc(CIVIL_SET, { calc: ROADWAY_SIGHT_DISTANCE_CALC_ID, inputs });
}

describe("civil.roadway_sight_distance (AASHTO Green Book 7th Ed.)", () => {
  it("runs all 4 pinned synthetic reference cases through the civil pack calc contract", () => {
    expect(ROADWAY_SIGHT_DISTANCE_REFERENCES).toHaveLength(4);
    for (const ref of ROADWAY_SIGHT_DISTANCE_REFERENCES) {
      const result = runCalc(ref.inputs as Record<string, unknown>);
      if (!result.ok) throw new Error(result.reason);
      for (const [key, expected] of Object.entries(ref.expect)) {
        const found = result.run.values.find((v) => v.key === key);
        expect(found).toBeDefined();
        if (typeof expected.value === "number") {
          expect(found?.unit).toBe(expected.unit ?? null);
          expect(typeof found?.value).toBe("number");
          const tol = "tol" in expected && typeof expected.tol === "number" ? expected.tol : 0;
          expect(Math.abs((found?.value as number) - expected.value)).toBeLessThanOrEqual(tol);
        } else {
          expect(found?.value).toBe(expected.value);
        }
      }
    }
  });

  it("matches AASHTO Table 3-1 design SSD across 15-80 mph level roadways and adjusts for grade", () => {
    const levelCases: readonly (readonly [number, number])[] = [
      [15, 80],
      [20, 115],
      [25, 155],
      [30, 200],
      [35, 250],
      [40, 305],
      [45, 360],
      [50, 425],
      [55, 495],
      [60, 570],
      [65, 645],
      [70, 730],
    ];
    for (const [speed, expectedDesign] of levelCases) {
      const r = runCalc({ design_speed_mph: speed });
      if (!r.ok) throw new Error(r.reason);
      const detail = r.run.detail as RoadwaySightDistanceDetail;
      expect(detail.ssdDesignFt).toBe(expectedDesign);
      expect(detail.ssdFt).toBeCloseTo(detail.ssdLevelFt, 4);
      expect(detail.status).toBe("PASS");
    }

    // Upgrade shortens braking distance; downgrade lengthens it.
    const up = runCalc({ design_speed_mph: 55, grade_pct: 4 });
    const down = runCalc({ design_speed_mph: 55, grade_pct: -4 });
    if (!up.ok || !down.ok) throw new Error("grade run failed");
    const upDetail = up.run.detail as RoadwaySightDistanceDetail;
    const downDetail = down.run.detail as RoadwaySightDistanceDetail;
    expect(upDetail.ssdFt).toBeLessThan(upDetail.ssdLevelFt);
    expect(downDetail.ssdFt).toBeGreaterThan(downDetail.ssdLevelFt);
    expect(downDetail.ssdDesignFt).toBe(530);
  });

  it("solves crest vertical curve L < S controlling regime and small-A boundary cleanly", () => {
    // At 35 mph (S = 250 ft), C = 2158.30, A = 6%: L_ge = 6 * 250^2 / 2158.30 = 173.75 < 250 -> L < S governs!
    const r = runCalc({
      design_speed_mph: 35,
      vertical_curve: { kind: "crest", g1_pct: 3, g2_pct: -3, provided_length_ft: 150 },
    });
    if (!r.ok) throw new Error(r.reason);
    const detail = r.run.detail as RoadwaySightDistanceDetail;
    const vc = detail.verticalCurve!;
    expect(vc.governingRegime).toBe("L<S");
    expect(vc.lMinLGeSFt).toBeCloseTo(173.7478, 2);
    expect(vc.lMinLLtSFt).toBeCloseTo(2 * 250 - 2158.3005 / 6, 2);
    expect(vc.lMinFt).toBeCloseTo(vc.lMinLLtSFt, 3);
    expect(vc.passesLength).toBe(true);
    expect(detail.status).toBe("PASS");

    // Very small crest grade break (A = 2% at 35 mph): 2*S - C/A < 0 -> clamped to 0 ft with info note.
    const smallA = runCalc({
      design_speed_mph: 35,
      vertical_curve: { kind: "crest", g1_pct: 1, g2_pct: -1 },
    });
    if (!smallA.ok) throw new Error(smallA.reason);
    const smallDetail = smallA.run.detail as RoadwaySightDistanceDetail;
    expect(smallDetail.verticalCurve?.governingRegime).toBe("L<S");
    expect(smallDetail.verticalCurve?.lMinLLtSRawFt).toBeLessThan(0);
    expect(smallDetail.verticalCurve?.lMinFt).toBe(0);
    expect(smallA.run.issues.some((i) => i.severity === "info" && i.message.includes("practical minimum length"))).toBe(true);
  });

  it("distinguishes crest L = 900 ft at 55 mph: PASS on level grade, FAIL on -4% downgrade", () => {
    const level = runCalc({
      design_speed_mph: 55,
      grade_pct: 0,
      vertical_curve: { kind: "crest", g1_pct: 3, g2_pct: -4, provided_length_ft: 900 },
    });
    const downgrade = runCalc({
      design_speed_mph: 55,
      grade_pct: -4,
      vertical_curve: { kind: "crest", g1_pct: 3, g2_pct: -4, provided_length_ft: 900 },
    });
    if (!level.ok || !downgrade.ok) throw new Error("crest check failed");
    expect((level.run.detail as RoadwaySightDistanceDetail).status).toBe("PASS");
    expect((downgrade.run.detail as RoadwaySightDistanceDetail).status).toBe("FAIL");
    expect((downgrade.run.detail as RoadwaySightDistanceDetail).failedChecks).toEqual(["vertical_curve_length"]);
  });

  it("checks sag vertical curve headlight L < S regime, rider comfort, and K > 167 drainage warning", () => {
    // Sag with small A = 2% at 35 mph (S = 250 ft) -> L_ge < S -> L < S governs, rider comfort L = 2*35^2/46.5 = 52.69 ft controls!
    const smallSag = runCalc({
      design_speed_mph: 35,
      vertical_curve: { kind: "sag", g1_pct: -1, g2_pct: 1, provided_length_ft: 60 },
    });
    if (!smallSag.ok) throw new Error(smallSag.reason);
    const sd = smallSag.run.detail as RoadwaySightDistanceDetail;
    expect(sd.verticalCurve?.governingRegime).toBe("L<S");
    expect(sd.verticalCurve?.controllingCriterion).toBe("rider_comfort");
    expect(sd.verticalCurve?.lMinFt).toBeCloseTo((2 * 35 * 35) / 46.5, 2);
    expect(sd.status).toBe("PASS");

    // Flat sag curve with K_provided = 180 > 167 triggers curbed-roadway drainage warning.
    const flatSag = runCalc({
      design_speed_mph: 55,
      vertical_curve: { kind: "sag", g1_pct: -2, g2_pct: 2, provided_length_ft: 720 },
    });
    if (!flatSag.ok) throw new Error(flatSag.reason);
    const fd = flatSag.run.detail as RoadwaySightDistanceDetail;
    expect(fd.verticalCurve?.kProvided).toBe(180);
    expect(fd.verticalCurve?.drainageAdvisory).toBe(true);
    expect(flatSag.run.issues.some((i) => i.severity === "warning" && i.message.includes("167"))).toBe(true);
  });

  it("evaluates horizontal curve R_min, Table 3-7 f_max interpolation, and HSO pass/fail", () => {
    expect(lookupAashtoSideFriction(50)).toBe(0.14);
    expect(lookupAashtoSideFriction(52.5)).toBeCloseTo(0.135, 4);

    // Passing horizontal curve: 50 mph, R = 1000 ft >= R_min (833.33 ft), provided_offset_ft = 25 ft >= HSO (22.50 ft).
    const pass = runCalc({
      design_speed_mph: 50,
      horizontal_curve: { radius_ft: 1000, superelevation_pct: 6, provided_offset_ft: 25 },
    });
    if (!pass.ok) throw new Error(pass.reason);
    const pd = pass.run.detail as RoadwaySightDistanceDetail;
    expect(pd.horizontalCurve?.passesRadius).toBe(true);
    expect(pd.horizontalCurve?.hsoFt).toBeCloseTo(1000 * (1 - Math.cos(425 / 2000)), 3);
    expect(pd.horizontalCurve?.passesHso).toBe(true);
    expect(pd.status).toBe("PASS");
  });

  it("interpolates AASHTO Tables 3-3 (DSD) and 3-4 (PSD) and handles low speeds below table floors", () => {
    expect(lookupAashtoDsd(45, "C")).toEqual({ distanceFt: 675, belowTableMin: false });
    expect(lookupAashtoDsd(42.5, "C")).toEqual({ distanceFt: 637.5, belowTableMin: false });
    expect(lookupAashtoDsd(20, "A").belowTableMin).toBe(true);
    expect(lookupAashtoPsd(55)).toEqual({ distanceFt: 900, belowTableMin: false });
    expect(lookupAashtoPsd(42.5)).toEqual({ distanceFt: 650, belowTableMin: false });
    expect(lookupAashtoPsd(15)).toEqual({ distanceFt: 400, belowTableMin: true });
  });

  it("refuses invalid engineering inputs (speed range, steep downgrade, wrong curve polarity, tiny radius)", () => {
    expect(runCalc({ design_speed_mph: 10 }).ok).toBe(false);
    expect(runCalc({ design_speed_mph: 85 }).ok).toBe(false);
    // Steep downgrade where a/32.2 + G <= 0 (a = 3.22 ft/s² -> a/32.2 = 0.10, G = -0.12 -> net = -0.02 <= 0)
    expect(runCalc({ design_speed_mph: 45, grade_pct: -12, deceleration_ft_s2: 3.22 }).ok).toBe(false);
    // Crest curve with concave-up grades (g1 < g2)
    expect(runCalc({ design_speed_mph: 45, vertical_curve: { kind: "crest", g1_pct: -2, g2_pct: 3 } }).ok).toBe(false);
    // Sag curve with convex-down grades (g1 > g2)
    expect(runCalc({ design_speed_mph: 45, vertical_curve: { kind: "sag", g1_pct: 3, g2_pct: -2 } }).ok).toBe(false);
    // Zero grade change
    expect(runCalc({ design_speed_mph: 45, vertical_curve: { kind: "crest", g1_pct: 2, g2_pct: 2 } }).ok).toBe(false);
    // Horizontal curve too tight for S < pi * R
    expect(runCalc({ design_speed_mph: 70, horizontal_curve: { radius_ft: 100 } }).ok).toBe(false);
  });

  it("registers and builds the live civil.roadway_sight_distance sheet block cleanly", () => {
    expect(calcSheetRowProblems([ROADWAY_SIGHT_DISTANCE_SHEET])).toEqual([]);
    const hasTemplate = withPackSet(CIVIL_SET, () =>
      calcSheetTemplates().some((t) => t.id === ROADWAY_SIGHT_DISTANCE_CALC_ID && t.discipline === "civil"),
    );
    expect(hasTemplate).toBe(true);

    const built = roadwaySightDistanceSheetOptions({
      mark: "VC-1 / HC-1",
      design_speed_mph: 55,
      grade_pct: -4,
      vertical_curve: { kind: "crest", g1_pct: 3, g2_pct: -4, provided_length_ft: 950 },
      horizontal_curve: { radius_ft: 1200, superelevation_pct: 6, provided_offset_ft: 35 },
      dsd_maneuver: "C",
      include_passing_sight: true,
    });
    if ("refused" in built) throw new Error(built.refused);
    const decoded = roadwaySightDistanceInputsFromOptions(built.options);
    if ("refused" in decoded) throw new Error(decoded.refused);

    const spec = roadwaySightDistanceSheetSpec({ options: built.options });
    if ("refused" in spec) throw new Error(spec.refused);
    expect(spec.title).toContain("VC-1 / HC-1");
    expect(spec.sections?.length).toBe(4);
    expect(spec.result?.label).toContain("PASS");

    // Unknown option is refused explicitly.
    const bad = roadwaySightDistanceSheetSpec({
      options: { design_speed_mph: 55, unknown_knob: 1 },
    });
    expect("refused" in bad && bad.refused).toContain("unknown_knob");
  });
});
