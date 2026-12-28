// SPDX-License-Identifier: Apache-2.0
import { applyAnnualRunPeriodToEpJson } from "../src/epjson/annual-run-period";

const steam = "DistrictHeatingSteam:Facility";
const water = "DistrictHeatingWater:Facility";
const mixed = {
  OtherEquipment: {
    Water: { fuel_type: "DistrictHeatingWater" },
    Steam: { fuel_type: "DistrictHeatingSteam" },
  },
};

function requests(doc: Record<string, unknown>, meters?: string[]) {
  const { epJson } = applyAnnualRunPeriodToEpJson(doc, meters ? { meters } : {});
  return Object.values(epJson["Output:Meter"] as Record<string, { key_name: string }>);
}

describe("monthly district heating meters", () => {
  it("requests both facility meters for water and steam loads", () => {
    expect(requests(mixed)).toEqual(expect.arrayContaining([
      { key_name: water, reporting_frequency: "Monthly" },
      { key_name: steam, reporting_frequency: "Monthly" },
    ]));
  });

  it.each([
    { "DistrictHeating:Steam": { Plant: {} } },
    { "ZoneHVAC:IdealLoadsAirSystem": { Unit: { heating_fuel_type: "districtheatingsteam" } } },
    { "Exterior:FuelEquipment": { Load: { fuel_use_type: "DistrictHeatingSteam" } } },
  ])("requests steam for %j", (doc) => {
    expect(requests(doc)).toContainEqual({ key_name: steam, reporting_frequency: "Monthly" });
  });

  it("does not add a steam request to water-only models or explicit selections", () => {
    expect(requests({ OtherEquipment: { Water: mixed.OtherEquipment.Water } }))
      .not.toContainEqual(expect.objectContaining({ key_name: steam }));
    expect(requests(mixed, [water])).toEqual([{ key_name: water, reporting_frequency: "Monthly" }]);
    expect(requests(mixed, [])).toEqual([]);
  });

  it("keeps hourly and custom requests even when they occupy the generated names", () => {
    const hourly = { key_name: steam, reporting_frequency: "Hourly" };
    const custom = { key_name: water, reporting_frequency: "Daily" };
    const input = { ...mixed, "Output:Meter": {
      Meter_DistrictHeatingSteam_Facility: hourly,
      Meter_DistrictHeatingSteam_Facility_2: custom,
    } };
    const first = applyAnnualRunPeriodToEpJson(input).epJson;
    const again = requests(first);
    expect(again).toEqual(expect.arrayContaining([hourly, custom, { key_name: steam, reporting_frequency: "Monthly" }]));
    expect(again.filter((row) => row.key_name === steam)).toHaveLength(2);
  });

  it("keeps an existing monthly steam request under its original name", () => {
    const existing = { key_name: steam, reporting_frequency: "Monthly" };
    const output = requests({ ...mixed, "Output:Meter": { Existing: existing } });
    expect(output.filter((row) => row.key_name === steam)).toHaveLength(1);
  });
});
