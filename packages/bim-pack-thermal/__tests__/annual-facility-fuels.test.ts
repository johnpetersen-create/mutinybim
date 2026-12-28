// SPDX-License-Identifier: Apache-2.0
import { parseAnnualEnergyResults } from "../src/epjson/annual-and-scenarios";

const days = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
const fuels = ["FuelOilNo1", "FuelOilNo2", "Diesel", "Gasoline", "Coal", "OtherFuel1", "OtherFuel2"];

it.each(fuels)("counts %s alongside gas without adding its heating submeter", (fuel) => {
  // A steady 1 kW gas load plus 0.5 kW from a second fuel for 8,760 hours.
  const meterCsv = [
    `Date/Time,NaturalGas:Facility [J](Monthly),${fuel}:Facility [J](Monthly),Heating:${fuel} [J](Monthly)`,
    ...days.map((d, i) => `${i + 1}/${d}  24:00:00,${d * 86400000},${d * 43200000},${d * 43200000}`),
  ].join("\n");
  const result = parseAnnualEnergyResults(meterCsv, 100);
  expect(result.totalSiteKwh).toBe(13140);
  expect(result.monthlyKwh).toEqual(days.map((d) => 36 * d));
  expect(result.endUses).toMatchObject({ fuelTotalKwh: 13140, electricityTotalKwh: 0 });
  expect(result.incompleteYear).toBeUndefined();
});

it("counts each facility fuel once with either gas-only or combined summary readings", () => {
  const meterCsv = [
    "Date/Time,NaturalGas:Facility [kWh](Monthly),FuelOilNo1:Facility [kWh](Monthly),FuelOilNo2:Facility [kWh](Monthly)",
    ...days.map((d, i) => `${i + 1}/${d},100,20,30`),
  ].join("\n");
  for (const endUses of [{ naturalGasKwh: 1200 }, { fuelTotalKwh: 1800 }]) {
    const report = parseAnnualEnergyResults({ meterCsv, summaryJson: { endUses } }, 100);
    expect(report.endUses.fuelTotalKwh).toBe(1800);
    expect(report.totalSiteKwh).toBe(1800);
  }
});

it.each(["", "-1", "0"])("checks diesel coverage independently of electricity (%j)", (february) => {
  const meterCsv = [
    "Date/Time,Electricity:Facility [kWh](Monthly),Diesel:Facility [kWh](Monthly)",
    ...days.map((d, i) => `${i + 1}/${d},100,${i === 1 ? february : 50}`),
  ].join("\n");
  const report = parseAnnualEnergyResults({ meterCsv }, 100);
  expect(report.incompleteYear).toBe(february === "0" ? undefined : true);
  expect(report.endUses).toMatchObject({ electricityTotalKwh: 1200, fuelTotalKwh: 550 });
});

it.each(["Diesel", "NaturalGas", "Electricity"])("ignores custom meter suffixes before %s", (fuel) => {
  const meterCsv = [
    `Date/Time,${fuel}:Facility:Backup [kWh](Monthly),${fuel.toUpperCase()}:Facility [kWh](Monthly)`,
    ...days.map((d, i) => `${i + 1}/${d},100,2`),
  ].join("\n");
  const report = parseAnnualEnergyResults({ meterCsv }, 100);
  expect(report.totalSiteKwh).toBe(24);
  expect(report.endUses.fuelTotalKwh).toBe(fuel === "Electricity" ? 0 : 24);
});

it.each([0, 5])("keeps recovered heat out of purchases and bills %i kWh of genuine OtherFuel1 per month", (fuel) => {
  // The DOAS emits a separate rate, not a fuel meter. Here it supplies 20 kWh of heat per month.
  const meterCsv = [
    "Date/Time,Electricity:Facility [kWh](Monthly),OtherFuel1:Facility [kWh](Monthly),DOAS_Reclaim Recovered Heat Rate [W](Monthly)",
    ...days.map((d, i) => `${i + 1}/${d},100,${fuel},${20_000 / (24 * d)}`),
  ].join("\n");
  const result = parseAnnualEnergyResults({ meterCsv }, 100, { electricityRateUsdPerKwh: 0.1 });
  expect(result.totalSiteKwh).toBe(1200 + 12 * fuel);
  expect(result.endUses).toMatchObject({ fuelTotalKwh: 12 * fuel, electricityTotalKwh: 1200 });
  if (!fuel) expect(result.estimatedAnnualEnergyCostUsd).toBe(120);
});
