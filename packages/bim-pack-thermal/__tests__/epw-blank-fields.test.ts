// SPDX-License-Identifier: Apache-2.0

import { applyAnnualRunPeriodToEpJson } from "../src/epjson/annual-run-period";
import { createDefaultWeatherAssetResolver, parseEpwHeader } from "../src/epjson/weather-catalog";

const ground = "Site:GroundTemperature:BuildingSurface";

function weather(location: string, february: string): string {
  return [
    "LOCATION,Example,Region,Country,Synthetic,000001," + location,
    "DESIGN CONDITIONS,0",
    "TYPICAL/EXTREME PERIODS,0",
    `GROUND TEMPERATURES,1,0.5,,,,-2,${february},2,4,6,8,10,12,9,7,5,3`,
    "HOLIDAYS/DAYLIGHT SAVINGS,No,0,0,0",
    "COMMENTS 1,Example",
    "COMMENTS 2,Example",
    "DATA PERIODS,1,1,Data,Sunday,1/1,12/31",
    "2025,1,1,1,60",
  ].join("\n");
}

describe("EPW numeric header fields", () => {
  it.each(["", "  "])("leaves an incomplete ground profile out of the export (%j)", (blank) => {
    const epwText = weather("40,-75,-5,15", blank);
    const header = parseEpwHeader(epwText);
    expect(header.valid).toBe(true);
    expect(header.groundTemperaturesC).toBeUndefined();
    const { epJson } = applyAnnualRunPeriodToEpJson({}, { epwText });
    expect(epJson["Site:Location"]).toBeDefined();
    expect(epJson[ground]).toBeUndefined();
  });

  it.each([" ,-75,-5,15", "40,,-5,15", "40,-75, ,15", "40,-75,-5,"])(
    "does not invent station data for a blank location field (%s)",
    async (location) => {
      const epwText = weather(location, "0");
      expect(parseEpwHeader(epwText).valid).toBe(false);
      const asset = await createDefaultWeatherAssetResolver({ example: epwText }).resolve("example");
      expect(asset?.stationMeta?.city).toBe("Example");
      expect(asset?.stationMeta?.latitudeDeg).toBeUndefined();
      expect(applyAnnualRunPeriodToEpJson({}, { epwText }).epJson["Site:Location"]).toBeUndefined();
    },
  );

  it("keeps explicit zero station fields and a measured zero between cold and warm months", () => {
    const epwText = weather("0,0,0,0", " 0 ");
    const { epJson } = applyAnnualRunPeriodToEpJson({}, { epwText });
    expect(epJson["Site:Location"]).toBeDefined();
    expect(epJson[ground]).toEqual({
      [ground + " 1"]: expect.objectContaining({
        january_ground_temperature: -2, february_ground_temperature: 0, march_ground_temperature: 2,
      }),
    });
  });
});
