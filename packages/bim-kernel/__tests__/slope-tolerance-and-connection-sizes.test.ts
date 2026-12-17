/**
 * @jest-environment node
 *
 * Two shared readings the sizing callers rest on (#1113, #1114):
 *  - a drawn slope against a required one, within the tolerance stored run
 *    points allow (they are kept to 0.001 mm), and the by-slope table column
 *    it reads;
 *  - a written connection size as a number, and the size several connections
 *    taken together (a load template's items) keep: the largest of each kind.
 */
import { connectionSizeIn, largestConnectionSizes, slopeColumn, slopeInPerFt, slopeMeets, slopeAssessment } from "../src/index";

const COLUMNS = [0.0625, 0.125, 0.25, 0.5];

describe("slope reading", () => {
  it("a run stored to 0.001 mm at 1/8 in/ft reads a hair under and still meets 1/8", () => {
    // 11.3 ft of plan at 1/8 in/ft falls 35.8775 mm; stored, the fall is 35.877 mm.
    const run = { start: { x: 701.04, y: 1524, z: -914.4 }, end: { x: -2743.2, y: 1524, z: -950.277 } };
    const stored = slopeInPerFt(run);
    expect(stored).toBeLessThan(0.125);
    expect(slopeAssessment(run, 0.125)).toBe("rounded");
    expect(slopeMeets(run, 0.125)).toBe(true);
    expect(slopeColumn(COLUMNS, run)).toBe(1);
    expect(slopeMeets(stored, 0.125)).toBe(false);
    expect(slopeColumn(COLUMNS, stored)).toBe(0);
  });

  it("accounts only for cancellation in an unrounded computed fall (#1116)", () => {
    const start = { x: 0, y: 0, z: 1000 };
    const end = { x: 140, y: 0, z: start.z - 140 / 48 };
    expect(start.z - end.z).toBeLessThan(140 / 48);
    expect(slopeAssessment({ start, end }, 0.25)).toBe("meets");
    expect(slopeColumn(COLUMNS, { start: end, end: start })).toBe(2);
    expect(slopeAssessment({ start, end: { ...end, z: end.z + 1e-10 } }, 0.25)).toBe("below");
    expect(slopeColumn(COLUMNS, { start, end: { ...end, z: start.z - 140 * 0.249 / 12 } })).toBe(1);
    expect(slopeMeets(0.25 - Number.EPSILON, 0.25)).toBe(false);
  });

  it.each([11, 100])("a drawn 0.249 in/ft over %i ft cannot use the quarter-inch column", (ft) => {
    const run = { start: { x: 0, y: 0, z: 0 }, end: { x: ft * 304.8, y: 0, z: -Math.round(0.249 * ft * 25.4 * 1000) / 1000 } };
    expect(slopeAssessment(run, 0.25)).toBe("below");
    expect(slopeColumn(COLUMNS, run)).toBe(1);
    expect(slopeColumn(COLUMNS, { start: run.end, end: run.start })).toBe(1);
  });

  it("uses plan length and reports a two-endpoint ambiguity without increasing capacity", () => {
    const run = { start: { x: 0, y: 0, z: 0 }, end: { x: 2011.68, y: 2682.24, z: -69.849 } };
    expect(slopeAssessment(run, 0.25)).toBe("ambiguous");
    expect(slopeColumn(COLUMNS, run)).toBe(1);
    expect(slopeAssessment({ ...run, end: { ...run.end, z: -69.85 } }, 0.25)).toBe("meets");
    expect(slopeMeets({ ...run, end: { ...run.end, z: -69.8499 } }, 0.25)).toBe(false);
    expect(slopeMeets({ ...run, end: { ...run.end, z: 0 } }, 0.25)).toBe(false);
  });

  it("the nominal slopes read their own columns", () => {
    expect(COLUMNS.map((s) => slopeColumn(COLUMNS, s))).toEqual([0, 1, 2, 3]);
    expect(slopeColumn(COLUMNS, 0.249998)).toBe(1);
    expect(slopeColumn(COLUMNS, 0.3)).toBe(2);
  });

  it("control: a pipe really flatter than the slope does not meet it", () => {
    expect(slopeMeets(0.12, 0.125)).toBe(false);
    expect(slopeColumn(COLUMNS, 0.12)).toBe(0);
    expect(slopeMeets(0.125 - Number.EPSILON, 0.125)).toBe(false);
    expect(slopeColumn(COLUMNS, 0.05)).toBe(-1);
    expect(slopeColumn(COLUMNS, 0)).toBe(-1);
  });
});

describe("connection sizes", () => {
  it("reads the sizes a fixture schedule writes", () => {
    expect(['3"', '1-1/2"', "1 1/2 in", "3/4", '1-1/4"', "2.5", "4 in.", "2"].map(connectionSizeIn)).toEqual([3, 1.5, 1.5, 0.75, 1.25, 2.5, 4, 2]);
  });

  it("answers null for text that isn't a size in inches", () => {
    expect([undefined, null, "", "DN50", "see spec", "0", '1/0"'].map(connectionSizeIn)).toEqual([null, null, null, null, null, null, null]);
  });

  it("an invalid mixed fraction cannot set the waste connection minimum", () => {
    expect(['4-1/0"', "3 1/00", "2--1/2"].map(connectionSizeIn)).toEqual([null, null, null]);
    expect(largestConnectionSizes({ w: '4-1/0"' }, { w: '2"' })).toEqual({ w: '2"' });
  });

  it("several connections together keep the largest of each kind; sizes never add", () => {
    expect(largestConnectionSizes({ w: '3"', cw: '1/2"' }, { w: '1-1/4"', cw: '3/4"', hw: '1/2"' })).toEqual({ w: '3"', cw: '3/4"', hw: '1/2"' });
    expect(largestConnectionSizes(undefined, { w: '2"' })).toEqual({ w: '2"' });
    expect(largestConnectionSizes({ w: "DN80" }, { w: '2"' })).toEqual({ w: '2"' });
    expect(largestConnectionSizes({ w: '2"' }, undefined)).toEqual({ w: '2"' });
  });
});
