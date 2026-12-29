// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { balanceAirRing, type AirSpan } from "../src/plumbing/air-ring-balance";

const pipe = (from: string, to: string, length = 10, localK = 0): AirSpan => ({
  segment: from + to, index: 0, from, to, length, bore: 0.025, roughness: 0.000002, localK,
});
const parallel = [pipe("source", "out"), pipe("out", "source")];
const load = (mass: number) => new Map([["out", mass]]);

test("two identical paths each carry half the mass and agree with integrated laminar Poiseuille flow", () => {
  // 10 m paths, 25 mm bore. Darcy f = 64/Re gives delta(P²) = 256 mu L m RT/(pi D^4).
  const result = balanceAirRing(parallel, "source", load(0.0004), 800000, 273);
  if (!result.rows) throw new Error(result.refused);
  expect(result.rows[0]?.mass).toBeCloseTo(0.0002, 12);
  expect(result.rows[1]?.mass).toBeCloseTo(-0.0002, 12);
  const loss = 256 * 1.716e-5 * 10 * 0.0002 * 287.05 * 273 / (Math.PI * 0.025 ** 4);
  expect(result.pressures.get("out")).toBeCloseTo(Math.sqrt(800000 ** 2 - loss), 8);
  expect(Math.abs(result.closure)).toBeLessThan(1e-6);
});

test("asymmetric losses redistribute flow, reverse the feeder and conserve flow at a loaded tee", () => {
  const network = [pipe("feed", "source", 1), pipe("feed", "out", 10, 10), pipe("feed", "middle", 4),
    pipe("middle", "out", 6), pipe("middle", "drop", 2)];
  const r = balanceAirRing(network, "source", new Map([["out", 0.04], ["drop", 0.01]]), 800000, 298);
  if (!r.rows) throw new Error(r.refused);
  const flow = (i: number) => r.rows[i]?.mass ?? NaN;
  expect(flow(0)).toBeCloseTo(-0.05, 10);
  expect(flow(1) + flow(2)).toBeCloseTo(0.05, 10);
  expect(flow(1)).toBeLessThan(flow(2));
  expect(flow(3) + flow(1)).toBeCloseTo(0.04, 10);
  expect(flow(2) - flow(3)).toBeCloseTo(0.01, 10);
  // At 298 K, 0.05 kg/s, D = 25 mm and epsilon/D = 0.00008.
  expect(r.rows[0]?.reynolds).toBeCloseTo(138590.828, 2);
  expect(r.rows[0]?.friction).toBeCloseTo(0.017330599, 8);
  expect(Math.abs(r.closure)).toBeLessThan(0.01);
});

test("refuses open, disconnected and multiple rings, excessive pressure loss and excessive speed", () => {
  for (const bad of [parallel.slice(0, 1), [...parallel, pipe("a", "b")], [...parallel, ...parallel]])
    expect(balanceAirRing(bad, "source", load(0.003), 800000, 298).refused).toMatch(/ring/);
  expect(balanceAirRing(parallel, "source", load(5), 800000, 298).refused).toMatch(/20%/);
  expect(balanceAirRing(parallel.map(p => ({ ...p, length: 0.1 })), "source", load(0.5), 800000, 298).refused).toMatch(/Mach/);
});
