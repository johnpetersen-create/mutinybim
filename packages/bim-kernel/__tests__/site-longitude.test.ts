// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { crossesSiteProjectionSeam, localSiteMmToWgs84, wgs84ToLocalSiteMm } from "../src/site-context-ingestion";

describe("local WGS84 longitude", () => {
  it.each([-1, 1])("takes the short path across the date line in direction %i", sign => {
    const origin = { latitudeDeg: 0, longitudeDeg: 179.999 * sign };
    const point = wgs84ToLocalSiteMm(0, -origin.longitudeDeg, origin);
    expect(point).toEqual({ x: 222639 * sign, y: 0 });
    expect(localSiteMmToWgs84(point.x, point.y, origin).longitudeDeg).toBeCloseTo(-origin.longitudeDeg, 8);
    expect(crossesSiteProjectionSeam(179.999, -179.999, origin)).toBe(false);
    expect(crossesSiteProjectionSeam(-0.002, 0.002, origin)).toBe(true);
  });
  it("round trips a rotated, translated site and treats ±180 as the same meridian", () => {
    const origin = { latitudeDeg: 52, longitudeDeg: -180, trueNorthDeg: 32, basePointMm: { x: 25, y: 44 } };
    expect(wgs84ToLocalSiteMm(52, 180, origin)).toEqual(origin.basePointMm);
    const point = wgs84ToLocalSiteMm(52.001, 179.999, origin);
    const geo = localSiteMmToWgs84(point.x, point.y, origin);
    expect(geo.latitudeDeg).toBeCloseTo(52.001, 8);
    expect(geo.longitudeDeg).toBeCloseTo(179.999, 8);
    expect(crossesSiteProjectionSeam(179.999, -179.999, { latitudeDeg: 0, longitudeDeg: 0 })).toBe(true);
  });
});
