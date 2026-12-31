/**
 * @jest-environment node
 *
 * ACI 318-19 reinforced concrete rectangular & flanged (T-beam) flexure,
 * one-way shear, ductility, and reinforcement limit checks (`struct.rc_beam`)
 * and live calculation sheet block (`RC_BEAM_SHEET`).
 */
import {
  RC_BEAM_CALC,
  RC_BEAM_CALC_ID,
  RC_BEAM_EXAMPLE,
  RC_BEAM_REFERENCES,
  RC_BEAM_SHEET_ID,
  rcBeam,
  rcBeamInputSchema,
  rcBeamInputsFromOptions,
  rcBeamSheetOptions,
  rcBeamSheetSpec,
  runRcBeam,
  type RcBeamInput,
} from "../src";

const SRC = "Synthetic test input";
const s = (value: number) => ({ value, source: SRC });

const BASE_INPUT: RcBeamInput = {
  mark: "B-101",
  bw_in: 14,
  h_in: 24,
  d_in: 21.5,
  fc_psi: s(4000),
  fy_psi: s(60000),
  lambda: 1,
  tension_bars: { count: 4, bar_size: "#8" },
  stirrups: { legs: 2, bar_size: "#3", spacing_in: 8 },
  mu_kip_ft: 240,
  vu_kip: 45,
};

const parseAndRun = (input: RcBeamInput) => runRcBeam(rcBeamInputSchema.parse(input));

describe("struct.rc_beam reference cases & calc contract", () => {
  it("defines 4 hand-worked reference cases pinned to 1.0.0 that match runRcBeam", () => {
    expect(RC_BEAM_CALC.info.id).toBe(RC_BEAM_CALC_ID);
    expect(RC_BEAM_CALC.info.version).toBe("1.0.0");
    expect(RC_BEAM_CALC.references).toHaveLength(4);
    for (const refCase of RC_BEAM_REFERENCES) {
      expect(refCase.version).toBe("1.0.0");
      const out = runRcBeam(rcBeamInputSchema.parse(refCase.inputs));
      for (const [key, expected] of Object.entries(refCase.expect)) {
        const found = out.values.find((v) => v.key === key);
        expect(found).toBeDefined();
        if (typeof expected.value === "number") {
          expect(found?.unit).toBe(expected.unit);
          expect(Math.abs(Number(found?.value) - expected.value)).toBeLessThanOrEqual("tol" in expected ? expected.tol : 0);
        } else {
          expect(found?.value).toBe(expected.value);
        }
      }
    }
  });

  it("runs RC_BEAM_EXAMPLE cleanly with zero error issues and citations + basis on every output", () => {
    const out = parseAndRun(RC_BEAM_EXAMPLE);
    expect(out.issues.filter((i) => i.severity === "error")).toEqual([]);
    for (const row of out.values) {
      expect(row.cite.length).toBeGreaterThan(0);
    }
    const detail: ReturnType<typeof rcBeam> = out.detail;
    expect(detail.status).toBe("PASS");
    for (const [key, item] of Object.entries(detail.outputs)) {
      expect([key, item.basis.length > 0]).toEqual([key, true]);
    }
  });
});

