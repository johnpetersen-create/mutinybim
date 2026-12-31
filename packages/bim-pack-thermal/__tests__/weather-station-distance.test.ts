// SPDX-License-Identifier: Apache-2.0

import { asElementId, asRevision, DEFAULT_SETTINGS, DEFAULT_SITE, SITE_ID, type ModelState, type SiteElement } from "@permitzip/bim-kernel";
import { compareScenarios, resolveHourlyWeatherForModel, resolveSiteClimate } from "../src/index";

const PHOENIX = { latitudeDeg: 33.43, longitudeDeg: -112.02 };
const MIAMI = "tmyx:1A:miami";
/** Kilometres north of the Phoenix station, along its meridian. */
const northOfPhoenix = (km: number) => ({ latitudeDeg: PHOENIX.latitudeDeg + km / 111.195, longitudeDeg: PHOENIX.longitudeDeg });

function modelAt(location: SiteElement["location"] | null, climate?: SiteElement["climate"]): ModelState {
  const { location: _location, climate: _climate, ...bare } = DEFAULT_SITE as SiteElement;
  const id = asElementId(SITE_ID);
  const site = { ...bare, id, version: 1, authoredRev: {}, ...(location ? { location } : {}), ...(climate ? { climate } : {}) } as SiteElement;
  return { modelId: "station-distance", revision: asRevision(1), elements: { [id]: site }, connections: [], settings: DEFAULT_SETTINGS } as unknown as ModelState;
}

