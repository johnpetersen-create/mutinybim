/**
 * @jest-environment node
 *
 * Lateral calcs (#2318) through the real registry (`runPackCalc`) with the
 * first-party set in force, and their live blocks on calculation sheets:
 *   - struct.asce7_wind_mwfrs_directional (ASCE 7-22 Ch. 26 & Ch. 27)
 *   - struct.diaphragm_shear
 *   - struct.shear_wall_unit_shear
 *
 * Every case is worked by hand in its comment; inputs are synthetic. Every code
 * or site coefficient carries its source; missing optional capacities or loads
 * return null with a "Not checked" warning, never a silent zero.
 */
import { evaluateCalcSheet, renderCalcSheet } from "@permitzip/bim-kernel/calc-sheets";
import { PackSet, installedFirstPartyPacks, runPackCalc } from "@permitzip/bim-pack";
import {
  ASCE7_22_WIND_EQ,
  DIAPHRAGM_SHEAR_CALC,
  DIAPHRAGM_SHEAR_INPUTS_NOTE,
  DIAPHRAGM_SHEAR_REFERENCES,
  SHEAR_WALL_INPUTS_NOTE,
  SHEAR_WALL_UNIT_SHEAR_CALC,
  SHEAR_WALL_UNIT_SHEAR_REFERENCES,
  WIND_MWFRS_CALC,
  WIND_MWFRS_INPUTS_NOTE,
  WIND_MWFRS_REFERENCES,
  diaphragmShearSheetSpec,
  shearWallUnitShearSheetSpec,
  windMwfrsSheetSpec,
} from "../src";

const SET = PackSet.create([...installedFirstPartyPacks()]);
const SRC = "synthetic test value";
const s = (value: number) => ({ value, source: SRC });

type Run = Extract<ReturnType<typeof runPackCalc>, { ok: true }>["run"];
function run(calc: string, inputs: unknown): Run {
  const r = runPackCalc(SET, { calc, inputs });
  if (!r.ok) throw new Error(r.reason);
  return r.run;
}
function refused(calc: string, inputs: unknown): string {
  const r = runPackCalc(SET, { calc, inputs });
  if (r.ok) throw new Error(`${calc} ran on inputs it should refuse`);
  return r.reason;
}
const val = (r: Run, key: string) => r.values.find((v) => v.key === key)?.value;
const unitOf = (r: Run, key: string) => r.values.find((v) => v.key === key)?.unit;

