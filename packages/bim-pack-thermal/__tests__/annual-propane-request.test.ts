// SPDX-License-Identifier: Apache-2.0
import { applyAnnualRunPeriodToEpJson } from "../src/epjson/annual-run-period";

const propane = "Propane:Facility";
const monthly = { key_name: propane, reporting_frequency: "Monthly" };
const coil = { "Coil:Heating:Fuel": { Coil: { fuel_type: "Propane" } } };

function meters(input: Record<string, unknown>, names?: string[]) {
  const { epJson } = applyAnnualRunPeriodToEpJson(input, names ? { meters: names } : {});
  return Object.values(epJson["Output:Meter"] as Record<string, { key_name: string; reporting_frequency: string }>);
}

it("requests monthly propane for a fuel heating coil without replacing its hourly readings", () => {
  const hourly = { key_name: propane, reporting_frequency: "Hourly" };
  const model = { ...coil, "Output:Meter": { Meter_Propane_Facility: hourly } };
  const first = applyAnnualRunPeriodToEpJson(model).epJson;
  const again = meters(first);
  expect(again).toContainEqual(hourly);
  expect(again.filter((row) => row.key_name === propane && row.reporting_frequency === "Monthly")).toHaveLength(1);
});

it("requests both propane and district steam when the loads use different fuels", () => {
  const requests = meters({
    OtherEquipment: { Burner: { fuel_type: "propane" }, Process: { fuel_type: "DistrictHeatingSteam" } },
  });
  expect(requests).toContainEqual(monthly);
  expect(requests).toContainEqual({ key_name: "DistrictHeatingSteam:Facility", reporting_frequency: "Monthly" });
});

it("respects explicit selections and omits propane for a natural gas coil", () => {
  expect(meters(coil, [])).toEqual([]);
  expect(meters(coil, ["Electricity:Facility"])).toEqual([{ key_name: "Electricity:Facility", reporting_frequency: "Monthly" }]);
  expect(meters({ "Coil:Heating:Fuel": { PropaneBackup: { fuel_type: "NaturalGas" } } })).not.toContainEqual(monthly);
});