describe("a weather station far from the site", () => {
  it.each([
    { name: "its zone comes from the station", climate: { stationId: MIAMI }, zone: "1A" },
    { name: "the zone is stated", climate: { stationId: MIAMI, weatherAssetRef: MIAMI, climateZone: "2B" }, zone: "2B" },
    { name: "only the station number and a zone are stated", climate: { stationId: "722020", climateZone: "2B" }, zone: "2B" },
    { name: "the file is named by its city", climate: { weatherAssetRef: "Miami", climateZone: "2B" }, zone: "2B" },
  ])("warns with the distance when $name", ({ climate, zone }) => {
    const read = resolveSiteClimate(modelAt(PHOENIX, climate));
    expect(read).toMatchObject({ climateZone: zone, distanceKm: 3169 });
    expect(read.warning).toMatch(/Miami, FL.* is 3,169 km from the site/);
  });

  it.each([0, 40, 149])("says nothing about a station %i km away", (km) => {
    const stated = resolveSiteClimate(modelAt(northOfPhoenix(km), { stationId: "tmyx:3B:phoenix", climateZone: "2B" }));
    expect(stated).toEqual({ climateZone: "2B", source: "authored", distanceKm: km });
    const taken = resolveSiteClimate(modelAt(northOfPhoenix(km), { stationId: "tmyx:3B:phoenix" }));
    expect(taken.distanceKm).toBe(km);
    expect(taken.warning).not.toMatch(/km|can't tell/i);
  });

  it("control, the same before and after this change: a station 40 km away is no warning", () => {
    expect(resolveSiteClimate(modelAt(northOfPhoenix(40), { stationId: "tmyx:3B:phoenix", climateZone: "2B" })).warning).toBeUndefined();
  });

  it("warns just past 150 km", () => {
    expect(resolveSiteClimate(modelAt(northOfPhoenix(152), { stationId: "tmyx:3B:phoenix", climateZone: "2B" })).warning).toMatch(/152 km from the site/);
    // The limit is tested on the distance itself. A rounded one would call 150.25 km the limit.
    const at = (km: number) => resolveSiteClimate(modelAt(northOfPhoenix(km), { stationId: "tmyx:3B:phoenix", climateZone: "2B" })).warning;
    expect(at(149.75)).toBeUndefined();
    expect(at(150.25)).toMatch(/is 150\.3 km from the site\. Past 150 km/);
  });

  it("can't tell for a custom weather file, with or without a stated zone", () => {
    for (const climateZone of ["2B", undefined]) {
      const read = resolveSiteClimate(modelAt(PHOENIX, { weatherAssetRef: "my-site.epw", ...(climateZone ? { climateZone } : {}) }));
      expect(read.warning).toMatch(/Can't tell how far the weather file "my-site\.epw" is from the site/);
    }
    // A station beside it is measured, but doesn't answer for the file.
    const both = resolveSiteClimate(modelAt(PHOENIX, { weatherAssetRef: "my-site.epw", stationId: MIAMI, climateZone: "2B" }));
    expect(both.warning).toMatch(/3,169 km/);
    expect(both.warning).toMatch(/Can't tell/);
  });

  it("measures the station that sets the weather when the site names two, and warns about either", () => {
    // The asset sets the weather once a zone is stated, though the station id is close.
    const byAsset = resolveSiteClimate(modelAt(PHOENIX, { weatherAssetRef: "chicago", stationId: "tmyx:3B:phoenix", climateZone: "2B" }));
    expect(byAsset.distanceKm).toBeGreaterThan(2000);
    expect(byAsset.warning).toMatch(/Chicago, IL.*km from the site/);
    expect(byAsset.warning).not.toMatch(/Phoenix/);
    // With no zone stated, the station id gives both the zone and the weather.
    const byId = resolveSiteClimate(modelAt(PHOENIX, { weatherAssetRef: "chicago", stationId: "tmyx:3B:phoenix" }));
    expect(byId).toMatchObject({ stationRef: "tmyx:3B:phoenix", distanceKm: 0 });
    expect(byId.warning).toMatch(/Chicago, IL.*km from the site/);
  });

  it("can't tell when the site has no location", () => {
    for (const location of [null, { latitudeDeg: 0, longitudeDeg: 0 }]) {
      const read = resolveSiteClimate(modelAt(location, { stationId: MIAMI, climateZone: "1A" }));
      expect(read.distanceKm).toBeUndefined();
      expect(read.warning).toMatch(/Can't tell how far .*Miami.*site\.location/);
    }
  });

  it("stays quiet when the site names no weather file or known station", () => {
    expect(resolveSiteClimate(modelAt(PHOENIX, { climateZone: "2B" }))).toEqual({ climateZone: "2B", source: "authored" });
    // A station number we hold no coordinates for picks no weather, so it is only a label.
    expect(resolveSiteClimate(modelAt(PHOENIX, { climateZone: "2B", stationId: "KPHX" }))).toEqual({ climateZone: "2B", source: "authored" });
  });

  it("measures across the date line", () => {
    const read = resolveSiteClimate(modelAt({ latitudeDeg: 47.45, longitudeDeg: 179.9 }, { stationId: "tmyx:4C:seattle", climateZone: "4C" }));
    expect(read.distanceKm).toBeLessThan(6000);
  });

  it("names the station that sets the hourly weather, when the zone picks one the site doesn't name", () => {
    const said = (climate: SiteElement["climate"], location: SiteElement["location"] | null = PHOENIX) => resolveHourlyWeatherForModel(modelAt(location, climate)).warnings.join(" ");
    const other = said({ stationId: "tmyx:3B:phoenix", climateZone: "1A" });
    expect(other).toMatch(/names the station Phoenix, AZ .*but its climate zone picked Miami, FL for the weather\. Miami, FL is 3,169 km from the site/);
    expect(resolveSiteClimate(modelAt(PHOENIX, { stationId: "tmyx:3B:phoenix", climateZone: "1A" }))).toEqual({ climateZone: "1A", source: "authored", distanceKm: 0 });
    // A zone alone picks a station too. One close by, or a site with no location, adds nothing.
    expect(said({ climateZone: "1A" })).toMatch(/Miami, FL is 3,169 km from the site/);
    expect(said({ climateZone: "3B" })).not.toMatch(/km from the site|for the weather/);
    expect(said({ climateZone: "1A" }, null)).not.toMatch(/km from the site|for the weather/);
    // Named and used: said once.
    expect(said({ stationId: MIAMI, climateZone: "1A" }).match(/3,169 km/g)).toHaveLength(1);
  });

  it("names the station that sets the annual energy estimate too", () => {
    const said = (climate: SiteElement["climate"]) => compareScenarios(modelAt(PHOENIX, climate), []).warnings.join(" ");
    expect(said({ stationId: "tmyx:3B:phoenix", climateZone: "1A" })).toMatch(/names the station Phoenix, AZ .*picked Miami, FL for the weather\. Miami, FL is 3,169 km from the site/);
    // Named and used: said once.
    expect(said({ stationId: MIAMI, climateZone: "1A" }).match(/3,169 km/g)).toHaveLength(1);
    expect(said({ stationId: "tmyx:3B:phoenix", climateZone: "3B" })).not.toMatch(/km from the site|for the weather/);
  });
  it("reaches the energy comparison and the hourly solar weather, unless the caller picks the station", () => {
    const model = modelAt(PHOENIX, { weatherAssetRef: MIAMI, climateZone: "2B" });
    expect(compareScenarios(model, []).warnings.join(" ")).toMatch(/3,169 km from the site/);
    expect(resolveHourlyWeatherForModel(model).warnings.join(" ")).toMatch(/3,169 km from the site/);
    expect(resolveHourlyWeatherForModel(model, { weatherRef: "3B" }).warnings.join(" ")).not.toMatch(/3,169/);
  });
});
