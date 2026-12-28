// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { DEFAULT_SETTINGS, planCommit, type ModelState, type SiteGeoOrigin } from "@permitzip/bim-kernel";
import { bindModelPacks, withPackSet } from "@permitzip/bim-pack";
import { readFeatureLines } from "../src/feature-lines";
import {
  evaluateStreetReferences, flatMapErrorMm, IMPORT_STREET_REFERENCE, pathInsideCircle, readStreetExtract, STREET_REFERENCE_KIND_ROW, STREET_REFERENCE_SHEET,
} from "../src/street-reference";
import { CIVIL_SET, commit } from "./fixtures/synthetic-site";

/** Made-up streets in the form OpenStreetMap exports. */
const way = (id: string | undefined, coordinates: number[][], properties: object = {}) =>
  ({ type: "Feature", ...(id ? { id } : {}), properties: { highway: "residential", ...properties }, geometry: { type: "LineString", coordinates } });
const file = (...features: object[]) => JSON.stringify({ type: "FeatureCollection", features });

const EQUATOR: SiteGeoOrigin = { latitudeDeg: 0, longitudeDeg: 0 };
const source = { attribution: "© Made-up map", license: "Apache-2.0", extractedOn: "2026-12-01" };
const EAST_WEST = file(way("way/7", [[-0.01, 0], [0.01, 0]], { name: "Long Road" }));

