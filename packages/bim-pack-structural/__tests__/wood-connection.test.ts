/**
 * @jest-environment node
 *
 * NDS 2018 connections, bearing, I-joists and glulam. The benchmarks are
 * values AWC prints in the same standard: Table 12N (nails), Table 12C
 * (bolts, all four grain directions), Table 11.3.6A (group action) and the
 * tabulated withdrawal and pull-through values, or numbers worked by hand
 * from the cited equation.
 */
import {
  bearingAtAngle, combinedValue, designFloorMember, dowelBearingStrength, floorMemberPasses, glulamVolumeFactor, groupActionFactor, headPullThrough, runWoodBeam, runWoodBearing, runWoodConnection, withdrawalPerInch, woodBeamInputSchema,
  WOOD_BEAM_EXAMPLE, WOOD_BEARING_EXAMPLE, WOOD_CONNECTION_EXAMPLE, WOOD_FLOOR_MEMBER_EXAMPLE, yieldValues, type WoodConnectionInput,
} from "../src";

const nail = (d: number, fyb: number, side: number, g: number) => {
  const fe = dowelBearingStrength(g, d, 0);
  return yieldValues({ shear: "single", diameterIn: d, nominalIn: d, fybPsi: fyb, mainBearingIn: 10 * d - d, sideBearingIn: side, femPsi: fe, fesPsi: fe, thetaMaxDeg: 0 }).z;
};
const bolt = (d: number, main: number, side: number, g: number, mainDeg: number, sideDeg: number) =>
  yieldValues({ shear: "single", diameterIn: d, nominalIn: d, fybPsi: 45_000, mainBearingIn: main, sideBearingIn: side, femPsi: dowelBearingStrength(g, d, mainDeg), fesPsi: dowelBearingStrength(g, d, sideDeg), thetaMaxDeg: Math.max(mainDeg, sideDeg) }).z;
const run = (over: Partial<WoodConnectionInput>) => runWoodConnection({ ...WOOD_CONNECTION_EXAMPLE, ...over });
const value = (o: { values: readonly { key: string; value: unknown }[] }, key: string) => o.values.find((v) => v.key === key)?.value;
const errors = (o: { issues: readonly { severity: string; message: string }[] }) => o.issues.filter((i) => i.severity === "error").map((i) => i.message).join(" | ");

describe("against the values AWC tabulates", () => {
  it.each([
    [0.162, 90_000, 1.5, 0.5, 141], [0.148, 90_000, 1.5, 0.5, 118], [0.131, 100_000, 1.5, 0.5, 97], [0.162, 90_000, 0.75, 0.5, 121],
    [0.192, 80_000, 1.5, 0.55, 185], [0.162, 90_000, 1.5, 0.42, 120], [0.148, 90_000, 0.75, 0.42, 83], [0.113, 100_000, 1, 0.43, 63],
  ])("Table 12N: D %p, Fyb %p, side %p in., G %p is %p lb", (d, fyb, side, g, lb) => expect(Math.round(nail(d, fyb, side, g))).toBe(lb));

  it.each([
    [0.5, 2.5, 0.5, [610, 370, 370, 310]], [0.75, 3.125, 0.5, [1200, 590, 570, 460]], [0.625, 3.125, 0.42, [780, 410, 400, 320]], [1, 5.125, 0.5, [2050, 680, 990, 680]],
  ])("Table 12C: %p in. bolt, %p in. main, G %p", (d, main, g, table) => {
    const got = [[0, 0], [0, 90], [90, 0], [90, 90]].map(([m = 0, s = 0]) => Math.round(bolt(d, main, 1.5, g, m, s) / 10) * 10);
    expect(got).toEqual(table);
  });

  it.each([[2, 0.5, 5, 0.98], [6, 0.5, 5, 0.68], [12, 0.5, 5, 0.38], [8, 1, 12, 0.79], [10, 1, 64, 0.91]])("Table 11.3.6A: %p in a row, As/Am %p, As %p gives %p", (n, ratio, as, cg) => {
    expect(groupActionFactor({ n, spacingIn: 4, diameterIn: 1, mainStiffness: (1.4e6 * as) / ratio, sideStiffness: 1.4e6 * as, metalSide: false })).toBeCloseTo(cg, 2);
  });

  it("withdrawal and head pull-through", () => {
    expect(withdrawalPerInch("nail", 0.5, 0.162)).toBeCloseTo(39.5, 1); // 1380 × 0.17678 × 0.162
    expect(withdrawalPerInch("lag_screw", 0.5, 0.5)).toBeCloseTo(378.4, 1); // 1800 × 0.35355 × 0.59460
    expect(withdrawalPerInch("bolt", 0.5, 0.5)).toBeNull();
    expect(withdrawalPerInch("wood_screw", 0.5, 0.164)).toBeCloseTo(116.85, 1); // 2850 × 0.25 × 0.164
    // Over 2.5 head diameters the value stops growing with thickness, and the two halves of Eq. 12.2-6 meet there.
    expect(headPullThrough(0.5, 0.25, 0.625)).toBeCloseTo(headPullThrough(0.5, 0.25, 1.5), 6);
  });

  it("lateral and withdrawal together reach each alone at the ends", () => {
    expect(combinedValue("nail", 80, 140, 0)).toBeCloseTo(140, 9);
    expect(combinedValue("lag_screw", 300, 200, 90)).toBeCloseTo(300, 9);
    expect(combinedValue("lag_screw", 300, 200, 45)).toBeCloseTo((300 * 200) / 250, 6);
    expect(combinedValue("nail", 80, 140, 45)).toBeCloseTo((80 * 140) / (Math.SQRT1_2 * 220), 6);
  });
});

