/**
 * @jest-environment node
 *
 * How the building's lean (P-Delta, S100 C1.2.1.1's B2) gets into a strap or
 * sheathed wall. Every seismic strap wall has to say, and every wall under 2020. The hand case was worked from the clause's own
 * two sums before the program had the rule, by the same agent that wrote it.
 */
import { CFS_STRAP_WALL_CALC, cfsStrapWallSchema, checkCfsStrapWall, type CfsStrapWallInput } from "@permitzip/bim-pack-structural";
import { cfsWallSystemsSchema } from "../src/cfs/cfs-wall-systems";

const S = "TEST";
const strap = { widthIn: 4, thicknessIn: 0.0566, fyKsi: 50, fuKsi: 65, faces: 1 as const, ry: 1.1, rt: 1.1, source: S };
const both = { ...strap, widthIn: 2, faces: 2 as const };
const chord = { designation: "600S250-97", count: 2 as const, fyKsi: 50, fuKsi: 65, materialSource: S, gravityLb: 1500, leastGravityLb: 800, lyIn: 54, ltIn: 54, bracingSource: S, end: { kind: "connector" as const, source: S } };
const frame = { topInertiaIn4: 0.5, topAreaIn2: 0.6, holdDownHeightIn: 12, source: S };
type In = Partial<CfsStrapWallInput>;
const input = (o: In = {}): CfsStrapWallInput => ({
  basis: "seismic", method: "LRFD", heightFt: 9, lengthFt: 8, shearLb: 3000, combination: S, loadSource: S, strap, chord,
  strapEnd: { kind: "welded", availableLb: 40_000, source: S }, holdDown: { availableLb: 40_000, stretchIn: 0.1, source: S }, shearAnchorage: { availableLb: 40_000, source: S }, drift: { amplify: 3.5, limitIn: 2.7, source: S }, ...o,
});
const raw = (o: In = {}) => checkCfsStrapWall(cfsStrapWallSchema.parse(input(o)));
const wall = (o: In = {}) => { const r = raw(o); if ("refused" in r) throw new Error(r.refused); return r; };
const why = (o: In) => { const r = raw(o); return "refused" in r ? r.refused : "not refused"; };
type Result = ReturnType<typeof wall>;
const at = (r: Result, key: string) => r.checks.find((c) => c.key === key)!;
/** Everything worked out, without what was said of the lean. */
const numbers = (r: Result) => JSON.stringify([r.checks.filter((c) => c.key !== "sway").map((c) => [c.key, c.status, c.demand, c.capacity, c.ratio]), r.designTensionLb, r.overturningLb, r.chordCompressionLb, r.upliftLb, r.deflectionIn, r.frame, r.expected]);

const included = { kind: "included", source: S } as const;
const factor = (b2: number, method: "ASD" | "LRFD" = "LRFD") => ({ kind: "factor", b2, method, source: "Story 1, east-west" }) as const;
const small = (stabilityCoefficient: number) => ({ kind: "not_required", stabilityCoefficient, source: S }) as const;
const y2020 = { edition: "2020", finish: { kind: "none", source: S } } as const;
const wind = { basis: "other", strap } as const;
const two = { factor: 2, source: S };

