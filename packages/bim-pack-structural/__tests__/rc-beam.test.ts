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
  it("defines 4 hand-worked reference cases pinned to the calc version that match runRcBeam", () => {
    expect(RC_BEAM_CALC.info.id).toBe(RC_BEAM_CALC_ID);
    expect(RC_BEAM_CALC.info.version).toBe("1.1.0");
    expect(RC_BEAM_CALC.references).toHaveLength(4);
    for (const refCase of RC_BEAM_REFERENCES) {
      expect(refCase.version).toBe(RC_BEAM_CALC.info.version);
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

describe("struct.rc_beam As,min with high-strength bars", () => {
  it("takes fy no higher than 80,000 psi in As,min, and leaves lower strengths alone", () => {
    // 200/80,000 x 14 x 21.5 = 0.7525 in². With fy = 100,000 it read 0.602, and 0.70 in² passed.
    const bars: RcBeamInput = { ...BASE_INPUT, tension_bars: undefined, as_in2: 0.7, mu_kip_ft: 100, vu_kip: 10 };
    const strong = parseAndRun({ ...bars, fy_psi: s(100000) }).detail;
    expect(strong.asMinIn2).toBeCloseTo((200 / 80_000) * 14 * 21.5, 9);
    expect(strong).toMatchObject({ asMinStatus: "FAIL", status: "FAIL", failedChecks: ["min_flexural_steel_9_6_1_2"], fyPsi: 100_000 });
    expect(parseAndRun({ ...bars, fy_psi: s(100000), as_in2: 0.8 }).detail).toMatchObject({ asMinStatus: "PASS", status: "PASS" });
    for (const fy of [60_000, 80_000]) expect(parseAndRun({ ...bars, fy_psi: s(fy) }).detail.asMinIn2).toBeCloseTo((200 / fy) * 14 * 21.5, 9);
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

  it("caps stirrup fyt at 60,000 psi in Vs and Av,min, and says so", () => {
    // Table 20.2.2.4(a) stops at 60,000 psi for stirrups, so 75,000 psi steel adds the same shear as 60,000.
    const out = parseAndRun({
      ...BASE_INPUT,
      stirrups: { legs: 2, bar_size: "#3", spacing_in: 8, fyt_psi: s(75000) },
    });
    expect(out.detail.fytPsi).toBe(75_000);
    expect(out.detail.fytDesignPsi).toBe(60_000);
    expect(out.detail.vsKip).toBeCloseTo((0.22 * 60_000 * 21.5) / (8 * 1000), 3);
    expect(out.detail.avMinIn2).toBeCloseTo((50 * 14 * 8) / 60_000, 6);
    expect(out.issues.some((i) => i.severity === "warning" && i.message.includes("Table 20.2.2.4(a)") && i.message.includes("60,000 psi was used"))).toBe(true);
    // Lower-strength stirrups keep their own value, with no warning.
    const low = parseAndRun({ ...BASE_INPUT, stirrups: { legs: 2, bar_size: "#3", spacing_in: 8, fyt_psi: s(40000) } });
    expect(low.detail.fytDesignPsi).toBe(40_000);
    expect(low.detail.vsKip).toBeCloseTo((0.22 * 40_000 * 21.5) / (8 * 1000), 3);
    expect(low.issues.some((i) => i.message.includes("Table 20.2.2.4(a)"))).toBe(false);
  });

  it("gives stronger stirrups no extra shear, whether fyt is typed or taken from fy", () => {
    const stirrups = { legs: 2, bar_size: "#3", spacing_in: 8 } as const;
    const grade60 = parseAndRun({ ...BASE_INPUT, vu_kip: 60 }).detail;
    const typed = parseAndRun({ ...BASE_INPUT, vu_kip: 60, stirrups: { ...stirrups, fyt_psi: s(80000) } }).detail;
    const fromFy = parseAndRun({ ...BASE_INPUT, vu_kip: 60, fy_psi: s(100000), stirrups }).detail;
    expect(grade60.status).toBe("FAIL");
    for (const r of [typed, fromFy]) {
      expect(r.vsKip).toBeCloseTo(grade60.vsKip, 9);
      expect(r.phiVnKip).toBeCloseTo(grade60.phiVnKip, 9);
      expect(r.shearOk).toBe(false);
      expect(r.status).toBe("FAIL");
    }
  });

  describe("minimum stirrups (§9.6.3.1)", () => {
    // 14 x 24, d 21.5, f'c 4,000: φλ√f'c·bw·d = 0.75 x 63.246 x 14 x 21.5 = 14.28 kip, and φVc with no stirrups is 19.58 kip.
    const bare: RcBeamInput = { ...BASE_INPUT, tension_bars: undefined, as_in2: 3, stirrups: undefined, mu_kip_ft: 100, vu_kip: 18 };
    const minimum = (input: RcBeamInput) => {
      const out = parseAndRun(input);
      const said = out.issues.filter((i) => i.message.startsWith("Minimum stirrups"));
      return { status: out.detail.status, min: out.detail.minShearSteelStatus, failed: out.detail.failedChecks, severities: said.map((i) => i.severity), said: said.map((i) => i.message).join(" ") };
    };

    it("passes just below the trigger and withholds the pass just above it", () => {
      expect(parseAndRun(bare).detail.minShearTriggerKip).toBeCloseTo((0.75 * Math.sqrt(4000) * 14 * 21.5) / 1000, 9);
      expect(minimum({ ...bare, vu_kip: 14.27 })).toMatchObject({ status: "PASS", min: "NOT_REQUIRED", failed: [], severities: [] });
      expect(minimum({ ...bare, vu_kip: 14.29 })).toMatchObject({ status: "INCOMPLETE", min: "NOT_PROVEN", failed: [], severities: ["warning"] });
      const mid = minimum(bare);
      expect(mid).toMatchObject({ status: "INCOMPLETE", min: "NOT_PROVEN", failed: [], severities: ["warning"] });
      expect(mid.said).toContain("not proven");
      expect(mid.said).toContain("Table 9.6.3.1");
    });

    it("fails above φVc, where even the excepted beams need them", () => {
      const r = minimum({ ...bare, vu_kip: 20 });
      expect(r).toMatchObject({ status: "FAIL", min: "FAIL", severities: ["error"] });
      expect(r.failed).toEqual(["shear_strength", "min_shear_steel_9_6_3_1"]);
    });

    it("treats stirrups below Av,min like missing ones, and passes them at Av,min", () => {
      // 30 in wide: Av,min at 10 in is 50 x 30 x 10 / 60,000 = 0.25 in² against 0.22 for two #3 legs.
      const wide: RcBeamInput = { ...bare, bw_in: 30, as_in2: 6, stirrups: { legs: 2, bar_size: "#3", spacing_in: 10 } };
      expect(minimum({ ...wide, vu_kip: 30 })).toMatchObject({ status: "PASS", min: "NOT_REQUIRED" });
      expect(minimum({ ...wide, vu_kip: 35 })).toMatchObject({ status: "INCOMPLETE", min: "NOT_PROVEN", failed: [] });
      expect(minimum({ ...wide, vu_kip: 50 })).toMatchObject({ status: "FAIL", min: "FAIL", failed: ["min_shear_steel_9_6_3_1"] });
      expect(minimum({ ...wide, vu_kip: 50, stirrups: { legs: 2, bar_size: "#3", spacing_in: 8.5 } })).toMatchObject({ status: "PASS", min: "PASS", failed: [] });
    });

    it("applies the 10 in depth exception it can read, up to φVc", () => {
      // 14 x 10, d 7.5: the trigger is 4.98 kip and φVc is 8.45 kip.
      const shallow: RcBeamInput = { ...bare, h_in: 10, d_in: 7.5, as_in2: 1, mu_kip_ft: 20, vu_kip: 7 };
      expect(minimum(shallow)).toMatchObject({ status: "PASS", min: "NOT_REQUIRED", severities: ["info"] });
      expect(minimum({ ...shallow, vu_kip: 9 })).toMatchObject({ status: "FAIL", min: "FAIL" });
      expect(minimum({ ...shallow, h_in: 10.1 })).toMatchObject({ status: "INCOMPLETE", min: "NOT_PROVEN" });
    });

    // 24 x 60, d 57, lightly reinforced: the trigger is 64.89 kip, but φVc is only 34.68 kip. Two #3 legs at 24 in give 0.22 in² against Av,min 0.48.
    const deep: RcBeamInput = { ...bare, bw_in: 24, h_in: 60, d_in: 57, as_in2: 2.5, mu_kip_ft: 300, vu_kip: 50, stirrups: { legs: 2, bar_size: "#3", spacing_in: 24 } };

    it("withholds the pass below the trigger when strength counts on stirrups under the minimum area", () => {
      const d = parseAndRun(deep).detail;
      expect(d.phiVcKip).toBeCloseTo(34.68, 1);
      expect(d.minShearTriggerKip).toBeCloseTo(64.89, 1);
      expect(d.shearOk).toBe(true);
      const r = minimum(deep);
      expect(r).toMatchObject({ status: "INCOMPLETE", min: "NOT_PROVEN", failed: [], severities: ["warning"] });
      expect(r.said).toContain("shear strength counts on stirrups that are below the minimum area");
      expect(r.said).not.toContain("is above φ·λ·√f'c·bw·d");
    });

    it("still passes that beam when the concrete is enough alone, or the stirrups reach the minimum", () => {
      expect(minimum({ ...deep, vu_kip: 34 })).toMatchObject({ status: "PASS", min: "NOT_REQUIRED", severities: [] });
      expect(minimum({ ...deep, vu_kip: 34, stirrups: undefined })).toMatchObject({ status: "PASS", min: "NOT_REQUIRED", severities: [] });
      expect(minimum({ ...deep, stirrups: { legs: 2, bar_size: "#3", spacing_in: 11 } })).toMatchObject({ status: "PASS", failed: [] });
      // With no stirrups at all, strength itself fails.
      expect(minimum({ ...deep, stirrups: undefined })).toMatchObject({ status: "FAIL", failed: ["shear_strength"] });
    });

    it("says why the minimum applies above φVc without claiming it for every beam", () => {
      const r = minimum({ ...bare, vu_kip: 20 });
      expect(r.said).not.toContain("every beam");
      expect(r.said).toContain("above both");
    });

    it("withholds the pass when strength counts on stirrups spaced wider than the maximum", () => {
      // 12 x 64, d 60: φVc is 21.82 kip without stirrups, and stirrups at Av,min raise it past 2 x Vu, which skipped the spacing check.
      const wide: RcBeamInput = { ...bare, bw_in: 12, h_in: 64, d_in: 60, as_in2: 2.4, mu_kip_ft: 400, vu_kip: 30, stirrups: { legs: 2, bar_size: "#7", spacing_in: 100 } };
      const read = (input: RcBeamInput) => {
        const out = parseAndRun(input);
        const flat = rcBeamSheetOptions(input);
        if ("refused" in flat) throw new Error(flat.refused);
        const spec = rcBeamSheetSpec({ options: flat.options });
        if ("refused" in spec) throw new Error(spec.refused);
        const rows = (spec.sections ?? []).flatMap((x) => x.rows);
        return { d: out.detail, said: out.issues.filter((x) => x.message.startsWith("Stirrup spacing")), row: rows.find((x) => x[0] === "Stirrup spacing (T9.7.6.2.2)"), governing: rows.at(-1)?.slice(-2) };
      };
      expect(parseAndRun({ ...wide, stirrups: undefined }).detail).toMatchObject({ status: "FAIL", shearOk: false });
      const open = read(wide);
      expect(open.d).toMatchObject({ status: "INCOMPLETE", failedChecks: [], shearOk: true, hasMinShearReinf: true, spacingChecked: false, spacingCountedOn: true, sMaxIn: 24 });
      expect(open.said.map((x) => x.severity)).toEqual(["warning"]);
      expect(open.said[0]?.message).toContain("counts on stirrups spaced wider than the maximum");
      expect(open.said[0]?.message).not.toContain("§");
      expect(open.row?.[2]).toMatch(/^s_max = 24\.00 in \(counted on: Vu > phi Vc = \d+\.\d\d kip with no stirrups\)$/);
      expect(open.row?.slice(-2)).toEqual(["4.167", "NOT PROVEN"]);
      expect(open.governing).toEqual(["Stirrups are spaced wider than the maximum", "NOT PROVEN"]);
      // Within the maximum the same beam passes, and the row says it was looked at.
      const near = read({ ...wide, stirrups: { legs: 2, bar_size: "#7", spacing_in: 24 } });
      expect(near.d.status).toBe("PASS");
      expect(near.said).toEqual([]);
      expect(near.row?.slice(-2)).toEqual(["1.000", "PASS"]);
      // Where the concrete is enough alone, wide stirrups change nothing.
      const alone = read({ ...wide, vu_kip: 15 });
      expect(alone.d).toMatchObject({ status: "PASS", spacingCountedOn: false });
      expect(alone.row?.slice(-3)).toEqual(["s_max = 24.00 in (Vu <= 0.5 phi Vc)", "n/a", "n/a"]);
      // Today's rule still fails above half φVc.
      expect(read({ ...wide, vu_kip: 40 }).d).toMatchObject({ status: "FAIL", failedChecks: ["max_stirrup_spacing_9_7_6_2_2"] });
    });

    it("says why a beam 10 in deep or less needs none, not a limit it is past", () => {
      const flat = rcBeamSheetOptions({ ...bare, bw_in: 12, h_in: 10, d_in: 7.5, as_in2: 1.2, mu_kip_ft: 10, vu_kip: 5 });
      if ("refused" in flat) throw new Error(flat.refused);
      const spec = rcBeamSheetSpec({ options: flat.options });
      if ("refused" in spec) throw new Error(spec.refused);
      const row = (spec.sections ?? []).flatMap((x) => x.rows).find((x) => x[0] === "Min stirrups (9.6.3.1)");
      expect(row?.[2]).toMatch(/^Not needed up to phi Vc = \d+\.\d\d kip \(h <= 10 in\)$/);
      expect(row?.at(-1)).toBe("n/a");
    });

    it("prints not proven on the sheet, never all checks satisfied", () => {
      const sheet = (input: RcBeamInput) => {
        const flat = rcBeamSheetOptions(input);
        if ("refused" in flat) throw new Error(flat.refused);
        const spec = rcBeamSheetSpec({ options: flat.options });
        if ("refused" in spec) throw new Error(spec.refused);
        const rows = (spec.sections ?? []).flatMap((x) => x.rows);
        return { min: rows.find((r) => r[0] === "Min stirrups (9.6.3.1)"), governing: rows.at(-1), result: spec.result.label, vs: spec.inputs.find((x) => x.key === "vs")?.basis };
      };
      const open = sheet(bare);
      expect(open.min?.at(-1)).toBe("NOT PROVEN");
      expect(open.governing?.slice(-2)).toEqual(["Minimum stirrups are missing (9.6.3.1)", "NOT PROVEN"]);
      expect(open.result).toContain("NOT PROVEN");
      // Stirrups that are there but too few are not called missing.
      const few = sheet({ ...bare, bw_in: 30, as_in2: 6, vu_kip: 35, stirrups: { legs: 2, bar_size: "#3", spacing_in: 10 } });
      expect(few.governing?.slice(-2)).toEqual(["Stirrups are below the minimum area (9.6.3.1)", "NOT PROVEN"]);
      const counted = sheet(deep);
      expect(counted.governing?.slice(-2)).toEqual(["Stirrups are below the minimum area (9.6.3.1)", "NOT PROVEN"]);
      expect(counted.min?.[2]).toBe("Counted on above phi Vc = 34.68 kip; Av,min = 0.480 in2");
      expect(counted.min?.at(-1)).toBe("NOT PROVEN");
      expect(sheet({ ...bare, vu_kip: 20 }).min?.at(-1)).toBe("FAIL");
      const good = sheet(BASE_INPUT);
      expect(good.min?.at(-1)).toBe("PASS");
      expect(good.governing?.slice(-2)).toEqual(["All checks satisfied", "PASS"]);
      expect(sheet({ ...BASE_INPUT, stirrups: { legs: 2, bar_size: "#3", spacing_in: 8, fyt_psi: s(75000) } }).vs).toContain("fyt 60,000 psi used (75,000 given)");
    });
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
