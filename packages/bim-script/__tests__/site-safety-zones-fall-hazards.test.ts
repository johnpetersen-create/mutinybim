// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { DEFAULT_SETTINGS, asRevision, executeCommand, gatedRecordFeatures, lengthText, unitSystemOf, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { SITE_ZONES_GEOJSON_TARGET, exportTo, layoutBasisOf, layoutPointFromSite, readSiteZonesGeoJson } from "@permitzip/bim-kernel/formats";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { civil, defineScript, documents, parseScriptOutput, runScript, sliceModel, units, type ScriptContext } from "../src";

/** #2283 Later Step 2: fall-hazard edges (#2280) exported as GeoJSON hazard lines via civil.safetyZones / civil.safetyZoneSeries. */

const square = (x: number, y: number, s: number) => [
  { x, y }, { x: x + s, y }, { x: x + s, y: y + s }, { x, y: y + s },
];

const METRIC_SURVEY: readonly Command[] = [
  { type: "set_site_crs", crs: { crsCode: "EPSG:25832", crsLabel: "ETRS89 / UTM zone 32N", horizontalDatum: "ETRS89", verticalDatum: "DHHN2016", linearUnit: "m", gridScaleFactor: 0.9996 } },
  { type: "set_project_origin", mode: "relocate_project", shared: { eastWest: 500_000_000, northSouth: 5_400_000_000, elevation: 42_000 } },
  { type: "set_true_north", angleDeg: 25 } as Command,
];

function applyAll(base: ModelState, cmds: readonly Command[]): ModelState {
  let m = base;
  for (const c of cmds) {
    const r = withUpgradePolicy(() => true, () => executeCommand(m, c));
    if (!r.ok) throw new Error(`${c.type}: ${r.error.message}`);
    m = r.model;
  }
  return m;
}

function buildDeckModel(opts: { guardNorth?: boolean; guardHeightMm?: number; staged?: boolean; survey?: boolean } = {}): ModelState {
  const empty: ModelState = { modelId: "fall-hazard-zones", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const cmds: Command[] = [
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    { type: "create_level", levelId: "L2", name: "Level 2", elevationMm: 4_000 },
    // Ground landing slab extending past L2 on all sides so the drop is 4000 mm everywhere.
    { type: "create_element", elementId: "slab-l1", kind: "slab", levelId: "L1", size: { thicknessMm: 200 }, placement: { kind: "area", outline: square(-4_000, -4_000, 18_000) } },
    // Upper deck 10 m x 10 m at L2 (top at z = 4000 mm).
    { type: "create_element", elementId: "slab-l2", kind: "slab", levelId: "L2", name: "Upper Deck", size: { thicknessMm: 200 }, placement: { kind: "area", outline: square(0, 0, 10_000) } } as Command,
    // Guard south, east, and west edges with 1200 mm high walls on L2; leave north edge (y = 10000) open or conditionally guarded.
    { type: "create_element", elementId: "w-south", kind: "wall", levelId: "L2", placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 10_000, y: 0 } }, size: { thicknessMm: 200, heightMm: 1_200 } } as Command,
    { type: "create_element", elementId: "w-east", kind: "wall", levelId: "L2", placement: { kind: "line", start: { x: 10_000, y: 0 }, end: { x: 10_000, y: 10_000 } }, size: { thicknessMm: 200, heightMm: 1_200 } } as Command,
    { type: "create_element", elementId: "w-west", kind: "wall", levelId: "L2", placement: { kind: "line", start: { x: 0, y: 10_000 }, end: { x: 0, y: 0 } }, size: { thicknessMm: 200, heightMm: 1_200 } } as Command,
    // Marked muster zone on L1 so mixed polygon + point + line GeoJSON is tested together.
    { type: "create_zone", zoneId: "z-muster", name: "Muster M-1", purpose: "firm:site_logistics", outline: { levelId: "L1", outline: square(-3_000, -3_000, 2_000) } } as Command,
    { type: "set_element_values", elementIds: ["z-muster"], values: { "site_safety.zone": "muster" } } as Command,
  ];
  if (opts.guardNorth) {
    cmds.push({
      type: "create_element", elementId: "w-north", kind: "wall", levelId: "L2",
      placement: { kind: "line", start: { x: 10_000, y: 10_000 }, end: { x: 0, y: 10_000 } },
      size: { thicknessMm: 200, heightMm: opts.guardHeightMm ?? 1_200 },
    } as Command);
  }
  if (opts.staged) {
    cmds.push(
      { type: "add_construction_stage", stageId: "st-deck", name: "Deck pour", order: 1, plannedStart: "2027-01-05", plannedFinish: "2027-01-25" },
      { type: "add_construction_stage", stageId: "st-guard", name: "Perimeter walls", order: 2, plannedStart: "2027-02-01", plannedFinish: "2027-02-20" },
      { type: "set_construction_stage", elementIds: ["slab-l2", "w-south", "w-east", "w-west"], stageId: "st-deck" },
      ...(opts.guardNorth ? [{ type: "set_construction_stage", elementIds: ["w-north"], stageId: "st-guard" } as Command] : []),
    );
  }
  if (opts.survey !== false) cmds.push(...METRIC_SURVEY);
  return applyAll(empty, cmds);
}

