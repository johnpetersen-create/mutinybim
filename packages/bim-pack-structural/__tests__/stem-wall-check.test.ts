/**
 * @jest-environment node
 *
 * Stem walls as walls, and what they hand to their footing. Pressures against
 * two published retaining wall examples; everything else worked by hand here.
 */
import { checkFoundation, checkStems, earthPressure, foundationDesignSchema, planFoundation, pushAbove, retainedSchema, stemActions, type FoundationCheck, type FoundationDesign, type StemCheck } from "@permitzip/bim-pack-structural";
import { hookLength, lapLength, straightLength } from "../src/foundation-layout/bar-anchorage";

const IN = 25.4;
const p = (x: number, y: number) => ({ x: x * IN, y: y * IN });
type Soil = NonNullable<FoundationDesign["retained"]>;
type Stem = NonNullable<FoundationDesign["stems"]>[string];
const soil: Soil = { source: "Synthetic soil report", unitWeightPcf: 110, pressure: { kind: "fluid", pcf: 45 }, state: "active", justification: "Synthetic: free to move at its top", surchargePsf: 0, water: "none", seismicCategory: "B" };
const bars: NonNullable<Stem["bars"]> = { vertical: { size: "#4", spacingIn: 10 }, face: "soil", coverIn: 2, horizontal: { size: "#4", spacingIn: 12 }, intoFooting: "hook", roughened: true };
const alone: Stem = { side: "left", backfill: [{ fromFt: 0, toFt: 20, highFt: 4, lowFt: 0.5 }], support: { kind: "cantilever" }, bars };
const top = { kind: "propped", restraint: "Floor framing", capacityPlf: 500, basis: "allowable", source: "Synthetic" } as const;
const base: FoundationDesign = {
  allowableBearingPsf: 2000, soilSource: "Synthetic soil", loadSource: "Synthetic", fcPsi: 3000, fyPsi: 60000, stability: { friction: 0.4, factor: 1.5, source: "Synthetic" },
  strip: { transverse: { size: "#4", spacingIn: 9 }, longitudinal: { size: "#4", count: 6 } }, retained: soil, stems: { w: alone }, loads: { w: { dead: 1000 } },
};
/** A 20 ft wall on a stem 8 in thick and `highIn` high, on a strip 4 ft by 1 ft. */
const run = (design: Partial<FoundationDesign> = {}, size: { highIn?: number; thickIn?: number; wideIn?: number; footIn?: number } = {}): { strip: FoundationCheck; stem: StemCheck } => {
  const { highIn = 48, thickIn = 8, wideIn = 48, footIn = 12 } = size;
  const plan = planFoundation({ walls: [{ wall: { id: "w", label: "Wall", start: p(0, 0), end: p(240, 0), thicknessMm: 5.5 * IN, baseMm: 0 }, strip: { widthMm: wideIn * IN, thicknessMm: footIn * IN, topMm: -highIn * IN, endMm: 0 }, stem: { thicknessMm: thickIn * IN } }], columns: [] });
  expect(plan.complete).toBe(true);
  const d = foundationDesignSchema.parse({ ...base, ...design });
  return { strip: checkFoundation(plan, d, () => null)[0]!, stem: checkStems(plan, d)[0]! };
};
const item = (c: { items: FoundationCheck["items"] }, key: string) => { const i = c.items.find((x) => x.key === key); if (!i) throw new Error(`no ${key} in ${c.items.map((x) => x.key).join()}`); return i; };
const press = (s: Partial<Soil>, highFt: number, fromFt = 0) => { const e = earthPressure(retainedSchema.parse({ ...soil, ...s }), highFt, fromFt); if (typeof e === "string") throw new Error(e); return [...e.soil, ...e.other]; };

