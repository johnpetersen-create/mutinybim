/**
 * @jest-environment node
 *
 * `struct.prestressed_member` (issue #1224): a pretensioned precast member to
 * ACI 318-19, through the real calc registry, against two examples worked by
 * hand (independently of this code, in a short script kept with the PR notes;
 * every intermediate value is written out below so a reviewer can redo it).
 *
 * ── Example 1: a 12DT34-like double tee, 3 in. topping, 60 ft span ──
 * Idealised geometry (not the PCI table): a 144 × 2 in. flange on two stems
 * 32 in. tall, 3.75 in. wide at the bottom and 5.75 in. under the flange.
 *   A = 288 + 2·32·4.75 = 592 in²; stem centroid 32(3.75 + 2·5.75)/(3·9.5) = 17.123 in
 *   yb = (288·33 + 304·17.123)/592 = 24.847 in → 24.85; I = 62,935 in⁴; yt = 9.15 in
 *   Sb = 62,935/24.85 = 2,532.6 in³; St = 62,935/9.15 = 6,878.1 in³
 * Self weight 592/144·150 = 616.67 plf; topping 3/12·12·150 = 450 plf;
 * superimposed dead 5 psf × 12 ft = 60 plf; parking live 40 psf × 12 ft = 480 plf.
 * f'ci 4,500, f'c 6,000, topping 5,000 psi: Eci = 57√4500 = 3,823.7 ksi,
 * Ec = 4,415.2 ksi, Ect = 4,030.5 ksi.
 * 12 × ½ in. 270 ksi low-relaxation (Aps 1.836 in²), 0.75 fpu = 202.5 ksi;
 * strand centroid 13 in. up at the ends, 4 in. up at midspan: e = 11.85 / 20.85 in.
 *   Mg(mid) = 0.61667·60²/8 = 277.5 kip·ft = 3,330 kip·in
 *   Elastic shortening, solved with the force after the loss:
 *     k = 1/A + e²/I = 0.0016892 + 0.0069075 = 0.0085967; ni = 28,500/3,823.7 = 7.4535
 *     ΔfES = ni(Aps·fpj·k − Mg·e/I) / (1 + ni·Aps·k) = 13.958 ksi → fpt 188.54 ksi, Pi 346.16 kip
 *   20 % lump-sum loss: fse = 162.0 ksi, Pe = 297.43 kip
 * Transfer, ℓt = 50·0.5 = 25 in.: top +21.8, bottom +2,113.6 psi (limits 0.70 f'ci = 3,150,
 *   6√f'ci = 402.5); along the span: least top +19.5 psi, greatest bottom 2,119.7 psi at
 *   midspan (limits 2,700 and 201.2).
 * Composite: n = 4,030.5/4,415.2 = 0.9129, btr = 131.45 in, Ac = 986.36 in²,
 *   ybc = 29.108 in, Ic = 90,077 in⁴, Sbc = 3,094.6 in³.
 * Service: the bottom tension peaks at 25.5 ft (0.425 L, not midspan, because the depressed
 *   strand rises faster than the moment falls): −351.7 psi (−265.6 at midspan) < 7.5√6000
 *   = 580.9 → Class U. Precast top 634.6 psi, topping top 233.2 psi.
 * Strength: wu = 1.2(616.67 + 450 + 60) + 1.6·480 = 2,120 plf, Mu(mid) = 954.0 kip·ft.
 *   Midspan: dp = 37 − (24.85 − 20.85) = 33.0 in, ρp = 1.836/(144·33) = 0.0003864,
 *   β1(5,000) = 0.80, fps = 270(1 − 0.28/0.80·0.0003864·270/5) = 268.03 ksi,
 *   a = 1.836·268.03/(0.85·5·144) = 0.804 in (in the topping), Mn = 492.1(33 − 0.402)
 *   = 16,041 kip·in, c = 1.005 in, εt = 0.0955 → φ 0.90, φMn = 1,203.1 kip·ft.
 *   ℓd = 162/3·0.5 + (268.03 − 162)·0.5 = 80.0 in; scanning stations past ℓd the ratio
 *   peaks at 25.5 ft: dp = 31.65 in, φMn = 1,152.9 kip·ft, Mu = 932.5 kip·ft → 0.809.
 *   Mcr = 3,094.6(0.5809 + 0.5024 + 2.4486) − 5,850(3,094.6/2,532.6 − 1) = 804.3 kip·ft;
 *   φMn/1.2Mcr = 1,203.1/965.2 = 1.246.
 * Shear at h/2 = 18.5 in.: Vu = 2.12(30 − 1.5417) = 60.33 kip; dp = 24.46 in, d = 0.8·37
 *   = 29.6 in; Vu·dp/Mu > 1 → 1; (0.6√6000 + 700)·9.5·29.6 = 209.9 kip, capped at
 *   5√6000·9.5·29.6 = 108.9 kip; φVc = 81.68 kip → 0.739; Vu > ½φVc → minimum stirrups.
 * Camber: e_eq = 11.85 + ⅔·9 = 17.85 in; 346.16·17.85·720²/(8·3,823.7·62,935) = 1.664 in up;
 *   self weight 5·0.051389·720⁴/(384·3,823.7·62,935) = 0.747 in → release +0.917 in;
 *   erection 1.80·1.664 − 1.85·0.747 = +1.613 in; topping 0.472 in, superimposed 0.044 in;
 *   final 2.20·1.664 − 2.40·0.747 − 2.30·0.472 − 3.00·0.044 = +0.649 in.
 *   Live 5·0.04·720⁴/(384·4,415.2·90,077) = 0.352 in vs L/360 = 2.0 in.
 *
 * ── Example 2: a 12 × 24 in. rectangular beam, 4 straight strands, no topping, 30 ft ──
 *   I = 13,824 in⁴, e = 8 in., f'ci 4,000, f'c 5,000, 18 % loss, 500 plf live.
 *   ΔfES = 5.855 ksi, Pi = 120.35 kip; fps = 270(1 − 0.35·0.00255·54) = 256.99 ksi,
 *   a = 3.084 in, Mn = 2,903.0 kip·in, φMn = 217.73 kip·ft at midspan.
 *   Camber 120.35·8·360²/(8·3,604.9·13,824) = 0.313 in up, self weight 0.110 in → +0.203 in.
 *   At 27 in. (the first L/40 station past ℓt) the top is −320.3 psi > 3√4000 = 189.7:
 *   the interior transfer tension needs bonded top steel (a warning, not a failure).
 */