function site(): ModelState {
  bindModelPacks("streets", CIVIL_SET);
  let m: ModelState = { modelId: "streets", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  m = commit(m, { type: "create_level", levelId: "L1", name: "Site", elevationMm: 0 });
  return commit(m, { type: "set_site_location", location: { latitudeDeg: 0, longitudeDeg: 0, elevationMm: 0, timeZoneOffsetHours: 0 } });
}
const place = (m: ModelState, more: object = {}) =>
  commit(m, { type: IMPORT_STREET_REFERENCE, id: "streets", name: "Nearby streets", geoJson: EAST_WEST, source, radiusMm: 1_000_000, levelId: "L1", ...more });

describe("cutting a street to a circle", () => {
  it("ends the street on the circle, worked by hand", () => {
    // A 3-4-5 triangle: a line 3 m off the centre of a 5 m circle crosses it 4 m each side.
    expect(pathInsideCircle([{ x: -10_000, y: 3000 }, { x: 10_000, y: 3000 }], { x: 0, y: 0 }, 5000)).toEqual([[{ x: -4000, y: 3000 }, { x: 4000, y: 3000 }]]);
  });
  it("keeps both parts of a street that leaves and comes back", () => {
    const parts = pathInsideCircle([{ x: 0, y: 0 }, { x: 9000, y: 0 }, { x: 9000, y: 3000 }, { x: 0, y: 3000 }], { x: 0, y: 0 }, 5000);
    expect(parts).toEqual([[{ x: 0, y: 0 }, { x: 5000, y: 0 }], [{ x: 4000, y: 3000 }, { x: 0, y: 3000 }]]);
  });
  it("leaves out a street that misses or only touches the circle", () => {
    expect(pathInsideCircle([{ x: -10, y: 5000 }, { x: 10, y: 5000 }], { x: 0, y: 0 }, 5000)).toEqual([]);
    expect(pathInsideCircle([{ x: 6000, y: 0 }, { x: 9000, y: 0 }], { x: 0, y: 0 }, 5000)).toEqual([]);
  });
});

describe("reading an extract", () => {
  const read = (geoJson: string, classes?: string[]) => {
    const out = readStreetExtract(geoJson, EQUATOR, 1_000_000, classes);
    if ("problem" in out) throw new Error(out.problem);
    return out;
  };

  it("counts what it leaves out, by reason", () => {
    const inside = [[-0.001, 0], [0.001, 0]];
    const out = read(file(
      way("way/2", inside), way("way/1", inside, { highway: "primary" }), way("way/3", inside, { highway: "proposed" }), way(undefined, inside),
      way("way/4", [[1, 1], [1.001, 1]]), way("way/5", [[0, 0], [500, 0]]), way("way/6", inside, { highway: "footway" }),
      { type: "Feature", id: "node/9", properties: { highway: "crossing" }, geometry: { type: "Point", coordinates: [0, 0] } },
      way("way/2", inside),
    ), ["primary", "residential"]);
    expect(out.streets.map((s) => s.sourceId)).toEqual(["way/1", "way/2"]);
    expect(out.leftOut).toEqual({ outside: 1, notBuilt: 1, otherClass: 1, noId: 1, unreadable: 1 });
  });

  it("keeps good ways alongside malformed classes and distant date-line crossings", () => {
    const inside = [[0, 0], [0.001, 0]];
    const out = read(file(way("way/1", inside, { highway: "   " }), way("way/2", inside, { highway: " primary " }),
      way("way/3", [[179.999, 0], [-179.999, 0]])));
    expect(out.leftOut.unreadable).toBe(2);
    expect(out.streets.map(s => s.roadClass)).toEqual(["primary"]);
  });

  it("draws nearby streets across the date line at the true local distance", () => {
    const out = readStreetExtract(file(way("way/1", [[-179.999, 0], [-179.998, 0]])), { ...EQUATOR, longitudeDeg: 179.999 }, 1_000_000);
    expect(out).toMatchObject({ streets: [{ paths: [[{ x: 222639, y: 0 }, { x: 333958.5, y: 0 }]] }] });
  });

  it("never makes up a width or an elevation", () => {
    const [street] = read(file(way("way/2", [[-0.001, 0, 55], [0.001, 0, 55]], { width: "12", lanes: "4" }))).streets;
    expect(Object.keys(street ?? {}).sort()).toEqual(["paths", "roadClass", "sourceId"]);
    expect(Object.keys(street?.paths[0]?.[0] ?? {})).toEqual(["x", "y"]);
  });

  it("says why a file can't be used", () => {
    const problem = (text: string) => { const out = readStreetExtract(text, EQUATOR, 1_000_000); return "problem" in out ? out.problem : null; };
    expect(problem("{")).toMatch(/isn't valid JSON/);
    expect(problem("[]")).toMatch(/isn't a GeoJSON FeatureCollection/);
    expect(problem(file(way("way/4", [[1, 1], [1.001, 1]])))).toMatch(/No street in the file crosses the circle/);
    expect(problem(file(way("way/2", [[0, 0], [0.001, 0]]), way("way/2", [[0, 0], [0.002, 0]])))).toMatch(/way\/2 twice/);
    expect(problem(file(...Array.from({ length: 501 }, (_, i) => way(`way/${i + 1}`, [[0, 0], [0.001, 0]]))))).toMatch(/501 streets cross the circle\. The most is 500/);
  });

  it("states the flat map's error, worked by hand", () => {
    // tan 45° = 1, so 2 km gives 2,000² / 2 / 6,378,137 m = 0.31357 m.
    expect(flatMapErrorMm(45, 2_000_000)).toBeCloseTo(313.57, 1);
    expect(flatMapErrorMm(0, 2_000_000)).toBe(0);
  });
});

describe("a street reference in the model", () => {
  it("is placed from the site's location, cut to the radius, with its source kept", () => {
    const [ref] = evaluateStreetReferences(place(site()));
    expect(ref).toMatchObject({ id: "streets", source, surveyed: false, status: "current", streetCount: 1 });
    // 0.01° of longitude on the equator is 6,378,137 x pi / 18,000 = 1,113.2 m, so both ends are cut at 1 km.
    expect(ref?.streets[0]?.paths).toEqual([[{ x: -1_000_000, y: 0 }, { x: 1_000_000, y: 0 }]]);
    expect(ref?.lengthMm).toBeCloseTo(2_000_000, 3);
  });

  it("goes out of date when the site moves, and is current again after another import", () => {
    let m = place(site());
    m = commit(m, { type: "set_site_location", location: { latitudeDeg: 0.001, longitudeDeg: 0, elevationMm: 0, timeZoneOffsetHours: 0 } });
    expect(evaluateStreetReferences(m)[0]?.status).toBe("site_changed");
    expect(() => place(m)).toThrow(/already exists/);
    m = place(m, { replace: true });
    expect(evaluateStreetReferences(m)).toHaveLength(1);
    expect(evaluateStreetReferences(m)[0]?.status).toBe("current");
  });

  it("refreshes geometry without resetting the project organization or phase history", () => {
    const original = place(site());
    const metadata = { group: "roads", phaseCreated: "existing", phaseDemolished: "remove",
      partition: { level: "Site", zone: "East", discipline: "civil" } };
    const organized = { ...original, elements: { ...original.elements, streets: { ...original.elements.streets!, ...metadata } } } as ModelState;
    const moved = commit(organized, { type: "set_site_location", location: { latitudeDeg: 0.001, longitudeDeg: 0, elevationMm: 0, timeZoneOffsetHours: 0 } });
    const refreshed = place(moved, { replace: true, levelId: undefined });
    expect(refreshed.elements.streets).toMatchObject({ ...metadata, levelId: "L1", placedWith: { latitudeDeg: 0.001 } });
  });

  it("isn't a feature line, so grading can't take it for ground", () => {
    expect(readFeatureLines(place(site()).elements).featureLines).toEqual([]);
  });

  it("prints its streets, names and credit on a civil plan only", () => {
    const m = place(site());
    const el = m.elements.streets;
    const draw = (discipline?: string) => STREET_REFERENCE_KIND_ROW.planGraphics?.(el!, { elements: m.elements, scale: 1000, levelId: "L1", detail: "medium", drawing: "plan", ...(discipline ? { discipline } : {}) } as never);
    const texts = draw("civil")?.flatMap((g) => (g.form === "text" ? [g.text] : []));
    expect(texts).toEqual(["LONG ROAD", "© Made-up map, Apache-2.0, 2026-12-01. Reference only, not surveyed."]);
    expect(draw("electrical")).toEqual([]);
  });

  it.each([
    [{ source: { ...source, extractedOn: "2026-02-30" } }, /credit, license and extract date/],
    [{ source: { ...source, attribution: " " } }, /credit, license and extract date/],
    [{ radiusMm: 2_000_001 }, /radius of up to/],
  ])("refuses %j", (more, message) => {
    const m = site();
    const out = planCommit(m, [], {
      idempotencyKey: "x", baseRevision: m.revision, actor: { id: "agent:test", name: "Test", kind: "agent" },
      command: { type: IMPORT_STREET_REFERENCE, id: "streets", name: "Nearby streets", geoJson: EAST_WEST, source, radiusMm: 1000, ...more } as never,
    }, () => "2026-12-28T00:00:00.000Z");
    expect(out.ok ? "" : out.error.message).toMatch(message);
  });

  it("needs the site's location", () => {
    bindModelPacks("streets", CIVIL_SET);
    const empty: ModelState = { modelId: "streets", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
    expect(() => place(empty, { levelId: undefined })).toThrow(/Set the site's latitude and longitude first/);
  });

  it("lists the source and each street on a sheet, and says when the site has moved", () => {
    const rows = (m: ModelState) => {
      const out = withPackSet(CIVIL_SET, () => STREET_REFERENCE_SHEET.build(m, { options: { referenceId: "streets" } }));
      if ("refused" in out) throw new Error(out.refused);
      return JSON.stringify(out.sections);
    };
    const m = place(site());
    expect(rows(m)).toContain("way/7");
    expect(rows(m)).toContain("Same location as when placed");
    expect(rows(commit(m, { type: "set_site_location", location: { latitudeDeg: 0.001, longitudeDeg: 0, elevationMm: 0, timeZoneOffsetHours: 0 } }))).toContain("Moved since");
  });
});