describe("struct.asce7_wind_mwfrs_directional (ASCE 7-22 Ch. 27)", () => {
  const BASE = {
    v_mph: s(115),
    kd: s(0.85),
    kzt: s(1.0),
    ke: s(1.0),
    kh: s(0.7),
    g: s(0.85),
    gcpi: s(0.18),
    surfaces: [
      { name: "Windward wall", kind: "windward_wall", z_ft: 30, kz: s(0.7), cp: s(0.8) },
      { name: "Leeward wall", kind: "leeward_wall", cp: s(-0.5) },
      { name: "Side wall", kind: "side_wall", cp: s(-0.7) },
      { name: "Roof", kind: "roof", cp: s(-0.9) },
    ],
  };

  it("computes qh, qz, both ±GCpi cases, and governing envelope: hand check", () => {
    // qh = 0.00256 × 0.70 × 1.0 × 1.0 × 115² = 23.6992 psf (23.70 psf)
    // Kd·qh·|GCpi| = 0.85 × 23.6992 × 0.18 = 3.62598 psf (3.63 psf)
    // Windward wall: 0.85 × 23.6992 × 0.85 × 0.8 = 13.69814 → +10.07 psf (+GCpi), +17.32 psf (-GCpi)
    // Leeward wall: -8.56134 → -12.19 psf (+GCpi), -4.94 psf (-GCpi)
    // Side wall: -11.98587 → -15.61 psf (+GCpi), -8.36 psf (-GCpi)
    // Roof: -15.41040 → -19.04 psf (+GCpi, governs overall), -11.78 psf (-GCpi)
    const r = run("struct.asce7_wind_mwfrs_directional", BASE);
    expect([val(r, "qh"), unitOf(r, "qh")]).toEqual([23.7, "psf"]);
    expect(val(r, "internal_pressure")).toBe(3.63);
    expect(val(r, "surface_1_p_pos_gcpi")).toBe(10.07);
    expect(val(r, "surface_1_p_neg_gcpi")).toBe(17.32);
    expect(val(r, "surface_1_p_governing")).toBe(17.32);
    expect(val(r, "surface_2_p_pos_gcpi")).toBe(-12.19);
    expect(val(r, "surface_2_p_neg_gcpi")).toBe(-4.94);
    expect(val(r, "surface_3_p_pos_gcpi")).toBe(-15.61);
    expect(val(r, "surface_4_p_pos_gcpi")).toBe(-19.04);
    expect(val(r, "surface_4_p_neg_gcpi")).toBe(-11.78);
    expect(val(r, "max_positive_pressure")).toBe(17.32);
    expect(val(r, "max_suction_pressure")).toBe(-19.04);
    expect(val(r, "governing_pressure")).toBe(-19.04);
    expect(val(r, "governing_surface")).toBe("Roof (+GCpi)");
    // Exact ASCE 7-22 equation citations
    expect(ASCE7_22_WIND_EQ).toEqual({ velocityPressure: "26.10-1", designPressure: "27.3-1" });
    expect(r.values.find((v) => v.key === "qh")?.cite[0]?.text).toContain("ASCE 7-22 §26.10.2, Eq. 26.10-1");
    expect(r.values.find((v) => v.key === "surface_1_p_pos_gcpi")?.cite[0]?.text).toContain("ASCE 7-22 §27.3.1, Eq. 27.3-1");
    // Input sources echoed back
    expect(r.citations.some((c) => c.detail === "V = 115" && c.clause === SRC)).toBe(true);
    expect(r.citations.some((c) => c.detail === "Cp (Roof) = -0.9" && c.clause === SRC)).toBe(true);
    expect(r.issues.some((i) => i.severity === "info" && i.message === WIND_MWFRS_INPUTS_NOTE)).toBe(true);
    expect(r.issues.filter((i) => i.severity === "warning")).toEqual([]);
  });

  it("applies Kd once to both pressure terms, never to qh or qz, and keeps one-sided envelopes directional", () => {
    const calc = "struct.asce7_wind_mwfrs_directional";
    const inward = run(calc, { ...BASE, kd: s(1), surfaces: BASE.surfaces.slice(0, 1) });
    expect(val(inward, "qh")).toBe(23.7);
    expect(val(inward, "surface_1_q")).toBe(23.7);
    expect(val(inward, "internal_pressure")).toBe(4.27);
    expect(val(inward, "max_positive_pressure")).toBe(20.38);
    expect(val(inward, "max_suction_pressure")).toBe(0);
    const roof = run(calc, { ...BASE, surfaces: BASE.surfaces.slice(-1) });
    expect(val(roof, "max_positive_pressure")).toBe(0);
    expect(val(roof, "max_suction_pressure")).toBe(-19.04);
  });

  it("uses conservative Ke = 1.0 with a Not checked warning when Ke is omitted", () => {
    const { ke: _drop, ...noKe } = BASE;
    const r = run("struct.asce7_wind_mwfrs_directional", noKe);
    expect(val(r, "qh")).toBe(23.7);
    expect(r.issues.some((i) => i.severity === "warning" && i.message.startsWith("Not checked: Ground elevation factor Ke"))).toBe(true);
  });

  it("evaluates stepped windward wall elevations with distinct Kz and Kzt/Ke adjustments", () => {
    const r = run("struct.asce7_wind_mwfrs_directional", {
      v_mph: s(130),
      kd: s(0.85),
      kzt: s(1.25),
      ke: s(0.9),
      kh: s(1.13),
      g: s(0.85),
      gcpi: s(0.18),
      surfaces: [
        { name: "Windward 0-15 ft", kind: "windward_wall", z_ft: 15, kz: s(0.85), cp: s(0.8) },
        { name: "Windward 60 ft", kind: "windward_wall", z_ft: 60, kz: s(1.13), cp: s(0.8) },
      ],
    });
    expect(val(r, "qh")).toBe(55);
    expect(val(r, "surface_1_q")).toBe(41.37);
    expect(val(r, "surface_1_p_neg_gcpi")).toBe(32.33);
    expect(val(r, "surface_2_q")).toBe(55);
    expect(val(r, "surface_2_p_neg_gcpi")).toBe(40.2);
  });

  it("refuses missing sources, invalid/negative/NaN inputs, missing windward kz, extra leeward kz, and duplicate names", () => {
    expect(refused("struct.asce7_wind_mwfrs_directional", { ...BASE, v_mph: 115 })).toContain("v_mph");
    expect(refused("struct.asce7_wind_mwfrs_directional", { ...BASE, v_mph: s(0) })).toContain("v_mph");
    expect(refused("struct.asce7_wind_mwfrs_directional", { ...BASE, v_mph: s(-100) })).toContain("v_mph");
    expect(refused("struct.asce7_wind_mwfrs_directional", { ...BASE, v_mph: s(Number.NaN) })).toContain("v_mph");
    expect(refused("struct.asce7_wind_mwfrs_directional", { ...BASE, kd: { value: 0.85, source: "" } })).toContain("Say where this value came from");
    expect(refused("struct.asce7_wind_mwfrs_directional", { ...BASE, surfaces: [] })).toContain("at least one");
    expect(refused("struct.asce7_wind_mwfrs_directional", { ...BASE, surfaces: [{ name: "W1", kind: "windward_wall", cp: s(0.8) }] })).toContain("needs kz");
    expect(refused("struct.asce7_wind_mwfrs_directional", { ...BASE, surfaces: [{ name: "L1", kind: "leeward_wall", kz: s(0.7), cp: s(-0.5) }] })).toContain("omit kz");
    expect(
      refused("struct.asce7_wind_mwfrs_directional", {
        ...BASE,
        surfaces: [
          { name: "Roof", kind: "roof", cp: s(-0.9) },
          { name: "roof", kind: "roof", cp: s(-0.5) },
        ],
      }),
    ).toContain("Duplicate surface name");
  });

  it("has pinned hand-worked reference cases and renders cleanly as a live calc sheet block", () => {
    expect(WIND_MWFRS_CALC.references).toEqual(WIND_MWFRS_REFERENCES);
    for (const c of WIND_MWFRS_REFERENCES) {
      expect(c.version).toBe(WIND_MWFRS_CALC.info.version);
      expect(c.source.kind).toBe("hand");
    }
    const spec = windMwfrsSheetSpec({
      options: {
        mark: "30 ft building",
        v_mph: 115, v_mph_source: SRC,
        kd: 0.85, kd_source: SRC,
        kzt: 1.0, kzt_source: SRC,
        ke: 1.0, ke_source: SRC,
        kh: 0.7, kh_source: SRC,
        g: 0.85, g_source: SRC,
        gcpi: 0.18, gcpi_source: SRC,
        surfaces: JSON.stringify(BASE.surfaces),
      },
    });
    if ("refused" in spec) throw new Error(spec.refused);
    const ev = evaluateCalcSheet({ elements: {} }, spec, { tables: { table: () => null }, limits: {} });
    if ("refused" in ev) throw new Error(ev.refused);
    expect(ev.values.qh).toBeCloseTo(23.6992, 4);
    const rendered = renderCalcSheet(spec, ev).text;
    expect(rendered).toContain("23.699");
    expect(rendered).toContain("-19.04 (+GCpi)");
    expect(rendered).toContain("17.32 (-GCpi)");
    // No input or step label contains a literal pipe separator that would split table columns.
    for (const line of rendered.split("\n")) {
      if (line.startsWith("Internal pressure")) expect(line.split(" | ")).toHaveLength(4);
    }
    // Indexed surface_1..N options produce the same result, and mixing surfaces + surface_1 is refused
    const indexedSpec = windMwfrsSheetSpec({
      options: {
        v_mph: 115, v_mph_source: SRC,
        kd: 0.85, kd_source: SRC,
        kzt: 1.0, kzt_source: SRC,
        ke: 1.0, ke_source: SRC,
        kh: 0.7, kh_source: SRC,
        g: 0.85, g_source: SRC,
        gcpi: 0.18, gcpi_source: SRC,
        ...Object.fromEntries(BASE.surfaces.map((surf, idx) => [`surface_${idx + 1}`, JSON.stringify(surf)])),
      },
    });
    if ("refused" in indexedSpec) throw new Error(indexedSpec.refused);
    expect(indexedSpec.sections?.[0]?.rows).toEqual(spec.sections?.[0]?.rows);
    expect(windMwfrsSheetSpec({ options: { surface_1: "{}", surface_3: "{}" } })).toEqual({ refused: expect.stringContaining("Missing surface_2") });
    expect(windMwfrsSheetSpec({ options: { v_mph: 115, v_mph_source: SRC, surfaces: "[]", surface_1: "{}" } })).toEqual({ refused: expect.stringContaining("not both") });
    // Unknown option and invalid JSON refused
    expect(windMwfrsSheetSpec({ options: { bogus: 1 } })).toEqual({ refused: expect.stringContaining("doesn't take bogus") });
    expect(windMwfrsSheetSpec({ options: { v_mph: 115, v_mph_source: SRC, surfaces: "{bad" } })).toEqual({ refused: expect.stringContaining("valid JSON array") });
  });
});

