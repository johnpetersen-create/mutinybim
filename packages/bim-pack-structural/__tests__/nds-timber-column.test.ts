/**
 * @jest-environment node
 *
 * Unit and reference-case verification for `struct.nds_timber_column`
 * (AWC NDS-2024 §3.7 column buckling CP & §3.9.2 combined axial + biaxial
 * bending interaction) and its live calculation sheet block.
 */
import { evaluateCalcSheet, renderCalcSheet } from "@permitzip/bim-kernel/calc-sheets";
import { DEFAULT_SETTINGS, type ModelState, type Revision } from "@permitzip/bim-kernel/types";
import {
  NDS_TIMBER_COLUMN_CALC,
  NDS_TIMBER_COLUMN_CALC_ID,
  NDS_TIMBER_COLUMN_CALC_VERSION,
  NDS_TIMBER_COLUMN_EXAMPLE,
  NDS_TIMBER_COLUMN_PRESET_IDS,
  NDS_TIMBER_COLUMN_PRESETS,
  NDS_TIMBER_COLUMN_REFERENCES,
  NDS_TIMBER_COLUMN_SHEET,
  evaluateNdsTimberColumn,
  ndsTimberColumnInputSchema,
  ndsTimberColumnInputsFromOptions,
  ndsTimberColumnSheetOptions,
  ndsTimberColumnSheetSpec,
  runNdsTimberColumn,
  type NdsTimberColumnResult,
} from "../src";

const emptyModel: ModelState = { modelId: "nds-col-test", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };

