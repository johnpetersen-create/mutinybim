/** @jest-environment node */
import { fromCanonical, qty, to } from "@permitzip/bim-units";
import { simpleBeam, simpleBeamWithShear } from "../src/simple-beam";
import { stripSteps } from "../src/strip-steps";

const FT = 304.8;
const ft = (n: number) => qty("length", n, "ft");
const plf = (n: number) => qty("line_load", n, "plf");

describe("a uniform load over part of a simple span", () => {
  // 100 plf on the first 10 ft of 20 ft and 200 plf on the rest: 35,000 lbf·ft about the start.
  const stepped = { span: ft(20), uniform: plf(0), partialLoads: [{ load: plf(100), from: ft(0), to: ft(10) }, { load: plf(200), from: ft(10), to: ft(20) }] };

  it("puts each end's share where the load is, not half each", () => {
    const result = simpleBeam(stepped);
    expect(to(result.startReaction, "lbf")).toBeCloseTo(1250, 6);
    expect(to(result.endReaction, "lbf")).toBeCloseTo(1750, 6);
  });

  it("gives the moment, shear and deflection of the same load cut into many point loads", () => {
    const stiffness = { elasticModulus: qty("stress", 29000, "ksi"), momentOfInertia: fromCanonical("second_moment_of_area", 3e-5) };
    const part = { span: ft(20), uniform: plf(30), partialLoads: [{ load: plf(400), from: ft(3), to: ft(11) }] };
    const n = 4000;
    const pointLoads = Array.from({ length: n }, (_, i) => ({ load: qty("force", (400 * 8) / n, "lbf"), at: ft(3 + (8 * (i + 0.5)) / n) }));
    const got = simpleBeamWithShear({ ...part, ...stiffness });
    const cut = simpleBeamWithShear({ span: part.span, uniform: part.uniform, pointLoads, ...stiffness });
    expect(got.result.maxMoment / cut.result.maxMoment).toBeCloseTo(1, 5);
    expect(got.result.maxDeflection! / cut.result.maxDeflection!).toBeCloseTo(1, 5);
    expect(got.result.maxDeflectionAt! - cut.result.maxDeflectionAt!).toBeCloseTo(0, 3);
    expect(got.maxShear / cut.maxShear).toBeCloseTo(1, 3);
  });

  it("refuses a load off the span", () => {
    expect(() => simpleBeam({ span: ft(20), uniform: plf(0), partialLoads: [{ load: plf(1), from: ft(10), to: ft(25) }] })).toThrow(/part of the span/);
  });
});

describe("a stepped tributary strip along its support", () => {
  // 5 ft wide for the first 10 ft of an edge beam, 10 ft wide past it.
  const outline = [[0, 0], [5, 0], [5, 10], [10, 10], [10, 20], [0, 20]].map(([x = 0, y = 0]) => ({ x: x * FT, y: y * FT }));
  const areas = (start: number, end: number) => stripSteps(outline, { x: 0, y: start * FT }, { x: 0, y: end * FT }).map((s) => [s.fromMm / FT, s.toMm / FT, s.areaMm2 / FT ** 2].map((v) => Math.round(v)));

  it("measures from the support's own start, whichever way it is drawn", () => {
    expect(areas(0, 20)).toEqual([[0, 10, 50], [10, 20, 100]]);
    expect(areas(20, 0)).toEqual([[0, 10, 100], [10, 20, 50]]);
  });
});
