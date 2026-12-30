/**
 * @jest-environment node
 *
 * The rules S240-20 and S400-20 changed for sheathed walls and framing, each
 * against a number worked by hand from the clause, and the rules they left
 * alone against the 2015 answer. No standard's table value is used: nominal
 * strengths are synthetic.
 */
import {
  cfsBuiltUpColumnSchema, cfsHeaderSchema, cfsMemberSchema, cfsOpeningFactor, cfsShearWallSchema, cfsStrapWallSchema, cfsTrackSchema, checkBuiltUpColumn, checkCfsHeader, checkCfsMember, checkCfsShearWall, checkCfsStrapWall, checkCfsTrack,
} from "@permitzip/bim-pack-structural";
import type { CfsCheck } from "../src/cfs/cfs-check";
import { underEdition } from "../src/cfs/cfs-edition";
import { cfsShearWallSheet } from "../src/cfs/cfs-strap-wall-sheet";

const S = "Synthetic";
const good = <T extends object>(r: T | { refused: string }): T => { if ("refused" in r) throw new Error(String(r.refused)); return r as T; };
const steel = { fyKsi: 50, fuKsi: 65, materialSource: S };
const chord = { designation: "600S162-68", count: 2 as const, ...steel, gravityLb: 1500, leastGravityLb: 800, lyIn: 48, ltIn: 48, bracingSource: S, end: { kind: "connector" as const, source: S } };
const board = { material: "wood", nominalPlf: 900, table: { document: S, table: S, row: S, maxAspect: 4, minMils: 33 }, blocked: true, edgeScrewIn: 6, stiffness: { thicknessIn: 0.4375, panel: "osb", gKsi: 200, source: S }, detail: S };
const none = { kind: "none", source: S };
const plf = (meanPlf: number) => ({ kind: "stated", meanPlf, source: S });
const included = { kind: "included", source: S };
const base = {
  basis: "seismic", method: "LRFD", heightFt: 9, lengthFt: 8, shearLb: 2500, combination: S, loadSource: S, framing: { stud: "600S162-54", track: "600T125-54", fyKsi: 50, spacingIn: 16 }, chord,
  holdDown: { availableLb: 40_000, stretchIn: 0.1, source: S }, shearAnchorage: { availableLb: 40_000, source: S }, collector: { share: 0.5, availableLb: 40_000, source: S }, drift: { amplify: 4, limitIn: 2.7, source: S },
};
const raw = (o: object = {}, s: object = {}) => checkCfsShearWall(cfsShearWallSchema.parse({ ...base, edition: "2020", finish: none, sway: included, sheathing: { ...board, ...s }, ...o }));
const wall = (o: object = {}, s: object = {}) => good(raw(o, s));
const old = (o: object = {}, s: object = {}) => wall({ edition: "2015", finish: undefined, sway: undefined, ...o }, s);
const why = (o: object, s: object = {}) => { const r = raw(o, s); return "refused" in r ? r.refused : "not refused"; };
const find = (r: { checks: readonly CfsCheck[] }, key: string) => r.checks.find((c) => c.key === key);

