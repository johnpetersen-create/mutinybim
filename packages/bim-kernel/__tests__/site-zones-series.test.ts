// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { DEFAULT_SETTINGS, asRevision, executeCommand, withUpgradePolicy, type Command, type ModelState } from "../src";
import {
  SITE_ZONES_GEOJSON_TARGET, SITE_ZONE_FROM_KEY, SITE_ZONE_KEY, SITE_ZONE_STAGE_KEY, SITE_ZONE_TO_KEY,
  readSiteZones, readSiteZonesGeoJson, siteZoneInForce, siteZoneSeries, siteZoneStageWindow, siteZoneWindowProblems,
} from "../src/formats";

/**
 * #2283, next step: a zone's window can follow a construction stage's planned
 * dates, and the zones in force are read period by period over the 4D
 * schedule.
 */

const square = (x: number, y: number, s: number) => [{ x, y }, { x: x + s, y }, { x: x + s, y: y + s }, { x, y: y + s }];

function run(model: ModelState, cmds: readonly Command[]): ModelState {
  let m = model;
  for (const c of cmds) {
    const r = withUpgradePolicy(() => true, () => executeCommand(m, c));
    if (!r.ok) throw new Error(`${c.type}: ${r.error.message}`);
    m = r.model;
  }
  return m;
}

const mark = (ids: string[], kind: string, extra: Record<string, unknown> = {}): Command =>
  ({ type: "set_element_values", elementIds: ids, values: { [SITE_ZONE_KEY]: kind, ...extra } }) as Command;

