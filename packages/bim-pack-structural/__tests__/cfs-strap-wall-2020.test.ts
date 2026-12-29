/**
 * @jest-environment node
 *
 * A strap-braced steel wall under AISI S400-20: the finish adds to what the
 * chords, hold-downs and track hold, and never to what the strap's own ends
 * hold. The numbers in CASES were worked out by hand from Ag Fy, the wall's
 * shape and E3.3.3 before the program had the rule. The same agent wrote both,
 * so they show the rule is built as read, not that it is read right.
 */
import { CFS_STRAP_WALL_CALC, cfsStrapWallSchema, checkCfsStrapWall, type CfsStrapWallInput } from "@permitzip/bim-pack-structural";
import { STRAP_RY_MOST } from "../src/cfs/cfs-edition";
import { cfsStrapWallSheet } from "../src/cfs/cfs-strap-wall-sheet";
import type { ModelState } from "@permitzip/bim-kernel";

const S = "TEST";
const none = { kind: "none", source: S } as const;
const plf = (meanPlf: number) => ({ kind: "stated", meanPlf, source: S }) as const;
const G50 = { widthIn: 4, thicknessIn: 0.0566, fyKsi: 50, fuKsi: 65, faces: 1 as const, ry: 1.1, rt: 1.1, source: S };
const G33 = { widthIn: 5, thicknessIn: 0.0451, fyKsi: 33, fuKsi: 45, faces: 1 as const, ry: 1.5, rt: 1.2, source: S };
const chord = { designation: "600S162-68", count: 2 as const, fyKsi: 50, fuKsi: 65, materialSource: S, gravityLb: 1500, leastGravityLb: 800, lyIn: 54, ltIn: 54, bracingSource: S, end: { kind: "connector" as const, source: S } };
const frame = { topInertiaIn4: 0.5, topAreaIn2: 0.6, holdDownHeightIn: 12, source: S };
type In = Partial<CfsStrapWallInput>;
const input = (o: In = {}): CfsStrapWallInput => ({
  edition: "2020", finish: none, basis: "seismic", method: "LRFD", heightFt: 9, lengthFt: 8, shearLb: 6092, combination: S, loadSource: S, strap: G50, chord,
  strapEnd: { kind: "welded", availableLb: 40_000, source: S }, holdDown: { availableLb: 40_000, stretchIn: 0.1, source: S }, shearAnchorage: { availableLb: 40_000, source: S }, drift: { amplify: 3.5, limitIn: 2.7, source: S }, sway: { kind: "included", source: S }, ...o,
});
const raw = (o: In = {}) => checkCfsStrapWall(cfsStrapWallSchema.parse(input(o)));
const wall = (o: In = {}) => { const r = raw(o); if ("refused" in r) throw new Error(r.refused); return r; };
const why = (o: In) => { const r = raw(o); return "refused" in r ? r.refused : "not refused"; };
/** The same wall under 2015. A finish isn't counted there and has to be left out. */
const was = (o: In = {}) => wall({ ...o, edition: "2015", finish: undefined });
type Result = ReturnType<typeof wall>;
const at = (r: Result, key: string) => { const c = r.checks.find((x) => x.key === key); if (!c) throw new Error(`no ${key}`); return c; };
const two = { factor: 2, source: S };

// factor, strap end S, wall shear W, uplift under 2015, uplift under 2020
const CASES: readonly (readonly [string, In, readonly [number, number, number, number, number]])[] = [
  ["bare, one face", {}, [1.3, 12452, 9777, 9307, 10999]],
  ["finish under the least, both faces", { shearLb: 12183, finish: plf(220), strap: { ...G50, faces: 2 } }, [1.3, 24904, 19554, 18613, 21998]],
  ["finish over the least", { finish: plf(350) }, [1.472, 12452, 11073, 9307, 12457]],
  ["finish cut off at 1.8", { finish: plf(746) }, [1.8, 12452, 13537, 9307, 15229]],
  ["high Ry, cut off at 1.8", { heightFt: 10, lengthFt: 9, shearLb: 4000, finish: plf(700), strap: G33 }, [1.8, 11162, 8961, 8297, 9956]],
  ["load with overstrength under both", { shearLb: 3384, overstrength: two }, [1.3, 10187, 6768, 7614, 7614]],
  ["load with overstrength between the two", { shearLb: 4400, overstrength: two }, [1.3, 12452, 8800, 9307, 9900]],
  ["tall, with a frame", { lengthFt: 4, shearLb: 2500, strap: { ...G33, widthIn: 3, faces: 2 }, frame, chord: { ...chord, designation: "800S250-97" } }, [1.7, 13395, 6165, 12240, 13872]],
];