import { PackSet, installedFirstPartyPacks, runPackCalc, withPackSet } from "@permitzip/bim-pack";
import { placeCalcSheet } from "@permitzip/bim-kernel/calc-sheets";
import { PRESTRESSED_MEMBER_CALC, PRESTRESSED_MEMBER_EXAMPLE, PRESTRESSED_MEMBER_SHEET_ID, prestressedMember, prestressedMemberInputSchema, PrestressedMemberInputError } from "../src";
import { twoBayFrame } from "./two-bay-frame";

const SET = PackSet.create([...installedFirstPartyPacks()]);
const DT = PRESTRESSED_MEMBER_EXAMPLE;
const RECT = { member_type: "rectangular", span_ft: 30, area_in2: 288, inertia_in4: 13824, yb_in: 12, h_in: 24, top_width_in: 12, web_width_in: 12, fci_psi: 4000, fc_psi: 5000, strand_count: 4, e_end_in: 8, e_mid_in: 8, loss_percent: 18, live_plf: 500 };

function run(inputs: unknown) {
  const r = runPackCalc(SET, { calc: "struct.prestressed_member", inputs });
  if (!r.ok) throw new Error(r.reason);
  return r.run;
}
const val = (out: ReturnType<typeof run>, key: string) => out.values.find((v) => v.key === key)?.value;
const direct = (inputs: unknown) => prestressedMember(prestressedMemberInputSchema.parse(inputs));