describe("what the soil does", () => {
  it("matches a published cantilever wall: 125 pcf, Ka 0.307, 9 ft", () => {
    // PDHonline C155's retaining wall, and ASDIP's check of it: Pa 1,554.2 lb/ft turning 4,662.6 lb-ft/ft.
    const a = pushAbove(press({ unitWeightPcf: 125, pressure: { kind: "coefficient", k: 0.307 } }, 8, -1), -1);
    expect(a.force).toBeCloseTo(1554.2, 1);
    expect(a.moment).toBeCloseTo(4662.6, 0);
  });
  it("matches a published wall with load on its fill: 120 pcf, Ka 0.333, 400 psf, 13.5 ft", () => {
    // StructurePoint's ACI 318-19 cantilever wall: 5,440 lb/ft at 5.25 ft, Mu = 45.7 k-ft/ft.
    const a = pushAbove(press({ unitWeightPcf: 120, pressure: { kind: "coefficient", k: 1 / 3 }, surchargePsf: 400 }, 13.5), 0);
    expect(a.force / 5440).toBeCloseTo(1, 2);
    expect(a.moment / a.force).toBeCloseTo(5.25, 1);
    expect((1.6 * a.moment) / 45_700).toBeCloseTo(1, 2);
  });
  it("puts water under its level: the soil lighter, the water whole", () => {
    // 6 ft of fill, water 2 ft down, K 0.5, 110 and 125 pcf. At the foot: 0.5(110 x 2 + 62.6 x 4) + 62.4 x 4 = 235.2 + 249.6.
    const slices = press({ pressure: { kind: "coefficient", k: 0.5 }, saturatedPcf: 125, water: { depthFt: 2 } }, 6), at0 = slices.filter((s) => s.y0 === 0).reduce((n, s) => n + s.p0, 0);
    expect(at0).toBeCloseTo(484.8, 6);
    // Soil: 110 x 2/2 + (110 + 235.2)/2 x 4 = 110 + 690.4; water: 62.4 x 16/2 = 499.2.
    expect(pushAbove(slices, 0).force).toBeCloseTo(1299.6, 6);
    expect(earthPressure(retainedSchema.parse({ ...soil, water: { depthFt: 2 } }), 6)).toMatch(/submergedPcf/);
    expect(earthPressure(retainedSchema.parse({ ...soil, pressure: { kind: "coefficient", k: 0.5 }, water: { depthFt: 2 } }), 6)).toMatch(/saturatedPcf/);
  });
  it("bends a held wall as a triangle of load does: R = P/3, M = P h x 0.1283", () => {
    // 60 pcf, 8 ft: P = 1,920, top P/3 = 640, M = 2 P h/(9 sqrt 3) = 1,970.6 at h/sqrt 3 from the top.
    const a = stemActions(press({ pressure: { kind: "fluid", pcf: 60 } }, 8), 8, true);
    expect([a.top, a.foot, a.moment, a.atFt]).toEqual([expect.closeTo(640, 6), expect.closeTo(1280, 6), expect.closeTo((2 * 1920 * 8) / (9 * Math.sqrt(3)), 4), expect.closeTo(8 - 8 / Math.sqrt(3), 4)]);
  });
  it("agrees with cutting the wall in thin slices, whatever the fill", () => {
    const slices = press({ pressure: { kind: "coefficient", k: 0.5 }, saturatedPcf: 125, water: { depthFt: 2 }, surchargePsf: 100 }, 6), h = 7, n = 7000, dy = h / n, at = (y: number) => slices.reduce((s, x) => s + (y >= x.y0 && y < x.y1 ? x.p0 + ((x.p1 - x.p0) * (y - x.y0)) / (x.y1 - x.y0) : 0), 0);
    const ys = Array.from({ length: n }, (_, i) => (i + 0.5) * dy), rTop = ys.reduce((s, y) => s + at(y) * y * dy, 0) / h, a = stemActions(slices, h, true);
    let [v, m, most] = [rTop, 0, 0];
    for (const y of [...ys].reverse()) { m += v * dy - (at(y) * dy * dy) / 2; v -= at(y) * dy; most = Math.max(most, m); }
    expect(a.top / rTop).toBeCloseTo(1, 5);
    expect(a.moment / most).toBeCloseTo(1, 4);
  });
});

