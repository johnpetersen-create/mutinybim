// SPDX-License-Identifier: Apache-2.0
import { parseAnnualEnergyResults } from "../src/epjson/annual-and-scenarios";

describe("annual facility meter dimensions", () => {
  it.each(["W", "kW", "MW"])("excludes %s from energy while retaining the gas meter", (unit) => {
    const meterCsv = [
      `Date/Time,Electricity:Facility [${unit}](Monthly),NaturalGas:Facility [kWh](Monthly)`,
      "January,1200,25",
    ].join("\n");
    for (const input of [meterCsv, { meterCsv }]) {
      const report = parseAnnualEnergyResults(input, 100);
      expect(report.totalSiteKwh).toBe(25);
      expect(report.monthlyKwh[0]).toBe(25);
      expect(report.endUses.electricityTotalKwh).toBe(0);
      expect(report.endUses.fuelTotalKwh).toBe(25);
      expect(report.warnings.join(" ")).toContain(`Electricity:Facility [${unit}]`);
    }
  });

  it("selects a later energy column for the same meter, retaining its units", () => {
    const meterCsv = "Date/Time,Electricity:Facility [kW](Monthly),Electricity:Facility [J](Monthly)\nJanuary,100,7200000";
    const report = parseAnnualEnergyResults({ meterCsv }, 100);
    expect(report.totalSiteKwh).toBe(2);
    expect(report.endUses.electricityTotalKwh).toBe(2);
  });

  it("keeps the reported month profile when the only meter is power", () => {
    const meterCsv = "Date/Time,Electricity:Facility [W](Monthly)\nJanuary,1200";
    const monthlyKwh = [35, 65, ...Array<number>(10).fill(0)];
    const report = parseAnnualEnergyResults({ summaryJson: { monthlyKwh }, meterCsv }, 100);
    expect(report.monthlyKwh).toEqual(monthlyKwh);
    expect(report.totalSiteKwh).toBe(100);
  });
});