describe("struct.rc_beam ACI 318-19 flexure & ductility physics", () => {
  it("handles flanged T-beam with a <= hf as rectangular with effective flange width b_eff", () => {
    // 6-#9 = 6.0 in², T = 360 kip; full flange at hf=4 is 0.85*4*48*4 = 652.8 kip >= 360 kip
    // a = 360 / (0.85*4*48) = 2.2059 in <= 4 in
    const out = parseAndRun({
      ...BASE_INPUT,
      bw_in: 12,
      h_in: 26,
      d_in: 22,
      b_eff_in: 48,
      hf_in: 4,
      tension_bars: { count: 6, bar_size: "#9" },
      mu_kip_ft: 450,
      vu_kip: 40,
    });
    expect(out.detail.sectionBehavior).toBe("rectangular_in_flange");
    expect(out.detail.aIn).toBeCloseTo(360 / (0.85 * 4 * 48), 4);
    expect(out.detail.cfKip).toBeCloseTo(360, 2);
    expect(out.detail.cwKip).toBe(0);
    expect(out.detail.ductilityClass).toBe("tension_controlled");
    expect(out.detail.phiFlexure).toBe(0.9);
    expect(out.detail.status).toBe("PASS");
  });

  it("solves doubly reinforced beams by exact strain compatibility for both yielding and elastic compression steel", () => {
    // Yielding compression steel: d' = 2.5 in, heavy tension steel pushes c > ~8 in so eps'_s > 0.00207
    const yielded = parseAndRun({
      ...BASE_INPUT,
      bw_in: 12,
      h_in: 24,
      d_in: 21,
      as_in2: 7.5,
      tension_bars: undefined,
      as_prime_in2: 2.0,
      d_prime_in: 2.5,
      mu_kip_ft: 400,
      vu_kip: 40,
    });
    expect(yielded.detail.hasCompressionSteel).toBe(true);
    expect(yielded.detail.compressionSteelYielded).toBe(true);
    expect(yielded.detail.fsPrimePsi).toBeCloseTo(60_000, 1);
    // Equilibrium check: 0.85 * f'c * bw * a + A's * f's = As * fs
    const cc1 = 0.85 * 4000 * 12 * yielded.detail.aIn;
    const cs1 = 2.0 * (yielded.detail.fsPrimePsi ?? 0);
    const t1 = 7.5 * yielded.detail.fsPsi;
    expect(cc1 + cs1).toBeCloseTo(t1, 1);

    // Non-yielding (elastic) compression steel: lighter tension steel keeps c near d'
    const elastic = parseAndRun({
      ...BASE_INPUT,
      bw_in: 14,
      h_in: 24,
      d_in: 21.5,
      as_in2: 2.4,
      tension_bars: undefined,
      as_prime_in2: 1.5,
      d_prime_in: 2.5,
      mu_kip_ft: 180,
      vu_kip: 30,
    });
    expect(elastic.detail.compressionSteelYielded).toBe(false);
    expect(elastic.detail.fsPrimePsi).not.toBeNull();
    expect(elastic.detail.fsPrimePsi as number).toBeLessThan(60_000);
    const expectedFsPrime = 29_000_000 * 0.003 * ((elastic.detail.cIn - 2.5) / elastic.detail.cIn);
    expect(elastic.detail.fsPrimePsi as number).toBeCloseTo(expectedFsPrime, 1);
    const cc2 = 0.85 * 4000 * 14 * elastic.detail.aIn;
    const cs2 = 1.5 * (elastic.detail.fsPrimePsi ?? 0);
    const t2 = 2.4 * elastic.detail.fsPsi;
    expect(cc2 + cs2).toBeCloseTo(t2, 1);
  });

  it("uses dt_in for net tensile strain εt when extreme tension layer is deeper than centroid d_in", () => {
    const out = parseAndRun({ ...BASE_INPUT, d_in: 20.5, dt_in: 21.75 });
    const expectedEpsT = (0.003 * (21.75 - out.detail.cIn)) / out.detail.cIn;
    expect(out.detail.epsT).toBeCloseTo(expectedEpsT, 6);
  });

  it("interpolates β1 linearly between f'c = 4,000 and 8,000 psi and caps at 0.85 / 0.65", () => {
    expect(parseAndRun({ ...BASE_INPUT, fc_psi: s(3000) }).detail.beta1).toBe(0.85);
    expect(parseAndRun({ ...BASE_INPUT, fc_psi: s(4000) }).detail.beta1).toBe(0.85);
    expect(parseAndRun({ ...BASE_INPUT, fc_psi: s(6000) }).detail.beta1).toBeCloseTo(0.75, 6);
    expect(parseAndRun({ ...BASE_INPUT, fc_psi: s(8000) }).detail.beta1).toBe(0.65);
    expect(parseAndRun({ ...BASE_INPUT, fc_psi: s(12000) }).detail.beta1).toBe(0.65);
  });

  it("handles compression-controlled over-reinforced beam with elastic tension steel and φ = 0.65", () => {
    const out = parseAndRun({
      ...BASE_INPUT,
      bw_in: 12,
      h_in: 20,
      d_in: 17.5,
      as_in2: 14,
      tension_bars: undefined,
      fc_psi: s(4000),
      fy_psi: s(60000),
      mu_kip_ft: 200,
      vu_kip: 30,
    });
    expect(out.detail.ductilityClass).toBe("compression_controlled");
    expect(out.detail.phiFlexure).toBe(0.65);
    expect(out.detail.tensionSteelYielded).toBe(false);
    expect(out.detail.fsPsi).toBeLessThan(60_000);
    expect(out.detail.ductilityOk).toBe(false);
    expect(out.detail.status).toBe("FAIL");
  });

  it("enforces §9.6.1.2 As,min and reports §9.6.1.3 4/3-As,req relief transparently", () => {
    // bw=14, d=21.5, fc=4000, fy=60000 => As,min = 1.0033 in²
    // Provide As = 0.70 in² with Mu = 55 kip-ft -> As,req ≈ 0.59 in², 4/3 As,req ≈ 0.79 > 0.70 -> FAIL
    const fails = parseAndRun({
      ...BASE_INPUT,
      as_in2: 0.7,
      tension_bars: undefined,
      mu_kip_ft: 55,
      vu_kip: 20,
    });
    expect(fails.detail.asMinStatus).toBe("FAIL");
    expect(fails.detail.asMinOk).toBe(false);
    expect(fails.detail.status).toBe("FAIL");

    // Provide As = 0.70 in² with Mu = 30 kip-ft -> As,req ≈ 0.315 in², 4/3 As,req ≈ 0.42 <= 0.70 -> RELIEVED_9_6_1_3
    const relieved = parseAndRun({
      ...BASE_INPUT,
      as_in2: 0.7,
      tension_bars: undefined,
      mu_kip_ft: 30,
      vu_kip: 20,
    });
    expect(relieved.detail.asMinStatus).toBe("RELIEVED_9_6_1_3");
    expect(relieved.detail.asMinOk).toBe(true);
    expect(relieved.detail.status).toBe("PASS");
  });
});

