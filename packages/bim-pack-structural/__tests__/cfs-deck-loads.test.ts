/**
 * @jest-environment node
 *
 * Loads placed on part of a steel floor or roof, and load cases. Every expected number is statics done apart from the
 * code: the load's own area or length, and simple spans.
 */
import { placeOnMembers, type LoadedRegion } from "../src/cfs/cfs-deck-loads";
import { structural } from "@permitzip/bim-script";
import { cfsDeckOf, type CfsDeckRead } from "../src";
import { DESIGN, edit, failure, floor, FT, read, roof, ROOF_DESIGN, row, type FloorOptions } from "./fixtures/steel-deck";

type Placed = { id: string; steady?: number; pattern?: number; source: string } & Record<string, unknown>;
const at = (x: number, y: number) => ({ x: x * FT, y: y * FT });
const box = (x0: number, y0: number, x1: number, y1: number) => [at(x0, y0), at(x1, y0), at(x1, y1), at(x0, y1)];
const S = "Synthetic test load";
const { service: _s, uplift: _u, ...ROOF_BARE } = ROOF_DESIGN;
const { service: _t, ...BARE } = DESIGN;
const only = (placed: Placed[], more: object = {}, o: FloorOptions = {}) => floor({ holes: [], ...o, spec: { design: { ...BARE, steadyPsf: 0, patternPsf: 0, placed, ...more } as never } });
const total = (r: CfsDeckRead) => r.supportLoads.reduce((sum, x) => sum + (x.steadyLb ?? 0), 0);
const landed = (r: CfsDeckRead, id: string) => r.supportLoads.find((x) => x.id === id)?.steadyLb ?? 0;
/** Reactions of the wall-to-wall span, whose bearings are centred 5.5/2 in from the floor's edges. */
const share = (xFt: number) => (189.25 - xFt * 12) / 186.5;

it("takes an overbuilt roof out of a taper once, preserving its force and first moment", () => {
  const outline = box(0, 0, 4, 2);
  const base: LoadedRegion = {
    outline, d: { x: 1, y: 0 }, c: { x: 0, y: 1 },
    covered: [box(2, -1, 3.5, 3), box(3, 0, 5, 2)],
    lines: [{ key: "base", at: FT, t0: 0, t1: 4 * FT }],
    inside: (_, t) => t >= 0 && t <= 4 * FT, side: () => FT,
  };
  const { on, placedLb, missedLb } = placeOnMembers({
    id: "D1", steady: 12, pattern: 0, source: S, area: outline,
    taper: { from: at(0, 0), to: at(4, 0), fraction: 0 },
  }, [base]);
  // A 2 ft wide strip loaded at 12 to 6 psf over the first 2 ft, then covered.
  expect(placedLb).toBeCloseTo(36, 6);
  expect(missedLb).toBeCloseTo(12, 6);
  const shares = on.get("base");
  const moment = shares?.strips.reduce((sum, s) => sum + s.plf[0] * (s.to ** 2 - s.from ** 2) / (2 * FT ** 2), 0) ?? 0;
  expect(moment + (shares?.points.reduce((sum, p) => sum + p.lb[0] * p.atMm / FT, 0) ?? 0)).toBeCloseTo(32, 6);
});

