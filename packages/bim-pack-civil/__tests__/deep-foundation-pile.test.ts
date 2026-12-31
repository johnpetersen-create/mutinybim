/**
 * @jest-environment node
 *
 * Unit tests for `civil.deep_foundation_pile` (FHWA GEC-10 / GEC-12 & AASHTO
 * LRFD §10.7–10.8): drilled shafts, driven piles (closed pipe, precast square,
 * H-pile), multi-layer effective stress with GWT, clay/sand/rock-socket side &
 * tip resistance, downdrag, uplift with buoyant weight, structural cap, pile
 * group Converse-Labarre vs Terzaghi-Peck block failure, live sheet block
 * rendering + chunking, determinism, and strict input refusal.
 */
import { PackSet, runPackCalc, withPackSet } from "@permitzip/bim-pack";
import { DEFAULT_SETTINGS, type ModelState } from "@permitzip/bim-kernel";
import { calcSheetTemplate, evaluateCalcSheet, renderCalcSheet } from "@permitzip/bim-kernel/calc-sheets";
import {
  CIVIL_PACK,
  DEEP_FOUNDATION_PILE_CALC_ID,
  DEEP_FOUNDATION_PILE_REFERENCES,
  DEEP_FOUNDATION_PILE_SHEET_ID,
  deepFoundationPileInputsFromOptions,
  deepFoundationPileSheetOptions,
  deepFoundationPileSheetSpec,
  solveDeepFoundationPile,
  type DeepFoundationPileInput,
  type DeepFoundationPileResult,
} from "../src";

const CIVIL_SET = PackSet.create([CIVIL_PACK]);

const EMPTY_MODEL: ModelState = {
  modelId: "test-deep-foundation-pile",
  revision: 0 as ModelState["revision"],
  elements: {},
  connections: [],
  settings: DEFAULT_SETTINGS,
};

function valMap(inputs: DeepFoundationPileInput): {
  readonly values: Record<string, string | number | boolean | null>;
  readonly detail: DeepFoundationPileResult;
  readonly runKey: string;
  readonly issues: readonly { readonly severity: string; readonly message: string }[];
} {
  const res = runPackCalc(CIVIL_SET, { calc: DEEP_FOUNDATION_PILE_CALC_ID, inputs });
  if (!res.ok) throw new Error(res.reason);
  return {
    values: Object.fromEntries(res.run.values.map((v) => [v.key, v.value])),
    detail: res.run.detail as DeepFoundationPileResult,
    runKey: res.run.runKey,
    issues: res.run.issues,
  };
}

describe("civil.deep_foundation_pile reference cases", () => {
  it("pins 4 synthetic hand-worked reference cases and all pass through runPackCalc", () => {
    expect(DEEP_FOUNDATION_PILE_REFERENCES).toHaveLength(4);
    for (const ref of DEEP_FOUNDATION_PILE_REFERENCES) {
      const out = runPackCalc(CIVIL_SET, { calc: ref.calc, inputs: ref.inputs });
      if (!out.ok) throw new Error(out.reason);
      const map = Object.fromEntries(out.run.values.map((v) => [v.key, v]));
      for (const [k, exp] of Object.entries(ref.expect)) {
        const got = map[k];
        expect(got).toBeDefined();
        if (typeof exp.value === "number" && typeof got?.value === "number") {
          const tol = "tol" in exp ? exp.tol : 0;
          expect(Math.abs(got.value - exp.value)).toBeLessThanOrEqual(tol);
          expect(got.unit).toBe(exp.unit);
        } else {
          expect(got?.value).toBe(exp.value);
        }
      }
    }
  });
});