describe("struct.nds_timber_column (AWC NDS-2024 §3.7 & §3.9.2)", () => {
  it("defines struct.nds_timber_column v1.1.0 with five reference cases (one edge)", () => {
    expect(NDS_TIMBER_COLUMN_CALC.info.id).toBe(NDS_TIMBER_COLUMN_CALC_ID);
    expect(NDS_TIMBER_COLUMN_CALC.info.version).toBe(NDS_TIMBER_COLUMN_CALC_VERSION);
    expect(NDS_TIMBER_COLUMN_REFERENCES).toHaveLength(5);
    expect(NDS_TIMBER_COLUMN_REFERENCES.filter((c) => c.edge)).toHaveLength(1);
  });

  it.each(NDS_TIMBER_COLUMN_REFERENCES.map((c) => [c.label, c] as const))("reference case matches hand calculation: %s", (_label, ref) => {
    const parsed = ndsTimberColumnInputSchema.parse(ref.inputs);
    const out = runNdsTimberColumn(parsed);
    const byKey = new Map(out.values.map((v) => [v.key, v]));
    for (const [key, expected] of Object.entries(ref.expect)) {
      const actual = byKey.get(key);
      expect(actual).toBeDefined();
      if (typeof expected.value === "number" && "tol" in expected) {
        expect(typeof actual?.value).toBe("number");
        expect(Math.abs((actual?.value as number) - expected.value)).toBeLessThanOrEqual(expected.tol);
        if (expected.unit !== undefined) expect(actual?.unit).toBe(expected.unit);
      } else {
        expect(actual?.value).toBe(expected.value);
      }
    }
  });

  it("supports all 10 built-in NDS species/grade presets cleanly", () => {
    expect(NDS_TIMBER_COLUMN_PRESET_IDS).toHaveLength(10);
    for (const preset of NDS_TIMBER_COLUMN_PRESET_IDS) {
      const parsed = ndsTimberColumnInputSchema.parse({
        design_basis: "ASD",
        preset,
        b_in: 3.5,
        d_in: 5.5,
        lx_ft: 8,
        P_kips: 5,
        CD: 1.0,
      });
      const detail: NdsTimberColumnResult = evaluateNdsTimberColumn(parsed);
      expect(detail.status).toBe("PASS");
      expect(detail.memberType).toBe(NDS_TIMBER_COLUMN_PRESETS[preset].member_type);
      expect(detail.cFactor).toBe(detail.memberType === "sawn_lumber" ? 0.8 : 0.9);
    }
  });

  it("preserves independent weak-axis values when strong-axis values are restated", () => {
    const options = {
      preset: "glulam_24f_v4_df",
      b_in: 6.75,
      d_in: 12,
      lx_ft: 8,
      P_kips: 0,
      My_kip_ft: 15,
      Fb_psi: 2_400,
      E_min_psi: 950_000,
    };
    const result = evaluateNdsTimberColumn(ndsTimberColumnInputSchema.parse(options));
    // Sy = d*b²/6 = 91.125 in³. No axial force, so DCR = My / (Sy * Fby).
    expect(result.fb2RefPsi).toBe(1_450);
    expect(result.eMinYRefPsi).toBe(850_000);
    expect(result.combinedDcr).toBeCloseTo((15 * 12_000) / (91.125 * 1_450), 10);
    expect(result.status).toBe("FAIL");
    const spec = ndsTimberColumnSheetSpec({ options });
    if ("refused" in spec) throw new Error(spec.refused);
    expect(spec.result.label).toContain("FAIL");

    const explicit = evaluateNdsTimberColumn(
      ndsTimberColumnInputSchema.parse({ ...options, Fb2_psi: 2_050, E_min_y_psi: 830_000 }),
    );
    expect(explicit.fb2RefPsi).toBe(2_050);
    expect(explicit.eMinYRefPsi).toBe(830_000);
    expect(explicit.status).toBe("PASS");
  });

  it("distinguishes project overrides and the generic PSL benchmark from Supplement values", () => {
    const options = { preset: "df_larch_no1", b_in: 3.5, d_in: 5.5, lx_ft: 8, P_kips: 5, Fc_psi: 1_421 };
    const mixed = runNdsTimberColumn(ndsTimberColumnInputSchema.parse(options));
    expect(mixed.detail.designValueSource).toContain("Fc_psi");
    expect(mixed.values.find((v) => v.key === "fc_star_psi")?.cite).toContainEqual(
      expect.objectContaining({ source: "design_criteria", code: "Given with the inputs", edition: null }),
    );
    const supplied = runNdsTimberColumn(ndsTimberColumnInputSchema.parse({ ...options, design_value_source: "Synthetic test" }));
    expect(supplied.detail.designValueSource).toBe("Synthetic test");
    const benchmark = runNdsTimberColumn(ndsTimberColumnInputSchema.parse({ preset: "psl_2_0e", b_in: 5.5, d_in: 5.5, lx_ft: 10, P_kips: 25 }));
    expect(benchmark.values.find((v) => v.key === "fc_star_psi")?.cite).toContainEqual(
      expect.objectContaining({ source: "design_criteria", code: "Generic PSL benchmark", edition: null }),
    );
  });

  it("agrees with the sheet at the stated axial capacity and on either side of it", () => {
    const post = { preset: "df_larch_no1", b_in: 3.5, d_in: 3.5, lx_ft: 9, P_kips: 1 };
    const capacity = evaluateNdsTimberColumn(ndsTimberColumnInputSchema.parse(post)).axialCapacityKips;
    expect(capacity).toBeCloseTo(5.97978207170301, 12);
    // Around this capacity, consecutive representable values are 2^-50 kip apart.
    for (const step of [-1, 0, 1]) {
      const options = { ...post, P_kips: capacity + step * 2 ** -50 };
      const result = evaluateNdsTimberColumn(ndsTimberColumnInputSchema.parse(options));
      const spec = ndsTimberColumnSheetSpec({ options });
      if ("refused" in spec) throw new Error(spec.refused);
      const ev = evaluateCalcSheet(emptyModel, spec, { tables: { table: () => null }, limits: {} });
      if ("refused" in ev) throw new Error(ev.refused);
      expect(result.axialUtilization).toBe(ev.values.axial_dc);
      expect(result.status).toBe(step > 0 ? "FAIL" : "PASS");
      if (step === 0) expect(result.axialUtilization).toBe(1);
    }
  });

  it("keeps a near-limit axial failure on the same side of unity in the run and sheet", () => {
    const options = { ...NDS_TIMBER_COLUMN_EXAMPLE, lx_ft: 22, ly_ft: 22, CD: 1.6, P_kips: 6.562 };
    const out = runNdsTimberColumn(ndsTimberColumnInputSchema.parse(options));
    // le/d = 48. Evaluate the rationalized quadratic root, independent of the stability helper.
    const alpha = (0.822 * 620_000) / (48 ** 2 * 2_400);
    const cp = (2 * alpha) / (1 + alpha + Math.sqrt((1 + alpha) ** 2 - 4 * 0.8 * alpha));
    const capacity = (2_400 * cp * 30.25) / 1_000;
    expect(capacity).toBeCloseTo(6.560874635, 8);
    expect(out.detail.status).toBe("FAIL");
    const spec = ndsTimberColumnSheetSpec({ options });
    if ("refused" in spec) throw new Error(spec.refused);
    const ev = evaluateCalcSheet(emptyModel, spec, { tables: { table: () => null }, limits: {} });
    if ("refused" in ev) throw new Error(ev.refused);
    expect(ev.values.p_cap).toBeCloseTo(capacity, 8);
    expect(ev.values.axial_dc).toBeGreaterThan(1);
    expect(ev.values.axial_dc).toBeCloseTo(options.P_kips / capacity, 10);
    const ratio = (options.P_kips / capacity).toFixed(6);
    const text = renderCalcSheet(spec, ev).text;
    expect(text).toContain(ratio);
    expect(text).toContain(`Pure axial utilization P / P_cap | ${ratio} |`);
    expect(text.split("\n")).toContain(`Result: Governing status: FAIL (Axial D/C) = ${ratio}`);
    expect(out.values.find((v) => v.key === "p_cap_kips")?.value).toBeCloseTo(capacity, 8);
    expect(out.values.find((v) => v.key === "axial_utilization")?.value).toBeGreaterThan(1);
  });

  it("prints the product approval warning for wet service SCL only", () => {
    for (const wet of [true, false]) {
      const options = { preset: "psl_2_0e", b_in: 5.5, d_in: 5.5, lx_ft: 8, P_kips: 10, wet_service: wet };
      const out = runNdsTimberColumn(ndsTimberColumnInputSchema.parse(options));
      const spec = ndsTimberColumnSheetSpec({ options });
      if ("refused" in spec) throw new Error(spec.refused);
      const ev = evaluateCalcSheet(emptyModel, spec, { tables: { table: () => null }, limits: {} });
      if ("refused" in ev) throw new Error(ev.refused);
      const message = "wet service requires manufacturer approval";
      expect(out.issues.some((i) => i.message.includes(message))).toBe(wet);
      expect(renderCalcSheet(spec, ev).text.includes(message)).toBe(wet);
    }
  });

  it("supports explicit custom reference design values without a preset (SCL + biaxial + eccentricity)", () => {
    const parsed = ndsTimberColumnInputSchema.parse({
      mark: "C-CUSTOM",
      design_basis: "ASD",
      member_type: "scl",
      Fc_psi: 2400,
      Fb_psi: 2600,
      E_min_psi: 1_000_000,
      Fv_psi: 285,
      Fc_perp_psi: 700,
      design_value_source: "Synthetic SCL evaluation report benchmark",
      b_in: 5.25,
      d_in: 9.25,
      lx_ft: 12,
      ly_ft: 6,
      kx: 1.0,
      ky: 1.0,
      P_kips: 30,
      Mx_kip_ft: 4,
      My_kip_ft: 1.2,
      ex_in: 0.75,
      ey_in: 0.5,
      CD: 1.15,
      CV: 0.96,
    });
    const detail = evaluateNdsTimberColumn(parsed);
    expect(detail.cFactor).toBe(0.9);
    expect(detail.mxTotalKipFt).toBeCloseTo(4 + (30 * 0.75) / 12, 6);
    expect(detail.myTotalKipFt).toBeCloseTo(1.2 + (30 * 0.5) / 12, 6);
    expect(detail.isBiaxial).toBe(true);
    expect(detail.eulerBucklingOk).toBe(true);
    expect(detail.combinedDcr).not.toBeNull();
    expect(detail.combinedDcr ?? 2).toBeLessThan(1.0);
    expect(detail.status).toBe("PASS");
  });

  it("checks incising factor Ci and temperature factor Ct on sawn lumber", () => {
    const base = evaluateNdsTimberColumn(
      ndsTimberColumnInputSchema.parse({
        preset: "df_larch_no1",
        b_in: 3.5,
        d_in: 5.5,
        lx_ft: 10,
        P_kips: 15,
      }),
    );
    const incisedHot = evaluateNdsTimberColumn(
      ndsTimberColumnInputSchema.parse({
        preset: "df_larch_no1",
        b_in: 3.5,
        d_in: 5.5,
        lx_ft: 10,
        P_kips: 15,
        Ci: 0.8,
        Ct: 0.8,
      }),
    );
    expect(incisedHot.factors.CiStrength).toBe(0.8);
    expect(incisedHot.factors.CiEmin).toBe(0.95);
    expect(incisedHot.fcPrimePsi).toBeLessThan(base.fcPrimePsi);
    expect(incisedHot.eMinXAdjustedPsi).toBeCloseTo(base.eMinXAdjustedPsi * 0.95 * 0.8, 1);
  });

  it("applies compression_edge_braced to hold CL = 1.0 and skips LTB reduction in Eq. 3.9-3", () => {
    const unbraced = evaluateNdsTimberColumn(
      ndsTimberColumnInputSchema.parse({
        preset: "glulam_24f_v4_df",
        b_in: 5.125,
        d_in: 15,
        lx_ft: 18,
        ly_ft: 18,
        P_kips: 20,
        Mx_kip_ft: 15,
        My_kip_ft: 2,
      }),
    );
    const braced = evaluateNdsTimberColumn(
      ndsTimberColumnInputSchema.parse({
        preset: "glulam_24f_v4_df",
        b_in: 5.125,
        d_in: 15,
        lx_ft: 18,
        ly_ft: 18,
        P_kips: 20,
        Mx_kip_ft: 15,
        My_kip_ft: 2,
        compression_edge_braced: true,
      }),
    );
    expect(unbraced.factors.CL).toBeLessThan(1.0);
    expect(braced.factors.CL).toBe(1.0);
    expect(braced.fbEPsi).toBeNull();
    expect(braced.combinedDcr ?? 99).toBeLessThan(unbraced.combinedDcr ?? 0);
  });

  it("emits bearing-perpendicular advisory warning without failing column when fc > F'c-perp", () => {
    const parsed = ndsTimberColumnInputSchema.parse(NDS_TIMBER_COLUMN_EXAMPLE);
    const out = runNdsTimberColumn(parsed);
    const detail = out.detail;
    // Example: fc = 826.4 psi > Fc-perp' = 625 psi -> advisory warning, still PASS
    expect(detail.status).toBe("PASS");
    expect(detail.bearingPerpAdvisory).toBe("exceeds_fc_perp");
    expect(out.issues.some((i) => i.severity === "warning" && i.message.includes("Bearing-perpendicular advisory"))).toBe(true);
    expect(out.issues.filter((i) => i.severity === "error")).toEqual([]);
  });

  it("refuses invalid combinations (ASD + lambda, LRFD + CD, conflicting member_type, missing custom values, glulam + CF)", () => {
    const badInputs: readonly Record<string, unknown>[] = [
      { preset: "df_larch_no1", design_basis: "ASD", lambda: 0.8, b_in: 3.5, d_in: 5.5, lx_ft: 10, P_kips: 10 },
      { preset: "df_larch_no1", design_basis: "LRFD", CD: 1.15, b_in: 3.5, d_in: 5.5, lx_ft: 10, P_kips: 10 },
      { preset: "glulam_24f_v4_df", member_type: "sawn_lumber", b_in: 5.5, d_in: 12, lx_ft: 10, P_kips: 10 },
      { member_type: "sawn_lumber", b_in: 5.5, d_in: 5.5, lx_ft: 10, P_kips: 10 },
      { member_type: "sawn_lumber", Fc_psi: 1200, E_min_psi: 500_000, b_in: 5.5, d_in: 5.5, lx_ft: 10, P_kips: 10, Mx_kip_ft: 5 },
      { preset: "glulam_24f_v4_df", b_in: 6.75, d_in: 12, lx_ft: 12, P_kips: 20, CF: 1.0 },
      { preset: "df_larch_no1", b_in: 3.5, d_in: 5.5, lx_ft: 10, P_kips: 20, CV: 0.95 },
      { preset: "glulam_24f_v4_df", b_in: 6.75, d_in: 12, lx_ft: 12, P_kips: 20, Ci: 0.8 },
      { preset: "df_larch_no1", b_in: 3.5, d_in: 5.5, lx_ft: 10, P_kips: 0 },
    ];
    for (const inputs of badInputs) {
      expect(ndsTimberColumnInputSchema.safeParse(inputs).success).toBe(false);
    }
  });

  it("round-trips sheet block options cleanly and builds a valid CalcSheetSpec", () => {
    const built = ndsTimberColumnSheetOptions({
      mark: "C-GL2",
      design_basis: "ASD",
      preset: "glulam_24f_v4_df",
      b_in: 6.75,
      d_in: 12,
      lx_ft: 16,
      ly_ft: 8,
      P_kips: 45,
      Mx_kip_ft: 12,
      CD: 1.6,
    });
    expect("options" in built).toBe(true);
    if (!("options" in built)) return;

    const back = ndsTimberColumnInputsFromOptions(built.options);
    expect("inputs" in back).toBe(true);

    const spec = ndsTimberColumnSheetSpec({ options: built.options });
    expect("refused" in spec).toBe(false);
    if ("refused" in spec) return;
    expect(spec.template).toBe("struct.nds_timber_column");
    expect(spec.title).toContain("C-GL2");
    expect(spec.sections).toHaveLength(3);
    expect(spec.steps.length).toBeGreaterThanOrEqual(4);
    expect(NDS_TIMBER_COLUMN_SHEET.build(emptyModel, { options: built.options })).toEqual(spec);

    const refusedUnknown = ndsTimberColumnInputsFromOptions({ ...built.options, badOption: 123 });
    expect("refused" in refusedUnknown).toBe(true);
  });
});

