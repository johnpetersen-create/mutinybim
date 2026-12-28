// SPDX-License-Identifier: Apache-2.0

import { applyAnnualRunPeriodToEpJson } from "../src/epjson/annual-run-period";
import { synthesizeClimateZoneEpw } from "../src/epjson/weather-catalog";

const section = (doc: Record<string, unknown>, name: string) => Object.values(doc[name] as Record<string, unknown>)[0];

describe("annual run period", () => {
  it("writes each month's ground temperature from the weather file under that month", () => {
    const temperatures = [-3.25, -1.5, 2, 6.75, 11, 15.5, 18.25, 19, 16.5, 11.25, 5, -0.75];
    const epwText = synthesizeClimateZoneEpw("5A").epwText
      .replace(/^GROUND TEMPERATURES,.*$/m, `GROUND TEMPERATURES,1,0.5,,,,${temperatures.join(",")}`);

    const { epJson } = applyAnnualRunPeriodToEpJson({}, { epwText });

    expect(section(epJson, "Site:GroundTemperature:BuildingSurface")).toEqual({
      january_ground_temperature: -3.25, february_ground_temperature: -1.5, march_ground_temperature: 2,
      april_ground_temperature: 6.75, may_ground_temperature: 11, june_ground_temperature: 15.5,
      july_ground_temperature: 18.25, august_ground_temperature: 19, september_ground_temperature: 16.5,
      october_ground_temperature: 11.25, november_ground_temperature: 5, december_ground_temperature: -0.75,
    });
  });

  it("keeps the run inside each month, and gives a month that is not a number NaN days instead of guessed ones", () => {
    const run = (options: Parameters<typeof applyAnnualRunPeriodToEpJson>[1]) => applyAnnualRunPeriodToEpJson({}, options).runPeriod;

    expect(run({ beginMonth: 2, beginDay: 31, endMonth: 4 })).toMatchObject({ beginDay: 28, endDay: 30 });
    expect(run({ beginMonth: Number.NaN, endMonth: Number.NaN })).toMatchObject({ beginDay: Number.NaN, endDay: Number.NaN });
    const { jsonText } = applyAnnualRunPeriodToEpJson({}, { beginMonth: Number.NaN });
    expect(section(JSON.parse(jsonText) as Record<string, unknown>, "RunPeriod")).toMatchObject({
      begin_month: null, begin_day_of_month: null, end_month: 12, end_day_of_month: 31,
    });
  });
});
