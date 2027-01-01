import { chooseStudPack, runWoodBeamColumn, WOOD_BEAM_COLUMN_EXAMPLE } from "../src/wood-member/beam-column-calc";
import type { WoodBeamColumnInput } from "../src/wood-member/beam-column";
import { axialWindows, studLoads } from "../src/gravity-transfer/path-members";
import { NO_FORCE } from "../src/gravity-transfer/transfer-engine";
import { runWoodStud, WOOD_STUD_EXAMPLE } from "../src/wood-design/wood-design-calc";
import { woodStudInputSchema } from "../src/wood-design/stud-design";

/**
 * Hand calculations on sample values, not a real species: 2x6, b 1.5, d 5.5,
 * A 8.25, S 7.5625; Fb 1000 x CF 1.3, Fc 1300 x CF 1.1, Emin 550 000.
 */
const Emin = 550_000;
const base: WoodBeamColumnInput = {
  ...WOOD_BEAM_COLUMN_EXAMPLE, mark: "Stud", plies: 1, length_in: 96,
  axial: [{ case: "D", lb: 600 }, { case: "L", lb: 900 }], side_load: [{ case: "W", plf: 20 }],
  bears_on: { top: "designed_elsewhere", bottom: "designed_elsewhere" },
};
/** Eq. 3.7-1, written out again here. */
const cpBy = (fcE: number, star: number, c = 0.8) => { const a = fcE / star; return (1 + a) / (2 * c) - Math.sqrt(((1 + a) / (2 * c)) ** 2 - a / c); };
const fcE1 = (0.822 * Emin) / (96 / 5.5) ** 2;
const run = (i: WoodBeamColumnInput) => {
  const o = runWoodBeamColumn(i);
  const d = o.detail;
  if (!d) throw new Error(o.issues.map((x) => x.message).join("\n"));
  return { o, d, of: (name: string) => { const c = d.cases.find((x) => x.name === name); if (!c) throw new Error(`no ${name} in ${d.cases.map((x) => x.name).join("; ")}`); return c; }, check: (key: string) => d.checks.find((c) => c.key === key)?.utilisation ?? Number.NaN };
};
const status = (i: WoodBeamColumnInput) => runWoodBeamColumn(i).values.find((v) => v.key === "status")?.value;
const messages = (i: WoodBeamColumnInput) => runWoodBeamColumn(i).issues.map((x) => x.message).join("\n");

