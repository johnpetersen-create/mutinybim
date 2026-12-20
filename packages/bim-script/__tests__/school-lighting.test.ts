/** @jest-environment node */
import { densityLoads } from "@permitzip/bim-calc";
import { BUILTIN_SPACE_USES, SPACE_USE_RATE_TARGETS } from "@permitzip/bim-library";
import { electrical, units } from "../src/index";

describe("NEC 2020 Table 220.12 school and university lighting", () => {
  const area = units.of("area", 1000, "ft2");

  it("pins the corrected classroom rate separately from occupant and ventilation loads", () => {
    const row = BUILTIN_SPACE_USES.find((r) => r.id === "classroom_9_plus")!;
    const result = densityLoads(row, SPACE_USE_RATE_TARGETS, { areaM2: area.value, occupants: 35 });
    expect(result.bag.va).toBeCloseTo(3000);
    expect(result.bag.cfm).toBeCloseTo(470);
    expect(row.revision).toBe(2);
  });

  it("reports the area minimum once, without adding connected load or another continuous multiplier", () => {
    const result = electrical.schoolLightingMinimum2020(area);
    expect(result.minimumVa).toBeCloseTo(3000);
    expect(result).toMatchObject({ vaPerFt2: 3, continuousIncluded: true, verified: false });
    expect(result.citation).toContain("NEC 2020 Table 220.12");
    expect(electrical.schoolLightingMinimum2020(units.of("area", 92.90304, "m2")).minimumVa).toBeCloseTo(3000);
  });

  it("refuses a length or missing floor area", () => {
    expect(() => electrical.schoolLightingMinimum2020(units.ft(10))).toThrow(/area/i);
    expect(() => electrical.schoolLightingMinimum2020(units.of("area", 0, "ft2"))).toThrow(/area/i);
  });
});
