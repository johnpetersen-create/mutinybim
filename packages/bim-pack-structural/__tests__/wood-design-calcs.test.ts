/**
 * @jest-environment node
 *
 * Wood header design and stud design (NDS 2018 ASD), against hand-worked
 * examples. The expected numbers were worked by hand from the formulas the
 * NDS states, not taken from the code:
 *
 * Header, sample values Fb 900, Fv 180, Fc-perp 625, E 1,600,000 psi, CF on
 * Fb 1.3 (2x6) and 1.2 (2x8); clear span 60 in. on 3 in. of jack bearing, so a
 * 63 in. (5.25 ft) design span; 200 plf dead plus own weight at 35 pcf, 450
 * plf live, CD 1.15; top edge braced.
 *   2-2x6: w = 654.01 plf, M = wL²/8 = 27,039 lb·in, S = 15.125 in³,
 *          fb = 1,787.7 psi vs Fb' = 900 × 1.15 × 1.3 = 1,345.5: 1.329, fails.
 *   2-2x8: w = 655.29 plf, M = 27,092 lb·in, S = 26.281 in³, fb = 1,030.8 vs
 *          Fb' = 900 × 1.15 × 1.2 = 1,242: 0.830. V = 1,720.1 lb, fv = 118.6
 *          vs 207: 0.573. Bearing 1,720.1 / 9 = 191.1 vs 625: 0.306. Live
 *          deflection 0.0505 in. vs L/360 = 0.175: 0.288; 1.5 × dead + live
 *          0.0850 vs L/240 = 0.2625: 0.324.
 *
 * Stud, 2x6 (A = 8.25 in²), sample Fc 1,350, CF on Fc 1.1, Emin 580,000,
 * 104.625 in. long, Ke 1.0, weak axis sheathed; 400 lb dead + 900 lb live,
 * CD 1.15:
 *   le/d = 104.625 / 5.5 = 19.023; FcE = 0.822 × 580,000 / 19.023² = 1,317.5;
 *   Fc* = 1,350 × 1.15 × 1.1 = 1,707.75; α = 0.7715; with c = 0.8,
 *   CP = 1.1072 − √(1.1072² − 0.9644) = 0.5958; Fc' = 1,017.5;
 *   fc = 1,300 / 8.25 = 157.6: 0.155. Plate bearing 157.6 vs 625 × 1.25: 0.202.
 */
import {
  bearingAreaFactor, columnStabilityFactor, designHeader, runHeaderDesign, runWoodStud, SAMPLE_SAWN_VALUES, sizesOf, woodStud, woodValueSetSchema,
  WOOD_HEADER_DESIGN_EXAMPLE, WOOD_STUD_EXAMPLE, headerDesignInputSchema, woodStudInputSchema, type HeaderDesignInput, type WoodStudInput,
} from "../src";

const NDS_2018 = { edition: "2018", source_reference: "Test project NDS Code of Record" } as const;

const HEADER: HeaderDesignInput = {
  mark: "W1 header",
  nds: NDS_2018,
  clear_span_in: 60,
  bearing_length_in: 3,
  max_depth_in: 11.25,
  plies: [2],
  value_sets: [SAMPLE_SAWN_VALUES],
  support: "simply_supported",
  dead_plf: 200,
  live_plf: 450,
  load_duration_factor: 1.15,
  self_weight: { density_pcf: 35 },
  compression_edge: "continuously_braced",
  live_deflection_limit: 360,
  total_deflection_limit: 240,
};

const STUD: WoodStudInput = { ...WOOD_STUD_EXAMPLE };

const check = (rows: readonly { key: string; utilisation: number }[], key: string) => {
  const row = rows.find((r) => r.key === key);
  if (!row) throw new Error(`no ${key} check`);
  return row.utilisation;
};

