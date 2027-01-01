import { runWoodMember, SAMPLE_MEMBER_VALUES, WOOD_MEMBER_EXAMPLE } from "../src/wood-member/wood-member-calc";
import { woodMemberInputSchema, type WoodMemberInput } from "../src/wood-member/wood-member";
import { ndsCiter } from "../src/wood-design/nds-cite";
import { runWoodBeam, WOOD_BEAM_EXAMPLE } from "../src/wood-beam-calc";
import { woodBeamInputSchema } from "../src/wood-beam";

/**
 * Hand calculations. The design values are the sample numbers of the worked
 * example, not a real species: Fb 1000, Fv 150, Fc-perp 500, E 1.5e6, CF 1.0
 * for 2x12. Three plies of 2x12: b 4.5, d 11.25, A 50.625, S 94.92, I 533.94.
 */
const S = (4.5 * 11.25 ** 2) / 6;
const I = (4.5 * 11.25 ** 3) / 12;
const EI = 1.5e6 * I;

const twoSpan: WoodMemberInput = {
  ...WOOD_MEMBER_EXAMPLE,
  length_ft: 20,
  supports: [{ at_ft: 0, bearing_length_in: 3.5 }, { at_ft: 10, bearing_length_in: 5.5 }, { at_ft: 20, bearing_length_in: 3.5 }],
  loads: [{ kind: "line", case: "D", plf: 100 }, { kind: "line", case: "L", plf: 200 }],
  self_weight: "in_loads",
  bottom_edge: "continuously_braced",
  overhang_length_counts: undefined,
};
const simple: WoodMemberInput = { ...twoSpan, length_ft: 10, supports: [{ at_ft: 0, bearing_length_in: 3.5 }, { at_ft: 10, bearing_length_in: 3.5 }], bottom_edge: undefined };
const design = (i: WoodMemberInput) => {
  const o = runWoodMember(i);
  if (!o.detail) throw new Error(o.issues.map((x) => x.message).join("\n"));
  return { o, d: o.detail, check: (key: string) => { const c = o.detail?.checks.find((x) => x.key === key); if (!c) throw new Error(`no ${key}`); return c; } };
};
const status = (o: ReturnType<typeof runWoodMember>) => o.values.find((v) => v.key === "status")?.value;
const messages = (o: ReturnType<typeof runWoodMember>) => o.issues.map((x) => x.message).join("\n");

describe("live reactions from the floor above", () => {
  const girder: WoodMemberInput = { ...simple, loads: [
    { kind: "point", case: "L", at_ft: 2, lb: 375, reaction_range_lb: [-62.5, 437.5] },
    { kind: "point", case: "L", at_ft: 8, lb: -20, reaction_range_lb: [-30, 0] },
  ] };
  test("uplift at another point does not mask compression, and each sign can govern", () => {
    const { d } = design(girder);
    expect(d.supports[0]?.down.value).toBeCloseTo(350, 5);
    expect(d.supports[1]?.down.value).toBeCloseTo(87.5, 5);
    expect(d.supports[0]?.uplift?.lb).toBeCloseTo(56, 5);
    expect(d.supports[1]?.uplift?.lb).toBeCloseTo(36.5, 5);
  });
  test("reports actual signed all-span reactions separately from the bearing envelope", () => {
    const { d } = design(girder);
    // All spans: 375 × 0.8 - 20 × 0.2 = 296, and 375 × 0.2 - 20 × 0.8 = 59.
    expect(d.supports[0]?.byCase.L).toBeCloseTo(296, 5);
    expect(d.supports[1]?.byCase.L).toBeCloseTo(59, 5);
    const pair = design({ ...girder, loads: [
      { kind: "point", case: "L", at_ft: 5, lb: 40, reaction_range_lb: [30, 60] },
      { kind: "point", case: "L", at_ft: 5, lb: -10, reaction_range_lb: [-20, 0] },
    ] }).d;
    // Both loads sit at midspan. Each end gets 15 lb with both loaded, 30 lb at most.
    expect(pair.supports[0]?.byCase.L).toBeCloseTo(15, 5);
    expect(pair.supports[0]?.down.value).toBeCloseTo(30, 5);
  });
  test("only the transient share of a reaction can take its patterned extremes", () => {
    // 10 ft simply supported, one point at midspan: deflection = P L³/(48 EI).
    // The increment over -62.5 lb with every floor span loaded is 437.5 lb of a possible 500.
    for (const direction of [1, -1]) for (const fraction of [0, 0.5, 1]) {
      const member = design({ ...simple, sustained_live_fraction: fraction, loads: [
        { kind: "point", case: "L", at_ft: 5, lb: direction * 375, reaction_range_lb: direction > 0 ? [-62.5, 437.5] : [-437.5, 62.5] },
      ] }).d;
      const load = 1.5 * fraction * 375 + (1 - fraction) * 437.5;
      expect(member.spans[0]?.totalDeflection.value).toBeCloseTo(load * 120 ** 3 / (48 * EI), 8);
      expect(member.spans[0]?.liveDeflection.value).toBeCloseTo(437.5 * 120 ** 3 / (48 * EI), 8);
    }
  });

  test("switching off patterns restores both signed all-span reactions", () => {
    const { d } = design({ ...girder, pattern_live_load: false });
    expect(d.supports[0]?.down.value).toBeCloseTo(296, 5);
    expect(d.supports[1]?.down.value).toBeCloseTo(59, 5);
  });
  test("rejects ranges outside the all-span load or applied to dead load", () => {
    for (const [caseName, lb] of [["L", 3], ["D", 1]]) {
      expect(woodMemberInputSchema.safeParse({ ...girder, loads: [{ kind: "point", case: caseName, lb, at_ft: 3, reaction_range_lb: [0, 2] }] }).success).toBe(false);
    }
  });
});

