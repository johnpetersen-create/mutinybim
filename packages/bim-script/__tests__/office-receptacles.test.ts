// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { electrical, units } from "../src/index";

describe("office building receptacles before demand, NEC 2020 220.14(I) and (K)", () => {
  const area = units.of("area", 1000, "ft2");
  it("keeps the area floor separate from lighting when four duplex yokes give only 720 VA", () => {
    const result = electrical.officeReceptacleMinimum2020(area, 4);
    expect(result).toMatchObject({ yokes: 4, vaPerYoke: 180, yokeVa: 720, vaPerFt2: 1, verified: false });
    expect(result.areaVa).toBeCloseTo(1000);
    expect(result.minimumVa).toBeCloseTo(1000);
    expect(result.areaCitation).toContain("NEC 2020 220.14(K)");
    expect(result.yokeCitation).toContain("NEC 2020 220.14(I)");
  });

  it("counts the higher yoke load once, without applying feeder demand above 10 kVA", () => {
    const result = electrical.officeReceptacleMinimum2020(units.of("area", 92.90304, "m2"), 80);
    expect(result.areaFt2).toBeCloseTo(1000);
    expect(result.areaVa).toBeCloseTo(1000);
    expect(result.minimumVa).toBe(14400);
  });

  it("counts a tie once and accepts an explicit zero count", () => {
    expect(electrical.officeReceptacleMinimum2020(units.of("area", 900, "ft2"), 5).minimumVa).toBeCloseTo(900);
    expect(electrical.officeReceptacleMinimum2020(area, 0).minimumVa).toBeCloseTo(1000);
  });

  it("refuses missing or invalid area and invalid counts", () => {
    expect(() => electrical.officeReceptacleMinimum2020(units.ft(1000), 4)).toThrow(/area/i);
    expect(() => electrical.officeReceptacleMinimum2020(units.of("area", 0, "ft2"), 4)).toThrow(/area/i);
    for (const count of [-1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER]) {
      expect(() => electrical.officeReceptacleMinimum2020(area, count)).toThrow(/yoke/i);
    }
  });
});
