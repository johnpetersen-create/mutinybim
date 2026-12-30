// SPDX-License-Identifier: Apache-2.0
import { checkCfdMeshes, type CheckCfdMeshesSpec } from "../src/airflow/cfd-mesh-check";
const a = { caseId: "A", runId: "a", cells: 100, inletKgS: 2, outletKgS: 2, residuals: { p: 0.001 }, speedMps: { x: 0.25 } };
const b = { ...a, runId: "b", cells: 800 };
const limits: CheckCfdMeshesSpec["limits"] = { residual: 0.01, relativeImbalance: 0.05, speedDeltaMps: 0.05 };
it("distinguishes a stable pair from three separate failures", () => {
  expect(checkCfdMeshes({ limits, runs: [a,b] }).passed).toBe(true);
  const result = checkCfdMeshes({ limits, runs: [a, { ...b, outletKgS: 1.6, residuals: { p: 0.5 }, speedMps: { x: 0.45 } }] });
  expect(result.failures).toHaveLength(3);
  expect(result.runs[1]?.relativeImbalance).toBeCloseTo(0.2);
  expect(result.changes[0]?.maxDeltaMps).toBeCloseTo(0.2);
  expect(() => checkCfdMeshes({ limits, runs: [a,{ ...b, speedMps: { y: 1 } }] })).toThrow();
});

it("does not pass a mesh study with a missing run", () => {
  const runs = [a, b];
  runs.length = 3;
  expect(() => checkCfdMeshes({ limits, runs })).toThrow(/meshes/);
  expect(() => checkCfdMeshes({ limits, runs: [a, { ...b, cells: a.cells }] })).toThrow(/increasing/);
});

it("includes the stated imbalance boundary without rounding a worse result down", () => {
  const screen = (outletKgS: number, relativeImbalance = 0.01) => checkCfdMeshes({
    limits: { ...limits, relativeImbalance },
    runs: [a, { ...b, inletKgS: 1, outletKgS }],
  });
  for (const outlet of [0.99, 1.01]) {
    const result = screen(outlet);
    expect(result.passed).toBe(true);
    expect(result.runs[1]?.relativeImbalance).toBe(0.01);
  }
  expect(screen(0.9899999999999999).passed).toBe(false);
  expect(screen(1.0100000000000002).passed).toBe(false);
  expect(screen(1 - Number.EPSILON, 0).passed).toBe(false);
});

it("refuses an unrepresentable mass imbalance before reporting a result", () => {
  expect(() => checkCfdMeshes({ limits, runs: [a, { ...b, inletKgS: Number.MIN_VALUE }] })).toThrow(/imbalance/);
});

it("reports consecutive refinements even when a coarse probe recovers", () => {
  const fine = { ...b, runId: "c", cells: 6400 };
  const result = checkCfdMeshes({ limits, runs: [a, { ...b, speedMps: { x: 0.5 } }, fine] });
  expect(result.passed).toBe(false);
  expect(result.changes).toEqual([
    { from: "a", to: "b", worstProbe: "x", maxDeltaMps: 0.25 },
    { from: "b", to: "c", worstProbe: "x", maxDeltaMps: 0.25 },
  ]);
});