describe("struct.wood_connection", () => {
  it("passes three 16d nails for 400 lb at CD 1.15 and fails them for 500", () => {
    const ok = run({});
    expect(value(ok, "z_reference")).toBeCloseTo(141, 0);
    expect(value(ok, "z_adjusted")).toBeCloseTo(141 * 1.15, 0);
    expect(value(ok, "passes")).toBe(true);
    const over = run({ lateral_lb: 500 });
    expect(value(over, "status")).toBe("fails");
    expect(errors(over)).toMatch(/Lateral load is over its limit/);
  });

  it("takes the toe-nail, end grain and wet factors", () => {
    const z = (o: Partial<WoodConnectionInput>) => Number(value(run(o), "z_adjusted"));
    const face = z({});
    const zRef = Number(value(run({ installation: "toe_nail" }), "z_reference"));
    expect(z({ installation: "toe_nail" })).toBeCloseTo(zRef * 1.15 * 0.83, 0);
    expect(z({ installation: "end_grain" })).toBeCloseTo(face * 0.67, 0);
    expect(z({ service: "other", wet_factor_lateral: 0.7, wet_factor_withdrawal: 0.25 })).toBeCloseTo(face * 0.7, 0);
    // The wet factor never reduces a toe-nail in withdrawal (12.5.4.1).
    const w = { installation: "toe_nail", withdrawal_lb: 60, lateral_lb: 0, fastener: { ...WOOD_CONNECTION_EXAMPLE.fastener, head_diameter_in: 0.344 } } as const;
    expect(value(run({ ...w, service: "other", wet_factor_lateral: 0.7, wet_factor_withdrawal: 0.25 }), "withdrawal_adjusted")).toBe(value(run(w), "withdrawal_adjusted"));
  });

  const lag: Partial<WoodConnectionInput> = {
    fastener: { type: "lag_screw", diameter_in: 0.5, root_diameter_in: 0.371, length_in: 5, tip_length_in: 0.3125, thread_length_in: 2.6875, bending_yield_psi: 45_000, head_diameter_in: 0.75, source: "SAMPLE lag" },
    main: { ...WOOD_CONNECTION_EXAMPLE.main, thickness_in: 5.5 }, per_row: 1, splitting_prevented: undefined, withdrawal_lb: 200, lateral_lb: 100,
    layout: { end_distance_in: 4, end_loading: "tension", loaded_edge_in: 2, unloaded_edge_in: 2, softwood: true },
  };
  it("checks a lag screw in shear and withdrawal together, and scales it for a short end distance", () => {
    const full = run(lag);
    expect(errors(full)).toBe("");
    expect(value(full, "utilisation_combined")).toEqual(expect.any(Number));
    const short = run({ ...lag, layout: { ...lag.layout!, end_distance_in: 1.75 } });
    expect(value(short, "z_adjusted")).toBeCloseTo(Number(value(full, "z_adjusted")) / 2, 0);
  });

  it("gives the same connection under NDS 2024, cited to 2024", () => {
    const under = (edition: string) => run({ nds: { edition, source_reference: "Test record" }, withdrawal_lb: 40, fastener: { ...WOOD_CONNECTION_EXAMPLE.fastener, head_diameter_in: 0.344 } });
    const [a, b] = [under("2018"), under("2024")];
    expect(value(b, "max_utilisation")).toBe(value(a, "max_utilisation"));
    expect(value(b, "nds_edition")).toBe("2024");
    expect(b.values.flatMap((v) => v.cite).filter((c) => c.code === "NDS").every((c) => c.edition === "2024")).toBe(true);
  });

  it("checks the stated outer distance against both members and the largest gap", () => {
    const main = { ...WOOD_CONNECTION_EXAMPLE.main, thickness_in: 5.5, e_psi: 1_200_000, gross_area_in2: 30 };
    const side = { ...WOOD_CONNECTION_EXAMPLE.side, load_to_grain_deg: 90, e_psi: 1_200_000, gross_area_in2: 8 };
    const check = (gaps: Partial<NonNullable<WoodConnectionInput["layout"]>>) => run({
      ...lag, main, side, per_row: 3,
      layout: { ...lag.layout!, spacing_in_row_in: 2, loaded_edge_in: 3, ...gaps },
    });
    expect(errors(check({ largest_spacing_in_row_in: 1 }))).toMatch(/largest spacing.*less than/);
    expect(errors(check({ largest_spacing_in_row_in: 4 }))).toMatch(/6.00 in. apart across the grain/);
    expect(errors(check({ largest_spacing_in_row_in: 4, outer_across_grain_in: 4 }))).toMatch(/require at least 6.00/);
    expect(errors(check({ largest_spacing_in_row_in: 3, outer_across_grain_in: 5 }))).toBe("");
    expect(errors(run({ ...lag, rows: 3, layout: { ...lag.layout!, row_spacing_in: 3, outer_across_grain_in: 4 } }))).toMatch(/require at least 6.00/);
  });

  it.each<[string, Partial<WoodConnectionInput>, RegExp, string]>([
    // Across the grain a row runs across it too: 4 bolts at 2 in. are 6 in. of depth that shrinks.
    ["a long row across the grain", { ...lag, main: { ...WOOD_CONNECTION_EXAMPLE.main, thickness_in: 5.5, load_to_grain_deg: 90, e_psi: 1_200_000, gross_area_in2: 30 }, side: { ...WOOD_CONNECTION_EXAMPLE.side, load_to_grain_deg: 90, e_psi: 1_200_000, gross_area_in2: 8 }, per_row: 4, lateral_lb: 100, layout: { ...lag.layout!, loaded_edge_in: 3, spacing_in_row_in: 2 } }, /6\.00 in\. apart across the grain/, "refused"],
    ["an end distance under half the full one", { ...lag, layout: { ...lag.layout!, end_distance_in: 1.7 } }, /end distance is 1\.70 in\., under the least allowed 1\.75/, "refused"],
    ["a point that doesn't reach six diameters", { fastener: { ...WOOD_CONNECTION_EXAMPLE.fastener, length_in: 2.4 } }, /0\.90 in\. into the member that holds it, under the least allowed 0\.97/, "refused"],
    ["a nail withdrawn from end grain", { installation: "end_grain", withdrawal_lb: 20 }, /not loaded in withdrawal from end grain/, "incomplete"],
    ["composite lumber without its maker's bearing strength", { main: { ...WOOD_CONNECTION_EXAMPLE.main, material: "structural_composite_lumber" } }, /maker's dowel bearing strength/, "incomplete"],
    ["small fasteners with nothing said about splitting", { splitting_prevented: undefined }, /keep the wood from splitting/, "incomplete"],
    ["CD over 1.6", { load_duration_factor: 2 }, /at most 1\.6/, "incomplete"],
    ["wet service with no factor", { service: "other" }, /wet service factors/, "incomplete"],
    ["NDS 2015", { nds: { edition: "2015", source_reference: "Test record" } }, /2015 is not in/, "refused"],
  ])("refuses %s and gives no number", (_name, over, why, status) => {
    const o = run(over);
    expect(errors(o)).toMatch(why);
    expect(value(o, "status")).toBe(status);
    expect(value(o, "passes")).toBe(false);
    expect(value(o, "z_adjusted")).toBeUndefined();
  });
});

describe("struct.wood_bearing", () => {
  it("bears across the grain with the area factor only away from the end", () => {
    const o = runWoodBearing(WOOD_BEARING_EXAMPLE);
    expect(value(o, "bearing_stress")).toBeCloseTo(4000 / 12.25, 1);
    expect(value(o, "bearing_adjusted")).toBeCloseTo((625 * 3.875) / 3.5, 1);
    expect(value(runWoodBearing({ ...WOOD_BEARING_EXAMPLE, end_distance_in: 2 }), "bearing_adjusted")).toBe(625);
  });
  it("uses Hankinson between, and asks for a metal insert over 75 percent of Fc*", () => {
    expect(bearingAtAngle(1500, 625, 45)).toBeCloseTo((1500 * 625) / (0.5 * 2125), 6);
    const end = { ...WOOD_BEARING_EXAMPLE, load_to_grain_deg: 0, fc_psi: 400, load_duration_factor: 1, size_factor: 1 };
    const o = runWoodBearing(end);
    expect(value(o, "status")).toBe("fails");
    expect(errors(o)).toMatch(/75 percent of Fc\*/);
    expect(value(runWoodBearing({ ...end, metal_insert: true }), "status")).toBe("passes");
  });
  it("refuses a missing design value", () => expect(errors(runWoodBearing({ ...WOOD_BEARING_EXAMPLE, fc_perp_psi: undefined }))).toMatch(/State Fc-perp/));
});

describe("engineered floor members", () => {
  /** 14 ft, 20 plf dead, 80 live: M = 100 × 196 / 8 = 2,450 lb·ft; R = 700 lb. */
  const joist = {
    nds: WOOD_FLOOR_MEMBER_EXAMPLE.nds, member_key: "J1", role: "joist", load_source: "SAMPLE loads", product: "TEST I-joist by Test maker", product_kind: "i_joist",
    span_ft: 14, plies: 1, thickness_in: 2.5, depth_in: 11.875, bearing_length_in: 1.75, dead_plf: 20, live_plf: 80,
    moment_resistance_ftlb: 3000, shear_resistance_lb: 1400, reaction_resistance_lb: 1000, reaction_bearing_length_in: 1.75, web_stiffeners: false, ei_lb_in2: 250e6, shear_stiffness_lb: 6e6,
    design_value_source: "SAMPLE product values", compression_edge: "continuously_braced", service: "dry", live_deflection_limit: 360, total_deflection_limit: 240,
  };
  const go = (over: Record<string, unknown> = {}) => {
    const d = designFloorMember({ ...joist, ...over });
    if (!d.ok) throw new Error(d.missing.join(" | "));
    return d;
  };
  it("checks an I-joist against its maker's resistances, with shear deflection", () => {
    const d = go();
    expect(floorMemberPasses(d)).toBe(true);
    expect(value(d.output, "utilisation_moment")).toBeCloseTo(2450 / 3000, 3);
    expect(value(d.output, "utilisation_shear")).toBeCloseTo(0.5, 3);
    expect(value(d.output, "utilisation_reaction")).toBeCloseTo(0.7, 3);
    // 5 × 6.6667 × 168⁴ / (384 × 250e6) + 6.6667 × 168² / 6e6 = 0.2766 + 0.0314.
    expect(value(d.output, "live_deflection")).toBeCloseTo(0.308, 3);
  });
  it("takes the shear at a web hole under partial live load", () => {
    // A round hole 2 ft from the support: 20 × 5 + 80 × 12² / 28 = 511.4 lb.
    const d = go({ web_holes: [{ center_ft: 2, width_in: 6, shape: "round", shear_resistance_lb: 500 }] });
    expect(floorMemberPasses(d)).toBe(false);
    expect(value(d.output, "utilisation_web_hole_1")).toBeCloseTo(511.43 / 500, 3);
  });
  it.each([2, 12])("checks permanent load at a web hole %i ft from the start", (center_ft) => {
    // D alone gives 100 lb at either hole. The reference 105 lb holds only 94.5 lb permanently.
    const d = go({ live_plf: 0, web_holes: [{ center_ft, width_in: 6, shape: "round", shear_resistance_lb: 105 }] });
    expect(floorMemberPasses(d)).toBe(false);
    expect(value(d.output, "utilisation_web_hole_1")).toBeCloseTo(100 / (105 * 0.9), 3);
  });
  it("checks partial live load independently even when permanent load governs the joist", () => {
    // Full-span D+L / CD = 30 / 1.6 < 20 / 0.9. At midspan D has zero shear, but half-span live gives 17.5 lb.
    const d = go({ live_plf: 10, load_duration_factor: 1.6, web_holes: [{ center_ft: 7, width_in: 6, shape: "round", shear_resistance_lb: 12 }] });
    expect(value(d.output, "utilisation_web_hole_1")).toBeCloseTo(17.5 / (12 * 1.6), 3);
    expect(floorMemberPasses(d)).toBe(true);
  });
  it.each<[string, Record<string, unknown>, RegExp]>([
    ["no shear stiffness", { shear_stiffness_lb: undefined }, /shear stiffness K/],
    ["an unbraced flange", { compression_edge: "unbraced" }, /held along its whole length/],
    ["two plies", { plies: 2 }, /doubled I-joist/],
    ["Rr for more bearing than there is", { reaction_bearing_length_in: 3.5 }, /that length or less/],
    ["point loads", { point_loads: [{ live_lbf: 100, at_ft: 3 }] }, /point_loads/],
    ["sawn design values on a composite joist", { product_kind: "lvl", material: "sawn_lumber" }, /State|leave material out/],
    ["an unimplemented edition", { nds: { edition: "2015", source_reference: "Test record" } }, /2015 is not in/],
  ])("refuses %s", (_n, over, why) => {
    const d = designFloorMember({ ...joist, ...over });
    expect(d.ok).toBe(false);
    if (!d.ok) expect(d.missing.join(" | ")).toMatch(why);
  });

  it("works out glulam's volume factor and refuses factors that are not glulam's", () => {
    expect(glulamVolumeFactor(21, 12, 5.125, false)).toBe(1);
    // (21/32 × 12/24 × 5.125/5.125)^(1/10) = 0.32813^0.1.
    expect(glulamVolumeFactor(32, 24, 5.125, false)).toBeCloseTo(0.8945, 3);
    expect(glulamVolumeFactor(32, 24, 5.125, true)).toBeCloseTo(0.9458, 3);
    const { size_factor: _cf, ...beam } = WOOD_BEAM_EXAMPLE;
    const glulam = { ...beam, material: "glued_laminated_timber", southern_pine: false, plies: 1, thickness_in: 5.125, depth_in: 24, span_ft: 32, fb_psi: 2400 };
    expect(runWoodBeam(woodBeamInputSchema.parse(glulam)).detail.factors.cv).toBeCloseTo(0.8945, 3);
    const bad = woodBeamInputSchema.safeParse({ ...glulam, southern_pine: undefined, repetitive_member: true, volume_factor: 1 });
    expect(bad.success ? "" : bad.error.issues.map((x) => x.path.join(".")).sort()).toEqual(["repetitive_member", "southern_pine", "volume_factor"]);
  });
});
