/**
 * @jest-environment node
 *
 * #1225: ACI 318-19 spread footing, wall footing and tied column checks,
 * through the real calc registry (`runPackCalc`) with the first-party set.
 * Every expected number below is worked by hand in the comment above it,
 * independently of the code (f'c 4000 psi, fy 60 ksi, normal weight unless
 * said otherwise; √4000 = 63.2456 psi).
 */
import { PackSet, installedFirstPartyPacks, runPackCalc } from "@permitzip/bim-pack";
import { RC_COLUMN_CALC, SPREAD_FOOTING_CALC, WALL_FOOTING_CALC, beta1, developmentLength, slabMinSteelRatio } from "../src";

const SET = PackSet.create([...installedFirstPartyPacks()]);

function run(calc: string, inputs: unknown) {
  const r = runPackCalc(SET, { calc, inputs });
  if (!r.ok) throw new Error(r.reason);
  return r.run;
}
const value = (out: { values: readonly { key: string; value: unknown }[] }, key: string) => {
  const v = out.values.find((x) => x.key === key);
  if (!v) throw new Error(`no value ${key}`);
  return v.value as number;
};

/** The garage's F16: 16 x 16 x 3 ft, (16) #8 each way bottom, under a 34 x 34 in. precast column. */
const F16 = {
  mark: "F16",
  width_x_ft: 16,
  width_y_ft: 16,
  thickness_in: 36,
  column_x_in: 34,
  column_y_in: 34,
  dead_kip: 600,
  live_kip: 250,
  allowable_bearing_psf: 4000,
  bars_x: { size: "#8", count: 16 },
};

describe("rc1225 shared ACI pieces", () => {
  it("β1 per Table 22.2.2.4.3 and the slab minimum steel ratio per Table 7.6.1.1 / 8.6.1.1", () => {
    expect(beta1(4000)).toBe(0.85);
    // 0.85 − 0.05 × (6000 − 4000)/1000 = 0.75
    expect(beta1(6000)).toBeCloseTo(0.75, 10);
    expect(beta1(9000)).toBe(0.65);
    expect(slabMinSteelRatio(60_000)).toBeCloseTo(0.0018, 10);
    // Grade 80: max(0.0018 × 60/80 = 0.00135, 0.0014) = 0.0014
    expect(slabMinSteelRatio(80_000)).toBeCloseTo(0.0014, 10);
    expect(slabMinSteelRatio(40_000)).toBe(0.002);
  });

  it("development length, 25.4.2.4 with Ktr = 0", () => {
    // #8, cb = min(3 + 0.5, 12.33/2) = 3.5 → (cb/db) = 3.5 → 2.5 cap; ψs = 1.0 (#7 and larger), ψg = 1.0 (Grade 60)
    // ld = 3/40 × 60000/63.2456 × 1/2.5 × 1.0 = 0.075 × 948.68 × 0.4 = 28.46 in.
    expect(developmentLength("#8", 60_000, 4000, 1, 3.5, 12.333).ld).toBeCloseTo(28.46, 2);
    // #6: ψs = 0.8: 0.075 × 948.68 × 0.8/2.5 × 0.75 = 17.08 in.
    expect(developmentLength("#6", 60_000, 4000, 1, 3.375, 10).ld).toBeCloseTo(17.08, 2);
    // Short bars never go under 12 in.
    expect(developmentLength("#3", 60_000, 8000, 1, 3, 12).ld).toBe(12);
  });
});