describe("two equal spans, live load span by span", () => {
  const { o, d, check } = design(twoSpan);

  test("the middle reaction and the moment over it: 1.25wL and wL²/8 with both spans loaded", () => {
    expect(d.supports[1]?.down.value).toBeCloseTo(3750, 3);
    expect(d.spans[0]?.negative?.value).toBeCloseTo(3750 * 12, 1);
    expect(check("bending_negative").utilisation).toBeCloseTo((3750 * 12) / S / 1000, 6);
  });

  test("the span moment with live load on that span only: R = 0.375D + 0.4375L, M = R²/2w", () => {
    const pos = d.spans[0]?.positive;
    expect(d.supports[0]?.down.value).toBeCloseTo(1250, 3);
    expect(pos?.value).toBeCloseTo((1250 ** 2 / 600) * 12, 1);
    expect(pos?.xFt).toBeCloseTo(1250 / 300, 2);
    expect(pos?.pattern).toBe("L on span 1");
  });

  test("shear 5wL/8 beside the middle support, against 2Fv·b·d/3", () => {
    expect(d.spans[0]?.shear.value).toBeCloseTo(1875, 3);
    expect(check("shear").utilisation).toBeCloseTo(1875 / ((2 * 150 * 50.625) / 3), 6);
  });

  test("bearing with Cb where the support is 3 in. or more from the end", () => {
    const cb = (5.5 + 0.375) / 5.5;
    expect(d.supports[1]?.down.limit).toBeCloseTo(500 * cb * 4.5 * 5.5, 3);
    expect(d.supports[0]?.down.limit).toBeCloseTo(500 * 4.5 * 3.5, 3);
  });

  test("live deflection is the loaded span's, larger than with both spans loaded", () => {
    // One of two equal spans loaded: about 0.0092wL⁴/EI. Both loaded: 0.0054.
    expect((d.spans[0]?.liveDeflection.value ?? 0) / (((200 / 12) * 120 ** 4) / EI)).toBeCloseTo(0.0092, 4);
  });

  test("without pattern loading the span moment falls to 9wL²/128, and the calc says so", () => {
    const flat = design({ ...twoSpan, pattern_live_load: false });
    expect(flat.d.spans[0]?.positive?.value).toBeCloseTo(((9 * 300 * 100) / 128) * 12, 1);
    expect(messages(flat.o)).toMatch(/every span at once/);
  });

  test("the statics close, and the design passes with every edge stated", () => {
    expect(d.residualLb).toBeLessThan(1e-3);
    expect(status(o)).toBe("passes");
  });
});

