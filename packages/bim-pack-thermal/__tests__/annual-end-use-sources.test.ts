// SPDX-License-Identifier: Apache-2.0
import { parseAnnualEnergyResults } from "../src/epjson/annual-and-scenarios";

const table = [
  "End Uses",
  ",,Electricity [kWh],Natural Gas [kWh]",
  ",Heating,2,8",
  ",Cooling,4,0",
  ",Interior Lighting,3,0",
  ",Interior Equipment,5,0",
  ",Fans,6,0",
  ",Pumps,7,0",
  ",Heat Rejection,8,0",
  ",Water Systems,1,8",
  ",Exterior Lighting,10,0",
  ",Exterior Equipment,11,0",
].join("\n");

describe("the same annual end uses in worker JSON and EnergyPlus CSV", () => {
  it("counts every category once, even when site energy must be inferred", () => {
    const endUses = {
      heatingKwh: 10, coolingKwh: 4, lightingKwh: 3, equipmentKwh: 5,
      fansKwh: 6, pumpsKwh: 7, heatRejectionKwh: 8, waterSystemsKwh: 9, otherKwh: 21,
    };
    const summaryJson = { endUses };
    for (const inputs of [{ summaryJson }, { tabularCsv: table }, { summaryJson, tabularCsv: table }]) {
      expect(parseAnnualEnergyResults(inputs, 100)).toMatchObject({
        endUses, totalSiteKwh: 73, siteEuiKwhPerM2Yr: 0.73,
      });
    }
  });

  it("keeps measured zeros and aliases while filling only missing or damaged categories", () => {
    const summaryJson = { endUses: { heating: 0, interiorLightingKwh: 2, fansKwh: "bad", pumps: "" } };
    const tabularCsv = table + "\n,Total End Uses,57,16";
    expect(parseAnnualEnergyResults({ summaryJson, tabularCsv }, 100)).toMatchObject({
      totalSiteKwh: 73,
      endUses: {
        heatingKwh: 0, lightingKwh: 2, fansKwh: 6, pumpsKwh: 7, coolingKwh: 4, otherKwh: 21,
        electricityTotalKwh: 57, fuelTotalKwh: 16,
      },
    });
  });

  it("reads a measured alias after a damaged primary and keeps the first valid zero", () => {
    const endUses = {
      lightingKwh: "", interiorLightingKwh: 0, lighting: 9,
      equipmentKwh: "bad", interiorEquipmentKwh: " ", equipment: 4,
    };
    expect(parseAnnualEnergyResults({ summaryJson: { endUses }, tabularCsv: table }, 100)).toMatchObject({
      source: "energyplus_json", endUses: { lightingKwh: 0, equipmentKwh: 4 }, totalSiteKwh: 69,
    });
  });
});
