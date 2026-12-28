// SPDX-License-Identifier: Apache-2.0
import { parseAnnualEnergyResults } from "../src/epjson/annual-and-scenarios";

describe("annual report source with CSV and a worker summary", () => {
  const meterCsv = "Date/Time,Electricity:Facility [kWh](Monthly)\nJanuary,1000";

  it("credits meter CSV when the summary has no fields", () => {
    const report = parseAnnualEnergyResults({ summaryJson: {}, meterCsv }, 100);
    expect(report.totalSiteKwh).toBe(1000);
    expect(report.source).toBe("energyplus_csv");
  });

  it.each([
    { spaces: [{ name: "Example" }] },
    { HVACSizingSummary: {} },
    { monthlyKwh: [] },
    { endUses: {} },
    { totalSiteKwh: "N/A" },
    { totalSiteKwh: null, totalSiteEnergyGJ: 7.2 },
    { totalSiteEnergyGJ: null, totalSiteKbtu: 6824 },
  ])("credits CSV when the worker has no annual readings (%j)", (summaryJson) => {
    const report = parseAnnualEnergyResults({ summaryJson, meterCsv }, 100);
    expect(report.totalSiteKwh).toBe(1000);
    expect(report.source).toBe("energyplus_csv");
  });

  it.each([
    { unmetHeatingHours: 0 },
    { monthlyKwh: [0] },
    { endUses: { fans: "0" } },
  ])("keeps JSON as a source for a measured zero (%j)", (summaryJson) => {
    expect(parseAnnualEnergyResults({ summaryJson, meterCsv }, 100).source).toBe("energyplus_json");
  });

  describe.each([
    ["unmetHeatingHours", "timeSetpointNotMetHeatingHours"],
    ["unmetCoolingHours", "timeSetpointNotMetCoolingHours"],
    ["peakDemandKw", "peakElectricDemandKw"],
  ] as const)("%s and its alternate field", (primary, alternate) => {
    it("leaves the CSV label when neither reading is usable", () => {
      const tabularCsv = "Site and Source Energy\n,Total Site Energy,3.6";
      for (const csv of [{ meterCsv }, { tabularCsv }]) {
        for (const summaryJson of [{ [primary]: -1 }, { [primary]: "N/A", [alternate]: "-1" }]) {
          const report = parseAnnualEnergyResults({ summaryJson, ...csv }, 100);
          expect(report.totalSiteKwh).toBe(1000);
          expect(report.source).toBe("energyplus_csv");
        }
      }
    });

    it.each([0, "7"])("credits a valid alternate reading of %j after a blank field", (value) => {
      const summaryJson = { [primary]: " ", [alternate]: value };
      expect(parseAnnualEnergyResults({ summaryJson, meterCsv }, 100).source).toBe("energyplus_json");
    });
  });

  it("credits tabular CSV when the summary is not an object", () => {
    const tabularCsv = "Site and Source Energy\n,Total Site Energy,3.6";
    const report = parseAnnualEnergyResults({ summaryJson: [], tabularCsv }, 100);
    expect(report.totalSiteKwh).toBe(1000);
    expect(report.source).toBe("energyplus_csv");
  });

  it("keeps the structured source when a summary supplies the site total", () => {
    const report = parseAnnualEnergyResults({ summaryJson: { totalSiteKwh: 2000 }, meterCsv }, 100);
    expect(report.totalSiteKwh).toBe(2000);
    expect(report.source).toBe("energyplus_json");
  });
});
