// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * Unit and contract tests for `civil.weir_orifice_spillway` (USBR Design of
 * Small Dams / FHWA HDS-4 / HEC-22 hydraulic weir, orifice, and multi-stage
 * outlet spillway rating curve) and its live calculation sheet block.
 */
import { PackSet, runPackCalc } from "@permitzip/bim-pack";
import { CALC_OPTION_LENGTH } from "@permitzip/bim-kernel/calc-sheets";
import {
  CIVIL_PACK,
  evaluateOutletStage,
  solveWeirOrificeSpillway,
  villemonteFactor,
  WEIR_ORIFICE_SPILLWAY_CALC_ID,
  WEIR_ORIFICE_SPILLWAY_REFERENCES,
  WEIR_ORIFICE_SPILLWAY_SHEET,
  weirOrificeSpillwayInputSchema,
  weirOrificeSpillwayInputsFromOptions,
  weirOrificeSpillwaySheetOptions,
  weirOrificeSpillwaySheetSpec,
  type WeirOrificeSpillwayDetail,
} from "../src";

const civilSet = PackSet.create([CIVIL_PACK]);

describe("civil.weir_orifice_spillway reference cases & registry", () => {
  it("runs all 4 pinned reference cases through the real pack calc registry with zero mismatches", () => {
    expect(WEIR_ORIFICE_SPILLWAY_REFERENCES.length).toBeGreaterThanOrEqual(4);
    expect(WEIR_ORIFICE_SPILLWAY_REFERENCES.some((c) => c.edge === true)).toBe(true);
    for (const ref of WEIR_ORIFICE_SPILLWAY_REFERENCES) {
      const res = runPackCalc(civilSet, { calc: ref.calc, inputs: ref.inputs });
      if (!res.ok) throw new Error(res.reason);
      for (const [key, expected] of Object.entries(ref.expect)) {
        const found = res.run.values.find((v) => v.key === key);
        expect(found).toBeDefined();
        if (typeof expected.value === "number") {
          expect(found?.unit).toBe(expected.unit);
          const tol = "tol" in expected ? expected.tol : 0;
          expect(Math.abs((found?.value as number) - expected.value)).toBeLessThanOrEqual(tol);
        } else {
          expect(found?.value).toBe(expected.value);
        }
      }
    }
  });
});