describe("struct.diaphragm_shear", () => {
  it("includes both cantilevers in the load without counting them in the support spacing", () => {
    const geometry = { span_ft: 40, depth_ft: 20, left_overhang_ft: 10, right_overhang_ft: 10 };
    for (const load of [{ w_plf: 400 }, { f_kip: 24 }]) {
      const r = run("struct.diaphragm_shear", { ...geometry, ...load });
      expect(val(r, "reaction_left")).toBe(12);
      expect(val(r, "reaction_right")).toBe(12);
      expect(val(r, "unit_shear")).toBe(400);
      expect(val(r, "left_moment")).toBe(-20);
      expect(val(r, "right_moment")).toBe(-20);
      expect(val(r, "span_peak")).toBe(60);
      expect(val(r, "chord_force")).toBe(3);
    }
  });

  it("cites the governing section cut for shear utilization when the roof projects past the supports", () => {
    const basic = { span_ft: 40, depth_ft: 20, w_plf: 400 };
    const projected = { ...basic, left_overhang_ft: 10, right_overhang_ft: 10 };
    const calc = "struct.diaphragm_shear";
    const result = run(calc, { ...projected, v_cap_plf: s(500) });
    // The 12 kip reaction includes 4 kip from the projection. The cut carries 8 kip.
    expect(val(result, "end_reaction")).toBe(12);
    expect(val(result, "unit_shear")).toBe(400);
    expect(val(result, "shear_utilization")).toBe(0.8);
    const citations = (r: Run) => r.values.find((v) => v.key === "shear_utilization")?.cite;
    expect(citations(result)?.[0]?.clause).toBe("loaded projections");
    expect(citations(result)?.[1]?.clause).toBe(SRC);
    expect(citations(run(calc, projected))?.[0]?.clause).toBe("loaded projections");
    expect(citations(run(calc, { ...basic, v_cap_plf: s(500) }))?.[0]?.clause).toBe("unit shear");
  });

  it.each([[10, 10], [15, 0], [0, 15], [60, 0], [0, 60]])("reconciles the live sheet for projections %i and %i ft", (a, b) => {
    const options = { span_ft: 40, depth_ft: 20, left_overhang_ft: a, right_overhang_ft: b, w_plf: 400 };
    const r = run("struct.diaphragm_shear", options);
    const spec = diaphragmShearSheetSpec({ options });
    if ("refused" in spec) throw new Error(spec.refused);
    const ev = evaluateCalcSheet({ elements: {} }, spec, { tables: { table: () => null }, limits: {} });
    if ("refused" in ev) throw new Error(ev.refused);
    expect(ev.values.unit_shear).toBeCloseTo(Number(val(r, "unit_shear")), 2);
    expect(ev.values.moment).toBeCloseTo(Number(val(r, "max_moment")), 3);
    expect((ev.values.ra ?? 0) + (ev.values.rb ?? 0)).toBeCloseTo((40 + a + b) * 0.4);
    if (Math.max(a, b) === 60) {
      expect(ev.values.moment).toBeCloseTo(720);
      expect(ev.values.unit_shear).toBeCloseTo(1300);
      expect(r.issues.some((issue) => issue.message.includes("reverses"))).toBe(true);
    }
  });

  it("computes R, v, M, T, aspect ratio and utilization from distributed load w_plf: hand check", () => {
    // w = 400 plf, L = 60 ft, B = 30 ft, v_cap = 500 plf, chord_cap = 10 kip
    // F = 24 kip, R = 12 kip, v = 400 plf, M = 180 kip·ft, T = 6 kip, L/B = 2, v/v_cap = 0.8, T/T_cap = 0.6
    const r = run("struct.diaphragm_shear", { w_plf: 400, span_ft: 60, depth_ft: 30, v_cap_plf: s(500), chord_cap_kip: s(10), load_basis: "ASD" });
    expect([val(r, "total_force"), unitOf(r, "total_force")]).toEqual([24, "kip"]);
    expect([val(r, "end_reaction"), unitOf(r, "end_reaction")]).toEqual([12, "kip"]);
    expect([val(r, "unit_shear"), unitOf(r, "unit_shear")]).toEqual([400, "plf"]);
    expect([val(r, "max_moment"), unitOf(r, "max_moment")]).toEqual([180, "kip.ft"]);
    expect([val(r, "chord_force"), unitOf(r, "chord_force")]).toEqual([6, "kip"]);
    expect(val(r, "aspect_ratio")).toBe(2);
    expect(val(r, "shear_utilization")).toBe(0.8);
    expect(val(r, "chord_utilization")).toBe(0.6);
    expect(r.citations.some((c) => c.detail === "v_cap = 500" && c.clause === SRC)).toBe(true);
    expect(r.issues.some((i) => i.severity === "info" && i.message === DIAPHRAGM_SHEAR_INPUTS_NOTE)).toBe(true);
    expect(r.issues.filter((i) => i.severity === "warning")).toEqual([]);
  });

  it("produces identical statics from total force f_kip and returns null + Not checked when capacities are omitted", () => {
    const r = run("struct.diaphragm_shear", { f_kip: 24, span_ft: 60, depth_ft: 30 });
    expect(val(r, "uniform_load")).toBe(400);
    expect(val(r, "end_reaction")).toBe(12);
    expect(val(r, "unit_shear")).toBe(400);
    expect(val(r, "max_moment")).toBe(180);
    expect(val(r, "chord_force")).toBe(6);
    expect(val(r, "shear_utilization")).toBeNull();
    expect(val(r, "chord_utilization")).toBeNull();
    expect(r.issues.some((i) => i.severity === "warning" && i.message.startsWith("Not checked: Unit shear capacity"))).toBe(true);
    expect(r.issues.some((i) => i.severity === "warning" && i.message.startsWith("Not checked: Chord capacity"))).toBe(true);
  });

  it("refuses neither/both load inputs, non-positive geometry, and unsourced capacities", () => {
    expect(refused("struct.diaphragm_shear", { span_ft: 60, depth_ft: 30 })).toContain("w_plf");
    expect(refused("struct.diaphragm_shear", { w_plf: 400, f_kip: 24, span_ft: 60, depth_ft: 30 })).toContain("not both");
    expect(refused("struct.diaphragm_shear", { w_plf: 0, span_ft: 60, depth_ft: 30 })).toContain("w_plf");
    expect(refused("struct.diaphragm_shear", { w_plf: 400, span_ft: -10, depth_ft: 30 })).toContain("span_ft");
    expect(refused("struct.diaphragm_shear", { w_plf: 400, span_ft: 60, depth_ft: 0 })).toContain("depth_ft");
    expect(refused("struct.diaphragm_shear", { w_plf: 400, span_ft: 60, depth_ft: 30, v_cap_plf: 500 })).toContain("v_cap_plf");
  });

  it("has pinned hand-worked reference cases and renders cleanly as a live calc sheet block", () => {
    expect(DIAPHRAGM_SHEAR_CALC.references).toEqual(DIAPHRAGM_SHEAR_REFERENCES);
    for (const c of DIAPHRAGM_SHEAR_REFERENCES) {
      expect(c.version).toBe(DIAPHRAGM_SHEAR_CALC.info.version);
      expect(c.source.kind).toBe("hand");
    }
    const spec = diaphragmShearSheetSpec({
      options: { mark: "Roof diaphragm", w_plf: 400, span_ft: 60, depth_ft: 30, v_cap_plf: 500, v_cap_plf_source: SRC },
    });
    if ("refused" in spec) throw new Error(spec.refused);
    const ev = evaluateCalcSheet({ elements: {} }, spec, { tables: { table: () => null }, limits: {} });
    if ("refused" in ev) throw new Error(ev.refused);
    expect(ev.values.unit_shear).toBe(400);
    expect(ev.values.chord_force).toBe(6);
    const rendered = renderCalcSheet(spec, ev).text;
    expect(rendered).toContain("0.800");
    expect(rendered).toContain("not checked: chord_cap_kip not given");
    expect(diaphragmShearSheetSpec({ options: { w_plf: 400, span_ft: 60, depth_ft: 30, bad: 1 } })).toEqual({ refused: expect.stringContaining("doesn't take bad") });
  });
});

