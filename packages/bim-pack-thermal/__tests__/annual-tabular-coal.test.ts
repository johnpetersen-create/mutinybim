// SPDX-License-Identifier: Apache-2.0
import { parseAnnualEnergyResults } from "../src/epjson/annual-and-scenarios";

it("includes coal in the End Uses fuel total while keeping district cooling separate", () => {
  const tabularCsv = [
    "End Uses",
    ",,Electricity [kWh],Coal [kWh],District Cooling [kWh]",
    ",Total End Uses,100,50,20",
  ].join("\n");
  const result = parseAnnualEnergyResults({ tabularCsv }, 100, {
    electricityRateUsdPerKwh: 0.2,
    gasRateUsdPerTherm: 29.300111 * 0.05,
  });
  expect(result.totalSiteKwh).toBe(170);
  expect(result.endUses).toMatchObject({ electricityTotalKwh: 100, fuelTotalKwh: 50 });
  // 50 kWh at the fuel rate and 120 kWh at the electricity and residual energy rate.
  expect(result.estimatedAnnualEnergyCostUsd).toBe(26.5);
});

it("keeps non-gas fuels when the worker supplies only natural gas", () => {
  const tabularCsv = [
    "End Uses",
    ",,Electricity [kWh],Natural Gas [kWh],Coal [kWh],Propane [kWh],District Cooling [kWh]",
    ",Total End Uses,100,60,50,12,20",
  ].join("\n");
  const meterCsv = [
    "Date/Time,Propane:Facility [kWh](Monthly)",
    ...Array.from({ length: 12 }, (_, i) => `${i + 1}/1,1`),
  ].join("\n");
  const rates = { electricityRateUsdPerKwh: 0.2, gasRateUsdPerTherm: 29.300111 * 0.05 };
  for (const endUses of [{ naturalGasKwh: 60 }, { fuelTotalKwh: 122 }]) {
    for (const meters of [{}, { meterCsv }]) {
      const report = parseAnnualEnergyResults({ summaryJson: { endUses }, tabularCsv, ...meters }, 100, rates);
      expect(report.totalSiteKwh).toBe(242);
      expect(report.endUses.fuelTotalKwh).toBe(122);
      // 120 kWh at the residual rate plus 122 kWh of fuel. Neither gas nor propane is counted twice.
      expect(report.estimatedAnnualEnergyCostUsd).toBe(30.1);
    }
  }
});