describe("hydraulic equations and edge behavior", () => {
  it("evaluates Villemonte submergence factor for linear (n=1.5) and V-notch (n=2.5) weirs", () => {
    expect(villemonteFactor(3, 0, 1.5)).toBe(1);
    expect(villemonteFactor(3, -1, 1.5)).toBe(1);
    expect(villemonteFactor(3, 3, 1.5)).toBe(0);
    expect(villemonteFactor(3, 4, 1.5)).toBe(0);
    // H2/H1 = 0.5 -> (1 - 0.5^1.5)^0.385 = (1 - 0.353553)^0.385 = 0.84534
    expect(villemonteFactor(2, 1, 1.5)).toBeCloseTo(Math.pow(1 - Math.pow(0.5, 1.5), 0.385), 6);
    // V-notch n = 2.5 -> (1 - 0.5^2.5)^0.385 = 0.92778
    expect(villemonteFactor(2, 1, 2.5)).toBeCloseTo(Math.pow(1 - Math.pow(0.5, 2.5), 0.385), 6);
  });

  it("handles circular and rectangular orifices with continuous partial-flow weir transition and submerged head", () => {
    const circ = { id: "o1", type: "orifice_circular" as const, invert_el_ft: 100, diameter_ft: 2.0, cd: 0.6 };
    const rect = { id: "o2", type: "orifice_rect" as const, invert_el_ft: 100, width_ft: 3.0, height_ft: 1.5, cd: 0.62 };

    // Continuity at crown (y = D and y = H)
    const circBelow = evaluateOutletStage(circ, 101.9999);
    const circAt = evaluateOutletStage(circ, 102.0);
    expect(circBelow.flowMode).toBe("partial_orifice_weir");
    expect(circAt.flowMode).toBe("free_orifice");
    expect(circBelow.dischargeCfs).toBeCloseTo(circAt.dischargeCfs, 2);

    const rectBelow = evaluateOutletStage(rect, 101.4999);
    const rectAt = evaluateOutletStage(rect, 101.5);
    expect(rectBelow.flowMode).toBe("partial_orifice_weir");
    expect(rectAt.flowMode).toBe("free_orifice");
    expect(rectBelow.dischargeCfs).toBeCloseTo(rectAt.dischargeCfs, 2);

    // Submerged full orifice uses H_eff = WSE - TW
    const subRect = evaluateOutletStage(rect, 104.0, 102.0);
    expect(subRect.flowMode).toBe("submerged_orifice");
    expect(subRect.effectiveHeadFt).toBeCloseTo(2.0, 6);
    expect(subRect.dischargeCfs).toBeLessThan(evaluateOutletStage(rect, 104.0).dischargeCfs);

    // Monotonicity across crown even under high tailwater
    let prevQ = 0;
    for (let y = 0; y <= 3.0; y += 0.1) {
      const q = evaluateOutletStage(circ, 100 + y, 101.8).dischargeCfs;
      expect(q).toBeGreaterThanOrEqual(prevQ - 1e-9);
      prevQ = q;
    }
  });

  it("reports orifice_controlled regime when low-flow orifice governs discharge", () => {
    const parsed = weirOrificeSpillwayInputSchema.parse({
      design_inflow_cfs: 4.0,
      top_of_dam_el_ft: 106.0,
      min_freeboard_ft: 1.0,
      stages: [
        { id: "low-orifice", type: "orifice_circular", invert_el_ft: 100.0, diameter_ft: 1.0, cd: 0.6 },
        { id: "high-weir", type: "sharp_crested_rect", invert_el_ft: 104.0, crest_length_ft: 8.0, n_contractions: 2 },
      ],
    });
    const out = solveWeirOrificeSpillway(parsed);
    expect(out.detail.status).toBe("pass");
    expect(out.detail.controllingRegime).toBe("orifice_controlled");
    expect(out.detail.stages[0]?.active).toBe(true);
    expect(out.detail.stages[1]?.active).toBe(false);
    expect(out.detail.stages[0]?.velocityFps).toBeGreaterThan(4);
  });

  it("evaluates an explicit design_wse_ft and flags overtopping when WSE > top_of_dam_el_ft", () => {
    const parsed = weirOrificeSpillwayInputSchema.parse({
      design_inflow_cfs: 150,
      top_of_dam_el_ft: 105.0,
      min_freeboard_ft: 1.0,
      design_wse_ft: 105.4,
      stages: [
        { id: "weir", type: "broad_crested", invert_el_ft: 100.0, crest_length_ft: 4.0, cw: 2.85 },
      ],
    });
    const out = solveWeirOrificeSpillway(parsed);
    expect(out.detail.designWseSolved).toBe(false);
    expect(out.detail.designWseFt).toBe(105.4);
    expect(out.detail.overtopping).toBe(true);
    expect(out.detail.freeboardMet).toBe(false);
    expect(out.detail.status).toBe("fail");
    expect(out.issues.some((i) => i.severity === "error" && i.message.includes("overtops"))).toBe(true);
  });

  it("produces a strictly monotonic rating curve from lowest invert to top of dam", () => {
    const parsed = weirOrificeSpillwayInputSchema.parse({
      design_inflow_cfs: 45,
      top_of_dam_el_ft: 106.0,
      min_freeboard_ft: 1.0,
      rating_steps: 12,
      stages: [
        { id: "orif", type: "orifice_rect", invert_el_ft: 100.0, width_ft: 1.5, height_ft: 1.0 },
        { id: "vnotch", type: "v_notch", invert_el_ft: 101.5, notch_angle_deg: 60 },
        { id: "cip", type: "cipolletti", invert_el_ft: 103.5, crest_length_ft: 6.0 },
      ],
    });
    const out = solveWeirOrificeSpillway(parsed);
    const curve = out.detail.ratingCurve;
    expect(curve).toHaveLength(12);
    expect(curve[0]?.wseFt).toBe(100);
    expect(curve[0]?.totalQCfs).toBe(0);
    expect(curve[curve.length - 1]?.wseFt).toBe(106);
    expect(curve[curve.length - 1]?.freeboardFt).toBe(0);
    for (let i = 1; i < curve.length; i++) {
      expect(curve[i]!.wseFt).toBeGreaterThan(curve[i - 1]!.wseFt);
      expect(curve[i]!.totalQCfs).toBeGreaterThanOrEqual(curve[i - 1]!.totalQCfs);
    }
  });

  it("clamps USBR ogee head-ratio coefficient and warns when H/Hd > 1.33", () => {
    const parsed = weirOrificeSpillwayInputSchema.parse({
      design_inflow_cfs: 900,
      top_of_dam_el_ft: 112.0,
      min_freeboard_ft: 1.0,
      stages: [
        { id: "ogee", type: "ogee_spillway", invert_el_ft: 100.0, crest_length_ft: 15.0, co: 3.9, design_head_ft: 3.0 },
      ],
    });
    const out = solveWeirOrificeSpillway(parsed);
    const stage = out.detail.stages[0]!;
    expect(stage.headFt / 3.0).toBeGreaterThan(1.33);
    expect(stage.effectiveCoeff).toBeLessThanOrEqual(3.9 * 1.08 + 1e-6);
    expect(out.issues.some((i) => i.severity === "warning" && i.message.includes("H/Hd"))).toBe(true);
  });

  it("warns when Francis rectangular weir head exceeds L/3 with end contractions", () => {
    const parsed = weirOrificeSpillwayInputSchema.parse({
      design_inflow_cfs: 35,
      top_of_dam_el_ft: 106.0,
      min_freeboard_ft: 1.0,
      stages: [
        { id: "rect-weir", type: "sharp_crested_rect", invert_el_ft: 100.0, crest_length_ft: 3.0, n_contractions: 2 },
      ],
    });
    const out = solveWeirOrificeSpillway(parsed);
    expect(out.issues.some((i) => i.severity === "warning" && i.message.includes("Francis end-contraction"))).toBe(true);
  });

  it("refuses invalid stage definitions, duplicate ids, >6 stages, and invert >= top_of_dam", () => {
    expect(
      weirOrificeSpillwayInputSchema.safeParse({
        design_inflow_cfs: 10,
        top_of_dam_el_ft: 100,
        stages: [{ id: "w1", type: "sharp_crested_rect", invert_el_ft: 95 }], // missing crest_length_ft
      }).success,
    ).toBe(false);

    expect(
      weirOrificeSpillwayInputSchema.safeParse({
        design_inflow_cfs: 10,
        top_of_dam_el_ft: 100,
        stages: [
          { id: "dup", type: "v_notch", invert_el_ft: 95 },
          { id: "dup", type: "v_notch", invert_el_ft: 96 },
        ],
      }).success,
    ).toBe(false);

    expect(
      weirOrificeSpillwayInputSchema.safeParse({
        design_inflow_cfs: 10,
        top_of_dam_el_ft: 100,
        stages: [{ id: "bad-inv", type: "v_notch", invert_el_ft: 100 }],
      }).success,
    ).toBe(false);

    expect(
      weirOrificeSpillwayInputSchema.safeParse({
        design_inflow_cfs: 10,
        top_of_dam_el_ft: 110,
        stages: Array.from({ length: 7 }, (_, i) => ({ id: `s${i}`, type: "v_notch" as const, invert_el_ft: 100 + i })),
      }).success,
    ).toBe(false);
  });
});