describe("bars in concrete", () => {
  it("hooks, develops and laps by 25.4 and 25.5", () => {
    // #5 hook in 3,000 psi, 12 in apart: 60,000 x 0.8/(55 x 54.77) x 0.625^1.5 = 7.87 in; crowded, 1.6 times it.
    expect(hookLength("#5", 60_000, 3000, 12)).toBeCloseTo(((60_000 * 0.8) / (55 * Math.sqrt(3000))) * 0.625 ** 1.5, 9);
    expect(hookLength("#5", 60_000, 3000, 12)).toBeCloseTo(7.87, 2);
    expect(hookLength("#5", 60_000, 3000, 3) / hookLength("#5", 60_000, 3000, 12)).toBeCloseTo(1.6, 9);
    // Never under 8 diameters or 6 in.
    expect(hookLength("#3", 40_000, 6000, 12)).toBe(6);
    // #4 with room round it: 3/40 x 60,000/54.77 x 0.8/2.5 x 0.5 = 13.15 in, and 1.3 times it lapped.
    expect(straightLength("#4", 60_000, 3000, 3, 12)).toBeCloseTo((3 / 40) * (60_000 / Math.sqrt(3000)) * (0.8 / 2.5) * 0.5, 6);
    expect(lapLength("#4", "#4", 60_000, 3000, 3, 12)).toBeCloseTo(1.3 * straightLength("#4", 60_000, 3000, 3, 12), 9);
    // Two sizes: the larger's development or the smaller's lap, whichever is more.
    expect(lapLength("#4", "#7", 60_000, 3000, 3, 12)).toBeCloseTo(straightLength("#7", 60_000, 3000, 3, 12), 9);
  });
});