describe("a strap wall under S400-20", () => {
  it.each(CASES)("%s: each part holds the force its path brings", (_name, o, [factor, S_, W, up15, up20]) => {
    const [r, old] = [wall(o), was(o)];
    const e = r.expected!;
    expect(r.edition).toBe("2020");
    expect(e.factor).toBeCloseTo(factor, 3);
    for (const [got, want] of [[r.designTensionLb, S_], [at(r, "strap_end").demand, S_], [e.wallShearLb, W], [at(r, "shear_anchorage").demand, W], [r.overturningLb, up20], [old.overturningLb, up15], [at(r, "hold_down").demand, up20 - 800], [r.chordCompressionLb, up20 + 1500]] as const) expect(Math.abs(got! - want)).toBeLessThan(1);
    // 2015's force on the strap's ends, its strength and its drift are the wall's own and don't move.
    expect(r.designTensionLb).toBe(old.designTensionLb);
    for (const key of ["wall_shear", "drift"]) expect([at(r, key).demand, at(r, key).capacity]).toEqual([at(old, key).demand, at(old, key).capacity]);
    expect(old.expected).toBeNull();
  });

  it("is 2015's wall with its strap that much stronger, in every part the finish reaches", () => {
    let walls = 0;
    for (const faces of [1, 2] as const) for (const [heightFt, lengthFt] of [[9, 8], [8, 12], [9, 4]] as const) for (const finish of [none, plf(300), plf(900)]) for (const over of [undefined, two]) {
      const tall = heightFt / lengthFt > 1.9;
      const o: In = { heightFt, lengthFt, finish, shearLb: 2600, strap: { ...G50, faces }, chord: { ...chord, designation: "600S250-97" }, ...(over ? { overstrength: over } : {}), ...(tall ? { frame } : {}) };
      const r = wall(o);
      const twin = was({ ...o, strap: { ...G50, faces, ry: r.expected!.factor } });
      const forces = (x: Result) => x.checks.filter((c) => /^(chord_|hold_down|shear_anchorage|frame)/.test(c.key)).map((c) => [c.key, c.demand, c.capacity, c.ratio, c.status] as const);
      const [a, b] = [forces(r), forces(twin)];
      expect(a.map((x) => [x[0], x[4]])).toEqual(b.map((x) => [x[0], x[4]]));
      a.forEach((x, k) => [1, 2, 3].forEach((n) => { const [p, q] = [x[n], b[k]![n]] as (number | null)[]; if (p === null || q === null) expect(p).toBe(q); else expect(Math.abs(p! - q!)).toBeLessThanOrEqual(1e-9 * Math.max(1, Math.abs(q!))); }));
      expect(r.designTensionLb).toBe(was(o).designTensionLb);
      walls += 1;
    }
    expect(walls).toBe(36);
  });

  it("carries the whole wall's shear to the ground: overturning, hold-down and track add up", () => {
    for (const [, o] of CASES) {
      const r = wall(o);
      const [h, w] = [(o.heightFt ?? 9) * 12, (o.lengthFt ?? 8) * 12];
      // About the far chord's foot: the shear at the top is held by the chord's pull and nothing else.
      expect(r.overturningLb * w).toBeCloseTo(r.expected!.wallShearLb * h, 3);
      // The strap's own part sideways is never more than the wall's.
      expect((r.designTensionLb * w) / Math.hypot(h, w)).toBeLessThanOrEqual(r.expected!.wallShearLb + 1e-6);
      // What the finish pushes with is the rest, where overstrength doesn't stop the wall first.
      if (!r.expected!.byOverstrength) expect(r.expected!.finishPlf * (w / 12)).toBeCloseTo(r.expected!.wallShearLb - (r.designTensionLb * w) / Math.hypot(h, w), 3);
    }
  });

  it("takes the pull of a wall strapped on one face half the chord's depth off center, finish and all", () => {
    const r = wall({ finish: plf(350) });
    expect(r.expected!.offCenterIn).toBe(3);
    expect(r.expected!.offCenterLbFt).toBeCloseTo((r.overturningLb * 3) / 12, 6);
    expect(at(r, "chord_bending").demand).toBeCloseTo(r.expected!.offCenterLbFt, 6);
    // Any split of the finish between the faces: the straps' own pull plus the finish at -3 to +3 in.
    const strapUp = (was().overturningLb * 3) / 12;
    const finishUp = r.overturningLb - was().overturningLb;
    for (const share of [-1, -0.5, 0, 0.5, 1]) expect(Math.abs(strapUp + (finishUp * share * 3) / 12)).toBeLessThanOrEqual(r.expected!.offCenterLbFt + 1e-6);
    // The story above brings force along the chord, not off its center.
    const stacked = wall({ finish: plf(350), above: { overturningLb: 3000, source: S, edition: "2020" } });
    expect(stacked.expected!.offCenterLbFt).toBe(r.expected!.offCenterLbFt);
    expect(stacked.overturningLb).toBeCloseTo(r.overturningLb + 3000, 6);
    // An eight inch chord is four inches off, and straps on both faces balance.
    expect(wall({ chord: { ...chord, designation: "800S162-68" } }).expected!.offCenterIn).toBe(4);
    const both = wall({ strap: { ...G50, faces: 2 } });
    expect([both.expected!.offCenterIn, both.expected!.offCenterLbFt, both.checks.some((c) => c.key === "chord_bending")]).toEqual([0, 0, false]);
  });

  it("checks the strap's ends for the strap's own pull, and says so where the other reading would fail them", () => {
    const end = (availableLb: number) => at(wall({ strapEnd: { kind: "welded", availableLb, source: S } }), "strap_end");
    const asWall = wall().expected!.strapEndAsWallLb;
    expect(asWall).toBeCloseTo((9777 * Math.hypot(9, 8)) / 8, -1);
    expect([end(12_000).status, end(12_000).caution]).toEqual(["over", undefined]);
    expect(end(13_000).status).toBe("ok");
    expect(end(13_000).caution).toMatch(/12452 lb.*S400-20 E3\.4\.2.*14716 lb/s);
    expect([end(asWall + 1).status, end(asWall + 1).caution]).toEqual(["ok", undefined]);
    // It is a caution and opens nothing: the same checks answer the same way.
    expect(wall({ strap: { ...G50, faces: 2 }, shearLb: 12183, strapEnd: { kind: "welded", availableLb: 26_000, source: S }, chord: { ...chord, designation: "600S250-97" } })).toMatchObject({ complete: true, passes: true });
    expect(at(was({ strapEnd: { kind: "welded", availableLb: 13_000, source: S } }), "strap_end").caution).toBeUndefined();
  });

  it("doesn't let a finish into the test that the strap stretches before it breaks", () => {
    const net = (finish: In["finish"]) => { const r = wall({ finish, strapEnd: { kind: "screwed", netAreaIn2: 0.2, availableLb: 40_000, source: S } }); return [at(r, "strap_net"), at(r, "strap_grade")].map((c) => [c.demand, c.capacity]); };
    expect(net(plf(700))).toEqual(net(none));
    expect(net(none)[0]![0]).toBeCloseTo(1.1 * 0.2264 * 50_000, 3);
  });

  it("says what set the finish's share", () => {
    const e = (finish: In["finish"]) => wall({ finish }).expected!;
    expect([e(none).governs, e(plf(100)).governs, e(plf(350)).governs, e(plf(746)).governs]).toEqual(["least", "least", "stated", "ceiling"]);
    expect(e(plf(350)).finishPlf).toBeCloseTo(350, 6);
    expect(e(plf(746)).finishPlf).toBeLessThan(746);
    expect(e(none).finishPlf).toBeCloseTo(0.2 * 7520.7 / 8, 0);
  });

  it("stacks a story on one worked out the same way, and on no other", () => {
    const top = wall({ shearLb: 3000 });
    const above = { overturningLb: top.overturningLb, source: S };
    expect(wall({ above: { ...above, edition: "2020" } }).overturningLb).toBeCloseTo(top.overturningLb + wall().overturningLb, 6);
    expect(why({ above })).toMatch(/above\.edition/);
    expect(why({ above: { ...above, edition: "2015" } })).toMatch(/2015 edition and this one under 2020/);
  });

  it("asks for a frame past 1.9 times as tall as long, not at it", () => {
    expect(why({ heightFt: 9.5, lengthFt: 5 })).toBe("not refused");
    expect(why({ heightFt: 9.51, lengthFt: 5 })).toMatch(/S400-20 E3\.4\.1, S240-20 B5\.3/);
  });

  it("refuses what it can't work out, by name", () => {
    expect(why({ finish: undefined })).toMatch(/State the finish's mean shear strength/);
    expect(why({ basis: "other" })).toMatch(/doesn't count the finish in a wall that isn't seismic/);
    expect(why({ basis: "other", finish: undefined })).toBe("not refused");
    expect(why({ method: "ASD" })).toMatch(/LRFD/);
    expect(why({ strap: { ...G50, ry: undefined } })).toMatch(/S400-20 Table A3\.2-1/);
    expect(why({ strap: { ...G50, ry: STRAP_RY_MOST } })).toBe("not refused");
    expect(why({ strap: { ...G50, ry: 1.61 } })).toMatch(/stops at 1\.5/);
    for (const meanPlf of [0, -10]) expect(() => wall({ finish: { kind: "stated", meanPlf, source: S } })).toThrow();
  });

  it("names no 2015 clause anywhere in a 2020 result, and no 2020 one in a 2015 result", () => {
    const shapes: In[] = [{}, ...CASES.map(([, o]) => o), { strapEnd: undefined, holdDown: undefined, shearAnchorage: undefined, drift: undefined }, { strapEnd: { kind: "tested", source: S } }, { strapEnd: { kind: "screwed", netAreaIn2: 0.2, availableLb: 13_000, source: S } }];
    for (const o of shapes) {
      expect(JSON.stringify(wall(o))).not.toMatch(/S(240|400)-15/);
      expect(JSON.stringify(was(o))).not.toMatch(/S(240|400)-20/);
      const out = CFS_STRAP_WALL_CALC.execute(input(o), {} as Parameters<typeof CFS_STRAP_WALL_CALC.execute>[1]);
      if (!out.ok) throw new Error(out.reason);
      const calc = out.output;
      expect(JSON.stringify([calc.values, calc.steps, calc.issues])).not.toMatch(/S(240|400)-15|"AISI S(240|400)","edition":"2015"/);
      expect(calc.values.every((v) => v.cite.length > 0)).toBe(true);
    }
  });
});

describe("the strap wall as a block on a sheet", () => {
  // The block reads its options and nothing of the model.
  const NO_MODEL = {} as ModelState;
  const flat = (v: unknown, at = ""): [string, unknown][] => (typeof v === "object" && v !== null ? Object.entries(v).flatMap(([k, x]) => flat(x, at ? `${at}.${k}` : k)) : v === undefined ? [] : [[at, v]]);
  const sheet = (o: In = {}) => cfsStrapWallSheet(NO_MODEL, { template: "struct.cfs_strap_wall", options: Object.fromEntries(flat(input(o))) } as Parameters<typeof cfsStrapWallSheet>[1]);
  it("reads the calculation's own inputs from dotted options and prints both forces", () => {
    const s = sheet({ finish: plf(350), chord: { ...chord, designation: "600S250-97" }, sway: undefined });
    if ("refused" in s) throw new Error(s.refused);
    expect(s.title).toMatch(/S400-20: NOT FULLY CHECKED/);
    expect(s.sections!.find((x) => x.title === "Which force each part holds")!.rows.map((r) => r[1])).toEqual(["12452 lb along the strap", "350 lb per ft", "11073 lb across the wall", "3114 lb-ft"]);
    const results = s.sections!.find((x) => x.title === "Checks")!.rows.map((r) => r[2]);
    expect([results.filter((x) => x === "NOT CHECKED").length, results.filter((x) => x === "BY ITS CONNECTOR").length]).toEqual([1, 2]);
    expect(s.sections!.find((x) => x.title === "Open items")!.rows[0]![0]).toMatch(/lean/);
    // With a B2, the block prints the shear before it and the one it was checked for.
    const grown = sheet({ finish: plf(350), chord: { ...chord, designation: "600S250-97" }, shearLb: 5640, sway: { kind: "factor", b2: 1.08, method: "LRFD", source: S } });
    if ("refused" in grown) throw new Error(grown.refused);
    expect([grown.title, JSON.stringify(grown.sections![0]!.rows), grown.result.label]).toEqual([expect.stringMatching(/every check passes/), expect.stringMatching(/B2 of 1\.08: checked for 6091 lb/), expect.stringMatching(/before B2/)]);
    const old = sheet({ edition: "2015", finish: undefined });
    if ("refused" in old) throw new Error(old.refused);
    expect(old.sections!.map((x) => x.title)).not.toContain("Which force each part holds");
    expect(JSON.stringify(old)).not.toMatch(/S400-20/);
  });
  it("refuses a wall that isn't stated, and says what is missing", () => {
    expect(cfsStrapWallSheet(NO_MODEL, { template: "struct.cfs_strap_wall", options: { edition: "2020", "__proto__.x": 1 } } as Parameters<typeof cfsStrapWallSheet>[1])).toMatchObject({ refused: expect.stringMatching(/heightFt/) as string });
  });
});