describe("civil.deep_foundation_pile physics & engineering branches", () => {
  it("handles all four foundation types cleanly and deterministically", () => {
    const baseLayers: DeepFoundationPileInput["layers"] = [
      { name: "Medium Clay", thickness_ft: 18, soil_type: "clay", gamma_pcf: 118, su_psf: 1500 },
      { name: "Dense Sand", thickness_ft: 32, soil_type: "sand", gamma_pcf: 124, phi_deg: 35, n60: 30 },
    ];
    const types: DeepFoundationPileInput["foundation_type"][] = [
      "drilled_shaft",
      "driven_pipe_closed",
      "driven_concrete_square",
      "driven_h_pile",
    ];
    for (const foundation_type of types) {
      const out = valMap({
        foundation_type,
        diameter_or_width_in: foundation_type === "drilled_shaft" ? 30 : 14,
        embedment_ft: 40,
        groundwater_depth_ft: 12,
        factored_compression_kips: 80,
        factored_uplift_kips: 25,
        layers: baseLayers,
      });
      expect(out.values.status).toBe("pass");
      expect(out.detail.single.nominalPositiveSideKips).toBeGreaterThan(0);
      expect(out.detail.tip.nominalTipKips).toBeGreaterThan(0);
      expect(out.detail.geometry.buoyantSelfWeightKips).toBeGreaterThan(0);
    }
    // H-pile buoyant steel self-weight should be significantly lower than precast concrete of equal bounding width
    const precast = valMap({
      foundation_type: "driven_concrete_square",
      diameter_or_width_in: 14,
      embedment_ft: 40,
      groundwater_depth_ft: 12,
      factored_compression_kips: 80,
      layers: baseLayers,
    });
    const hpile = valMap({
      foundation_type: "driven_h_pile",
      diameter_or_width_in: 14,
      embedment_ft: 40,
      groundwater_depth_ft: 12,
      factored_compression_kips: 80,
      layers: baseLayers,
    });
    expect(hpile.detail.geometry.buoyantSelfWeightKips).toBeLessThan(
      precast.detail.geometry.buoyantSelfWeightKips,
    );
  });

  it("reduces alpha linearly for very stiff clay (1.5 < Su/pa <= 2.5) and clamps at 0.45 above 2.5", () => {
    // Su = 4232.45 psf -> Su/pa = 2.0 -> alpha = 0.50
    const mid = solveDeepFoundationPile({
      foundation_type: "drilled_shaft",
      diameter_or_width_in: 36,
      embedment_ft: 30,
      top_exclusion_ft: 0,
      factored_compression_kips: 100,
      layers: [
        { name: "Very Stiff Clay", thickness_ft: 20, soil_type: "clay", gamma_pcf: 125, su_psf: 4232.45 },
        { name: "Dense Sand", thickness_ft: 20, soil_type: "sand", gamma_pcf: 125, phi_deg: 36, n60: 35 },
      ],
    }).detail;
    expect(mid.segments[0]?.coeffValue).toBeCloseTo(0.5, 3);

    // Su = 7000 psf -> Su/pa > 2.5 -> alpha = 0.45
    const hard = solveDeepFoundationPile({
      foundation_type: "drilled_shaft",
      diameter_or_width_in: 36,
      embedment_ft: 30,
      top_exclusion_ft: 0,
      factored_compression_kips: 100,
      layers: [
        { name: "Hard Clay", thickness_ft: 20, soil_type: "clay", gamma_pcf: 128, su_psf: 7000 },
        { name: "Dense Sand", thickness_ft: 20, soil_type: "sand", gamma_pcf: 125, phi_deg: 36, n60: 35 },
      ],
    }).detail;
    expect(hard.segments[0]?.coeffValue).toBe(0.45);
  });

  it("applies structural capacity cap when structural_limit_kips is below geotechnical capacity", () => {
    const out = valMap({
      foundation_type: "drilled_shaft",
      diameter_or_width_in: 36,
      embedment_ft: 45,
      groundwater_depth_ft: 15,
      factored_compression_kips: 350,
      structural_limit_kips: 300,
      layers: [
        { name: "Stiff Clay", thickness_ft: 25, soil_type: "clay", gamma_pcf: 120, su_psf: 2000 },
        { name: "Dense Sand", thickness_ft: 30, soil_type: "sand", gamma_pcf: 125, phi_deg: 36, n60: 35 },
      ],
    });
    expect(out.detail.single.structuralCapGoverns).toBe(true);
    expect(out.detail.single.designCompressionKips).toBe(300);
    expect(out.values.status).toBe("fail");
    expect(out.issues.some((i) => i.severity === "info" && i.message.includes("Structural capacity cap"))).toBe(true);
  });

  it("detects uplift governing and failure when factored_uplift_kips exceeds uplift capacity", () => {
    const out = valMap({
      foundation_type: "drilled_shaft",
      diameter_or_width_in: 36,
      embedment_ft: 45,
      groundwater_depth_ft: 15,
      factored_compression_kips: 100,
      factored_uplift_kips: 320,
      layers: [
        { name: "Stiff Clay", thickness_ft: 25, soil_type: "clay", gamma_pcf: 120, su_psf: 2000 },
        { name: "Dense Sand", thickness_ft: 30, soil_type: "sand", gamma_pcf: 125, phi_deg: 36, n60: 35 },
      ],
    });
    expect(out.values.status).toBe("fail");
    expect(out.values.governing_mode).toBe("uplift");
    expect(out.detail.checks.compressionPass).toBe(true);
    expect(out.detail.checks.upliftPass).toBe(false);
  });

  it("identifies Terzaghi-Peck block failure governing for tightly spaced large group in soft clay and warns when spacing < 2.5D", () => {
    const out = valMap({
      foundation_type: "driven_concrete_square",
      diameter_or_width_in: 14,
      embedment_ft: 90,
      groundwater_depth_ft: 5,
      design_method: "ASD",
      factored_compression_kips: 400,
      group: { rows: 6, cols: 6, spacing_diameters: 2.0 },
      layers: [
        { name: "Soft Clay", thickness_ft: 110, soil_type: "clay", gamma_pcf: 110, su_psf: 600 },
      ],
    });
    expect(out.detail.group).not.toBeNull();
    expect(out.detail.group?.governingMode).toBe("block");
    expect(out.detail.group!.blockDesignCompressionKips).toBeLessThan(
      out.detail.group!.efficiencyDesignCompressionKips,
    );
    expect(out.issues.some((i) => i.severity === "warning" && i.message.includes("2.5D"))).toBe(true);
  });

  it("produces identical canonical JSON and runKey regardless of input key order", () => {
    const a: DeepFoundationPileInput = {
      foundation_type: "drilled_shaft",
      diameter_or_width_in: 36,
      embedment_ft: 45,
      groundwater_depth_ft: 15,
      factored_compression_kips: 300,
      layers: [
        { name: "Clay", thickness_ft: 25, soil_type: "clay", gamma_pcf: 120, su_psf: 2000 },
        { name: "Sand", thickness_ft: 30, soil_type: "sand", gamma_pcf: 125, phi_deg: 36, n60: 35 },
      ],
    };
    const b = Object.fromEntries(Object.entries(a).reverse()) as unknown as DeepFoundationPileInput;
    const ra = runPackCalc(CIVIL_SET, { calc: DEEP_FOUNDATION_PILE_CALC_ID, inputs: a });
    const rb = runPackCalc(CIVIL_SET, { calc: DEEP_FOUNDATION_PILE_CALC_ID, inputs: b });
    if (!ra.ok || !rb.ok) throw new Error("Expected both runs to succeed");
    expect(ra.run.runKey).toBe(rb.run.runKey);
    expect(ra.run.values).toEqual(rb.run.values);
  });

  it("refuses invalid profiles, missing soil parameters, or under-sized groups", () => {
    // Total layer depth < embedment
    const shortProfile = runPackCalc(CIVIL_SET, {
      calc: DEEP_FOUNDATION_PILE_CALC_ID,
      inputs: {
        foundation_type: "drilled_shaft",
        diameter_or_width_in: 36,
        embedment_ft: 40,
        factored_compression_kips: 200,
        layers: [{ thickness_ft: 25, soil_type: "clay", gamma_pcf: 120, su_psf: 1500 }],
      },
    });
    expect(shortProfile.ok).toBe(false);
    expect(!shortProfile.ok && shortProfile.reason).toContain("less than embedment_ft");

    // Clay missing su_psf
    const noSu = runPackCalc(CIVIL_SET, {
      calc: DEEP_FOUNDATION_PILE_CALC_ID,
      inputs: {
        foundation_type: "drilled_shaft",
        diameter_or_width_in: 36,
        embedment_ft: 20,
        factored_compression_kips: 100,
        layers: [{ thickness_ft: 30, soil_type: "clay", gamma_pcf: 120 }],
      },
    });
    expect(noSu.ok).toBe(false);
    expect(!noSu.ok && noSu.reason).toContain("su_psf");

    // Rock socket missing qu_psi
    const noQu = runPackCalc(CIVIL_SET, {
      calc: DEEP_FOUNDATION_PILE_CALC_ID,
      inputs: {
        foundation_type: "drilled_shaft",
        diameter_or_width_in: 36,
        embedment_ft: 20,
        factored_compression_kips: 100,
        layers: [{ thickness_ft: 30, soil_type: "rock_socket", gamma_pcf: 145 }],
      },
    });
    expect(noQu.ok).toBe(false);
    expect(!noQu.ok && noQu.reason).toContain("qu_psi");

    // 1x1 group refused
    const badGroup = runPackCalc(CIVIL_SET, {
      calc: DEEP_FOUNDATION_PILE_CALC_ID,
      inputs: {
        foundation_type: "driven_h_pile",
        diameter_or_width_in: 12,
        embedment_ft: 30,
        factored_compression_kips: 80,
        group: { rows: 1, cols: 1, spacing_diameters: 3 },
        layers: [{ thickness_ft: 40, soil_type: "sand", gamma_pcf: 120, phi_deg: 33 }],
      },
    });
    expect(badGroup.ok).toBe(false);
    expect(!badGroup.ok && badGroup.reason).toContain("at least 2 piles");
  });
});

