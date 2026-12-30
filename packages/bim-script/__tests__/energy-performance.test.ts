/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { building, defineScript, runScript, sliceModel, thermal, units, type EnergyPerformance } from "../src";

const model = twoLevels().head;
const months = "January February March April May June July August September October November December".split(" ");
const csv = [
  "Date/Time,Electricity:Facility [kWh](Monthly),NaturalGas:Facility [kWh](Monthly),InteriorLights:Electricity [kWh](Monthly)",
  ...months.map(m => m + ",10,5,3"),
].join("\n");

async function read(meterCsv?: string, partial = false): Promise<EnergyPerformance | undefined> {
  let report: EnergyPerformance | undefined;
  const script = defineScript({
    kind: "layout", reads: partial ? { ids: ["L1"] } : { all: true }, parameters: {},
    run(ctx) {
      if (!partial) building.space(ctx, { level: "L1", name: "Office", number: "101",
        outline: [[0, 0], [10, 0], [10, 10], [0, 10]].map(([x = 0, y = 0]) => ({ x: units.m(x), y: units.m(y) })),
      });
      report = thermal.energyPerformance(ctx, meterCsv === undefined ? {} : { meterCsv });
    },
  });
  await runScript(script, { slice: sliceModel(model, script.manifest.reads), values: {}, scriptHash: "performance" });
  return report;
}

it("keeps the analytical and imported sources separate and reconciles the electricity and gas totals", async () => {
  expect((await read())?.source).toBe("analytical_estimate");
  const report = await read(csv);
  expect(report).toMatchObject({
    totalSiteKwh: 180, source: "energyplus_csv", peakMonths: months, peakDemandKw: null, savingsUsd: null,
    annualCostUsd: 19.26, // 120 kWh at $0.14 and 60 kWh at $1.20 per 29.300111 kWh
    endUses: [{ name: "Unallocated", kwh: 144, percent: 80 }, { name: "Lighting", kwh: 36, percent: 20 }],
  });
  expect(report?.months[0]).toEqual({ month: "January", totalKwh: 15, electricityKwh: 10, gasKwh: 5 });
});

it("refuses partial models, missing readings and fuels without a matching tariff", async () => {
  await expect(read(undefined, true)).rejects.toThrow(/complete working model/);
  await expect(read(csv.replace("June,10,5", "June,10,"))).rejects.toThrow(/12 months/);
  await expect(read(csv.replace("NaturalGas", "Propane"))).rejects.toThrow(/electricity and natural gas/);
  await expect(read(csv.replace("January", "March"))).rejects.toThrow(/January/);
});

it("sums a dynamic hourly run into calendar months and refuses a missing interval", async () => {
  const hours = Array.from({ length: 8760 }, (_, i) => {
    const day = new Date(Date.UTC(2025, 0, 1, i)).toISOString().slice(5, 10).replace("-", "/");
    const hour = String(i % 24 + 1).padStart(2, "0");
    return " " + day + "  " + hour + ":00:00," + (hour === "12" ? 2 : 1);
  });
  const header = "Date/Time,Electricity:Facility [kWh](Hourly)";
  const report = await read([header, ...hours].join("\n"));
  expect(report?.totalSiteKwh).toBe(365 * 25);
  expect(report?.months[1]).toMatchObject({ electricityKwh: 28 * 25, gasKwh: 0 });
  expect(report?.peakMonths).toHaveLength(7);
  hours.splice(77, 1);
  await expect(read([header, ...hours].join("\n"))).rejects.toThrow(/January|12 months/);
});

it("will not price a partial fuel year when one facility reports only power", async () => {
  await expect(read(csv.replace("NaturalGas:Facility [kWh]", "NaturalGas:Facility [W]"))).rejects.toThrow(/energy units/);
  await expect(read(csv.replace("Electricity:Facility [kWh]", "Electricity:Facility [kW]"))).rejects.toThrow(/energy units/);
  await expect(read(csv.replace("NaturalGas:Facility [kWh]", "Propane:Facility [MW]"))).rejects.toThrow(/energy units/);
});

it("uses the measured energy once when demand for that fuel is also present", async () => {
  const withPower = csv.replace("Date/Time,", "Date/Time,Electricity:Facility [kW](Monthly),").replaceAll(",10,5,3", ",50,10,5,3");
  expect(await read(withPower)).toMatchObject({ totalSiteKwh: 180, annualCostUsd: 19.26, siteEuiKwhPerM2Yr: 1.8 });
});

it("applies the meter file limit to UTF-8 bytes, including multibyte whitespace", async () => {
  await expect(read(csv + "\n" + "\u3000".repeat(5_600_000))).rejects.toThrow(/up to 16 MB/);
});