describe("a load on part of a floor", () => {
  it("balances force and moment on an overhang, including the inner member’s uplift", () => {
    const strip: LoadedRegion = {
      outline: box(0, 0, 2, 3), d: { x: 1, y: 0 }, c: { x: 0, y: 1 },
      lines: [{ key: "edge", at: FT, t0: 0, t1: 2 * FT }, { key: "back", at: 2 * FT, t0: 0, t1: 2 * FT }],
      inside: () => true, side: () => FT / 2,
    };
    const segment: [ReturnType<typeof at>, ReturnType<typeof at>] = [at(0, 0.5), at(1, 0.5)];
    for (const shape of [{ point: at(0.5, 0.5) }, { line: segment }]) {
      const { on, placedLb } = placeOnMembers({ ...shape, id: "F1", steady: 100, pattern: 0, source: S }, [strip]);
      const sum = (key: string) => on.get(key)?.points.reduce((lb, p) => lb + p.lb[0], 0) ?? 0;
      expect(placedLb).toBeCloseTo(100);
      expect(sum("back")).toBeCloseTo(-50);
      expect(sum("edge") + sum("back")).toBeCloseTo(100);
      expect(sum("edge") + 2 * sum("back")).toBeCloseTo(50);
    }
  });

  it("leaves a tapered load off the part another roof is built over, and keeps its middle on the rest", () => {
    // 100 psf falling to nothing over 12 ft, on 2 ft of deck: 1,200 lb, with 4,800 lb-ft about its high end.
    // A triangle 6 ft by 2 ft at that end carries 6 sf x 100 x (1 - 2/12) = 500 lb and 900 lb-ft of it.
    const cover = [at(0, 0), at(6, 0), at(0, 2)];
    const load = { id: "D1", area: box(0, 0, 12, 2), steady: 100, pattern: 0, taper: { from: at(0, 0), to: at(12, 0), fraction: 0 }, source: S };
    for (const covered of [[cover], [[...cover].reverse()], []]) {
      const deck: LoadedRegion = { outline: box(0, 0, 12, 2), covered, d: { x: 1, y: 0 }, c: { x: 0, y: 1 }, lines: [{ key: "R1", at: FT, t0: 0, t1: 12 * FT }], inside: () => true, side: () => FT };
      const { on, placedLb, missedLb } = placeOnMembers(load, [deck]);
      const share = on.get("R1");
      const parts = [...(share?.strips ?? []).map((x) => ({ lb: x.plf[0] * (x.to - x.from) / FT, at: (x.from + x.to) / 2 / FT })), ...(share?.points ?? []).map((x) => ({ lb: x.lb[0], at: x.atMm / FT }))];
      expect(placedLb).toBeCloseTo(covered.length ? 700 : 1200, 3);
      expect(missedLb).toBeCloseTo(covered.length ? 500 : 0, 3);
      expect(parts.reduce((sum, x) => sum + x.lb, 0)).toBeCloseTo(covered.length ? 700 : 1200, 3);
      expect(parts.reduce((sum, x) => sum + x.lb * x.at, 0)).toBeCloseTo(covered.length ? 3900 : 4800, 2);
    }
  });

  it("takes a load beyond the first joist to both walls without adding weight", async () => {
    // 8 inches from the edge, halfway out from the first of the joists at 16 and 32 inches.
    const r = read(await only([{ id: "F1", point: at(8, 8 / 12), steady: 100, source: S }]), "SF");
    expect(total(r)).toBeCloseTo(100, 1);
    expect(landed(r, "wW-1")).toBeCloseTo(50, 1);
    expect(r.supportLoads.find((x) => x.id === "wW-1")?.upliftLb).toBeCloseTo(25, 1);
  });

  it("brings the whole of an area load to the walls, by simple statics", async () => {
    // 100 psf on x 4 to 8, y 2 to 7: 2,000 lb centred at x = 6.
    const r = read(await only([{ id: "A1", area: box(4, 2, 8, 7), steady: 100, source: S }]), "SF");
    expect(total(r)).toBeCloseTo(2000, -1);
    expect(landed(r, "wW-1") / 2000).toBeCloseTo(share(6), 2);
    expect(r.rows.some((x) => x.target.startsWith("Load"))).toBe(false);
  });

  it("weighs a load that tapers to nothing as half, with its middle a third along", async () => {
    // Falls along the joists, so the reaction finds the middle of the triangle.
    const r = read(await only([{ id: "D1", area: box(3, 2, 9, 8), steady: 60, taper: { from: at(3, 0), to: at(9, 0) }, source: S }]), "SF");
    const W = 60 * 36 / 2;
    expect(total(r) / W).toBeCloseTo(1, 2);
    expect(landed(r, "wW-1") / W).toBeCloseTo(share(5), 2);
  });

  it("retains a three-inch triangular drift on or off the deck, including its first moment", async () => {
    const drift = (x: number) => ({ id: "D1", area: box(x, 2, x + 6, 8), steady: 80, taper: { from: at(x, 0), to: at(x + 0.25, 0), fraction: 0 }, source: S });
    const inside = read(await only([drift(3)]), "SF");
    expect(total(inside)).toBeCloseTo(60, 1);
    expect(landed(inside, "wW-1")).toBeCloseTo(60 * share(3 + 0.25 / 3), 1);
    expect(inside.rows.some((x) => x.target === "Load D1")).toBe(false);
    const outside = read(await only([drift(23)]), "SF");
    expect(total(outside)).toBeCloseTo(0);
    expect(row(outside, "Load D1").why).toMatch(/60 lb of its 60 lb/);
  });

  it("tapers across the joists too, and stops falling where it is told", async () => {
    // Full at y = 2, a quarter at y = 5 and on: (1 + 0.25)/2 x 3 + 0.25 x 3 = 2.625 ft of it.
    const r = read(await only([{ id: "D1", area: box(4, 2, 8, 8), steady: 80, taper: { from: at(0, 2), to: at(0, 5), fraction: 0.25 }, source: S }]), "SF");
    expect(total(r) / (80 * 4 * 2.625)).toBeCloseTo(1, 2);
  });

  it("carries a line along and across the joists, and a skewed one", async () => {
    for (const [a, b] of [[at(4, 2), at(4, 10)], [at(2, 5), at(12, 5)], [at(2, 2), at(10, 8)]] as const) {
      const L = Math.hypot(b.x - a.x, b.y - a.y) / FT;
      const r = read(await only([{ id: "P1", line: [a, b], steady: 90, source: S }]), "SF");
      expect(total(r) / (90 * L)).toBeCloseTo(1, 3);
      expect(landed(r, "wW-1") / (90 * L)).toBeCloseTo(share((a.x + b.x) / 2 / FT), 2);
    }
  });

  it("splits a point between the joists either side as a simple span would", async () => {
    // Joists at 16 in: J5 and J6 stand 64 and 80 in up, so 68 in is a quarter over.
    const r = read(await only([{ id: "F1", point: { x: 8 * FT, y: 68 * 25.4 }, steady: 1000, source: S }]), "SF");
    expect(total(r)).toBeCloseTo(1000, 0);
    // The most at one place on the wall is the nearer joist's: 3/4, times its share of the span.
    const near = r.supportLoads.find((x) => x.id === "wW-1")!;
    expect(near.mostLb / (750 * share(8))).toBeCloseTo(1, 1);
  });

  it("goes round an opening: the part over it is not on the floor, and is said", async () => {
    const r = read(await only([{ id: "A1", area: box(9, 3, 15, 8), steady: 50, source: S }], {}, { holes: undefined as never }), "SF");
    // 30 sq ft less the 12 sq ft hole.
    expect(total(r) / (50 * 18)).toBeCloseTo(1, 1);
    expect(row(r, "Load A1").why).toMatch(/lb of its 1500 lb lies off the deck/);
    expect(r.engineering).not.toBe("complete");
  });

  it("says a load off the floor is on nothing", async () => {
    const r = read(await only([{ id: "F1", point: at(40, 40), steady: 500, source: S }]), "SF");
    expect(row(r, "Load F1").why).toMatch(/500 lb of its 500 lb/);
  });

  it("loads the girder and its posts through the joists", async () => {
    const G = { id: "G1", x: 8 * FT, y: 6 * FT, size: "1000S250-97", plies: 2 as const, postsMm: [0, 6 * FT, 12 * FT], post: "600S162-54", postPlies: 2 as const, postBaseMm: 0 };
    const r = read(await only([{ id: "A1", area: box(2, 2, 14, 10), steady: 40, source: S }], {}, { layout: { girders: [G] } }), "SF");
    expect(total(r) / (40 * 96)).toBeCloseTo(1, 2);
  });

  it("bends the joist it lands on: a unit's foot at midspan is PL/4 on one joist", async () => {
    const plain = read(await only([], { steadyPsf: 10 }), "SF");
    const r = read(await only([{ id: "F1", point: { x: 96 * 25.4, y: 80 * 25.4 }, steady: 800, source: S }], { steadyPsf: 0.1 }), "SF");
    const bend = (x: CfsDeckRead) => row(x, "Joists").checks.find((c) => c.key === "sagging")!;
    expect(bend(plain).demand).toBeGreaterThan(0);
    expect(bend(r).demand! / ((800 * (186.5 / 12)) / 4)).toBeCloseTo(1, 1);
  });

  it("refuses a load that is two things or none, unnamed cases, and a taper on a point", async () => {
    const m = await floor({ holes: [], skipFrame: true });
    const why = (placed: object[], more: object = {}) => failure(m, (ctx) => { structural.steelFloor(ctx, { floor: "FL2", id: "SF", design: { ...BARE, placed, ...more } as never, layout: { joist: "1000S162-54", rim: "1000T200-54", spacingMm: 406.4, directionDeg: 0, supports: ["wW-1", "wE-1"] } }); });
    expect(await why([{ id: "A", line: [at(2, 2), at(2, 2)], steady: 5, source: S }])).toMatch(/nonzero length/);
    expect(await why([{ id: "A", area: [at(1, 1), at(2, 2), at(3, 3)], steady: 5, source: S }])).toMatch(/nonzero area/);
    expect(await why([{ id: "A", area: box(0, 0, 1, 1), point: at(1, 1), steady: 5, source: S }])).toMatch(/one of an area, a line or a point/);
    expect(await why([{ id: "A", point: at(1, 1), source: S }])).toMatch(/has no load/);
    expect(await why([{ id: "A", point: at(1, 1), steady: 5, taper: { from: at(0, 0), to: at(1, 0) }, source: S }])).toMatch(/only over an area/);
    expect(await why([{ id: "A", point: at(1, 1), steady: 5, cases: ["wind"], source: S }])).toMatch(/not a stated case/);
    expect(await why([{ id: "A", point: at(1, 1), steady: 5 }])).toMatch(/source/);
  });
});

