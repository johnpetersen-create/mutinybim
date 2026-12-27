// SPDX-License-Identifier: Apache-2.0
import { parseAnnualEnergyResults } from "../src/epjson/annual-and-scenarios";

describe("annual electricity and total site energy", () => {
  it("does not turn district heating into electricity when no electric meter exists", () => {
    const meterCsv = "Date/Time,DistrictHeatingWater:Facility [J](Monthly)\nJanuary,360000000";
    const report = parseAnnualEnergyResults({ meterCsv }, 100);
    expect(report.totalSiteKwh).toBe(100);
    expect(report.endUses.electricityTotalKwh).toBe(0);
    expect(report.warnings.join(" ")).toContain("electricity rate");
  });

  it("preserves a reported zero with district cooling and explains the estimated cost", () => {
    const meterCsv = "Date/Time,Electricity:Facility [kWh](Monthly),DistrictCooling:Facility [kWh](Monthly)\nJanuary,0,300";
    const report = parseAnnualEnergyResults({ meterCsv }, 100, { electricityRateUsdPerKwh: 0.12 });
    expect(report.totalSiteKwh).toBe(300);
    expect(report.endUses.electricityTotalKwh).toBe(0);
    expect(report.estimatedAnnualEnergyCostUsd).toBe(36);
    expect(report.warnings.join(" ")).toContain("electricity rate");
  });

  it("keeps a separate electric reading and leaves an all-electric estimate unchanged", () => {
    const mixed = "Date/Time,Electricity:Facility [kWh](Monthly),DistrictCooling:Facility [kWh](Monthly)\nJanuary,50,300";
    const report = parseAnnualEnergyResults({ meterCsv: mixed }, 100);
    expect(report.endUses.electricityTotalKwh).toBe(50);
    expect(report.totalSiteKwh).toBe(350);
    const electric = parseAnnualEnergyResults({ totalSiteKwh: 50, endUses: { electricityTotalKwh: 50 } }, 100);
    expect(electric.endUses.electricityTotalKwh).toBe(50);
    expect(electric.warnings.join(" ")).not.toContain("electricity rate");
  });

  it("keeps monthly facility electricity separate from district cooling", () => {
    const electric = "Monthly Electricity\n,Month,Electricity:Facility [kWh]\n,January,50";
    const cooling = "End Use Energy Consumption\n,Month,DistrictCooling:Facility [MJ]\n,January,360";
    expect(parseAnnualEnergyResults({ tabularCsv: electric }, 100)).toMatchObject({
      totalSiteKwh: 50, endUses: { electricityTotalKwh: 50 },
    });
    const tabularCsv = [electric, cooling, electric].join("\n");
    expect(parseAnnualEnergyResults({ tabularCsv }, 100)).toMatchObject({
      totalSiteKwh: 150, endUses: { electricityTotalKwh: 50 },
    });
    const summaryJson = { endUses: { electricityTotalKwh: 0 } };
    expect(parseAnnualEnergyResults({ summaryJson, tabularCsv }, 100).endUses.electricityTotalKwh).toBe(0);
  });

  it("uses monthly electricity only when higher-priority readings are absent", () => {
    const monthly = "Monthly Electricity\n,Month,Electricity:Facility [MJ]\n,January,180";
    const header = "Date/Time,Electricity:Facility [kWh](Monthly)\nJanuary,";
    for (const [value, expected] of [["", 50], ["0", 0], ["12", 12]] as const) {
      const meterCsv = header + value;
      const tabularCsv = "End Uses\n,,Electricity [kWh]\n,Total End Uses," + value + "\n" + monthly;
      expect(parseAnnualEnergyResults({ tabularCsv }, 100).endUses.electricityTotalKwh).toBe(expected);
      expect(parseAnnualEnergyResults({ tabularCsv: monthly, meterCsv }, 100).endUses.electricityTotalKwh).toBe(expected);
    }
  });

  it("excludes zone tables before deduplication and counts each monthly electric reading once", () => {
    const table = (scope: string, kwh: number) => [
      "REPORT:,Monthly Electricity",
      `FOR:,${scope}`,
      ",Month,Electricity:Facility [kWh],Electricity:Facility [kWh],Electricity:Facility [W]",
      `,January,${kwh},${kwh},1200`,
      ",February,5,5,900",
    ].join("\n");
    const zone = table("Zone A", 95);
    const facility = table("Entire Facility", 45);
    for (const tabularCsv of [zone + "\n" + facility, facility + "\n" + zone]) {
      expect(parseAnnualEnergyResults({ tabularCsv }, 100)).toMatchObject({
        totalSiteKwh: 50, endUses: { electricityTotalKwh: 50 },
      });
    }
  });
});
