// SPDX-License-Identifier: Apache-2.0
import { parseAnnualEnergyResults } from "../src/epjson/annual-and-scenarios";

describe("annual facility meters supplied as CSV text", () => {
  it.each([
    ["J", 3600000000],
    ["Joules", 3600000000],
    ["kWh", 1000],
    ["MJ", 3600],
    ["GJ", 3.6],
    ["MWh", 1],
    ["kBtu", 3412.142],
  ] as const)("uses the same conversion for %s with or without a wrapper", (unit, amount) => {
    const meterCsv = `Date/Time,Electricity:Facility [${unit}](Monthly)\nJanuary,${amount}`;
    const report = parseAnnualEnergyResults(meterCsv, 100);
    expect(report).toEqual(parseAnnualEnergyResults({ meterCsv }, 100));
    expect(report.monthlyKwh[0]).toBeCloseTo(1000, 0);
    expect(report.totalSiteKwh).toBeCloseTo(1000, 0);
  });

  it("recognizes a quoted meter header after a blank line", () => {
    const meterCsv = '\n"Date/Time","Electricity:Facility [GJ](Monthly)"\r\nJanuary,3.6';
    expect(parseAnnualEnergyResults(meterCsv, 100).totalSiteKwh).toBe(1000);
  });

  it("keeps a site energy table when a later row mentions Date/Time", () => {
    const tabularCsv = "Site and Source Energy\n,,Total Energy [GJ]\n,Total Site Energy,3.6\n,Date/Time,01/31 24:00:00";
    const report = parseAnnualEnergyResults(tabularCsv, 100);
    expect(report).toEqual(parseAnnualEnergyResults({ tabularCsv }, 100));
    expect(report.totalSiteKwh).toBe(1000);
  });
});