describe("what a sheathed wall is taken to deliver, S400-20 E1.3.3 and E2.3.3", () => {
  it.each([
    // 900 lb per ft, 9 ft tall. Finish; factor; expected strength of the wall, lb.
    ["bare: 1.1 + 0.1", {}, {}, 1.2, 8640],
    ["220 lb per ft: 1.1 + 220/900", { finish: plf(220) }, {}, 1.344444, 9680],
    ["finish under a tenth counts as a tenth", { finish: plf(50) }, {}, 1.2, 8640],
    ["900 lb per ft would be 2.1", { finish: plf(900) }, {}, 1.8, 12_960],
    ["steel sheet", { finish: plf(220) }, { material: "steel", stiffness: undefined }, 1.344444, 9680],
    // 4 ft long is 2.25 to 1: 900 x 2 x 4/9 = 800 lb per ft, 3200 lb. 1.1 + 220/800 = 1.375.
    ["narrow", { lengthFt: 4, finish: plf(220) }, {}, 1.375, 4400],
    // 0.7 x 900 = 630. 1.1 + 90/630 = 1.242857 on 5040 lb.
    ["steel sheet, unblocked", {}, { material: "steel", blocked: false, stiffness: undefined }, 1.242857, 6264],
    // Both faces: 14 400 lb, and the finish still over one face's 900.
    ["both faces", { finish: plf(220) }, { faces: 2 }, 1.344444, 19_360],
  ])("%s", (_name, o, s, factor, expected) => {
    const r = wall(o, s);
    expect(r.expected?.factor).toBeCloseTo(factor, 5);
    expect(r.expectedLb).toBeCloseTo(expected, 0);
    expect(r.designShearLb).toBe(r.expectedLb);
    expect(find(r, "shear_anchorage")?.demand).toBeCloseTo(expected, 0);
    // Never less than the equation as printed, never more than 2015's 1.8, and the wall's own strength is untouched.
    expect(r.expected!.factor).toBeGreaterThanOrEqual(r.expected!.asPrinted);
    const before = old({ ...o, finish: undefined }, s);
    expect(r.expectedLb!).toBeLessThanOrEqual(before.expectedLb! + 1e-6);
    expect([r.nominalLb, find(r, "wall_shear")?.ratio, r.deflectionIn]).toEqual([before.nominalLb, find(before, "wall_shear")?.ratio, before.deflectionIn]);
  });

  it("says so where the finish is counted over less than the table's strength, and only there", () => {
    const [plain, narrow] = [wall({ finish: plf(220) }), wall({ lengthFt: 4, finish: plf(220) })];
    expect(plain.external.join()).not.toMatch(/As printed/);
    expect(narrow.external.join()).toMatch(/As printed the factor is 1\.344.*gives 1\.375/);
  });

  it("carries it through the chords and hold-downs: 8640 lb, 9 ft over 8 ft", () => {
    const r = wall();
    expect(r.overturningLb).toBeCloseTo((8640 / 8) * 9, 6);
    expect(r.chordCompressionLb).toBeCloseTo(9720 + 1500, 6);
    expect(r.upliftLb).toBeCloseTo(9720 - 800, 6);
    expect(find(r, "collector")?.demand).toBeCloseTo(4320, 6);
    expect(old().overturningLb).toBeCloseTo((900 * 8 * 1.8 * 9) / 8, 6);
  });

  it("gives a Type II wall's hold-downs a whole segment's strength, or the load with overstrength if less", () => {
    const two = { type: "II", lengthFt: 20, segmentsFt: [8, 8], openingHeightFt: 5, finish: plf(220), anchorageUplift: { availablePlf: 5000, source: S } };
    const ca = cfsOpeningFactor(0.8, 5 / 9);
    const r = wall(two);
    expect(r.openingFactor).toBeCloseTo(ca, 9);
    const factor = 1.1 + 220 / (900 * ca);
    expect(r.expected?.factor).toBeCloseTo(factor, 9);
    expect(r.overturningLb).toBeCloseTo(900 * factor * 9, 6);
    const less = wall({ ...two, shearLb: 1000, overstrength: { factor: 3, source: S } });
    expect(less.designShearLb).toBeCloseTo(3000, 6);
    expect(less.overturningLb).toBeCloseTo((3000 / (ca * 16)) * 9, 6);
    expect(less.external.join()).toMatch(/A note in S400-20 E1\.4\.2\.2\.1/);
  });

  it("is 1.5 for gypsum and fiberboard, which take no finish", () => {
    for (const material of ["gypsum", "fiberboard"]) {
      const s = { material, stiffness: undefined, table: { ...board.table, maxAspect: 1 } };
      const r = wall({ lengthFt: 10, finish: undefined }, s);
      expect([r.expectedLb, r.expected]).toEqual([900 * 10 * 1.5, null]);
      expect(why({ lengthFt: 10 }, s)).toMatch(/S400-20 E6\.3\.3 has one factor for gypsum/);
    }
  });

  it("is not in a wind wall under S240-20, which gives 2015's numbers", () => {
    const wind = { basis: "other", method: "ASD", finish: undefined };
    const [now, then] = [wall(wind), old(wind)];
    const numbers = (r: typeof now) => r.checks.filter((c) => c.key !== "sway").map((c) => [c.key, c.status, c.demand, c.capacity, c.ratio]);
    expect(numbers(now)).toEqual(numbers(then));
    expect(now.expected).toBeNull();
    expect(JSON.stringify(now)).toMatch(/S240-20 B5\.2/);
  });

  it("names one edition throughout", () => {
    for (const o of [{}, { basis: "other", finish: undefined }]) {
      expect(JSON.stringify(wall(o))).not.toMatch(/S[24][04]0-15/);
      expect(JSON.stringify(old(o))).not.toMatch(/S[24][04]0-20/);
    }
  });
});

describe("the building's lean in a sheathed wall", () => {
  const factor = (b2: number) => ({ kind: "factor", b2, method: "LRFD", source: S });
  it("has to be said under 2020, and under 2015 is a line of what's left", () => {
    const silent = wall({ sway: undefined });
    expect(find(silent, "sway")).toMatchObject({ status: "not_checked", clause: "C1.2.1.1" });
    expect(silent).toMatchObject({ complete: false, passes: false });
    expect(wall()).toMatchObject({ complete: true, passes: true });
    const before = old();
    expect([before.passes, find(before, "sway"), before.external.some((x) => x.includes("P-Delta"))]).toEqual([true, undefined, true]);
  });
  it("multiplies the shear once, not the gravity, and stops where the wall yields", () => {
    // Wind, where the parts hold the shear itself: 2500 x 1.2 = 3000 lb. 3000 x 9 / 8 = 3375.
    const r = wall({ basis: "other", finish: undefined, sway: factor(1.2) });
    expect(r.sway).toMatchObject({ kind: "factor", b2: 1.2, firstOrderShearLb: 2500 });
    expect(find(r, "wall_shear")?.demand).toBeCloseTo(3000, 6);
    expect([r.chordCompressionLb, r.upliftLb]).toEqual([expect.closeTo(4875, 6), expect.closeTo(2575, 6)]);
    const over = (sway: object, shearLb: number) => wall({ sway, shearLb, overstrength: { factor: 3, source: S } }).designShearLb;
    expect(over(factor(1.2), 2000)).toBeCloseTo(7200, 6);
    expect(over(factor(1.2), 2500)).toBeCloseTo(8640, 6);
  });
  it("doesn't take the building code's threshold for S100's", () => {
    expect(find(wall({ sway: { kind: "not_required", stabilityCoefficient: 0.02, source: S } }), "sway")?.status).toBe("not_checked");
    expect(why({ sway: { ...factor(1.1), method: "ASD" } })).toMatch(/worked out for ASD/);
  });
});