describe("struct.rc_beam ACI 318-19 one-way shear & stirrup limits", () => {
  it("applies lightweight concrete λ factor and caps √f'c at 100 psi (§22.5.3.1)", () => {
    const lw = parseAndRun({ ...BASE_INPUT, lambda: 0.75 });
    const nw = parseAndRun({ ...BASE_INPUT, lambda: 1.0 });
    expect(lw.detail.vcKip).toBeCloseTo(0.75 * nw.detail.vcKip, 4);

    const hsc = parseAndRun({ ...BASE_INPUT, fc_psi: s(12000), stirrups: { legs: 2, bar_size: "#4", spacing_in: 8 } });
    expect(hsc.detail.rootFcShearPsi).toBe(100);
    expect(hsc.detail.vcKip).toBeCloseTo((2 * 1 * 100 * 14 * 21.5) / 1000, 3);
  });

  it("uses custom stirrups.fyt_psi and warns when fyt > 60,000 psi", () => {
    const out = parseAndRun({
      ...BASE_INPUT,
      stirrups: { legs: 2, bar_size: "#3", spacing_in: 8, fyt_psi: s(75000) },
    });
    expect(out.detail.fytPsi).toBe(75_000);
    expect(out.detail.vsKip).toBeCloseTo((0.22 * 75_000 * 21.5) / (8 * 1000), 3);
    expect(out.issues.some((i) => i.severity === "warning" && i.message.includes("Table 20.2.2.4(a)"))).toBe(true);
  });

  it("flags Vs > Vs,max (§22.5.1.2) and s > smax (Table 9.7.6.2.2) when Vu > 0.5 φVc", () => {
    const overVs = parseAndRun({
      ...BASE_INPUT,
      stirrups: { legs: 4, bar_size: "#5", spacing_in: 4 },
      vu_kip: 120,
    });
    expect(overVs.detail.vsKip).toBeGreaterThan(overVs.detail.vsMaxKip);
    expect(overVs.detail.vsLimitOk).toBe(false);
    expect(overVs.detail.status).toBe("FAIL");

    // s = 12 in > d/2 = 10.75 in with Vu = 40 > 0.5*φVc = 14.28 kip -> FAIL
    const overS = parseAndRun({
      ...BASE_INPUT,
      stirrups: { legs: 2, bar_size: "#4", spacing_in: 12 },
      vu_kip: 40,
    });
    expect(overS.detail.spacingChecked).toBe(true);
    expect(overS.detail.spacingOk).toBe(false);
    expect(overS.detail.status).toBe("FAIL");

    // Same wide spacing s = 12 in with small shear Vu = 10 <= 0.5*φVc -> spacing check not governing
    const lowShear = parseAndRun({
      ...BASE_INPUT,
      stirrups: { legs: 2, bar_size: "#4", spacing_in: 12 },
      vu_kip: 10,
    });
    expect(lowShear.detail.spacingChecked).toBe(false);
    expect(lowShear.detail.spacingOk).toBe(true);
    expect(lowShear.detail.status).toBe("PASS");
  });
});