describe("rc1225 struct.spread_footing (the garage's F16)", () => {
  it("is a pure calc in the struct domain, listed with a JSON schema", () => {
    expect(SPREAD_FOOTING_CALC.info).toMatchObject({ id: "struct.spread_footing", domain: "struct", codeFamily: null, needsModel: false, version: "1.0.0" });
    expect(SPREAD_FOOTING_CALC.info.inputSchema).toMatchObject({ type: "object" });
  });

  it("matches the hand calculation for F16 under D = 600 kip, L = 250 kip", () => {
    const out = run("struct.spread_footing", F16);
    // Bearing: self-weight 16 × 16 × 3 × 0.150 = 115.2 kip; (600 + 250 + 115.2)/256 ft² = 3.7703 ksf = 3,770 psf ≤ 4,000.
    expect(value(out, "self_weight")).toBeCloseTo(115.2, 2);
    expect(value(out, "bearing_pressure")).toBe(3770);
    expect(value(out, "utilisation_bearing")).toBeCloseTo(0.943, 3);
    // Pu = max(1.4 × 600 = 840, 1.2 × 600 + 1.6 × 250 = 1,120) = 1,120 kip; qu = 1,120/256 = 4.375 ksf.
    expect(value(out, "pu")).toBe(1120);
    expect(value(out, "qu")).toBe(4375);
    // d: lower x layer 36 − 3 − 0.5 = 32.5 in.; upper y layer 36 − 3 − 1.0 − 0.5 = 31.5 in.; average 32.0 in.
    expect(value(out, "d_x")).toBe(32.5);
    expect(value(out, "d_y")).toBe(31.5);
    // Two-way: b1 = b2 = 34 + 32 = 66 in., bo = 264 in.; Vu = 4.375 × (256 − 5.5²) = 4.375 × 225.75 = 987.7 kip.
    // vc = least of 4, 2 + 4/1 = 6, 2 + 40 × 32/264 = 6.85 → 4√f'c = 252.98 psi; φVc = 0.75 × 252.98 × 264 × 32 = 1,602.9 kip.
    expect(value(out, "bo")).toBe(264);
    expect(value(out, "vu_two_way")).toBeCloseTo(987.7, 1);
    expect(value(out, "phi_vc_two_way")).toBeCloseTo(1602.9, 1);
    expect(value(out, "utilisation_two_way_shear")).toBeCloseTo(0.616, 3);
    // One-way, y bars (d = 31.5): cantilever (192 − 34)/2 = 79 in.; section 79 − 31.5 = 47.5 in. from the edge.
    // Vu = 30.382 psi × 192 × 47.5 = 277.1 kip. ρw = 12.64/(192 × 31.5) = 0.0020899, ∛ = 0.12786;
    // Vc = 8 × 0.12786 × 63.2456 × 192 × 31.5 = 391.3 kip; φVc = 293.4 kip.
    expect(value(out, "vu_one_way_y")).toBeCloseTo(277.1, 1);
    expect(value(out, "phi_vc_one_way_y")).toBeCloseTo(293.4, 1);
    expect(value(out, "utilisation_one_way_shear_y")).toBeCloseTo(0.944, 3);
    // x bars (d = 32.5): 46.5 in. → Vu = 271.3 kip; ρw = 0.0020256, ∛ = 0.12654 → φVc = 299.6 kip.
    expect(value(out, "vu_one_way_x")).toBeCloseTo(271.3, 1);
    expect(value(out, "phi_vc_one_way_x")).toBeCloseTo(299.6, 1);
    // Flexure at the column face: Mu = 4.375 ksf × 16 ft × (79/12 ft)²/2 = 1,516.9 kip·ft.
    expect(value(out, "mu_y")).toBeCloseTo(1516.9, 1);
    // y bars: Rn = 18,202,917/(0.9 × 192 × 31.5²) = 106.16 psi; ρ = (3400/60000)(1 − √(1 − 2 × 106.16/3400)) = 0.0017979;
    // As = 0.0017979 × 192 × 31.5 = 10.87 in². x bars at d = 32.5: 10.53 in².
    expect(value(out, "as_required_y")).toBeCloseTo(10.87, 2);
    expect(value(out, "as_required_x")).toBeCloseTo(10.53, 2);
    // Minimum 0.0018 × 192 × 36 = 12.44 in² governs over strength; 16 #8 = 12.64 in² → 12.44/12.64 = 0.984.
    expect(value(out, "as_min_y")).toBeCloseTo(12.44, 2);
    expect(value(out, "as_provided_y")).toBeCloseTo(12.64, 2);
    expect(value(out, "utilisation_steel_y")).toBeCloseTo(0.984, 3);
    // φMn (y): a = 12.64 × 60/(0.85 × 4 × 192) = 1.1618 in.; 0.9 × 12.64 × 60 × (31.5 − 0.581)/12 = 1,758.7 kip·ft.
    expect(value(out, "phi_mn_y")).toBeCloseTo(1758.7, 1);
    // Spacing (192 − 6 − 1)/15 = 12.33 in. ≤ 18; ld 28.5 in. ≤ 79 − 3 = 76 in.
    expect(value(out, "spacing_y")).toBeCloseTo(12.33, 2);
    expect(value(out, "ld_y")).toBeCloseTo(28.5, 1);
    expect(value(out, "ld_available_y")).toBe(76);
    // Bearing on the footing: √(A2/A1) capped at 2; 0.65 × 0.85 × 4 × 1,156 × 2 = 5,109.5 kip.
    expect(value(out, "phi_bn")).toBeCloseTo(5109.5, 1);
    // Minimum steel governs (0.984, x first of the two equal directions); one-way shear in y is next (0.944, from the
    // 318-19 ρw-based Vc: 2√f'c·bw·d would have given 573.8 kip, so the older expression overstates it by 96%).
    expect(out.values.find((v) => v.key === "governing")?.value).toBe("Bottom steel, x direction");
    expect(value(out, "max_utilisation")).toBeCloseTo(0.984, 3);
    expect(out.values.find((v) => v.key === "passes")?.value).toBe(true);
  });

  it("cites ACI 318-19 clauses, says a licensed engineer must review it, and names what it leaves out", () => {
    const out = run("struct.spread_footing", F16);
    const clauses = out.citations.filter((c) => c.code === "ACI 318").map((c) => c.clause);
    for (const c of ["22.6.5.2", "22.5.5.1", "13.2.7.1", "8.6.1.1", "25.4.2.4", "22.8.3.2", "13.2.6.2"]) expect(clauses).toContain(c);
    expect(out.citations.every((c) => c.text.length < 200)).toBe(true);
    expect(out.issues.some((i) => i.severity === "info" && /licensed engineer/.test(i.message))).toBe(true);
    expect(out.issues.some((i) => /Not checked: moment or eccentric load/.test(i.message))).toBe(true);
    expect(out.issues.filter((i) => i.severity === "error")).toEqual([]);
    expect(out.steps.map((s) => s.label)).toEqual(expect.arrayContaining(["Service soil pressure", "Factored load", "Two-way shear", "Flexure, x", "Column bearing"]));
  });

  it("fails in words when the soil can't carry it, and when the steel is short", () => {
    const out = run("struct.spread_footing", { ...F16, allowable_bearing_psf: 3000, bars_x: { size: "#7", count: 16 } });
    const errors = out.issues.filter((i) => i.severity === "error").map((i) => i.message);
    // 3,770 psf over 3,000 psf.
    expect(errors.some((m) => /F16: Soil bearing \(service\) fails, q 3,770 psf vs 3,000 psf allowable \(126%\)/.test(m))).toBe(true);
    // 16 #7 = 9.60 in² < 12.44 in² minimum.
    expect(errors.some((m) => /Bottom steel, x direction fails/.test(m))).toBe(true);
    expect(out.values.find((v) => v.key === "passes")?.value).toBe(false);
  });

  it("adds soil overburden, takes a factored load as given, and applies the size effect when asked", () => {
    // 2 ft of 120 pcf soil: (256 − 34²/144) × 2 × 0.120 = (256 − 8.028) × 0.24 = 59.51 kip.
    const soil = run("struct.spread_footing", { ...F16, soil_depth_ft: 2 });
    expect(value(soil, "soil_weight")).toBeCloseTo(59.51, 2);
    const given = run("struct.spread_footing", { ...F16, pu_kip: 1000 });
    expect(value(given, "pu")).toBe(1000);
    // λs = √(2/(1 + 32/10)) = 0.69007: two-way φVc = 1,602.9 × 0.69007 = 1,106.1 kip.
    const sized = run("struct.spread_footing", { ...F16, size_effect: true });
    expect(value(sized, "phi_vc_two_way")).toBeCloseTo(1106.1, 1);
  });

  it("a steel column on a base plate moves the critical sections halfway to the plate edge (13.2.7.1(c))", () => {
    // W10 column 10 x 10 in. on a 16 x 16 in. plate: moment section at (10 + 16)/2 = 13 in.; cantilever (72 − 13)/2 = 29.5 in.
    const out = run("struct.spread_footing", { width_x_ft: 6, width_y_ft: 6, thickness_in: 20, column_x_in: 10, column_y_in: 10, column_type: "steel_base_plate", base_plate_x_in: 16, base_plate_y_in: 16, dead_kip: 20, live_kip: 15, allowable_bearing_psf: 2500, bars_x: { size: "#5", count: 7 } });
    // qu = (1.2 × 20 + 1.6 × 15)/36 ft² = 48/36 = 1.3333 ksf; Mu = 1.3333 × 6 × (29.5/12)²/2 = 24.17 kip·ft.
    expect(value(out, "mu_x")).toBeCloseTo(24.2, 1);
    // Bearing area is the plate: 0.65 × 0.85 × 4 × 256 × 2 = 1,131.5 kip.
    expect(value(out, "phi_bn")).toBeCloseTo(1131.5, 1);
  });

  it("asks for the central band in a rectangular footing (13.3.3.3)", () => {
    // 8 x 12 ft: β = 1.5, γs = 2/2.5 = 0.8; 12 short-direction (x) bars → at least 10 in the 8 ft band.
    const out = run("struct.spread_footing", { width_x_ft: 8, width_y_ft: 12, thickness_in: 24, column_x_in: 18, column_y_in: 18, dead_kip: 150, live_kip: 60, allowable_bearing_psf: 3000, bars_x: { size: "#6", count: 12 }, bars_y: { size: "#6", count: 9 } });
    expect(out.issues.some((i) => /place at least 10 of the 12 short-direction \(x\) bars inside the central band/.test(i.message))).toBe(true);
  });

  it("refuses an impossible footing in words", () => {
    const r = runPackCalc(SET, { calc: "struct.spread_footing", inputs: { ...F16, column_x_in: 200 } });
    expect(r.ok).toBe(false);
    const s = runPackCalc(SET, { calc: "struct.spread_footing", inputs: { ...F16, column_type: "steel_base_plate" } });
    expect(!s.ok && s.reason).toMatch(/base_plate_x_in/);
  });
});

