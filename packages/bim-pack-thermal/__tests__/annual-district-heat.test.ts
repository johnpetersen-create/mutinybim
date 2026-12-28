// SPDX-License-Identifier: Apache-2.0
import { parseAnnualEnergyResults } from "../src/epjson/annual-and-scenarios";

describe("district heat in annual EnergyPlus tables", () => {
  it.each(["District Heating Water", "DistrictHeatingWater"])("counts %s energy but excludes water volume and power", (name) => {
    const tabularCsv = [
      "End Uses",
      `,,Electricity [GJ],${name} [GJ],Water [m3]`,
      ",Interior Equipment,1.8,3.6,45",
      ",Total End Uses,1.8,3.6,45",
      "End Uses",
      `,,Electricity [W],${name} [W],Water [m3/s]`,
      ",Interior Equipment,0,250,0.3",
      ",Total End Uses,0,250,0.3",
    ].join("\n");
    const report = parseAnnualEnergyResults({ tabularCsv }, 100);
    expect(report.endUses.equipmentKwh).toBe(1500);
    expect(report.endUses.electricityTotalKwh).toBe(500);
    expect(report.totalSiteKwh).toBe(1500);
  });

  it.each(["District Heating Water", "DistrictHeatingWater"])("uses only energy units for %s in a monthly table", (name) => {
    const tabularCsv = [
      "End Use Energy Consumption",
      `,Month,${name} [MJ],Water [gal],${name} [W],${name} [m3/s]`,
      ",January,360,1000,250,0.3",
      ",February,180,500",
    ].join("\n");
    const report = parseAnnualEnergyResults({ tabularCsv }, 100);
    expect(report.monthlyKwh.slice(0, 2)).toEqual([100, 50]);
    expect(report.totalSiteKwh).toBe(150);
  });
});