describe("a wall stud under gravity and wind", () => {
  test("a lighter stud governs uplift independently of the most compressed stud", () => {
    const lb = 4.4482216152605;
    const loaded = (uplift: number) => axialWindows(studLoads({ packs: [], pointLoads: [
      { from: "A", via: "bearing", station: 0, load: { ...NO_FORCE, dead: 200 * lb } },
      { from: "B", via: "bearing", station: 600, load: { ...NO_FORCE, dead: 100 * lb, wind_up: -uplift * lb } },
    ] }, 406.4));
    const design = (uplift: number) => run({ ...base, ...loaded(uplift), method: "ASD", side_load: [], ft_psi: 500 });
    const first = design(1100), revised = design(1400);
    expect(loaded(1100).axial).toEqual(loaded(1400).axial);
    expect(loaded(1100).axial_windows).not.toEqual(loaded(1400).axial_windows);
    expect(Math.max(...first.d.cases.map((c) => c.axialLb))).toBe(200);
    expect(Math.min(...first.d.cases.map((c) => c.axialLb))).toBeCloseTo(-600);
    expect(Math.min(...revised.d.cases.map((c) => c.axialLb))).toBeCloseTo(-780);
    expect(revised.check("tension")).toBeGreaterThan(first.check("tension"));
  });

  test("Eq. 3.9-3 for D + 0.75L + 0.45W", () => {
    const { of } = run(base);
    const c = of("D + 0.75L + 0.45W");
    const fc = (600 + 0.75 * 900) / 8.25;
    const star = 1300 * 1.1 * 1.6;
    const fcAllow = star * cpBy(fcE1, star);
    const fb = (((0.45 * 20) / 12) * 96 ** 2) / 8 / 7.5625;
    const fbAllow = 1000 * 1.3 * 1.6;
    expect(c.fcAllow).toBeCloseTo(fcAllow, 6);
    expect(c.fb1).toBeCloseTo(fb, 6);
    expect(c.interaction).toBeCloseTo((fc / fcAllow) ** 2 + fb / (fbAllow * (1 - fc / fcE1)), 9);
  });

  test("compression alone agrees with struct.wood_stud", () => {
    const { of } = run({ ...base, side_load: [], compression_edge: undefined, side_deflection: undefined });
    const old = runWoodStud(woodStudInputSchema.parse({ ...WOOD_STUD_EXAMPLE, values: base.values, nominal: "2x6", plies: 1, length_in: 96, ke: 1, weak_axis: "braced_by_sheathing", dead_lbf: 600, live_lbf: 900, load_duration_factor: 1 }));
    const theirs = old.detail?.cases.find((c) => c.name === "D + L");
    expect(of("D + L").fcAllow).toBeCloseTo(theirs?.fcAllow ?? 0, 6);
    expect(of("D + L").fc).toBeCloseTo(theirs?.fc ?? 0, 9);
  });

  test("an eccentric load, Eq. 15.4-1: 6e/d and the 0.234 term", () => {
    const { of } = run({ ...base, side_load: [], side_deflection: undefined, eccentricity_in: { strong: 1, weak: 0 } });
    const c = of("D + L");
    const fc = 1500 / 8.25;
    const star = 1300 * 1.1;
    const fcAllow = star * cpBy(fcE1, star);
    expect(c.interaction).toBeCloseTo((fc / fcAllow) ** 2 + (fc * (6 / 5.5) * (1 + (0.234 * fc) / fcE1)) / (1300 * (1 - fc / fcE1)), 9);
  });

  test("LRFD: factored loads against KF, φ and λ, with Emin' in the buckling term", () => {
    const { of } = run({ ...base, method: "LRFD" });
    const c = of("1.2D + L + W");
    const e = (0.822 * Emin * 1.76 * 0.85) / (96 / 5.5) ** 2;
    const star = 1300 * 1.1 * 2.4 * 0.9;
    const fc = (1.2 * 600 + 900) / 8.25;
    const fb = ((20 / 12) * 96 ** 2) / 8 / 7.5625;
    expect(c.interaction).toBeCloseTo((fc / (star * cpBy(e, star))) ** 2 + fb / (1000 * 1.3 * 2.54 * 0.85 * (1 - fc / e)), 9);
  });

  test("bow under the side load at the stated share of the wind", () => {
    const { check } = run(base);
    const I = (1.5 * 5.5 ** 3) / 12;
    const y = (5 * ((0.42 * 20) / 12) * 96 ** 4) / (384 * 1.5e6 * I);
    expect(check("side_deflection")).toBeCloseTo(y / (96 / 240), 9);
  });
});

describe("uplift", () => {
  const lifted: WoodBeamColumnInput = { ...base, axial: [{ case: "D", lb: 600 }, { case: "W", lb: -2000 }], side_load: [{ case: "W", plf: 20 }] };
  test("net tension without Ft leaves the design open; with it, 3.9.1 is checked", () => {
    expect(status(lifted)).toBe("incomplete");
    expect(messages(lifted)).toMatch(/840 lb of net tension under 0\.6D \+ 0\.6W/);
    const { check } = run({ ...lifted, ft_psi: 700 });
    const fb = (((0.6 * 20) / 12) * 96 ** 2) / 8 / 7.5625;
    expect(check("tension")).toBeCloseTo(840 / 8.25 / (700 * 1.6) + fb / (1300 * 1.6), 9);
  });
});

