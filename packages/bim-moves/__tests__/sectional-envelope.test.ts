/**
 * @jest-environment node
 * @mutinybim-bare-kernel
 */
// SPDX-License-Identifier: Apache-2.0
import { sectionalEnvelope } from "../src/geometry/sectional-envelope";
import { solveGraph } from "../src/geometry/joint-graph";
import { readGraph } from "../src/geometry/joint-graph-witness";
import { sectionalGraphRequest, sectionalPhases } from "../src/geometry/sectional-motion";

const spec = { openingWidthMm: 3000, openingHeightMm: 2400, highLiftMm: 457,
  trackRadiusMm: 381, horizontalRunMm: 2400, sections: 6, panelGapMm: 8,
  trackLineYMm: 137.5, rollerToPanelFaceMm: 25, panelThicknessMm: 51 };

it("covers every top-roller interval from closed to open including both ends of all 13 joins", () => {
  const phases = sectionalPhases(spec);
  expect(phases).toHaveLength(14);
  let end = 0;
  for (const phase of phases) {
    expect(phase.travel[0]).toBe(end);
    expect(phase.travel[1]).toBeGreaterThan(end);
    end = phase.travel[1];
  }
  expect(end).toBe(1);
});

it("retains the open endpoint when a floating-point roller transition nearly coincides with it", () => {
  const phases = sectionalPhases({ ...spec, openingHeightMm: 3276, horizontalRunMm: 3276,
    trackRadiusMm: 254, sections: 2 });
  expect(phases[0]?.travel[0]).toBe(0);
  expect(phases.at(-1)?.travel[1]).toBe(1);
  expect(phases.every(({ travel: [lo, hi] }) => hi > lo)).toBe(true);
});

it("uses the outer face, same-level datum, and strict height margin", () => {
  expect(sectionalEnvelope(spec, 3600, 400, 60, 26)).toEqual({
    continuous: true, panelTopBoundMm: 3314, ductBottomMm: 3314, verticalGapLowerBoundMm: 0 });
  expect(sectionalEnvelope(spec, 3600, 401, 60, 26)?.verticalGapLowerBoundMm).toBe(-0.5);
  expect(sectionalEnvelope(spec, 3600, 399, 60, 26)?.verticalGapLowerBoundMm).toBe(0.5);
});

it("bounds fractional duct heights outwards and never rounds an overlap to clearance", () => {
  const gap = (height: number) => sectionalEnvelope(spec, 3600, height, 0, 0)?.verticalGapLowerBoundMm;
  expect(gap(304.8)).toBeCloseTo(133.6, 5);
  expect(gap(304.8)).toBeLessThanOrEqual(133.6);
  expect(gap(572.00000001)).toBeLessThan(0);
  expect(gap(571.99999999)).toBe(0);
  expect(gap(571.99)).toBeGreaterThan(0);
  for (const invalid of [NaN, Infinity, 0, -1, 100_000_001]) expect(gap(invalid)).toBeUndefined();
});

it("bounds fractional track and host dimensions outwards through a hypothetical lift", () => {
  // The script kit converts a 12 inch track radius to 304.79999999999995 mm.
  const imperial = { ...spec, trackRadiusMm: 12 * 0.0254 * 1000, openingHeightMm: 2438.4,
    horizontalRunMm: 2438.4, highLiftMm: 457.2, openingWidthMm: 3657.6 };
  const top = 2438.4 + 457.2 + 304.8 + 25 + 51;
  const center = top + 50.8 + 12.7 + 304.8 / 2 - 101.6;
  const check = (rise: number) => sectionalEnvelope(imperial, center, 304.8, 50.8, 12.7, rise);
  const clear = check(102.6);
  expect(clear?.panelTopBoundMm).toBeGreaterThanOrEqual(top);
  expect(clear?.ductBottomMm).toBeLessThanOrEqual(top + 1);
  expect(clear?.verticalGapLowerBoundMm).toBeGreaterThan(0.99999);
  expect(clear?.verticalGapLowerBoundMm).toBeLessThanOrEqual(1);
  expect(check(101.6)?.verticalGapLowerBoundMm).toBeLessThanOrEqual(0);
  expect(check(101.59999)?.verticalGapLowerBoundMm).toBeLessThan(0);
  expect(sectionalEnvelope(spec, 3600.01, 400, 0, 0)?.verticalGapLowerBoundMm).toBeCloseTo(86.01, 5);
});

it("rounds each source before adding the proposed rise, even when their sum rounds up", () => {
  const center = 3599.75, rise = 0.24999999999999;
  expect(center + rise).toBe(3600);
  const result = sectionalEnvelope(spec, center, 400, 60, 26, rise);
  expect(result?.ductBottomMm).toBeLessThan(3314);
  expect(result?.verticalGapLowerBoundMm).toBeLessThan(0);
});

it("withholds proof if the return cannot fit the chain or the inputs escape the exact domain", () => {
  for (const edit of [{ horizontalRunMm: 2399 }, { sections: 0 }, { trackRadiusMm: 0 },
    { panelThicknessMm: Infinity }, { panelGapMm: 400 }, { highLiftMm: -1 }, { sections: 1.5 },
    { openingWidthMm: 0 }, { trackLineYMm: Infinity }, { openingWidthMm: NaN }])
    expect(sectionalEnvelope({ ...spec, ...edit }, 3600, 400, 0, 0)).toBeNull();
  for (const rise of [-1, Infinity, NaN, 99_996_401]) {
    expect(sectionalEnvelope(spec, 3600, 400, 0, 0, rise)).toBeNull();
  }
});

it("catches a duct between two clear poses on the same six-panel lift", () => {
  // Separate from A-109. A 200 × 200 mm duct centred 300 mm in and 3000 mm
  // up stops 70 mm short of each jamb track. Only the moving door reaches it.
  const phases = sectionalPhases(spec);
  const check = (travel: number) => {
    const phase = phases.find(p => p.travel[0] <= travel && travel <= p.travel[1]);
    if (!phase) throw Error("Missing phase");
    const [start, end] = phase.travel;
    const [lo, hi] = phase.sTop;
    const s = lo + (hi - lo) * (travel - start) / (end - start);
    const request = sectionalGraphRequest(spec, phase, {
      range: [s, s],
      obstacles: [{ id: "duct", frame: -1, shape: { kind: "box", center: [0, 0.3, 3], half: [1.43, 0.1, 0.1] } }],
    });
    expect(request.graph.pairs).toHaveLength(spec.sections);
    const replay = readGraph(JSON.parse(JSON.stringify(solveGraph(request))), request);
    if (replay.status !== "ok") throw Error(replay.reason);
    expect(replay.unpaired).toEqual([]);
    return replay.summary;
  };
  expect(check(0).verdict).toBe("clear");
  expect(check(0.25)).toMatchObject({ verdict: "blocked", failure: "S6 panel / duct" });
  expect(check(1).verdict).toBe("clear");
});

it("does not extend the vertical track into the bend for a subrange", () => {
  const [vertical, bend] = sectionalPhases(spec);
  if (!vertical || !bend) throw Error("Missing transition");
  const beyond = vertical.sTop[1] + 0.0002;
  const range = [beyond, beyond] as const;
  expect(() => sectionalGraphRequest(spec, vertical, { range })).toThrow(/inside the selected phase/);
  expect(() => sectionalGraphRequest(spec, bend, { range })).not.toThrow();
  expect(() => sectionalGraphRequest(spec, bend, { range: vertical.sTop })).toThrow(/inside the selected phase/);
});