describe("struct.prestressed_member on the calc point", () => {
  it("is a defineCalc plugin in the struct domain, semver, with a JSON schema and the 12DT34 example", () => {
    expect(PRESTRESSED_MEMBER_CALC.info).toMatchObject({ id: "struct.prestressed_member", domain: "struct", codeFamily: null, needsModel: false, version: "1.0.0" });
    expect(PRESTRESSED_MEMBER_CALC.info.inputSchema).toMatchObject({ type: "object" });
  });

  it("example 1, prestress: self weight, elastic shortening and effective force match the hand calc", () => {
    const out = run(DT);
    expect(val(out, "self_weight_plf")).toBe(616.7);
    expect(val(out, "topping_weight_plf")).toBe(450);
    expect(val(out, "aps_in2")).toBe(1.836);
    expect(val(out, "fpj_ksi")).toBe(202.5);
    expect(val(out, "elastic_shortening_ksi")).toBe(13.96);
    expect(val(out, "fpt_ksi")).toBe(188.54);
    expect(val(out, "pi_kip")).toBe(346.2);
    expect(val(out, "fse_ksi")).toBe(162);
    expect(val(out, "pe_kip")).toBe(297.4);
  });

  it("example 1, stresses: transfer at ℓt and along the span; service Class U with the peak at 0.425 L", () => {
    const out = run(DT);
    expect([val(out, "transfer_top_end_psi"), val(out, "transfer_bottom_end_psi"), val(out, "transfer_top_min_psi"), val(out, "transfer_bottom_max_psi")]).toEqual([22, 2114, 20, 2120]);
    expect([val(out, "service_bottom_min_psi"), val(out, "service_bottom_at_ft"), val(out, "service_class")]).toEqual([-352, 25.5, "U"]);
    expect([val(out, "service_top_total_psi"), val(out, "topping_top_total_psi")]).toEqual([635, 233]);
    const r = direct(DT);
    expect(r.section.composite?.ybIn).toBeCloseTo(29.108, 3);
    expect(r.section.composite?.inertiaIn4).toBeCloseTo(90076.7, 0);
    expect(r.transfer.endTopPsi).toBeCloseTo(21.8004, 3);
    expect(r.transfer.interiorTopMinPsi).toBeCloseTo(19.5383, 3);
    expect(r.service.bottomMinPsi).toBeCloseTo(-351.7392, 3);
  });

  it("example 1, strength: governing station 25.5 ft, φMn 1,152.9 vs Mu 932.5 kip·ft; midspan φMn 1,203.1; 1.2 Mcr", () => {
    const out = run(DT);
    expect([val(out, "mu_kip_ft"), val(out, "phi_mn_kip_ft"), val(out, "flexure_at_ft"), val(out, "flexure_ratio"), val(out, "phi_flexure")]).toEqual([932.5, 1152.9, 25.5, 0.809, 0.9]);
    expect(val(out, "fps_ksi")).toBe(267.94);
    expect([val(out, "mcr_kip_ft"), val(out, "min_flexure_ratio")]).toEqual([804.3, 1.246]);
    const s = direct(DT).strength;
    expect(s?.midspanPhiMnKipFt).toBeCloseTo(1203.11, 1);
    expect(s?.midspanMuKipFt).toBeCloseTo(954, 6);
    expect(s?.blockBelowFace).toBe(false);
  });

  it("example 1, shear at h/2 passes, with a warning for minimum stirrups; camber and live deflection", () => {
    const out = run(DT);
    expect([val(out, "vu_kip"), val(out, "phi_vc_kip"), val(out, "shear_ratio")]).toEqual([60.3, 81.7, 0.739]);
    expect([val(out, "camber_release_in"), val(out, "camber_erection_in"), val(out, "camber_final_in")]).toEqual([0.92, 1.61, 0.65]);
    expect([val(out, "live_deflection_in"), val(out, "live_deflection_limit_in")]).toEqual([0.352, 2]);
    expect(out.issues.filter((i) => i.severity === "error")).toEqual([]);
    expect(out.issues.filter((i) => i.severity === "warning").map((i) => i.message)).toEqual([expect.stringContaining("minimum shear reinforcement")]);
    expect([val(out, "transfer_ok"), val(out, "service_ok"), val(out, "flexure_ok"), val(out, "shear_ok"), val(out, "deflection_ok"), val(out, "checks_failed"), val(out, "checks_warned")]).toEqual([true, true, true, true, true, 0, 1]);
  });

  it("every value cites its basis; the steps cite ACI 318-19 clauses; it says it needs licensed review", () => {
    const out = run(DT);
    for (const v of out.values) expect([v.key, v.cite.length > 0]).toEqual([v.key, true]);
    expect(out.citations.some((c) => c.code === "ACI 318" && c.edition === "2019" && c.clause === "20.3.2.3.1")).toBe(true);
    expect(out.citations.some((c) => c.code === "PCI Design Handbook" && c.edition === "8th")).toBe(true);
    expect(out.steps.map((s) => s.label)).toEqual(["Section and loads", "Prestress", "Stresses at transfer", "Stresses at service", "Flexural strength", "Minimum flexural strength", "Shear at h/2", "Camber and deflection", "Checks"]);
    expect(out.issues.some((i) => i.severity === "info" && i.message.includes("licensed structural engineer has not reviewed"))).toBe(true);
    const checks = direct(DT).checks.map((c) => [c.key, c.status, c.clause]);
    expect(checks).toContainEqual(["transfer_interior_tension", "pass", "24.5.3.2, Table 24.5.3.2"]);
    expect(checks).toContainEqual(["service_class", "pass", "24.5.2.1, Table 24.5.2.1"]);
    expect(checks).toContainEqual(["flexure", "pass", "20.3.2.3.1; 22.2; φ 21.2.2"]);
  });

  it("example 2, rectangular beam with straight strands: φMn at midspan, camber, and a transfer-tension warning", () => {
    const r = direct(RECT);
    expect(r.prestress.profile).toBe("straight");
    expect(r.section.composite).toBeNull();
    expect(r.prestress.elasticShorteningKsi).toBeCloseTo(5.8554, 3);
    expect(r.prestress.piKip).toBeCloseTo(120.3465, 3);
    expect(r.strength?.fpsKsi).toBeCloseTo(256.9873, 3);
    expect(r.strength?.aIn).toBeCloseTo(3.0838, 3);
    expect(r.strength?.phiMnKipFt).toBeCloseTo(217.7263, 3);
    expect(r.strength?.atFt).toBe(15);
    expect(r.deflection.prestressCamberIn).toBeCloseTo(0.31297, 4);
    expect(r.deflection.releaseNetIn).toBeCloseTo(0.20326, 4);
    expect(r.deflection.finalNetIn).toBeCloseTo(0.47055, 4);
    const t = r.checks.find((c) => c.key === "transfer_interior_tension");
    expect(t).toMatchObject({ status: "warn", atFt: 2.25 });
    expect(t?.demand).toBeCloseTo(320.311, 2);
    expect(r.checks.find((c) => c.key === "transfer_end_tension")?.demand).toBeCloseTo(326.995, 2);
    const out = run(RECT);
    expect(out.issues.some((i) => i.severity === "warning" && i.message.includes("24.5.3.2.1"))).toBe(true);
  });

  it("a member that fails is a result with error issues, not a throw", () => {
    const out = run({ ...DT, strand_count: 6, live_plf: 1500 });
    expect(val(out, "flexure_ok")).toBe(false);
    expect(out.issues.some((i) => i.severity === "error" && i.message.startsWith("Strength: Mu ≤ φMn"))).toBe(true);
    const tooLow = run({ ...DT, jacking_ratio: 0.6, loss_percent: 30 });
    expect(tooLow.issues.some((i) => i.severity === "error" && i.message.includes("fse ≥ 0.5 fpu"))).toBe(true);
  });

  it("refuses impossible members in words: a loss under elastic shortening, a topping with no strength, a strand outside the section", () => {
    expect(() => direct({ ...DT, loss_percent: 5 })).toThrow(PrestressedMemberInputError);
    expect(run({ ...DT, loss_percent: 5 }).issues[0]?.message).toMatch(/less than the elastic shortening alone .* at least 6\.9%/);
    expect(run({ ...DT, topping_fc_psi: undefined }).issues[0]?.message).toBe("A topping needs its strength: give topping_fc_psi");
    expect(run({ ...DT, e_mid_in: 25 }).issues[0]?.message).toContain("below the bottom of the section");
    expect(runPackCalc(SET, { calc: "struct.prestressed_member", inputs: { span_ft: 60 } }).ok).toBe(false);
  });
});

