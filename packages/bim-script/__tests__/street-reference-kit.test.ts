// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, withUpgradePolicy, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { building, civil, defineScript, runScript, sliceModel, units, type CivilStreetReferenceSpec, type ScriptDefinition, type ScriptOutput } from "@permitzip/bim-script";
import { serverProtocol } from "@permitzip/bim-sync";
import { searchReference } from "../src/reference";
import example from "../examples/street-reference";

installFirstPartyAddOns();
const empty: ModelState = { modelId: "street-reference-kit", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
async function run(script: ScriptDefinition): Promise<ScriptOutput> {
  const slice = sliceModel(empty, script.manifest.reads, [], serverProtocol().features);
  return withUpgradePolicy(() => true, () => runScript(script, { slice, values: {}, scriptHash: "sha256:street-reference-kit" }));
}
const spec = {
  id: "s", name: "Streets", radius: units.m(500), source: { attribution: "Made up", license: "Apache-2.0", extractedOn: "2026-12-01" },
  geoJson: { type: "FeatureCollection", features: [{ type: "Feature", id: "way/1", properties: { highway: "residential" }, geometry: { type: "LineString", coordinates: [[0, 0], [0.001, 0]] } }] },
};
const asking = (more: object, latitudeDeg = 0) => defineScript({
  kind: "layout", reads: { all: true }, parameters: {},
  run(ctx) {
    building.setSiteLocation(ctx, { location: { latitudeDeg, longitudeDeg: 0, elevation: units.m(0), timeZoneOffsetHours: 0 } });
    civil.importStreetReference(ctx, { ...spec, ...more } as CivilStreetReferenceSpec);
    ctx.report("read", civil.streetReferences(ctx).map((r) => ({ ...r, metres: r.streets.map((s) => units.in_(s.length, "m")) })));
  },
});

describe("civil.importStreetReference", () => {
  it.each(["import streets from openstreetmap", "osm road centerline"])("is found by %s", (query) => {
    expect(searchReference(query, 5).map((h) => h.name)).toContain("civil.importStreetReference");
  });

  it("runs its example: placed, out of date when the site moves, current again", async () => {
    const reports = ((await run(example)).report ?? []).map((r) => r.value);
    expect(reports[0]).toMatchObject({ streets: [{ id: "way/1001" }, { id: "way/1002" }, { id: "way/1003", name: null }], leftOut: { notBuilt: 1 }, surveyed: false });
    expect(reports[1]).toEqual({ before: "site_changed", afterImportingAgain: "current" });
  });

  it("reads a street back with its length and source", async () => {
    const [ref] = (await run(asking({}))).report?.[0]?.value as { source: object; metres: number[]; streets: { sourceId: string }[] }[];
    expect(ref).toMatchObject({ source: spec.source, streets: [{ sourceId: "way/1", name: null }] });
    // 0.001° on the equator: 6,378,137 x pi / 180,000 = 111.32 m.
    expect(ref?.metres[0]).toBeCloseTo(111.32, 2);
  });

  it("refuses in plain words", async () => {
    await expect(run(asking({ width: 7 }))).rejects.toThrow(/width/);
    await expect(run(asking({ geoJson: "{" }))).rejects.toThrow(/isn't valid JSON/);
    await expect(run(asking({ source: { ...spec.source, extractedOn: "last week" } }))).rejects.toThrow(/extract date/);
  });
});