describe("rc1225 struct.wall_footing", () => {
  const WF = { mark: "WF4", width_ft: 6, thickness_in: 24, wall_thickness_in: 10, dead_klf: 10, live_klf: 4, allowable_bearing_psf: 3000, transverse_bars: { size: "#6", spacing_in: 10 }, longitudinal_bars: { size: "#6", count: 8 } };

  it("is listed with its version", () => {
    expect(WALL_FOOTING_CALC.info).toMatchObject({ id: "struct.wall_footing", domain: "struct", needsModel: false, version: "1.0.0" });
  });

  it("matches the hand calculation per foot of a 6 ft x 24 in. footing under a 10 in. precast wall", () => {
    const out = run("struct.wall_footing", WF);
    // Self-weight 6 × 2 × 0.150 = 1.8 klf; q = (10 + 4 + 1.8)/6 = 2.633 ksf ≤ 3.
    expect(value(out, "bearing_pressure")).toBe(2633);
    // wu = max(14, 12 + 6.4 = 18.4) = 18.4 klf; qu = 3.0667 ksf.
    expect(value(out, "pu")).toBe(18.4);
    expect(value(out, "qu")).toBe(3067);
    // d = 24 − 3 − 0.375 = 20.625 in.; shear at (72 − 10)/2 − 20.625 = 10.375 in.: Vu = 21.296 × 12 × 10.375 = 2.65 kip/ft.
    expect(value(out, "d")).toBe(20.63);
    expect(value(out, "vu")).toBeCloseTo(2.65, 2);
    // ρw = 0.528/(12 × 20.625) = 0.0021333, ∛ = 0.12874; φVc = 0.75 × 8 × 0.12874 × 63.2456 × 247.5 = 12.09 kip/ft.
    expect(value(out, "phi_vc")).toBeCloseTo(12.09, 2);
    // Mu = 21.296 psi × 12 × 31²/2 = 122,794 lb·in = 10.23 kip·ft/ft.
    expect(value(out, "mu")).toBeCloseTo(10.23, 2);
    // As for strength 0.111 in²/ft; minimum 0.0018 × 12 × 24 = 0.518 governs; #6 at 10 in. = 0.528 in²/ft.
    expect(value(out, "as_required")).toBeCloseTo(0.111, 3);
    expect(value(out, "as_min")).toBeCloseTo(0.518, 3);
    expect(value(out, "as_provided")).toBeCloseTo(0.528, 3);
    // φMn = 0.9 × 0.528 × 60 × (20.625 − 0.776/2)/12 = 48.08 kip·ft/ft.
    expect(value(out, "phi_mn")).toBeCloseTo(48.08, 2);
    // #6: ld = 17.1 in. ≤ 31 − 3 = 28 in.
    expect(value(out, "ld")).toBeCloseTo(17.1, 1);
    // Longitudinal 8 #6 = 3.52 in² ≥ 0.0018 × 72 × 24 = 3.11 in².
    expect(value(out, "as_longitudinal_min")).toBeCloseTo(3.11, 2);
    expect(out.values.find((v) => v.key === "passes")?.value).toBe(true);
  });

  it("#5 at 12 in. is under the 7.6.1.1 minimum", () => {
    const out = run("struct.wall_footing", { ...WF, transverse_bars: { size: "#5", spacing_in: 12 } });
    // 0.31 in²/ft < 0.518 in²/ft.
    expect(out.issues.some((i) => i.severity === "error" && /Transverse bottom steel fails/.test(i.message))).toBe(true);
  });

  it("a masonry wall moves the moment section halfway to the centre", () => {
    const out = run("struct.wall_footing", { ...WF, wall_type: "masonry" });
    // Cantilever (72 − 5)/2 = 33.5 in.: Mu = 21.296 × 12 × 33.5²/2 = 143,393 lb·in = 11.95 kip·ft/ft.
    expect(value(out, "mu")).toBeCloseTo(11.95, 2);
  });
});