describe("LRFD", () => {
  test("1.2D + 1.6L with KF, φ and λ on bending and shear, and no λ on bearing", () => {
    const { d, check } = design({ ...twoSpan, method: "LRFD" });
    const w = 1.2 * 100 + 1.6 * 200;
    expect(d.spans[0]?.negative?.value).toBeCloseTo((w * 100 * 12) / 8, 1);
    expect(check("bending_negative").utilisation).toBeCloseTo((w * 100 * 12) / 8 / S / (1000 * 2.54 * 0.85 * 0.8), 6);
    expect(check("shear").utilisation).toBeCloseTo((5 * w * 10) / 8 / ((2 * 150 * 2.88 * 0.75 * 0.8 * 50.625) / 3), 6);
    expect(d.supports[0]?.down.limit).toBeCloseTo(500 * 1.67 * 0.9 * 4.5 * 3.5, 3);
  });

  test("deflection stays at service load", () => {
    const [a, b] = [design(twoSpan), design({ ...twoSpan, method: "LRFD" })];
    expect(b.check("total_deflection").utilisation).toBeCloseTo(a.check("total_deflection").utilisation, 9);
  });
});

describe("against struct.wood_beam on a simple span", () => {
  test("the two calcs agree on bending, shear and bearing for the same beam", () => {
    // Two implementations: the simple-span calc's own statics and factors, and this one's.
    const values = { fb_psi: 1100, fv_psi: 160, fc_perp_psi: 450, e_psi: 1_400_000, emin_psi: 510_000 };
    const old = runWoodBeam(woodBeamInputSchema.parse({
      ...WOOD_BEAM_EXAMPLE, ...values, thickness_in: 1.5, depth_in: 11.25, plies: 1, span_ft: 11, dead_plf: 45, live_plf: 95, size_factor: 1,
      compression_edge: "continuously_braced", bearing_length_in: 3, point_loads: [{ at_ft: 3, dead_lbf: 120, live_lbf: 260 }],
    }));
    const { check } = design({
      ...simple, length_ft: 11, supports: [{ at_ft: 0, bearing_length_in: 3 }, { at_ft: 11, bearing_length_in: 3 }], plies: 1,
      values: { ...SAMPLE_MEMBER_VALUES, ...values },
      loads: [{ kind: "line", case: "D", plf: 45 }, { kind: "line", case: "L", plf: 95 }, { kind: "point", case: "D", at_ft: 3, lb: 120 }, { kind: "point", case: "L", at_ft: 3, lb: 260 }],
    });
    const numbers = Object.fromEntries(old.values.map((v) => [v.key, v.value]));
    expect({
      bending: check("bending_positive").utilisation, shear: check("shear").utilisation, bearing: check("bearing").utilisation, live: check("live_deflection").utilisation,
    }).toEqual(Object.fromEntries((["bending", "shear", "bearing", "live_deflection"] as const).map((k) => [k === "live_deflection" ? "live" : k, expect.closeTo(Number(numbers[`utilisation_${k}`] ?? numbers[k]), 2)])));
  });
});

describe("creep from live load that stays", () => {
  const total = (o: Partial<WoodMemberInput>) => design({ ...simple, ...o }).d.spans[0]?.totalDeflection;
  test("the sustained share creeps with the dead load: 1.5D + 1.25L with half of L sustained", () => {
    // Kcr 1.5. D 100 and L 200: 150 + 200 = 350 with none sustained, 150 + 200 + 0.5 x 0.5 x 200 = 400 with half.
    const [none, half, all] = [total({}), total({ sustained_live_fraction: 0.5 }), total({ sustained_live_fraction: 1 })];
    expect((half?.value ?? 0) / (none?.value ?? 1)).toBeCloseTo(400 / 350, 9);
    expect((all?.value ?? 0) / (none?.value ?? 1)).toBeCloseTo(450 / 350, 9);
    expect(half?.combination).toBe("1.5D + 1.25L");
    const check = design({ ...simple, sustained_live_fraction: 0.5 }).check("total_deflection");
    expect(check.words).toContain("50% of live load sustained");
    expect(check.wordsMetric).toContain("50% of live load sustained");
  });

  test("the sustained share stays on both spans even where it offsets the other span", () => {
    // Moving the permanent 100 plf of live load to D gives the same total deflection.
    const split = design({ ...twoSpan, sustained_live_fraction: 0.5 }).d;
    const moved = design({ ...twoSpan, loads: [{ kind: "line", case: "D", plf: 200 }, { kind: "line", case: "L", plf: 100 }] }).d;
    const all = design({ ...twoSpan, sustained_live_fraction: 1 }).d;
    const dead = design({ ...twoSpan, loads: [{ kind: "line", case: "D", plf: 300 }] }).d;
    for (const k of [0, 1]) {
      expect(split.spans[k]!.totalDeflection.value).toBeCloseTo(moved.spans[k]!.totalDeflection.value, 8);
      expect(all.spans[k]!.totalDeflection.value).toBeCloseTo(dead.spans[k]!.totalDeflection.value, 8);
    }
  });

  test("a storage load asks for its share, and a share of no live load is refused", () => {
    const storage = runWoodMember({ ...simple, storage_live_load: true });
    expect([status(storage), messages(storage)]).toEqual(["incomplete", expect.stringMatching(/sustained_live_fraction/)]);
    expect(messages(runWoodMember({ ...simple, storage_live_load: true, sustained_live_fraction: 0 }))).not.toMatch(/sustained_live_fraction/);
    expect(messages(runWoodMember({ ...simple, loads: [{ kind: "line", case: "D", plf: 100 }], sustained_live_fraction: 0.5 }))).toMatch(/no live load/);
  });
});

