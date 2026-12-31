/**
 * @jest-environment node
 *
 * Unit and reference-case verification for `struct.nds_timber_column`
 * (AWC NDS-2024 §3.7 column buckling CP & §3.9.2 combined axial + biaxial
 * bending interaction) and its live calculation sheet block.
 */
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
  it("defines struct.nds_timber_column v1.0.0 with five reference cases (one edge)", () => {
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
        b_in: 5.5,
        d_in: 5.5,
        lx_ft: 8,
        P_kips: 10,
        CD: 1.0,
      });
      const detail: NdsTimberColumnResult = evaluateNdsTimberColumn(parsed);
      expect(detail.status).toBe("PASS");
      expect(detail.memberType).toBe(NDS_TIMBER_COLUMN_PRESETS[preset].member_type);
      expect(detail.cFactor).toBe(detail.memberType === "sawn_lumber" ? 0.8 : 0.9);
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
        b_in: 5.5,
        d_in: 5.5,
        lx_ft: 10,
        P_kips: 15,
      }),
    );
    const incisedHot = evaluateNdsTimberColumn(
      ndsTimberColumnInputSchema.parse({
        preset: "df_larch_no1",
        b_in: 5.5,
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
      { preset: "df_larch_no1", design_basis: "ASD", lambda: 0.8, b_in: 5.5, d_in: 5.5, lx_ft: 10, P_kips: 10 },
      { preset: "df_larch_no1", design_basis: "LRFD", CD: 1.15, b_in: 5.5, d_in: 5.5, lx_ft: 10, P_kips: 10 },
      { preset: "glulam_24f_v4_df", member_type: "sawn_lumber", b_in: 5.5, d_in: 12, lx_ft: 10, P_kips: 10 },
      { member_type: "sawn_lumber", b_in: 5.5, d_in: 5.5, lx_ft: 10, P_kips: 10 },
      { member_type: "sawn_lumber", Fc_psi: 1200, E_min_psi: 500_000, b_in: 5.5, d_in: 5.5, lx_ft: 10, P_kips: 10, Mx_kip_ft: 5 },
      { preset: "glulam_24f_v4_df", b_in: 6.75, d_in: 12, lx_ft: 12, P_kips: 20, CF: 1.0 },
      { preset: "df_larch_no1", b_in: 5.5, d_in: 5.5, lx_ft: 10, P_kips: 20, CV: 0.95 },
      { preset: "glulam_24f_v4_df", b_in: 6.75, d_in: 12, lx_ft: 12, P_kips: 20, Ci: 0.8 },
      { preset: "df_larch_no1", b_in: 5.5, d_in: 5.5, lx_ft: 10, P_kips: 0 },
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