describe("civil.deep_foundation_pile live sheet block", () => {
  it("registers in CALC_SHEET_POINT, evaluates cleanly, and chunks long 10-layer profiles", () => {
    const tpl = withPackSet(CIVIL_SET, () => calcSheetTemplate(DEEP_FOUNDATION_PILE_SHEET_ID));
    expect(tpl).toBeDefined();
    expect(tpl?.discipline).toBe("civil");

    const manyLayers: DeepFoundationPileInput["layers"] = Array.from({ length: 10 }, (_, idx) => ({
      name: `Stratum ${idx + 1} Detailed Geotechnical Boring Log Layer Description`,
      thickness_ft: 6,
      soil_type: idx < 5 ? "clay" : idx < 9 ? "sand" : "rock_socket",
      gamma_pcf: idx < 5 ? 118 : idx < 9 ? 124 : 145,
      ...(idx < 5 ? { su_psf: 1500 + idx * 200 } : idx < 9 ? { phi_deg: 34, n60: 28 } : { qu_psi: 1200 }),
    }));
    const input: DeepFoundationPileInput = {
      foundation_name: "DS-10 Multi-Stratum Pier Shaft",
      foundation_type: "drilled_shaft",
      diameter_or_width_in: 42,
      embedment_ft: 58,
      groundwater_depth_ft: 14,
      design_method: "LRFD",
      factored_compression_kips: 650,
      factored_uplift_kips: 150,
      layers: manyLayers,
    };

    const opts = deepFoundationPileSheetOptions(input, "DS-10");
    expect(opts.layers_json_0).toBeDefined();
    expect(opts.layers_json).toBeUndefined();

    const parsed = deepFoundationPileInputsFromOptions(opts);
    expect("inputs" in parsed).toBe(true);

    const spec = deepFoundationPileSheetSpec({ options: opts }, EMPTY_MODEL);
    if ("refused" in spec) throw new Error(spec.refused);
    const evaluated = evaluateCalcSheet({ elements: EMPTY_MODEL.elements }, spec, {
      tables: { table: () => null },
      limits: {},
    });
    if ("refused" in evaluated) throw new Error(evaluated.refused);
    const rendered = renderCalcSheet(spec, evaluated);
    expect(rendered.unresolved).toEqual([]);
    expect(rendered.text).toContain("DEEP FOUNDATION AXIAL CAPACITY");
    expect(rendered.text).toContain("DS-10");
    expect(rendered.text).toContain("Subsurface Effective Stress & Side Resistance Profile");
    expect(rendered.text).toContain("PASS");
  });

  it("refuses unknown sheet options and incomplete group options", () => {
    const unknown = deepFoundationPileInputsFromOptions({
      foundation_type: "drilled_shaft",
      layers_json: "[]",
      bogus_key: 1,
    });
    expect("refused" in unknown && unknown.refused).toContain("bogus_key");

    const halfGroup = deepFoundationPileInputsFromOptions({
      foundation_type: "driven_concrete_square",
      diameter_or_width_in: 14,
      embedment_ft: 40,
      factored_compression_kips: 200,
      group_rows: 3,
      layers_json: JSON.stringify([{ thickness_ft: 50, soil_type: "sand", gamma_pcf: 122, phi_deg: 34 }]),
    });
    expect("refused" in halfGroup && halfGroup.refused).toContain("group_cols");
  });
});

