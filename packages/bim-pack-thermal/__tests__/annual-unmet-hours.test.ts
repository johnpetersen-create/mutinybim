// SPDX-License-Identifier: Apache-2.0
import { parseAnnualEnergyResults } from "../src/epjson/annual-and-scenarios";

describe("annual unmet setpoint hours", () => {
  it("reports unknown hours when the input has energy readings only", () => {
    const meterCsv = "Date/Time,Electricity:Facility [kWh](Monthly)\nJanuary,730";
    const report = parseAnnualEnergyResults({ meterCsv }, 100);
    expect(report.unmetHeatingHours).toBeNull();
    expect(report.unmetCoolingHours).toBeNull();
    expect(report.warnings.join(" ")).toContain("unmet heating");
    expect(report.warnings.join(" ")).toContain("unmet cooling");
  });

  it("treats each mode independently and preserves explicitly reported zero hours", () => {
    const report = parseAnnualEnergyResults({ timeSetpointNotMetHeatingHours: "0" }, 100);
    expect(report.unmetHeatingHours).toBe(0);
    expect(report.unmetCoolingHours).toBeNull();
    expect(report.warnings.join(" ")).not.toContain("unmet heating");
    expect(report.warnings.join(" ")).toContain("unmet cooling");
  });

  it("fills gaps from the comfort table without replacing a known zero", () => {
    const tabularCsv = [
      "Comfort and Setpoint Not Met Summary",
      ",Metric,Facility [Hours]",
      ",Time Setpoint Not Met During Occupied Heating,12.5",
      ",Time Setpoint Not Met During Occupied Cooling,8.25",
    ].join("\n");
    const report = parseAnnualEnergyResults({ summaryJson: { unmetHeatingHours: 0, unmetCoolingHours: "" }, tabularCsv }, 100);
    expect(report.unmetHeatingHours).toBe(0);
    expect(report.unmetCoolingHours).toBe(8.3);
    expect(report.warnings.join(" ")).not.toContain("unmet");
  });

  it("keeps missing, damaged and negative hours unknown in JSON and CSV", () => {
    for (const value of ["", "N/A", "-1", "Infinity"]) {
      const tabularCsv = `Time Setpoint Not Met\n,Time Setpoint Not Met During Occupied Heating,${value}\n,Time Setpoint Not Met During Occupied Cooling,0`;
      const report = parseAnnualEnergyResults({ summaryJson: { unmetHeatingHours: value }, tabularCsv }, 100);
      expect(report.unmetHeatingHours).toBeNull();
      expect(report.unmetCoolingHours).toBe(0);
    }
  });

  it("uses only occupied hours regardless of the order of the comfort rows", () => {
    const allHours = [",Time Setpoint Not Met During Heating,71", ",Time Setpoint Not Met During Cooling,60"];
    const occupied = [",Time Setpoint Not Met During Occupied Heating,12.5", ",Time Setpoint Not Met During Occupied Cooling,0"];
    const read = (rows: string[]) => parseAnnualEnergyResults({
      tabularCsv: ["Comfort and Setpoint Not Met Summary", ",Metric,Facility [Hours]", ...rows].join("\n"),
    }, 100);
    for (const rows of [[...allHours, ...occupied], [...occupied, ...allHours]]) {
      expect(read(rows)).toMatchObject({ unmetHeatingHours: 12.5, unmetCoolingHours: 0 });
    }
    expect(read(allHours)).toMatchObject({ unmetHeatingHours: null, unmetCoolingHours: null });
  });

  it("reads occupied facility hours from the System Summary by column name", () => {
    const tabularCsv = [
      "REPORT:,System Summary",
      "FOR:,Entire Facility",
      "Time Setpoint Not Met",
      "",
      ",,During Heating [hr],During Cooling [hr],During Occupied Cooling [hr],During Occupied Heating [hr]",
      ",ZONE ONE,63,50,5,7",
      ",Facility,71,60,0,12.5",
      "Aggregated over the RunPeriods for Weather",
    ].join("\n");
    for (const input of [tabularCsv, { tabularCsv }]) {
      const report = parseAnnualEnergyResults(input, 100);
      expect(report.unmetHeatingHours).toBe(12.5);
      expect(report.unmetCoolingHours).toBe(0);
      expect(report.warnings.join(" ")).not.toContain("unmet");
    }
  });

  it("uses the System Summary only for gaps in JSON and the annual comfort summary", () => {
    const system = [
      "Time Setpoint Not Met",
      ",,During Occupied Heating [hr],During Occupied Cooling [hr]",
      ",Facility,9,4.5",
    ].join("\n");
    const annual = "Comfort and Setpoint Not Met Summary\n,Time Setpoint Not Met During Occupied Heating,0";
    for (const tabularCsv of [system + "\n" + annual, annual + "\n" + system]) {
      expect(parseAnnualEnergyResults({ tabularCsv }, 100)).toMatchObject({ unmetHeatingHours: 0, unmetCoolingHours: 4.5 });
    }
    const report = parseAnnualEnergyResults({ tabularCsv: system, summaryJson: { unmetCoolingHours: 0 } }, 100);
    expect(report).toMatchObject({ unmetHeatingHours: 9, unmetCoolingHours: 0 });
  });

  it("ignores zone hours, unoccupied totals, invalid cells and a later unrelated facility row", () => {
    const tabularCsv = [
      "Time Setpoint Not Met",
      ",,During Heating [hr],During Cooling [hr],During Occupied Heating [hr],During Occupied Cooling [hr]",
      ",ZONE ONE,63,50,5,7",
      ",Facility,71,60,,N/A",
      "Unmet Degree-Hours",
      ",Facility,9,8,7,6",
    ].join("\n");
    expect(parseAnnualEnergyResults({ tabularCsv }, 100)).toMatchObject({ unmetHeatingHours: null, unmetCoolingHours: null });
  });
});