describe("built-up packs free to buckle on the weak axis", () => {
  const nailed = { kind: "nailed", nail_diameter_in: 0.148, nail_length_in: 4.5, end_distance_in: 2.5, spacing_in: 8, rows: 2, row_spacing_in: 2.5, edge_distance_in: 1.5, alternate_faces: true } as const;
  const pack: WoodBeamColumnInput = { ...base, plies: 3, side_load: [], side_deflection: undefined, compression_edge: undefined, weak_axis: { unbraced_length_in: 96, ke: 1 }, fastening: nailed };
  test("Kf 0.6 on the weak axis when nailed, 0.75 when bolted", () => {
    const e2 = (0.822 * Emin) / (96 / 4.5) ** 2;
    const star = 1430;
    expect(run(pack).of("D + L").fcAllow).toBeCloseTo(star * Math.min(cpBy(fcE1, star), 0.6 * cpBy(e2, star)), 6);
    const bolted = { kind: "bolted", bolt_diameter_in: 0.5, softwood: true, end_distance_in: 4, spacing_in: 8, rows: 2, row_spacing_in: 2.5, edge_distance_in: 1.5, washers_and_tight: true } as const;
    expect(run({ ...pack, fastening: bolted }).of("D + L").fcAllow).toBeCloseTo(star * Math.min(cpBy(fcE1, star), 0.75 * cpBy(e2, star)), 6);
  });
  test("a pack never counts for less than its plies on their own", () => {
    // A short pack: the plies alone, le/d = 12/1.5, beat 0.6 of the pack's CP.
    const short = run({ ...pack, weak_axis: { unbraced_length_in: 12, ke: 1 } }).of("D + L");
    const alone = Math.min(cpBy(fcE1, 1430), cpBy((0.822 * Emin) / 8 ** 2, 1430));
    expect(short.fcAllow).toBeCloseTo(1430 * alone, 6);
  });
  test.each([
    [{ ...nailed, nail_length_in: 3.5 }, /three quarters of the last/],
    [{ ...nailed, spacing_in: 12 }, /Spacing in a row is 12/],
    [{ ...nailed, rows: 1, row_spacing_in: undefined }, /two or more rows/],
    [{ ...nailed, alternate_faces: false }, /opposite faces/],
  ])("detailing outside 15.3.3 is refused", (fastening, message) => {
    expect(messages({ ...pack, fastening })).toMatch(message);
    expect(runWoodBeamColumn({ ...pack, fastening }).detail).toBeNull();
  });
  test("no fastening stated is refused", () => { expect(messages({ ...pack, fastening: undefined })).toMatch(/state its nailing or bolting/); });
});

describe("bearing and pack size", () => {
  const heavy: WoodBeamColumnInput = { ...base, side_load: [], side_deflection: undefined, compression_edge: undefined, axial: [{ case: "D", lb: 3000 }, { case: "L", lb: 6000 }], bears_on: { top: "designed_elsewhere", bottom: { fc_perp_psi: 500, source: "SAMPLE plate", clear_of_end: true } } };
  test("the plate governs a short pack: the fewest plies that pass is chosen, and every count tried is shown", () => {
    const { chosen, tried } = chooseStudPack(heavy);
    // 9000 lb on n plies of 1.5 x 5.5 at 500 psi x Cb: 2 plies carry 9281, 1 carries 5156.
    expect(chosen?.plies).toBe(2);
    expect(tried.map((t) => t.status)).toEqual(["fails", "passes", "passes", "passes", "passes"]);
    expect(run({ ...heavy, plies: 2 }).check("bearing_bottom")).toBeCloseTo(9000 / (500 * (3.375 / 3) * 16.5), 9);
  });
  test("nothing is chosen when no count passes", () => {
    expect(chooseStudPack({ ...heavy, axial: [{ case: "D", lb: 60_000 }] }).chosen).toBeNull();
  });
});

test("2024 cites its own clauses, with the same numbers; the worked example runs", () => {
  const a = run(WOOD_BEAM_COLUMN_EXAMPLE);
  const b = run({ ...WOOD_BEAM_COLUMN_EXAMPLE, nds: { ...WOOD_BEAM_COLUMN_EXAMPLE.nds, edition: "2024" } });
  expect(b.d.cases).toEqual(a.d.cases);
  expect(JSON.stringify(b.o)).not.toMatch(/NDS 2018/);
  expect(a.o.values.find((v) => v.key === "status")?.value).toBe("passes");
});

