// SPDX-License-Identifier: Apache-2.0
import { parseAnnualEnergyResults } from "../src/epjson/annual-and-scenarios";

const days = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
const month = (i: number) => `${i + 1}/${days[i]}  24:00:00`;
const read = (rows: string[]) => parseAnnualEnergyResults({ meterCsv: rows.join("\n") }, 100);

it("counts propane and natural gas independently and only once per facility", () => {
  // Continuous 1 kW natural gas and 0.5 kW propane over a 365-day weather year.
  const result = read([
    "Date/Time,NaturalGas:Facility [J](Monthly),Propane:Facility [J](Monthly),Heating:Propane [J](Monthly)",
    ...days.map((d, i) => `${month(i)},${d * 86400000},${d * 43200000},${d * 43200000}`),
  ]);
  expect(result.totalSiteKwh).toBe(13140);
  expect(result.monthlyKwh).toEqual(days.map((d) => d * 36));
  expect(result.endUses).toMatchObject({ fuelTotalKwh: 13140, electricityTotalKwh: 0 });
  expect(result.incompleteYear).toBeUndefined();
});

it("accepts propane alone and ignores power readings for the same meter", () => {
  const result = read([
    "Date/Time,Propane:Facility [W](Monthly),Propane:Facility [kWh](Monthly)",
    ...days.map((d, i) => `${month(i)},500,${d * 12}`),
  ]);
  expect(result.totalSiteKwh).toBe(4380);
  expect(result.endUses.fuelTotalKwh).toBe(4380);
  expect(result.incompleteYear).toBeUndefined();
});

it.each(["", "-1", "0"])("checks propane coverage separately from electricity (%j)", (february) => {
  const result = read([
    "Date/Time,Electricity:Facility [kWh](Monthly),Propane:Facility [kWh](Monthly)",
    ...days.map((_, i) => `${month(i)},100,${i === 1 ? february : 50}`),
  ]);
  expect(result.totalSiteKwh).toBe(1750);
  expect(result.endUses).toMatchObject({ fuelTotalKwh: 550, electricityTotalKwh: 1200 });
  expect(result.incompleteYear).toBe(february === "0" ? undefined : true);
});

it("adds metered propane to a gas-only summary without counting either fuel twice", () => {
  const meterCsv = [
    "Date/Time,NaturalGas:Facility [kWh](Monthly),Propane:Facility [kWh](Monthly),Heating:Propane [kWh](Monthly)",
    ...days.map((d, i) => `${month(i)},${d * 24},${d * 12},${d * 12}`),
  ].join("\n");
  // 1 kW gas and 0.5 kW propane for 8760 hours at $0.05/kWh of fuel. No electricity.
  const rates = { electricityRateUsdPerKwh: 0.2, gasRateUsdPerTherm: 29.300111 * 0.05 };
  for (const endUses of [{ naturalGasKwh: 8760 }, { fuelTotalKwh: 13140 }, { naturalGasKwh: 8760, fuelTotalKwh: 13140 }]) {
    const result = parseAnnualEnergyResults({ meterCsv, summaryJson: { endUses } }, 100, rates);
    expect(result.totalSiteKwh).toBe(13140);
    expect(result.endUses).toMatchObject({ fuelTotalKwh: 13140, electricityTotalKwh: 0 });
    expect(result.estimatedAnnualEnergyCostUsd).toBe(657);
  }
});

it("excludes design days interleaved with the weather year in EnergyPlus native monthly CSV", () => {
  // 500 W all year. Native CSV sorts the January and July design-day
  // readings before the matching month, unlike ReadVarsESO's prefix.
  const names = "January February March April May June July August September October November December".split(" ");
  const rows = (missing: boolean) => read([
    "Date/Time,Propane:Facility [J](Monthly)",
    ...names.flatMap((label, i) => [
      ...(i === 0 || i === 6 ? [` ${label},43200000.0`] : []),
      ` ${label},${i === 6 && missing ? "" : (days[i] ?? 0) * 43200000}`,
    ]),
  ]);
  const full = rows(false);
  expect(full.endUses.fuelTotalKwh).toBe(4380);
  expect(full.monthlyKwh).toEqual(days.map((d) => d * 12));
  expect(full.incompleteYear).toBeUndefined();
  const gap = rows(true);
  expect(gap.incompleteYear).toBe(true);
  expect(gap.endUses.fuelTotalKwh).toBe(4380 - 31 * 12);
});
