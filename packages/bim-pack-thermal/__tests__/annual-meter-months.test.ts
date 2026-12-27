// SPDX-License-Identifier: Apache-2.0

import { parseAnnualEnergyResults } from "../src";

const monthlyKwh = [90, 60, 50, 40, 30, 20, 10, 20, 30, 40, 50, 60];

describe("monthly facility energy in an annual report", () => {
  it("keeps months absent from a partial meter file and counts a measured zero", () => {
    const meterCsv = [
      "Date/Time,Electricity:Facility [J](Monthly),NaturalGas:Facility [J](Monthly)",
      "January,36000000,18000000",
      "February,0,0",
      "March,,",
      "April,not available,3600000",
    ].join("\n");
    const report = parseAnnualEnergyResults({ summaryJson: { monthlyKwh }, meterCsv }, 100);
    // January has 10 kWh of electricity and 5 kWh of gas. March and April lack complete readings.
    expect(report.monthlyKwh).toEqual([15, 0, ...monthlyKwh.slice(2)]);
    expect(report.totalSiteKwh).toBe(365);
  });

  it("keeps the tabular profile when only an end-use meter is supplied", () => {
    const tabularCsv = "Monthly Electricity\n,Month,Electricity [kWh]\n,January,90\n,February,60";
    const meterCsv = "Date/Time,Fans:Electricity [J](Monthly)\nJanuary,3600000";
    const report = parseAnnualEnergyResults({ tabularCsv, meterCsv }, 100);
    expect(report.monthlyKwh.slice(0, 2)).toEqual([90, 60]);
    expect(report.totalSiteKwh).toBe(150);
  });

  it("does not distribute an annual total over an explicitly zero meter reading", () => {
    const meterCsv = "Date/Time,Electricity:Facility [kWh](Monthly)\nJanuary,0";
    const report = parseAnnualEnergyResults({ summaryJson: { totalSiteKwh: 1200 }, meterCsv }, 100);
    expect(report.monthlyKwh[0]).toBe(0);
    expect(report.totalSiteKwh).toBe(1200);
    expect(report.warnings.join(" ")).toMatch(/missing|incomplete/i);
  });

  it("keeps an annual end-use total when only one month of facility data is available", () => {
    const meterCsv = "Date/Time,Electricity:Facility [kWh](Monthly)\nJanuary,45";
    const report = parseAnnualEnergyResults({ summaryJson: { endUses: { lightingKwh: 600 } }, meterCsv }, 100);
    expect(report.monthlyKwh[0]).toBe(45);
    expect(report.totalSiteKwh).toBe(600);
  });

  it("labels the flat estimate when only an annual total is available", () => {
    const report = parseAnnualEnergyResults({ totalSiteKwh: 1200 }, 100);
    expect(report.monthlyKwh).toEqual(Array(12).fill(100));
    expect(report.warnings.join(" ")).toMatch(/estimated.*evenly/i);
  });
});
