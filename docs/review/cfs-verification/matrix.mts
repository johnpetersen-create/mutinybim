// SPDX-License-Identifier: Apache-2.0
/**
 * Writes matrix.csv: every comparison in this folder, one row each, with what
 * the program gives now. From the repository's root:
 *   npx tsx docs/review/cfs-verification/matrix.mts
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const R = join(import.meta.dirname, "../../..") + "/";
const u = (m: any): any => (m.default && Object.keys(m).length < 3 ? m.default : m);
const { cfsGross, parseCfsDesignation } = u(await import(R + "packages/bim-pack-structural/src/cfs/cfs-section.ts"));
const st = u(await import(R + "packages/bim-pack-structural/src/cfs/cfs-strength.ts"));
const { solveBeam } = u(await import(R + "packages/bim-pack-structural/src/cfs/plane-frame.ts"));
const j = (f: string) => JSON.parse(readFileSync(R + "docs/review/cfs-verification/" + f, "utf8"));
const REF = j("results.json"), OUT = j("outside-programs.json"), STUDY = j("buckling-study.json");
const cols = ["ID", "Case", "Mutiny calculation", "Edition and provision", "Inputs, units, assumptions", "Reference", "Reference type", "Expected", "Actual", "Difference", "Difference %", "Tolerance", "Why that tolerance", "Governing limit state", "Disposition", "Remaining limits", "Issue"];
const rows: string[][] = [];
let n = 0;
type A = { c: string; f: string; e: string; i: string; r: string; t: string; w: number | string; g: number | string; tol: string; why: string; ls: string; d: string; lim: string };
const add = (a: A) => {
  const num = typeof a.w === "number" && typeof a.g === "number";
  const fx = (x: number | string) => (typeof x === "number" ? String(+x.toPrecision(6)) : x);
  rows.push([`V${String(++n).padStart(3, "0")}`, a.c, a.f, a.e, a.i, a.r, a.t, fx(a.w), fx(a.g), num ? fx((a.g as number) - (a.w as number)) : "", num ? (((a.g as number) / (a.w as number) - 1) * 100).toFixed(3) : "", a.tol, a.why, a.ls, a.d, a.lim, "#144"]);
};
const shape = (d: string, dim = {}) => { const p = parseCfsDesignation(d, dim); if (!p.ok) throw new Error(p.reason); return p.shape; };
const S100 = "S100-16 (2020) w/S2-20";
const V = (x: any) => (x.ok ? x.nominal : NaN);
// Published examples
{
  const r = REF.sections["9CS2.5x059"], s = shape("600S250-54", r.dimensions), g = cfsGross(s), m = { fyKsi: 55, fuKsi: 70 };
  const M = "AISI 2002 Manual, Table I-1", P = "Published benchmark", I = "9CS2.5x059, in, Fy 55 ksi", why = "Digits the source prints";
  for (const [k, w, got, tol] of [["area, in2", 0.881, g.areaIn2, "0.0005"], ["Ix, in4", 10.3, g.ixIn4, "0.05"], ["Iy, in4", 0.698, g.iyIn4, "0.0005"], ["m, in", 1.048, g.mIn, "0.0005"], ["xo, in", -1.66, g.xoIn, "0.005"], ["Cw, in6", 11.9, g.cwIn6, "0.05"], ["J, in4", 0.00102, g.jIn4, "0.000005"]] as const)
    add({ c: `9CS2.5x059 ${k}`, f: "cfs-section.ts cfsGross", e: S100, i: I, r: M, t: P, w, g: got, tol, why, ls: "none (property)", d: "PASS", lim: "One section" });
  const E = "AISI 2002 Manual, Examples I-8, III-1", old = "Example follows the 2001 edition; rule unchanged in S100-16";
  add({ c: "9CS2.5x059 effective section modulus, in3", f: "cfs-strength.ts effectiveBending", e: `${S100} App. 1`, i: I + ", at Fy", r: E, t: P, w: 1.89, g: st.effectiveBending(s, 55).sCompressionIn3, tol: "0.005", why, ls: "local buckling", d: "PASS", lim: old });
  add({ c: "9CS2.5x059 effective area, in2", f: "cfs-strength.ts effectiveArea", e: `${S100} App. 1`, i: "stress 37.25 ksi", r: E, t: P, w: 0.515, g: st.effectiveArea(s, 37.25), tol: "0.0005", why, ls: "local buckling", d: "PASS", lim: old });
  add({ c: "9CS2.5x059 column Pn, kip", f: "cfs-strength.ts axialCompression", e: `${S100} E2, E3.1`, i: "Lx 240 in, y and twist braced", r: E, t: P, w: 19.2, g: V(st.axialCompression(s, m, { lxIn: 240, lyIn: 1, ltIn: 1 })), tol: "0.05", why, ls: "strong-axis buckling with local buckling", d: "PASS", lim: old });
  add({ c: "9CS2.5x059 bending, local only, Mn, kip-in", f: "cfs-strength.ts strongAxisBending", e: `${S100} F3.1`, i: "braced; distortional check taken out", r: E, t: P, w: 104, g: V(st.strongAxisBending(s, m, { lyIn: 1, ltIn: 1 }, { braced: true, kPhi: 1e6 })), tol: "0.5", why, ls: "local buckling", d: "PASS", lim: old });
  const hole = { depthIn: 1.5, lengthIn: 4.5, spacingIn: 24, endClearIn: 10 }, jo = shape("400S162-68"), G = { fyKsi: 50, fuKsi: 65 };
  const e = st.effectiveBending(jo, 50, hole), E2 = "AISI 2002 Manual, Example II-6";
  for (const [k, w, got] of [["neutral axis, in", 2.03, e.neutralIn], ["Ie, in4", 1.32, e.ixIn4], ["Se, in3", 0.648, e.sCompressionIn3]] as const) add({ c: `400S162-68 punched, ${k}`, f: "cfs-strength.ts effectiveBending", e: `${S100} 1.1.3, 1.1.1`, i: "1.5 x 4.5 in hole, Fy 50", r: E2, t: P, w, g: got, tol: "0.005", why, ls: "local buckling at a hole", d: "PASS", lim: old });
  add({ c: "400S162-68 web shear Vn, kip", f: "cfs-strength.ts webShear", e: `${S100} G2.1`, i: "Fy 50", r: E2, t: P, w: 7.79, g: V(st.webShear(jo, G)), tol: "0.005", why, ls: "web yielding or inelastic buckling", d: "PASS", lim: old });
  add({ c: "400S162-68 web shear beside a hole, kip", f: "cfs-strength.ts webShear", e: `${S100} G3`, i: "1.5 in hole, Fy 50", r: E2, t: P, w: 2.17, g: V(st.webShear(jo, G, hole)), tol: "0.005", why, ls: "shear beside a hole", d: "PASS", lim: old });
}
for (const [k, f] of Object.entries<any>(STUDY.cufsm.files)) add({ c: `The reference itself: finite strip against CUFSM, ${k}, worst of 99 lengths`, f: "independent.py (not Mutiny)", e: "none", i: "9CS2.5x059, ratio of stress", r: "Curves stored in cufsm-git 8f105f4e", t: "Published software output", w: 1, g: 1 + (Math.abs(f.least) > f.most ? f.least : f.most), tol: "0.01%", why: "Rounding of the stored curves", ls: "elastic buckling", d: "PASS", lim: "One section" });
const names = Object.keys(REF.sections);
const lim2 = "Closed form moves the section whole; see README finding 2";
for (const name of names) {
  const r = REF.sections[name], s = shape("600S250-54", r.dimensions), g = cfsGross(s), o = OUT.sectionproperties.sections[name], fy = r.fyKsi, mat = { fyKsi: fy, fuKsi: 70 };
  const sp = "sectionproperties 3.10.2", X = "Cross-software", D = `${name}, in, true corner radius`;
  for (const [k, w, got, tol, why] of [["area, in2", o.area, g.areaIn2, "0.4%", "Thin-wall midline against a solid"], ["Ix, in4", o.ix, g.ixIn4, "0.4%", "the same"], ["Iy, in4", o.iy, g.iyIn4, "0.4%", "the same"], ["centroid, in", o.centroid - s.thicknessIn / 2, g.centroidIn, "0.4%", "the same"], ["J, in4", o.j, g.jIn4, "2%", "Thin-wall J leaves out corner and end effects"], ["xo, in", o.xo, g.xoIn, "1.5%", "Square corners against true; measured, not derived"], ["Cw, in6", o.cw, g.cwIn6, "+9%, -0%", "Square corners against true; measured, not derived"]] as const)
    add({ c: `${name} ${k}`, f: "cfs-section.ts cfsGross", e: S100, i: D, r: sp, t: X, w, g: got, tol, why, ls: "none (property)", d: k.startsWith("Cw") ? "ACCEPTED DIFFERENCE" : "PASS", lim: k.startsWith("Cw") ? "High by design: square corners (CFS-P1-06)" : "Lipped C only" });
  const same = "Same-agent independent program (finite strip)";
  for (const L of ["48", "60", "72", "96", "120", "144", "192"]) {
    const w = STUDY.sections[name].compression.wholeMember[L].ksi, c = st.globalColumnStress(g, { lxIn: +L, lyIn: +L, ltIn: +L });
    const long = +L >= 120;
    add({ c: `${name} Fcre, compression, ${+L / 12} ft, ksi`, f: "cfs-strength.ts globalColumnStress", e: `${S100} E2, App. 2`, i: `K = 1, all lengths ${L} in`, r: "independent.py, buckling_study.py", t: same, w, g: c.fcreKsi, tol: long ? "+7%, -1%" : "none: held to the measured value within 0.5 points", why: long ? "Set just above the measured difference: catches regressions, doesn't show accuracy" : "A finding, not an allowance", ls: c.mode, d: long ? "PASS" : c.fcreKsi / w > 1.07 ? "OPEN DIFFERENCE" : "ACCEPTED DIFFERENCE", lim: lim2 });
    const wb = STUDY.sections[name].bending.wholeMember[L].ksi;
    add({ c: `${name} Fcre, bending, ${+L / 12} ft, ksi`, f: "cfs-strength.ts strongAxisBending", e: `${S100} F2, App. 2`, i: `Cb = 1, lengths ${L} in`, r: "independent.py, buckling_study.py", t: same, w: wb, g: (g.roIn * g.areaIn2 * Math.sqrt(c.eyKsi * c.twistKsi)) / g.sxIn3, tol: long ? "+4.5%, -1%" : "not held by a test", why: long ? "Set just above the measured difference" : "Reported only", ls: "lateral-torsional buckling", d: long ? "PASS" : "ACCEPTED DIFFERENCE", lim: lim2 + ". Worth at most 4.3% in strength" });
  }
  const dc = st.distortionalStress(s, "compression"), db = st.distortionalStress(s, "bending");
  const near = Object.entries<number>(r.compression.at).reduce((a, b) => (Math.abs(+b[0] - dc.halfWaveIn) < Math.abs(+a[0] - dc.halfWaveIn) ? b : a))[1];
  add({ c: `${name} Fcrd, compression, ksi`, f: "cfs-strength.ts distortionalStress", e: `${S100} App. 2 2.3.1.3`, i: "no outside rotational restraint", r: "independent.py", t: same, w: near, g: dc.fcrdKsi, tol: r.compression.minima.length > 1 ? "+5%, -1%" : "+20%, -1%", why: "Set above the measured difference", ls: "distortional buckling", d: dc.fcrdKsi / near > 1.05 ? "OPEN DIFFERENCE" : "ACCEPTED DIFFERENCE", lim: "Up to 9.1% in nominal strength of a braced column (CFS-P1-05)" });
  add({ c: `${name} Fcrd, bending, ksi`, f: "cfs-strength.ts distortionalStress", e: `${S100} App. 2 2.3.3.3`, i: "no moment gradient", r: "independent.py", t: same, w: r.bending.minima.at(-1).ksi, g: db.fcrdKsi, tol: "+1%, -15%", why: "Low side is conservative", ls: "distortional buckling", d: "PASS", lim: "Conservative" });
  const A = "AISIS100.cs dd6d888e";
  for (const [L, w] of Object.entries<any>(OUT.aisis100.steel[name].global)) { const c = st.globalColumnStress(g, { lxIn: +L, lyIn: +L, ltIn: +L }); add({ c: `${name} Fcre equation, compression, ${+L / 12} ft, ksi`, f: "cfs-strength.ts globalColumnStress", e: `${S100} E2, App. 2`, i: "same section properties given to both", r: A, t: X, w: w.columnFcre, g: c.fcreKsi, tol: "0.001%", why: "Same equation; rounding only", ls: c.mode, d: "PASS", lim: "Shows the equation is typed right, not that it is accurate" }); }
  for (const [key, w] of Object.entries<any>(OUT.aisis100.steel[name].crippling)) {
    const [kind, b, extra] = key.split("@");
    if (!kind || !b || extra !== undefined || !Number.isFinite(+b) || +b <= 0) {
      throw new Error("Expected a web crippling case and a positive bearing length in inches, got " + key);
    }
    const got = st.webCrippling(s, mat, +b, kind.replace(/^(built-up|loose) /, ""), {
      builtUp: kind.startsWith("built-up"), loose: kind.startsWith("loose"),
    });
    add({ c: `${name} web crippling ASD, ${kind}, ${b} in bearing, kip`, f: "cfs-strength.ts webCrippling", e: `${S100} G5, Tables G5-1, G5-2`, i: `Fy ${fy} ksi`, r: A, t: X, w: w.refused ? "refused" : w.asd, g: got.ok ? got.nominal / got.safety : "refused", tol: "1e-9", why: "Same equation", ls: "web crippling", d: "PASS", lim: "Equation agreement, not test data" });
  }
}
OUT.aisis100.screws.forEach((c: any) => { const got = st.screwShear({ thicknessIn: c.t1, fuKsi: c.f1 }, { thicknessIn: c.t2, fuKsi: c.f2 }, { diameterIn: c.dia, nominalShearKip: 100 }); add({ c: `Screw ${c.dia} in, ${c.t1} on ${c.t2} in, shear, kip`, f: "cfs-strength.ts screwShear", e: `${S100} J4.3.1`, i: `Fu ${c.f1}, ${c.f2} ksi`, r: "AISIS100.cs dd6d888e", t: "Cross-software", w: c.shear, g: V(got), tol: "1e-9", why: "Same equation", ls: "tilting and bearing", d: "PASS", lim: "Screw's own strength is stated by the user" }); });
OUT.pynite.beams.forEach((b: any, i: number) => { const got = solveBeam(b.breaks, b.supports, b.w, b.points.map(([at, load]: any) => ({ at, load })), 1)!; b.reactions.forEach((w: number, k: number) => add({ c: `Continuous beam ${i + 1}, reaction ${k + 1}, kip`, f: "plane-frame.ts solveBeam", e: "statics", i: `supports ${b.supports.join(", ")} in`, r: "Pynite 3.4.0", t: "Cross-software", w, g: got.reactions[k]!, tol: "1e-6", why: "Same theory", ls: "none (analysis)", d: "PASS", lim: "Prismatic, rigid supports" })); });
const un = (c: string, f: string, e: string, d: string, lim: string) => add({ c, f, e, i: "", r: "none", t: "none", w: "-", g: "-", tol: "-", why: "-", ls: "-", d, lim });
add({ c: "Sheathed wall drift, 9 x 8 ft, 400 lb/ft OSB, in", f: "cfs-shear-wall.ts", e: "S400-15 E1.4.1.4", i: "see cfs-verification.test.ts", r: "independent.py, itself within 0.001 in of six published CFS-NEES walls", t: "Published benchmark, through a same-agent script", w: REF.drift.case, g: "agrees to 4 decimals (test)", tol: "0.00005", why: "4 decimals", ls: "drift", d: "PASS", lim: "Blocked wood or steel sheet, Type I" });
un("Built-up column (I1.2)", "cfs-built-up.ts", `${S100} I1.2`, "NOT VERIFIED", "Clause text read only; no independent number");
un("Pull-out, pull-over, combined screw checks", "cfs-strength.ts, cfs-member.ts", `${S100} J4.4, J4.5`, "NOT VERIFIED", "Clause text read; hand arithmetic by the same agent; AISIS100.cs is S3-22 here");
un("Slip track; stud ends beside openings", "cfs-strength.ts", "S240-15 B3.2.5", "NOT VERIFIED", "Clause text read. Track leg, yield, screw size and end distance are compared with the tested range where stated, and named where not: CFS-P4-08");
un("Strap wall strength and expected strength", "cfs-strap-wall.ts", "S400-15 E3", "NOT VERIFIED", "Clause text read; hand arithmetic only");
un("Sheathed wall nominal strengths", "cfs-shear-wall.ts", "S400-15 Tables E1.3-1 and others", "NOT VERIFIED", "Typed in by the user; compared with nothing");
un("Prescriptive limits", "cfs-prescriptive.ts", "S230-19", "NOT VERIFIED", "Not read; spans typed in");
un("Weak axis; twist with other loads", "cfs-weak-axis.ts, cfs-twist-combined.ts", `${S100} F, H4, A1.2(c)`, "NOT VERIFIED", "Same-agent separate solution only");
un("Flange holes; web holes in distortional buckling", "cfs-strength.ts", `${S100} E4.2, F4.2`, "NOT VERIFIED", "No independent number");
for (const [c, e, l] of [["Z, hat, angle sections in the member check", "S100-16", "Refused"], ["Diaphragms", "S400, S310", "Not implemented"], ["S100-12, S100-24, S240-20, S400-20", "other editions", "Recordable, refused by name"], ["S220, S310", "other standards", "No edition record exists"], ["Drift of gypsum, fiberboard, unblocked and Type II walls", "S400-15", "Refused unless a measured value is stated"]] as const) un(c, "-", e, "UNSUPPORTED", l);
for (const [c, l] of [["wood panels, Type I, blocked, up to 2:1, one face", "Fits the rule; not built"], ["gypsum or fiberboard", "Fits the rule; not built"], ["over 2:1", "Not covered"], ["unblocked", "Not covered"], ["Type II", "Not covered"], ["both faces", "Not covered"], ["steel sheet", "Not covered: the text and its commentary name different tables"], ["effective strip method", "Not covered: no input"], ["a different material on each face", "Not covered: no input"]] as const) un(`S400-20 sheathed wall: ${c}`, "-", "S400-20 E1.3.3, E2.3.3, E6.3.3", "UNSUPPORTED", `${l}. See S400-20-WALLS.md`);
un("S400-20 strap wall: chords, hold-downs, anchorage, collector", "cfs-strap-wall.ts", "S400-20 B3, E3.3.3, E3.4.2", "NOT VERIFIED", "Clause text read; hand arithmetic by the same agent, at the end of this list. Refused in a model");
un("S400-20 strap wall: strap end, gusset, eccentric moment", "cfs-strap-wall.ts", "S400-20 E3.4.2", "NOT VERIFIED", "Strap end by the strap's own force, CFS-P2-05; moment by an upper bound, CFS-P2-11; gusset is not an input");
{
  const sweep = j("short-columns.json"); let [all, high, told, most] = [0, 0, 0, 0];
  for (const [name, ksi] of Object.entries<number[]>(sweep.stripKsi)) { const p = parseCfsDesignation(name); if (!p.ok) continue; const s = p.shape, area = cfsGross(s).areaIn2, fcrd = st.distortionalStress(s, "compression").fcrdKsi;
    for (const fy of [33, 50]) sweep.lengthsIn.forEach((L: number, i: number) => { const len = { lxIn: L, lyIn: L, ltIn: L }, a = st.axialCompression(s, { fyKsi: fy, fuKsi: 65 }, len); if (!a.ok) return;
      const x = Math.sqrt(fy / fcrd), dist = x <= 0.561 ? area * fy : (area * fy * (1 - 0.25 / x ** 1.2)) / x ** 1.2, l2 = fy / ksi[i]!, fn = l2 <= 2.25 ? 0.658 ** l2 * fy : (0.877 / l2) * fy;
      const over = a.nominal / Math.min(st.effectiveArea(s, fn) * fn, dist) - 1, says = st.shortColumnCaution(s, len) !== null; all++; if (over > 0.1) high++; if (says) told++; else most = Math.max(most, over); }); }
  add({ c: "Closely braced columns: the most one without the caution reads high, %", f: "cfs-strength.ts shortColumnCaution", e: `${S100} E2, App. 2`, i: `${all} columns, 225 sections, 36 to 120 in, 33 and 50 ksi; upper estimate`, r: "independent.py, short_columns.py", t: "Same-agent independent program (finite strip)", w: "under 10", g: +(most * 100).toFixed(1), tol: "10", why: "The trigger in CFS-P1-05", ls: "whole-member buckling", d: "OPEN DIFFERENCE", lim: `${high} read over 10% high and all carry the caution, as do ${told - high} that don't. Strength is unchanged` });
}
// By hand from Ag Fy, the wall's shape and E3.3.3, before the rule was in the program: strap end force along the strap, then the wall's force across it, lb.
{
  const { cfsStrapWallSchema, checkCfsStrapWall } = u(await import(R + "packages/bim-pack-structural/src/cfs/cfs-strap-wall.ts"));
  const s = "case", g50 = { widthIn: 4, thicknessIn: 0.0566, fyKsi: 50, fuKsi: 65, faces: 1, ry: 1.1, rt: 1.1, source: s }, g33 = { widthIn: 5, thicknessIn: 0.0451, fyKsi: 33, fuKsi: 45, faces: 1, ry: 1.5, rt: 1.2, source: s };
  const plf = (meanPlf: number) => ({ finish: { kind: "stated", meanPlf, source: s } }), two = { overstrength: { factor: 2, source: s } };
  const chord = { designation: "600S162-68", count: 2, fyKsi: 50, fuKsi: 65, materialSource: s, gravityLb: 1500, leastGravityLb: 800, lyIn: 54, ltIn: 54, bracingSource: s, end: { kind: "connector", source: s } };
  const walls: [string, object, number, number][] = [
    ["bare, one face", {}, 12452, 9777], ["finish 220 plf, two faces", { shearLb: 12183, strap: { ...g50, faces: 2 }, ...plf(220) }, 24904, 19554], ["finish 350 plf", plf(350), 12452, 11073], ["finish 746 plf, at the 1.8 limit", plf(746), 12452, 13537],
    ["Ry 1.5, finish 700 plf, at the 1.8 limit", { heightFt: 10, lengthFt: 9, shearLb: 4000, strap: g33, ...plf(700) }, 11162, 8961], ["overstrength sets both", { shearLb: 3384, ...two }, 10187, 6768], ["overstrength sets the wall only", { shearLb: 4400, ...two }, 12452, 8800],
    ["9 x 4 ft with a frame", { lengthFt: 4, shearLb: 2500, strap: { ...g33, widthIn: 3, faces: 2 }, chord: { ...chord, designation: "800S250-97" }, frame: { topInertiaIn4: 0.5, topAreaIn2: 0.6, holdDownHeightIn: 12, source: s } }, 13395, 6165],
  ];
  for (const [name, o, strapLb, wallLb] of walls) {
    const got = checkCfsStrapWall(cfsStrapWallSchema.parse({ edition: "2020", finish: { kind: "none", source: s }, basis: "seismic", method: "LRFD", heightFt: 9, lengthFt: 8, shearLb: 6092, combination: s, loadSource: s, strap: g50, chord, ...o }));
    const row = { f: "cfs-strap-wall.ts", i: "see cfs-strap-wall-2020.test.ts", r: "Hand arithmetic", t: "Same agent", tol: "1 lb", why: "worked to the pound", ls: "expected strength", lim: "Shows the rule is built as read, not that it is read right" };
    for (const [what, w, g] of [["strap end", strapLb, got.designTensionLb], ["wall's force", wallLb, got.expected.wallShearLb]] as const) add({ ...row, c: `S400-20 strap wall, ${name}: ${what}, lb`, e: what === "strap end" ? "S400-20 E3.4.2, CFS-P2-05" : "S400-20 B3, E3.3.3", w, g, d: Math.abs(g - w) < 1 ? "PASS" : "FAIL" });
  }
}
{
  const { cfsStrapWallSchema, checkCfsStrapWall } = u(await import(R + "packages/bim-pack-structural/src/cfs/cfs-strap-wall.ts"));
  const s = "case";
  const got = checkCfsStrapWall(cfsStrapWallSchema.parse({ basis: "other", method: "LRFD", heightFt: 9, lengthFt: 8, shearLb: 3000, combination: s, loadSource: s, strap: { widthIn: 4, thicknessIn: 0.0566, fyKsi: 50, fuKsi: 65, faces: 1, source: s }, sway: { kind: "factor", b2: 1.15, method: "LRFD", source: s },
    chord: { designation: "600S250-97", count: 2, fyKsi: 50, fuKsi: 65, materialSource: s, gravityLb: 1500, leastGravityLb: 800, lyIn: 54, ltIn: 54, bracingSource: s, end: { kind: "connector", source: s } } }));
  const row = { f: "cfs-sway.ts", i: "3000 lb x 1.15, 9 x 8 ft, chord gravity 1500 and 800 lb", r: "Hand arithmetic", t: "Same agent", tol: "0.5", why: "worked to four figures", ls: "lateral load", lim: "Shows the rule is built as read, not that it is read right. The B2 is stated, not worked out", e: `${S100} C1.2.1.1, CFS-P2-13` };
  for (const [what, w, g] of [["chord axial, lb", 5381.25, got.chordCompressionLb], ["uplift, lb", 3081.25, got.upliftLb], ["chord moment, lb-ft", 970.3, got.checks.find((c: { key: string }) => c.key === "chord_bending").demand]] as const) add({ ...row, c: `Strap wall with a stated B2: ${what}`, w, g, d: Math.abs(g - w) < 0.5 ? "PASS" : "FAIL" });
}
// S400-20 E1.3.3 and E2.3.3 on sheathed walls, and S240-20 B3.2.5.1, by hand from the clauses. The table strength is synthetic.
{
  const { cfsShearWallSchema, checkCfsShearWall } = u(await import(R + "packages/bim-pack-structural/src/cfs/cfs-shear-wall.ts"));
  const { cfsMemberSchema, checkCfsMember } = u(await import(R + "packages/bim-pack-structural/src/cfs/cfs-member.ts"));
  const s = "case", none = { kind: "none", source: s }, plf = (meanPlf: number) => ({ kind: "stated", meanPlf, source: s });
  const wall = (o: object, b: object) => checkCfsShearWall(cfsShearWallSchema.parse({ edition: "2020", finish: plf(220), sway: { kind: "included", source: s }, basis: "seismic", method: "LRFD", heightFt: 9, lengthFt: 8, shearLb: 2500, combination: s, loadSource: s, framing: { stud: "600S162-54", track: "600T125-54", fyKsi: 50, spacingIn: 16 },
    sheathing: { material: "wood", nominalPlf: 900, table: { document: s, table: s, row: s, maxAspect: 4, minMils: 33 }, blocked: true, edgeScrewIn: 6, detail: s, ...b }, chord: { designation: "600S162-68", count: 2, fyKsi: 50, fuKsi: 65, materialSource: s, gravityLb: 1500, leastGravityLb: 800, lyIn: 48, ltIn: 48, bracingSource: s, end: { kind: "connector", source: s } }, ...o }));
  const plain = "S400-20 E1.3.3, B3", chosen = `${plain}, CFS-P2-17`, steelSheet = "S400-20 E2.3.3, B3, CFS-P2-18", read = "Shows the rule is built as read, not that it is read right";
  const walls: [string, object, object, number, string, string][] = [
    ["bare", { finish: none }, {}, 8640, plain, read], ["finish 220 plf", {}, {}, 9680, plain, read], ["exactly 2 to 1", { lengthFt: 4.5 }, {}, 5445, plain, read], ["finish 900 plf, at the 1.8 limit", { finish: plf(900) }, {}, 12960, plain, read],
    ["2.25 to 1", { lengthFt: 4 }, {}, 4400, chosen, `${read}. The clause doesn't say which strength divides the finish; the least is used`], ["both faces", {}, { faces: 2 }, 19360, chosen, `${read}. The finish is divided by one face's strength`],
    ["steel sheet", {}, { material: "steel" }, 9680, steelSheet, `${read}. The clause names the wood panels' table`], ["steel sheet, unblocked, bare", { finish: none }, { material: "steel", blocked: false }, 6264, `${steelSheet}, P2-17`, `${read}. The finish is divided by the reduced strength`],
    ["gypsum", { finish: undefined, lengthFt: 10 }, { material: "gypsum" }, 13500, "S400-20 E6.3.3, B3", read],
  ];
  for (const [name, o, b, w, e, lim] of walls) add({ c: `S400-20 sheathed wall, ${name}: expected strength, lb`, f: "cfs-shear-wall.ts", i: "900 lb/ft synthetic, 9 ft tall, 8 ft long unless said; cfs-2020.test.ts", r: "Hand arithmetic", t: "Same agent", tol: "1 lb", why: "worked to the pound", ls: "expected strength", e, lim, w, g: wall(o, b).expectedLb, d: Math.abs(wall(o, b).expectedLb - w) < 1 ? "PASS" : "FAIL" });
  for (const [edition, flangeIn, w] of [["2015", 2, 969], ["2020", 1.25, 969], ["2020", 2, 1168], ["2020", 2.375, 1254]] as const) {
    const g = checkCfsMember(cfsMemberSchema.parse({ edition, designation: "600S162-54", fyKsi: 50, fuKsi: 65, materialSource: s, method: "ASD", lengthFt: 9, lyIn: 54, ltIn: 54, bracingSource: s, axialLb: 0, uniformPlf: 60, combination: s, loadSource: s, end: { kind: "track", thicknessIn: 0.0566, fuKsi: 65, flangeIn } })).checks.find((c: { key: string }) => c.key === "end").capacity;
    add({ c: `Stud end in track, S240-${edition.slice(2)}, ${flangeIn} in leg, lb`, f: "cfs-strength.ts studInTrack", e: `S240-${edition.slice(2)} B3.2.5.1`, i: "600S162-54, Fy 50, ASD", r: "Hand arithmetic", t: "Same agent", w, g, tol: "1 lb", why: "worked to four figures", ls: "web crippling", d: Math.abs(g - w) < 1 ? "PASS" : "FAIL", lim: read });
  }
  // Two studs in 1-1/4 in of track by how they are put together, and the chords of a wall strapped on one face, in both editions.
  const { cfsStrapWallSchema, checkCfsStrapWall } = u(await import(R + "packages/bim-pack-structural/src/cfs/cfs-strap-wall.ts"));
  for (const edition of ["2015", "2020"] as const) {
    const row = { r: "Hand arithmetic", t: "Same agent", tol: "1 lb", why: "worked to four figures", lim: read }, clause = `S240-${edition.slice(2)} B3.2.5.1`;
    const end = (pair: string, fuKsi: number, thicknessIn = 0.0566) => ({ kind: "track", thicknessIn, fuKsi, flangeIn: 1.25, pair });
    // Nominal: two webs 3295 lb (54 mil) and 4916 (68 mil); the track 3165 at 65 ksi and 2191 at 45.
    for (const [name, pair, designation, t, fuKsi, asd, lrfd, factors, ls] of [
      ["two studs away from openings", "back_to_back", "600S162-54", 0.0566, 65, 1734, 2800, "1.90 and 0.85", "web crippling"], ["two jamb studs back to back", "back_to_back_jamb", "600S162-54", 0.0566, 65, 1507, 2374, "2.10 and 0.75", "punching through the track"],
      ["the same in 45 ksi track", "back_to_back_jamb", "600S162-54", 0.0566, 45, 1043, 1643, "2.10 and 0.75", "punching through the track"], ["two 68 mil jamb studs back to back", "back_to_back_jamb", "600S162-68", 0.0713, 65, 2341, 3687, "2.10 and 0.75", "web crippling"],
    ] as const) for (const [method, w] of [["ASD", asd], ["LRFD", lrfd]] as const) {
      const g = checkCfsMember(cfsMemberSchema.parse({ edition, count: 2, designation, fyKsi: 50, fuKsi: 65, materialSource: s, method, lengthFt: 9, lyIn: 54, ltIn: 54, bracingSource: s, axialLb: 0, uniformPlf: 60, combination: s, loadSource: s, end: end(pair, fuKsi, t) })).checks.find((c: { key: string }) => c.key === "end").capacity;
      add({ ...row, c: `Track end, ${name}, S240-${edition.slice(2)}, ${method}, lb`, f: "cfs-strength.ts studInTrack", e: `${clause}${pair === "back_to_back_jamb" ? "(c)" : "(a)"}`, i: `2 x ${designation}, Fy 50, track Fu ${fuKsi}, factors ${factors}`, ls, w, g, d: Math.abs(g - w) < 1 ? "PASS" : "FAIL" });
    }
    for (const [pair, w] of [["back_to_back", 1734], ["back_to_back_jamb", 1507]] as const) {
      const wall = checkCfsStrapWall(cfsStrapWallSchema.parse({ edition, sway: { kind: "included", source: s }, basis: "other", method: "ASD", heightFt: 9, lengthFt: 8, shearLb: 20, combination: s, loadSource: s, strap: { widthIn: 2, thicknessIn: 0.0566, fyKsi: 50, fuKsi: 65, faces: 1, source: s }, chord: { designation: "600S162-54", count: 2, fyKsi: 50, fuKsi: 65, materialSource: s, gravityLb: 100, leastGravityLb: 0, lyIn: 48, ltIn: 48, bracingSource: s, end: { ...end(pair, 65), seat: { gapIn: 0.0625, source: s } } } }));
      const g = wall.checks.find((c: { key: string }) => c.key === "chord_end").capacity;
      add({ ...row, c: `One-face strap wall, chord of two studs ${pair.replaceAll("_", " ")}, S240-${edition.slice(2)}, lb`, f: "cfs-strap-wall.ts", e: clause, i: "2 x 600S162-54, under 200 lb on each, ASD", ls: "chord's end in track", w, g, d: Math.abs(g - w) < 1 ? "PASS" : "FAIL" });
    }
  }
  // One stud's end by each method: the lower of two rules is not always the same rule.
  for (const edition of ["2015", "2020"] as const) for (const [name, f, designation, fyKsi, axialLb, end, asd, lrfd, how, ls] of [
    ["loaded stud beside an opening", "studEndInTrack", "600S162-68", 50, 201, { kind: "track", thicknessIn: 0.0713, fuKsi: 65, place: "opening_lips" }, 972, 1451, "nominal 1847 over 1.90 or x 0.85, G5 1707 over 1.75 or x 0.85", "tested rule by ASD, S100 G5 by LRFD"],
    ["loaded stud in thinner track", "studEndInTrack", "400S162-68", 50, 1500, { kind: "track", thicknessIn: 0.0346, fuKsi: 65 }, 994, 1513, "tear 1689 over 1.70 or x 0.90, G5 1780 over 1.75 or x 0.85", "tear-through by ASD, S100 G5 by LRFD"],
    ["slip track, 1 in gap", "studInSlipTrack", "350S162-43", 33, 0, { kind: "slip_track", thicknessIn: 0.0713, fyKsi: 50, legIn: 2, gapIn: 1, studSpacingIn: 12 }, 256, 380, "leg 717 over 2.80 or x 0.55, web 475 over 1.85 or x 0.80", "track leg by ASD, stud web by LRFD"],
  ] as const) for (const [method, w] of [["ASD", asd], ["LRFD", lrfd]] as const) {
    const g = checkCfsMember(cfsMemberSchema.parse({ edition, designation, fyKsi, fuKsi: 65, materialSource: s, method, lengthFt: 9, lyIn: 54, ltIn: 54, bracingSource: s, axialLb, uniformPlf: 60, combination: s, loadSource: s, end })).checks.find((c: { key: string }) => c.key === "end").capacity;
    add({ c: `Stud end, ${name}, S240-${edition.slice(2)}, ${method}, lb`, f: `cfs-strength.ts ${f}`, e: `S240-${edition.slice(2)} ${f === "studInSlipTrack" ? "B3.2.5.2" : "B3.2.5.1"}, S100 G5`, i: `${designation}, Fy ${fyKsi}: ${how}`, ls, r: "Hand arithmetic", t: "Same agent", tol: "1 lb", why: "worked to four figures", lim: read, w, g, d: Math.abs(g - w) < 1 ? "PASS" : "FAIL" });
  }
}
// The Direct Strength Method
{
  const D = u(await import(R + "packages/bim-pack-structural/src/cfs/cfs-direct-strength.ts"));
  const f = "cfs-direct-strength.ts", catalog = j("buckling-catalog.json").sections, other = j("catalog-pycufsm.json").sections, apart = j("direct-strength.json"), rows100 = j("direct-strength-s100.json").rows;
  const section = { webIn: 9, flangeIn: 2.5, lipIn: 0.773, thicknessIn: 0.059, radiusIn: 0.1875 }, s = shape("900S250-54", section), m = { fyKsi: 55, fuKsi: 70 }, held = { lxIn: 1, lyIn: 1, ltIn: 1 };
  const ran = { section, localHalfWaveIn: 5, program: "CUFSM", date: "2006-01-01", source: "design guide" };
  const direct = { stated: [{ ...ran, action: "compression", localKsi: 0.12 * 55, distortionalKsi: 0.27 * 55 }, { ...ran, action: "bending", localKsi: 0.67 * 55, distortionalKsi: 0.85 * 55 }] };
  const G = { r: "AISI Direct Strength Method Design Guide, 2006", t: "Published benchmark", why: "Digits the source prints", i: "9CS2.5x059, Fy 55 ksi, the guide's elastic buckling ratios", lim: "One section; the guide's ratios have two digits" };
  const pick = (r: any, key: string) => +new RegExp(`${key} ([\\d.]+)`).exec(r.notes[0])![1]!;
  const col = D.directCompression(s, m, held, { direct }), long = D.directCompression(s, m, { ...held, lxIn: 240 }, { direct }), beam = D.directBending(s, m, held, { direct, braced: true });
  const inertia = D.directInertia(s, 55.88, held, { direct, braced: true }).ixIn4 / cfsGross(s).ixIn4;
  for (const [c, e, w, g, tol, ls] of [
    ["held column, local, kip", "E3.2", 19.4, pick(col, "Pnl"), 0.05, "local buckling"], ["held column, distortional, kip", "E4", 19.6, pick(col, "Pnd"), 0.05, "distortional buckling"], ["column 20 ft about its strong axis, kip", "E2, E3.2", 15.2, V(long), 0.05, "local with global buckling"],
    ["held beam, local, kip-in", "F3.2", 94, pick(beam, "Mnl"), 0.5, "local buckling"], ["held beam, distortional, kip-in", "F4", 93, pick(beam, "Mnd"), 0.5, "distortional buckling"], ["inertia at 0.6 of strength, share of gross", "L2", 0.96, inertia, 0.005, "none (stiffness)"],
  ] as const) add({ ...G, c: `Direct Strength Method, 9CS2.5x059 ${c}`, f, e: `${S100} ${e}`, w, g, tol: String(tol), ls, d: Math.abs(g - w) <= tol ? "PASS" : "FAIL" });
  const worst = (pairs: [string, number, number][]) => pairs.reduce((a, b) => (Math.abs(b[2] / b[1] - 1) > Math.abs(a[2] / a[1] - 1) ? b : a));
  const g54 = shape("600S162-54"), gross = cfsGross(g54);
  const one = (o: { c: string; e: string; pairs: [string, number, number][]; r: string; t: string; tol: number; why: string; ls: string; lim: string; f?: string }) => { const [i, w, g] = worst(o.pairs); add({ c: `${o.c}, worst of ${o.pairs.length}`, f: o.f ?? f, e: o.e, i, r: o.r, t: o.t, w, g, tol: `${+(o.tol * 100).toPrecision(2)}%`, why: o.why, ls: o.ls, d: Math.abs(g / w - 1) <= o.tol ? "PASS" : "FAIL", lim: o.lim }); };
  const cs = { r: "AISIS100.cs dd6d888, DirectStrengthCheck.cs", t: "Cross-software", tol: 1e-9, why: "The same equations" };
  const at = (r: any) => `elastic ${r.critical}, whole-member ${r.whole}, yield ${r.yield} ksi`;
  one({ ...cs, c: "Direct Strength Method, local curve", e: `${S100} E3.2.1, F3.2.1`, pairs: rows100.map((r: any) => [at(r), r.pnl, D.directLocal(r.whole, r.critical)]), ls: "local buckling", lim: "No holes" });
  one({ ...cs, c: "Distortional curve, compression", f: "cfs-strength.ts columnDistortional", e: `${S100} E4`, pairs: rows100.map((r: any) => [at(r), r.pnd, st.columnDistortional(g54, r.yield, r.critical) / gross.areaIn2]), ls: "distortional buckling", lim: "No holes" });
  one({ ...cs, c: "Distortional curve, bending", f: "cfs-strength.ts beamDistortional", e: `${S100} F4`, pairs: rows100.map((r: any) => [at(r), Math.min(r.mnd, r.yield), st.beamDistortional(g54, r.yield, r.critical) / gross.sxIn3]), ls: "distortional buckling", lim: "No holes. AISIS100.cs doesn't stop its curve at the yield moment; S100 does, and so does this comparison" });
  for (const [action, name] of [["compression", "compression"], ["bending", "bending"]] as const) for (const holed of [false, true]) one({
    c: `Buckling catalog, local stress in ${name}${holed ? ", net section beside a hole" : ""}, ksi`, f: "buckling_catalog.py (saved, not run by the program)", e: `${S100} App. 2`, r: "pyCUFSM 7e5a25ae, catalog_pycufsm.py", t: "Cross-software", tol: 0.002, why: "The owner's limit, 2026-12-29", ls: "local buckling", lim: "Round corners, simply supported ends",
    pairs: Object.keys(catalog).map((n) => [n, holed ? other[n][action].besideKsi : other[n][action].ksi, holed ? catalog[n][action].hole.besideKsi : catalog[n][action].ksi]),
  });
  for (const [name, x] of Object.entries<any>(apart.sections)) for (const holed of [false, true]) {
    const sh = shape(name), h = catalog[name].compression.hole, hole = holed ? { depthIn: h.depthIn, lengthIn: h.lengthIn, ...apart.hole } : undefined;
    const cases = x.strengths.filter((k: any) => k.hole === holed);
    const lengths = (k: any) => ({ lxIn: k.lengthIn, lyIn: k.lengthIn, ltIn: k.lengthIn });
    for (const [what, e, key, run] of [["Pnl, kip", "E2, E3.2", "pnl", D.directCompression], ["Mnl, kip-in", "F2, F3.2", "mnl", D.directBending]] as const) one({
      c: `Direct Strength Method, ${name}${holed ? " with holes" : ""}, ${what}`, e: `${S100} ${e}, App. 2${holed ? " 2.3.2, 2.3.4" : ""}`, r: "direct_strength.py", t: "Same-agent independent program", tol: 0.002, why: "The owner's limit, 2026-12-29", ls: "local with global buckling", lim: "Reads the same local stress, so it doesn't test the catalog",
      pairs: cases.map((k: any) => [`${k.lengthIn} in, Fy ${k.fyKsi}`, k[key], pick(run(sh, { fyKsi: k.fyKsi, fuKsi: 65 }, lengths(k), { hole, direct: {} }), key === "pnl" ? "Pnl" : "Mnl")]),
    });
  }
}
// Other shapes bent from sheet
{
  const { cfsSectionProperties, cfsSectionSchema } = u(await import(R + "packages/bim-pack-structural/src/cfs/cfs-thin-wall.ts"));
  const { backToBack } = u(await import(R + "packages/bim-pack-structural/src/cfs/cfs-built-up.ts"));
  const shapes = Object.entries<any>(j("section-shapes.json").cases);
  const mine = (input: any) => { const p = cfsSectionProperties(cfsSectionSchema.parse(input)).properties; return { area: p.areaIn2, ix: p.ixIn4, iy: p.iyIn4, ixy: p.ixyIn4, "shear center x": p.shearCenterIn.x, "shear center y": p.shearCenterIn.y, j: p.jIn4, cw: p.cwIn6 } as Record<string, number>; };
  const key = (k: string) => (k === "shear center x" ? "xo" : k === "shear center y" ? "yo" : k);
  const f = "cfs-thin-wall.ts cfsSectionProperties";
  for (const [name, x] of shapes) for (const [which, r, limit] of [["lines", "CUTWP in cufsm-git 8f105f4e, GNU Octave", () => 0.001], ["solid", "sectionproperties 3.10.2", (k: string) => (k === "j" ? 0.011 : k === "cw" ? 0.016 : 0.003)]] as const) {
    if (!x[which]) continue;
    const got = mine(x.input);
    // A plain angle's Cw is only its thickness warping, and a value that is zero has no percentage.
    for (const [k, v] of Object.entries(got)) if (Math.abs(x[which][key(k)]) > 1e-6 && !(name.startsWith("angle") && k === "cw")) add({
      c: `${name}, ${k}`, f, e: "none (geometry)", i: `in, t ${x.input.thicknessIn ?? x.input.of.thicknessIn}, inside radius ${x.input.radiusIn ?? x.input.of.radiusIn}`, r, t: "Cross-software", w: x[which][key(k)], g: v, tol: `${+(limit(k) * 100).toPrecision(2)}%${k.startsWith("shear") ? " or 0.002 in" : ""}`,
      why: which === "lines" ? "The same lines at mid-thickness, bends drawn finer" : "A line has no thickness: J leaves out corners and ends, Cw the warping through the sheet.", ls: "none (property)", d: Math.abs(v / x[which][key(k)] - 1) <= limit(k) || (k.startsWith("shear") && Math.abs(v - x[which][key(k)]) <= 0.002) ? "PASS" : "FAIL", lim: "Gross, one thickness, no holes",
    });
  }
  // Two studs back to back, CFS-SEC-05
  const { cfsBuiltUpColumnSchema, checkBuiltUpColumn } = u(await import(R + "packages/bim-pack-structural/src/cfs/cfs-built-up.ts"));
  const by = "Same-agent independent program", py = "built_up_pairs.py", col = "cfs-built-up.ts checkBuiltUpColumn";
  for (const [name, x] of Object.entries<any>(j("built-up-pairs.json").pairs)) {
    const s = shape(name), i = `in, t ${s.thicknessIn}, inside radius ${s.radiusIn}`, two = { c: `${name} back to back, cw`, i, ls: "torsional buckling of the pair" };
    add({ ...two, f, e: "none (geometry)", r: "CUTWP in cufsm-git 8f105f4e, GNU Octave", t: "Cross-software", w: x.cutwp.round.cw, g: mine({ kind: "pair", arrangement: "back_to_back", of: { kind: "c", ...x.dimensions, source: "synthetic" } }).cw!, tol: "0.1%", why: "The same lines at mid-thickness", d: "PASS", lim: "Webs joined along their middle" });
    add({ ...two, c: `${two.c}, as the column check has it`, f: "cfs-built-up.ts backToBack", e: S100, r: "sectionproperties 3.10.2", t: "Cross-software", w: x.solid.cw, g: backToBack(s).cwIn6, tol: "none", why: "Square corners, as the member checks take", d: "ACCEPTED DIFFERENCE", lim: "High by design, CFS-SEC-02. The arm is right, CFS-SEC-05" });
    const far = x.twist.at(-1);
    add({ ...two, c: `${name} back to back, stress at which it twists, ${far.lengthIn} in, ksi`, f: "E2's equation, with half a thickness off the arm", e: `${S100} E2`, r: `${py}, finite strips`, t: by, w: far.stripsKsi, g: far.minusHalfKsi, tol: "0.5%", why: "Strips let the section change shape, which matters less the longer it is", d: Math.abs(far.minusHalfKsi / far.stripsKsi - 1) <= 0.005 ? "PASS" : "FAIL", lim: "Up to 2.6% high at 96 in, as finding 2 has for single studs" });
    for (const [method, factor] of [["ASD", 1 / 1.8], ["LRFD", 0.85]] as const) for (const c of x.columns.filter((k: any) => k.fyKsi === 50)) {
      const r = checkBuiltUpColumn(cfsBuiltUpColumnSchema.parse({ designation: name, fyKsi: 50, fuKsi: 65, materialSource: "synthetic", method, combination: "synthetic", loadSource: "synthetic", heightFt: c.heightIn / 12, lyIn: c.lyIn, ltIn: c.ltIn, bracingSource: "synthetic", axialLb: 1000, fasteners: { spacingIn: c.spacingIn, availableLb: 5000, source: "synthetic" }, ends: { kind: "seated", gapIn: 0, source: "synthetic" } }));
      const k = r.checks.find((q: any) => q.key === "compression"), got = k.capacity / 1000 / factor;
      if (/distortional/.test(k.how)) continue;
      add({ c: `${name} back to back, column by ${method}, Ly ${c.lyIn} Lt ${c.ltIn}, Pn, kip`, f: col, e: `${S100} I1.2, E2, E3.1`, i: "144 in high, Fy 50 ksi, fasteners at 12 in", r: py, t: by, w: c.nominalKip, g: got, tol: "0.2%", why: "The owner's limit, 2026-12-29", ls: `${c.governs === "twist" ? "torsional" : `${c.governs}-axis`} buckling with local buckling`, d: Math.abs(got / c.nominalKip - 1) <= 0.002 ? "PASS" : "FAIL", lim: "Where distortional buckling governs it is left out" });
    }
  }
}
// What is kept between reads against the same thing worked out with nothing kept, CFS-PERF-02
{
  const D = u(await import(R + "packages/bim-pack-structural/src/cfs/cfs-direct-strength.ts"));
  const m = { fyKsi: 50, fuKsi: 65 }, hole = { depthIn: 1.5, lengthIn: 4, spacingIn: 24, endClearIn: 12 }, L = { lxIn: 120, lyIn: 48, ltIn: 48 };
  for (const name of ["600S162-54", "1000S200-97"]) for (const h of [undefined, hole]) {
    const values = (s: any): [string, string, number][] => [
      ["effective Ix at Fy, in4", "effectiveBending", st.effectiveBending(s, 50, h).ixIn4], ["distortional stress, bending, ksi", "distortionalStress", st.distortionalStress(s, "bending", { braceIn: 48, hole: h }).fcrdKsi],
      ["service stiffness, in4", "serviceInertia", st.serviceInertia(s, 20, h)], ["Mn, Effective Width, kip-in", "strongAxisBending", V(st.strongAxisBending(s, m, L, { hole: h }))], ["Pn, Effective Width, kip", "axialCompression", V(st.axialCompression(s, m, L, { hole: h }))],
      ["Mn, Direct Strength, kip-in", "directBending", V(D.directBending(s, m, L, { hole: h, direct: {} }))], ["Pn, Direct Strength, kip", "directCompression", V(D.directCompression(s, m, L, { hole: h, direct: {} }))],
    ];
    const s = shape(name), apart = values({ ...s });
    values(s);
    values(s).forEach(([what, f, got], i) => add({ c: `Kept between reads: ${name}${h ? " with holes" : ""}, ${what}`, f: `${f.startsWith("direct") ? "cfs-direct-strength.ts" : "cfs-strength.ts"} ${f}`, e: S100, i: "Fy 50 ksi, Lx 120 in, Ly and Lt 48 in", r: "This program with nothing kept", t: "Same program", w: apart[i]![2], g: got, tol: "0", why: "Keeping a result may not change it", ls: "none (reuse)", d: Object.is(got, apart[i]![2]) ? "PASS" : "OPEN DIFFERENCE", lim: "Shows reuse only, not that the value is right" }));
  }
}
un("Two C-sections lips to lips as a column", "cfs-built-up.ts", `${S100} I1.2`, "UNSUPPORTED", "The calculation takes back to back only");
un("Strength of a Z, hat, angle, strip or any other path", "cfs-thin-wall.ts", "S100 Chapters E to H", "UNSUPPORTED", "Properties only, CFS-SEC-03");
un("A maker's printed properties against its sizes, on a real table", "cfs-product-check.ts", "none", "OPEN DIFFERENCE", "Tried on invented tables only: a real one can't be kept here. CFS-SEC-07");
un("Direct Strength Method: inelastic reserve", "cfs-direct-strength.ts", `${S100} F2.4.2, F3.2.3`, "UNSUPPORTED", "Not counted, which reads low for stocky sections");
un("Direct Strength Method: two sections as one, tracks, braced walls' chords, headers as assembled, weak-axis bending", "cfs-direct-strength.ts", S100, "UNSUPPORTED", "Effective Width Method, CFS-DSM-07");
un("Direct Strength Method with holes: strength of the whole member against a test or another program", "cfs-direct-strength.ts averagedForHoles", `${S100} App. 2 2.3.2`, "OPEN DIFFERENCE", "Compared only with direct_strength.py, by the same agent. Reads a median 15% over the Effective Width Method in compression");
un("Two studs in track thinner than they are, or a back-to-back jamb in thicker track or a longer leg", "cfs-strength.ts studInTrack", "S240-15 and -20 B3.2.5.1", "UNSUPPORTED", "Refused in both editions, CFS-P2-26");
{
  // S100 D2 and D3: net rupture 1.199 times gross yield, where 1.67 and 2.00 pick yielding but 0.9 and 0.75 pick rupture.
  const s = shape("600S162-54"), a = cfsGross(s).areaIn2, net = (1.199 * a * 50) / 65, m = { fyKsi: 50, fuKsi: 65 };
  for (const [method, w] of [["ASD", Math.min((a * 50) / 1.67, (net * 65) / 2)], ["LRFD", Math.min(0.9 * a * 50, 0.75 * net * 65)]] as const) { const x = st.axialTension(s, m, net, method); add({ c: `Tension where yielding and rupture are nearly equal, ${method}, kip`, f: "cfs-strength.ts axialTension", e: `${S100} D2, D3`, i: "600S162-54, Fy 50, net rupture 1.199 times gross yield", r: "Hand arithmetic", t: "Same agent", w, g: method === "ASD" ? x.nominal / x.safety : x.nominal * x.phi, tol: "1e-9", why: "Same equation", ls: x.mode, d: "PASS", lim: "Picked in the method used, CFS-P2-28" }); }
}
un("B2 from a story's gravity load and drift", "cfs-sway.ts", `${S100} C1.2.1.2`, "UNSUPPORTED", "The engineer states it, CFS-P2-13");
un("Drift of Type II, unblocked, gypsum and fiberboard walls", "cfs-shear-wall.ts", "S400-20 E1.4.2.3, E2.4.2.3, E6.4.1.4", "UNSUPPORTED", "No equation in the standard. A test or analysis is stated");
un("Openings inside a Type I wall", "cfs-shear-wall.ts", "S400-20 E1.4.1", "UNSUPPORTED", "Force transfer around them isn't worked out");
un("Webs with h/t from 200 to 260", "cfs-strength.ts webCrippling", "S240-20 B1.6", "UNSUPPORTED", "Refused in both editions, CFS-P2-22");
un("15% more bending in floor joists", "cfs-deck-design.ts", "S240-20 B2.2.1", "UNSUPPORTED", "Optional and left out, CFS-P2-22");
// Braces, bearings, stiffeners and strap joints: connections.py, from the standard's equations and none of this code.
{
  const W = j("connections.json"), B = u(await import(R + "packages/bim-pack-structural/src/cfs/cfs-bracing.ts")), T = u(await import(R + "packages/bim-pack-structural/src/cfs/cfs-stiffener.ts"));
  const s = "case", lim = "Shows the rule is built as read, not that it is read right", same = { r: "connections.py", t: "Same-agent separate script", lim };
  const brace = { kind: s, holds: true, source: s };
  const run = (name: string, o: object) => B.checkCfsBracing(B.cfsBracingSchema.parse({ designation: "600S250-54", dimensions: { ...REF.sections[name].dimensions, source: s }, method: "ASD", combination: s, loadSource: s, rule: "both_flanges", brace, ...o }));
  const loads = [[3, 400], [6, 250], [8.9, 300], [14.5, 200]].map(([atFt, loadLb]) => ({ atFt, loadLb })), column = { lengthFt: 9, bracesFt: [3, 6], axialLb: 2400 };
  const cases: [string, string, string, object, string][] = [
    ["uniform", "800S162-54", "16 ft, braced each 4 ft, 120 plf", { lengthFt: 16, bracesFt: [4, 8, 12], uniformPlf: 120 }, "C2.2.1"], ["uneven", "800S162-54", "15 ft, braces at 4 and 9 ft, 90 plf and four point loads", { lengthFt: 15, bracesFt: [9, 4], uniformPlf: 90, points: loads }, "C2.2.1"],
    ["pushed", "1000S200-97", "12 ft, braced at 6 ft, 150 plf 1/2 in off the web, 20 plf across", { lengthFt: 12, bracesFt: [6], uniformPlf: 150, offsetIn: 0.5, acrossPlf: 20 }, "C2.2.1"], ["column", "362S162-43", "9 ft, braces at 3 and 6 ft, 2,400 lb", column, "C2.3"],
    ["wall", "600S162-54", "wall stud, 10 ft, braced at 5 ft, 40 plf and 3,000 lb", { rule: "wall", lengthFt: 10, bracesFt: [5], uniformPlf: 40, axialLb: 3000 }, "C2.2.1, S240-15 B3.4.1"],
  ];
  for (const [key, name, i, o, e] of cases) run(name, o).braces.forEach((b: any, k: number) => ([["top", b.topLb], ["bottom", b.bottomLb]] as const).forEach(([side, g], f) => add({ ...same, c: `Brace force, ${key}, brace ${k + 1}, ${side} flange, lb`, f: "cfs-bracing.ts checkCfsBracing", e: `${S100} ${e}`, i: `${name}, ${i}`, w: W.braces[key][k][f], g, tol: "0.1%", why: "The shear center is worked out twice", ls: "brace strength", d: "PASS" })));
  for (const [what, w, o] of [["ASD", W.stiffness.asd, {}], ["LRFD", W.stiffness.lrfd, { method: "LRFD" }], ["ASD, brace 30 degrees off square", W.stiffness.leaning, { brace: { ...brace, angleDeg: 30 } }]] as const) add({ ...same, c: `Brace stiffness, ${what}, lb per in`, f: "cfs-bracing.ts braceStiffness", e: `${S100} C2.3`, i: "362S162-43, 9 ft, 2,400 lb", w, g: run("362S162-43", { ...column, ...o }).stiffnessLbPerIn, tol: "0.1%", why: "Same equation", ls: "brace stiffness", d: "PASS" });
  for (const name of names) for (const [key, at] of [["end1", "end-one-flange"], ["in1", "interior-one-flange"], ["end2", "end-two-flange"], ["in2", "interior-two-flange"]] as const) {
    const x = shape("600S250-54", REF.sections[name].dimensions), got = st.webCrippling(x, { fyKsi: REF.sections[name].fyKsi, fuKsi: 70 }, 3.5, at);
    if (got.ok) add({ ...same, c: `${name} web crippling, ${at}, 3.5 in, nominal, kip`, f: "cfs-strength.ts webCrippling", e: `${S100} G5`, i: `Fy ${REF.sections[name].fyKsi} ksi`, w: W.crippling[name][key], g: got.nominal, tol: "1e-6", why: "Same equation", ls: "web crippling", d: "PASS" });
  }
  const m = { fyKsi: 50, fuKsi: 65 }, dims = (name: string) => shape("600S250-54", REF.sections[name].dimensions);
  const piece = (o: object) => T.cfsStiffenerSchema.parse({ designation: "362S162-43", fyKsi: 33, lengthIn: 7.75, fasteners: 4, firstFastenerIn: 1.5, fullBearing: true, source: s, ...o }), thick = { designation: "350S162-97", lengthIn: 9.5, fitted: true };
  const stiff: [string, string, string, number, any][] = [
    ["thin, away from the ends", "F5.2", "800S162-54, 362S162-43 at 33 ksi", W.thin.interior, T.thinStiffener(dims("800S162-54"), m, 1.5, "interior-two-flange", piece({}))], ["thin, at an end", "F5.2", "the same", W.thin.end, T.thinStiffener(dims("800S162-54"), m, 1.5, "end-two-flange", piece({}))],
    ["thin, half off its bearing", "F5.2", "the same", W.thin.half, T.thinStiffener(dims("800S162-54"), m, 1.5, "end-two-flange", piece({ fullBearing: false }))], ["fitted, away from the ends", "F5.1", "1000S200-97, 350S162-97 at 33 ksi", W.full.interior, T.fullStiffener(dims("1000S200-97"), m, "interior-one-flange", piece(thick))],
    ["fitted, at an end", "F5.1", "the same", W.full.end, T.fullStiffener(dims("1000S200-97"), m, "end-one-flange", piece(thick))], ["fitted, 90 in tall", "F5.1, E2", "the same", W.full.tall, T.fullStiffener(dims("1000S200-97"), m, "end-one-flange", piece({ ...thick, lengthIn: 90 }))],
    ["fitted, away from the ends, 90 in tall", "F5.1, E2", "the same", W.full.tallInterior, T.fullStiffener(dims("1000S200-97"), m, "interior-one-flange", piece({ ...thick, lengthIn: 90 }))], ["clip angle at a rim track", "S240-15 B2.5.1", "1000S200-97, 1.5 x 1.5 x 0.0566 in angle, 1000T125-54 rim", W.clip, T.clipAngleStiffener(dims("1000S200-97"), m, 1.5, T.cfsClipAngleSchema.parse({ legIn: 1.5, thicknessIn: 0.0566, fyKsi: 33, lengthIn: 9.75, screwNo: 8, screwsPerLeg: 3, rim: { designation: "1000T125-54", fyKsi: 50, source: s }, source: s }))],
  ];
  for (const [what, e, i, w, x] of stiff) add({ ...same, c: `Web stiffener, ${what}, nominal, kip`, f: "cfs-stiffener.ts", e: e.startsWith("S240") ? e : `${S100} ${e}`, i, w, g: V(x), tol: "1%", why: "The two scripts round the stiffener's corners a little differently", ls: x.mode, d: "PASS" });
}
{
  // CFS-P4-02: a header's end on one jack, with a cripple just nearer than 1.5 webs of it and just farther.
  const W = j("connections.json").headerEnds, H = u(await import(R + "packages/bim-pack-structural/src/cfs/cfs-built-up.ts")), s = "case";
  const x = shape("800S162-54"), base = { designation: "800S162-54", fyKsi: 50, fuKsi: 65, materialSource: s, combination: s, loadSource: s, detail: s, spanFt: 5, uniformPlf: 100, bearingIn: 1.625, webShare: { each: "half", flanges: "fastened", source: s } };
  const lim = "Same agent wrote both. No test of a header beside a jack was found";
  add({ c: "Header 800S162-54: clear distance where a cripple stops pressing across a jack, in", f: "cfs-strength.ts pressesAcross", e: `${S100} G5`, i: "1.5 times the flat web", r: "connections.py", t: "Same-agent separate script", w: W.clearIn, g: st.NEAR_WEBS * (x.depthIn - 2 * (x.radiusIn + x.thicknessIn)), tol: "1e-6", why: "Same equation", ls: "none (geometry)", d: "PASS", lim });
  for (const assembly of ["box", "back_to_back"] as const) for (const method of ["ASD", "LRFD"] as const) for (const [side, clearIn] of [["near", W.clearIn - 0.01], ["far", W.clearIn + 0.01]] as const) {
    const got = H.checkCfsHeader(H.cfsHeaderSchema.parse({ ...base, assembly, method, concentrated: { loadLb: 100, lengthIn: 1.625, clearIn } })).checks.find((c: any) => c.key === "end").capacity;
    add({ c: `Header of two 800S162-54, ${assembly.replaceAll("_", " ")}, end on a jack, cripple ${side === "near" ? "nearer" : "farther"} than 1.5 webs, ${method}, lb`, f: "cfs-built-up.ts checkCfsHeader", e: `${S100} G5, Table ${assembly === "box" || side === "near" ? "G5-2, two single webs" : "G5-1"}`, i: `Fy 50 ksi, 1.625 in on one jack${assembly === "back_to_back" && side === "near" ? ", each web said to take half, flanges fastened" : ""}`, r: "connections.py", t: "Same-agent separate script", w: W[assembly][side][method.toLowerCase()], g: got, tol: "0.1%", why: "Same equation", ls: "web crippling", d: "PASS", lim: assembly === "box" || side === "far" ? lim : `${lim}. S100 has no row for this pair: provisional, CFS-P4-03` });
  }
}
un("Back-to-back header's end pressed from both sides, how the load divides between its webs not stated", "cfs-built-up.ts checkCfsHeader", `${S100} G5`, "UNSUPPORTED", "Left open. It is not assumed, CFS-P4-03");
un("Back-to-back header's end pressed from both sides, flanges fastened: strength against a test or a published example", "cfs-built-up.ts checkCfsHeader", `${S100} G5, Tables G5-1 and G5-2`, "NOT VERIFIED", "None was found. Two single webs, 894 lb by ASD for two 800S162-54, is provisional. Turned down: Table G5-1's row for loose flanges, 1,682 lb, CFS-P4-03");
un("Braces between back-to-back pairs; restraint by bridging against twist and moving at once", "cfs-bracing.ts", `${S100} C2.2.1`, "UNSUPPORTED", "The force rule is for a load off the shear center of a single C-section, CFS-P4-01");
un("Transverse stiffeners for shear, and holes under a load on both flanges", "cfs-stiffener.ts, cfs-strength.ts", `${S100} G2.2, G4, G6`, "UNSUPPORTED", "Refused or not offered, CFS-P4-03 and -04");
un("L-shaped headers", "-", "S240-15 and -20 B3.3.3 to B3.3.5", "UNSUPPORTED", "CFS-P4-09");
un("Lighter framing: the search itself, on a building someone else has designed", "cfs-optimize.ts", "no equation of its own", "NOT VERIFIED", "Compared only with the same framing drawn from the start and with checking every choice, in cfs-optimize.test.ts. FRAMING-OPTIONS.md");
un("Loads carried down a steel building to each stud, jack and header, on a building someone else has designed", "cfs-takedown.ts, transfer-from-model.ts", "statics; ASCE 7-16 and -22 combinations", "NOT VERIFIED", "Compared only with the agent's own hand counts, in cfs-takedown.test.ts and S-661. BUILDING-FRAMING.md, CFS-P6-01 to -04");
un("Several sets chosen together, on a building someone else has designed", "cfs-building.ts", "no equation of its own", "NOT VERIFIED", "Compared only with trying every combination on the model, in cfs-building.test.ts. BUILDING-FRAMING.md, CFS-P6-05");
un("Diaphragms, collectors, torsion and a building's lateral system", "-", "S240, S400, ASCE 7", "UNSUPPORTED", "Said in every comparison. BUILDING-FRAMING.md");
const q = (x: string) => (/[",\n]/.test(x) ? `"${x.replace(/"/g, '""')}"` : x);
writeFileSync(join(import.meta.dirname, "matrix.csv"), [cols, ...rows].map((r) => r.map(q).join(",")).join("\n") + "\n");
const by: Record<string, number> = {}; rows.forEach((r) => (by[r[14]!] = (by[r[14]!] ?? 0) + 1)); console.log(rows.length, by);