describe("a solid timber", () => {
  /** Sample values, not a real species: 5.5 x 5.5, Fc 1000, Fb 1200, Emin 580 000. */
  const values = { id: "sample-post", family: "timber", species: "SAMPLE", grade: "No. 1, posts and timbers", fb_psi: 1200, fv_psi: 170, fc_psi: 1000, fc_perp_psi: 600, e_psi: 1_600_000, emin_psi: 580_000, source: { document: "SAMPLE", edition: "2024", table: "SAMPLE" } } as const;
  const post: WoodBeamColumnInput = {
    mark: "P1", nds: base.nds, method: "ASD", asce7: base.asce7, values, thickness_in: 5.5, depth_in: 5.5, length_in: 120, ke: 1,
    weak_axis: { unbraced_length_in: 120, ke: 1 }, axial: [{ case: "D", lb: 5000 }, { case: "S", lb: 8000 }], load_source: "SAMPLE",
    eccentricity_in: { strong: 0, weak: 0 }, bears_on: { top: "designed_elsewhere", bottom: "designed_elsewhere" },
  };

  test("takes its own values with no dimension lumber size factor on Fc", () => {
    const c = run(post).of("D + S");
    const star = 1000 * 1.15;
    const fcE = (0.822 * 580_000) / (120 / 5.5) ** 2;
    expect(c.fc).toBeCloseTo(13_000 / 30.25, 9);
    expect(c.fcAllow).toBeCloseTo(star * cpBy(fcE, star), 6);
  });

  test("past 12 in. deep Fb takes (12/d)^(1/9)", () => {
    const { d } = run({ ...post, depth_in: 15.5, side_load: [{ case: "W", plf: 50 }], compression_edge: "continuously_braced" });
    expect(d.factors.cfFb).toBeCloseTo((12 / 15.5) ** (1 / 9), 9);
    expect(d.factors.cfFc).toBe(1);
  });

  test("a sawn set is refused at 5 in. and up, and a timber set under it", () => {
    expect(messages({ ...post, values: base.values, thickness_in: undefined, depth_in: undefined, nominal: "6x6" })).toContain('family "timber"');
    expect(status({ ...post, thickness_in: 3.5 })).toBe("incomplete");
    expect(status({ ...post, repetitive_member: true })).toBe("incomplete");
  });
});

describe("a side load on the weak axis", () => {
  test("Eq. 15.4-1's second bending term, on Sy", () => {
    const c = run({ ...base, side_load: [], side_deflection: undefined, weak_side_load: [{ case: "W", plf: 10 }], weak_axis_fb_psi: 1100, compression_edge: "continuously_braced" }).of("D + 0.75L + 0.45W");
    const fc = (600 + 0.75 * 900) / 8.25;
    const star = 1300 * 1.1 * 1.6;
    const fb2 = (((0.45 * 10) / 12) * 96 ** 2) / 8 / ((5.5 * 1.5 ** 2) / 6);
    const fb2Allow = 1100 * 1.6;
    expect(c.fb2).toBeCloseTo(fb2, 6);
    expect(c.interaction).toBeCloseTo((fc / (star * cpBy(fcE1, star))) ** 2 + fb2 / fb2Allow, 9);
  });

  test("needs the weak-axis Fb and one ply", () => {
    const pushed = { ...base, weak_side_load: [{ case: "W" as const, plf: 10 }] };
    expect(messages(pushed)).toContain("weak_axis_fb_psi");
    expect(messages({ ...pushed, plies: 2, weak_axis_fb_psi: 1100 })).toContain("one section");
  });
});

