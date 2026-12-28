// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * A duct's clearance to a ceiling is measured over the duct's whole length and
 * width, and each ceiling is reported at its worst place. It used to be read
 * down the centre line and reported at the first place under the clearance, so
 * a duct that went out through a sloped ceiling at its far end read as "1 7/8
 * in. under" it, or as through it when drawn the other way.
 */
import type { Vec2 } from "@permitzip/bim-kernel";
import { ceilingCovers, ceilingHeightAtPoint, asCeiling } from "@permitzip/bim-kernel";
import { PackSet, contribute, definePack, isPackRefusal, withPackSet } from "@permitzip/bim-kernel/packs";
import { checkRouteSpan, ROUTE_CONSTRAINT_POINT, type RouteConstraintHit, type RouteSpan } from "@permitzip/bim-kernel/rated-routes";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { MECHANICAL_ROUTE_RULES } from "../src/constraints/rated-crossings";

const SET = PackSet.create([definePack({ id: "mechanical", name: "Mechanical (route rules)", version: "1.0.0", kernel: "^1.0.0", firstParty: true }, [contribute(ROUTE_CONSTRAINT_POINT, MECHANICAL_ROUTE_RULES)])]);
/** 5 m east, 300 mm high and 400 mm wide, its top at 3000. */
const DUCT: RouteSpan = { kind: "run_segment", serviceId: "supply_air", levelId: "L1", start: { x: 500, y: 0 }, end: { x: 5500, y: 0 }, bottomMm: 2700, topMm: 3000, widthMm: 400 };
const CLEARANCE = 50.8;
const rect = (x0: number, x1: number, y0 = -2000, y1 = 2000): Vec2[] => [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];

interface Sketch {
  readonly outline?: readonly Vec2[];
  readonly holes?: readonly (readonly Vec2[])[];
  /** At the outline's first corner. */
  readonly heightMm: number;
  /** Which way it rises, and by how much per mm. */
  readonly slope?: readonly [directionDeg: number, pitch: number];
}

function under(...ceilings: readonly Sketch[]) {
  const m = twoLevels("duct-along-ceiling");
  m.ok({
    type: "create_ceiling",
    ceilings: ceilings.map(({ outline = rect(0, 6000), holes, heightMm, slope }, i) => ({
      ceilingId: `c-${i + 1}`, levelId: "L1", outline: [...outline], heightMm, ...(holes ? { holes: holes.map((h) => [...h]) } : {}),
      ...(slope ? { form: "sloped" as const, slope: { directionDeg: slope[0], pitch: slope[1] } } : {}),
    })),
  });
  const check = (span: Partial<RouteSpan> = {}): readonly RouteConstraintHit[] => withPackSet(SET, () => {
    const answer = checkRouteSpan(m.head, { ...DUCT, ...span });
    if (isPackRefusal(answer)) throw new Error(answer.refused);
    return answer;
  });
  return { model: m.head, check, said: (span?: Partial<RouteSpan>) => check(span).map((h) => h.message) };
}
/** East to west: 3200 at x = 0, falling 1 in 12. */
const falling: Sketch = { heightMm: 3200, slope: [180, 1 / 12] };