const FEATURES = () => [...new Set([...Object.values(PROTOCOL_FEATURES), ...gatedRecordFeatures()])];

async function exec(model: ModelState, reads: Parameters<typeof sliceModel>[1], body: (ctx: ScriptContext) => void) {
  const script = defineScript({
    kind: "layout",
    reads,
    parameters: {},
    run(ctx) {
      ctx.note({ publicNote: "Fall hazard lines test." });
      body(ctx);
      ctx.report("done", true);
    },
  });
  const slice = sliceModel(model, reads, [], FEATURES());
  return runScript(script, { slice, values: {}, scriptHash: "sha256:fall-hazard-lines" });
}

describe("site safety zones fall-hazard lines (#2283)", () => {
  beforeAll(() => installFirstPartyAddOns());

  it("exports unguarded fall-hazard edges as GeoJSON LineStrings in the saved projected CRS alongside marked zones", async () => {
    const m = buildDeckModel({ guardNorth: false });
    const out = await exec(m, { all: true }, (ctx) => {
      const zones = civil.safetyZones(ctx, {
        fallHazards: { guardHeight: units.in(42), minDrop: units.in(30) },
      });
      expect(zones.skipped).toEqual([]);
      expect(zones.basisProblem).toBeUndefined();
      const lineZones = zones.items.filter((z) => (z.lines?.length ?? 0) > 0);
      expect(lineZones).toHaveLength(1);
      const fh = lineZones[0]!;
      expect(fh).toMatchObject({
        id: "fall-hazard:slab-l2:fh-1",
        kind: "hazard",
        levelId: "L2",
        levelName: "Level 2",
        polygons: [],
        bottomMm: 0,
        topMm: 4_000,
        sourceIds: ["slab-l2"],
      });
      expect(fh.name).toContain("FH-1");
      expect(fh.name).toContain("no guard");
      expect(fh.name).toContain(`${lengthText(4_000, unitSystemOf(m))} drop`);
      expect(fh.lines).toHaveLength(1);
      expect(fh.lines![0]).toHaveLength(2);
      expect(fh.site).not.toBeNull();
      expect(fh.site!.bottom).toBe(42);
      expect(fh.site!.top).toBe(46);

      documents.exportModel(ctx, {
        format: "site-zones-geojson",
        zones,
        fileName: "site-zones-fall-hazards.geojson",
        label: "Site safety zones with fall-hazard lines",
      });
    });

    // Must pass strict output envelope validation (runner -> host contract).
    const reparsed = parseScriptOutput(JSON.parse(JSON.stringify(out)));
    if (reparsed.kind !== "edits") throw new Error(`Expected edits, got ${reparsed.kind}`);
    expect(reparsed.exports).toHaveLength(1);
    const req = reparsed.exports![0]!;
    expect(req.target).toBe("site-zones-geojson");
    expect(req.zones?.map((z) => [z.id, z.kind, z.polygons.length, z.lines?.length ?? 0])).toEqual([
      ["fall-hazard:slab-l2:fh-1", "hazard", 0, 1],
      ["z-muster", "muster", 1, 0],
    ]);

    // Host GeoJSON export writes Point for muster and LineString for the unguarded edge in EPSG:25832.
    const written = exportTo(SITE_ZONES_GEOJSON_TARGET.id, {
      model: m,
      project: { id: "fh", name: "Fall Hazards" },
      timeStamp: "2027-01-01T00:00:00Z",
      scope: { kind: "model" },
      fileName: req.fileName,
      options: { zones: req.zones },
    });
    expect(written.row.counts).toEqual({ zones: 2, restricted: 0, hazard: 1, muster: 1, level_boundary: 0 });
    const file = readSiteZonesGeoJson(new TextDecoder().decode(written.bytes));
    expect(file.crs).toBe("urn:ogc:def:crs:EPSG::25832");
    expect(file.revision).toBe(m.revision);
    const lineFeature = file.features.find((f) => f.id === "fall-hazard:slab-l2:fh-1")!;
    expect(lineFeature.geometry.type).toBe("LineString");
    expect(lineFeature.properties).toMatchObject({ kind: "hazard", level: "Level 2", bottom: 42, top: 46, source_ids: ["slab-l2"] });
    const found = layoutBasisOf(m);
    if ("problem" in found) throw new Error(found.problem);
    const coords = lineFeature.geometry.coordinates as readonly (readonly [number, number])[];
    const back0 = layoutPointFromSite(found.basis, { easting: coords[0]![0], northing: coords[0]![1], elevation: 0 });
    const back1 = layoutPointFromSite(found.basis, { easting: coords[1]![0], northing: coords[1]![1], elevation: 0 });
    // Both endpoints lie on the north edge (y = 10000 mm) of slab-l2.
    expect(Math.abs(back0.y - 10_000)).toBeLessThan(1);
    expect(Math.abs(back1.y - 10_000)).toBeLessThan(1);
    expect(Math.hypot(back1.x - back0.x, back1.y - back0.y)).toBeGreaterThan(9_000);
  });

  it("drops the hazard line when guarded to height and reports low guards when below threshold", async () => {
    const guarded = buildDeckModel({ guardNorth: true, guardHeightMm: 1_200 });
    await exec(guarded, { all: true }, (ctx) => {
      const zones = civil.safetyZones(ctx, { fallHazards: { guardHeight: units.in(42), minDrop: units.in(30) } });
      expect(zones.items.filter((z) => (z.lines?.length ?? 0) > 0)).toEqual([]);
      expect(zones.items.map((z) => z.id)).toEqual(["z-muster"]);
    });

    const lowGuard = buildDeckModel({ guardNorth: true, guardHeightMm: 600 });
    await exec(lowGuard, { all: true }, (ctx) => {
      const zones = civil.safetyZones(ctx, { fallHazards: { guardHeight: units.in(42), minDrop: units.in(30) } });
      const lines = zones.items.filter((z) => (z.lines?.length ?? 0) > 0);
      expect(lines).toHaveLength(1);
      expect(lines[0]!.name).toContain(`low guard ${lengthText(600, unitSystemOf(lowGuard))}`);
    });
  });

  it("scopes construction-only fall-hazard edges to their stage dates in safetyZones and safetyZoneSeries", async () => {
    const staged = buildDeckModel({ guardNorth: true, guardHeightMm: 1_200, staged: true });
    await exec(staged, { all: true }, (ctx) => {
      const all = civil.safetyZones(ctx, { fallHazards: { guardHeight: units.in(42), minDrop: units.in(30) } });
      const line = all.items.find((z) => (z.lines?.length ?? 0) > 0)!;
      expect(line).toMatchObject({
        id: "fall-hazard:slab-l2:fh-1",
        kind: "hazard",
        window: { from: "2027-01-05", to: "2027-02-20" },
        stage: { id: "st-deck", name: "Deck pour" },
      });
      expect(line.name).toContain("construction only");

      // Timing filter works cleanly.
      const permanentOnly = civil.safetyZones(ctx, { fallHazards: { guardHeight: units.in(42), minDrop: units.in(30), timing: ["permanent"] } });
      expect(permanentOnly.items.filter((z) => (z.lines?.length ?? 0) > 0)).toEqual([]);
      const constructionOnly = civil.safetyZones(ctx, { fallHazards: { guardHeight: units.in(42), minDrop: units.in(30), timing: ["construction_only"] } });
      expect(constructionOnly.items.filter((z) => (z.lines?.length ?? 0) > 0)).toHaveLength(1);

      // Series includes the construction-only edge during Deck pour + Perimeter walls, then drops it once guarded.
      const series = civil.safetyZoneSeries(ctx, { fallHazards: { guardHeight: units.in(42), minDrop: units.in(30) } });
      const activeDuringDeck = series.periods.find((p) => p.from === "2027-01-05");
      const afterGuard = series.periods.find((p) => p.from === "2027-02-21");
      expect(activeDuringDeck?.items.map((z) => z.id)).toContain("fall-hazard:slab-l2:fh-1");
      expect(afterGuard?.items.map((z) => z.id)).not.toContain("fall-hazard:slab-l2:fh-1");
    });
  });

  it("fails closed on missing thresholds, unknown options, mismatched include, incomplete reads, and missing survey basis", async () => {
    const m = buildDeckModel({ guardNorth: false });
    await exec(m, { all: true }, (ctx) => {
      expect(() => civil.safetyZones(ctx, { fallHazards: {} as never })).toThrow(/guardHeight/);
      expect(() => civil.safetyZones(ctx, { fallHazards: { guardHeight: units.in(42) } as never })).toThrow(/minDrop/);
      expect(() => civil.safetyZones(ctx, { fallHazards: { guardHeight: units.in(42), minDrop: units.in(30), extraKey: 1 } as never })).toThrow(/extraKey/);
      expect(() => civil.safetyZones(ctx, { include: ["muster"], fallHazards: { guardHeight: units.in(42), minDrop: units.in(30) } })).toThrow(/fallHazards produces "hazard"/);
      expect(() => civil.safetyZones(ctx, { fallHazards: { guardHeight: units.in(42), minDrop: units.in(30), timing: ["temporary" as never] } })).toThrow(/fallHazards\.timing/);
    });

    // Incomplete reads refused when fallHazards is requested.
    await exec(m, { levels: true, kinds: ["site", "zone", "space", "room", "slab"] }, (ctx) => {
      expect(() => civil.safetyZones(ctx, { fallHazards: { guardHeight: units.in(42), minDrop: units.in(30) } })).toThrow(/reads: \{ all: true \}/);
    });

    // Missing survey basis reports basisProblem and site: null.
    const noSurvey = buildDeckModel({ guardNorth: false, survey: false });
    await exec(noSurvey, { all: true }, (ctx) => {
      const zones = civil.safetyZones(ctx, { fallHazards: { guardHeight: units.in(42), minDrop: units.in(30) } });
      expect(zones.basis).toBeNull();
      expect(zones.basisProblem).toBeTruthy();
      const line = zones.items.find((z) => (z.lines?.length ?? 0) > 0)!;
      expect(line.site).toBeNull();
    });
  });
});