describe("struct.prestressed_member as a live sheet block", () => {
  // The synthetic two-bay roof frame: B3 spans 30 ft on line 3 and carries half a 25 ft bay of 20 psf roof live load (250 plf).
  const model = twoBayFrame();
  const { span_ft: _span, live_plf: _live, ...options } = DT;
  const place = (request: Parameters<typeof placeCalcSheet>[2]) => withPackSet(SET, () => placeCalcSheet(model, PRESTRESSED_MEMBER_SHEET_ID, request, { tables: { table: () => null }, limits: {} }));

  it("prints governing stations in the project units without changing calculation values", () => {
    const imperial = place({ options: DT });
    const metric = withPackSet(SET, () => placeCalcSheet({ ...model, settings: { ...model.settings, unitSystem: "metric" } }, PRESTRESSED_MEMBER_SHEET_ID, { options: DT }, { tables: { table: () => null }, limits: {} }));
    if ("refused" in imperial) throw new Error(imperial.refused);
    if ("refused" in metric) throw new Error(metric.refused);
    expect(metric.evaluation.values).toEqual(imperial.evaluation.values);
    expect(imperial.spec.inputs.find((i) => i.key === "mu")?.basis).toBe("1.2D + 1.6L at 25.5 ft");
    // 25.5 ft = 7772.4 mm. Shear is checked 18.5 in from the support (469.9 mm).
    expect(metric.spec.inputs.find((i) => i.key === "mu")?.basis).toMatch(/^1\.2D \+ 1\.6L at 7\s?772 mm$/);
    expect(metric.spec.inputs.find((i) => i.key === "vu")?.basis).toBe("At 470 mm from the support");
    expect(metric.spec.sections?.[0]?.headers[4]).toBe("At");
    expect(metric.spec.sections?.[0]?.rows.find((r) => r[0]?.startsWith("Shear: Vu"))?.[4]).toBe("470 mm");
    expect(metric.spec.sections?.[0]?.rows.find((r) => r[0]?.startsWith("Strength: Mu"))?.[4]).toMatch(/^7\s?772 mm$/);
  });

  it("reads the span from the subject beam and the live load from the gravity load path", () => {
    const placed = place({ subjectId: "B3" as never, options });
    if ("refused" in placed) throw new Error(placed.refused);
    const v = placed.evaluation.values;
    expect([v.span, v.live]).toEqual([30, 250]);
    expect(placed.spec.inputs.find((i) => i.key === "live")?.basis).toContain("gravity load path");
    expect(placed.spec.inputs.find((i) => i.key === "span")?.basis).toBe("Plan length of B3");
    // Same member as the calc run with those two inputs: one method behind the block and the script.
    const r = direct({ ...options, span_ft: 30, live_plf: 250 });
    expect(v.mu).toBeCloseTo(Math.round((r.strength?.muKipFt ?? 0) * 1000) / 1000, 6);
    expect(v.flexure_ratio).toBeCloseTo((r.strength?.muKipFt ?? 0) / (r.strength?.phiMnKipFt ?? 1), 4);
    expect(v.passes).toBe(r.checks.some((c) => c.status === "fail") ? 0 : 1);
    expect(placed.spec.sections?.[0]?.rows.map((row) => row[0])).toContain("Strength: Mu ≤ phi Mn");
    expect(placed.spec.citations.some((c) => c.note?.includes("licensed structural engineer"))).toBe(true);
  });

  it("a typed live_plf wins over the load path; a beam with a point load says the point load isn't in the check", () => {
    const typed = place({ subjectId: "B3" as never, options: { ...options, live_plf: 480 } });
    if ("refused" in typed) throw new Error(typed.refused);
    expect(typed.evaluation.values.live).toBe(480);
    const b2 = place({ subjectId: "B2" as never, options });
    if ("refused" in b2) throw new Error(b2.refused);
    expect(b2.spec.inputs.find((i) => i.key === "live")?.basis).toContain("RTU-1");
  });

  it("without a subject it takes span_ft from the options; with neither, or a column as subject, it refuses in words", () => {
    const ok = place({ options: DT });
    if ("refused" in ok) throw new Error(ok.refused);
    expect(ok.evaluation.values.span).toBe(60);
    expect(place({ options })).toMatchObject({ refused: expect.stringContaining("span_ft") });
    expect(place({ subjectId: "C1A" as never, options })).toMatchObject({ refused: expect.stringContaining("isn't a beam") });
  });
});