describe("civil.weir_orifice_spillway live calculation sheet block", () => {
  it("builds a complete CalcSheetSpec matching the calc solver and chunks long stages_json", () => {
    const inputs = weirOrificeSpillwayInputSchema.parse({
      structure_name: "Multi-Stage Dam Outlet (6 Stages)",
      basis: "100-yr PMF check with 6 outlet stages",
      design_inflow_cfs: 180,
      top_of_dam_el_ft: 110.0,
      min_freeboard_ft: 1.5,
      tailwater_el_ft: 102.0,
      rating_steps: 6,
      stages: [
        { id: "s1-orifice-circ", label: "Primary 12-in Circular Orifice", type: "orifice_circular", invert_el_ft: 100.0, diameter_ft: 1.0, cd: 0.6 },
        { id: "s2-orifice-rect", label: "Secondary Rectangular Orifice", type: "orifice_rect", invert_el_ft: 101.0, width_ft: 1.5, height_ft: 1.0, cd: 0.6 },
        { id: "s3-vnotch", label: "Water-Quality 90-deg V-Notch Weir", type: "v_notch", invert_el_ft: 102.0, notch_angle_deg: 90, cv: 2.5 },
        { id: "s4-sharp-rect", label: "Contracted Rectangular Riser Weir", type: "sharp_crested_rect", invert_el_ft: 103.5, crest_length_ft: 6.0, cw: 3.33, n_contractions: 2 },
        { id: "s5-cipolletti", label: "Auxiliary Cipolletti Weir", type: "cipolletti", invert_el_ft: 105.0, crest_length_ft: 8.0, cw: 3.367 },
        { id: "s6-broad-emerg", label: "Emergency Broad-Crested Spillway", type: "broad_crested", invert_el_ft: 106.5, crest_length_ft: 20.0, cw: 2.85 },
      ],
    });
    const encoded = JSON.stringify(inputs.stages);
    expect(encoded.length).toBeGreaterThan(CALC_OPTION_LENGTH);

    const options = weirOrificeSpillwaySheetOptions(inputs, "OS-1");
    expect(options.stages_json).toBeUndefined();
    expect(options.stages_json_0).toBeDefined();

    const spec = weirOrificeSpillwaySheetSpec({ options });
    if ("refused" in spec) throw new Error(spec.refused);
    expect(spec.template).toBe(WEIR_ORIFICE_SPILLWAY_CALC_ID);
    expect(spec.title).toContain("OS-1");
    expect(spec.sections?.length).toBe(3);
    expect(spec.sections?.[0]?.rows).toHaveLength(6);
    expect(spec.sections?.[1]?.rows).toHaveLength(6);

    const calcRun = runPackCalc(civilSet, { calc: WEIR_ORIFICE_SPILLWAY_CALC_ID, inputs });
    if (!calcRun.ok) throw new Error(calcRun.reason);
    const detail = calcRun.run.detail as WeirOrificeSpillwayDetail;
    const designWseInput = spec.inputs.find((i) => i.key === "design_wse");
    expect(designWseInput?.bind).toEqual({ from: "typed", value: detail.designWseFt });
  });

  it("refuses unknown sheet options or conflicting stages_json", () => {
    const unknown = weirOrificeSpillwayInputsFromOptions({ stages_json: "[]", bogus_key: 1 });
    expect("refused" in unknown && unknown.refused).toContain("bogus_key");

    const both = weirOrificeSpillwayInputsFromOptions({ stages_json: "[]", stages_json_0: "[]" });
    expect("refused" in both && both.refused).toContain("not both");

    expect(WEIR_ORIFICE_SPILLWAY_SHEET.discipline).toBe("civil");
  });
});

