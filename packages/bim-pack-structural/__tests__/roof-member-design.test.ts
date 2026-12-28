/**
 * @jest-environment node
 *
 * struct.wood_roof_member against a rafter worked by hand, independently of
 * the code. The member is the Showcase-like gable rafter R5-f0: 2x8 at 16 in.,
 * 6/12, 11.833 ft horizontal span (142 in.), a 4 in. level seat. Loads are on
 * plan: 12 psf dead and 20 psf roof live, so 16 and 26.67 plf at 16 in.
 * SAMPLE design values (not a real grade): Fb 900, Fv 180, Fc-perp 625,
 * E 1,600,000, Emin 580,000 psi; CF 1.2, Cr 1.15, CD 1.0 as struct.wood_beam
 * takes it.
 *
 * By hand:
 *   cos(theta) = 1 / sqrt(1 + 0.5^2) = 0.894427
 *   L (along the slope) = 11.833 / 0.894427 = 13.2297 ft = 158.756 in.
 *   Loads on plan become loads along the member times cos^2 (cos for the
 *   projection, cos again for the normal component): w = 42.67 x 0.8
 *   = 34.136 plf; live 21.336 plf.
 *   M = w L^2 / 8 = 34.136 x 175.025 / 8 = 746.8 lb-ft; V = R = w L / 2 = 225.8 lb.
 *   S = 1.5 x 7.25^2 / 6 = 13.141 in^3; fb = 746.8 x 12 / 13.141 = 682 psi.
 *   Fb' = 900 x 1.2 x 1.15 = 1242 psi; bending 682 / 1242 = 0.549.
 *   fv = 1.5 V / A = 1.5 x 225.8 / 10.875 = 31.1 psi.
 *   Seat along the member: 4 x cos = 3.578 in.; fc-perp = 225.8 / (1.5 x 3.578) = 42.1 psi.
 *   I = 1.5 x 7.25^3 / 12 = 47.635 in^4; live deflection 5 w L^4 / (384 E I)
 *   = 5 x 1.778 x 158.756^4 / (384 x 1.6e6 x 47.635) = 0.193 in. (limit L/240 = 0.661 in.).
 *   Total with creep on the dead load (Kcr 1.5): 0.193 + 1.5 x (0.309 - 0.193) = 0.367 in.
 */
import { designRoofMember, roofMemberConversion, runRoofMember, WOOD_ROOF_MEMBER_CALC_ID, WOOD_ROOF_MEMBER_EXAMPLE } from "../src";

const value = (key: string, input: Record<string, unknown> = WOOD_ROOF_MEMBER_EXAMPLE) => runRoofMember(input).values.find((v) => v.key === key)?.value;

describe("struct.wood_roof_member, worked by hand", () => {
  it("turns the slope into the equivalent beam", () => {
    const c = roofMemberConversion({ horizontal_span_ft: 11.833, slope: 0.5, dead_plf: 16, live_plf: 26.67, bearing_seat_in: 4, load_basis: "horizontal" });
    expect(c.cos).toBeCloseTo(0.894427, 4);
    expect(c.spanFt).toBeCloseTo(13.2297, 4);
    expect(c.deadPlf).toBeCloseTo(12.8, 4);
    expect(c.livePlf).toBeCloseTo(21.336, 4);
    expect(c.bearingIn).toBeCloseTo(3.5777, 4);
    // Loads stated along the slope take one cos only.
    const along = roofMemberConversion({ horizontal_span_ft: 11.833, slope: 0.5, dead_plf: 16, live_plf: 26.67, bearing_seat_in: 4, load_basis: "along_slope" });
    expect(along.deadPlf).toBeCloseTo(16 * 0.894427, 4);
  });

  it("matches the hand numbers", () => {
    expect(value("status")).toBe("passes");
    expect(value("sloped_span_ft")).toBeCloseTo(13.2297, 3);
    expect(value("max_moment")).toBeCloseTo(746.8, 0);
    expect(value("max_shear")).toBeCloseTo(225.8, 0);
    expect(value("fb")).toBeCloseTo(682, -1);
    expect(value("fb_adjusted")).toBeCloseTo(1242, 0);
    expect(value("utilisation_bending")).toBeCloseTo(0.549, 2);
    expect(value("fv")).toBeCloseTo(31.1, 0);
    expect(value("fc_perp")).toBeCloseTo(42.1, 0);
    expect(value("live_deflection")).toBeCloseTo(0.193, 2);
    expect(value("live_deflection_limit")).toBeCloseTo(0.661, 2);
    expect(value("total_deflection")).toBeCloseTo(0.367, 2);
    expect(value("governing")).toBe("Bending");
  });

  it("refuses what it does not design, in words", () => {
    const no = (over: Record<string, unknown>) => {
      const d = designRoofMember({ ...WOOD_ROOF_MEMBER_EXAMPLE, ...over });
      return d.ok ? [] : d.missing;
    };
    expect(no({ span_ft: 12 }).join(" ")).toMatch(/span_ft: comes from the framing/);
    expect(no({ bearing_length_in: 3 }).join(" ")).toMatch(/bearing_length_in: comes from the framing/);
    expect(no({ role: "hip_rafter" }).join(" ")).toMatch(/role/);
    expect(no({ nds: { edition: "2015", source_reference: "x" } }).join(" ")).toMatch(/NDS 2015 is not in/);
    const d24 = designRoofMember({ ...WOOD_ROOF_MEMBER_EXAMPLE, nds: { edition: "2024", source_reference: "x" } });
    expect(d24.ok && JSON.stringify(d24.output)).not.toMatch(/"NDS 2018/);
    expect(no({ nds: undefined }).join(" ")).toMatch(/nds/);
    expect(no({ point_loads: [{ at_ft: 2, dead_lb: 100, live_lb: 0 }] }).join(" ")).toMatch(/point_loads|point/);
  });

  it("is registered as a calc with a worked example and the review notice", () => {
    expect(WOOD_ROOF_MEMBER_CALC_ID).toBe("struct.wood_roof_member");
    expect(runRoofMember(WOOD_ROOF_MEMBER_EXAMPLE).issues.some((i) => /^A design aid, not a finding of NDS compliance/.test(i.message))).toBe(true);
  });
});