describe("a strap wall has to say how the building's lean gets into its shear", () => {
  it("every seismic one, in both editions, and another where its chords bend", () => {
    for (const o of [{}, { strap: both }, y2020, { ...y2020, strap: both }, { strap: both, overstrength: two }, wind] as In[]) {
      const r = wall(o);
      expect(at(r, "sway")).toMatchObject({ status: "not_checked", clause: "C1.2.1.1", ratio: null });
      expect(r).toMatchObject({ complete: false, passes: false, sway: null });
      expect(wall({ ...o, sway: included })).toMatchObject({ complete: true, passes: true });
      // Saying it, or a B2 of 1, moves no number.
      for (const sway of [included, factor(1)]) expect(numbers(wall({ ...o, sway }))).toBe(numbers(r));
    }
    // A 2015 wind wall with nothing to bend its chords keeps its line, and can still say. Under 2020 it has to.
    const quiet = wall({ ...wind, strap: both });
    expect([quiet.passes, at(quiet, "sway"), quiet.external.some((x) => x.includes("P-Delta"))]).toEqual([true, undefined, true]);
    expect(at(wall({ ...wind, strap: both, sway: included }), "sway").status).toBe("ok");
    const now = wall({ ...wind, strap: both, edition: "2020" });
    expect([now.passes, at(now, "sway").status, now.external.some((x) => x.includes("P-Delta"))]).toEqual([false, "not_checked", false]);
  });
  it("never asks for a shear with the lean and says the ratio is higher at once", () => {
    for (const sway of [undefined, included, factor(1.1), small(0.05)]) {
      const r = wall({ sway });
      expect(JSON.stringify(r)).not.toMatch(/real ratio is higher/);
      expect(r.external.some((x) => x.includes("State a shear that has it"))).toBe(false);
    }
  });
});

describe("a B2 with its source", () => {
  it("multiplies what comes from the shear, once, and never the gravity", () => {
    // By hand: 3000 x 1.15 = 3450 lb. Overturning 3450 x 9 / 8 = 3881.25. Chord 1500 + 1.15 x 3375 = 5381.25. Uplift 3881.25 - 800.
    // Strap 3450 x 144.499 / 96 = 5193.0. Off center 3881.25 x 3 in = 970.3 lb-ft.
    const r = wall({ ...wind, sway: factor(1.15) });
    expect(r.sway).toEqual({ kind: "factor", b2: 1.15, firstOrderShearLb: 3000, shearLb: expect.closeTo(3450, 6) as number });
    expect(at(r, "wall_shear").demand).toBeCloseTo(3450, 6);
    expect(r.overturningLb).toBeCloseTo(3881.25, 6);
    expect(r.chordCompressionLb).toBeCloseTo(5381.25, 6);
    expect(r.upliftLb).toBeCloseTo(3081.25, 6);
    expect(r.designTensionLb).toBeCloseTo(5193, 0);
    expect(at(r, "chord_bending").demand).toBeCloseTo(970.3125, 6);
    // The same shear with the lean already in it is the same wall.
    expect(numbers(r)).toBe(numbers(wall({ ...wind, shearLb: 3000 * 1.15, sway: included })));
  });
  it("leaves the story above to its own", () => {
    const above = { overturningLb: 2000, source: S };
    const [a, b] = [wall({ ...wind, above, sway: factor(1.2) }), wall({ ...wind, sway: factor(1.2) })];
    expect(a.overturningLb - b.overturningLb).toBeCloseTo(2000, 6);
    expect(a.external.join(" ")).toMatch(/own B2/);
  });
  it("grows the strap's demand, and the other parts only until the wall yields", () => {
    const [was, r] = [wall(), wall({ sway: factor(1.2) })];
    expect(at(r, "wall_shear").demand).toBeCloseTo(3600, 6);
    expect([r.designTensionLb, r.chordCompressionLb, r.upliftLb, at(r, "chord_bending").demand]).toEqual([was.designTensionLb, was.chordCompressionLb, was.upliftLb, at(was, "chord_bending").demand]);
    // 2 x 3000 is under the strap's 8276 lb of expected yield across the wall, and 2 x 3000 x 1.5 is over it.
    const under = (sway: In["sway"]) => at(wall({ overstrength: two, sway }), "shear_anchorage").demand!;
    expect(under(factor(1.2))).toBeCloseTo(under(included) * 1.2, 6);
    expect(under(factor(1.5))).toBeCloseTo((8 / Math.hypot(9, 8)) * 12452, 0);
    // S400-20 adds the finish to where it stops: 1.3 times nominal.
    expect(wall({ ...y2020, overstrength: two, sway: factor(1.7) }).expected).toMatchObject({ byOverstrength: false, wallShearLb: expect.closeTo(9777, -1) as number });
  });
  it("can fail the wall", () => {
    expect(wall({ shearLb: 6092, sway: included }).passes).toBe(true);
    expect(at(wall({ shearLb: 6092, sway: factor(1.2) }), "wall_shear").status).toBe("over");
  });
  it("is refused under 1, past 1.7, or worked out for the other method", () => {
    expect(() => wall({ sway: factor(0.95) })).toThrow();
    expect(why({ sway: factor(1.7) })).toBe("not refused");
    expect(why({ sway: factor(1.71) })).toMatch(/notional loads/);
    expect(why({ sway: factor(1.1, "ASD") })).toMatch(/worked out for ASD and this wall is LRFD/);
    expect(why({ ...wind, method: "ASD", sway: factor(1.1, "ASD") })).toBe("not refused");
    expect(() => wall({ sway: { kind: "factor", b2: 1.1, method: "LRFD" } as never })).toThrow();
  });
});

