/** @jest-environment node */
// A long thing stood against an edge: where its foot goes, whether its top gets past, and what is in the way.
import { leanAgainst, leanOf, leanProblemText, type PartLean } from "../src";

const FT = 304.8;
const long = (feet: number, more: Partial<PartLean> = {}): PartLean => ({ lengthMm: feet * FT, ...more });

it("goes a quarter as far out as the edge is up, with its top past it", () => {
  const { footMm, pastMm, tiltDeg, problems } = leanAgainst(long(20), { riseMm: 14 * FT, roomMm: 5 * FT });
  expect(tiltDeg).toBe(75.5);
  expect(footMm / (14 * FT)).toBeCloseTo(0.25, 1);
  expect(pastMm).toBeCloseTo(20 * FT * Math.sin((75.5 * Math.PI) / 180) - 14 * FT, 6);
  expect(problems).toEqual([]);
});

it("says it is too short, or has no floor for its foot, with both numbers", () => {
  const short = leanAgainst(long(12), { riseMm: 14 * FT, roomMm: 2 * FT });
  expect(short.pastMm).toBeLessThan(0);
  // Too short for the edge, its own top touches the face, so its foot comes in.
  expect(short.footMm).toBeCloseTo(12 * FT * Math.cos((75.5 * Math.PI) / 180), 6);
  expect(short.problems.map((p) => leanProblemText("The ladder", p))).toEqual([
    `The ladder reaches 11'-7 3/8" up. It has to reach 16'-11 7/16" to get past the edge`,
    `The ladder needs 3'-0 1/16" of floor out from the wall. There is 2'-0"`,
  ]);
  expect(leanAgainst(long(18), { riseMm: 14 * FT, roomMm: 5 * FT }).problems).toEqual([]);
  expect(leanAgainst(long(18, { pastMm: 1200 }), { riseMm: 14 * FT }).problems).toMatchObject([{ why: "short" }]);
});

it("touches a wall that goes on up with its own top, and nothing is said of an edge", () => {
  const { footMm, ...rest } = leanAgainst(long(10, { tiltDeg: 60 }), { riseMm: null });
  expect(footMm).toBeCloseTo(5 * FT, 6);
  expect(rest).toEqual({ tiltDeg: 60, pastMm: null, problems: [] });
});

it("is read off a part's type, and nothing else is", () => {
  expect(leanOf({ behaviors: [{ kind: "lean", lengthMm: 4000, newer: 1 }] })).toMatchObject({ lengthMm: 4000 });
  expect([leanOf({}), leanOf({ behaviors: [{ kind: "lean", lengthMm: -1 }] }), leanOf({ behaviors: [{ kind: "load" }] })]).toEqual([null, null, null]);
});
