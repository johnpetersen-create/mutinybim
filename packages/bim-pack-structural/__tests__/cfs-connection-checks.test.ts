/**
 * @jest-environment node
 *
 * Braces, bearings, stiffeners, strap joints and stud ends. The expected numbers are in
 * docs/review/cfs-verification/connections.json, worked out by a separate script that reads none of this code, or are
 * arithmetic written here.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  cfsBearingSchema, cfsBracingSchema, cfsConnectorSchema, cfsMemberSchema, cfsScrewSchema, cfsSpansSchema, checkCfsBearing, checkCfsBracing, checkCfsConnector, checkCfsMember, checkCfsScrews, checkCfsSpans,
  parseCfsDesignation, type CfsBearingInput, type CfsBracingInput, type CfsCheck, type CfsScrewInput, type CfsShape, type CfsSpansInput,
} from "../src";
import { cfsFlats } from "../src/cfs/cfs-section";
import { worstBraceForce } from "../src/cfs/cfs-bracing";
import { cripplingCase, webCrippling, type CfsStrength, type CripplingCase } from "../src/cfs/cfs-strength";
import { fullStiffener, stiffenedBearing, thinStiffener, clipAngleStiffener, cfsClipAngleSchema, cfsStiffenerSchema } from "../src/cfs/cfs-stiffener";
import { DESIGN, floor, FT, read } from "./fixtures/steel-deck";

type Force = [number, number][];
interface Worked {
  braces: Record<"uniform" | "uneven" | "pushed" | "column" | "wall", Force>; stiffness: Record<"asd" | "lrfd" | "leaning", number>;
  crippling: Record<string, Record<"end1" | "in1" | "end2" | "in2" | "loose", number>>; thin: Record<"interior" | "end" | "half", number>; full: Record<"interior" | "end" | "tall" | "tallInterior", number>; clip: number; rupture: Record<"row" | "stepped" | "wide", number>;
}
const json = (file: string): unknown => JSON.parse(readFileSync(join(__dirname, "../../../docs/review/cfs-verification", file), "utf8"));
const W = json("connections.json") as Worked;
const REF = json("results.json") as { sections: Record<string, { dimensions: Record<string, number>; fyKsi: number }> };
const S = "Synthetic";
const shape = (name: string): CfsShape => { const p = parseCfsDesignation("600S250-54", REF.sections[name]?.dimensions ?? {}); if (!p.ok) throw new Error(p.reason); return p.shape; };
const plain = (name: string): CfsShape => { const p = parseCfsDesignation(name, {}); if (!p.ok) throw new Error(p.reason); return p.shape; };
const nominal = (x: CfsStrength) => (x.ok ? x.nominal : NaN);
const near = (got: number, want: number, part = 1e-3) => expect(Math.abs(got / want - 1)).toBeLessThan(part);
const find = (r: { readonly checks: readonly CfsCheck[] }, key: string) => r.checks.find((c) => c.key === key);
function ok<T extends object>(r: T): Exclude<T, { readonly refused: string }> { if ("refused" in r) throw new Error(String(r.refused)); return r as Exclude<T, { readonly refused: string }>; }
const refused = (r: object) => ("refused" in r ? String(r.refused) : "");
const stated = { fyKsi: 50, fuKsi: 65, materialSource: S, method: "ASD" as const, combination: S, loadSource: S };

describe("braces (S100 C2, S240 B2.6 and B3.4.1)", () => {
  const dims = (name: string) => ({ designation: "600S250-54", dimensions: { ...REF.sections[name]?.dimensions, source: S } });
  const brace = { kind: S, strengthLb: 500, connectionLb: 400, stiffnessLbPerIn: 2000, membersPerAnchor: 3, anchorLb: 900, holds: true, source: S };
  const run = (name: string, more: Partial<CfsBracingInput>) => ok(checkCfsBracing(cfsBracingSchema.parse({ ...dims(name), method: "ASD", combination: S, loadSource: S, rule: "both_flanges", lengthFt: 16, bracesFt: [8], brace, ...more })));
  const both = (r: ReturnType<typeof run>) => r.braces.map((b) => [b.topLb, b.bottomLb]);
  const match = (r: ReturnType<typeof run>, want: Force) => { expect(r.braces).toHaveLength(want.length); both(r).forEach((b, i) => b.forEach((v, k) => near(v, want[i]?.[k] ?? NaN))); };

  it("holds what a separate working says", () => {
    match(run("800S162-54", { bracesFt: [4, 8, 12], uniformPlf: 120 }), W.braces.uniform);
    match(run("800S162-54", { lengthFt: 15, bracesFt: [9, 4], uniformPlf: 90, points: [[3, 400], [6, 250], [8.9, 300], [14.5, 200]].map(([atFt, loadLb]) => ({ atFt: atFt ?? 0, loadLb: loadLb ?? 0 })) }), W.braces.uneven);
    match(run("1000S200-97", { lengthFt: 12, bracesFt: [6], uniformPlf: 150, offsetIn: 0.5, acrossPlf: 20 }), W.braces.pushed);
    match(run("362S162-43", { lengthFt: 9, bracesFt: [3, 6], axialLb: 2400 }), W.braces.column);
    match(run("600S162-54", { rule: "wall", lengthFt: 10, bracesFt: [5], uniformPlf: 40, axialLb: 3000 }), W.braces.wall);
  });
  it("asks for a compressed member's stiffness, more in ASD, and more of a brace that leans", () => {
    const column = { lengthFt: 9, bracesFt: [3, 6], axialLb: 2400 };
    near(run("362S162-43", column).stiffnessLbPerIn, W.stiffness.asd);
    near(run("362S162-43", { ...column, method: "LRFD" }).stiffnessLbPerIn, W.stiffness.lrfd);
    const leaning = run("362S162-43", { ...column, brace: { ...brace, angleDeg: 30 } });
    near(leaning.stiffnessLbPerIn, W.stiffness.leaning);
    near(leaning.forceLb, 24 / Math.cos(Math.PI / 6));
    expect(find(run("362S162-43", { ...column, brace: { ...brace, stiffnessLbPerIn: 799 } }), "stiffness")).toMatchObject({ status: "over" });
    // A beam in bending alone has no stiffness to meet.
    expect(find(run("362S162-43", { uniformPlf: 50 }), "stiffness")).toBeUndefined();
  });
  it("takes a column's stiffness from its shortest space", () => {
    const at = (bracesFt: number[]) => run("362S162-43", { lengthFt: 9, bracesFt, axialLb: 2400 }).stiffnessLbPerIn;
    near(at([2, 6]), 1.5 * at([3, 6]), 1e-9);
  });
  it("gathers along the line to where it is anchored, and fails there first", () => {
    const r = run("800S162-54", { bracesFt: [4, 8, 12], uniformPlf: 120, brace: { ...brace, membersPerAnchor: 20 } });
    near(r.gatheredLb ?? 0, 20 * (W.braces.uniform[0]?.[0] ?? 0));
    expect(find(r, "strength")).toMatchObject({ status: "ok" });
    expect(find(r, "anchor")).toMatchObject({ status: "over" });
    expect(r.passes).toBe(false);
  });
  it("counts nothing for a piece that is only drawn", () => {
    const r = run("800S162-54", { uniformPlf: 120, brace: { kind: "blocking as drawn", source: S } });
    expect(r).toMatchObject({ passes: false, complete: false });
    for (const key of ["holds", "strength", "connection", "anchor"]) expect(find(r, key)).toMatchObject({ status: "not_checked" });
    // Each part by itself is as open as all of them.
    for (const key of ["holds", "strengthLb", "connectionLb", "membersPerAnchor", "anchorLb"]) {
      const { [key as "holds"]: _gone, ...rest } = brace;
      expect(run("800S162-54", { uniformPlf: 120, brace: rest })).toMatchObject({ passes: false, complete: false });
    }
  });
  it("splits a load between braces at 0.3 of the space and nothing at the next brace", () => {
    const at = (atFt: number) => run("800S162-54", { points: [{ atFt, loadLb: 1000 }] }).forceLb;
    const all = at(8);
    near(at(8 - 0.299 * 8), all);
    expect(at(10.4)).toBeCloseTo(all, 8);
    near(at(8 - 0.31 * 8) / all, 1.4 * 0.69);
    expect(at(0)).toBeCloseTo(0, 6);
  });
  it("finds the critical brace between two point loads, including coincident full-share limits", () => {
    const name = "800S162-54";
    const at = (a: number, b: number) => worstBraceForce(shape(name), 0, [{ atFt: b, lb: 1000 }, { atFt: a, lb: 1000 }], 96);
    const one = run(name, { points: [{ atFt: 8, loadLb: 1000 }] }).forceLb;
    // Both are within 0.3 spacings of the brace at 8 ft. Testing only at 6 or 10 ft would count just 1.7 loads.
    expect(at(6, 10)).toBeCloseTo(2 * one, 8);
    expect(at(5.6, 10.4)).toBeCloseTo(2 * one, 8);
    // 0.75 spacings apart, the second load is 0.45 spacings away where the first just counts in full.
    expect(at(5, 11)).toBeCloseTo((1 + 1.4 * 0.55) * one, 8);
    expect(at(0, 16)).toBeCloseTo(one, 8);
  });
  it("holds a deck-braced joist's other flange every 8 ft, and in 2020 only where the members are near enough", () => {
    const deck = { detail: S, meets: true as const };
    const far = (more: Partial<CfsBracingInput>) => run("800S162-54", { rule: "far_flange", uniformPlf: 60, deck, ...more });
    expect(far({})).toMatchObject({ passes: true, complete: true });
    expect(both(far({}))[0]?.[0]).toBe(0);
    expect(find(far({ lengthFt: 18, bracesFt: [9] }), "spacing")).toMatchObject({ status: "over" });
    expect(far({ deck: undefined })).toMatchObject({ passes: false, complete: false });
    expect(find(far({ edition: "2020" }), "member_spacing")).toMatchObject({ status: "not_checked" });
    expect(find(far({ edition: "2020", deck: { ...deck, memberSpacingIn: 24 } }), "member_spacing")).toMatchObject({ status: "ok", clause: expect.stringContaining("S240-20") });
    expect(find(far({ edition: "2020", deck: { ...deck, memberSpacingIn: 24.1 } }), "member_spacing")).toMatchObject({ status: "over" });
    for (const c of far({ edition: "2020", deck: { ...deck, memberSpacingIn: 16 } }).checks) expect(c.clause).not.toMatch(/S240-15/);
  });
  it("refuses what the rules are not for", () => {
    const no = (more: object) => refused(checkCfsBracing(cfsBracingSchema.parse({ designation: "800S162-54", method: "ASD", combination: S, loadSource: S, rule: "both_flanges", lengthFt: 16, bracesFt: [8], uniformPlf: 60, brace, ...more })));
    expect(no({ designation: "800T125-54" })).toMatch(/no lips/);
    expect(no({ uniformPlf: 0 })).toMatch(/no load/);
    expect(no({ bracesFt: [16] })).toMatch(/end/);
    expect(no({ points: [{ atFt: 17, loadLb: 10 }] })).toMatch(/past/);
    expect(no({ rule: "far_flange", axialLb: 10 })).toMatch(/bending/);
    expect(no({ rule: "far_flange", acrossPlf: 10 })).toMatch(/deck/);
  });
});

describe("a web at a bearing (S100 G5)", () => {
  const CASES: [keyof Worked["crippling"][string], CripplingCase][] = [["end1", "end-one-flange"], ["in1", "interior-one-flange"], ["end2", "end-two-flange"], ["in2", "interior-two-flange"]];
  it.each(Object.keys(REF.sections))("%s: the four cases as a separate working has them", (name) => {
    const s = shape(name), m = { fyKsi: REF.sections[name]?.fyKsi ?? 0, fuKsi: 70 }, want = W.crippling[name];
    for (const [key, at] of CASES) if (!(key === "in2" && s.depthIn < 4.5)) near(nominal(webCrippling(s, m, 3.5, at)), want?.[key] ?? NaN, 1e-6);
    near(nominal(webCrippling(s, m, 3.5, "end-one-flange", { loose: true })), want?.loose ?? NaN, 1e-6);
  });
  it("says which case it is by 1.5 webs each way, and never picks a stronger one than was tested", () => {
    const s = plain("800S162-54"), h = cfsFlats(s).web;
    const [under, over] = [1.5 * h - 0.01, 1.5 * h + 0.01];
    expect(cripplingCase(s, { endIn: under })).toBe("end-one-flange");
    expect(cripplingCase(s, { endIn: over })).toBe("interior-one-flange");
    expect(cripplingCase(s, { endIn: under, oppositeIn: over })).toBe("end-one-flange");
    expect(cripplingCase(s, { endIn: under, oppositeIn: under })).toBe("end-two-flange");
    expect(cripplingCase(s, { endIn: 100, oppositeIn: under })).toBe("interior-two-flange");
    // Table G5-2 was tested with 2.5 webs of member past the bearing, and on webs 4-1/2 in deep.
    expect(cripplingCase(s, { endIn: 2.5 * h - 0.01, oppositeIn: 0 })).toBe("end-two-flange");
    expect(cripplingCase(s, { endIn: 2.5 * h + 0.01, oppositeIn: 0 })).toBe("interior-two-flange");
    expect(cripplingCase(s, { endIn: over, oppositeIn: 0 }, true)).toBe("interior-two-flange");
    expect(cripplingCase(plain("362S162-54"), { endIn: 100, oppositeIn: 0 })).toBe("end-two-flange");
  });
  it("does not cover holes between two loads, in a pair or alone", () => {
    const hole = { depthIn: 1.5, lengthIn: 4, spacingIn: 24, endClearIn: 12 };
    for (const builtUp of [true, false]) expect(webCrippling(plain("800S162-54"), stated, 3.5, "end-two-flange", { hole, builtUp })).toMatchObject({ ok: false, clause: "G6" });
  });
});

describe("stiffeners (S100 F5, S240 B2.5.1)", () => {
  const m = { fyKsi: 50, fuKsi: 65 };
  const piece = (more: object = {}) => cfsStiffenerSchema.parse({ designation: "362S162-43", fyKsi: 33, lengthIn: 7.75, fasteners: 4, firstFastenerIn: 1.5, fullBearing: true, source: S, ...more });
  // The stiffener's own corners are as the program takes them where nobody states them, a hair off the reference section's.
  it("F5.2: a thin piece of stud where loads press on both flanges", () => {
    const joist = shape("800S162-54");
    near(nominal(thinStiffener(joist, m, 1.5, "interior-two-flange", piece())), W.thin.interior, 0.01);
    near(nominal(thinStiffener(joist, m, 1.5, "end-two-flange", piece())), W.thin.end, 0.01);
    const half = thinStiffener(joist, m, 1.5, "end-two-flange", piece({ fullBearing: false }));
    near(nominal(half), W.thin.half, 0.01);
    expect(half).toMatchObject({ safety: 1.7, phi: 0.9 });
  });
  it.each<[string, object, RegExp]>([
    ["two fasteners", { fasteners: 2 }, /at least 3/], ["a fastener too near the flange", { firstFastenerIn: 0.9 }, /eighth/], ["a short piece", { lengthIn: 7.6 }, /3\/8/], ["a shallow piece", { designation: "250S162-43" }, /3\.5/], ["a piece too thin", { designation: "362S162-30" }, /0\.0329/],
  ])("F5.2 does not cover %s", (_n, more, why) => {
    const r = thinStiffener(plain("800S162-54"), m, 1.5, "end-two-flange", piece(more));
    expect(r.ok ? "" : r.reason).toMatch(why);
  });
  it("F5.2 does not cover a load on one flange, or a bearing under 1-1/2 in", () => {
    expect(thinStiffener(plain("800S162-54"), m, 1.5, "end-one-flange", piece()).ok).toBe(false);
    expect(thinStiffener(plain("800S162-54"), m, 1.49, "end-two-flange", piece()).ok).toBe(false);
  });
  it("F5.1: a piece thick enough to yield, with its strip of web, crushing or as a short column", () => {
    const [big, six] = [shape("1000S200-97"), piece({ designation: "350S162-97", lengthIn: 9.5, fitted: true })];
    near(nominal(fullStiffener(big, m, "interior-one-flange", six)), W.full.interior, 0.01);
    near(nominal(fullStiffener(big, m, "end-one-flange", six)), W.full.end, 0.01);
    const tall = fullStiffener(big, m, "end-one-flange", { ...six, lengthIn: 90 });
    near(nominal(tall), W.full.tall, 0.01);
    expect(tall).toMatchObject({ mode: expect.stringMatching(/column/), safety: 2, phi: 0.85 });
    expect(fullStiffener(big, m, "end-one-flange", { ...six, fitted: false })).toMatchObject({ ok: false, open: true });
    // Away from an end the strip of web is wider, and shows only where the piece is tall.
    near(nominal(fullStiffener(big, m, "interior-one-flange", { ...six, lengthIn: 90 })), W.full.tallInterior, 0.01);
    // The strip that goes with it: 25 thicknesses, less where the piece is short. (0.0024 x 9.5 / 0.1017 + 0.72) x 25 x 0.1017.
    expect(fullStiffener(big, m, "interior-one-flange", six)).toMatchObject({ notes: [expect.stringMatching(/with 2\.40 in/)] });
    // A web 44 times as wide as it is thick, where 38 is the most at 33 ksi.
    expect(fullStiffener(big, m, "end-one-flange", { ...six, designation: "350S162-68" }).ok).toBe(false);
    // Its flats are too slender at 50 ksi to reach yield.
    expect(fullStiffener(big, m, "end-one-flange", { ...six, designation: "600S250-54", fyKsi: 50 }).ok).toBe(false);
  });
  it("B2.5.1: a clip angle at a rim track, only inside its tested range", () => {
    const angle = (more: object = {}) => cfsClipAngleSchema.parse({ legIn: 1.5, thicknessIn: 0.0566, fyKsi: 33, lengthIn: 9.75, screwNo: 8, screwsPerLeg: 3, rim: { designation: "1000T125-54", fyKsi: 50, source: S }, source: S, ...more });
    const r = clipAngleStiffener(shape("1000S200-97"), m, 1.5, angle());
    near(nominal(r), W.clip, 1e-6);
    expect(r).toMatchObject({ safety: 1.8, phi: 0.85 });
    for (const more of [{ legIn: 2 }, { thicknessIn: 0.0299 }, { fyKsi: 55 }, { lengthIn: 9.5 }, { screwNo: 6 }, { screwsPerLeg: 4 }, { thicknessIn: 0.0713 }]) expect(clipAngleStiffener(shape("1000S200-97"), m, 1.5, angle(more)).ok).toBe(false);
    expect(clipAngleStiffener(shape("1000S200-97"), m, 1.5, angle({ thicknessIn: 0.0713, screwNo: 10 })).ok).toBe(true);
    expect(clipAngleStiffener(plain("600S162-54"), m, 1.5, angle()).ok).toBe(false);
  });
  it("picks between two rules in the method used", () => {
    const joist = shape("800S162-54"), thin = nominal(thinStiffener(joist, m, 1.5, "end-two-flange", piece()));
    // 4.5% stronger before factors: 1.75 against 1.70 leaves it ahead, 0.85 against 0.90 leaves it behind.
    const bare: CfsStrength = { ok: true, nominal: 1.045 * thin, safety: 1.75, phi: 0.85, mode: "bare", clause: "G5", notes: [] };
    const pick = (method: "ASD" | "LRFD") => stiffenedBearing(joist, m, 1.5, "end-two-flange", piece(), bare, method);
    expect([pick("ASD"), pick("LRFD")]).toMatchObject([{ clause: "G5" }, { clause: "F5.2, G5" }]);
  });
  it("is never less than the bare web, divides by the method's own factor, and says why a piece is not counted", () => {
    const at = (more: Partial<CfsBearingInput>) => ok(checkCfsBearing(cfsBearingSchema.parse({ ...stated, designation: "800S162-54", loadLb: 1000, bearingIn: 1.5, endIn: 0, oppositeIn: 0, ...more })));
    const [bare, held] = [at({}), at({ stiffener: piece() })];
    near(find(bare, "bearing")?.capacity ?? 0, nominal(webCrippling(plain("800S162-54"), m, 1.5, "end-two-flange")) * 1000 / 1.75, 1e-9);
    near(find(at({ method: "LRFD" }), "bearing")?.capacity ?? 0, nominal(webCrippling(plain("800S162-54"), m, 1.5, "end-two-flange")) * 1000 * 0.85, 1e-9);
    expect(find(held, "bearing")?.capacity ?? 0).toBeGreaterThan(3 * (find(bare, "bearing")?.capacity ?? 0));
    const bad = find(at({ stiffener: piece({ fasteners: 1 }) }), "bearing");
    expect(bad).toMatchObject({ capacity: find(bare, "bearing")?.capacity, how: expect.stringMatching(/not counted.*at least 3/) });
    expect(at({ oppositeIn: "none" }).at).toBe("end-one-flange");
    expect(find(at({ count: 2 }), "bearing")?.capacity).toBeCloseTo(2 * (find(bare, "bearing")?.capacity ?? 0), 6);
    expect(at({ endIn: 60, oppositeIn: "none", hole: { depthIn: 1.5, lengthIn: 4, spacingIn: 24, endClearIn: 12 } }).complete).toBe(false);
  });
});

describe("loads at a place on a beam", () => {
  const beam = (more: Partial<CfsSpansInput> = {}) => ok(checkCfsSpans(cfsSpansSchema.parse({ ...stated, designation: "1000S162-68", spansFt: [12, 12], bearingIn: 3.5, steadyPlf: 20, braces: { topIn: "held", bottomIn: "held", source: S }, service: { steadyPlf: 20, spanOver: 240, source: S }, points: [{ atFt: 6, loadLb: 600, bearingIn: 1.625 }], ...more })));
  it("checks the web under each, and leaves it open where nobody says how it bears", () => {
    near(beam().checks.find((c) => c.label.startsWith("Load on the web"))?.capacity ?? 0, nominal(webCrippling(plain("1000S162-68"), stated, 1.625, "interior-one-flange")) * 1000 / 1.65, 1e-6);
    expect(beam()).toMatchObject({ complete: true });
    const quiet = beam({ points: [{ atFt: 6, loadLb: 600 }] });
    expect(quiet).toMatchObject({ complete: false, passes: false });
    expect(quiet.checks.find((c) => c.label.startsWith("Load on the web"))).toMatchObject({ status: "not_checked", how: expect.stringMatching(/bearingIn/) });
    expect(beam({ points: [{ atFt: 6, loadLb: 600, bearingIn: "web" }] }).checks.some((c) => c.label.startsWith("Load on the web"))).toBe(false);
  });
  it("takes the support as pressed from both sides only where the load is within 1.5 webs of it", () => {
    const h = cfsFlats(plain("1000S162-68")).web;
    const at = (clear: number) => beam({ points: [{ atFt: 12 - (1.75 + 1.625 / 2 + clear) / 12, loadLb: 100, bearingIn: 1.625 }] }).checks.find((c) => /Reaction on the web, support 2/.test(c.label))?.capacity ?? 0;
    near(at(1.5 * h + 0.05), nominal(webCrippling(plain("1000S162-68"), stated, 3.5, "interior-one-flange")) * 1000 / 1.65, 1e-6);
    near(at(1.5 * h - 0.05), nominal(webCrippling(plain("1000S162-68"), stated, 3.5, "interior-two-flange")) * 1000 / 1.75, 1e-6);
  });
  it("counts a stiffener at the support it stands at and no other", () => {
    const stiffener = { designation: "250S162-97", fyKsi: 50, lengthIn: 9.75, fasteners: 4, firstFastenerIn: 1.5, fullBearing: true, fitted: true, source: S };
    const reaction = (r: ReturnType<typeof beam>, n: number) => r.checks.find((c) => c.label.startsWith(`Reaction on the web, support ${n}`))?.capacity ?? 0;
    const [bare, held] = [beam(), beam({ stiffeners: [{ ...stiffener, support: 2 }] })];
    expect(reaction(held, 2)).toBeGreaterThan(reaction(bare, 2));
    expect(reaction(held, 1)).toBe(reaction(bare, 1));
  });
});

describe("screws (S100 J4 and J6.2, S240 B1.5.1.3)", () => {
  const joint = (more: Partial<CfsScrewInput> = {}) => { const r = ok(checkCfsScrews(cfsScrewSchema.parse({ head: { thicknessIn: 0.0451, fyKsi: 50, fuKsi: 65 }, far: { thicknessIn: 0.0566, fyKsi: 50, fuKsi: 65 }, screw: { size: "No. 10", diameterIn: 0.19, nominalShearLb: 1400, source: S }, count: 4, shearLb: 500, spacingIn: 0.75, edgeIn: 0.6, loadSource: S, method: "ASD", ...more }))); return { ...r, at: (key: string) => r.joint.find((c) => c.key === key) }; };
  it("counts 80% of screws from 2 to 3 diameters apart in light framing only, and none nearer", () => {
    const full_ = joint({ spacingRule: "framing" }).capacity ?? 0;
    near((joint({ spacingRule: "framing", spacingIn: 0.569 }).capacity ?? 0) / full_, 0.8, 1e-9);
    near((joint({ spacingRule: "framing", spacingIn: 0.571 }).capacity ?? 0) / full_, 1, 1e-9);
    near((joint({ spacingRule: "framing", spacingIn: 0.38 }).capacity ?? 0) / full_, 0.8, 1e-9);
    expect(joint({ spacingRule: "framing", spacingIn: 0.37 }).at("spacing")).toMatchObject({ status: "over" });
    // S100 itself asks for three diameters and gives no part.
    expect(joint({ spacingIn: 0.569 }).at("spacing")).toMatchObject({ status: "over", clause: "J4.1" });
    // One screw has no neighbour.
    near((joint({ spacingRule: "framing", count: 1, spacingIn: 0.4 }).capacity ?? 0) / full_, 0.25, 1e-9);
  });
  it("asks for three diameters toward the end the load pushes to in light framing", () => {
    expect(joint({ spacingRule: "framing", endIn: 0.56 }).at("end")).toMatchObject({ status: "over", clause: expect.stringContaining("B1.5.1.3.1") });
    expect(joint({ spacingRule: "framing", endIn: 0.58 }).at("end")).toMatchObject({ status: "ok" });
    expect(joint({ endIn: 0.56 }).at("end")).toBeUndefined();
  });
  it("tells the strap's own yielding and rupture from its screws", () => {
    const strap = { of: "head" as const, widthIn: 2, across: 2 };
    const r = joint({ strap });
    near(r.at("strap_yield")?.capacity ?? 0, (2 * 0.0451 * 50 * 1000) / 1.67, 1e-9);
    near(r.at("strap_rupture")?.capacity ?? 0, (W.rupture.row * 1000) / 3, 1e-6);
    near(joint({ strap, method: "LRFD" }).at("strap_rupture")?.capacity ?? 0, W.rupture.row * 1000 * 0.5, 1e-6);
    near(joint({ strap: { of: "head", widthIn: 3, across: 3, staggered: { steps: 2, alongIn: 0.75, acrossIn: 0.75 } } }).at("strap_rupture")?.capacity ?? 0, (W.rupture.stepped * 1000) / 3, 1e-6);
    expect(joint({ strap: { of: "head", widthIn: 0.5, across: 3 } }).at("strap_rupture")).toMatchObject({ status: "unsupported" });
    expect(joint({ strap, head: { thicknessIn: 0.0451, fuKsi: 65 } })).toMatchObject({ complete: false, passes: false });
    // Weak in the strap alone: the joint fails though each screw holds.
    const narrow = joint({ strap: { of: "head", widthIn: 0.6, across: 1 }, shearLb: 700 });
    expect(narrow.status).toBe("ok");
    expect(narrow.passes).toBe(false);
  });
});

describe("a stud's ends", () => {
  const member = (end: object, more: object = {}) => { const r = ok(checkCfsMember(cfsMemberSchema.parse({ designation: "362S162-43", ...stated, lengthFt: 9, lyIn: 48, ltIn: 48, bracingSource: S, axialLb: 0, uniformPlf: 30, end, ...more }))); return r.checks.find((c) => c.key.startsWith("end")); };
  const track = { kind: "track", thicknessIn: 0.0451, fuKsi: 65, place: "interior", flangeIn: 1.25 };
  it("holds in track only with steel and screws like those tested, in both editions", () => {
    for (const edition of ["2015", "2020"]) {
      const at = (more: object) => member({ ...track, ...more }, { edition });
      expect(at({ fyKsi: 50, screwNo: 8 })).toMatchObject({ status: "ok", how: expect.stringMatching(/No\. 8 screws to both/) });
      expect(at({ fyKsi: 57 })).toMatchObject({ status: "unsupported", how: expect.stringMatching(/33 to 50 ksi/) });
      expect(at({ screwNo: 6 })).toMatchObject({ status: "unsupported", how: expect.stringMatching(/No\. 6/) });
      expect(at({ flangeIn: 2.5 })).toMatchObject({ status: "unsupported" });
      expect(member({ ...track, thicknessIn: 0.0713, screwNo: 10 }, { edition, designation: "362S162-68" })).toMatchObject({ status: "unsupported", how: expect.stringMatching(/No\. 12/) });
      expect(member({ ...track, thicknessIn: 0.0713, screwNo: 12 }, { edition, designation: "362S162-68" })).toMatchObject({ status: "ok" });
    }
  });
  it("drops to S100's row for loose flanges where one flange isn't screwed, and to half of it beside an opening", () => {
    const loose = nominal(webCrippling(plain("362S162-43"), stated, 1.25, "end-one-flange", { loose: true })) * 1000 / 1.85;
    near(member({ ...track, fastened: "one_flange" })?.capacity ?? 0, loose, 1e-6);
    near(member({ ...track, fastened: "one_flange", place: "opening_lips" })?.capacity ?? 0, loose / 2, 1e-6);
    near(member({ ...track, fastened: "one_flange" }, { method: "LRFD" })?.capacity ?? 0, loose * 1.85 * 0.8, 1e-6);
    expect(member({ ...track, fastened: "one_flange", thicknessIn: 0.0346 })).toMatchObject({ status: "unsupported" });
  });
  it("needs No. 10 screws and half its effective length past the stud in slip track", () => {
    const slip = { kind: "slip_track", thicknessIn: 0.0566, fyKsi: 50, legIn: 2.5, gapIn: 0.75, studSpacingIn: 16 };
    const base = member(slip);
    expect(base).toMatchObject({ status: "ok", how: expect.stringMatching(/past the stud/) });
    expect(member({ ...slip, screwNo: 8 })).toMatchObject({ status: "unsupported" });
    expect(member({ ...slip, screwNo: 10, endClearIn: 12 })).toMatchObject({ status: "ok", capacity: base?.capacity });
    expect(member({ ...slip, endClearIn: 1 })).toMatchObject({ status: "unsupported", how: expect.stringMatching(/half of its effective length/) });
  });
});

describe("a member", () => {
  const run = (more: object) => ok(checkCfsMember(cfsMemberSchema.parse({ designation: "600S162-54", ...stated, lengthFt: 10, lyIn: 48, ltIn: 48, bracingSource: S, axialLb: 0, uniformPlf: 40, ...more })));
  it("adds tension to bending both ways, and is over where any one part would be", () => {
    const weakAxis = { momentLbFt: 60, spanIn: 48, compresses: "lips", source: S };
    const at = (more: object) => find(run({ axialLb: -1500, netAreaIn2: 0.5, ...more }), "tension_bending");
    const [one, two] = [at({}), at({ weakAxis })];
    expect(two?.label).toMatch(/both ways/);
    expect(two?.ratio ?? 0).toBeGreaterThan(one?.ratio ?? 0);
    expect(at({ weakAxis: { ...weakAxis, momentLbFt: 900 } })).toMatchObject({ status: "over" });
  });
  it("takes a load near its bearing as pressing the same web, and says a hole's place is missing", () => {
    const at = (clearIn?: number) => run({ concentrated: { loadLb: 300, lengthIn: 1.625, ...(clearIn === undefined ? {} : { clearIn }) }, end: { kind: "bearing", lengthIn: 1.5 } });
    const h = cfsFlats(plain("600S162-54")).web;
    const [far, close] = [at(1.5 * h + 0.01), at(1.5 * h - 0.01)];
    near(find(far, "concentrated")?.capacity ?? 0, nominal(webCrippling(plain("600S162-54"), stated, 1.625, "interior-one-flange")) * 1000 / 1.65, 1e-9);
    near(find(close, "concentrated")?.capacity ?? 0, nominal(webCrippling(plain("600S162-54"), stated, 1.625, "end-two-flange")) * 1000 / 1.75, 1e-9);
    near(find(close, "end")?.capacity ?? 0, nominal(webCrippling(plain("600S162-54"), stated, 1.5, "end-two-flange")) * 1000 / 1.75, 1e-9);
    // Nobody's word on it is taken as farther, as it was before.
    expect(find(at(), "concentrated")?.capacity).toBe(find(far, "concentrated")?.capacity);
    const holed = run({ hole: { depthIn: 1.5, lengthIn: 4, spacingIn: 24, endClearIn: 12 }, concentrated: { loadLb: 300, lengthIn: 1.625 } });
    expect(find(holed, "concentrated")).toMatchObject({ status: "not_checked", how: expect.stringMatching(/holeClearIn/) });
  });
});

describe("what is behind a connector", () => {
  const base = { method: "ASD", combination: S, loadSource: S, demand: { upLb: 900 }, product: { kind: "hold_down", name: S, document: S, evidence: "calculated", method: "ASD", strengths: { upLb: 1800 }, limits: { substrate: "concrete" } }, installed: { substrate: "concrete", source: S } };
  const run = (more: object) => checkCfsConnector(cfsConnectorSchema.parse({ ...base, ...more }));
  it("names the calculation that covers it, and takes its result", () => {
    expect(ok(run({})).external.join(" ")).toMatch(/struct\.anchorage/);
    const good = ok(run({ substrateCheck: { calc: "struct.anchorage", ratio: 0.8, source: S } }));
    expect(good).toMatchObject({ passes: true, worst: 0.8 });
    expect(good.external.join(" ")).not.toMatch(/struct\.anchorage/);
    expect(ok(run({ substrateCheck: { calc: "struct.anchorage", ratio: 1.01, source: S } })).passes).toBe(false);
    expect(refused(run({ substrateCheck: { calc: "struct.wood_anchorage", ratio: 0.5, source: S } }))).toMatch(/struct\.anchorage/);
  });
});

describe("in a steel floor", () => {
  const holds = { strengthLb: 400, connectionLb: 300, membersPerAnchor: 10, anchorLb: 2000, source: S };
  const bracing = { topIn: "held" as const, bottomIn: 48, source: S };
  const at = async (design: object) => read(await floor({ spec: { design: { ...DESIGN, ...design } as never } }), "SF");
  it("checks the joist's connection and anchorage for two loads reaching the same brace", async () => {
    const joist = (await at({})).members.find((m) => m.key.startsWith("J1:"))!;
    const demand = async (stations: number[]) => {
      const points = stations.map((x) => ({ atMm: x * FT, loadLb: 1000 / stations.length, bearingIn: 2 }));
      const r = await at({ bracing: { ...bracing, holds: { ...holds, connectionLb: 1 } }, members: { [joist.beam]: { points, source: S } } });
      const row = r.rows.find((d) => d.governs === joist.beam)!;
      return ["brace", "brace_connection", "brace_anchor"].map((key) => find(row, key)!.demand!);
    };
    // Each load is 1 ft from the brace, inside 0.3 of the 4 ft spacing.
    const together = await demand([8]);
    const split = await demand([7, 9]);
    expect(together[0]).toBeGreaterThan(0);
    split.forEach((v, i) => expect(v).toBeCloseTo(together[i]!, 6));
  });
  it("says what the braces have to hold, and checks them once someone says what they are", async () => {
    const [quiet, said, weak] = [await at({ bracing }), await at({ bracing: { ...bracing, holds } }), await at({ bracing: { ...bracing, holds: { ...holds, anchorLb: 1 } } })];
    expect(quiet.findings.find((f) => f.code === "brace-force")).toMatchObject({ severity: "info", message: expect.stringMatching(/48 in.*holds/) });
    expect(quiet.rows.some((d) => d.checks.some((c) => c.key === "brace"))).toBe(false);
    expect(said.findings.some((f) => f.code === "brace-force")).toBe(false);
    const braced = said.rows.flatMap((d) => d.checks).filter((c) => c.key === "brace_anchor");
    expect(braced.length).toBeGreaterThan(0);
    expect(braced.every((c) => c.status === "ok")).toBe(true);
    expect(weak.rows.some((d) => d.status === "over" && d.checks.some((c) => c.key === "brace_anchor" && c.status === "over"))).toBe(true);
  });
  it("checks a girder under the joists that sit on it, and works it out again when the stiffener on it changes", async () => {
    const GIRDER = { id: "G1", x: 8 * FT, y: 6 * FT, size: "1000S250-97", plies: 2 as const, postsMm: [0, 6 * FT, 12 * FT], post: "600S162-54", postPlies: 2 as const, postBaseMm: 0 };
    const on = async (design: object) => { const r = read(await floor({ holes: [], layout: { girders: [GIRDER], continuous: true }, spec: { design: { ...DESIGN, ...design } as never } }), "SF"); const g = r.rows.find((x) => x.target === "Girder G1"); if (!g) throw new Error("no girder row"); return { r, at: (key: string) => g.checks.find((c) => c.key === key) }; };
    const bare = await on({});
    // Joists 16 in apart on 6 ft of girder. The first and last are within 1.5 webs of a post, and their flange is 1-5/8 in wide.
    expect(bare.at("load_1")?.capacity ?? 0).toBeLessThan((bare.at("load_2")?.capacity ?? 0) / 2);
    near(bare.at("load_2")?.capacity ?? 0, 2 * nominal(webCrippling(plain("1000S250-97"), stated, 1.625, "interior-one-flange")) * 1000 / 1.65, 1e-6);
    const stiffener = { designation: "350S162-97", fyKsi: 50, lengthIn: 9.75, fasteners: 4, firstFastenerIn: 1.5, fullBearing: true, fitted: true, source: S };
    const held = await on({ stiffeners: { "G1-1": stiffener, "G1-2": stiffener } });
    expect(held.at("load_1")?.capacity ?? 0).toBeGreaterThan(2 * (bare.at("load_1")?.capacity ?? 0));
    expect(held.at("load_1")?.clause).toMatch(/F5/);
    // The member's bending has not changed.
    expect(held.at("sagging")).toEqual(bare.at("sagging"));
    const lost = await on({ stiffeners: { "G9-1": stiffener } });
    expect(lost.at("load_1")).toEqual(bare.at("load_1"));
    expect(lost.r.findings.some((f) => f.message.includes("G9-1"))).toBe(true);
  });
});