describe("a chord that bends where the wall already yields", () => {
  const tall = { lengthFt: 4, shearLb: 2000, frame, strap: { ...both, widthIn: 2 } } as const;
  it("stays open only where the two readings give different answers", () => {
    // Straps on one face: grown by the most S100 allows, the chord still holds. Both readings pass.
    expect(at(wall({ sway: included }), "sway").status).toBe("ok");
    const weak = (sway: In["sway"]) => wall({ ...tall, chord: { ...chord, designation: "600S200-97" }, sway });
    const open = weak(included);
    expect(open.checks.some((c) => c.status === "over")).toBe(false);
    expect(at(open, "sway")).toMatchObject({ status: "not_checked", how: expect.stringMatching(/Settle which applies/) as string });
    expect(open.passes).toBe(false);
    // Said to be small, it makes no difference again. No number moves either way.
    const closed = weak({ kind: "included", b2: 1.02, source: S });
    expect(closed.passes).toBe(true);
    expect(numbers(closed)).toBe(numbers(open));
  });
});

describe("the lean left out by the building code", () => {
  it("is recorded for a seismic wall up to a coefficient of 0.1, and doesn't close S100's own rule", () => {
    const r = wall({ sway: small(0.1) });
    // 1 / (1 - 0.1) = 1.11.
    expect(at(r, "sway")).toMatchObject({ status: "not_checked", how: expect.stringMatching(/doesn't set aside S100 C1\.2\.1\.1.*about 1\.11/) as string });
    expect(r).toMatchObject({ passes: false, complete: false, sway: { kind: "not_required", b2: null, shearLb: 3000 } });
    expect(numbers(r)).toBe(numbers(wall()));
    expect(why({ sway: small(0.11) })).toMatch(/over 0\.1/);
    expect(why({ ...wind, sway: small(0.05) })).toMatch(/Only a seismic design/);
  });
});

it("prints the shear before and after in the calculation", () => {
  const run = (o: In) => { const r = CFS_STRAP_WALL_CALC.execute(input(o), {} as Parameters<typeof CFS_STRAP_WALL_CALC.execute>[1]); if (!r.ok) throw new Error(r.reason); return r.output.values; };
  expect(run({ sway: factor(1.15) }).find((v) => v.key === "shear_with_lean")).toMatchObject({ value: 3450, unit: "lbf" });
  expect(run({ sway: included }).some((v) => v.key === "shear_with_lean")).toBe(false);
  expect([run({}), run({ sway: included })].map((v) => v[0]!.value)).toEqual(["incomplete", "passes"]);
});

it("is an input of both kinds of panel", () => {
  const place = { name: "A", fromMm: 0, toMm: 2438, shearLb: 1000, combination: S, loadSource: S, basis: "seismic", chord: { count: 2, gravityLb: 0, leastGravityLb: 0, lyIn: 48, ltIn: 48, bracingSource: S }, sway: included } as const;
  expect(cfsWallSystemsSchema.safeParse({ panels: [{ ...place, kind: "strap", strap }] }).success).toBe(true);
  const issues = cfsWallSystemsSchema.safeParse({ panels: [{ ...place, kind: "sheathed", sheathing: {} }] }).error?.issues ?? [];
  expect(JSON.stringify(issues)).not.toMatch(/sway/);
});
