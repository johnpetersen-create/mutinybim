// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * Unit tests for `struct.rc_beam_torsion` (ACI 318-19 §22.7 combined torsion & shear)
 * and its live calculation sheet block.
 */
import { evaluateCalcSheet, renderCalcSheet } from "@permitzip/bim-kernel/calc-sheets";
import {
  RC_BEAM_TORSION_CALC,
  RC_BEAM_TORSION_CALC_ID,
  RC_BEAM_TORSION_CALC_VERSION,
  RC_BEAM_TORSION_EXAMPLE,
  RC_BEAM_TORSION_REFERENCES,
  evaluateRcBeamTorsion,
  rcBeamTorsionInputSchema,
  rcBeamTorsionInputsFromOptions,
  rcBeamTorsionSheetOptions,
  rcBeamTorsionSheetSpec,
  runRcBeamTorsion,
} from "../src";

function solve(input: Parameters<typeof rcBeamTorsionInputSchema.parse>[0]) {
  return evaluateRcBeamTorsion(rcBeamTorsionInputSchema.parse(input));
}

describe("struct.rc_beam_torsion (ACI 318-19 §22.7)", () => {
  it("exposes calc metadata and 4 hand-worked reference cases pinned to the calc version", () => {
    expect(RC_BEAM_TORSION_CALC.info.id).toBe(RC_BEAM_TORSION_CALC_ID);
    expect(RC_BEAM_TORSION_CALC.info.version).toBe(RC_BEAM_TORSION_CALC_VERSION);
    expect(RC_BEAM_TORSION_REFERENCES).toHaveLength(4);
    expect(RC_BEAM_TORSION_REFERENCES.filter((r) => r.edge)).toHaveLength(1);
    for (const ref of RC_BEAM_TORSION_REFERENCES) {
      expect(ref.calc).toBe("struct.rc_beam_torsion");
      expect(ref.version).toBe("1.1.0");
    }
  });

  it.each(["provided_al_bar_dia_in", "provided_al_spacing_in"] as const)("withholds a pass without %s on the sheet and in the calculator", (key) => {
    const input = { ...RC_BEAM_TORSION_EXAMPLE, [key]: undefined };
    expect(solve(input)).toMatchObject({ status: "INCOMPLETE", overall_pass: false, failed_checks: [], longitudinal_steel_ok: false });
    expect(solve({ ...input, provided_al_in2: 0 }).status).toBe("FAIL");
    expect(solve({ ...input, tu_kip_ft: 0 }).status).toBe("PASS");
    const built = rcBeamTorsionSheetOptions(input);
    if ("refused" in built) throw new Error(built.refused);
    const spec = rcBeamTorsionSheetSpec({ options: built.options });
    if ("refused" in spec) throw new Error(spec.refused);
    const ev = evaluateCalcSheet({ elements: {} }, spec, { tables: { table: () => null }, limits: {} });
    if ("refused" in ev) throw new Error(ev.refused);
    const rendered = renderCalcSheet(spec, ev).text;
    expect(rendered).toContain("INCOMPLETE");
    expect(rendered).toContain(key === "provided_al_spacing_in" ? "perimeter spacing" : "bar diameter");
  });

  it("matches Case 1: equilibrium torsion canopy spandrel beam -> PASS", () => {
    const out = runRcBeamTorsion(rcBeamTorsionInputSchema.parse(RC_BEAM_TORSION_EXAMPLE));
    const r = out.detail;
    expect(r.status).toBe("PASS");
    expect(r.overall_pass).toBe(true);
    expect(r.a_cp_in2).toBeCloseTo(540, 2);
    expect(r.p_cp_in).toBeCloseTo(96, 2);
    expect(r.x1_in).toBeCloseTo(14.5, 3);
    expect(r.y1_in).toBeCloseTo(26.5, 3);
    expect(r.a_oh_in2).toBeCloseTo(384.25, 2);
    expect(r.p_h_in).toBeCloseTo(82, 2);
    expect(r.a_o_in2).toBeCloseTo(326.6125, 3);
    expect(r.t_th_kip_ft).toBeCloseTo(17.899, 2);
    expect(r.phi_t_th_kip_ft).toBeCloseTo(13.424, 2);
    expect(r.torsion_can_be_neglected).toBe(false);
    expect(r.redistribution_applied).toBe(false);
    expect(r.tu_design_kip_ft).toBeCloseTo(35, 3);
    expect(r.section_size_ok).toBe(true);
    expect(r.combined_stress_psi).toBeCloseTo(164.59, 1);
    expect(r.max_allowable_stress_psi).toBeCloseTo(530.33, 1);
    expect(r.transverse_steel_ok).toBe(true);
    expect(r.stirrup_spacing_ok).toBe(true);
    expect(r.longitudinal_steel_ok).toBe(true);
    expect(r.al_min_in2).toBeCloseTo(2.01, 2);
    expect(r.al_req_in2).toBeCloseTo(2.01, 2);
    // All CalcValue keys must be alphabetical snake_case with zero digits.
    for (const v of out.values) {
      expect(v.key).toMatch(/^[a-z_]+$/);
    }
  });

  it("matches Case 2: compatibility torsion redistributed to phi*Tcr per §22.7.3.2 -> PASS", () => {
    const r = solve({
      ...RC_BEAM_TORSION_EXAMPLE,
      mark: "SP-2",
      tu_kip_ft: 60,
      torsion_type: "compatibility",
      provided_stirrup_spacing_in: 5,
      provided_al_in2: 2.2,
    });
    expect(r.redistribution_applied).toBe(true);
    expect(r.tu_design_kip_ft).toBeCloseTo(r.phi_t_cr_kip_ft, 5);
    expect(r.tu_design_kip_ft).toBeCloseTo(53.696, 2);
    expect(r.overall_pass).toBe(true);
  });

  it("matches Case 3: undersized beam fails §22.7.7.1 concrete crushing limit -> FAIL", () => {
    const r = solve({
      mark: "B-CRUSH",
      web_width_in: 12,
      total_depth_in: 20,
      effective_depth_in: 17.5,
      fc_psi: 4000,
      vu_kips: 65,
      tu_kip_ft: 45,
      torsion_type: "equilibrium",
      provided_stirrup_spacing_in: 4,
      provided_stirrup_leg_area_in2: 0.2,
      provided_al_in2: 2.5,
    });
    expect(r.section_size_ok).toBe(false);
    expect(r.section_crushing_dc).toBeGreaterThan(1.8);
    expect(r.overall_pass).toBe(false);
    expect(r.failed_checks).toContain("section_crushing");
  });

  it("matches Case 4 (edge): low torsion below phi*Tth can be neglected with zero torsional steel", () => {
    const r = solve({
      mark: "B-LOW",
      web_width_in: 18,
      total_depth_in: 30,
      effective_depth_in: 27.5,
      fc_psi: 4000,
      vu_kips: 20,
      tu_kip_ft: 5,
      torsion_type: "equilibrium",
      provided_al_in2: 0,
    });
    expect(r.torsion_can_be_neglected).toBe(true);
    expect(r.at_per_s_req_in2_per_in).toBe(0);
    expect(r.al_req_in2).toBe(0);
    expect(r.overall_pass).toBe(true);
  });

  it("caps overhanging flange width per ACI 318-19 §9.2.4.4 for L-spandrel and T-beams", () => {
    // h=30, hf=6 -> min(30-6, 4*6) = 24 in. Input 36 in must cap to 24 in.
    const lBeam = solve({
      ...RC_BEAM_TORSION_EXAMPLE,
      flange_width_in: 36,
      flange_thickness_in: 6,
      flange_sides: 1,
    });
    expect(lBeam.section_type).toBe("l_spandrel");
    expect(lBeam.flange_overhang_capped).toBe(true);
    expect(lBeam.effective_flange_overhang_in).toBe(24);
    expect(lBeam.a_cp_in2).toBe(18 * 30 + 24 * 6);
    expect(lBeam.p_cp_in).toBe(2 * (18 + 30) + 2 * 24);

    // T-beam (2 sides) with h=20, hf=6 -> min(20-6, 24) = 14 in per side.
    const tBeam = solve({
      ...RC_BEAM_TORSION_EXAMPLE,
      total_depth_in: 20,
      effective_depth_in: 17.5,
      flange_width_in: 20,
      flange_thickness_in: 6,
      flange_sides: 2,
    });
    expect(tBeam.section_type).toBe("t_beam");
    expect(tBeam.flange_overhang_capped).toBe(true);
    expect(tBeam.effective_flange_overhang_in).toBe(14);
    expect(tBeam.a_cp_in2).toBe(18 * 20 + 2 * 14 * 6);
    expect(tBeam.p_cp_in).toBe(2 * (18 + 20) + 4 * 14);
  });

  describe("a flange that would lower Acp^2/pcp (§9.2.4.4)", () => {
    // 12 x 24 web alone: Acp = 288, pcp = 72, Acp^2/pcp = 1,152 in3. phi*Tcr = 0.75 x 4 x sqrt(4,000) x 1,152 / 12,000 = 18.21 kip-ft.
    const web = {
      web_width_in: 12, total_depth_in: 24, effective_depth_in: 21.5, fc_psi: 4000, vu_kips: 20, tu_kip_ft: 30, torsion_type: "compatibility",
      provided_stirrup_spacing_in: 5, provided_stirrup_leg_area_in2: 0.2, provided_al_in2: 2, provided_al_bar_dia_in: 0.5, provided_al_spacing_in: 9,
    } as const;
    const flange = (thickness: number, sides: 1 | 2 = 1) => ({ ...web, flange_width_in: 36, flange_thickness_in: thickness, flange_sides: sides });

    it.each([[2, 1], [3, 1], [3, 2]] as const)("leaves out a %s in flange on %s side(s) and designs for the web alone", (thickness, sides) => {
      const alone = solve(web);
      const r = solve(flange(thickness, sides));
      expect(alone.tu_design_kip_ft).toBeCloseTo((3 * Math.sqrt(4000) * 1152) / 12_000, 9);
      expect(r).toMatchObject({ flange_neglected: true, effective_flange_overhang_in: 0, flange_overhang_capped: false, a_cp_in2: 288, p_cp_in: 72, flange_thickness_in: thickness });
      for (const key of ["t_th_kip_ft", "tu_design_kip_ft", "at_per_s_req_in2_per_in", "al_req_in2", "status"] as const) expect(r[key]).toBe(alone[key]);
    });

    it.each([1, 2] as const)("compares the whole section before rounding for %s side(s)", (sides) => {
      // (288 + 3.75w)^2 / (72 + 2w) = 1152 when total projection w = 10.24 in.
      const at = (w: number) => ({ ...flange(3.75, sides), flange_width_in: w / sides });
      expect(solve(at(10.23)).flange_neglected).toBe(true);
      expect(solve(at(10.24)).flange_neglected).toBe(false);
      expect(solve(at(10.25)).flange_neglected).toBe(false);
      const result = runRcBeamTorsion(rcBeamTorsionInputSchema.parse(at(10.23)));
      expect(result.issues.map((row) => row.message).join(" ")).toContain("both values round to 1152 in3");
    });

    it("never redistributes equilibrium torque when discarding the flange", () => {
      const r = solve({ ...flange(2), torsion_type: "equilibrium" });
      expect(r).toMatchObject({ flange_neglected: true, redistribution_applied: false, tu_design_kip_ft: 30 });
    });

    it("still counts a flange that raises it", () => {
      // 6 in thick: capped overhang min(18, 24) = 18, Acp = 396, pcp = 108, Acp^2/pcp = 1,452 in3.
      const r = solve(flange(6));
      expect(r).toMatchObject({ flange_neglected: false, effective_flange_overhang_in: 18, flange_overhang_capped: true, a_cp_in2: 396, p_cp_in: 108 });
      expect(r.tu_design_kip_ft).toBeCloseTo((3 * Math.sqrt(4000) * 1452) / 12_000, 9);
      expect(solve(web).flange_neglected).toBe(false);
    });

    it("says so in the results and on the sheet", () => {
      const said = (input: Parameters<typeof solve>[0]) => runRcBeamTorsion(rcBeamTorsionInputSchema.parse(input)).issues.filter((i) => i.message.startsWith("Flange left out")).map((i) => i.message);
      expect(said(flange(2))).toHaveLength(1);
      // With the flange: (288 + 8 x 2)^2 / (72 + 2 x 8) = 304^2 / 88 = 1,050.2 in3.
      expect(said(flange(2))[0]).toContain("1050.2 in3");
      expect(said(flange(2))[0]).toContain("1152 in3");
      expect(said(flange(6))).toEqual([]);
      const printed = (input: Parameters<typeof rcBeamTorsionSheetOptions>[0]) => {
        const built = rcBeamTorsionSheetOptions(input);
        if ("refused" in built) throw new Error(built.refused);
        const spec = rcBeamTorsionSheetSpec({ options: built.options });
        if ("refused" in spec) throw new Error(spec.refused);
        const ev = evaluateCalcSheet({ elements: {} }, spec, { tables: { table: () => null }, limits: {} });
        if ("refused" in ev) throw new Error(ev.refused);
        return renderCalcSheet(spec, ev).text;
      };
      expect(printed(flange(2))).toContain("flange left out (9.2.4.4)");
      expect(printed(flange(6))).not.toContain("left out");
      expect(printed(flange(6))).toContain("eff overhang 18.0 x 6.0 in");
    });
  });

  it("caps sqrt(f'c) at 100 psi (§22.7.2.1) and fyt/fyl at 60,000 psi (Table 20.2.2.4(a))", () => {
    const out = runRcBeamTorsion(
      rcBeamTorsionInputSchema.parse({
        ...RC_BEAM_TORSION_EXAMPLE,
        fc_psi: 12_000,
        fyt_psi: 80_000,
        fyl_psi: 80_000,
      }),
    );
    expect(out.detail.sqrt_fc_capped).toBe(true);
    expect(out.detail.sqrt_fc_eff_psi).toBe(100);
    expect(out.detail.fyt_capped).toBe(true);
    expect(out.detail.fyt_eff_psi).toBe(60_000);
    expect(out.detail.fyl_capped).toBe(true);
    expect(out.detail.fyl_eff_psi).toBe(60_000);
    expect(out.issues.some((iss) => iss.severity === "warning" && iss.message.includes("60,000 psi"))).toBe(true);
  });

  it("handles strut angle theta_deg (30..60 deg) and detects spacing, transverse, and longitudinal failures", () => {
    const r35 = solve({ ...RC_BEAM_TORSION_EXAMPLE, theta_deg: 35 });
    const r45 = solve({ ...RC_BEAM_TORSION_EXAMPLE, theta_deg: 45 });
    // Smaller theta -> larger cot(theta) -> lower At/s, higher Al_strength.
    expect(r35.at_per_s_req_in2_per_in).toBeLessThan(r45.at_per_s_req_in2_per_in);
    expect(r35.al_strength_in2).toBeGreaterThan(r45.al_strength_in2);

    const failSpacingAndAl = solve({
      ...RC_BEAM_TORSION_EXAMPLE,
      provided_stirrup_spacing_in: 12, // exceeds ph/8 = 10.25 in
      provided_stirrup_leg_area_in2: 0.11, // #3 @ 12 = 0.0183 < 0.02858
      provided_al_in2: 1.5, // < 2.010 in2
      provided_al_bar_dia_in: 0.375, // < s/24 = 12/24 = 0.50 in
      provided_al_spacing_in: 14, // > 12 in
    });
    expect(failSpacingAndAl.transverse_steel_ok).toBe(false);
    expect(failSpacingAndAl.stirrup_spacing_ok).toBe(false);
    expect(failSpacingAndAl.al_bar_dia_ok).toBe(false);
    expect(failSpacingAndAl.al_spacing_ok).toBe(false);
    expect(failSpacingAndAl.longitudinal_steel_ok).toBe(false);
    expect(failSpacingAndAl.overall_pass).toBe(false);
  });

  it("refuses invalid geometry and mismatched optional pairs", () => {
    expect(rcBeamTorsionInputSchema.safeParse({ ...RC_BEAM_TORSION_EXAMPLE, effective_depth_in: 30 }).success).toBe(false);
    expect(rcBeamTorsionInputSchema.safeParse({ ...RC_BEAM_TORSION_EXAMPLE, flange_width_in: 12 }).success).toBe(false);
    expect(rcBeamTorsionInputSchema.safeParse({ ...RC_BEAM_TORSION_EXAMPLE, theta_deg: 25 }).success).toBe(false);
    expect(rcBeamTorsionInputSchema.safeParse({ ...RC_BEAM_TORSION_EXAMPLE, provided_stirrup_leg_area_in2: undefined }).success).toBe(false);
  });

  it("round-trips live sheet block options, evaluates cleanly, and has pipe-free table cells", () => {
    const built = rcBeamTorsionSheetOptions(RC_BEAM_TORSION_EXAMPLE);
    if ("refused" in built) throw new Error(built.refused);
    const spec = rcBeamTorsionSheetSpec({ options: built.options });
    if ("refused" in spec) throw new Error(spec.refused);
    const ev = evaluateCalcSheet({ elements: {} }, spec, { tables: { table: () => null }, limits: {} });
    if ("refused" in ev) throw new Error(ev.refused);
    expect(ev.values.crushing_dc).toBeCloseTo(0.31, 2);
    const rendered = renderCalcSheet(spec, ev);
    expect(rendered.text).toContain("PASS");
    expect(rendered.text).not.toContain("{");
    for (const sec of spec.sections ?? []) {
      for (const h of sec.headers) expect(h).not.toContain("|");
      for (const row of sec.rows) {
        for (const cell of row) expect(cell).not.toContain("|");
      }
    }
    const bad = rcBeamTorsionInputsFromOptions({ ...built.options, rogueField: 1 });
    expect("refused" in bad).toBe(true);
  });
});