it("keeps a dimension-lumber preset off a solid timber, including old sheet options", () => {
  const options = { preset: "df_larch_no1", b_in: 5.5, d_in: 5.5, lx_ft: 10, P_kips: 25 };
  expect(ndsTimberColumnInputSchema.safeParse(options).success).toBe(false);
  expect(ndsTimberColumnSheetSpec({ options })).toMatchObject({ refused: expect.stringContaining("Table 4D") });
});

it("applies the timber depth factor to bending only", () => {
  const r = evaluateNdsTimberColumn(ndsTimberColumnInputSchema.parse({
    ...NDS_TIMBER_COLUMN_EXAMPLE, d_in: 16, Fb_psi: 1000, Mx_kip_ft: 1, CD: 1, compression_edge_braced: true,
  }));
  expect(r.fcStarPsi).toBe(1500);
  expect(r.fb1PrimePsi).toBeCloseTo(1000 * (12 / 16) ** (1 / 9), 6);
});

it("magnifies the eccentric component of the moment on the direct-load sheet", () => {
  const r = evaluateNdsTimberColumn(ndsTimberColumnInputSchema.parse({
    ...NDS_TIMBER_COLUMN_EXAMPLE, Fb_psi: 1200, ex_in: 0.75, P_kips: 10, CD: 1, compression_edge_braced: true,
  }));
  const ratio = (10_000 / 30.25) / (0.822 * 620000 / (120 / 5.5) ** 2);
  const term = (10000 * 0.75 / (5.5 ** 3 / 6)) * (1 + 0.234 * ratio) / (1200 * (1 - ratio));
  expect(r.combinedDcr).toBeCloseTo(r.axialUtilization ** 2 + term, 8);
});

it("checks lateral stability even without weak-axis bending", () => {
  const inputs = {
    member_type: "glulam", Fc_psi: 1400, Fb_psi: 2400, E_min_psi: 950000, E_min_y_psi: 800000,
    b_in: 3.125, d_in: 18, lx_ft: 10, ly_ft: 10, lu_ft: 20, P_kips: 1, Mx_kip_ft: 20,
    compression_edge_braced: false,
  };
  const r = evaluateNdsTimberColumn(ndsTimberColumnInputSchema.parse(inputs));
  expect(r.fb2StressPsi).toBe(0);
  expect(r.magnificationDenom1).toBeGreaterThan(0);
  expect(r.magnificationDenom2).toBeLessThan(0);
  expect(r.combinedDcr).toBeNull();
  expect(r.status).toBe("FAIL");
  expect(ndsTimberColumnInputSchema.safeParse({ ...inputs, E_min_y_psi: undefined }).success).toBe(false);
});