it("does not mark a submerged transition solved when no stage balances the inflow", () => {
  const parsed = weirOrificeSpillwayInputSchema.parse({
    design_inflow_cfs: 3.2, top_of_dam_el_ft: 104, tailwater_el_ft: 100.45,
    stages: [{ id: "rect", type: "orifice_rect", invert_el_ft: 100, width_ft: 1, height_ft: 1, cd: 0.6 }],
  });
  // Just below the crown the partial-flow equation passes ~2.96 cfs.
  // At the crown the full-orifice equation passes ~3.40 cfs.
  const out = solveWeirOrificeSpillway(parsed);
  expect(out.detail.designWseSolved).toBe(false);
  expect(out.detail.status).toBe("fail");
  expect(out.issues.some((issue) => issue.message.includes("balance"))).toBe(true);
  expect(out.values.find((v) => v.key === "design_wse_ft")?.value).toBeNull();
  const spec = weirOrificeSpillwaySheetSpec({ options: weirOrificeSpillwaySheetOptions(parsed, "OS-2") });
  if ("refused" in spec) throw new Error(spec.refused);
  expect(spec.result.label).toContain("UNRESOLVED");
  // At an explicitly specified water level the question is instead capacity.
  const supplied = solveWeirOrificeSpillway({ ...parsed, design_wse_ft: 101 });
  expect(supplied.detail.status).toBe("pass");
});