describe("bearing below the pile tip", () => {
  const sand = { name: "Dense sand", thickness_ft: 30, soil_type: "sand", gamma_pcf: 120, n60: 35 } as const;
  const soft = { name: "Soft clay", thickness_ft: 10, soil_type: "clay", gamma_pcf: 110, su_psf: 500 } as const;
  const input: DeepFoundationPileInput = {
    foundation_type: "drilled_shaft", diameter_or_width_in: 36, embedment_ft: 30,
    factored_compression_kips: 10, layers: [sand, soft],
  };

  it("uses the material below the bearing face at an interface", () => {
    const out = valMap(input);
    expect(out.detail.tip.bearingLayerIndex).toBe(2);
    expect(out.detail.tip.unitTipKsf).toBe(4.5); // Nc * su = 9 * 0.5 ksf
    expect(out.detail.segments.every(row => row.layerIndex === 1)).toBe(true);
  });

  it("retains the single-stratum calculation but flags punch-through on the live sheet and in the result", () => {
    const thin = { ...input, embedment_ft: 29.75 };
    const out = valMap(thin);
    expect(out.detail.tip.unitTipKsf).toBe(42);
    expect(out.values.status).toBe("review");
    expect(out.detail.tip.belowTipReview).toContain("0.250 ft");
    expect(out.issues.some(i => i.severity === "warning" && i.message.includes("Soft clay"))).toBe(true);
    const spec = deepFoundationPileSheetSpec({ options: deepFoundationPileSheetOptions(thin, "DS-1") }, EMPTY_MODEL);
    if ("refused" in spec) throw new Error(spec.refused);
    const evaluated = evaluateCalcSheet({ elements: EMPTY_MODEL.elements }, spec, { tables: { table: () => null }, limits: {} });
    if ("refused" in evaluated) throw new Error(evaluated.refused);
    const rendered = renderCalcSheet(spec, evaluated);
    expect(rendered.unresolved).toEqual([]);
    expect(rendered.text).toContain("REVIEW");
    expect(rendered.text).toContain("punch-through");
    expect(rendered.text).toContain("Soft clay");
    expect(valMap({ ...thin, factored_compression_kips: 5000 }).values.status).toBe("fail");
    expect(valMap({ ...thin, group: { rows: 3, cols: 3, spacing_diameters: 3 } }).values.status).toBe("review");
  });

  it("checks beyond identical subdivisions and distinguishes absent profile data", () => {
    const thin = { ...input, embedment_ft: 29.75, layers: [sand, { ...sand, thickness_ft: 0.5 }] };
    expect(valMap(thin).values.status).toBe("pass");
    expect(valMap({ ...thin, layers: [...thin.layers, soft] }).detail.tip.belowTipReview).toContain("0.750 ft");
    const unknown = valMap({ ...input, layers: [sand] });
    expect(unknown.values.status).toBe("review");
    expect(unknown.detail.tip.belowTipReview).toContain("profile ends at the tip");
  });
});
