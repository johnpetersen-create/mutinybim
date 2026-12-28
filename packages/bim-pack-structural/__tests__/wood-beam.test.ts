/**
 * @jest-environment node
 *
 * `struct.wood_beam` (#2074) through the real calc registry with the
 * first-party add-ons. Expected numbers are two published examples and hand
 * calculations worked in the comments, not output copied from the code.
 */
import type { Beam, ModelState } from "@permitzip/bim-kernel";
import { placeCalcSheet } from "@permitzip/bim-kernel/calc-sheets";
import { asElementId } from "@permitzip/bim-kernel/types";
import { PackSet, installedFirstPartyPacks, runPackCalc, withPackSet } from "@permitzip/bim-pack";
import { STRUCT_KEYS } from "../src/frame";
import { BEAM_TYPE_BLOCK_DEPENDENCY } from "../src/wood-beam-sheet";
import { twoBayFrame } from "./two-bay-frame";

const SET = PackSet.create([...installedFirstPartyPacks()]);
const answer = (inputs: unknown) => runPackCalc(SET, { calc: "struct.wood_beam", inputs });
function run(inputs: unknown) {
  const r = answer(inputs);
  if (!r.ok) throw new Error(r.reason);
  const value = (key: string) => {
    const found = r.run.values.find((x) => x.key === key);
    if (!found) throw new Error(`no value ${key}`);
    return found.value as number;
  };
  const messages = (severity: string) => r.run.issues.filter((x) => x.severity === severity).map((x) => x.message);
  return { ...r.run, value, messages };
}
const refusal = (inputs: unknown) => {
  const r = answer(inputs);
  if (r.ok) throw new Error("expected a refusal");
  return r.reason;
};

/** Sample numbers for tests, not a real species or grade unless a comment says so. */
const BASE = {
  material: "sawn_lumber", thickness_in: 1.5, depth_in: 9.25, span_ft: 10, dead_plf: 50, live_plf: 50,
  fb_psi: 1000, fv_psi: 150, fc_perp_psi: 400, e_psi: 1_500_000, emin_psi: 550_000, design_value_source: "sample numbers for a test",
  size_factor: 1, compression_edge: "continuously_braced", bearing_length_in: 3, live_deflection_limit: 360, total_deflection_limit: 240,
};

describe("published examples", () => {
  // Dlubal Software, "Timber Beam Design as per the 2018 NDS Standard", knowledge base article 001587, 2019: a 4x14 on a
  // 15 ft span with 2,500 lb at mid-span, incised, repetitive, unbraced. It gives le 23.86 ft, RB 17.60, M 9,375 lb-ft,
  // fb 1,098.50 psi, CL 0.96 and, from its program, Fb' 1,189.59 psi and a ratio of 0.92. It gives no Fv, Fc-perp or E.
  it("matches Dlubal's unbraced 4x14 with a load at mid-span: stability, bending stress and ratio", () => {
    const r = run({
      ...BASE, thickness_in: 3.5, depth_in: 13.25, span_ft: 15, dead_plf: 0, live_plf: 0, point_loads: [{ live_lbf: 2500, at_ft: 7.5 }],
      fb_psi: 1350, emin_psi: 690_000, e_psi: 1_900_000, incised: true, repetitive_member: true, compression_edge: "unbraced",
    });
    expect(r.value("effective_length")).toBe(23.86);
    expect(r.value("rb")).toBe(17.6);
    expect(r.value("max_moment")).toBe(9375);
    expect(r.value("emin_adjusted")).toBe(655_500);
    expect(r.value("fb")).toBeCloseTo(1098.5, 1);
    expect(r.value("cl")).toBeCloseTo(0.958, 3);
    expect(r.value("fb_adjusted")).toBeCloseTo(1189.59, 1);
    expect(r.value("utilisation_bending")).toBeCloseTo(0.92, 2);
  });

  // Purdue University, CE 479 "Wood Design Lecture Notes", sawn beam design example (2001 NDS): a 2x6 roof beam at 16 in.,
  // 13.5 ft, 19 plf dead and 27 plf live, braced by the sheathing, CD 1.15, CF 1.3, Cr 1.15. It gives Fb' 1,719 psi,
  // R 311 lb, fv 56.5 psi, Fv' 207 psi and a live deflection of 0.57 in. against L/240. (Its printed moment, 12,515 lb-in,
  // is a slip: 46 x 13.5² / 8 x 12 is 12,575.) The clauses used are unchanged in the 2018 NDS.
  it("matches Purdue's 2x6 roof beam: factors, shear, reaction and live deflection", () => {
    const r = run({
      ...BASE, depth_in: 5.5, span_ft: 13.5, dead_plf: 19, live_plf: 27, load_duration_factor: 1.15, size_factor: 1.3, repetitive_member: true,
      fb_psi: 1000, fv_psi: 180, fc_perp_psi: 625, e_psi: 1_700_000, emin_psi: 620_000, live_deflection_limit: 240, total_deflection_limit: 120,
    });
    expect(r.value("fb_adjusted")).toBeCloseTo(1719, 0);
    // 12,575 lb-in / 7.5625 in³
    expect(r.value("fb")).toBeCloseTo(1662.8, 1);
    expect(r.value("start_reaction")).toBe(310.5);
    expect(r.value("fv")).toBeCloseTo(56.5, 1);
    expect(r.value("fv_adjusted")).toBeCloseTo(207, 6);
    expect(r.value("fc_perp_adjusted")).toBe(625);
    expect(r.value("live_deflection")).toBeCloseTo(0.571, 3);
    // 5 x (1.5 x 19 + 27) x 13.5⁴ x 1728 / (384 x 1.7e6 x 20.797) = 1.173 in.
    expect(r.value("total_deflection")).toBeCloseTo(1.173, 3);
    expect(r.value("passes")).toBe(true);
  });
});