describe("wood material library", () => {
  it("refuses a set of design values with no source, and keeps manufacturer sets apart", () => {
    const { source: _source, ...noSource } = SAMPLE_SAWN_VALUES;
    expect(woodValueSetSchema.safeParse(noSource).success).toBe(false);
    expect(woodValueSetSchema.safeParse({ ...SAMPLE_SAWN_VALUES, source: { document: "x", edition: "", table: "t" } }).success).toBe(false);
    const lvl = { id: "lvl", family: "lvl", product: "SAMPLE 2.0E", fb_psi: 2600, fv_psi: 285, fc_psi: 2500, fc_perp_psi: 750, e_psi: 2_000_000, emin_psi: 1_016_000, thicknesses_in: [1.75], volume_factors: { "11.875": 1 }, source: { document: "SAMPLE report", edition: "none", table: "none" } };
    // A manufacturer's product must name its manufacturer.
    expect(woodValueSetSchema.safeParse(lvl).success).toBe(false);
    expect(woodValueSetSchema.safeParse({ ...lvl, manufacturer: "SAMPLE maker" }).success).toBe(true);
  });

  it("gives dressed sizes in inches from the nominal size (PS 20) and leaves out sizes it does not know", () => {
    const { sizes, skipped } = sizesOf({ ...SAMPLE_SAWN_VALUES, size_factors: { "2x10": { fb: 1.1 }, "2x14": { fb: 0.9 } } }, [1, 3]);
    expect(sizes.map((s) => [s.label, s.thicknessIn, s.depthIn])).toEqual([["2x10", 1.5, 9.25], ["3-2x10", 1.5, 9.25]]);
    expect(skipped[0]).toMatch(/2x14/);
  });

  it("records glulam but designs nothing with it", () => {
    const glulam = woodValueSetSchema.parse({ id: "gl", family: "glulam", combination: "SAMPLE", species: "SAMPLE", fbx_pos_psi: 2400, fvx_psi: 265, fc_perp_x_psi: 650, ex_psi: 1_800_000, ex_min_psi: 950_000, source: { document: "SAMPLE", edition: "none", table: "none" } });
    expect(sizesOf(glulam, [1]).sizes).toEqual([]);
    const r = designHeader({ ...HEADER, value_sets: [glulam] });
    expect(r.status).toBe("none_passes");
    expect(r.skipped.join(" ")).toMatch(/not designed here/);
  });
});

describe("header design and size selection", () => {
  it("rejects 2-2x6 and selects 2-2x8, matching the hand-worked example", () => {
    const r = designHeader(HEADER);
    expect(r.status).toBe("selected");
    expect(r.designSpanFt).toBeCloseTo(5.25, 6);
    const [x6] = r.candidates;
    expect(x6?.size.label).toBe("2-2x6");
    expect(x6?.outcome).toBe("fails");
    expect(x6?.selfWeightPlf).toBeCloseTo(4.0104, 3);
    expect(check(x6?.checks ?? [], "bending")).toBeCloseTo(1.3287, 3);
    expect(r.selected?.size.label).toBe("2-2x8");
    const c = r.selected?.checks ?? [];
    expect(check(c, "bending")).toBeCloseTo(0.83, 3);
    expect(check(c, "shear")).toBeCloseTo(0.5731, 3);
    expect(check(c, "bearing")).toBeCloseTo(0.3058, 3);
    expect(check(c, "live_deflection")).toBeCloseTo(0.2884, 3);
    expect(check(c, "total_deflection")).toBeCloseTo(0.3238, 3);
    expect(r.selected?.governing?.key).toBe("bending");
    expect(r.selected?.reactionLb).toBeCloseTo(1720.1, 0);
    // Every candidate past the selected one is still reported.
    expect(r.candidates.map((x) => x.size.label)).toEqual(["2-2x6", "2-2x8", "2-2x10", "2-2x12"]);
  });

  it("leaves out sizes deeper than the room for the header or wider than the wall, and says why", () => {
    const r = designHeader({ ...HEADER, max_depth_in: 9.25, max_breadth_in: 3.5, plies: [2, 3] });
    const by = Object.fromEntries(r.candidates.map((c) => [c.size.label, c]));
    expect(by["2-2x12"]?.outcome).toBe("excluded");
    expect(by["2-2x12"]?.reason).toMatch(/deeper than the 9.25 in/);
    expect(by["3-2x8"]?.outcome).toBe("excluded");
    expect(by["3-2x8"]?.reason).toMatch(/wider than the 3.5 in/);
  });

  it("fails clearly when no candidate passes, and selects nothing", () => {
    const r = designHeader({ ...HEADER, max_depth_in: 5.5 });
    expect(r.status).toBe("none_passes");
    expect(r.selected).toBeNull();
    const out = runHeaderDesign(headerDesignInputSchema.parse({ ...HEADER, max_depth_in: 5.5 }));
    expect(out.values.find((v) => v.key === "passes")?.value).toBe(false);
    expect(out.values.find((v) => v.key === "selected")?.value).toBe("none");
    expect(out.issues.some((i) => i.severity === "error" && /no candidate size passes/.test(i.message))).toBe(true);
  });

  it("refuses to design with a missing load, load duration factor, own weight, bracing or design value source", () => {
    for (const key of ["dead_plf", "live_plf", "load_duration_factor", "self_weight", "compression_edge", "value_sets", "plies", "support", "live_deflection_limit"] as const) {
      const input: Record<string, unknown> = { ...HEADER };
      delete input[key];
      const r = designHeader(input);
      expect([key, r.status]).toEqual([key, "incomplete"]);
      expect(r.missing.join(" ")).toMatch(new RegExp(key));
    }
    expect(designHeader({ ...HEADER, support: "continuous" }).missing.join(" ")).toMatch(/not designed here/);
    expect(designHeader({ ...HEADER, point_loads: [{ dead_lbf: 100, at_ft: 6 }] }).missing.join(" ")).toMatch(/past the end/);
  });

  it("carries the load duration factor: at CD 1.0 the 2-2x8 bending ratio rises by 1.15", () => {
    const at100 = designHeader({ ...HEADER, load_duration_factor: 1 });
    const x8 = at100.candidates.find((c) => c.size.label === "2-2x8");
    expect(check(x8?.checks ?? [], "bending")).toBeCloseTo(0.83 * 1.15, 3);
  });

  it("counts own weight only once: included_in_dead adds nothing", () => {
    const r = designHeader({ ...HEADER, self_weight: "included_in_dead" });
    expect(r.candidates.every((c) => c.selfWeightPlf === 0)).toBe(true);
  });

  it("runs as a calc with its own worked example", () => {
    const out = runHeaderDesign(headerDesignInputSchema.parse(WOOD_HEADER_DESIGN_EXAMPLE));
    expect(out.issues[0]?.message).toMatch(/^A design aid, not a finding of NDS compliance/);
    expect(out.values.find((v) => v.key === "status")?.value).toBe("selected");
  });
});

