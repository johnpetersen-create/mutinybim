/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { buildStageStorageTable, evaluateOutletDischargeCfs, totalOutletDischargeCfs } from "../src/detention";

/** Independent quadrature of the chord width, y = h*t² removes the end singularity. */
function area(d: number, h: number): number {
  if (h <= 0) return 0;
  if (h >= d) return Math.PI * (d / 2) ** 2;
  if (h > d / 2) return Math.PI * (d / 2) ** 2 - area(d, d - h);
  const n = 512;
  let integral = 0;
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    integral += (i === 0 || i === n ? 1 : i % 2 === 0 ? 2 : 4) * t * t * Math.sqrt(1 - h / d * t * t);
  }
  return 4 * h * Math.sqrt(d * h) * integral / (3 * n);
}

test.each([0.001, 0.01, 0.1, 1, 2, 20, 1000])("circular free discharge agrees with positive chord integral across %s ft diameter", diameterFt => {
  const outlet = { kind: "orifice_circular", diameterFt, invertFt: 0, cd: 1 } as const;
  const full = evaluateOutletDischargeCfs(outlet, diameterFt);
  const fractions = [0, ...Array.from({ length: 65 }, (_, i) => 10 ** (-18 + i * 17 / 64)),
    ...Array.from({ length: 100 }, (_, i) => 0.1 + i * 0.009),
    ...Array.from({ length: 16 }, (_, i) => 1 - 10 ** (-i - 2)), 1].sort((a, b) => a - b);
  let previous = 0;
  for (const fraction of fractions) {
    const h = diameterFt * fraction;
    const actual = evaluateOutletDischargeCfs(outlet, h);
    const expected = area(diameterFt, h) / (Math.PI * (diameterFt / 2) ** 2) * Math.sqrt(fraction) * full;
    expect(actual).toBeGreaterThanOrEqual(previous - 1e-15);
    expect(actual).toBeGreaterThanOrEqual(0);
    expect(totalOutletDischargeCfs([outlet], h)).toBe(actual);
    if (expected === 0) expect(actual).toBe(0);
    else expect(Math.abs(actual - expected) / expected).toBeLessThan(3e-10);
    previous = actual;
  }
});

test.each([0, 1e-15, 0.4])("translated native chamber table with void ratio %s is nonnegative and monotone", stoneVoidRatio => {
  const model = { kind: "underground_chambers", diameterFt: 1, count: 1, lengthFt: 100, stoneVoidRatio } as const;
  const baseline = buildStageStorageTable({ ...model, invertFt: 0 });
  const translated = buildStageStorageTable({ ...model, invertFt: 0.15 });
  expect(translated).toHaveLength(baseline.length);
  for (const table of [baseline, translated]) {
    let previous = 0;
    for (const row of table) {
      expect(row.storageFt3).toBeGreaterThanOrEqual(0);
      expect(row.storageFt3).toBeGreaterThanOrEqual(previous);
      previous = row.storageFt3;
    }
  }
  for (const [i, row] of baseline.entries()) {
    const shifted = translated[i];
    if (!shifted) throw new Error("Missing corresponding stage-storage row");
    expect(shifted.stageFt - 0.15).toBeCloseTo(row.stageFt, 12);
    expect(shifted.storageFt3).toBeCloseTo(row.storageFt3, 10);
  }
});