describe("a duct under a sloped ceiling", () => {
  it("is reported where it is furthest through, whichever way it was drawn", () => {
    const { check } = under(falling);
    const [hit, ...rest] = check();
    expect(rest).toEqual([]);
    // 2741.7 at the far end, 258.3 under the duct's top.
    expect(hit?.message).toBe(`At the worst place the ceiling is at 8'-11 15/16", 0'-10 3/16" below the run's top: drop the run to 8'-9 15/16" or lower here`);
    expect(hit?.at.x).toBeCloseTo(5499, 0);
    expect(check({ start: DUCT.end, end: DUCT.start }).map((h) => [h.message, Math.round(h.at.x)])).toEqual([[hit?.message, 5499]]);
  });

  it("is reported at its closest when it stays under it", () => {
    // Its top at 2720 is 21.7 under the ceiling at the far end.
    expect(under(falling).said({ bottomMm: 2420, topMm: 2720 })).toEqual([expect.stringMatching(/^The run's top is 0'-0 7\/8" under the ceiling at 8'-11 15\/16"; .* or lower here$/)]);
    expect(under(falling).said({ bottomMm: 2390, topMm: 2690 })).toEqual([]);
  });

  it("is read at its edges, not only down its middle", () => {
    // Falling north, 1 in 4: 3040 over the middle, 2990 over the north edge.
    const across = under({ heightMm: 3540, slope: [270, 1 / 4], outline: rect(0, 6000) });
    expect(across.check({ topMm: 2980, bottomMm: 2680 })).toEqual([expect.objectContaining({ at: { x: 3000, y: expect.closeTo(199, 0) as number } })]);
    expect(across.said({ topMm: 2930, bottomMm: 2630 })).toEqual([]);
  });

  it("checks a soffit over only the wrap and measures the wrapped edge under a cross slope", () => {
    // A 400 mm duct ends at y=200. A 25 mm wrap reaches y=225.
    const edge = under({ heightMm: 3060, outline: rect(1000, 3000, 210, 400) });
    expect(edge.check()).toEqual([]);
    expect(edge.check({ wrapMm: 25 })).toHaveLength(1);
    expect(edge.check({ wrapMm: 25 })[0]?.at).toEqual(edge.check({ widthMm: 450, topMm: 3025, bottomMm: 2675 })[0]?.at);

    // The ceiling at y=200 is 3080, clear even of a top at 3025. At y=224 it is 3074, only 49 mm above the wrap.
    const slope = under({ heightMm: 3630, slope: [270, 1 / 4] });
    expect(slope.check({ topMm: 3025 })).toEqual([]);
    const hits = slope.check({ wrapMm: 25 });
    expect(hits).toHaveLength(1);
    expect(hits[0]?.at.y).toBeCloseTo(224, 0);
    expect(hits[0]?.message).toContain("wrapped top");
  });

  it("is clear when it rises with it", () => {
    // Both rise 1 in 12 east. The duct's top is 100 under the ceiling all the way.
    const rising = under({ heightMm: 3000, slope: [0, 1 / 12] });
    const rise = 5000 / 12, half = 150, tall = half * Math.hypot(1, 1 / 12);
    const centre = 3000 + 500 / 12 - 100 - tall;
    const span = { bottomMm: centre - half, topMm: centre + rise + half, riseMm: rise };
    expect(rising.said(span)).toEqual([]);
    expect(rising.said({ ...span, start: DUCT.end, end: DUCT.start, riseMm: -rise })).toEqual([]);
    // 60 higher, it is 40 under all the way: too close, by the same amount everywhere.
    expect(rising.said({ ...span, bottomMm: span.bottomMm + 60, topMm: span.topMm + 60 })).toEqual([expect.stringMatching(/^The run's top is 0'-1 9\/16" under the ceiling/)]);
    // Level at the high end's height, it is out through the low end.
    expect(rising.said({ bottomMm: 3000, topMm: 3300 })).toEqual([expect.stringMatching(/^At the worst place the ceiling is at /)]);
  });

  it("may drop at 45 degrees to a level just over it", () => {
    // Its lower end meets a level piece whose bottom is 4 over the ceiling. Drawn on past that level it would dip under.
    const drop = { start: { x: 3000, y: 0 }, end: { x: 3243, y: 0 }, bottomMm: 2900, topMm: 3346, riseMm: -243 };
    expect(under({ heightMm: 2896 }).said(drop)).toEqual([]);
    expect(under({ heightMm: 2910 }).said(drop)).toEqual([expect.stringMatching(/^The ceiling at .* up into the run at the worst place: raise/)]);
  });

  it("is told to rise when it runs over the ceiling and only one end of it comes up into the run", () => {
    // 2342 at the duct's west end, 2758 at its east end: 58 into a duct whose bottom is at 2700.
    const { check, said } = under({ heightMm: 2300, slope: [0, 1 / 12] });
    expect(said()).toEqual([`The ceiling at 9'-0 9/16" comes 0'-2 5/16" up into the run at the worst place: raise the run's bottom to 9'-0 5/8" or higher here`]);
    expect(check()[0]?.at.x).toBeCloseTo(5499, 0);
    expect(said({ bottomMm: 2760, topMm: 3060 })).toEqual([]);
    expect(said({ bottomMm: 2760, topMm: 3060, wrapMm: 25 })).toEqual([expect.stringContaining(`raise the wrapped bottom to 9'-0 5/8"`)]);
  });

  it.each(["round", "oval"] as const)("finds a clearance breach between the %s section vertices", (section) => {
    // 201 mm above the axis at the start of the descending arc, 150 mm radius.
    // A 1:10 slope is tangent between the crown and the next chord vertex.
    const gap = 201 - 150 * Math.hypot(1, .1);
    expect(gap).toBeLessThan(CLEARANCE);
    const oval = section === "oval";
    const span = { widthMm: oval ? 500 : 300, section };
    const at = (extra: number) => under({ heightMm: (oval ? 2861 : 2851) + extra, slope: [90, .1] });
    const { check } = at(0);
    expect(check(span)).toHaveLength(1);
    expect(check({ ...span, start: DUCT.end, end: DUCT.start })).toHaveLength(1);
    expect(at(1).check(span)).toEqual([]);
  });

  it("reads a round duct as round", () => {
    // Falling north, 1 in 2, 3190 over the middle. The nearest a 300 mm circle gets, straight up, is 3190 - 2850 - 150 x hypot(1, 1/2) = 172.
    const steep = under({ heightMm: 4190, slope: [270, 1 / 2] });
    const round = { widthMm: 300, section: "round" as const };
    expect(steep.said(round)).toEqual([]);
    expect(steep.said({ widthMm: 300, bottomMm: 2800, topMm: 3100 })).toEqual([expect.stringContaining("under the ceiling")]);
    expect(steep.said({ ...round, bottomMm: 2800, topMm: 3100 })).toEqual([]);
    // 3190 - 2990 - 150 * hypot(1, 0.5) = 32.295 mm. Rounded to
    // the nearest sixteenth that is 20/16 inches, printed as 1 1/4.
    expect(steep.said({ ...round, bottomMm: 2840, topMm: 3140 })).toEqual([expect.stringContaining(`The run's top is 0'-1 1/4" under the ceiling`)]);
  });
});

describe("a duct that meets only part of a ceiling", () => {
  it("measures the part over it, not the ceiling's lowest corner outside", () => {
    // It falls east and the duct leaves it at x = 2000, where it is at 3033.
    const { check } = under({ ...falling, outline: rect(0, 2000) });
    const [hit] = check();
    expect(hit?.message).toMatch(/^The run's top is 0'-1 5\/16" under the ceiling at 9'-11 7\/16"/);
    expect(hit?.at.x).toBeCloseTo(2000, 0);
  });

  it("finds a soffit over its edge, and one narrower than a hand", () => {
    expect(under({ heightMm: 2900, outline: rect(0, 6000, 100, 2000) }).check().map((h) => h.hostId)).toEqual(["c-1"]);
    expect(under({ heightMm: 2900, outline: rect(2010, 2060) }).check().map((h) => h.hostId)).toEqual(["c-1"]);
  });

  it("leaves one beside it alone", () => {
    expect(under({ heightMm: 2900, outline: rect(0, 6000, 200, 2000) }).check()).toEqual([]);
    expect(under({ heightMm: 2900, outline: rect(5500, 8000) }).check()).toEqual([]);
  });

  it("passes through an opening, and is measured round it when the opening is too small", () => {
    expect(under({ heightMm: 2900, holes: [rect(400, 5600, -300, 300)] }).check()).toEqual([]);
    const [hit] = under({ heightMm: 2900, holes: [rect(400, 5600, -300, 100)] }).check();
    expect(hit?.message).toMatch(/^The ceiling at 9'-6 3\/16" comes down through the run/);
    expect(hit?.at.y).toBeCloseTo(149.5, 0);
    // The opening lets it through the low end of a sloped ceiling. What is left is the high end.
    expect(under({ ...falling, holes: [rect(1500, 5800, -400, 400)] }).check()).toEqual([]);
  });
});

describe("a level duct under flat ceilings", () => {
  it("says what it did before, once for each step, in order along the duct", () => {
    const steps = under({ heightMm: 2600 }, { heightMm: 3030, outline: rect(4000, 5000) }, { heightMm: 2900, outline: rect(2000, 3000) }, { heightMm: 3060, outline: rect(1000, 1500) });
    expect(steps.check().map((h) => [h.hostId, h.message])).toEqual([
      ["c-3", `The ceiling at 9'-6 3/16" comes down through the run (its top is at 9'-10 1/8"): drop the run to 9'-4 1/8" or lower here`],
      ["c-2", `The run's top is 0'-1 3/16" under the ceiling at 9'-11 5/16"; Duct clearance under ceilings keeps 0'-2": drop the run to 9'-9 1/4" or lower here`],
    ]);
  });

  it("asks a round duct the same", () => {
    const low = under({ heightMm: 2730 });
    expect(low.said({ widthMm: 300, section: "round" })).toEqual(low.said({ widthMm: 300 }));
  });
});

/** Every 10 mm along and 1/40 of the width across: the least room under the ceiling over the parts the ceiling covers. */
function sampled(model: ReturnType<typeof under>["model"], span: RouteSpan): number {
  const c = asCeiling(model.elements["c-1"]);
  if (!c) throw new Error("Missing ceiling");
  const dx = span.end.x - span.start.x, dy = span.end.y - span.start.y, plan = Math.hypot(dx, dy), rise = span.riseMm ?? 0;
  const half = (span.topMm - span.bottomMm - Math.abs(rise)) / 2, tall = Math.hypot(plan, rise) / plan, w = span.widthMm / 2;
  let least = Infinity;
  for (let i = 0; i <= plan / 10; i++) for (let k = -20; k <= 20; k++) {
    const t = Math.min(1, (i * 10) / plan), v = (w * k) / 20;
    const p = { x: span.start.x + dx * t - (dy / plan) * v, y: span.start.y + dy * t + (dx / plan) * v };
    if (!ceilingCovers(c, p)) continue;
    const up = span.section === "round" ? Math.sqrt(Math.max(0, w * w - v * v)) : half;
    const top = Math.min((span.topMm + span.bottomMm - rise) / 2 + rise * t + up * tall, span.topMm - half + up);
    least = Math.min(least, ceilingHeightAtPoint(c, p) - top);
  }
  return least;
}

it("agrees with a dense sample of turned, rising, rectangular and round ducts under turned slopes", () => {
  let seed = 7;
  const next = (lo: number, hi: number) => { seed = (seed * 16807) % 2147483647; return lo + ((hi - lo) * seed) / 2147483647; };
  let close = 0;
  for (let n = 0; n < 200; n++) {
    const { model, said } = under({ heightMm: next(2700, 3600), slope: [next(0, 360), next(0.02, 0.4)], outline: [{ x: 0, y: -2500 }, { x: 6000, y: -1500 }, { x: 5000, y: 2500 }, { x: 2500, y: 700 }, { x: 300, y: 2200 }], holes: [rect(2200, 3100, -900, -300)] });
    const turn = next(0, 2 * Math.PI), length = next(800, 5000), rise = n % 2 ? next(-600, 600) : 0, width = next(150, 700), round = n % 3 === 0;
    const start = { x: next(1000, 5000), y: next(-1500, 1500) }, height = round ? width : next(150, 500), bottom = next(2300, 2900);
    const span: RouteSpan = { ...DUCT, start, end: { x: start.x + length * Math.cos(turn), y: start.y + length * Math.sin(turn) }, widthMm: width, bottomMm: bottom, topMm: bottom + height + Math.abs(rise), riseMm: rise, ...(round ? { section: "round" as const } : {}) };
    const least = sampled(model, span);
    // The sample can miss the very worst corner by a few millimetres. Skip what lands on the limit.
    if (Math.abs(least - CLEARANCE) < 12) continue;
    if (least > CLEARANCE) expect({ n, said: said(span) }).toEqual({ n, said: [] });
    else if (least > -height) {
      close += 1;
      expect({ n, count: said(span).length }).toEqual({ n, count: 1 });
    }
  }
  expect(close).toBeGreaterThan(20);
});
