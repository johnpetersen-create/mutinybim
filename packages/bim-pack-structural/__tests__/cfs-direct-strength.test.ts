/**
 * @jest-environment node
 *
 * The Direct Strength Method against work done apart from it: the 2006 AISI
 * design guide's worked example, AISIS100.cs, and two Python programs in
 * docs/review/cfs-verification that share no code with this engine.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import type { ModelState } from "@permitzip/bim-kernel";
import { building, structural } from "@permitzip/bim-script";
import {
  averagedForHoles, axialCompression, CFS_MEMBER_CALC, CFS_SELECT_CALC, cfsGross, cfsMemberSchema, cfsSpansSchema, cfsWallOf, checkCfsMember, checkCfsSpans, directBending, directCompression, directInertia, directLocal, elasticBuckling, parseCfsDesignation, type CfsBucklingValue, type CfsShape,
} from "@permitzip/bim-pack-structural";
import { CFS_BUCKLING } from "../src/cfs/cfs-buckling-catalog.generated";
import { DESIGN, edit, empty, floor, ft, inch, read as readFloor, row, withCodes } from "./fixtures/steel-deck";
import { beamDistortional, columnDistortional, distortionalStress, effectiveArea, globalBeamStress, globalColumnStress, shortColumnCaution } from "../src/cfs/cfs-strength";

const file = <T,>(name: string) => JSON.parse(readFileSync(join(__dirname, "../../../docs/review/cfs-verification", name), "utf8")) as T;
type Dimensions = { webIn: number; flangeIn: number; lipIn: number; thicknessIn: number; radiusIn: number };
interface Made { ksi: number; halfWaveIn: number; mixed: boolean; hole: { depthIn: number; lengthIn: number; besideKsi: number; besideHalfWaveIn: number; ksi: number; at: string } }
const CATALOG = file<{ sections: Record<string, { dimensions: Dimensions; compression: Made; bending: Made }> }>("buckling-catalog.json").sections;
const NAMES = Object.keys(CATALOG);
const shape = (d: string, dimensions = {}): CfsShape => { const p = parseCfsDesignation(d, dimensions); if (!p.ok) throw new Error(p.reason); return p.shape; };
const G50 = { fyKsi: 50, fuKsi: 65 };
const HELD = { lxIn: 1, lyIn: 1, ltIn: 1 };
const off = (got: number, want: number) => Math.abs(got / want - 1);
const ok = <T extends { ok: boolean }>(r: T) => { if (!r.ok) throw new Error(JSON.stringify(r)); return r as Extract<T, { ok: true }>; };

installFirstPartyAddOns();

describe("the AISI design guide's worked example, 9CS2.5x059 (2006)", () => {
  const section = { webIn: 9, flangeIn: 2.5, lipIn: 0.773, thicknessIn: 0.059, radiusIn: 0.1875 };
  const s = shape("900S250-54", section);
  const steel = { fyKsi: 55, fuKsi: 70 };
  const ran = { section, localHalfWaveIn: 5, program: "CUFSM", date: "2006-01-01", source: "AISI Direct Strength Method Design Guide" };
  // Printed as parts of the yield load and moment.
  const direct = { stated: [
    { ...ran, action: "compression" as const, localKsi: 0.12 * 55, distortionalKsi: 0.27 * 55 },
    { ...ran, action: "bending" as const, localKsi: 0.67 * 55, distortionalKsi: 0.85 * 55 },
  ] };
  it("held column: 19.4 kip local, 19.6 distortional", () => {
    const r = ok(directCompression(s, steel, HELD, { direct }));
    expect(r.nominal).toBeCloseTo(19.4, 1);
    expect(r.notes[0]).toMatch(/Pnl 19\.4\d+ kip, Pnd 19\.5[5-9]\d* kip|Pnl 19\.4\d+ kip, Pnd 19\.6\d* kip/);
  });
  it("20 ft column held the weak way: 15.2 kip", () => {
    const r = ok(directCompression(s, steel, { lxIn: 240, lyIn: 1, ltIn: 1 }, { direct }));
    expect(r.nominal).toBeCloseTo(15.2, 1);
    expect(r).toMatchObject({ clause: "E2, E3.2", mode: "flexural-torsional buckling with local buckling" });
  });
  it("held beam: 94 kip-in local, 93 distortional, and 0.96 of the inertia at 0.6 of that", () => {
    expect(ok(directBending(s, steel, HELD, { direct, braced: true })).nominal).toBeCloseTo(92.5, 1);
    expect(ok(directBending(s, steel, HELD, { direct, localOnly: true })).nominal).toBeCloseTo(93.6, 1);
    const i = directInertia(s, 55.88, HELD, { direct, braced: true });
    expect("ixIn4" in i && i.ixIn4 / cfsGross(s).ixIn4).toBeCloseTo(0.963, 2);
  });
  it("agrees with the Effective Width Method within what the two are known to differ by", () => {
    expect(off(15.2, ok(axialCompression(s, steel, { lxIn: 240, lyIn: 1, ltIn: 1 })).nominal)).toBeLessThan(0.25);
  });
});

it("the method's curves match AISIS100.cs at every limit (E3.2, E4, F3.2, F4)", () => {
  const { rows } = file<{ rows: { critical: number; whole: number; yield: number; pnl: number; pnd: number; mnl: number; mnd: number }[] }>("direct-strength-s100.json");
  const s = shape("600S162-54");
  const g = cfsGross(s);
  expect(rows.length).toBe(51);
  for (const r of rows) {
    expect(off(directLocal(r.whole, r.critical), r.pnl)).toBeLessThan(1e-9);
    expect(off(directLocal(r.whole, r.critical), r.mnl)).toBeLessThan(1e-9);
    expect(off(columnDistortional(s, r.yield, r.critical) / g.areaIn2, r.pnd)).toBeLessThan(1e-9);
    // Its F4 curve runs on past the yield moment, where S100 stops.
    expect(off(beamDistortional(s, r.yield, r.critical) / g.sxIn3, Math.min(r.mnd, r.yield))).toBeLessThan(1e-9);
  }
  // Slenderness of 0.776: nothing lost on one side of it, almost nothing on the other.
  expect(directLocal(1, 1 / 0.7759 ** 2)).toBe(1);
  expect(directLocal(1, 1 / 0.7761 ** 2)).toBeLessThan(1);
  expect(directLocal(1, 1 / 0.7761 ** 2)).toBeGreaterThan(0.998);
});

interface Apart { hole: { spacingIn: number; endClearIn: number }; sections: Record<string, { strengths: { hole: boolean; lengthIn: number; fyKsi: number; fcreColumn: number; fcreBeam: number; pnl: number; mnl: number }[] }> }
const APART = file<Apart>("direct-strength.json");
it.each(Object.keys(APART.sections))("%s: whole-member stress and local strength match a program written apart, plain and with holes", (name) => {
  const s = shape(name);
  const { depthIn, lengthIn } = CATALOG[name]!.compression.hole;
  const punched = { depthIn, lengthIn, ...APART.hole };
  for (const w of APART.sections[name]!.strengths) {
    const hole = w.hole ? punched : undefined;
    const L = { lxIn: w.lengthIn, lyIn: w.lengthIn, ltIn: w.lengthIn };
    const steel = { fyKsi: w.fyKsi, fuKsi: 65 };
    const g = hole ? averagedForHoles(s, hole) : cfsGross(s);
    expect(off(globalColumnStress(g, L).fcreKsi, w.fcreColumn)).toBeLessThan(2e-3);
    expect(off(globalBeamStress(g, L), w.fcreBeam)).toBeLessThan(2e-3);
    const part = (r: { notes: readonly string[] }, key: string) => +new RegExp(`${key} ([\\d.]+)`).exec(r.notes[0]!)![1]!;
    expect(off(part(ok(directCompression(s, steel, L, { hole, direct: {} })), "Pnl"), w.pnl)).toBeLessThan(2e-3);
    expect(off(part(ok(directBending(s, steel, L, { hole, direct: {} })), "Mnl"), w.mnl)).toBeLessThan(2e-3);
  }
});

describe("the catalog", () => {
  it("is the finite strip analysis's own output, rounded down", () => {
    expect(NAMES).toHaveLength(225);
    expect(Object.keys(CFS_BUCKLING)).toEqual(NAMES);
    for (const n of NAMES) {
      const c = CATALOG[n]!;
      const s = shape(n);
      const h = c.compression.hole;
      for (const action of ["compression", "bending"] as const) {
        const b = c[action];
        for (const [hole, ksi] of [[undefined, b.ksi], [{ depthIn: h.depthIn, lengthIn: h.lengthIn, spacingIn: 24, endClearIn: 12 }, b.hole.ksi]] as const) {
          const read = elasticBuckling(s, action, hole, {});
          if ("missing" in read) throw new Error(read.missing);
          expect(read.localKsi).toBeLessThanOrEqual(ksi);
          expect(read.localKsi / ksi).toBeGreaterThan(0.9998);
        }
      }
    }
  });
  it("matches pyCUFSM within 0.2% on all 900 stresses", () => {
    const other = file<{ sections: Record<string, Record<"compression" | "bending", { ksi: number; besideKsi: number }>> }>("catalog-pycufsm.json").sections;
    let [worst, compared] = [0, 0];
    for (const n of NAMES) for (const a of ["compression", "bending"] as const) {
      const [mine, theirs] = [CATALOG[n]![a], other[n]![a]];
      worst = Math.max(worst, off(theirs.ksi, mine.ksi), off(theirs.besideKsi, mine.hole.besideKsi));
      compared += 2;
    }
    expect(compared).toBe(900);
    expect(worst).toBeLessThan(0.002);
  });
  it("stays under what clamped plates could take, so the guard on stated stresses can't refuse a true one", () => {
    for (const n of NAMES) for (const action of ["compression", "bending"] as const) {
      const [d, b] = [CATALOG[n]!.dimensions, CATALOG[n]![action]];
      const stated = [{ action, section: d, localKsi: b.ksi, localHalfWaveIn: b.halfWaveIn, program: "test", date: "2026-12-29", source: "test" }];
      expect([n, action, elasticBuckling(shape(n), action, undefined, { stated })]).toEqual([n, action, expect.objectContaining({ localKsi: b.ksi })]);
    }
  });
});

const D54 = CATALOG["600S162-54"]!.dimensions;
const stated = (over: Partial<CfsBucklingValue> = {}): CfsBucklingValue => ({ action: "compression", section: D54, localKsi: 12, localHalfWaveIn: 4.5, program: "CUFSM 5.40", date: "2026-12-29", source: "test run", ...over });

describe("a buckling stress is used for its own section and hole, and no other", () => {
  const s = shape("600S162-54");
  const punched = { depthIn: 1.5, lengthIn: 4, spacingIn: 24, endClearIn: 12 };
  it("a stated one stands in for the catalog's", () => {
    expect(elasticBuckling(s, "compression", undefined, { stated: [stated()] })).toMatchObject({ localKsi: 12, source: expect.stringContaining("CUFSM 5.40, 2026-12-29, test run") });
    expect(elasticBuckling(s, "bending", undefined, { stated: [stated()] })).toMatchObject({ source: expect.stringMatching(/^catalog/) });
  });
  it.each([["webIn", 0.002], ["flangeIn", 0.002], ["lipIn", 0.002], ["radiusIn", 0.002], ["thicknessIn", 0.0003]] as const)("one whose %s differs is passed over", (key, by) => {
    expect(elasticBuckling(s, "compression", undefined, { stated: [stated({ section: { ...D54, [key]: D54[key] + by } })] })).toMatchObject({ source: expect.stringMatching(/^catalog/) });
    expect(elasticBuckling({ ...s, ...(key === "webIn" ? { depthIn: s.depthIn + by } : { [key]: s[key] + by }) }, "compression", undefined, {})).toMatchObject({ missing: expect.stringContaining("with these dimensions") });
  });
  it("one for a plain web is not used with a hole, nor the other way round", () => {
    expect(elasticBuckling(s, "compression", punched, { stated: [stated()] })).toMatchObject({ source: expect.stringMatching(/^catalog/) });
    expect(elasticBuckling(s, "compression", undefined, { stated: [stated({ hole: { depthIn: 1.5, lengthIn: 4 } })] })).toMatchObject({ source: expect.stringMatching(/^catalog/) });
    expect(elasticBuckling(s, "compression", punched, { stated: [stated({ hole: { depthIn: 1.5, lengthIn: 4 } })] })).toMatchObject({ localKsi: 12 });
    expect(elasticBuckling(s, "compression", { ...punched, lengthIn: 4.5 }, {})).toMatchObject({ missing: expect.stringContaining("plain or with a 1.5 by 4 in web hole, not 1.5 by 4.5 in") });
  });
  it("without one the check stays open, and never falls back", () => {
    const own = shape("725S162-54");
    for (const r of [directCompression(own, G50, HELD, { direct: {} }), directBending(own, G50, HELD, { direct: {} })]) expect(r).toMatchObject({ ok: false, open: true, reason: expect.stringContaining("725S162-54") });
    expect(directInertia(own, 10, HELD, { direct: {} })).toHaveProperty("missing");
  });
  it("one in the wrong unit is refused", () => {
    // 12 ksi entered as MPa.
    expect(directCompression(s, G50, HELD, { direct: { stated: [stated({ localKsi: 82.7 })] } })).toMatchObject({ ok: false, reason: expect.stringMatching(/more than this section's plates could have/) });
  });
  it("leaves conflicting analyses open regardless of which one is listed first", () => {
    const high = stated({ localKsi: 12 });
    const low = stated({ localKsi: 6 });
    expect(elasticBuckling(s, "compression", undefined, { stated: [high, high] })).toMatchObject({ localKsi: 12 });
    for (const values of [[high, low], [low, high]]) {
      const direct = { stated: values };
      expect(directCompression(s, G50, HELD, { direct })).toMatchObject({ ok: false, open: true, reason: expect.stringMatching(/more than one/i) });
      expect(directBending(s, G50, HELD, { direct })).toMatchObject({ ok: true });
    }
  });
  it("a stated distortional stress stands in for Appendix 2's", () => {
    const at = (distortionalKsi?: number) => ok(directCompression(s, G50, HELD, { direct: { stated: [stated(distortionalKsi ? { distortionalKsi } : {})] } }));
    expect(at(8)).toMatchObject({ clause: "E4" });
    expect(at(8).nominal).toBeCloseTo(columnDistortional(s, 50, 8), 9);
    expect(at().notes[0]).toContain(`Pnd ${columnDistortional(s, 50, distortionalStress(s, "compression", {}).fcrdKsi).toFixed(3)}`);
  });
});

describe("where the method may be used (Table B4.1-1)", () => {
  // Each pair is one side and the other of a limit. No buckling stress exists for these, so inside the limit the check is open for want of one.
  const R = 0.03;
  const sized = (o: Partial<CfsShape>): CfsShape => ({ ...shape("600S162-54"), designation: "test", radiusIn: R, thicknessIn: 0.02, depthIn: 5, flangeIn: 2, lipIn: 0.5, ...o });
  const web = (ratio: number) => ({ depthIn: ratio * 0.02 + 2 * (0.02 + R) });
  it.each([
    ["web, bending", "bending", sized(web(299)), sized(web(301)), /h\/t of 301 is over 300/],
    ["web, compression", "compression", sized(web(499)), sized(web(501)), /h\/t of 501 is over 500/],
    ["flange", "compression", sized({ flangeIn: 159 * 0.02 + 0.1 }), sized({ flangeIn: 161 * 0.02 + 0.1 }), /b\/t of 161 is over 160/],
    ["lip", "compression", sized({ flangeIn: 3, lipIn: 59 * 0.02 + 0.05 }), sized({ flangeIn: 3, lipIn: 61 * 0.02 + 0.05 }), /d\/t of 61 is over 60/],
    ["bend", "compression", sized({ radiusIn: 0.38, lipIn: 0.6 }), sized({ radiusIn: 0.42, lipIn: 0.6 }), /R\/t of 21\.0 is over 20/],
    ["lip to flange", "compression", sized({ flangeIn: 1, lipIn: 0.69 }), sized({ flangeIn: 1, lipIn: 0.71 }), /over 0\.7 of its flange/],
  ] as const)("%s", (_, action, inside, outside, why) => {
    const run = (s: CfsShape) => (action === "bending" ? directBending(s, G50, HELD, { direct: {} }) : directCompression(s, G50, HELD, { direct: {} }));
    expect(run(inside)).toMatchObject({ ok: false, open: true });
    expect(run(outside)).toMatchObject({ ok: false, clause: "B4.1", reason: expect.stringMatching(why) });
    expect(run(outside)).not.toHaveProperty("open");
  });
  it("refuses a track, a steel out of range and a hole too big for the rules", () => {
    expect(directCompression(shape("600T125-54"), G50, HELD, { direct: {} })).toMatchObject({ ok: false, clause: "B4.1" });
    expect(directBending(shape("600S162-54"), { fyKsi: 90, fuKsi: 100 }, HELD, { direct: {} })).toMatchObject({ ok: false, clause: "B4.1" });
    expect(directCompression(shape("600S162-54"), G50, HELD, { hole: { depthIn: 5, lengthIn: 4, spacingIn: 24, endClearIn: 12 }, direct: {} })).toMatchObject({ ok: false });
  });
});

const STUD = { designation: "600S162-54", fyKsi: 50, fuKsi: 65, materialSource: "test", method: "ASD" as const, lengthFt: 9, lyIn: 48, ltIn: 48, bracingSource: "test", axialLb: 1500, uniformPlf: 24, combination: "test", loadSource: "test", service: { uniformPlf: 16, spanOver: 240, source: "test" } };
const member = (over: object = {}) => { const r = checkCfsMember(cfsMemberSchema.parse({ ...STUD, ...over })); if ("refused" in r) throw new Error(r.refused); return r; };
const check = (r: ReturnType<typeof member>, key: string) => { const c = r.checks.find((x) => x.key === key); if (!c) throw new Error(key); return c; };

describe("a member by the Direct Strength Method", () => {
  it("uses it in compression, bending, both together and deflection, and names it", () => {
    const [direct, width] = [member({ directStrength: {} }), member()];
    expect([check(direct, "compression").clause, check(width, "compression").clause]).toEqual(["E2, E3.2", expect.not.stringContaining("E3.2")]);
    const s = shape("600S162-54");
    const p = ok(directCompression(s, G50, { lxIn: 108, lyIn: 48, ltIn: 48 }, { direct: {} }));
    const m = ok(directBending(s, G50, { lyIn: 48, ltIn: 48 }, { direct: {} }));
    expect(check(direct, "compression").capacity).toBeCloseTo((p.nominal / 1.8) * 1000, 6);
    expect(check(direct, "bending").capacity).toBeCloseTo((m.nominal / 1.67) * (1000 / 12), 6);
    expect(check(direct, "axial_bending").ratio).not.toBeCloseTo(check(width, "axial_bending").ratio!, 4);
    expect(check(direct, "deflection").how).toContain("Direct Strength Method");
    // The web's checks are the same by either method.
    expect(check(direct, "shear")).toEqual(check(width, "shear"));
  });
  it("leaves it open, all of it, for a section without a buckling stress", () => {
    const r = member({ designation: "725S162-54", directStrength: {} });
    for (const key of ["compression", "bending", "deflection"]) expect(check(r, key)).toMatchObject({ status: "not_checked", ratio: null });
    expect([r.passes, r.complete]).toEqual([false, false]);
  });
  it("does not report passing service deflection for a punched web outside the hole limits", () => {
    const hole = { depthIn: 1.5, lengthIn: 4, spacingIn: 12, endClearIn: 12 };
    const r = member({ directStrength: {}, hole });
    expect(check(r, "bending").status).toBe("unsupported");
    expect(check(r, "deflection")).toMatchObject({ status: "not_checked", demand: null, ratio: null, how: expect.stringContaining("closer than 24") });
  });
  it("keeps service checks open outside the method's steel range", () => {
    expect(check(member({ fyKsi: 24, directStrength: {} }), "deflection")).toMatchObject({ status: "not_checked", ratio: null, how: expect.stringContaining("outside 25 to 80") });
  });
  it("says cold work is not counted, and doesn't count it", () => {
    const worked = member({ directStrength: {}, coldWork: { source: "test" } });
    expect(check(worked, "compression").capacity).toBe(check(member({ directStrength: {} }), "compression").capacity);
    expect(JSON.stringify(worked.checks)).toContain("cold work is not counted");
  });
  it("keeps the caution on a closely braced column", () => expect(check(member({ directStrength: {} }), "compression").caution).toMatch(/^Braced every 48 in/));
  it("refuses unknown fields and a stated stress without its program, date or source", () => {
    const { program: _p, ...without } = stated();
    for (const bad of [{ stated: [without] }, { stated: [stated({ date: "last week" })] }, { stated: [stated({ localKsi: 0 })] }, { method: "yes" }]) expect(cfsMemberSchema.safeParse({ ...STUD, directStrength: bad }).success).toBe(false);
  });
  it("the calculations say which method they used, and nothing of it when it wasn't asked for", () => {
    const run = (calc: typeof CFS_MEMBER_CALC | typeof CFS_SELECT_CALC, input: unknown) => JSON.stringify(calc.execute(input as never, {} as never));
    const plain = run(CFS_MEMBER_CALC, STUD);
    expect(plain).not.toContain("Direct Strength");
    expect(run(CFS_MEMBER_CALC, { ...STUD, directStrength: {} })).toContain("by the Direct Strength Method where a check says so");
  });
});

it("a run over several supports uses it for both flanges, and its deflection", () => {
  const base = {
    designation: "1000S162-54", fyKsi: 50, fuKsi: 65, materialSource: "test", method: "ASD", combination: "test", loadSource: "test",
  };
  const example = { ...cfsSpansExample(), ...base };
  const [direct, width] = [{ directStrength: {} }, {}].map((o) => { const r = checkCfsSpans(cfsSpansSchema.parse({ ...example, ...o })); if ("refused" in r) throw new Error(r.refused); return r; });
  const clauses = (r: NonNullable<typeof direct>) => r.checks.map((c) => c.clause).join(" ");
  expect(clauses(direct!)).toMatch(/F3\.2|F4/);
  expect(direct!.checks.find((c) => c.key === "deflection")!.how).toContain("Direct Strength Method");
  expect(width!.checks.find((c) => c.key === "deflection")!.how).not.toContain("Direct");
  const invalid = checkCfsSpans(cfsSpansSchema.parse({ ...example, fyKsi: 24, directStrength: {} }));
  if ("refused" in invalid) throw new Error(invalid.refused);
  expect(invalid.deflectionIn).toBeNull();
  expect(invalid.checks.find(c => c.key === "sagging")?.status).toBe("unsupported");
  expect(invalid.checks.find(c => c.key === "deflection")).toMatchObject({ status: "not_checked", how: expect.stringContaining("outside 25 to 80") });
  const open = checkCfsSpans(cfsSpansSchema.parse({ ...example, designation: "725S162-54", directStrength: {} }));
  if ("refused" in open) throw new Error(open.refused);
  expect(open.passes).toBe(false);
  expect(open.checks.find(c => c.key === "sagging")).toMatchObject({ status: "not_checked", capacity: null, clause: "F3.2" });
  expect(open.checks.find((c) => c.key === "deflection")!.status).toBe("not_checked");
});
function cfsSpansExample() { return jest.requireActual<typeof import("../src/cfs/cfs-system-calcs")>("../src/cfs/cfs-system-calcs").CFS_SPANS_CALC.info.example as Record<string, unknown>; }

it("a closely braced column reads high in no more cases than with effective widths, and is told every time", () => {
  const short = file<{ lengthsIn: number[]; stripKsi: Record<string, number[]> }>("short-columns.json");
  const cases = Object.entries(short.stripKsi).flatMap(([name, ksi]) => {
    const s = shape(name);
    const area = cfsGross(s).areaIn2;
    const local = elasticBuckling(s, "compression", undefined, {});
    if ("missing" in local) return [];
    return [33, 50].flatMap((fy) => short.lengthsIn.flatMap((L, i) => {
      const lengths = { lxIn: L, lyIn: L, ltIn: L };
      const p = ok(directCompression(s, { fyKsi: fy, fuKsi: 65 }, lengths, { direct: {} }));
      const l2 = fy / ksi[i]!;
      const fn = l2 <= 2.25 ? 0.658 ** l2 * fy : (0.877 / l2) * fy;
      const strip = Math.min(directLocal(area * fn, area * local.localKsi), columnDistortional(s, fy, distortionalStress(s, "compression", {}).fcrdKsi));
      const width = axialCompression(s, { fyKsi: fy, fuKsi: 65 }, lengths);
      const widthStrip = Math.min(effectiveArea(s, fn) * fn, columnDistortional(s, fy, distortionalStress(s, "compression", {}).fcrdKsi));
      return [{ at: `${name} ${fy} ${L}`, widthHigh: width.ok ? width.nominal / widthStrip - 1 : null, high: p.nominal / strip - 1, told: shortColumnCaution(s, lengths) !== null }];
    }));
  });
  expect(cases.filter((c) => c.high > 0.1 && !c.told).map((c) => c.at)).toEqual([]);
  const both = cases.filter((c) => c.widthHigh !== null);
  // These are in the README. The Direct Strength Method also takes 588 more, with thinner webs and flanges.
  expect([cases.length, both.length, both.filter((c) => c.high > 0.1).length, both.filter((c) => c.widthHigh! > 0.1).length]).toEqual([2700, 2112, 357, 392]);
  expect([cases.filter((c) => c.high > 0.1).length, cases.filter((c) => c.told).length]).toEqual([735, 1350]);
  expect(Math.max(...cases.filter((c) => !c.told).map((c) => c.high))).toBeCloseTo(0.074, 3);
});

describe("in a model", () => {
  const PUNCHED = { depthIn: 1.5, lengthIn: 4, spacingIn: 24, endClearIn: 10 };
  const wallSpec = (over: object, layout: object = {}) => ({
    wallId: "W-1", id: "SW", layout: { stud: "600S162-54", track: "600T125-54", spacingMm: 406.4, bearing: "bearing", punchouts: { widthIn: 1.5, lengthIn: 4, spacingIn: 24, firstIn: 24, endClearIn: 10 }, ...layout },
    design: { method: "ASD", combination: "synthetic", loadSource: "Synthetic loads", fyKsi: 50, fuKsi: 65, trackFuKsi: 65, materialSource: "Synthetic steel", studAxialLb: 500, transversePsf: 15, servicePsf: 10, spanOver: 240, ...over },
  }) as Parameters<typeof structural.steelWall>[1];
  const wallModel = async (over: object, layout: object = {}) => withCodes(await edit(empty(), (ctx) => {
    building.level(ctx, { id: "L1", name: "Level 1", elevation: ft(0) });
    building.wall(ctx, { id: "W", level: "L1", from: { x: ft(0), y: ft(0) }, to: { x: ft(16), y: ft(0) }, thickness: inch(6.125), height: ft(9) });
    structural.steelWall(ctx, wallSpec(over, layout));
  }));
  const wallOf = (m: ModelState) => { const el = m.elements.SW; const r = el && cfsWallOf(m.elements, el); if (!r) throw new Error("no wall"); return r; };
  const compression = (r: ReturnType<typeof wallOf>) => r.design.flatMap((d) => d.checks).filter((c) => c.key === "compression" && c.clause.includes("E3.2") || c.clause === "E4");
  it("a wall's studs follow its design, holes and all, and changing the method makes an acceptance stale", async () => {
    const [width, direct] = [wallOf(await wallModel({})), wallOf(await wallModel({ directStrength: {} }))];
    expect(compression(direct).length).toBeGreaterThan(0);
    expect(JSON.stringify(width.design)).not.toContain("Direct Strength");
    const want = ok(directCompression(shape("600S162-54"), G50, { lxIn: 108, lyIn: 108, ltIn: 108 }, { hole: PUNCHED, direct: {} }));
    // A stud is a little shorter than its wall, so a little stronger.
    const stud = compression(direct)[0]!;
    expect(stud.capacity! / ((want.nominal / 1.8) * 1000)).toBeGreaterThan(1);
    expect(stud.capacity! / ((want.nominal / 1.8) * 1000)).toBeLessThan(1.05);
    const accepted = await edit(await wallModel({}), (ctx) => structural.acceptSteelWall(ctx, "SW", { despite: "Synthetic: open items are for this test" }));
    expect(wallOf(accepted).choice).toBe("current");
    expect(wallOf(await edit(accepted, (ctx) => { structural.steelWall(ctx, wallSpec({ directStrength: {} })); })).choice).toBe("stale");
  });
  it("a wall of studs the catalog doesn't have stays open until a stress for them is stated", async () => {
    const layout = { stud: "600S162-54", punchouts: { widthIn: 1.5, lengthIn: 4.5, spacingIn: 24, firstIn: 24, endClearIn: 10 } };
    const open = wallOf(await wallModel({ directStrength: {} }, layout));
    expect(open.design.flatMap((d) => d.checks).filter((c) => c.status === "not_checked" && c.how.includes("not 1.5 by 4.5 in")).length).toBeGreaterThan(0);
    expect(open.engineering).not.toBe("complete");
    const hole = { depthIn: 1.5, lengthIn: 4.5 };
    const runs = [stated({ hole }), stated({ hole, action: "bending", localKsi: 45 })];
    expect(JSON.stringify(wallOf(await wallModel({ directStrength: { stated: runs } }, layout)).design)).not.toContain("not 1.5 by 4.5 in");
  });
  it("a floor's joists do too", async () => {
    const [width, direct] = [readFloor(await floor(), "SF"), readFloor(await floor({ spec: { design: { ...DESIGN, directStrength: {} } } }), "SF")];
    const bending = (r: typeof width) => r.rows.flatMap((x) => x.checks).filter((c) => c.key === "sagging");
    expect(bending(direct).length).toBeGreaterThan(1);
    for (const c of bending(direct)) expect(c.how).toContain("Direct Strength Method, Fn");
    expect(JSON.stringify(width.rows)).not.toContain("Direct Strength");
    expect(direct.digest).not.toBe(width.digest);
    expect(row(direct, direct.rows[0]!.target).checks.length).toBe(row(width, width.rows[0]!.target).checks.length);
  });
});

it("twist with an axial load is not offered with it", () => {
  const twist = { offsetIn: 0.8, source: "test", combined: { source: "test" } };
  expect(check(member({ directStrength: {}, twist }), "twist")).toMatchObject({ status: "unsupported", how: expect.stringContaining("Leave directStrength out") });
  expect(check(member({ twist }), "twist").status).not.toBe("unsupported");
  // Alone, H4 takes the section's own strength, which the method gives.
  expect(check(member({ directStrength: {}, twist: { offsetIn: 0.8, source: "test" }, axialLb: 0 }), "twist").ratio).toBeGreaterThan(0);
});

it("a hole of no depth leaves the section as it was", () => {
  const s = shape("600S162-54");
  const [none, tiny] = [cfsGross(s), averagedForHoles(s, { depthIn: 1e-9, lengthIn: 4, spacingIn: 24, endClearIn: 12 })];
  for (const k of ["ixIn4", "iyIn4", "xoIn", "roIn", "beta", "jIn4", "cwIn6"] as const) expect(tiny[k]).toBeCloseTo(none[k], 8);
});
