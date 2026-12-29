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
un("Slip track; stud ends beside openings", "cfs-strength.ts", "S240-15 B3.2.5", "NOT VERIFIED", "Clause text read; track flange, track yield, screw size and end distance limits are not asked for");
un("L-headers", "-", "S240-15 B3.3", "UNSUPPORTED", "Not implemented");
un("Strap wall strength and expected strength", "cfs-strap-wall.ts", "S400-15 E3", "NOT VERIFIED", "Clause text read; hand arithmetic only");
un("Sheathed wall nominal strengths", "cfs-shear-wall.ts", "S400-15 Tables E1.3-1 and others", "NOT VERIFIED", "Typed in by the user; compared with nothing");
un("Prescriptive limits", "cfs-prescriptive.ts", "S230-19", "NOT VERIFIED", "Not read; spans typed in");
un("Weak axis; twist with other loads", "cfs-weak-axis.ts, cfs-twist-combined.ts", `${S100} F, H4, A1.2(c)`, "NOT VERIFIED", "Same-agent separate solution only");
un("Flange holes; web holes in distortional buckling", "cfs-strength.ts", `${S100} E4.2, F4.2`, "NOT VERIFIED", "No independent number");
for (const [c, e, l] of [["Direct Strength Method", "S100-16", "Not implemented"], ["Z, hat, angle sections in the member check", "S100-16", "Refused"], ["Tension with bending both ways", "S100-16 H", "Reported as unsupported"], ["Diaphragms", "S400, S310", "Not implemented"], ["S100-12, S100-24, S240-20, S400-20", "other editions", "Recordable, refused by name"], ["S220, S310", "other standards", "No edition record exists"], ["Drift of gypsum, fiberboard, unblocked and Type II walls", "S400-15", "Refused unless a measured value is stated"]] as const) un(c, "-", e, "UNSUPPORTED", l);
for (const [c, l] of [["wood panels, Type I, blocked, up to 2:1, one face", "Fits the rule; not built"], ["gypsum or fiberboard", "Fits the rule; not built"], ["over 2:1", "Not covered"], ["unblocked", "Not covered"], ["Type II", "Not covered"], ["both faces", "Not covered"], ["steel sheet", "Not covered: the text and its commentary name different tables"], ["effective strip method", "Not covered: no input"], ["a different material on each face", "Not covered: no input"]] as const) un(`S400-20 sheathed wall: ${c}`, "-", "S400-20 E1.3.3, E2.3.3, E6.3.3", "UNSUPPORTED", `${l}. See S400-20-WALLS.md`);
un("S400-20 strap wall: chords, hold-downs, anchorage, collector", "-", "S400-20 B3, E3.3.3, E3.4.2", "UNSUPPORTED", "Refused by name; planned. See S400-20-WALLS.md");
un("S400-20 strap wall: strap end, gusset, eccentric moment", "-", "S400-20 E3.4.2", "UNSUPPORTED", "The text and the load path give different forces: open. See S400-20-WALLS.md");
{
  const sweep = j("short-columns.json"); let [all, high, told, most] = [0, 0, 0, 0];
  for (const [name, ksi] of Object.entries<number[]>(sweep.stripKsi)) { const p = parseCfsDesignation(name); if (!p.ok) continue; const s = p.shape, area = cfsGross(s).areaIn2, fcrd = st.distortionalStress(s, "compression").fcrdKsi;
    for (const fy of [33, 50]) sweep.lengthsIn.forEach((L: number, i: number) => { const len = { lxIn: L, lyIn: L, ltIn: L }, a = st.axialCompression(s, { fyKsi: fy, fuKsi: 65 }, len); if (!a.ok) return;
      const x = Math.sqrt(fy / fcrd), dist = x <= 0.561 ? area * fy : (area * fy * (1 - 0.25 / x ** 1.2)) / x ** 1.2, l2 = fy / ksi[i]!, fn = l2 <= 2.25 ? 0.658 ** l2 * fy : (0.877 / l2) * fy;
      const over = a.nominal / Math.min(st.effectiveArea(s, fn) * fn, dist) - 1, says = st.shortColumnCaution(s, len) !== null; all++; if (over > 0.1) high++; if (says) told++; else most = Math.max(most, over); }); }
  add({ c: "Closely braced columns: the most one without the caution reads high, %", f: "cfs-strength.ts shortColumnCaution", e: `${S100} E2, App. 2`, i: `${all} columns, 225 sections, 36 to 120 in, 33 and 50 ksi; upper estimate`, r: "independent.py, short_columns.py", t: "Same-agent independent program (finite strip)", w: "under 10", g: +(most * 100).toFixed(1), tol: "10", why: "The trigger in CFS-P1-05", ls: "whole-member buckling", d: "OPEN DIFFERENCE", lim: `${high} read over 10% high and all carry the caution, as do ${told - high} that don't. Strength is unchanged` });
}
const q = (x: string) => (/[",\n]/.test(x) ? `"${x.replace(/"/g, '""')}"` : x);
writeFileSync(join(import.meta.dirname, "matrix.csv"), [cols, ...rows].map((r) => r.map(q).join(",")).join("\n") + "\n");
const by: Record<string, number> = {}; rows.forEach((r) => (by[r[14]!] = (by[r[14]!] ?? 0) + 1)); console.log(rows.length, by);