describe("load cases on a gable roof", () => {
  const steady = { ...ROOF_BARE, steadyPsf: 0, patternPsf: 0 };
  const flat = (steadyPsf: number) => ({ steadyPsf, patternPsf: 0 });
  const gable = (design: object) => roof({ spec: { design: design as never } });

  it("puts snow on one side, and the ridge takes its half of that side", async () => {
    // One plane is 13 ft of plan by 30 ft. Its rafters bear at the wall, 1 ft 2-3/4 in in from the eave, and at the ridge.
    const r = read(await gable({ ...steady, cases: [{ id: "U", label: "Unbalanced", planes: { f0: flat(30) }, source: S }] }), "SR");
    const W = 30 * 13 * 30;
    expect(total(r) / W).toBeCloseTo(1, 2);
    const [own, other] = ["wS-1", "wN-1"].map((id) => landed(r, id)).sort((a, b) => b - a);
    // About the ridge: the load's middle is 6.5 ft out and the wall 13 ft - 14.75 in.
    expect(own! / (W * 6.5 / (13 - 14.75 / 12))).toBeCloseTo(1, 1);
    expect(other).toBeLessThan(1);
  });

  it("keeps the worst of the cases for each check, and says which case it is", async () => {
    const even = { ...ROOF_BARE, steadyPsf: 12, patternPsf: 20 };
    const base = read(await gable(even), "SR");
    const r = read(await gable({ ...even, cases: [{ id: "U", label: "Unbalanced", planes: { f0: { steadyPsf: 12, patternPsf: 40 }, f1: { steadyPsf: 12, patternPsf: 0 } }, source: S }, { id: "L", label: "Light", everywhere: { steadyPsf: 12, patternPsf: 1 }, source: S }] }), "SR");
    const worst = (x: CfsDeckRead, t: string) => row(x, t).checks.find((c) => c.key === "sagging")!;
    expect(worst(r, "Rafters").ratio! / worst(base, "Rafters").ratio!).toBeCloseTo(52 / 32, 1);
    expect(worst(r, "Rafters").label).toMatch(/Unbalanced/);
    // Both sides under 20 bring the ridge as much as one side under 40, and the light case governs nothing.
    expect(worst(r, "Ridge").ratio! / worst(base, "Ridge").ratio!).toBeCloseTo(1, 1);
    expect(r.rows.flatMap((x) => x.checks).some((c) => /Light/.test(c.label))).toBe(false);
  });

  it("acts a drift only in the case that names it", async () => {
    const drift = { id: "D1", area: [at(0, 0), at(30, 0), at(30, 5), at(0, 5)], steady: 40, taper: { from: at(0, 5), to: at(0, 0) }, cases: ["D"], source: S };
    const none = read(await gable({ ...steady, steadyPsf: 10, placed: [{ ...drift, steady: 40 }], cases: [{ id: "D", label: "Drift", source: S }, { id: "N", label: "None", source: S }] }), "SR");
    const plain = read(await gable({ ...steady, steadyPsf: 10 }), "SR");
    expect(total(none) - total(plain)).toBeCloseTo(40 * 150 / 2, -2);
    expect(row(none, "Rafters").checks.find((c) => c.key === "sagging")!.label).toMatch(/Drift/);
  });

  it("does not call a rafter unloaded because one case leaves it bare", async () => {
    const r = read(await gable({ ...steady, steadyPsf: 10, cases: [{ id: "U", label: "One side", planes: { f0: flat(20), f1: flat(0) }, source: S }] }), "SR");
    expect(row(r, "Rafters").why).not.toMatch(/No member and no load/);
  });

  it("says when a case names a plane the roof does not have", async () => {
    const r = read(await gable({ ...steady, steadyPsf: 10, cases: [{ id: "U", label: "Unbalanced", planes: { f7: flat(20) }, source: S }] }), "SR");
    expect(row(r, "Load case U").why).toMatch(/f7.*f0, f1/);
  });

  it("wants service loads in a case when the first loads have them", async () => {
    const m = await roof({ skipFrame: true });
    expect(await failure(m, (ctx) => { structural.steelRoof(ctx, { roof: "RF", id: "SR", design: { ...ROOF_DESIGN, cases: [{ id: "U", label: "Unbalanced", planes: { f0: flat(20) }, source: S }] } as never, layout: { rafter: "800S162-54", spacingMm: 609.6, supports: ["wS-1", "wN-1"] } }); })).toMatch(/service loads too/);
  });
});

it("makes an acceptance stale when a placed load changes, and keeps one that has none", async () => {
  const m = await floor({ holes: [] });
  const digest = read(m, "SF").digest;
  const again = await edit(m, (ctx) => { structural.steelFloor(ctx, { floor: "FL2", id: "SF", design: { ...DESIGN, placed: [{ id: "F1", point: at(8, 6), steady: 100, source: S }] } as never, layout: { joist: "1000S162-54", rim: "1000T200-54", spacingMm: 406.4, directionDeg: 0, supports: ["wW-1", "wE-1"], headerPlies: 2, trimmerPlies: 2 } }); });
  expect(cfsDeckOf(again.elements, again.elements["SF"]!)!.digest).not.toBe(digest);
});
