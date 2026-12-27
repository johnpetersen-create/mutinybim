// SPDX-License-Identifier: Apache-2.0
import { parseAnnualEnergyResults } from "../src/epjson/annual-and-scenarios";

describe("annual facility peak electric demand", () => {
  it("does not turn monthly electricity or gas into a measured peak", () => {
    const months = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");
    for (const gas of [0, 6570]) {
      const meterCsv = [
        "Date/Time,Electricity:Facility [kWh](Monthly),NaturalGas:Facility [kWh](Monthly)",
        ...months.map((month) => `${month},730,${gas}`),
      ].join("\n");
      const report = parseAnnualEnergyResults({ meterCsv }, 100);
      expect(report.endUses.electricityTotalKwh).toBe(8760);
      expect(report.totalSiteKwh).toBe((730 + gas) * 12);
      expect(report.peakDemandKw).toBeNull();
      expect(report.warnings.join(" ")).toContain("peak electric demand");
    }
    expect(parseAnnualEnergyResults({ totalSiteKwh: 10000 }, 100).peakDemandKw).toBeNull();
  });

  it("preserves an explicit zero, including when a monthly table also reports demand", () => {
    const tabularCsv = "Monthly Electricity\n,Month,Peak Demand [kW]\n,January,10";
    const summaryJson = { peakDemandKw: 0, totalSiteKwh: 5000 };
    expect(parseAnnualEnergyResults({ summaryJson, tabularCsv }, 100).peakDemandKw).toBe(0);
    expect(parseAnnualEnergyResults({ peakElectricDemandKw: 42.5 }, 100).peakDemandKw).toBe(42.5);
  });

  it("takes the highest electric power across months, converting W and excluding other fuels and energy", () => {
    const tabularCsv = [
      "Energy Meters",
      ",Month,Electricity Peak Demand [W],Natural Gas Peak Demand [kW],Electricity Peak [kWh],Fans:Electricity Peak Demand [kW]",
      ",January,12500,95,600,80",
      ",February,16000,85,800,30",
      ",March,7000,200,500,14",
    ].join("\n");
    expect(parseAnnualEnergyResults({ tabularCsv }, 100).peakDemandKw).toBe(16);
    const power = "Monthly Electricity\n,Month,Peak Demand [kW]\n,January,18.75";
    expect(parseAnnualEnergyResults({ tabularCsv: power }, 100).peakDemandKw).toBe(18.75);
    const gas = "Monthly Natural Gas\n,Month,Peak Demand [kW]\n,January,99";
    expect(parseAnnualEnergyResults({ tabularCsv: gas }, 100).peakDemandKw).toBeNull();
  });

  it("excludes zone demand before deduplicating identical monthly facility headers", () => {
    const table = (scope: string, kW: number) => [
      "REPORT:,Monthly Electricity",
      `FOR:,${scope}`,
      ",Month,Peak Demand [kW]",
      `,January,${kW}`,
    ].join("\n");
    const zone = table("Zone A", 99);
    const facility = table("Entire Facility", 12);
    expect(parseAnnualEnergyResults(zone, 100).peakDemandKw).toBeNull();
    expect(parseAnnualEnergyResults([zone, facility].join("\n"), 100).peakDemandKw).toBe(12);
    expect(parseAnnualEnergyResults(facility, 100).peakDemandKw).toBe(12);
  });

  it("skips damaged peak values and accepts a valid tabular zero", () => {
    const tabularCsv = "Monthly Electricity\n,Month,Peak Demand [kW]\n,January,invalid\n,February,0";
    for (const peakDemandKw of ["", -1, "invalid", Number.POSITIVE_INFINITY]) {
      expect(parseAnnualEnergyResults({ peakDemandKw }, 100).peakDemandKw).toBeNull();
      expect(parseAnnualEnergyResults({ summaryJson: { peakDemandKw }, tabularCsv }, 100).peakDemandKw).toBe(0);
    }
  });

  it("reads the facility's coincident electric demand without adding watts to end-use energy", () => {
    const tabularCsv = [
      "REPORT:,Annual Building Utility Performance Summary",
      "FOR:,Entire Facility",
      "End Uses",
      ",,Electricity [kWh],Natural Gas [kWh]",
      ",Interior Equipment,8760,0",
      ",Total End Uses,8760,0",
      "REPORT:,Demand End Use Components Summary",
      "FOR:,Entire Facility",
      "End Uses",
      ",,Natural Gas [W],Electricity [W]",
      ",Time of Peak,01-JAN-00:30,01-JAN-00:30",
      ",Interior Equipment,0,650",
      ",Fans,0,350",
      ",Total End Uses,9000,1000",
    ].join("\n");
    const report = parseAnnualEnergyResults({ tabularCsv }, 100);
    expect(report.peakDemandKw).toBe(1);
    expect(report.endUses.equipmentKwh).toBe(8760);
    expect(report.endUses.fansKwh).toBe(0);
    expect(report.totalSiteKwh).toBe(8760);
    expect(parseAnnualEnergyResults({ summaryJson: { peakDemandKw: 0 }, tabularCsv }, 100).peakDemandKw).toBe(0);
  });

  it("requires a facility total in power units and keeps demand-only reports out of energy totals", () => {
    const csv = [
      "REPORT:,Demand End Use Components Summary",
      "FOR:,Entire Facility",
      "End Uses",
      ",,Electricity [kW],Natural Gas [kW]",
      ",Heating,10,90",
      ",Total End Uses,12.5,90",
    ].join("\n");
    expect(parseAnnualEnergyResults(csv, 100)).toMatchObject({ peakDemandKw: 12.5, totalSiteKwh: 0 });
    for (const invalid of [
      csv.slice(csv.indexOf("\nEnd Uses")),
      csv.replace("Demand End Use Components Summary", "Average Loads"),
      csv.replace("Entire Facility", "Zone A"),
      csv.replace("Electricity [kW]", "Electricity [kWh]"),
      csv.replace("Total End Uses", "Cooling"),
      csv.replace("12.5", "-1"),
      csv.replace("12.5", ""),
    ]) {
      expect(parseAnnualEnergyResults(invalid, 100)).toMatchObject({ peakDemandKw: null, totalSiteKwh: 0 });
    }
  });
});