describe("glulam held sideways only at intervals", () => {
  test("CL takes the weak-axis Emin, not the strong-axis one", () => {
    const values = { id: "sample-glulam", family: "glulam", combination: "SAMPLE", species: "SAMPLE", southern_pine: false, fbx_pos_psi: 2400, fvx_psi: 260, fc_psi: 1600, fc_perp_x_psi: 650, ex_psi: 1_800_000, ex_min_psi: 950_000, source: { document: "SAMPLE", edition: "2024", table: "SAMPLE" } } as const;
    const girt: WoodBeamColumnInput = {
      ...base, values, nominal: undefined, thickness_in: 3.125, depth_in: 18, length_in: 240, weak_axis: { unbraced_length_in: 120, ke: 1 },
      compression_edge: { unbraced_length_in: 240 }, side_load: [{ case: "W", plf: 60 }], weak_axis_emin_psi: 830_000,
    };
    const emin = 830_000;
    const c = run(girt).of("D + 0.75L + 0.45W");
    const le = 1.63 * 240 + 3 * 18;
    const fbE = (1.2 * emin) / ((le * 18) / 3.125 ** 2);
    const lower = run({ ...girt, weak_axis_emin_psi: 600_000 }).of("D + 0.75L + 0.45W");
    expect(lower.fb1Allow).toBeLessThan(c.fb1Allow);
    expect(c.stability).toBeCloseTo(c.fc / ((0.822 * emin) / (120 / 3.125) ** 2) + (c.fb1 / fbE) ** 2, 9);
  });
});

describe("bending with net tension, NDS 3.9.1", () => {
  const glulam = { id: "sample-glulam", family: "glulam", combination: "SAMPLE", species: "SAMPLE", southern_pine: false, fbx_pos_psi: 2400, fbx_neg_psi: 2400, fvx_psi: 260, fc_psi: 1600, fc_perp_x_psi: 650, ex_psi: 1_800_000, ex_min_psi: 950_000, source: { document: "SAMPLE", edition: "2024", table: "SAMPLE" } } as const;
  /** 5.125 x 18 glulam, 24 ft long: A 92.25, S 276.75. 0.6D + 0.6W pulls 0.6(12 000 - 60 000) = -28 800 lb. */
  const tie: WoodBeamColumnInput = {
    ...base, values: glulam, nominal: undefined, thickness_in: 5.125, depth_in: 18, length_in: 288, weak_axis: { unbraced_length_in: 96, ke: 1 }, weak_axis_emin_psi: 830_000,
    axial: [{ case: "D", lb: 12_000 }, { case: "W", lb: -60_000 }], side_load: [{ case: "W", plf: 700 }], side_deflection: undefined, ft_psi: 1100, compression_edge: { unbraced_length_in: 288 },
  };
  const pull = 28_800 / 92.25;
  const fb = ((0.6 * 700) / 12) * 288 ** 2 / 8 / 276.75;
  // CV by 5.3.6 with x = 10: (21/24)^0.1 (12/18)^0.1 (5.125/5.125)^0.1.
  const cv = ((21 / 24) * (12 / 18)) ** 0.1;

  test("the tension face takes Fb with the volume factor and no CL (Eq. 3.9-1)", () => {
    const c = run(tie).of("0.6D + 0.6W");
    expect(cv).toBeCloseTo(0.9475, 4);
    expect(c.interaction).toBeCloseTo(pull / (1100 * 1.6) + fb / (2400 * 1.6 * cv), 9);
  });

  test("the compression edge takes Fb with CL and no volume factor (Eq. 3.9-2)", () => {
    const c = run(tie).of("0.6D + 0.6W");
    // le = 1.84 lu, since lu/d is 16; RB² = le·d/b².
    const fbE = (1.2 * 830_000) / ((1.84 * 288 * 18) / 5.125 ** 2);
    const f = fbE / 3840;
    const cl = (1 + f) / 1.9 - Math.sqrt(((1 + f) / 1.9) ** 2 - f / 0.95);
    expect(c.stability).toBeCloseTo((fb - pull) / (3840 * cl), 9);
  });

  test("a pull off the weak axis bends the member too, and counts on both edges", () => {
    const pulled: WoodBeamColumnInput = { ...base, axial: [{ case: "D", lb: 600 }, { case: "W", lb: -2000 }], side_load: [], side_deflection: undefined, ft_psi: 700 };
    const c = run({ ...pulled, eccentricity_in: { strong: 0, weak: 0.5 }, weak_axis_fb_psi: 1100 }).of("0.6D + 0.6W");
    const fb2 = (840 * 0.5) / ((5.5 * 1.5 ** 2) / 6);
    expect(c.interaction).toBeCloseTo(840 / 8.25 / (700 * 1.6) + fb2 / (1100 * 1.6), 9);
    expect(c.stability).toBeCloseTo(fb2 / (1100 * 1.6), 9);
  });

  test("wet service needs the CM on Ft, and uses it", () => {
    const wet: WoodBeamColumnInput = { ...tie, side_load: [], compression_edge: undefined, wet_service: true, cm_fc: 0.73, cm_e: 0.833 };
    expect(messages(wet)).toMatch(/cm_ft: Wet service needs the CM on Ft/);
    expect(run({ ...wet, cm_ft: 0.8 }).check("tension")).toBeCloseTo(pull / (1100 * 1.6 * 0.8), 9);
    expect(messages({ ...tie, cm_ft: 0.8 })).toMatch(/Set wet_service to true/);
    // With no Ft stated there is nothing to adjust, so a wet post that never pulls asks for nothing more.
    expect(status({ ...wet, ft_psi: undefined, axial: [{ case: "D", lb: 12_000 }] })).toBe("passes");
  });

  test("held at 120 °F, Ft drops by 0.9 as E does, and Fc by 0.8 (Table 2.3.3)", () => {
    const hot = run({ ...tie, side_load: [], compression_edge: undefined, sustained_temperature_f: 120 });
    expect(hot.check("tension")).toBeCloseTo(pull / (1100 * 1.6 * 0.9), 9);
    expect(hot.d.factors.ctStrength).toBe(0.8);
  });
});