describe("hand calculations", () => {
  // Three 1 3/4 x 11 7/8 plies, 16 ft, 200 plf dead + 400 plf live, held at mid-span. b 5.25: S 123.389 in³, I 732.62 in⁴.
  // M = 600 x 16² / 8 = 19,200 lb-ft, fb 1,867.3 psi. lu/d = 96/11.875 = 8.08, so le = 1.63 x 96 + 3 x 11.875 = 192.1 in.
  const LVL = {
    ...BASE, material: "structural_composite_lumber", size_factor: undefined, volume_factor: 1, plies: 3, thickness_in: 1.75, depth_in: 11.875, span_ft: 16,
    dead_plf: 200, live_plf: 400, fb_psi: 2600, fv_psi: 285, fc_perp_psi: 750, e_psi: 1_900_000, emin_psi: 965_000, compression_edge: "unbraced", unbraced_length_ft: 8, bearing_length_in: 3.5,
  };

  it("counts one ply against buckling unless told the plies buckle as one", () => {
    // One ply, 1.75 in.: RB = √(192.105 x 11.875 / 1.75²) = 27.29, FbE = 1.2 x 965,000 / 744.9 = 1,554.6, CL 0.5619, Fb' 1,460.9.
    const one = run(LVL);
    expect([one.value("rb"), one.value("cl")]).toEqual([27.29, 0.562]);
    expect(one.value("fb")).toBeCloseTo(1867.3, 1);
    expect(one.value("fb_adjusted")).toBeCloseTo(1460.9, 1);
    expect(one.value("passes")).toBe(false);
    expect(one.messages("error")).toEqual([expect.stringMatching(/^Wood beam: Bending is over its limit, fb 1,867 psi vs Fb' 1,461 psi .*127\.8%/)]);
    // All three, 5.25 in.: RB 9.10, FbE 13,991, CL 0.9889, Fb' 2,571.1.
    const three = run({ ...LVL, plies_buckle_as_one: true });
    expect([three.value("rb"), three.value("cl")]).toEqual([9.1, 0.989]);
    expect(three.value("fb_adjusted")).toBeCloseTo(2571.1, 1);
    expect(three.messages("warning").join(" ")).toMatch(/fastening must also make them buckle as one/);
  });

  it("works out shear, bearing and deflection of the built-up member", () => {
    const r = run({ ...LVL, plies_buckle_as_one: true });
    // V = R = 4,800 lb: 1.5 x 4,800 / 62.344 = 115.5 psi; 4,800 / (5.25 x 3.5) = 261.2 psi.
    expect(r.value("fv")).toBeCloseTo(115.5, 1);
    expect(r.value("fc_perp")).toBeCloseTo(261.2, 1);
    // 5wL⁴/384EI: 400 plf live 0.424 in.; 1.5 x 200 + 400 = 700 plf 0.742 in.
    expect(r.value("live_deflection")).toBeCloseTo(0.424, 3);
    expect(r.value("total_deflection")).toBeCloseTo(0.742, 3);
  });

  it("uses the smaller of CV and CL up to 1.0, and both when CV is above 1.0", () => {
    expect(run({ ...LVL, volume_factor: 0.5 }).value("fb_adjusted")).toBeCloseTo(1300, 6);
    expect(run({ ...LVL, volume_factor: 0.9 }).value("fb_adjusted")).toBeCloseTo(1460.9, 1);
    // CV 1.05 with a braced edge: 2,600 x 1.05.
    expect(run({ ...LVL, volume_factor: 1.05, compression_edge: "continuously_braced", unbraced_length_ft: undefined }).value("fb_adjusted")).toBeCloseTo(2730, 6);
  });

  it("checks dead load alone at CD 0.9 when it governs", () => {
    // 90 dead + 10 live at CD 1.0: 100/1.0 = 100. Dead alone: 90/0.9 = 100, a tie at 90%. At 95 + 5, dead alone governs.
    const r = run({ ...BASE, dead_plf: 95, live_plf: 5 });
    // M = 95 x 10² / 8 = 1,187.5 lb-ft; S = 21.391 in³: 666.2 psi against 900.
    expect(r.value("fb")).toBeCloseTo(666.2, 1);
    expect(r.value("fb_adjusted")).toBeCloseTo(900, 6);
    expect(run({ ...BASE, dead_plf: 50, live_plf: 50 }).value("fb_adjusted")).toBeCloseTo(1000, 6);
  });

  it("applies wet service, temperature and size to a timber, and load duration only where it belongs", () => {
    const r = run({
      ...BASE, size_factor: undefined, thickness_in: 5.5, depth_in: 15.5, load_duration_factor: 1.15, wet_service: true, cm_fb: 1, cm_fv: 0.9, cm_fc_perp: 0.67, cm_e: 0.8, sustained_temperature_f: 120,
      live_plf: 500,
    });
    // CF = (12/15.5)^(1/9) = 0.97196; wet at 100 to 125 °F: 0.7 on strength, 0.9 on E.
    expect(r.value("fb_adjusted")).toBeCloseTo(1000 * 1.15 * 0.7 * 0.97196, 1);
    expect(r.value("fv_adjusted")).toBeCloseTo(150 * 1.15 * 0.9 * 0.7, 1);
    expect(r.value("fc_perp_adjusted")).toBeCloseTo(400 * 0.67 * 0.7, 1);
    expect(r.value("e_adjusted")).toBe(1_080_000);
    expect(r.value("emin_adjusted")).toBe(396_000);
    // Wet service: creep factor 2.0. Total ÷ live deflection = (2 x 50 + 500) / 500.
    expect(r.value("total_deflection") / r.value("live_deflection")).toBeCloseTo(1.2, 1);
  });

  it("gives the bearing area factor only to a short bearing at least 3 in. from the end", () => {
    expect(run(BASE).value("fc_perp_adjusted")).toBe(400);
    expect(run({ ...BASE, bearing_end_distance_in: 2.9 }).value("fc_perp_adjusted")).toBe(400);
    // (3 + 0.375) / 3 = 1.125
    expect(run({ ...BASE, bearing_end_distance_in: 3 }).value("fc_perp_adjusted")).toBeCloseTo(450, 6);
    expect(run({ ...BASE, bearing_end_distance_in: 3, bearing_length_in: 6 }).value("fc_perp_adjusted")).toBe(400);
  });

  it("takes the longer effective length for a loading the table does not list", () => {
    // lu = 240 in., d = 9.25: lu/d = 25.9. Uniform: 1.63 x 240 + 27.75 = 418.95 in. With an off-centre point load: 1.84 x 240 = 441.6 in.
    const long = { ...BASE, span_ft: 20, compression_edge: "unbraced" };
    expect(run(long).value("effective_length")).toBeCloseTo(418.95 / 12, 2);
    expect(run({ ...long, point_loads: [{ live_lbf: 100, at_ft: 5 }] }).value("effective_length")).toBeCloseTo(441.6 / 12, 2);
    // RB = √(418.95 x 9.25) / 1.5 = 41.5. At 40 ft: le 810.15 in., RB 57.7, over 50.
    expect(run(long).value("utilisation_slenderness")).toBeCloseTo(0.83, 2);
    expect(run({ ...long, span_ft: 40 }).messages("error").join(" ")).toMatch(/Beam slenderness is over its limit, RB 57\.7 vs 50/);
  });
});

describe("what it refuses and what it says", () => {
  it.each([
    ["fb_psi", /fb_psi: State Fb, .*no built-in design values/],
    ["fv_psi", /State Fv/],
    ["fc_perp_psi", /State Fc-perp/],
    ["e_psi", /State E,/],
    ["emin_psi", /State Emin/],
    ["design_value_source", /State where the design values come from/],
    ["size_factor", /State CF from the same table as Fb/],
    ["compression_edge", /State how the compression edge is held/],
    ["live_deflection_limit", /State the live-load deflection limit/],
  ])("refuses without %s, in words", (key, words) => {
    expect(refusal({ ...BASE, [key]: undefined })).toMatch(words);
  });

  it("refuses inputs that would give a wrong answer", () => {
    expect(refusal({ ...BASE, e_psi: 1.5 })).toMatch(/E is in psi: this looks too small/);
    expect(refusal({ ...BASE, emin_psi: 1_600_000 })).toMatch(/not swapped/);
    expect(refusal({ ...BASE, wet_service: true })).toMatch(/cm_fb: Wet service needs this CM/);
    expect(refusal({ ...BASE, thickness_in: 11.25, depth_in: 5.5 })).toMatch(/loads on the narrow face/);
    expect(refusal({ ...BASE, live_plf: -50 })).toMatch(/live_plf/);
    expect(refusal({ ...BASE, material: "structural_composite_lumber", size_factor: undefined })).toMatch(/State CV from the manufacturer/);
    expect(refusal({ ...BASE, size_factor: undefined, thickness_in: 5.5, depth_in: 11.25, repetitive_member: true })).toMatch(/does not apply to timbers/);
    expect(refusal({ ...BASE, point_loads: [{ live_lbf: 100, at_ft: 11 }] })).toMatch(/past the end of the span/);
  });

  it("says it is an engineer's aid, what it leaves out, and where each value comes from", () => {
    const r = run(BASE);
    const info = r.messages("info").join(" ");
    expect(info).toMatch(/design aid, not a finding that the member meets a code/);
    for (const left of ["load combinations", "uplift", "posts", "notches", "connections"]) expect(info).toContain(left);
    expect(r.values.filter((v) => v.cite.length === 0)).toEqual([]);
    expect(r.citations.map((c) => c.text)).toEqual(expect.arrayContaining([expect.stringContaining("NDS 2018 3.4.2"), "Stated design values: sample numbers for a test"]));
  });
});

describe("the calculation block", () => {
  const ID = asElementId("wood-1");
  const TYPE = asElementId("wood-type");
  /** A 10 ft, 3 x 9 1/4 in. beam beside the two-bay frame. */
  const beam = (over: Partial<Beam> = {}, placement: { readonly endOffsetMm?: number; readonly rollDeg?: number } = {}): ModelState => {
    const model = twoBayFrame();
    const start = { x: 0, y: -10_000 };
    const end = { x: 3048, y: -10_000 };
    const levelId = Object.values(model.elements).find((el) => el.kind === "level")!.id;
    const wood: Beam = {
      id: ID, version: 1, authoredRev: {}, kind: "beam", sectionName: "", start, end, widthMm: 76.2, depthMm: 234.95, values: { mark: "H-1" },
      placement: { kind: "line", levelId, start, end, startOffsetMm: 0, endOffsetMm: 0, lateral: "center", vertical: "top", ...placement },
      ...over,
    };
    return { ...model, elements: { ...model.elements, [ID]: wood } };
  };
  const { span_ft: _span, thickness_in: _thickness, depth_in: _depth, ...options } = BASE;
  const place = (model: ModelState, more: Record<string, unknown> = {}) => withPackSet(SET, () => placeCalcSheet(model, "struct.wood_beam", { subjectId: ID, options: { ...options, plies: 2, ...more } }, { tables: { table: () => null }, limits: {} }));

  it("reads the span, size and mark from the beam and agrees with the calc", () => {
    const placed = place(beam(), { point_live_lbf: 400, point_at_ft: 5, point_label: "P-1" });
    if ("refused" in placed) throw new Error(placed.refused);
    const by = run({ ...BASE, plies: 2, point_loads: [{ live_lbf: 400, at_ft: 5, label: "P-1" }] });
    expect(placed.spec.title).toBe("Wood beam H-1");
    expect(placed.evaluation.values).toMatchObject({ span: 10, breadth: 3, depth: 9.25, point_1: 400, max_utilisation: by.value("max_utilisation") });
    expect(placed.spec.sections?.[0]?.rows).toHaveLength(5);
    expect(JSON.stringify(placed.spec.citations)).toMatch(/not a finding that the member meets a code/);
  });

  it("prints its checks in metric on a metric model", () => {
    const model = beam();
    const placed = place({ ...model, settings: { ...model.settings, unitSystem: "metric" } });
    if ("refused" in placed) throw new Error(placed.refused);
    const rows = JSON.stringify(placed.spec.sections?.[0]?.rows);
    expect(rows).toMatch(/MPa/);
    expect(rows).toMatch(/\d mm vs stated L\/360/);
    expect(rows).not.toMatch(/ psi| in\./);
  });

  it("refuses a sloped or turned beam, a second size, and missing design values", () => {
    const words = (p: ReturnType<typeof place>) => ("refused" in p ? p.refused : "placed");
    expect(words(place(beam({}, { endOffsetMm: 600 })))).toMatch(/H-1 slopes/);
    expect(words(place(beam({}, { rollDeg: 90 })))).toMatch(/H-1 is turned/);
    expect(words(place(beam(), { depth_in: 11.25 }))).toMatch(/Leave out depth_in/);
    expect(words(place(beam(), { fb_psi: undefined }))).toMatch(/State Fb/);
  });

  it("refuses a steel shape instead of checking its outer size as solid wood", () => {
    const words = (p: ReturnType<typeof place>) => ("refused" in p ? p.refused : "placed");
    // A W12x26 is about 6 1/2 x 12 1/4 in. overall, and most of that box is air.
    const size = { widthMm: 165, depthMm: 310 };
    expect(words(place(beam({ ...size, classId: "struct.beam_steel", values: { mark: "B-1", [STRUCT_KEYS.section]: "W12X26" } })))).toMatch(/B-1 is a steel or precast member/);
    expect(words(place(beam({ ...size, classId: "struct.beam", values: { mark: "B-2", [STRUCT_KEYS.section]: "W12X26" } })))).toMatch(/B-2 is a steel or precast member/);
    expect(words(place(beam({ ...size, classId: "struct.beam" })))).toBe("placed");
  });

  it("re-runs when the beam's type changes, since the type can hold the size", () => {
    const out = new Set<string>();
    expect(BEAM_TYPE_BLOCK_DEPENDENCY.collect(beam({ typeId: TYPE }).elements, ID, out as never)).toBe(true);
    expect([...out]).toEqual([ID, TYPE]);
    // A beam with no type keeps the default: it depends on itself.
    expect(BEAM_TYPE_BLOCK_DEPENDENCY.collect(beam().elements, ID, new Set())).toBe(false);
  });
});

describe("the NDS edition", () => {
  const base = { material: "sawn_lumber", thickness_in: 1.5, depth_in: 9.25, plies: 2, span_ft: 6, dead_plf: 150, live_plf: 300, fb_psi: 1000, fv_psi: 150, fc_perp_psi: 500, e_psi: 1_500_000, emin_psi: 550_000, design_value_source: "SAMPLE", size_factor: 1, compression_edge: "continuously_braced", bearing_length_in: 3, live_deflection_limit: 360, total_deflection_limit: 240 };
  const cites = (r: ReturnType<typeof run>) => [...r.values.flatMap((v) => v.cite), ...r.steps.flatMap((v) => v.cite), ...r.issues.flatMap((v) => v.cite)].filter((c) => c.source === "code" && c.code === "NDS");
  const under = (edition: string) => ({ ...base, nds: { edition, source_reference: "Permit record 12" } });

  it("gives the same numbers under 2024 and cites that edition's own clauses", () => {
    const [plain, now] = [run(base), run(under("2024"))];
    for (const v of plain.values) expect(now.values.find((x) => x.key === v.key)?.value).toEqual(v.value);
    expect(new Set(cites(plain).map((c) => c.edition))).toEqual(new Set(["2018"]));
    expect(new Set(cites(now).map((c) => c.edition))).toEqual(new Set(["2024"]));
    // Load near a support: 3.4.3.1 in 2018, 3.4.2.2 in 2024.
    expect(cites(plain).map((c) => c.clause)).toContain("3.4.3.1");
    expect(cites(now).map((c) => c.clause)).toContain("3.4.2.2");
    expect(cites(now).map((c) => c.clause)).not.toContain("3.4.3.3");
    expect(now.values.find((v) => v.key === "nds_edition")?.value).toBe("2024");
    expect(now.messages("info").join(" ")).toContain("Permit record 12");
  });

  it("says when no edition was given, and refuses one it does not implement", () => {
    expect(run(base).messages("info").join(" ")).toContain("Written to the 2018 NDS");
    expect(run(base).values.some((v) => v.key === "nds_edition")).toBe(false);
    expect(refusal(under("2015"))).toMatch(/NDS 2015 is not in this release/);
  });
});