describe("overhangs, uplift and signed loads", () => {
  test("live load on an overhang alone lifts the far support, and nothing holding it leaves the design open", () => {
    // 10 ft back span, 5 ft overhang, D 20, L 200 on the overhang: M = 200·25/2 = 2500 over the support.
    const o = runWoodMember({ ...twoSpan, length_ft: 15, supports: [{ at_ft: 0, bearing_length_in: 3.5 }, { at_ft: 10, bearing_length_in: 5.5 }], loads: [{ kind: "line", case: "D", plf: 20 }, { kind: "line", case: "L", plf: 200 }], overhang_length_counts: "twice" });
    // Dead: 20·10/2 − 20·25/2/10 = 75 up. Live on the overhang: −250.
    expect(o.detail?.supports[0]?.uplift?.lb).toBeCloseTo(175, 3);
    expect(o.detail?.supports[0]?.uplift?.pattern).toBe("L on end overhang");
    expect(status(o)).toBe("incomplete");
    expect(o.values.find((v) => v.key === "passes")?.value).toBe(false);
    const held = runWoodMember({ ...twoSpan, length_ft: 15, supports: [{ at_ft: 0, bearing_length_in: 3.5, hold_down: "Tie T-1, sheet S-620" }, { at_ft: 10, bearing_length_in: 5.5 }], loads: [{ kind: "line", case: "D", plf: 20 }, { kind: "line", case: "L", plf: 200 }], overhang_length_counts: "twice" });
    expect(status(held)).toBe("passes");
  });

  test("wind lifting a roof beam: 0.6D + 0.6W bends it up, on the bottom edge's bracing", () => {
    const loads: WoodMemberInput["loads"] = [{ kind: "line", case: "D", plf: 100 }, { kind: "line", case: "W", plf: -400 }];
    const { d, check, o } = design({ ...simple, loads, bottom_edge: "at_supports" });
    expect(d.spans[0]?.negative?.value).toBeCloseTo(((0.6 * 400 - 0.6 * 100) * 100 * 12) / 8, 1);
    expect(d.supports[0]?.uplift?.lb).toBeCloseTo(900, 3);
    // Bottom edge held at the ends only: one ply resists buckling, so CL is well under 1.
    expect(check("bending_negative").utilisation).toBeGreaterThan((180 * 100 * 12) / 8 / S / 1600);
    expect(messages(o)).toMatch(/pulled up 900 lb/);
  });

  test("a gravity-only simple beam never asks for the bottom edge", () => {
    const { d } = design(simple);
    expect(d.spans[0]?.negative).toBeNull();
    expect(d.open).toEqual([]);
  });

  test("a support that sinks sends load to its neighbours", () => {
    const soft = design({ ...twoSpan, supports: [{ at_ft: 0, bearing_length_in: 3.5 }, { at_ft: 10, bearing_length_in: 5.5, stiffness_lb_in: 10_000 }, { at_ft: 20, bearing_length_in: 3.5 }] });
    expect(soft.d.supports[1]?.down.value).toBeLessThan(3750);
    expect(soft.d.supports[0]?.down.value).toBeGreaterThan(1250);
  });
});

