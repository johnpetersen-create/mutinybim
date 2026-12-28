// SPDX-License-Identifier: Apache-2.0
import { parseAnnualEnergyResults } from "../src/epjson/annual-and-scenarios";

const months = "January February March April May June July August September October November December".split(" ");
const meterCsv = [
  "Date/Time,Electricity:Facility [J](Monthly),InteriorEquipment:Electricity [J](Monthly)",
  ...months.map((month) => ` ${month},36000000,7200000`),
].join("\n");

describe("monthly end uses in a standalone EnergyPlus meter file", () => {
  it("breaks out equipment without charging for its energy twice", () => {
    const report = parseAnnualEnergyResults(meterCsv, 100);
    expect(report.endUses.equipmentKwh).toBe(24);
    expect(report.endUses.electricityTotalKwh).toBe(120);
    expect(report.totalSiteKwh).toBe(120);
    expect(report.monthlyKwh).toEqual(Array(12).fill(10));
  });

  it("combines heating fuels once and reads only the monthly energy columns for the weather year", () => {
    const header = [
      "Electricity:Facility [kWh]", "NaturalGas:Facility [kWh]", "Heating:Electricity [MJ]", "Heating:NaturalGas [kWh]",
      "Cooling:Electricity [kWh]", "InteriorLights:Electricity [kWh]", "Fans:Electricity [kWh]", "Pumps:Electricity [kWh]",
      "Heating:Electricity [kWh]", "InteriorLights:Electricity:Zone [kWh]", "Fans:Electricity [W]",
    ].map((name) => name + "(Monthly)");
    const csv = [
      ["Date/Time", ...header, "Cooling:Electricity [J](Hourly)"].join(","),
      " January,200,200,100,100,100,100,100,100,100,100,100,100",
      ...months.map((month) => ` ${month},20,8,3.6,2,3,4,5,6,1,99,99,99`),
    ].join("\n");
    const report = parseAnnualEnergyResults({ meterCsv: csv }, 100);
    expect(report.endUses).toMatchObject({
      heatingKwh: 36, coolingKwh: 36, lightingKwh: 48, fansKwh: 60, pumpsKwh: 72,
    });
    expect(report.totalSiteKwh).toBe(336);
  });

  it("requires twelve valid readings, including measured zero", () => {
    const read = (value: string) => parseAnnualEnergyResults(meterCsv.replace("7200000", value), 100);
    expect(read("0").endUses.equipmentKwh).toBe(22);
    for (const gap of ["", "-1", "bad"]) expect(read(gap).endUses.equipmentKwh).toBe(0);
    const short = parseAnnualEnergyResults(meterCsv.split("\n").slice(0, -1).join("\n"), 100);
    expect(short.incompleteYear).toBe(true);
    expect(short.endUses.equipmentKwh).toBe(0);
  });

  it("does not attribute electric equipment to a gas-only site total", () => {
    const gas = meterCsv.replace("Electricity:Facility", "NaturalGas:Facility");
    expect(parseAnnualEnergyResults(gas, 100).endUses.equipmentKwh).toBe(0);
  });

  it("keeps reported end uses when a summary or table accompanies the meters", () => {
    const summaryJson = { endUses: { equipmentKwh: 0 } };
    const tabularCsv = "End Uses\n,,Electricity [kWh]\n,Interior Equipment,7\n,Total End Uses,120";
    expect(parseAnnualEnergyResults({ meterCsv, summaryJson }, 100).endUses.equipmentKwh).toBe(0);
    expect(parseAnnualEnergyResults({ meterCsv, tabularCsv }, 100).endUses.equipmentKwh).toBe(7);
  });

  const monthly = (columns: readonly string[], values: readonly string[]) => [
    ["Date/Time", ...columns.map(name => name + " [kWh](Monthly)")].join(","),
    ...months.map(month => [month, ...values].join(",")),
  ].join("\n");

  it("reports an incomplete category without confusing a measured zero with missing evidence", () => {
    const read = (value: string) => parseAnnualEnergyResults(meterCsv.replaceAll("7200000", value), 100);
    expect(read("0").warnings.join(" ")).not.toMatch(/InteriorEquipment/);
    for (const bad of ["", "bad", "-1", "1e999"]) {
      const report = read(bad);
      expect(report.endUses.equipmentKwh).toBe(0);
      expect(report.warnings.join(" ")).toMatch(/InteriorEquipment:Electricity.*unavailable/i);
      expect(report.totalSiteKwh).toBe(120);
    }
    const short = parseAnnualEnergyResults(meterCsv.split("\n").slice(0, -1).join("\n"), 100);
    expect(short.warnings.join(" ")).toMatch(/end uses.*unavailable/i);
  });

  it("requires a corresponding facility meter and both heating columns for a dual-fuel total", () => {
    const gas = parseAnnualEnergyResults(meterCsv.replace("Electricity:Facility", "NaturalGas:Facility"), 100);
    expect(gas.warnings.join(" ")).toMatch(/InteriorEquipment:Electricity.*Electricity:Facility/);
    const dual = ["Electricity:Facility", "NaturalGas:Facility", "Heating:Electricity", "Cooling:Electricity"];
    const absent = parseAnnualEnergyResults(monthly(dual, ["10", "10", "1", "2"]), 100);
    expect(absent.endUses).toMatchObject({ heatingKwh: 0, coolingKwh: 24 });
    expect(absent.warnings.join(" ")).toMatch(/Heating:NaturalGas.*missing/i);
    const partial = parseAnnualEnergyResults(monthly([...dual, "Heating:NaturalGas"], ["10", "10", "1", "2", "3"]).replace("January,10,10,1,2,3", "January,10,10,1,2,"), 100);
    expect(partial.endUses).toMatchObject({ heatingKwh: 0, coolingKwh: 24 });
    expect(partial.warnings.join(" ")).toMatch(/Heating:NaturalGas.*unavailable/i);
  });

  it("refuses a contradictory fuel breakdown even when the annual and combined site totals could cover it", () => {
    const csv = monthly(["Electricity:Facility", "NaturalGas:Facility", "Fans:Electricity", "Pumps:Electricity"], ["10", "30", "2", "4"]);
    const report = parseAnnualEnergyResults(csv.replace("March,10,30,2,4", "March,10,30,8,4"), 100);
    expect(report.endUses).toMatchObject({ fansKwh: 0, pumpsKwh: 0, electricityTotalKwh: 120, fuelTotalKwh: 360 });
    expect(report.totalSiteKwh).toBe(480);
    expect(report.warnings.join(" ")).toMatch(/exceed.*Electricity:Facility.*month 3/i);
    expect(parseAnnualEnergyResults(csv, 100).endUses).toMatchObject({ fansKwh: 24, pumpsKwh: 48 });
  });

  it("counts equivalent duplicates once and rejects disagreements in either order", () => {
    const columns = ["Electricity:Facility", "Fans:Electricity", "Fans:Electricity", "Pumps:Electricity"];
    const read = (a: string, b: string) => parseAnnualEnergyResults(monthly(columns, ["10", a, b, "3"]), 100);
    expect(read("2", "2").endUses.fansKwh).toBe(24);
    for (const report of [read("1", "2"), read("2", "1")]) {
      expect(report.endUses).toMatchObject({ fansKwh: 0, pumpsKwh: 36 });
      expect(report.warnings.join(" ")).toMatch(/Fans:Electricity.*duplicate/);
    }
  });

  it("does not treat an overflowing facility unit conversion as proof of a complete year", () => {
    const csv = monthly(["Electricity:Facility", "NaturalGas:Facility", "Fans:Electricity"], ["10", "10", "1"])
      .replace("Electricity:Facility [kWh]", "Electricity:Facility [MWh]").replace("January,10,", "January,1e308,");
    const report = parseAnnualEnergyResults(csv, 100);
    expect(report.incompleteYear).toBe(true);
    expect(report.endUses.fansKwh).toBe(0);
    expect(Number.isFinite(report.totalSiteKwh)).toBe(true);
    expect(report.warnings.join(" ")).toMatch(/end uses.*unavailable/i);
  });

  it("never returns non-finite end uses from conversion or accumulation", () => {
    for (const unit of ["MWh", "kWh"]) {
      const csv = meterCsv.replace("InteriorEquipment:Electricity [J]", "InteriorEquipment:Electricity [" + unit + "]").replaceAll("7200000", "1e308");
      const report = parseAnnualEnergyResults(csv, 100);
      expect(report.endUses.equipmentKwh).toBe(0);
      expect(report.warnings.join(" ")).toMatch(/InteriorEquipment:Electricity.*unavailable/i);
      expect(report.totalSiteKwh).toBe(120);
    }
  });
});