describe("struct.shear_wall_unit_shear", () => {
  it("distributes shear across multiple segments, credits dead load counter-moment, and checks utilizations: hand check", () => {
    // V = 12 kip, L1 = 8 ft, L2 = 16 ft (ΣL = 24 ft), h = 10 ft, w_D = 500 plf, γ_D = 0.6
    // v = 500 plf; SW-1: V1 = 4 kip, M_ot = 40, M_r = 9.6, T_hd = 3.80 kip (governs); SW-2: V2 = 8 kip, M_ot = 80, M_r = 38.4, T_hd = 2.60 kip
    const r = run("struct.shear_wall_unit_shear", {
      story_shear_kip: 12,
      dead_load_factor: s(0.6),
      unit_shear_cap_plf: s(600),
      hold_down_cap_kip: s(5.0),
      load_basis: "ASD",
      segments: [
        { id: "SW-1", length_ft: 8, height_ft: 10, dead_load_plf: 500, uplift_plf: s(0), hold_down_arm_ft: s(8) },
        { id: "SW-2", length_ft: 16, height_ft: 10, dead_load_plf: 500, uplift_plf: s(0), hold_down_arm_ft: s(16) },
      ],
    });
    expect([val(r, "total_length"), unitOf(r, "total_length")]).toEqual([24, "ft"]);
    expect([val(r, "unit_shear"), unitOf(r, "unit_shear")]).toEqual([500, "plf"]);
    expect(val(r, "seg_1_shear")).toBe(4);
    expect(val(r, "seg_1_overturning_moment")).toBe(40);
    expect(val(r, "seg_1_resisting_moment")).toBe(9.6);
    expect(val(r, "seg_1_hold_down_tension")).toBe(3.8);
    expect(val(r, "seg_2_shear")).toBe(8);
    expect(val(r, "seg_2_overturning_moment")).toBe(80);
    expect(val(r, "seg_2_resisting_moment")).toBe(38.4);
    expect(val(r, "seg_2_hold_down_tension")).toBe(2.6);
    expect(val(r, "max_hold_down_tension")).toBe(3.8);
    expect(val(r, "governing_segment")).toBe("SW-1");
    expect(val(r, "max_shear_utilization")).toBeCloseTo(0.833, 3);
    expect(val(r, "max_hold_down_utilization")).toBe(0.76);
    expect(r.citations.some((c) => c.detail === "γ_D = 0.6" && c.clause === SRC)).toBe(true);
    expect(r.issues.some((i) => i.severity === "info" && i.message === SHEAR_WALL_INPUTS_NOTE)).toBe(true);
    expect(r.issues.filter((i) => i.severity === "warning")).toEqual([]);
  });

  it("uses sourced uplift and an inset anchor, including on the printed block", () => {
    const seg = { id: "SW-A", length_ft: 8, height_ft: 10, dead_load_plf: 500, uplift_plf: s(100), hold_down_arm_ft: s(7) };
    const inputs = { story_shear_kip: 4, dead_load_factor: s(0.6), load_basis: "ASD", segments: [seg] };
    const calc = "struct.shear_wall_unit_shear";
    const r = run(calc, inputs);
    expect(val(r, "seg_1_aspect_ratio")).toBe(1.25);
    expect(val(r, "seg_1_uplift_moment")).toBe(3.2);
    expect(val(r, "seg_1_hold_down_tension")).toBe(4.8);
    for (const bad of [{ uplift_plf: 100 }, { uplift_plf: s(-1) }, { hold_down_arm_ft: s(0) }, { hold_down_arm_ft: s(8.01) }]) {
      expect(refused(calc, { ...inputs, segments: [{ ...seg, ...bad }] })).toContain(Object.keys(bad)[0]!);
    }
    const spec = shearWallUnitShearSheetSpec({ options: { story_shear_kip: 4, dead_load_factor: 0.6, dead_load_factor_source: SRC, segment_1: JSON.stringify(seg) } });
    if ("refused" in spec) throw new Error(spec.refused);
    const ev = evaluateCalcSheet({ elements: {} }, spec, { tables: { table: () => null }, limits: {} });
    if ("refused" in ev) throw new Error(ev.refused);
    const text = renderCalcSheet(spec, ev).text;
    for (const item of ["h/L", "1.2500", "4.80", "3.200", "Uplift 100 plf", "Arm 7 ft"]) expect(text).toContain(item);
  });

  it("requires justification for unusually large stabilizing credits before comparing hold-down capacity", () => {
    const calc = "struct.shear_wall_unit_shear";
    const inputs = { story_shear_kip: 4, hold_down_cap_kip: s(5),
      segments: [{ id: "SW-A", length_ft: 8, height_ft: 10, dead_load_plf: 500, uplift_plf: s(100), hold_down_arm_ft: s(7) }] };
    for (const [load_basis, limit] of [["ASD", 0.6], ["LRFD", 0.9]] as const) {
      const at = run(calc, { ...inputs, load_basis, dead_load_factor: s(limit) });
      expect(val(at, "max_hold_down_utilization")).not.toBeNull();
      const high = { ...inputs, load_basis, dead_load_factor: s(1.2) };
      const warning = run(calc, high);
      expect(warning.issues.some(i => i.severity === "warning" && i.message.includes("VERIFY DEAD LOAD"))).toBe(true);
      expect(val(warning, "seg_1_hold_down_utilization")).toBeNull();
      expect(val(warning, "max_hold_down_utilization")).toBeNull();
      const custom = run(calc, { ...high, dead_load_justification: "Synthetic project combination C3" });
      expect(val(custom, "max_hold_down_utilization")).toBeCloseTo((40 + 3.2 - 19.2) / 7 / 5, 3);
    }
  });

  it("clamps net hold-down tension cleanly to 0 when resisting dead-load moment exceeds overturning", () => {
    const r = run("struct.shear_wall_unit_shear", {
      story_shear_kip: 8,
      dead_load_factor: s(0.6),
      segments: [{ id: "SW-A", length_ft: 20, height_ft: 10, dead_load_plf: 1500 }],
    });
    expect(val(r, "seg_1_overturning_moment")).toBe(80);
    expect(val(r, "seg_1_resisting_moment")).toBe(180);
    expect(val(r, "seg_1_hold_down_tension")).toBe(0);
    expect(val(r, "max_hold_down_tension")).toBe(0);
  });

  it("reports null + Not checked when dead load or capacities are omitted, never a silent zero", () => {
    const r = run("struct.shear_wall_unit_shear", {
      story_shear_kip: 6,
      segments: [{ id: "SW-1", length_ft: 10, height_ft: 12 }],
    });
    expect(val(r, "unit_shear")).toBe(600);
    expect(val(r, "seg_1_resisting_moment")).toBeNull();
    expect(val(r, "seg_1_hold_down_tension")).toBe(7.2);
    expect(val(r, "seg_1_uplift_moment")).toBeNull();
    expect(r.issues.some(i => i.message.includes("uplift_plf"))).toBe(true);
    expect(r.issues.some(i => i.message.includes("hold_down_arm_ft"))).toBe(true);
    expect(val(r, "seg_1_shear_utilization")).toBeNull();
    expect(val(r, "seg_1_hold_down_utilization")).toBeNull();
    expect(val(r, "max_shear_utilization")).toBeNull();
    expect(val(r, "max_hold_down_utilization")).toBeNull();
    expect(r.issues.some((i) => i.severity === "warning" && i.message.startsWith("Not checked: dead_load_plf"))).toBe(true);
    expect(r.issues.some((i) => i.severity === "warning" && i.message.startsWith("Not checked: Unit shear capacity"))).toBe(true);
    expect(r.issues.some((i) => i.severity === "warning" && i.message.startsWith("Not checked: Hold-down capacity"))).toBe(true);
  });

  it("supports per-segment capacity overrides and refuses dead_load_plf > 0 without dead_load_factor", () => {
    const r = run("struct.shear_wall_unit_shear", {
      story_shear_kip: 10,
      unit_shear_cap_plf: s(600),
      segments: [
        { id: "SW-1", length_ft: 10, height_ft: 10, unit_shear_cap_plf: s(1000) },
        { id: "SW-2", length_ft: 10, height_ft: 10 },
      ],
    });
    // v = 500 plf; SW-1 cap = 1000 (0.5), SW-2 cap = 600 (0.833)
    expect(val(r, "seg_1_shear_utilization")).toBe(0.5);
    expect(val(r, "seg_2_shear_utilization")).toBeCloseTo(0.833, 3);
    expect(val(r, "max_shear_utilization")).toBeCloseTo(0.833, 3);

    expect(
      refused("struct.shear_wall_unit_shear", {
        story_shear_kip: 12,
        segments: [{ id: "SW-1", length_ft: 8, height_ft: 10, dead_load_plf: 500 }],
      }),
    ).toContain("dead_load_factor");
    expect(refused("struct.shear_wall_unit_shear", { story_shear_kip: 0, segments: [{ id: "SW-1", length_ft: 8, height_ft: 10 }] })).toContain("story_shear_kip");
    expect(refused("struct.shear_wall_unit_shear", { story_shear_kip: 12, segments: [] })).toContain("at least one");
    expect(
      refused("struct.shear_wall_unit_shear", {
        story_shear_kip: 12,
        segments: [
          { id: "SW-1", length_ft: 8, height_ft: 10 },
          { id: "sw-1", length_ft: 12, height_ft: 10 },
        ],
      }),
    ).toContain("Duplicate segment id");
  });

  it("has pinned hand-worked reference cases and renders cleanly as a live calc sheet block", () => {
    expect(SHEAR_WALL_UNIT_SHEAR_CALC.references).toEqual(SHEAR_WALL_UNIT_SHEAR_REFERENCES);
    for (const c of SHEAR_WALL_UNIT_SHEAR_REFERENCES) {
      expect(c.version).toBe(SHEAR_WALL_UNIT_SHEAR_CALC.info.version);
      expect(c.source.kind).toBe("hand");
    }
    const spec = shearWallUnitShearSheetSpec({
      options: {
        mark: "Grid Line A",
        story_shear_kip: 12,
        dead_load_factor: 0.6,
        dead_load_factor_source: SRC,
        unit_shear_cap_plf: 600,
        unit_shear_cap_plf_source: SRC,
        segments: JSON.stringify([
          { id: "SW-1", length_ft: 8, height_ft: 10, dead_load_plf: 500 },
          { id: "SW-2", length_ft: 16, height_ft: 10, dead_load_plf: 500 },
        ]),
      },
    });
    if ("refused" in spec) throw new Error(spec.refused);
    const ev = evaluateCalcSheet({ elements: {} }, spec, { tables: { table: () => null }, limits: {} });
    if ("refused" in ev) throw new Error(ev.refused);
    expect(ev.values.unit_shear).toBe(500);
    const rendered = renderCalcSheet(spec, ev).text;
    expect(rendered).toContain("3.80");
    expect(rendered).toContain("2.60");
    expect(rendered).toContain("not checked");
    const indexedSw = shearWallUnitShearSheetSpec({
      options: {
        story_shear_kip: 12,
        dead_load_factor: 0.6,
        dead_load_factor_source: SRC,
        unit_shear_cap_plf: 600,
        unit_shear_cap_plf_source: SRC,
        segment_1: JSON.stringify({ id: "SW-1", length_ft: 8, height_ft: 10, dead_load_plf: 500 }),
        segment_2: JSON.stringify({ id: "SW-2", length_ft: 16, height_ft: 10, dead_load_plf: 500 }),
      },
    });
    if ("refused" in indexedSw) throw new Error(indexedSw.refused);
    expect(indexedSw.sections?.[0]?.rows).toEqual(spec.sections?.[0]?.rows);
    expect(shearWallUnitShearSheetSpec({ options: { segment_1: "{}", segment_3: "{}" } })).toEqual({ refused: expect.stringContaining("Missing segment_2") });
    expect(shearWallUnitShearSheetSpec({ options: { story_shear_kip: 12, segments: "[]", segment_1: "{}" } })).toEqual({ refused: expect.stringContaining("not both") });
    expect(shearWallUnitShearSheetSpec({ options: { story_shear_kip: 12, segments: "{bad" } })).toEqual({ refused: expect.stringContaining("valid JSON array") });
    expect(shearWallUnitShearSheetSpec({ options: { story_shear_kip: 12, unknown: 1 } })).toEqual({ refused: expect.stringContaining("doesn't take unknown") });
  });
});
