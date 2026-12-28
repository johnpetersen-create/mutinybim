// SPDX-License-Identifier: Apache-2.0

import { parseAnnualEnergyResults } from "../src";

describe("gaps in the annual energy profile", () => {
  it("leaves negative summary consumption missing unless another reading covers that month", () => {
    const summaryJson = { monthlyKwh: [100, -100, ...Array(10).fill(100)] };
    const partial = parseAnnualEnergyResults({ summaryJson }, 100);
    expect(partial.totalSiteKwh).toBe(1100);
    expect(partial.monthlyKwh[1]).toBe(0);
    expect(partial.missingMonths).toEqual([2]);
    expect(partial.incompleteYear).toBe(true);

    const tabularCsv = "Monthly Electricity\n,Month,Electricity [kWh]\n,February,100";
    const full = parseAnnualEnergyResults({ summaryJson, tabularCsv }, 100);
    expect(full.totalSiteKwh).toBe(1200);
    expect(full.monthlyKwh[1]).toBe(100);
    expect(full.missingMonths).toEqual([]);
    expect(full.incompleteYear).toBeUndefined();
  });

  it("credits the table for an invalid summary month but preserves a measured zero", () => {
    const tabularCsv = "Monthly Electricity\n,Month,Electricity [kWh]\n,January,100";
    const parse = (value: string) => parseAnnualEnergyResults({ summaryJson: { monthlyKwh: [value] }, tabularCsv }, 100);
    expect(parse("-1")).toMatchObject({ source: "energyplus_csv", totalSiteKwh: 100 });
    expect(parse("0")).toMatchObject({ source: "energyplus_json", totalSiteKwh: 0 });
  });

  it("distinguishes a blank February from a measured zero in March even with an annual total", () => {
    const monthlyKwh = [100, null, 0, ...Array(9).fill(100)];
    const report = parseAnnualEnergyResults({ summaryJson: { totalSiteKwh: 1000, monthlyKwh } }, 100);

    expect(report.monthlyKwh.slice(0, 3)).toEqual([100, 0, 0]);
    expect(report.missingMonths).toEqual([2]);
    expect(report.totalSiteKwh).toBe(1000);
    expect(report.incompleteYear).toBeUndefined();
  });

  it("uses zero readings from the table and meter before identifying gaps", () => {
    const summaryJson = { monthlyKwh: [0, null, null, ...Array(8).fill(10)] };
    const tabularCsv = "Monthly Electricity\n,Month,Electricity [kWh]\n,February,0";
    const meterCsv = "Date/Time,Electricity:Facility [kWh](Monthly)\nMarch,0";
    const report = parseAnnualEnergyResults({ summaryJson, tabularCsv, meterCsv }, 100);
    expect(report.missingMonths).toEqual([12]);
    expect(report.incompleteYear).toBe(true);

    const full = parseAnnualEnergyResults({ summaryJson, tabularCsv, meterCsv: meterCsv + "\nDecember,0" }, 100);
    expect(full.missingMonths).toEqual([]);
  });

  it("keeps usable monthly values separate from full fuel coverage", () => {
    const rows = [
      "Date/Time,Electricity:Facility [kWh](Monthly),NaturalGas:Facility [kWh](Monthly)",
      "January,10,1",
      "February,0,",
      "March,,0",
    ];
    const short = parseAnnualEnergyResults({ meterCsv: rows.join("\n") }, 100);
    expect(short.monthlyKwh.slice(0, 3)).toEqual([11, 0, 0]);
    expect(short.missingMonths).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    expect(short.incompleteYear).toBe(true);

    const rest = "April May June July August September October November December".split(" ");
    const meterCsv = [...rows, ...rest.map((month) => `${month},10,1`)].join("\n");
    const year = parseAnnualEnergyResults({ meterCsv }, 100);
    expect(year.monthlyKwh.slice(0, 3)).toEqual([11, 0, 0]);
    expect(year.missingMonths).toEqual([]);
    expect(year.incompleteYear).toBe(true);
  });

  it("keeps the even estimate separate from reported monthly readings", () => {
    const report = parseAnnualEnergyResults({ summaryJson: { totalSiteKwh: 1200 } }, 100);
    expect(report.monthlyKwh).toEqual(Array(12).fill(100));
    expect(report.missingMonths).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  });
});