describe("shear near a support and notches", () => {
  test("a point load inside d counts by its distance over d, and one at d counts in full", () => {
    const near = (at_ft: number, shear_near_supports: "counted" | "left_out") => design({ ...simple, loads: [{ kind: "point", case: "D", at_ft, lb: 3000 }], shear_near_supports }).d.spans[0]?.shear.value ?? 0;
    // Support face 1.75 in. from the centreline, d 11.25: a load 7.375 in. along is half way through the zone.
    const x = 7.375 / 12;
    expect(near(x, "counted")).toBeCloseTo(3000 * (1 - x / 10), 2);
    const far = 3000 * (x / 10);
    expect(near(x, "left_out")).toBeCloseTo(1500 - far, 2);
    const atD = 13 / 12;
    expect(near(atD, "left_out")).toBeCloseTo(3000 * (1 - atD / 10), 2);
  });

  test("an end notch: depth against d/4 and the reduced shear strength", () => {
    const { check } = design({ ...simple, notch_at_start_in: 2.25 });
    expect(check("notch_depth_start").utilisation).toBeCloseTo(2.25 / (11.25 / 4), 9);
    const vr = ((2 * 150 * 4.5 * 9) / 3) * (9 / 11.25) ** 2;
    expect(check("notch_shear_start").utilisation).toBeCloseTo(1500 / vr, 3);
    // The support drawn at its true bearing centre, 1.75 in. in: the shear on the span's side, 300 plf x half the 9.708 ft between supports.
    const seat = 1.75 / 12;
    const setIn: WoodMemberInput = { ...simple, supports: [{ at_ft: seat, bearing_length_in: 3.5 }, { at_ft: 10 - seat, bearing_length_in: 3.5 }], bottom_edge: "continuously_braced", overhang_length_counts: "once" };
    for (const at of ["start", "end"] as const) expect(design({ ...setIn, [`notch_at_${at}_in`]: 2.25 }).check(`notch_shear_${at}`).utilisation).toBeCloseTo((300 * (5 - seat)) / vr, 3);
    const deep = runWoodMember({ ...simple, notch_at_start_in: 3 });
    expect(status(deep)).toBe("fails");
  });
});

describe("engineered members", () => {
  const source = { document: "SAMPLE", edition: "none", table: "none" };
  const joist: WoodMemberInput["values"] = { id: "SAMPLE-IJ", family: "i_joist", manufacturer: "SAMPLE", product: "SAMPLE 11-7/8", depth_in: 11.875, flange_width_in: 2.5, moment_ftlb: 3000, shear_lb: 1500, end_reactions: [{ bearing_in: 1.75, web_stiffeners: false, lb: 1000 }], ei_lb_in2: 2.5e8, shear_stiffness_lb: 6e6, source };
  const base: WoodMemberInput = { ...simple, values: joist, nominal: undefined, plies: 1, length_ft: 14, supports: [{ at_ft: 0, bearing_length_in: 1.75 }, { at_ft: 14, bearing_length_in: 1.75 }], loads: [{ kind: "line", case: "D", plf: 20 }, { kind: "line", case: "L", plf: 53 }] };

  test("an I-joist: the maker's M, V and R, and deflection with shear 5wL⁴/384EI + wL²/K", () => {
    const { check, d } = design(base);
    expect(check("bending_positive").utilisation).toBeCloseTo((73 * 14 ** 2) / 8 / 3000, 6);
    expect(check("bearing").utilisation).toBeCloseTo((73 * 7) / 1000, 6);
    const [w, L] = [53 / 12, 168];
    expect(d.spans[0]?.liveDeflection.value).toBeCloseTo((5 * w * L ** 4) / (384 * 2.5e8) + (w * L ** 2) / 6e6, 6);
  });

  test("two spans need the maker's interior reaction and a held bottom flange", () => {
    const two = runWoodMember({ ...base, length_ft: 28, supports: [{ at_ft: 0, bearing_length_in: 1.75 }, { at_ft: 14, bearing_length_in: 3.5 }, { at_ft: 28, bearing_length_in: 1.75 }] });
    expect(status(two)).toBe("incomplete");
    expect(messages(two)).toMatch(/no interior reaction/);
    expect(messages(two)).toMatch(/compression flange must be held/);
  });

  test("glulam in negative bending needs Fbx-, never Fbx+ in its place", () => {
    const glulam = { id: "SAMPLE-GL", family: "glulam", species: "SAMPLE", combination: "SAMPLE", fbx_pos_psi: 2400, fvx_psi: 265, fc_perp_x_psi: 650, ex_psi: 1_800_000, ex_min_psi: 950_000, southern_pine: false, source } as const;
    const size = { values: glulam, nominal: undefined, plies: 1, thickness_in: 5.125, depth_in: 18 } as const;
    const o = runWoodMember({ ...twoSpan, ...size });
    expect(messages(o)).toMatch(/no Fbx-/);
    expect(o.detail?.checks.some((c) => c.key === "bending_negative")).toBe(false);
    expect(status(o)).toBe("incomplete");
    const { check } = design({ ...twoSpan, ...size, values: { ...glulam, fbx_neg_psi: 1450 } });
    const sx = (5.125 * 18 ** 2) / 6;
    // CV over the 20 ft either side of the middle support, x = 10.
    const cv = Math.min(1, ((21 / 20) * (12 / 18)) ** 0.1);
    expect(check("bending_negative").utilisation).toBeCloseTo((3750 * 12) / sx / (1450 * cv), 6);
  });
});

