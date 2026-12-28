// SPDX-License-Identifier: Apache-2.0

import { parseAnnualEnergyResults } from "../src";

const tabularCsv = [
  "Monthly Electricity",
  ",Month,Electricity [kWh]",
  ",January,20",
  ",February,60",
  ",March,15",
].join("\n");

describe("monthly energy from a summary and a tabular report", () => {
  it("fills missing months without adding the same month's energy twice", () => {
    const report = parseAnnualEnergyResults({ summaryJson: { monthlyKwh: [25, null] }, tabularCsv }, 100);
    expect(report.monthlyKwh.slice(0, 3)).toEqual([25, 60, 15]);
    expect(report.totalSiteKwh).toBe(100);
    expect(report.endUses.electricityTotalKwh).toBe(95);
    expect(report.estimatedAnnualEnergyCostUsd).toBe(14);
    expect(report.warnings.join(" ")).not.toMatch(/exceeds site energy/i);
  });

  it("keeps a measured zero and still accepts a facility meter for another month", () => {
    const meterCsv = "Date/Time,Electricity:Facility [kWh](Monthly)\nMarch,9";
    const report = parseAnnualEnergyResults({ summaryJson: { monthlyKwh: ["0", "n/a", 30] }, tabularCsv, meterCsv }, 100);
    expect(report.monthlyKwh.slice(0, 3)).toEqual([0, 60, 9]);
  });

  it("honors a zero even when it is the only summary reading", () => {
    const report = parseAnnualEnergyResults({ summaryJson: { monthlyKwh: [0] }, tabularCsv }, 100);
    expect(report.monthlyKwh.slice(0, 3)).toEqual([0, 60, 15]);
    expect(report.totalSiteKwh).toBe(75);
    expect(report.endUses.electricityTotalKwh).toBe(75);
    expect(report.estimatedAnnualEnergyCostUsd).toBe(10.5);
    expect(report.warnings.join(" ")).toMatch(/month 1 .*exceeds site energy/i);
  });

  it("checks each month even when a larger reading elsewhere hides the conflict", () => {
    const report = parseAnnualEnergyResults({ summaryJson: { monthlyKwh: [5, 100] }, tabularCsv }, 100);
    expect(report.totalSiteKwh).toBe(120);
    expect(report.endUses.electricityTotalKwh).toBe(75);
    expect(report.estimatedAnnualEnergyCostUsd).toBe(16.8);
    expect(report.warnings.join(" ")).toMatch(/month 1 .*exceeds site energy/i);
  });

  it.each([0, 25])("does not also price displaced electricity when January has only %i kWh of gas", (gas) => {
    const meterCsv = `Date/Time,NaturalGas:Facility [kWh](Monthly)\nJanuary,${gas}`;
    const report = parseAnnualEnergyResults({ tabularCsv, meterCsv }, 100);
    expect(report.totalSiteKwh).toBe(75 + gas);
    expect(report.endUses.electricityTotalKwh).toBe(75);
    expect(report.endUses.fuelTotalKwh).toBe(gas);
    expect(report.estimatedAnnualEnergyCostUsd).toBe(gas === 0 ? 10.5 : 11.52);
    expect(report.warnings.join(" ")).toMatch(/month 1 .*non-electric facility meters/i);
  });

  it("leaves a higher-priority electricity reading in charge of pricing", () => {
    const meterCsv = "Date/Time,Electricity:Facility [kWh](Monthly)\nJanuary,12";
    const report = parseAnnualEnergyResults({ summaryJson: { monthlyKwh: [0] }, tabularCsv, meterCsv }, 100);
    expect(report.totalSiteKwh).toBe(87);
    expect(report.endUses.electricityTotalKwh).toBe(12);
    expect(report.estimatedAnnualEnergyCostUsd).toBe(12.18);
    expect(report.warnings.join(" ")).not.toMatch(/exceeds site energy/i);
  });

  it.each([
    { monthlyKwh: [0] },
    { tabularCsv: "Monthly Electricity\n,Month,Electricity [kWh]\n,January,0" },
  ])("does not replace reported zero energy with an even split of the annual total", ({ monthlyKwh, tabularCsv }) => {
    const report = parseAnnualEnergyResults({ summaryJson: { totalSiteKwh: 1200, monthlyKwh }, tabularCsv }, 100);
    expect(report.monthlyKwh[0]).toBe(0);
    expect(report.totalSiteKwh).toBe(1200);
    expect(report.warnings.join(" ")).not.toMatch(/splitting the annual total/i);
  });

  it("still estimates a profile when the table gives only a peak and blank energy", () => {
    const peaks = "Monthly Electricity\n,Month,Electricity [kWh],Peak Demand [kW]\n,January,,7";
    const report = parseAnnualEnergyResults({ summaryJson: { totalSiteKwh: 1200, monthlyKwh: [""] }, tabularCsv: peaks }, 100);
    expect(report.monthlyKwh).toEqual(Array(12).fill(100));
    expect(report.warnings.join(" ")).toMatch(/splitting the annual total/i);
  });
});