describe("a stud's end seated in track, S240-20 B3.2.5.1", () => {
  const end = { kind: "track", thicknessIn: 0.0566, fuKsi: 65 };
  const run = (o: object = {}, e: object = {}) => good(checkCfsMember(cfsMemberSchema.parse({ designation: "600S162-54", ...steel, method: "ASD", lengthFt: 9, lyIn: 54, ltIn: 54, bracingSource: S, axialLb: 0, uniformPlf: 60, combination: S, loadSource: S, end: { ...end, ...e }, ...o })));
  const capacity = (o: object = {}, e: object = {}) => find(run(o, e), "end");
  // 3.7 t^2 Fy (1 - 0.19 sqrt(R/t)) (1 - 0.019 sqrt(h/t)) is 367.9 lb, times 1 + 0.74 sqrt(N/t), over 1.7.
  it.each([["2015", 2, 969], ["2020", 1.25, 969], ["2020", 2, 1168], ["2020", 2.375, 1254]])("%s, a %d in leg: %d lb", (edition, flangeIn, lb) => {
    expect(capacity({ edition }, { flangeIn })?.capacity).toBeCloseTo(lb, -0.5);
  });
  it("counts the least leg where none is stated, and refuses one outside the range", () => {
    expect(capacity({ edition: "2020" })).toMatchObject({ capacity: capacity({})?.capacity, how: expect.stringMatching(/isn't stated/) });
    // Table B3.2.5.1-2 gives the same range of legs in 2015, whose equation doesn't count them.
    for (const edition of ["2015", "2020"]) for (const flangeIn of [1.2, 2.5]) expect(capacity({ edition }, { flangeIn })?.status).toBe("unsupported");
  });
  it("gives the longer leg to one stud away from openings, and to no other", () => {
    for (const place of ["opening_lips", "opening_web"]) expect(capacity({ edition: "2020" }, { flangeIn: 2, place })?.capacity).toBe(capacity({}, { place })?.capacity);
    const [pair, single] = [capacity({ edition: "2020", count: 2 }, { flangeIn: 2, pair: "back_to_back" }), capacity({}, {})];
    // Two studs: each 1-1/4 in, over 1.9 and not 1.7.
    expect(pair!.capacity!).toBeCloseTo((2 * single!.capacity! * 1.7) / 1.9, 6);
  });
  it("cites the edition, and changes nothing else in the member", () => {
    const [a, b] = [run({ axialLb: 600 }), run({ axialLb: 600, edition: "2020" })];
    expect(b.checks.map((c) => [c.key, c.status, c.ratio])).toEqual(a.checks.map((c) => [c.key, c.status, c.ratio]));
    expect(JSON.stringify(b.checks)).not.toMatch(/S240-15/);
    expect(JSON.stringify(a.checks)).not.toMatch(/S240-20/);
  });
});

describe("two studs' ends seated in track, B3.2.5.1 in both editions", () => {
  // Eq. B3.2.5.1-1 written out again for a G50 stud on 1-1/4 in of track, in pounds. Nothing here comes from the program.
  const crippling = (depth: number, t: number, radius: number, c = 3.7) => 1000 * c * t * t * 50 * (1 - 0.19 * Math.sqrt(radius / t)) * (1 + 0.74 * Math.sqrt(1.25 / t)) * (1 - 0.019 * Math.sqrt((depth - 2 * (t + radius)) / t));
  const run = (o: object = {}, e: object = {}) => find(good(checkCfsMember(cfsMemberSchema.parse({ designation: "600S162-54", count: 2, ...steel, method: "ASD", lengthFt: 9, lyIn: 54, ltIn: 54, bracingSource: S, axialLb: 0, uniformPlf: 60, combination: S, loadSource: S, end: { kind: "track", thicknessIn: 0.0566, fuKsi: 65, ...((o as { count?: number }).count === 1 ? {} : { pair: "back_to_back" }), ...e }, ...o }))), "end")!;
  const both = [["2015"], ["2020"]];
  it.each([["600S162-54", 6, 0.0566, 0.0849, 0.0566, 1734, 2800], ["362S162-54", 3.625, 0.0566, 0.0849, 0.0566, 1830, 2956], ["600S162-68", 6, 0.0713, 0.1069, 0.0713, 2587, 4178]])("%s: 1.90 and 0.85 on two webs, alike in both", (designation, depth, t, radius, thicknessIn, asd, lrfd) => {
    const two = 2 * crippling(depth, t, radius);
    expect([Math.round(two / 1.9), Math.round(two * 0.85)]).toEqual([asd, lrfd]);
    for (const [edition] of both) {
      expect(run({ edition, designation }, { thicknessIn }).capacity! / (two / 1.9)).toBeCloseTo(1, 3);
      expect(run({ edition, designation, method: "LRFD" }, { thicknessIn }).capacity! / (two * 0.85)).toBeCloseTo(1, 3);
    }
  });
  it("keeps 1.70 and 0.90 for one stud, and 1.90 and 0.85 for one or two beside an opening", () => {
    const one = crippling(6, 0.0566, 0.0849);
    expect(run({ count: 1 }).capacity! / (one / 1.7)).toBeCloseTo(1, 3);
    expect(run({ count: 1, method: "LRFD" }).capacity! / (one * 0.9)).toBeCloseTo(1, 3);
    for (const [edition] of both) for (const [place, c] of [["opening_lips", 2.78], ["opening_web", 1.85]] as const) {
      expect(run({ edition, count: 1 }, { place }).capacity! / (crippling(6, 0.0566, 0.0849, c) / 1.9)).toBeCloseTo(1, 3);
      // Lips to lips the pair has one coefficient beside an opening, 5.55.
      expect(run({ edition }, { place, pair: "toe_to_toe" }).capacity! / (crippling(6, 0.0566, 0.0849, 5.55) / 1.9)).toBeCloseTo(1, 3);
    }
    expect(run({}, { pair: "toe_to_toe" }).capacity).toBe(run().capacity);
  });
  it.each(both)("%s: is for 200 lb on each stud, and takes the lower of it and S100 G5 past that", (edition) => {
    expect(run({ edition, axialLb: 400 })).toMatchObject({ capacity: run({ edition }).capacity, how: expect.stringMatching(/omega 1\.90/) });
    expect(run({ edition, axialLb: 402 }).clause).toMatch(/G5/);
  });
  it.each(both)("%s: refuses a pair in thinner track, whatever its load, and still takes one stud there", (edition) => {
    for (const pair of [undefined, "back_to_back", "back_to_back_jamb", "toe_to_toe"]) for (const axialLb of [0, 1500]) expect(run({ edition, axialLb }, { pair, thicknessIn: 0.0451 })).toMatchObject({ status: "unsupported", capacity: null });
    expect(run({ edition, count: 1 }, { thicknessIn: 0.0451 }).status).toBe("ok");
  });
  it("reaches the chords of a wall strapped on one face, whose moment pushes on the track", () => {
    const wall = (count: number) => good(checkCfsStrapWall(cfsStrapWallSchema.parse({ basis: "other", method: "ASD", heightFt: 9, lengthFt: 8, shearLb: 20, combination: S, loadSource: S, strap: { widthIn: 2, thicknessIn: 0.0566, fyKsi: 50, fuKsi: 65, faces: 1, ry: 1.1, rt: 1.1, source: S }, chord: { ...chord, designation: "600S162-54", count, gravityLb: 100, leastGravityLb: 0, end: { kind: "track", thicknessIn: 0.0566, fuKsi: 65, seat: { gapIn: 0.0625, source: S }, ...(count === 2 ? { pair: "back_to_back" } : {}) } } })));
    const one = crippling(6, 0.0566, 0.0849);
    expect(find(wall(2), "chord_end")!.capacity! / ((2 * one) / 1.9)).toBeCloseTo(1, 3);
    expect(find(wall(1), "chord_end")!.capacity! / (one / 1.7)).toBeCloseTo(1, 3);
  });
});

describe("two jamb studs back to back in track, B3.2.5.1(c) in both editions", () => {
  // Eq. B3.2.5.1-1 for two webs and Eq. B3.2.5.1-3 for the track, in pounds, written out from the clause.
  const webs = (depth: number, t: number, radius: number, fy = 50) => 2000 * 3.7 * t * t * fy * (1 - 0.19 * Math.sqrt(radius / t)) * (1 + 0.74 * Math.sqrt(1.25 / t)) * (1 - 0.019 * Math.sqrt((depth - 2 * (t + radius)) / t));
  const punch = (t: number, fu: number) => 15200 * t * t * fu;
  const run = (o: object = {}, e: object = {}) => find(good(checkCfsMember(cfsMemberSchema.parse({ designation: "600S162-54", count: 2, ...steel, method: "ASD", lengthFt: 9, lyIn: 54, ltIn: 54, bracingSource: S, axialLb: 0, uniformPlf: 60, combination: S, loadSource: S, end: { kind: "track", thicknessIn: 0.0566, fuKsi: 65, flangeIn: 1.25, pair: "back_to_back_jamb", ...e }, ...o }))), "end")!;
  const both = [["2015"], ["2020"]] as const;

  // The clause gives 2.10 and 0.75 to the lesser of the two strengths, whichever it is. 2374 is not 1507 x 2.10 x 0.75 by chance: it is checked apart.
  it.each([
    ["600S162-54", 6, 0.0566, 0.0849, 65, "track", 1507, 2374], ["600S162-54", 6, 0.0566, 0.0849, 45, "track", 1043, 1643],
    ["600S162-68", 6, 0.0713, 0.1069, 65, "webs", 2341, 3687], ["362S162-43", 3.625, 0.0451, 0.0712, 65, "track", 957, 1507],
  ])("%s, %d in deep, %d in thick, track of %d and %d ksi: the %s, %d lb ASD and %d LRFD", (designation, depth, t, radius, fuKsi, governs, asd, lrfd) => {
    const [w, p] = [webs(depth, t, radius), punch(t, fuKsi)];
    expect(w < p ? "webs" : "track").toBe(governs);
    expect([Math.round(Math.min(w, p) / 2.1), Math.round(Math.min(w, p) * 0.75)]).toEqual([asd, lrfd]);
    for (const [edition] of both) {
      const [a, l] = (["ASD", "LRFD"] as const).map((method) => run({ edition, designation, method }, { thicknessIn: t, fuKsi }));
      expect(a!.capacity! / asd).toBeCloseTo(1, 2);
      expect(l!.capacity! / lrfd).toBeCloseTo(1, 2);
      expect([a!.clause, a!.how, l!.how]).toEqual([`S240-${edition.slice(2)} B3.2.5.1(c)`, expect.stringMatching(/omega 2\.10/), expect.stringMatching(/phi 0\.75/)]);
      expect(/punching/.test(a!.how)).toBe(governs === "track");
    }
  });
  it("passes from the track to the webs where the two are equal", () => {
    const even = webs(6, 0.0566, 0.0849) / punch(0.0566, 1);
    expect(run({}, { fuKsi: even - 0.1 }).how).toMatch(/punching through the track/);
    expect(run({}, { fuKsi: even + 0.1 }).how).toMatch(/stud web crippling/);
    expect(run({}, { fuKsi: even + 0.1 }).capacity! / run({}, { fuKsi: even - 0.1 }).capacity!).toBeCloseTo(1, 2);
  });
  it.each(both)("%s: is only for back to back beside an opening", (edition) => {
    for (const pair of ["back_to_back", "toe_to_toe"]) expect(run({ edition }, { pair })).toMatchObject({ clause: `S240-${edition.slice(2)} B3.2.5.1`, how: expect.stringMatching(/omega 1\.90/) });
    // Said the other way round, by where the pair stands.
    expect(run({ edition }, { pair: "back_to_back", place: "opening_lips" })).toEqual(run({ edition }));
    expect(run({ edition }, { pair: "toe_to_toe", place: "opening_web" }).clause).not.toMatch(/\(c\)/);
  });
  it.each(both)("%s: covers track as thick as the studs with a 1-1/4 in leg, and refuses the rest", (edition) => {
    expect(run({ edition }, { thicknessIn: 0.0569 }).status).toBe("ok");
    expect(run({ edition }, { thicknessIn: 0.0713 })).toMatchObject({ status: "unsupported", capacity: null, how: expect.stringMatching(/as thick as/) });
    expect(run({ edition }, { thicknessIn: 0.0451 }).status).toBe("unsupported");
    expect(run({ edition }, { flangeIn: undefined })).toMatchObject({ status: "not_checked", how: expect.stringMatching(/State the track's leg/) });
    for (const flangeIn of [1.24, 1.375, 2]) expect(run({ edition }, { flangeIn }).status).toBe("unsupported");
    for (const o of [{ designation: "800S162-54" }, { designation: "350S162-33", fyKsi: 55 }]) expect(run({ edition, ...o }, o.fyKsi ? { thicknessIn: 0.0346 } : {}).status).toBe("unsupported");
    // Past 200 lb a stud too: a jamb outside the clause is not passed on S100 G5 alone.
    expect(run({ edition, axialLb: 1500 }, { flangeIn: 2 }).status).toBe("unsupported");
    const deep = { edition, designation: "800S162-54", axialLb: 1500 };
    expect(run(deep)).toMatchObject({ status: "unsupported", clause: `S240-${edition.slice(2)} B3.2.5.1(c)` });
    expect(run(deep, { pair: undefined }).status).toBe("not_checked");
    expect(run(deep, { pair: "back_to_back" })).toMatchObject({ status: "ok", clause: expect.stringMatching(/^G5/) });
  });
  it.each(both)("%s: asks how two studs are put together, and doesn't pass without it", (edition) => {
    for (const place of ["interior", "opening_lips", "opening_web"]) expect(run({ edition }, { pair: undefined, place })).toMatchObject({ status: "not_checked", capacity: null, how: expect.stringMatching(/State how the two studs/) });
    const r = good(checkCfsMember(cfsMemberSchema.parse({ edition, designation: "600S162-54", count: 2, ...steel, method: "ASD", lengthFt: 9, lyIn: 54, ltIn: 54, bracingSource: S, axialLb: 0, uniformPlf: 60, combination: S, loadSource: S, end: { kind: "track", thicknessIn: 0.0566, fuKsi: 65 } })));
    expect([r.passes, r.complete]).toEqual([false, false]);
    for (const axialLb of [0, 1500]) expect(run({ edition, count: 1, axialLb }).status).toBe("unsupported");
  });
  it.each(both)("%s: past 200 lb a stud takes the lower of it and S100 G5, in the method asked for", (edition) => {
    expect(run({ edition, axialLb: 400 }).clause).toMatch(/\(c\)/);
    // In 65 ksi track G5 is lower, and in 45 ksi track the punching is.
    for (const method of ["ASD", "LRFD"]) {
      expect(run({ edition, method, axialLb: 402 }).clause).toMatch(/^G5/);
      expect(run({ edition, method, axialLb: 402 }, { fuKsi: 45 })).toMatchObject({ clause: `S240-${edition.slice(2)} B3.2.5.1(c)`, capacity: run({ edition, method }, { fuKsi: 45 }).capacity });
    }
    // Between the two methods' own crossings ASD takes the track and LRFD takes G5: never the higher.
    const g5 = (method: string) => run({ method, axialLb: 402 }).capacity!;
    const cross = [(g5("ASD") * 2.1) / punch(0.0566, 1), g5("LRFD") / 0.75 / punch(0.0566, 1)];
    expect(cross[1]).toBeLessThan(cross[0]!);
    const fuKsi = (cross[0]! + cross[1]!) / 2;
    expect(run({ edition, method: "ASD", axialLb: 402 }, { fuKsi }).clause).toMatch(/\(c\)/);
    expect(run({ edition, method: "LRFD", axialLb: 402 }, { fuKsi })).toMatchObject({ clause: expect.stringMatching(/^G5/), capacity: g5("LRFD") });
  });
  it.each(both)("%s: leaves two loaded studs on S100 G5 where that is lower however they are put together", (edition) => {
    expect(run({ edition, axialLb: 1500 }, { pair: undefined })).toEqual(run({ edition, axialLb: 1500 }));
    expect(run({ edition, axialLb: 1500 }, { pair: undefined, fuKsi: 45 }).status).toBe("not_checked");
    expect(run({ edition, axialLb: 1500 }, { pair: undefined, place: "opening_web" }).status).toBe("not_checked");
  });
});

describe("the lower of two rules at one stud's end, by the method in use", () => {
  // Each strength in pounds, written out from the clause: C t² Fy (1 - CR √(R/t)) (1 + CN √(N/t)) (1 - Ch √(h/t)).
  const web = (c: number, r: number, n: number, h: number) => (depth: number, t: number, radius: number, fy: number, bearing: number) =>
    1000 * c * t * t * fy * (1 - r * Math.sqrt(radius / t)) * (1 + n * Math.sqrt(bearing / t)) * (1 - h * Math.sqrt((depth - 2 * (t + radius)) / t));
  const g5 = web(4, 0.14, 0.35, 0.02), lips = web(2.78, 0.19, 0.74, 0.019);
  const leg = (t: number, fy: number, gap: number, spacing: number) => (1000 * Math.min((0.11 * Math.sqrt(gap)) / t ** 1.5 + 5.5, spacing) * t * t * fy) / (4 * gap);
  const SECTION = { "350S162-43": [3.5, 0.0451, 0.0712], "600S162-54": [6, 0.0566, 0.0849], "600S162-68": [6, 0.0713, 0.1069] } as const;
  const run = (designation: string, method: string, end: object, o: object = {}) => find(good(checkCfsMember(cfsMemberSchema.parse({ designation, ...steel, method, lengthFt: 9, lyIn: 54, ltIn: 54, bracingSource: S, axialLb: 0, uniformPlf: 60, combination: S, loadSource: S, end, ...o }))), "end")!;
  const both = [["2015"], ["2020"]] as const;

  it.each(both)("%s, in track beside an opening: the tested rule for ASD, and S100 G5 for LRFD", (edition) => {
    // Nominal 1847 and 1707 lb. Over 1.90 and 1.75: 972 and 976. Times 0.85: 1570 and 1451.
    const [tested, general] = [lips(6, 0.0713, 0.1069, 50, 1.25), g5(6, 0.0713, 0.1069, 50, 1.25)];
    expect([tested / 1.9, general / 1.75, tested * 0.85, general * 0.85].map(Math.round)).toEqual([972, 976, 1570, 1451]);
    const at = (method: string, axialLb: number) => run("600S162-68", method, { kind: "track", thicknessIn: 0.0713, fuKsi: 65, place: "opening_lips" }, { edition, axialLb });
    expect(at("ASD", 201)).toMatchObject({ capacity: expect.closeTo(972, 0), clause: `S240-${edition.slice(2)} B3.2.5.1` });
    expect(at("LRFD", 201)).toMatchObject({ capacity: expect.closeTo(1451, 0), clause: expect.stringMatching(/^G5/) });
    // At 200 lb the stud is a curtain wall's, and only the tested rule is for it.
    expect(at("LRFD", 200)).toMatchObject({ capacity: expect.closeTo(1570, 0), clause: `S240-${edition.slice(2)} B3.2.5.1` });
  });
  it.each(both)("%s, in thinner track: tearing for ASD, and S100 G5 for LRFD", (edition) => {
    // 0.6 x 0.0346 x (20 x 0.0346 + 0.56) x 65 is 1689 lb, over 1.70 or times 0.90. G5 is 1780, over 1.75 or times 0.85.
    const [tear, general] = [600 * 0.0346 * (20 * 0.0346 + 0.56) * 65, g5(4, 0.0713, 0.1069, 50, 1.25)];
    expect([tear / 1.7, general / 1.75, tear * 0.9, general * 0.85].map(Math.round)).toEqual([994, 1017, 1521, 1513]);
    const at = (method: string) => run("400S162-68", method, { kind: "track", thicknessIn: 0.0346, fuKsi: 65 }, { edition, axialLb: 1500 });
    expect(at("ASD")).toMatchObject({ capacity: expect.closeTo(994, 0), how: expect.stringMatching(/tear-through/) });
    expect(at("LRFD")).toMatchObject({ capacity: expect.closeTo(1513, 0), clause: expect.stringMatching(/^G5/) });
  });
  it.each([
    // Stud, its yield, track and its yield, gap: the leg over 2.80 or times 0.55, the web over 1.85 or times 0.80.
    ["350S162-43", 33, 0.0713, 50, 1, [256, 257, 394, 380], "leg", "web"], ["600S162-54", 33, 0.0566, 33, 0.25, [362, 374, 557, 553], "leg", "web"],
    ["350S162-43", 33, 0.0451, 33, 1, [72, 259, 111, 383], "leg", "leg"], ["350S162-43", 33, 0.0713, 50, 0.25, [762, 263, 1173, 389], "web", "web"],
  ] as const)("in a slip track, %s at %d ksi, %d in track at %d ksi, %d in gap: %j", (designation, fyKsi, t, trackFy, gapIn, four, asd, lrfd) => {
    const [depth, own, radius] = SECTION[designation];
    const [l, w] = [leg(t, trackFy, gapIn, 12), g5(depth, own, radius, fyKsi, Math.min(1, 2 - t - gapIn))];
    expect([l / 2.8, w / 1.85, l * 0.55, w * 0.8].map(Math.round)).toEqual(four);
    for (const [edition] of both) for (const [method, governs, strength] of [["ASD", asd, Math.min(l / 2.8, w / 1.85)], ["LRFD", lrfd, Math.min(l * 0.55, w * 0.8)]] as const) {
      const c = run(designation, method, { kind: "slip_track", thicknessIn: t, fyKsi: trackFy, legIn: 2, gapIn, studSpacingIn: 12 }, { edition, fyKsi });
      expect(c.capacity! / strength).toBeCloseTo(1, 2);
      expect(c.clause).toBe(`S240-${edition.slice(2)} B3.2.5.2${governs === "web" ? ", S100 G5" : ""}`);
    }
  });
  it("takes the lower in each method on both sides of where the two are equal", () => {
    // The leg grows with the track's yield, and passes the web at 48.2 ksi for LRFD and 50.2 for ASD.
    const [w, one] = [g5(3.5, 0.0451, 0.0712, 33, 0.9287), leg(0.0713, 1, 1, 12)];
    const [a, l] = [(w * 2.8) / 1.85 / one, (w * 0.8) / 0.55 / one];
    expect([Math.round(a * 10) / 10, Math.round(l * 10) / 10]).toEqual([50.2, 48.2]);
    const clause = (method: string, fyKsi: number) => run("350S162-43", method, { kind: "slip_track", thicknessIn: 0.0713, fyKsi, legIn: 2, gapIn: 1, studSpacingIn: 12 }, { fyKsi: 33 }).clause;
    expect([l - 0.2, l + 0.2].map((fy) => clause("LRFD", fy))).toEqual(["S240-15 B3.2.5.2", "S240-15 B3.2.5.2, S100 G5"]);
    expect([l + 0.2, 50].map((fy) => clause("ASD", fy))).toEqual(["S240-15 B3.2.5.2", "S240-15 B3.2.5.2"]);
  });
});

describe("where a strap wall's chords have to be checked as a frame", () => {
  const strap = { widthIn: 2, thicknessIn: 0.0566, fyKsi: 50, fuKsi: 65, faces: 2, ry: 1.1, rt: 1.1, source: S };
  const asks = (edition: string, basis: string, aspect: number) => {
    const r = checkCfsStrapWall(cfsStrapWallSchema.parse({ edition, basis, method: "LRFD", heightFt: 4 * aspect, lengthFt: 4, shearLb: 800, combination: S, loadSource: S, strap, chord, sway: included, ...(edition === "2020" && basis === "seismic" ? { finish: none } : {}) }));
    return "refused" in r && /bend as a frame/.test(r.refused);
  };
  it.each([
    ["2015", "other", [false, false, true]], ["2020", "other", [false, true, true]], ["2015", "seismic", [true, true, true]], ["2020", "seismic", [true, true, true]],
  ])("%s %s at 1.99, 2 and 2.01 to 1", (edition, basis, expected) => {
    expect([1.99, 2, 2.01].map((a) => asks(edition, basis, a))).toEqual(expected);
  });
  it("is past 1.9 for a seismic one in both editions", () => {
    for (const edition of ["2015", "2020"]) expect([1.9, 1.91].map((a) => asks(edition, "seismic", a))).toEqual([false, true]);
  });
  it("lets a 2020 chord sit in track", () => {
    const r = good(checkCfsStrapWall(cfsStrapWallSchema.parse({ edition: "2020", basis: "other", method: "LRFD", heightFt: 9, lengthFt: 8, shearLb: 800, combination: S, loadSource: S, strap, sway: included, chord: { ...chord, end: { kind: "track", thicknessIn: 0.0713, fuKsi: 65, seat: { gapIn: 0.0625, source: S } } } })));
    expect(find(r, "chord_end_axial")).toMatchObject({ status: "ok", clause: expect.stringMatching(/S240-20 C3\.4\.3/) });
  });
});

describe("rules S240-20 left alone", () => {
  const stated = { ...steel, method: "ASD", combination: S, loadSource: S };
  it("give 2015's answers under 2020's name", () => {
    const each = (edition: "2015" | "2020") => [
      good(checkCfsHeader(cfsHeaderSchema.parse({ ...stated, edition, designation: "1000S162-54", assembly: "box", detail: S, spanFt: 6, uniformPlf: 450, bearingIn: 3, concentrated: { loadLb: 600, lengthIn: 1.625 }, topTrack: { thicknessIn: 0.0566, flangeIn: 1.25, flanges: "down_over_header" }, service: { uniformPlf: 300, spanOver: 360, source: S } }))),
      good(checkCfsTrack(cfsTrackSchema.parse({ ...stated, edition, designation: "600T150-54", use: "between_studs", spanIn: 16, points: [{ atIn: 0.5, loadLb: 250 }] }))),
      good(checkBuiltUpColumn(cfsBuiltUpColumnSchema.parse({ ...stated, edition, designation: "600S162-54", heightFt: 9, lyIn: 54, ltIn: 54, bracingSource: S, axialLb: 9000, fasteners: { spacingIn: 48, availableLb: 900, source: S }, ends: { kind: "seated", gapIn: 0.25, source: S } }))),
    ];
    const [then, now] = [each("2015"), each("2020")];
    now.forEach((r, k) => {
      expect(r.checks.map((c) => [c.key, c.status, c.ratio])).toEqual(then[k]!.checks.map((c) => [c.key, c.status, c.ratio]));
      expect([r.passes, r.complete]).toEqual([then[k]!.passes, then[k]!.complete]);
      expect(JSON.stringify(r)).toMatch(/S240-20/);
      expect(JSON.stringify(r)).not.toMatch(/S240-15/);
    });
  });
  it("cites the edition being checked and preserves the engineer's stated detail", () => {
    const detail = "Existing detail H2 to S240-15";
    const header = good(checkCfsHeader(cfsHeaderSchema.parse({
      ...stated, edition: "2020", designation: "1000S162-54", assembly: "box", detail, spanFt: 6, uniformPlf: 450, bearingIn: 3,
    })));
    const bending = find(header, "bending");
    expect(bending?.clause).toContain("S240-20 B3.3.2.1");
    expect(bending?.how).toContain(detail);
  });
  it("leave open one nobody compared", () => {
    const c: CfsCheck = { key: "x", label: "X", status: "ok", demand: 1, capacity: 2, unit: "lbf", ratio: 0.5, clause: "S240-15 B9.9", how: "" };
    expect(underEdition([c], "2015")).toEqual([c]);
    expect(underEdition([c], "2020")).toEqual([expect.objectContaining({ status: "unsupported", ratio: null, how: expect.stringMatching(/B9\.9 was not compared/) })]);
  });
});

it("prints a sheathed wall as a block, with the force each part holds", () => {
  const options = {
    edition: "2020", basis: "seismic", method: "LRFD", heightFt: 9, lengthFt: 8, shearLb: 2500, combination: S, loadSource: S, "finish.kind": "stated", "finish.meanPlf": 220, "finish.source": S, "sway.kind": "factor", "sway.b2": 1.1, "sway.method": "LRFD", "sway.source": S,
    "sheathing.material": "wood", "sheathing.nominalPlf": 900, "sheathing.table.document": S, "sheathing.table.table": S, "sheathing.table.row": S, "sheathing.table.maxAspect": 2, "sheathing.table.minMils": 33, "sheathing.blocked": true, "sheathing.edgeScrewIn": 6, "sheathing.detail": S,
    "framing.stud": "600S162-54", "framing.track": "600T125-54", "framing.fyKsi": 50, "framing.spacingIn": 16, "chord.designation": "600S162-68", "chord.count": 2, "chord.fyKsi": 50, "chord.fuKsi": 65, "chord.materialSource": S, "chord.gravityLb": 1500, "chord.leastGravityLb": 800, "chord.lyIn": 48, "chord.ltIn": 48, "chord.bracingSource": S,
  };
  const at = (more: object) => cfsShearWallSheet({} as Parameters<typeof cfsShearWallSheet>[0], { template: "struct.cfs_shear_wall", options: { ...options, ...more } } as Parameters<typeof cfsShearWallSheet>[1]);
  const text = JSON.stringify(at({}));
  expect(text).toMatch(/Sheathed steel wall, Type I, AISI S400-20: NOT FULLY CHECKED/);
  expect(text).toMatch(/1\.344 times nominal.*as stated/);
  expect(text).toMatch(/9680 lb across the wall/);
  expect(text).toMatch(/checked for 2750 lb/);
  expect(at({ "sheathing.material": "paper" })).toMatchObject({ refused: expect.stringMatching(/sheathing\.material/) });
});