function site(extra: readonly Command[] = []): ModelState {
  const empty: ModelState = { modelId: "zone-series", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  return run(empty, [
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    { type: "create_level", levelId: "L2", name: "Level 2", elevationMm: 4000 },
    { type: "create_element", elementId: "slab-1", kind: "slab", levelId: "L1", size: { thicknessMm: 200 }, placement: { kind: "area", outline: square(0, 0, 20_000) } },
    { type: "add_construction_stage", stageId: "st-dig", name: "Excavation", order: 1, plannedStart: "2027-01-04", plannedFinish: "2027-01-29" },
    { type: "add_construction_stage", stageId: "st-steel", name: "Steel erection", order: 2, plannedStart: "2027-02-01", plannedFinish: "2027-03-31" },
    { type: "add_construction_stage", stageId: "st-tbd", name: "Fit-out (not dated)", order: 3 },
    // A milestone is a date, not work on site: it starts no period.
    { type: "add_construction_stage", stageId: "ms-top", name: "Topping out", kind: "milestone", order: 4, plannedStart: "2027-03-15", plannedFinish: "2027-03-15" },
    { type: "create_zone", zoneId: "z-pit", name: "Excavation edge", purpose: "firm:site_logistics", outline: { levelId: "L1", outline: square(25_000, 0, 5_000) } } as Command,
    { type: "create_zone", zoneId: "z-crane", name: "Crane swing", purpose: "firm:site_logistics", outline: { levelId: "L1", outline: square(32_000, 0, 8_000), topMm: 30_000 } } as Command,
    { type: "create_zone", zoneId: "z-muster", name: "Muster point", purpose: "firm:site_logistics", outline: { levelId: "L1", outline: square(-6_000, -6_000, 2_000) } } as Command,
    mark(["z-pit"], "restricted", { [SITE_ZONE_STAGE_KEY]: "st-dig" }),
    mark(["z-crane"], "restricted", { [SITE_ZONE_STAGE_KEY]: "st-steel" }),
    mark(["z-muster"], "muster"),
    mark(["slab-1"], "level_boundary"),
    ...extra,
  ]);
}

describe("site safety zones that follow a construction stage", () => {
  it("take the stage's planned dates as their window and name the stage", () => {
    const { features, skipped } = readSiteZones(site());
    expect(skipped).toEqual([]);
    const pit = features.find((f) => f.id === "z-pit")!;
    expect(pit.window).toEqual({ from: "2027-01-04", to: "2027-01-29" });
    expect(pit.stage).toEqual({ id: "st-dig", name: "Excavation" });
    expect(features.find((f) => f.id === "z-muster")?.stage).toBeUndefined();
  });

  it("move when the stage's planned dates move", () => {
    const moved = run(site(), [{ type: "edit_construction_stage", stageId: "st-dig", plannedStart: "2027-01-11", plannedFinish: "2027-02-05" } as Command]);
    expect(readSiteZones(moved).features.find((f) => f.id === "z-pit")?.window).toEqual({ from: "2027-01-11", to: "2027-02-05" });
  });

  it("are named in skipped, never exported with a guess, when the stage is gone, undated, or the zone also has its own window", () => {
    const m = site([
      mark(["z-pit"], "restricted", { [SITE_ZONE_STAGE_KEY]: "st-tbd" }),
      mark(["z-crane"], "restricted", { [SITE_ZONE_FROM_KEY]: "2027-02-01" }),
      mark(["z-muster"], "muster", { [SITE_ZONE_STAGE_KEY]: "st-gone" }),
    ]);
    const { features, skipped } = readSiteZones(m);
    expect(features.map((f) => f.id)).toEqual(["level-boundary:L1"]);
    expect(skipped).toEqual([
      expect.stringMatching(/Crane swing \(z-crane\): it has both its own window and site_safety\.stage; keep one\. Nothing was exported/),
      expect.stringMatching(/Muster point \(z-muster\): its construction stage st-gone is gone\. Nothing was exported/),
      expect.stringMatching(/Excavation edge \(z-pit\): its construction stage Fit-out \(not dated\) has no planned start and finish\. Nothing was exported/),
    ]);
  });

  it("write the stage into the zone file next to the window", () => {
    const model = run(site(), [
      { type: "set_site_crs", crs: { crsCode: "EPSG:25832", crsLabel: "ETRS89 / UTM zone 32N", horizontalDatum: "ETRS89", verticalDatum: "DHHN2016", linearUnit: "m", gridScaleFactor: 0.9996 } },
      { type: "set_project_origin", mode: "relocate_project", shared: { eastWest: 500_000_000, northSouth: 5_400_000_000, elevation: 42_000 } },
    ]);
    const zones = readSiteZones(model).features;
    const out = SITE_ZONES_GEOJSON_TARGET.write({ model, project: { id: "z", name: "Z" }, timeStamp: "2027-01-01T00:00:00Z", scope: { kind: "model" }, options: { zones } }) as { bytes: Uint8Array };
    const back = readSiteZonesGeoJson(new TextDecoder().decode(out.bytes));
    const crane = back.features.find((f) => f.id === "z-crane")!;
    expect(crane.properties).toMatchObject({ from: "2027-02-01", to: "2027-03-31", stage: "Steel erection", stage_id: "st-steel" });
    expect(back.features.find((f) => f.id === "z-muster")?.properties).not.toHaveProperty("stage");
  });
});

describe("siteZoneSeries", () => {
  it("steps through the days the zones in force or the stages on site change, joining periods that don't differ", () => {
    const m = site();
    const { features } = readSiteZones(m);
    const series = siteZoneSeries(m, features);
    expect(series.map((p) => [p.from, p.until, p.stages.map((s) => s.name), p.featureIds])).toEqual([
      [null, "2027-01-03", [], ["z-muster", "level-boundary:L1"]],
      ["2027-01-04", "2027-01-29", ["Excavation"], ["z-pit", "z-muster", "level-boundary:L1"]],
      // The weekend between the two stages: only the zones in force all the time.
      ["2027-01-30", "2027-01-31", [], ["z-muster", "level-boundary:L1"]],
      ["2027-02-01", "2027-03-31", ["Steel erection"], ["z-crane", "z-muster", "level-boundary:L1"]],
      ["2027-04-01", null, [], ["z-muster", "level-boundary:L1"]],
    ]);
  });

  it("covers each day a window of date-times touches, and joins back-to-back periods with the same zones", () => {
    const m = site([mark(["z-muster"], "muster", { [SITE_ZONE_FROM_KEY]: "2027-01-29T16:00Z", [SITE_ZONE_TO_KEY]: "2027-02-01T07:00Z" })]);
    const { features } = readSiteZones(m);
    expect(siteZoneInForce(features.find((f) => f.id === "z-muster")!, "2027-01-29")).toBe(true);
    expect(siteZoneInForce(features.find((f) => f.id === "z-muster")!, "2027-02-02")).toBe(false);
    const series = siteZoneSeries(m, features);
    const day = (d: string) => series.find((p) => (p.from === null || p.from <= d) && (p.until === null || d <= p.until))!;
    expect(day("2027-01-29").featureIds).toEqual(["z-pit", "z-muster", "level-boundary:L1"]);
    expect(day("2027-01-30").featureIds).toEqual(["z-muster", "level-boundary:L1"]);
    expect(day("2027-02-01").featureIds).toEqual(["z-crane", "z-muster", "level-boundary:L1"]);
    expect(day("2027-02-02").featureIds).toEqual(["z-crane", "level-boundary:L1"]);
  });

  it("limits the series to a stretch of days, with no opening period, and refuses a bad range in words", () => {
    const m = site();
    const { features } = readSiteZones(m);
    expect(siteZoneSeries(m, features, { from: "2027-01-20", to: "2027-02-10" }).map((p) => [p.from, p.until, p.featureIds.length])).toEqual([
      ["2027-01-20", "2027-01-29", 3],
      ["2027-01-30", "2027-01-31", 2],
      ["2027-02-01", "2027-02-10", 3],
    ]);
    expect(() => siteZoneSeries(m, features, { from: "2027-02-30" })).toThrow(/isn't a date/);
    expect(() => siteZoneSeries(m, features, { from: "2027-03-01", to: "2027-02-01" })).toThrow(/ends \(2027-02-01\) before it starts/);
  });

  it("is empty when nothing is dated: every zone is in force all the time", () => {
    const empty: ModelState = { modelId: "undated", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
    const m = run(empty, [
      { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
      { type: "create_zone", zoneId: "z", name: "Yard", purpose: "firm:site_logistics", outline: { levelId: "L1", outline: square(0, 0, 4_000) } } as Command,
      mark(["z"], "hazard"),
    ]);
    expect(siteZoneSeries(m, readSiteZones(m).features)).toEqual([]);
  });

  it("exports a one-day stage as a single inclusive calendar day", () => {
    const model = run(site(), [
      { type: "edit_construction_stage", stageId: "st-steel", plannedFinish: "2027-02-01" },
      { type: "set_site_crs", crs: { crsCode: "EPSG:25832", crsLabel: "ETRS89 / UTM zone 32N", horizontalDatum: "ETRS89", verticalDatum: "DHHN2016", linearUnit: "m", gridScaleFactor: 0.9996 } },
      { type: "set_project_origin", mode: "relocate_project", shared: { eastWest: 500_000_000, northSouth: 5_400_000_000, elevation: 42_000 } },
    ]);
    const zones = readSiteZones(model).features;
    const crane = zones.find((f) => f.id === "z-crane")!;
    expect(["2027-01-31", "2027-02-01", "2027-02-02"].map((day) => siteZoneInForce(crane, day))).toEqual([false, true, false]);
    const when = siteZoneSeries(model, zones).filter((p) => p.featureIds.includes(crane.id));
    expect(when).toEqual([expect.objectContaining({ from: "2027-02-01", until: "2027-02-01" })]);
    const out = SITE_ZONES_GEOJSON_TARGET.write({ model, project: { id: "z", name: "Z" }, timeStamp: "2027-01-01T00:00:00Z", scope: { kind: "model" }, options: { zones } }) as { bytes: Uint8Array };
    const back = readSiteZonesGeoJson(new TextDecoder().decode(out.bytes));
    expect(back.features.find((f) => f.id === crane.id)?.properties).toMatchObject({ from: "2027-02-01", to: "2027-02-01", stage_id: "st-steel" });
    expect(siteZoneWindowProblems({ from: "2027-02-01T08:00Z", to: "2027-02-01T08:00Z" })).toHaveLength(1);
  });

  it("keeps zones in force up to an end date before the first planned change", () => {
    const m = site();
    const { features } = readSiteZones(m);
    expect(siteZoneSeries(m, features, { to: "2027-01-03" })).toEqual([
      { from: null, until: "2027-01-03", stages: [], featureIds: ["z-muster", "level-boundary:L1"] },
    ]);
  });

  it("skips a soft-deleted stage and its zone without dropping neighboring live stages", () => {
    const live = site();
    const dig = live.elements["st-dig"];
    if (dig?.kind !== "construction_stage") throw new Error("Missing live stage");
    const tombstone = { ...dig, deleted: true };
    const removed = { ...live, elements: { ...live.elements, "st-dig": tombstone } };
    expect(siteZoneStageWindow(live.elements, "st-dig")).toMatchObject({ window: { from: "2027-01-04", to: "2027-01-29" } });
    expect(siteZoneStageWindow(removed.elements, "st-dig")).toEqual({ problem: "its construction stage st-dig is gone" });
    const { features, skipped } = readSiteZones(removed);
    expect(skipped).toContainEqual(expect.stringMatching(/z-pit.*st-dig is gone/));
    expect(features.map((f) => f.id)).not.toContain("z-pit");
    expect(features.find((f) => f.id === "z-crane")?.stage?.id).toBe("st-steel");
    expect(siteZoneSeries(removed, features).flatMap((p) => p.stages.map((s) => s.id))).toEqual(["st-steel"]);
  });

  it("never gives a zone and a level boundary the same id, so a period finds each one's own outline", () => {
    // A real hazard can have the same id as a generated level boundary.
    const m = site([
      { type: "create_level", levelId: "L0", name: "Basement", elevationMm: -4000 },
      { type: "create_zone", zoneId: "level-boundary:L1", name: "Hoist base", purpose: "firm:site_logistics", outline: { levelId: "L1", outline: square(50_000, 0, 3_000) } } as Command,
      mark(["level-boundary:L1"], "hazard", { [SITE_ZONE_STAGE_KEY]: "st-dig" }),
    ]);
    const { features, skipped } = readSiteZones(m);
    expect(skipped).toEqual([]);
    const ids = features.map((f) => f.id);
    expect(new Set(ids).size).toBe(ids.length);
    const hoist = features.find((f) => f.name === "Hoist base")!;
    const boundary = features.find((f) => f.kind === "level_boundary")!;
    expect(hoist.id).toBe("level-boundary:L1");
    expect(boundary.id).toBe("level-boundary:L1~2");
    expect(boundary.sourceIds).toEqual(["slab-1"]);
    // The hoist base follows the excavation; the boundary is in force all the time.
    const series = siteZoneSeries(m, features);
    const dig = series.find((p) => p.from === "2027-01-04")!;
    const byId = new Map(features.map((f) => [f.id, f]));
    expect(dig.featureIds.map((id) => byId.get(id)?.name)).toEqual(["Excavation edge", "Hoist base", "Muster point", "Level 1 boundary"]);
    expect(series[0]!.featureIds.map((id) => byId.get(id)?.sourceIds)).toEqual([["z-muster"], ["slab-1"]]);
    // The file takes both: no repeated id to refuse.
    const model = run(m, [
      { type: "set_site_crs", crs: { crsCode: "EPSG:25832", crsLabel: "ETRS89 / UTM zone 32N", horizontalDatum: "ETRS89", verticalDatum: "DHHN2016", linearUnit: "m", gridScaleFactor: 0.9996 } },
      { type: "set_project_origin", mode: "relocate_project", shared: { eastWest: 500_000_000, northSouth: 5_400_000_000, elevation: 42_000 } },
    ]);
    const zones = readSiteZones(model).features.filter((f) => dig.featureIds.includes(f.id));
    const out = SITE_ZONES_GEOJSON_TARGET.write({ model, project: { id: "z", name: "Z" }, timeStamp: "2027-01-01T00:00:00Z", scope: { kind: "model" }, options: { zones } }) as { bytes: Uint8Array };
    const back = readSiteZonesGeoJson(new TextDecoder().decode(out.bytes));
    expect(back.features.map((f) => f.id)).toEqual(["z-pit", "level-boundary:L1", "z-muster", "level-boundary:L1~2"]);
  });

  it("reserves all authored ids before choosing a suffix, independent of input order", () => {
    const ids = ["level-boundary:L1", "level-boundary:L1~2"];
    for (const order of [ids, [...ids].reverse()]) {
      const m = site([
        ...order.map((zoneId, i) => ({ type: "create_zone", zoneId, name: zoneId, purpose: "firm:site_logistics",
          outline: { levelId: "L1", outline: square(50_000 + i * 5_000, 0, 3_000) } } as Command)),
        mark(ids, "hazard", { [SITE_ZONE_STAGE_KEY]: "st-dig" }),
      ]);
      const { features } = readSiteZones(m);
      expect(features.find((f) => f.kind === "level_boundary")?.id).toBe("level-boundary:L1~3");
      expect(features.map((f) => f.id)).toEqual(expect.arrayContaining(ids));
    }
  });

  it("keeps the ids of the zones that don't clash as they were", () => {
    const { features } = readSiteZones(site());
    expect(features.map((f) => f.id)).toEqual(["z-crane", "z-pit", "z-muster", "level-boundary:L1"]);
  });
});