describe("rc1225 struct.rc_column", () => {
  // 16 x 16 in., 8 #9 (3 per face), #3 ties, 1.5 in. cover: d' = 1.5 + 0.375 + 0.564 = 2.439 in.; Ast = 8.0 in².
  const C16 = { b_in: 16, h_in: 16, bar_size: "#9", bars_per_b_face: 3, bars_per_h_face: 3 };

  it("is listed with its version", () => {
    expect(RC_COLUMN_CALC.info).toMatchObject({ id: "struct.rc_column", domain: "struct", needsModel: false, version: "1.0.0" });
  });

  it("caps axial load at φPn,max (22.4.2)", () => {
    // Po = 0.85 × 4 × (256 − 8) + 60 × 8 = 843.2 + 480 = 1,323.2 kip; φPn,max = 0.65 × 0.80 × 1,323.2 = 688.1 kip.
    const out = run("struct.rc_column", { ...C16, pu_kip: 600 });
    expect(value(out, "po")).toBe(1323.2);
    expect(value(out, "phi_pn_max")).toBe(688.1);
    // 600/688.06 = 0.872
    expect(value(out, "utilisation")).toBeCloseTo(0.872, 3);
  });

  it("finds the balanced point by strain compatibility (22.2)", () => {
    // Balanced: c = 0.003 × 13.561/(0.003 + 0.0020690) = 8.026 in.; a = 6.822 in.
    // Top 3 #9: ε = 0.003 × (8.026 − 2.439)/8.026 = 0.00209 > εy → 60 − 3.4 (displaced concrete) = 56.6 ksi → 169.8 kip.
    // Middle 2 #9 at 8.0 in.: ε ≈ 9.6e-6 → 0.28 ksi → 0.56 kip. Bottom 3 #9: −60 ksi → −180 kip.
    // Cc = 0.85 × 4 × 6.822 × 16 = 371.1 kip. Pn = 371.1 + 169.8 + 0.56 − 180 = 361.5 kip.
    // Mn = 371.1 × (8 − 3.411) + 169.8 × 5.561 + 180 × 5.561 = 3,648.3 kip·in = 304.0 kip·ft; φ = 0.65.
    // So e = 3,648.3/361.5 = 10.09 in., and at that eccentricity φPn = 0.65 × 361.5 = 235.0 kip.
    const e = 3648.28 / 361.47;
    const out = run("struct.rc_column", { ...C16, pu_kip: 200, mu_kip_ft: (200 * e) / 12 });
    expect(value(out, "neutral_axis")).toBeCloseTo(8.03, 2);
    expect(value(out, "phi")).toBeCloseTo(0.65, 3);
    expect(value(out, "phi_pn")).toBeCloseTo(235.0, 1);
    // 200/235.0 = 0.851
    expect(value(out, "utilisation")).toBeCloseTo(0.851, 3);
    const curve = (out.detail as { major: { curve: { label: string; pn: number; mn: number }[] } }).major.curve;
    expect(curve.find((p) => p.label.startsWith("Balanced"))).toMatchObject({ pn: 361.5, mn: 304 });
  });

  it("biaxial bending by Bresler is never stronger than either axis alone", () => {
    const one = run("struct.rc_column", { ...C16, pu_kip: 200, mu_kip_ft: 60 });
    const two = run("struct.rc_column", { ...C16, pu_kip: 200, mu_kip_ft: 60, mu_minor_kip_ft: 60 });
    expect(value(two, "phi_pn")).toBeLessThan(value(one, "phi_pn"));
    expect(two.citations.some((c) => /Bresler/.test(c.text))).toBe(true);
  });

  it("flags a slender column and the 1% steel minimum, and factors service loads", () => {
    // 20 ft braced, k = 1, M1/M2 = −1: kℓu/r = 240/(0.3 × 16) = 50 > 22.
    const out = run("struct.rc_column", { ...C16, bars_per_b_face: 2, bars_per_h_face: 2, bar_size: "#5", dead_kip: 100, live_kip: 50, unsupported_length_ft: 20 });
    expect(value(out, "klu_r")).toBe(50);
    expect(value(out, "pu")).toBe(200);
    const errors = out.issues.filter((i) => i.severity === "error").map((i) => i.message);
    expect(errors.some((m) => /slender/.test(m))).toBe(true);
    // 4 #5 = 1.24 in² = 0.48% < 1%.
    expect(errors.some((m) => /Steel ratio at least 1% fails/.test(m))).toBe(true);
  });

  it("the garage's 34 x 34 in. precast column passes its example", () => {
    const out = run("struct.rc_column", RC_COLUMN_CALC.info.example);
    expect(out.values.find((v) => v.key === "passes")?.value).toBe(true);
    // 34 × 34, f'c 6000, 12 #9: Po = 0.85 × 6 × (1,156 − 12) + 60 × 12 = 5,834.4 + 720 = 6,554.4 kip; φPn,max = 3,408.3 kip.
    expect(value(out, "phi_pn_max")).toBe(3408.3);
  });
});