describe("struct.rc_beam fail-closed input validation & live sheet block", () => {
  it("refuses missing provenance, contradictory geometry, or duplicate tension steel specs", () => {
    expect(rcBeamInputSchema.safeParse({ ...BASE_INPUT, fc_psi: 4000 }).success).toBe(false);
    expect(rcBeamInputSchema.safeParse({ ...BASE_INPUT, d_in: 24 }).success).toBe(false);
    expect(rcBeamInputSchema.safeParse({ ...BASE_INPUT, b_eff_in: 48 }).success).toBe(false);
    expect(rcBeamInputSchema.safeParse({ ...BASE_INPUT, b_eff_in: 10, hf_in: 4 }).success).toBe(false);
    expect(rcBeamInputSchema.safeParse({ ...BASE_INPUT, as_in2: 3.16 }).success).toBe(false);
    expect(rcBeamInputSchema.safeParse({ ...BASE_INPUT, tension_bars: undefined }).success).toBe(false);
    expect(rcBeamInputSchema.safeParse({ ...BASE_INPUT, as_prime_in2: 1.5 }).success).toBe(false);
    expect(rcBeamInputSchema.safeParse({ ...BASE_INPUT, unknown_field: 1 }).success).toBe(false);
  });

  it("builds live sheet block with zero pipe characters and refuses unknown options", () => {
    const flat = rcBeamSheetOptions(BASE_INPUT);
    expect("options" in flat).toBe(true);
    if (!("options" in flat)) throw new Error(flat.refused);

    const spec = rcBeamSheetSpec({ options: flat.options });
    expect("refused" in spec).toBe(false);
    if ("refused" in spec) throw new Error(spec.refused);

    expect(spec.template).toBe(RC_BEAM_SHEET_ID);
    expect(spec.sections?.length).toBe(3);
    const allStrings = [
      spec.title,
      spec.result.label,
      ...spec.inputs.flatMap((inp) => [inp.label, inp.basis ?? ""]),
      ...spec.steps.map((st) => st.label),
      ...spec.citations.flatMap((c) => [c.section, c.note]),
      ...(spec.sections ?? []).flatMap((sec) => [sec.title, ...sec.headers, ...sec.rows.flat()]),
    ];
    for (const sVal of allStrings) {
      expect(sVal).not.toContain("|");
    }

    const bad = rcBeamInputsFromOptions({ ...flat.options, bad_key: 123 });
    expect("refused" in bad).toBe(true);
  });
});