describe("a wall that stands alone", () => {
  it("bends and slides at its foot as worked by hand", () => {
    const { stem } = run();
    // 45 x 4^2/2 = 360 lb and 45 x 4^3/6 = 480 lb-ft: 576 and 768 at 1.6. #4 at 10 in is 0.24 in2/ft, 5.75 in deep: a = 14,400/30,600 = 0.471.
    const cap = 0.9 * 14_400 * (5.75 - 14_400 / 30_600 / 2);
    expect(stem.segments[0]).toMatchObject({ footPlf: 360, momentLbFt: expect.closeTo(480, 6) });
    // The moment grows by 1/(1 - Pu/0.75Pc), Pc = pi^2 0.2 Ec Ig/(2 x 48)^2 with the most load on it, 1.4D.
    const pc = (Math.PI ** 2 * 0.2 * 57_000 * Math.sqrt(3000) * 512) / 96 ** 2;
    expect(item(stem, "s:flexure").ratio).toBeCloseTo((768 * 12) / (1 - 1400 / (0.75 * pc)) / cap, 5);
    // 8 lambda_s rho^(1/3) sqrt(f'c) b d: rho = 0.24/69, lambda_s = sqrt(2/1.575), at most 1.
    expect(item(stem, "s:shear").ratio).toBeCloseTo(576 / (0.75 * 8 * Math.cbrt(0.24 / 69) * Math.sqrt(3000) * 69), 5);
    // Shear friction, roughened: 0.75 x 1.0 x 0.24 x 60,000 = 10,800 lb/ft.
    expect(item(stem, "s:joint").ratio).toBeCloseTo(576 / 10_800, 9);
    // 0.0018 x 12 x 8 = 0.173 of 0.24 in2/ft.
    expect(item(stem, "s:vertical_steel").ratio).toBeCloseTo(0.1728 / 0.24, 9);
    expect(stem.status).toBe("ok");
  });

  it("stands on its footing with the fill on the heel", () => {
    const { strip } = run();
    // Down: 600 footing + 110 x 4 x 1.6667 = 733.3 heel + 91.7 toe + 1,000 wall = 2,425 lb. Pushed by 45 x 5^2/2 = 562.5 at 5/3 ft.
    const down = 2425, heel = (110 * 4 * 5) / 3, toe = (110 * 0.5 * 5) / 3, back = (heel - toe) * (7 / 6);
    expect(item(strip, "sliding").ratio).toBeCloseTo((1.5 * 562.5) / (0.4 * down), 5);
    expect(item(strip, "overturning").ratio).toBeCloseTo((1.5 * 937.5) / (down * 2 + back), 5);
    // Under 0.6H the heel's weight turns it back harder: e = (back - 562.5)/2,425. Under H: (937.5 - back)/2,425.
    const e = Math.max(Math.abs(937.5 - back), Math.abs(back - 562.5)) / down;
    expect(strip.bearingPsf).toBe(Math.round((down / 4) * (1 + (6 * e) / 4)));
    // Heel: 1.2 x (440 + 150) = 708 or 1.4 x 590 = 826 psf on 20 in, against plain concrete 10 in deep.
    expect(item(strip, "c:heel_top").ratio).toBeCloseTo((826 / 12) * 200 / (0.6 * 5 * Math.sqrt(3000) * 200), 4);
    expect(strip.status).toBe("ok");
  });

  it("is the same wall whichever side the fill is on", () => {
    const [l, r] = [run(), run({ stems: { w: { ...alone, side: "right" } } })];
    expect(r.strip.items).toEqual(l.strip.items);
    // A force stated toward the right adds to fill on the left and not to fill on the right.
    const push = { w: { dead: 1000, lateral: { dead: 100 } } };
    expect(item(run({ loads: push }).strip, "sliding").ratio!).toBeGreaterThan(item(run({ loads: push, stems: { w: { ...alone, side: "right" } } }).strip, "sliding").ratio!);
  });

  it("fails on a narrow strip, and says the strip falls rather than pass its concrete", () => {
    const { strip } = run({}, { wideIn: 20 });
    expect(strip.status).toBe("over");
    expect(item(strip, "overturning").status).toBe("over");
    expect(item(strip, "bearing").status).toBe("over");
    expect(item(strip, "c:stands")).toMatchObject({ status: "not_checked", words: expect.stringMatching(/doesn't stand/) });
  });

  it("gets worse with depth of fill, load on it and water, one at a time", () => {
    const at = (s: Partial<Soil>, highFt = 4) => { const r = run({ retained: { ...soil, ...s }, stems: { w: { ...alone, backfill: [{ fromFt: 0, toFt: 20, highFt, lowFt: 0.5 }] } } }); return [item(r.stem, "s:flexure").ratio!, item(r.strip, "sliding").ratio!, item(r.strip, "overturning").ratio!]; };
    const from = at({}, 3);
    for (const worse of [at({}, 4), at({ surchargePsf: 100 }, 3), at({ water: { depthFt: 1 }, saturatedPcf: 125, pressure: { kind: "fluid", pcf: 45, submergedPcf: 25 } }, 3)]) worse.forEach((v, i) => expect(v).toBeGreaterThan(from[i]!));
  });

  it("checks each length of fill by its own height, and names the change", () => {
    const two = run({ stems: { w: { ...alone, backfill: [{ fromFt: 0, toFt: 12, highFt: 4, lowFt: 0.5 }, { fromFt: 12, toFt: 20, highFt: 2, lowFt: 0.5 }] } } });
    expect(two.stem.segments.map((s) => s.footPlf)).toEqual([360, 90]);
    expect(item(two.stem, "s:flexure").combination).toContain("0.00 to 12.00 ft along");
    expect(two.stem.transitions).toEqual([expect.stringMatching(/^12\.00 ft along: the high side goes from 4\.00 to 2\.00 ft.*level bars \d+ in past/)]);
    expect(run({ stems: { w: { ...alone, backfill: [{ fromFt: 0, toFt: 12, highFt: 4, lowFt: 0.5 }] } } }).stem).toMatchObject({ status: "not_checked", why: expect.stringContaining("no fill is stated from 12.00 to 20.00 ft") });
  });

  it("hands its push to a slab that is stated to take it", () => {
    const slab = (capacityPlf: number) => run({ stems: { w: { ...alone, base: { restraint: "Slab", capacityPlf, basis: "allowable", source: "Synthetic" } } } });
    expect(slab(1000).strip.items.some((i) => i.key === "sliding")).toBe(false);
    // The slab takes the 360 lb/ft at the wall's foot.
    expect(item(slab(1000).stem, "s:base").ratio).toBeCloseTo(0.36, 6);
    expect(slab(300).stem.status).toBe("over");
    // It still has to stand up: the push is held at the footing's top, and turns from there.
    expect(item(slab(1000).strip, "overturning").ratio!).toBeGreaterThan(0);
  });
});

describe("a wall held at its top", () => {
  const rest: Soil = { ...soil, state: "at_rest", justification: "Synthetic: held at its top", pressure: { kind: "fluid", pcf: 60 } };
  const held: Stem = { ...alone, support: top, backfill: [{ fromFt: 0, toFt: 20, highFt: 4, lowFt: 0.5 }], bars: { ...bars, face: "inside", coverIn: 1.5 } };
  it("reports the top's reaction against what was stated to hold it", () => {
    // 60 x 4^2/2 = 480 lb, a third at the top.
    const { stem } = run({ retained: rest, stems: { w: held } });
    expect(stem.topReactionPlf).toBeCloseTo(160, 6);
    expect(item(stem, "s:top").ratio).toBeCloseTo(160 / 500, 6);
    const strong = run({ retained: rest, stems: { w: { ...held, support: { ...top, basis: "strength", capacityPlf: 200 } } } }).stem;
    expect(item(strong, "s:top")).toMatchObject({ status: "over", ratio: expect.closeTo(256 / 200, 6) });
  });
  it("counts bars on the wrong face at the depth they really have", () => {
    const deep = (face: "soil" | "inside") => item(run({ retained: rest, stems: { w: { ...held, bars: { ...held.bars!, face, coverIn: 1.5 } } } }).stem, "s:flexure").words;
    expect(deep("inside")).toContain("bars 6.25 in deep");
    expect(deep("soil")).toContain("bars 1.75 in deep");
  });
  it("won't take active pressure under a stiff top, nor over 8 ft", () => {
    const at = (s: Partial<Stem>, highIn = 48) => run({ stems: { w: { ...held, ...s } } }, { highIn }).stem;
    expect(at({})).toMatchObject({ status: "not_checked", why: expect.stringContaining("IBC 1610.1") });
    expect(at({ support: { ...top, flexibleDiaphragm: true } }).status).not.toBe("not_checked");
    expect(at({ support: { ...top, flexibleDiaphragm: true }, backfill: [{ fromFt: 0, toFt: 20, highFt: 8.5, lowFt: 0.5 }] }, 108).why).toContain("IBC 1610.1");
  });
  it("checks plain concrete only where the code lets it stand, and leaves its joint open", () => {
    const plain = (o: { seismicCategory?: Soil["seismicCategory"]; studHouse?: boolean; support?: Stem["support"]; thickIn?: number } = {}) => run({ plain: { seismicCategory: "B", studHouse: o.studHouse ?? false }, retained: { ...rest, seismicCategory: o.seismicCategory ?? "B" }, stems: { w: { ...held, bars: undefined, support: o.support ?? top } } }, { thickIn: o.thickIn ?? 8 }).stem;
    const c = plain();
    // Moment 2 x 480 x 4/(9 sqrt 3) = 246.3 lb-ft less the triangle's own span: worked by the engine above. S = 128 in3.
    const m = stemActions(press({ pressure: { kind: "fluid", pcf: 60 } }, 4), 4, true).moment * 1.6 * 12, pc = (Math.PI ** 2 * 0.2 * 57_000 * Math.sqrt(3000) * 512) / 48 ** 2;
    expect(item(c, "s:plain_tension").ratio).toBeCloseTo((m / (1 - 900 / (0.75 * pc)) / 128 - 900 / 96) / (3 * Math.sqrt(3000)), 4);
    expect(item(c, "s:joint")).toMatchObject({ status: "not_checked", words: expect.stringContaining("State dowels") });
    expect(c.status).toBe("not_checked");
    expect(plain({ support: { kind: "cantilever" } }).why).toContain("14.2.2.2");
    expect(plain({ seismicCategory: "D" }).why).toContain("14.1.4");
    expect(plain({ seismicCategory: "D", studHouse: true }).items.length).toBeGreaterThan(0);
    expect(item(plain({ thickIn: 6 }), "s:plain_thickness").status).toBe("over");
  });
});

describe("what it refuses to guess", () => {
  const tall = { stems: { w: { ...alone, backfill: [{ fromFt: 0, toFt: 20, highFt: 7, lowFt: 0.5 }] } } };
  it.each([
    ["no soil", { retained: undefined }, /design\.retained/],
    ["no wall inputs", { stems: undefined }, /design\.stems/],
    ["no load", { loads: {} }, /State the load/],
    ["no concrete strength", { fcPsi: undefined }, /fcPsi/],
    ["no bar strength", { fyPsi: undefined }, /fyPsi/],
    ["no bars", { stems: { w: { ...alone, bars: undefined } } }, /no bars are stated/],
    ["fill higher than the wall", { stems: { w: { ...alone, backfill: [{ fromFt: 0, toFt: 20, highFt: 5, lowFt: 0 }] } } }, /5\.00 ft deep and the wall 4\.00 ft high/],
  ] as [string, Partial<FoundationDesign>, RegExp][])("%s", (_n, design, why) => {
    const { stem } = run(design);
    expect(stem).toMatchObject({ status: "not_checked", why: expect.stringMatching(why) });
    expect(stem.items).toEqual([]);
  });
  it("wants the seismic pressure over 6 ft in high seismic, and uses it when it is there", () => {
    const d = { retained: { ...soil, seismicCategory: "D" as const }, ...tall }, size = { highIn: 84, wideIn: 84 };
    expect(run(d, size).stem.why).toContain("ASCE 7 11.8.3");
    expect(run(d, size).strip.status).not.toBe("ok");
    const shaken = run({ ...d, loading: { edition: "2016", source: "Synthetic" }, stems: { w: { ...tall.stems.w, backfill: [{ ...tall.stems.w.backfill[0]!, seismic: { plf: 400, atFt: 4, source: "Synthetic" } }] } } }, size);
    // 1.6 x 45 x 7^3/6 + 400 x 4 = 4,116 + 1,600 lb-ft.
    expect(Number(/Mu = ([\d,]+)/.exec(item(shaken.stem, "s:flexure").words)![1]!.replace(/,/g, "")) / 5716).toBeCloseTo(1, 1);
    // 1.5 x (45 x 8^2/2 + 0.7 x 400): the seismic share comes in at 0.7.
    expect(item(shaken.strip, "sliding").words).toContain("1,720 lb");
  });
  it.each([["a negative weight", { unitWeightPcf: -110 }], ["no number", { surchargePsf: Number.NaN }], ["no source", { source: "" }], ["water left out", { water: undefined }], ["load on the fill left out", { surchargePsf: undefined }], ["metric weight", { unitWeightPcf: 17.3 }]])("refuses %s", (_n, bad) => {
    expect(retainedSchema.safeParse({ ...soil, ...bad }).success).toBe(false);
  });
  it("finds thin cover, too few bars, a short lap and a footing too thin for the hook", () => {
    const of = (b: Partial<typeof bars>, size = {}) => run({ stems: { w: { ...alone, bars: { ...bars, ...b } } } }, size).stem;
    expect(item(of({ coverIn: 1 }), "s:cover").status).toBe("over");
    expect(item(of({ vertical: { size: "#3", spacingIn: 12 } }), "s:vertical_steel").status).toBe("over");
    expect(item(of({ vertical: { size: "#7", spacingIn: 24 } }), "s:vertical_spacing").status).toBe("over");
    // A Class B lap of #4 takes 17.1 in.
    expect(item(of({ dowels: { size: "#4", spacingIn: 12, lapIn: 12 } }), "s:lap").status).toBe("over");
    expect(item(of({ dowels: { size: "#4", spacingIn: 12, lapIn: 20 } }), "s:lap").ratio).toBeCloseTo((1.3 * 13.1453) / 20, 3);
    // #4 hook 6.2 in; an 8 in footing with its two mats has 4.
    expect(item(of({}, { footIn: 8 }), "s:into_footing").status).toBe("over");
    expect(item(of({ intoFooting: "straight" }), "s:into_footing").status).toBe("over");
  });
});