describe("stud design in axial compression", () => {
  it("matches the hand-worked 2x6 stud", () => {
    const s = woodStud(STUD);
    if (!s.ok) throw new Error(s.missing.join("; "));
    const r = s.result;
    expect(r.areaIn2).toBeCloseTo(8.25, 6);
    expect(r.slenderness).toBeCloseTo(19.0227, 3);
    expect(r.fcE).toBeCloseTo(1317.5, 0);
    expect(r.compression.name).toBe("D + L");
    expect(r.compression.fcStar).toBeCloseTo(1707.75, 2);
    expect(r.compression.cp).toBeCloseTo(0.5958, 3);
    expect(r.compression.fcAllow).toBeCloseTo(1017.5, 0);
    expect(check(r.checks, "compression")).toBeCloseTo(0.1549, 3);
    expect(r.factors.cb).toBeCloseTo(1.25, 6);
    expect(check(r.checks, "plate_bearing")).toBeCloseTo(0.2017, 3);
    expect(check(r.checks, "slenderness")).toBeCloseTo(0.3805, 3);
  });

  it("uses c = 0.8 for sawn lumber and 0.9 for composite lumber (Eq. 3.7-1)", () => {
    expect(columnStabilityFactor(1317.5, 1707.75, 0.8)).toBeCloseTo(0.5958, 3);
    expect(columnStabilityFactor(1317.5, 1707.75, 0.9)).toBeGreaterThan(columnStabilityFactor(1317.5, 1707.75, 0.8));
    // A very stocky column: CP tends to 1.
    expect(columnStabilityFactor(1e9, 1000, 0.8)).toBeCloseTo(1, 3);
  });

  it("holds le/d at 50: exactly 50 is within, beyond it is over", () => {
    const at = woodStud({ ...STUD, length_in: 275 });
    const past = woodStud({ ...STUD, length_in: 275.5 });
    if (!at.ok || !past.ok) throw new Error("refused");
    expect(check(at.result.checks, "slenderness")).toBeCloseTo(1, 9);
    expect(at.result.checks.find((c) => c.key === "slenderness")?.utilisation).toBeLessThanOrEqual(1);
    expect(check(past.result.checks, "slenderness")).toBeGreaterThan(1);
  });

  it("lets an unbraced weak axis govern when it is the more slender", () => {
    const s = woodStud({ ...STUD, weak_axis: { unbraced_length_in: 48, ke: 1 } });
    if (!s.ok) throw new Error("refused");
    expect(s.result.axis).toBe("weak");
    expect(s.result.slenderness).toBeCloseTo(32, 6);
  });

  it("drops Cb at a plate end, and takes the plates' own values when stated", () => {
    const end = woodStud({ ...STUD, bearing_clear_of_plate_end: false });
    const soft = woodStud({ ...STUD, plate_values: { ...SAMPLE_SAWN_VALUES, id: "plate", fc_perp_psi: 425 } });
    if (!end.ok || !soft.ok) throw new Error("refused");
    expect(end.result.factors.cb).toBe(1);
    expect(check(end.result.checks, "plate_bearing")).toBeCloseTo(157.576 / 625, 3);
    expect(check(soft.result.checks, "plate_bearing")).toBeCloseTo(157.576 / (425 * 1.25), 3);
  });

  // Hand-worked, NDS Eq. 3.10-2 on the group's bearing length lb = plies x 1.5 in. along the plate. Each ply carries
  // 1300 lb on 1.5 x 5.5 = 8.25 in2, so fc-perp is 157.576 psi for every group; the plates' Fc-perp is 625 psi.
  it.each([
    { plies: 1, lb: 1.5, cb: 1.25, allow: 781.25, use: 0.201697 },
    { plies: 2, lb: 3, cb: 1.125, allow: 703.125, use: 0.224108 },
    { plies: 3, lb: 4.5, cb: 1.083333, allow: 677.0833, use: 0.232727 },
    { plies: 4, lb: 6, cb: 1, allow: 625, use: 0.252121 },
    { plies: 5, lb: 7.5, cb: 1, allow: 625, use: 0.252121 },
  ])("takes Cb from the whole group's bearing length: $plies studs bear over $lb in.", ({ plies, cb, allow, use }) => {
    const s = woodStud({ ...STUD, plies, dead_lbf: 400 * plies, live_lbf: 900 * plies });
    if (!s.ok) throw new Error(s.missing.join("; "));
    expect(s.result.factors.cb).toBeCloseTo(cb, 6);
    expect(s.result.fcPerp).toBeCloseTo(157.5758, 3);
    expect(s.result.fcPerpAllow).toBeCloseTo(allow, 3);
    expect(check(s.result.checks, "plate_bearing")).toBeCloseTo(use, 5);
    // The increase still needs the bearing clear of the plate's end, for any group.
    const end = woodStud({ ...STUD, plies, bearing_clear_of_plate_end: false });
    expect(end.ok && end.result.factors.cb).toBe(1);
    // 3.10.4 is cited only where it raised the value.
    const cites = s.result.checks.find((c) => c.key === "plate_bearing")?.cite.map((c) => c.clause).join(" ") ?? "";
    expect(cites.includes("3.10.4")).toBe(cb > 1);
  });

  it("stops the bearing area factor at 6 in.: just under takes it, 6 in. and over do not", () => {
    expect(bearingAreaFactor(5.99, true)).toBeCloseTo(6.365 / 5.99, 9);
    expect(bearingAreaFactor(6, true)).toBe(1);
    expect(bearingAreaFactor(6.01, true)).toBe(1);
    expect(bearingAreaFactor(1.5, false)).toBe(1);
  });

  it("applies wet service, temperature and incising factors to Fc and Emin", () => {
    const wet = woodStud({ ...STUD, wet_service: true, cm_fc: 0.8, cm_fc_perp: 0.67, cm_e: 0.9, sustained_temperature_f: 110, incised: true });
    if (!wet.ok) throw new Error("refused");
    const f = wet.result.factors;
    expect([f.cmFc, f.ctStrength, f.ctE, f.ciStrength, f.ciE]).toEqual([0.8, 0.7, 0.9, 0.8, 0.95]);
    expect(wet.result.eminAdjusted).toBeCloseTo(580_000 * 0.9 * 0.9 * 0.95, 3);
    expect(wet.result.compression.fcStar).toBeCloseTo(1350 * 1.15 * 0.8 * 0.7 * 1.1 * 0.8, 3);
    // Fc-perp takes CM and Ct but neither CD nor incising.
    expect(wet.result.fcPerpAllow).toBeCloseTo(625 * 0.67 * 0.7 * 1.25, 3);
  });

  it("refuses bending with axial load, an unbraced stud group, glulam and missing inputs", () => {
    const missing = (input: unknown) => { const s = woodStud(input); return s.ok ? "" : s.missing.join(" "); };
    expect(missing({ ...STUD, bending: "wind" })).toMatch(/NDS 3.9/);
    const { bending: _b, ...noBending } = STUD;
    expect(missing(noBending)).toMatch(/bending/);
    expect(missing({ ...STUD, plies: 2, weak_axis: { unbraced_length_in: 48, ke: 1 } })).toMatch(/15.3/);
    for (const key of ["length_in", "ke", "weak_axis", "dead_lbf", "load_duration_factor", "plate_values", "bearing_clear_of_plate_end"] as const) {
      const input: Record<string, unknown> = { ...STUD };
      delete input[key];
      expect([key, woodStud(input).ok]).toEqual([key, false]);
    }
    expect(missing({ ...STUD, wet_service: true })).toMatch(/cm_fc/);
    expect(missing({ ...STUD, nominal: "2x7" })).toMatch(/2x7/);
    expect(missing({ ...STUD, values: { ...SAMPLE_SAWN_VALUES, size_factors: { "2x6": { fb: 1.3 } } } })).toMatch(/CF on Fc/);
  });

  it("checks a group of jack studs as sharing the load, and reports a stud over its limit as failing", () => {
    const jacks = runWoodStud(woodStudInputSchema.parse({ ...STUD, plies: 2, length_in: 80.5, dead_lbf: 6000, live_lbf: 14000 }));
    expect(jacks.values.find((v) => v.key === "area")?.value).toBeCloseTo(16.5, 6);
    expect(jacks.values.find((v) => v.key === "passes")?.value).toBe(false);
    expect(jacks.issues.some((i) => i.severity === "error")).toBe(true);
    expect(jacks.issues.some((i) => /^A design aid, not a finding of NDS compliance/.test(i.message))).toBe(true);
  });
});