describe("a section cut by holes, in compression (3.6.3)", () => {
  const short: WoodBeamColumnInput = { ...base, side_load: [], side_deflection: undefined, compression_edge: undefined, length_in: 24 };
  test("the wood left carries the load at Fc*, beside buckling on the whole section", () => {
    const { check } = run({ ...short, net_area_in2: 5, net_section_location: "outside_critical" });
    expect(check("compression_net")).toBeCloseTo(1500 / 5 / (1300 * 1.1), 9);
    expect(check("compression")).toBeCloseTo(run(short).check("compression"), 12);
    expect(check("compression_net")).toBeGreaterThan(check("compression"));
  });
  test("a critical or unlocated cut also reduces the area resisting buckling and combined loads", () => {
    const gross = run({ ...base, net_area_in2: 5, net_section_location: "outside_critical" });
    const cut = run({ ...base, net_area_in2: 5 });
    const located = run({ ...base, net_area_in2: 5, net_section_location: "critical" });
    expect(cut.check("compression")).toBeCloseTo(gross.check("compression") * 8.25 / 5, 9);
    expect(cut.check("compression_net")).toBeCloseTo(gross.check("compression_net"), 9);
    expect(cut.check("combined")).toBeGreaterThan(gross.check("combined"));
    expect(cut.check("combined")).toBeCloseTo(located.check("combined"), 9);
    expect(messages({ ...base, net_section_location: "critical" })).toMatch(/net_area_in2/);
  });
  test("no net area adds no check, and one larger than the section is refused", () => {
    expect(run(short).check("compression_net")).toBeNaN();
    expect(messages({ ...short, net_area_in2: 9 })).toMatch(/more than the whole section, 8\.25/);
  });
});

test("a tension force off the weak axis creates bending as well as tension", () => {
  const input = { ...base, side_load: [], side_deflection: undefined, axial: [{ case: "D" as const, lb: -1200 }], weak_axis_fb_psi: 1000, ft_psi: 1500, compression_edge: "continuously_braced" as const };
  const centered = run({ ...input, eccentricity_in: { strong: 0, weak: 0 } }).of("D");
  const offset = run({ ...input, eccentricity_in: { strong: 0, weak: 0.5 } }).of("D");
  expect(offset.fb2).toBeCloseTo(1200 * 0.5 / (5.5 * 1.5 ** 2 / 6), 6);
  expect(offset.interaction).toBeGreaterThan(centered.interaction);
});