describe("glulam held sideways only at intervals", () => {
  const values = { id: "SAMPLE-GL", family: "glulam", species: "SAMPLE", combination: "SAMPLE", fbx_pos_psi: 2400, fvx_psi: 265, fc_perp_x_psi: 650, ex_psi: 1_800_000, ex_min_psi: 950_000, southern_pine: false, source: { document: "SAMPLE", edition: "none", table: "none" } } as const;
  const beam = { ...simple, values, nominal: undefined, plies: 1, thickness_in: 3.125, depth_in: 18, top_edge: "at_supports" } as const;

  test("without Ey,min the bending check is left out and the design is incomplete", () => {
    const o = runWoodMember(beam);
    expect(messages(o)).toMatch(/weak_axis_emin_psi/);
    expect(o.detail?.checks.some((c) => c.key === "bending_positive")).toBe(false);
    expect(status(o)).toBe("incomplete");
  });

  test("CL takes Ey,min, not Ex,min", () => {
    const pos = design({ ...beam, weak_axis_emin_psi: 830_000 }).d.spans[0]?.positive;
    // lu/d = 6.7, under 7: le = 2.06 lu (Table 3.3.3, any other loading).
    const fbE = (1.2 * 830_000) / ((2.06 * 120 * 18) / 3.125 ** 2);
    const a = fbE / 2400;
    const cl = (1 + a) / 1.9 - Math.sqrt(((1 + a) / 1.9) ** 2 - a / 0.95);
    expect((pos?.limit ?? 0) / ((3.125 * 18 ** 2) / 6)).toBeCloseTo(2400 * cl, 6);
  });

  test("a braced edge needs no Ey,min", () => {
    expect(messages(runWoodMember({ ...beam, top_edge: "continuously_braced" }))).not.toMatch(/weak_axis_emin_psi/);
  });
});

describe("editions and refusals", () => {
  test("2024 gives the same strengths and its own clause numbers", () => {
    const [a, b] = [design(twoSpan), design({ ...twoSpan, nds: { ...twoSpan.nds, edition: "2024" } })];
    expect(b.d.checks.map((c) => c.utilisation)).toEqual(a.d.checks.map((c) => c.utilisation));
    expect(JSON.stringify(b.o)).not.toMatch(/NDS 2018/);
    expect(ndsCiter("2024")("3.4.3.1", "x").clause).toBe("3.4.2.2");
    expect(ndsCiter("2018")("3.4.3.1", "x").clause).toBe("3.4.3.1");
    expect(() => ndsCiter("2024")("9.9.9", "x")).toThrow(/not been read against/);
  });

  test("an edition with no rule is refused with no utilisation", () => {
    const o = runWoodMember({ ...twoSpan, nds: { ...twoSpan.nds, edition: "2015" } });
    expect(o.detail).toBeNull();
    expect(o.values.some((v) => v.key.startsWith("utilisation"))).toBe(false);
  });

  test.each<[string, Partial<WoodMemberInput>, RegExp]>([
    ["no ASCE 7 edition", { asce7: undefined }, /asce7/],
    ["a support off the end", { length_ft: 15 }, /past the end/],
    ["wet service without CM", { wet_service: true }, /Wet service needs this CM/],
    ["an unknown size", { nominal: "2x13" }, /not a sawn size/],
    ["an overhang with no stated limit length", { length_ft: 22 }, /once or twice/],
  ])("%s", (_name, change, message) => {
    const o = runWoodMember({ ...twoSpan, ...change });
    expect(o.detail).toBeNull();
    expect(messages(o)).toMatch(message);
    expect(o.values.some((v) => v.key.startsWith("utilisation"))).toBe(false);
  });

  test("the worked example runs", () => {
    expect(woodMemberInputSchema.safeParse(WOOD_MEMBER_EXAMPLE).success).toBe(true);
    expect(runWoodMember(WOOD_MEMBER_EXAMPLE).detail).not.toBeNull();
  });
});