describe("the NDS edition: the project's Code of Record, 2018 only", () => {
  const header = (nds: unknown) => designHeader({ ...HEADER, nds });
  const stud = (nds: unknown) => woodStud({ ...STUD, nds });

  it("runs for NDS 2018 with a source, and says so", () => {
    const r = header(NDS_2018);
    expect(r.status).toBe("selected");
    expect(r.nds).toEqual({ edition: "2018", source: "Test project NDS Code of Record" });
    const s = stud(NDS_2018);
    expect(s.ok && s.result.nds.edition).toBe("2018");
    const out = runHeaderDesign(headerDesignInputSchema.parse(HEADER));
    expect(out.values.find((v) => v.key === "nds_edition")).toEqual(expect.objectContaining({ value: "2018", cite: [expect.objectContaining({ code: "NDS Code of Record", edition: "2018" })] }));
  });

  it("runs NDS 2024 with the same strengths and cites the 2024 clauses, never the 2018 ones", () => {
    const at2024 = { edition: "2024", source_reference: "Test project" };
    const [r, r18] = [header(at2024), header(NDS_2018)];
    expect(r.nds?.edition).toBe("2024");
    expect(r.candidates.map((c) => c.checks.map((k) => k.utilisation))).toEqual(r18.candidates.map((c) => c.checks.map((k) => k.utilisation)));
    const out = runWoodStud(woodStudInputSchema.parse({ ...STUD, nds: at2024 }));
    const old = runWoodStud(woodStudInputSchema.parse({ ...STUD, nds: NDS_2018 }));
    expect(out.values.map((v) => v.value).filter((v) => v !== "2024")).toEqual(old.values.map((v) => v.value).filter((v) => v !== "2018"));
    const head = runHeaderDesign(headerDesignInputSchema.parse({ ...HEADER, nds: at2024 }));
    for (const o of [out, head]) {
      const cited = [...o.values, ...o.steps, ...o.issues].flatMap((x) => x.cite).filter((c) => c.code === "NDS");
      expect(cited.length).toBeGreaterThan(5);
      expect([...new Set(cited.map((c) => c.edition))]).toEqual(["2024"]);
    }
  });

  it("refuses an edition outside the catalogue, and names the ones it has", () => {
    expect(header({ edition: "2015", source_reference: "Test project" }).missing.join(" ")).toMatch(/NDS 2015 is not in this release's edition catalogue \(2018, 2024\)\. No fallback edition was applied/);
  });

  it("refuses an input with no NDS edition, or one with no source", () => {
    const { nds: _n, ...none } = HEADER;
    expect(designHeader(none).missing.join(" ")).toMatch(/^nds: State nds/);
    expect(header({ edition: "2018", source_reference: " " }).missing.join(" ")).toMatch(/State the source of the NDS Code of Record/);
    expect(woodStudInputSchema.safeParse({ ...STUD, nds: { edition: "2018" } }).success).toBe(false);
  });
});
