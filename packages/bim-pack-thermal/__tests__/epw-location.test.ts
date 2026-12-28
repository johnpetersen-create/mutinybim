// SPDX-License-Identifier: Apache-2.0

import { applyAnnualRunPeriodToEpJson } from "../src/epjson/annual-run-period";
import { createDefaultWeatherAssetResolver, findBuiltInWeatherStation, parseEpwHeader, synthesizeClimateZoneEpw } from "../src/epjson/weather-catalog";

describe("EPW station coordinates and time zone", () => {
  const location = { latitudeDeg: 27.71721, longitudeDeg: 85.32408, timeZoneOffsetHours: 5.75, elevationM: 1400.25 };

  it("exports the same site from the raw file and its resolved asset", async () => {
    const epwText = [
      "LOCATION,Example,Region,Country,Synthetic,000001,27.71721,85.32408,5.75,1400.25",
      "DESIGN CONDITIONS,0",
      "TYPICAL/EXTREME PERIODS,0",
      "GROUND TEMPERATURES,0",
      "HOLIDAYS/DAYLIGHT SAVINGS,No,0,0,0",
      "COMMENTS 1,Example",
      "COMMENTS 2,Example",
      "DATA PERIODS,1,1,Data,Sunday,1/1,12/31",
      "2025,1,1,1,60",
    ].join("\n");
    const weather = await createDefaultWeatherAssetResolver({ sample: epwText }).resolve("sample");
    if (!weather) throw new Error("Expected a resolved weather asset");
    expect(weather.stationMeta).toMatchObject(location);
    const direct = applyAnnualRunPeriodToEpJson({}, { epwText });
    expect(direct.epJson["Site:Location"]).toEqual({
      "Example, Region": { latitude: 27.71721, longitude: 85.32408, time_zone: 5.75, elevation: 1400.25 },
    });
    expect(applyAnnualRunPeriodToEpJson({}, { weather }).jsonText).toBe(direct.jsonText);
  });

  it("keeps the custom station in a generated file consistent with its metadata", () => {
    const base = findBuiltInWeatherStation("1A");
    if (!base) throw new Error("Expected a built-in station");
    const weather = synthesizeClimateZoneEpw({ ...base, ...location });
    expect(parseEpwHeader(weather.epwText)).toMatchObject(location);
    expect(weather.stationMeta).toMatchObject(location);
  });
});
