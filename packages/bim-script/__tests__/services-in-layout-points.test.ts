/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { PackSet, bindModelPacks, contribute, definePack, unbindModelPacks, withPackSet } from "@permitzip/bim-pack";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import {
  asElementId,
  asRevision,
  CEILINGS_FEATURE,
  DEFAULT_SETTINGS,
  SERVICE_POINT,
  SERVICES_REGISTRY_FEATURE,
  executeCommand,
  withUpgradePolicy,
  type Command,
  type ModelState,
} from "@permitzip/bim-kernel";
import {
  exportTo,
  layoutBasisOf,
  layoutCoordinateText,
  layoutPointFromSite,
  layoutPointProblems,
  layoutPointToSite,
  readLayoutPointsCsv,
  readLayoutPointsDxf,
  readLayoutPointsLandXml,
} from "@permitzip/bim-kernel/formats";
import {
  building,
  checks,
  defineScript,
  documents,
  equipment,
  routes,
  runScript,
  searchReference,
  sliceModel,
  units,
  type ScriptContext,
  type ScriptOutput,
  type ServicesInLayoutPointSet,
} from "@permitzip/bim-script";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { measureIn } from "@permitzip/bim-units";

installFirstPartyAddOns();

const { ft, in: inch, mm } = units;
const FT = 304.8;
const IN = 25.4;

function apply(model: ModelState, cmds: readonly Command[]): ModelState {
  let m = model;
  for (const c of cmds) {
    const r = withUpgradePolicy(() => true, () => executeCommand(m, c));
    if (!r.ok) throw new Error(`${c.type}: ${r.error.message}`);
    m = { ...r.model, revision: asRevision(m.revision + 1) };
  }
  return m;
}

function emptyModel(withSurvey = true): ModelState {
  const base: ModelState = {
    modelId: "services-in-layout-points",
    revision: asRevision(0),
    elements: {},
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
  if (!withSurvey) return base;
  return apply(base, [
    {
      type: "set_site_crs",
      crs: {
        crsCode: "EPSG:2283",
        crsLabel: "NAD83 / Virginia North (ftUS)",
        horizontalDatum: "NAD83",
        verticalDatum: "NAVD88",
        linearUnit: "ftUS",
        gridScaleFactor: 0.99995,
      },
    },
    {
      type: "set_project_origin",
      mode: "relocate_project",
      shared: { eastWest: 3_000_000 * FT, northSouth: 1_000_000 * FT, elevation: 102 * FT },
    },
    { type: "set_true_north", angleDeg: 15 },
  ]);
}

async function exec(
  model: ModelState,
  runFn: (ctx: ScriptContext) => void,
  reads: object = { all: true },
): Promise<{ output: ScriptOutput; after: ModelState }> {
  const script = defineScript({
    kind: "layout",
    reads,
    parameters: {},
    run(ctx) {
      runFn(ctx);
      ctx.report("done", true);
      ctx.label("Services in layout points test");
    },
  });
  const output = await runScript(script, {
    slice: sliceModel(model, script.manifest.reads, [], [...SERVER_FEATURES, CEILINGS_FEATURE]),
    values: {},
    scriptHash: "sha256:services-in-layout-points",
  });
  const after = output.kind === "edits" ? apply(model, output.batches.flatMap((b) => b.commands)) : model;
  return { output, after };
}

/**
 * Multi-zone building fixture:
 * - Level 1 (0 ft) and Level 2 (10 ft)
 * - 8 in. wall along y = 0 from x = 0 to x = 20 ft:
 *   - 1 in. copper cold water pipe through wall at x = 5 ft, z = 4 ft
 *   - 3/4 in. EMT conduit inside wall from x = 6 ft to x = 14 ft at z = 4.5 ft on circuit LP-1-3
 *   - 6 in. round supply duct parallel 3 in. off north (+y) face from x = 8 ft to x = 14 ft at z = 4 ft
 *   - Dimmer switch SD-1 in wall at x = 16 ft, z = 4 ft on circuit LP-1-3
 * - Level 2 slab (8 in. thick, 20 x 20 ft) with a 2 x 2 ft opening around (5 ft, 12 ft) and a cold water riser through it
 * - Level 1 ceiling at z = 8 ft over (8..16, 8..16) with a plenum duct above it at z = 9 ft
 */
function buildFixture(ctx: ScriptContext) {
  const l1 = building.level(ctx, { name: "Level 1", elevation: ft(0) });
  const l2 = building.level(ctx, { name: "Level 2", elevation: ft(10) });
  const wall = building.wall(ctx, {
    level: l1,
    from: { x: ft(0), y: ft(0) },
    to: { x: ft(20), y: ft(0) },
    thickness: inch(8),
    height: ft(10),
  });
  const pipe = routes.along(ctx, {
    level: l1,
    domain: "pipe",
    size: routes.pipe(inch(1), "copper"),
    height: ft(4),
    insulation: null,
    system: { id: "dcw", kind: "domestic_cold_water", name: "Domestic cold water" },
    points: [{ x: ft(5), y: ft(-3) }, { x: ft(5), y: ft(3) }],
  }).segment(1);
  const conduit = routes.along(ctx, {
    level: l1,
    domain: "conduit",
    size: routes.conduit(inch(0.75), "emt"),
    height: ft(4.5),
    system: { id: "pwr", kind: "power", name: "Lighting & Receptacles" },
    points: [{ x: ft(6), y: ft(0) }, { x: ft(14), y: ft(0) }],
  }).segment(1);
  const duct = routes.along(ctx, {
    level: l1,
    domain: "duct",
    size: routes.round(inch(6)),
    height: ft(4),
    insulation: null,
    system: { id: "sa", kind: "supply_air", name: "Supply air" },
    points: [{ x: ft(8), y: inch(10) }, { x: ft(14), y: inch(10) }],
  }).segment(1);
  const panel = equipment.place(ctx, { id: "lp-1", level: l1, type: "builtin:panelboard-225@1", mark: "LP-1", at: { x: ft(30), y: ft(10) } });
  const sw = equipment.place(ctx, { id: "sw-1", level: l1, type: "builtin:switch-dimmer@1", mark: "SD-1", at: { x: ft(16), y: ft(0) }, height: ft(4) });
  ctx.edit({
    type: "create_service_link",
    linkId: "ckt-3",
    sourceId: panel.id,
    positions: [3],
    electrical: { ratingA: 20 },
    description: "Lighting",
    members: [{ elementId: sw.id }],
  });
  routes.assignServiceRuns(ctx, "ckt-3", [conduit]);

  const floor = building.floor(ctx, {
    level: l2,
    points: [
      { x: ft(0), y: ft(0) },
      { x: ft(20), y: ft(0) },
      { x: ft(20), y: ft(20) },
      { x: ft(0), y: ft(20) },
    ],
    thickness: inch(8),
  });
  building.floorOpening(ctx, { floor, center: { x: ft(5), y: ft(12) }, diameter: inch(6) });
  const riser = routes.along(ctx, {
    level: l1,
    domain: "pipe",
    size: routes.pipe(inch(1.5), "copper"),
    height: ft(0),
    insulation: null,
    system: { id: "dcw", kind: "domestic_cold_water", name: "Domestic cold water" },
    points: [{ x: ft(5), y: ft(12) }, { x: ft(5), y: ft(12), height: ft(13) }],
  });
  const riserIds = ctx.model.ofKind("run_segment").filter((el) => el.id.startsWith(riser.prefix)).map((el) => el.id);

  const ceiling = building.ceiling(ctx, {
    level: l1,
    outline: [
      { x: ft(8), y: ft(8) },
      { x: ft(16), y: ft(8) },
      { x: ft(16), y: ft(16) },
      { x: ft(8), y: ft(16) },
    ],
    height: ft(8),
  });
  const plenumDuct = routes.along(ctx, {
    level: l1,
    domain: "duct",
    size: routes.round(inch(8)),
    height: ft(9),
    insulation: null,
    system: { id: "sa", kind: "supply_air", name: "Supply air" },
    points: [{ x: ft(6), y: ft(12) }, { x: ft(18), y: ft(12) }],
  }).segment(1);

  return { l1, l2, wall, pipe, conduit, duct, switchId: sw.id, floor, riserIds, ceiling, plenumDuct };
}

describe("checks.servicesInLayoutPoints (#2281 site-tools export with #2277 survey coordinates)", () => {
  it("reads the registered discipline even when a pipe name suggests another trade", async () => {
    const pack = (id: string, discipline: "mechanical" | "plumbing" | "civil") => definePack(
      { id, name: "Test " + id, version: "1.0.0", kernel: "^1.0.0" },
      [contribute(SERVICE_POINT, [{
        id: id + ".supply", label: "Supply", discipline, connector: "pipe", medium: "liquid",
        regime: "pressure", quantities: [], asSystem: true, asLoad: false, feature: SERVICES_REGISTRY_FEATURE,
        ifc: { system: "IfcDistributionSystem", predefinedType: "USERDEFINED", objectType: id },
      }])],
    );
    const set = PackSet.create([pack("plant", "mechanical"), pack("steamworks", "plumbing"), pack("landwork", "civil")]);
    const trades: (string | null)[] = [];
    const model = emptyModel(false);
    bindModelPacks(model.modelId, set);
    try {
      await exec(model, (ctx) => withPackSet(set, () => {
        const level = building.level(ctx, { name: "Level 1", elevation: ft(0) });
        for (const [i, kind] of ["plant.supply", "steamworks.supply", "landwork.supply"].entries()) {
          const y = ft(i * 10);
          routes.along(ctx, { level, domain: "pipe", size: routes.pipe(inch(1), "copper"), height: ft(4), insulation: null,
            system: { id: ctx.id(kind), kind, name: kind }, points: [{ x: ft(0), y }, { x: ft(6), y }] });
          const result = checks.servicesInLayoutPoints(ctx, {
            box: { min: { x: ft(1), y: ft(i * 10 - 1), z: ft(3) }, max: { x: ft(5), y: ft(i * 10 + 1), z: ft(5) } },
          });
          trades.push(result.points[0]!.trade);
        }
      }));
    } finally {
      unbindModelPacks(model.modelId);
    }
    expect(trades).toEqual(["hvac", "plumbing", "other"]);
  });

  it("lays out a refrigerant or steam line for the mechanical trade, not plumbing", async () => {
    const trades: Record<string, string | null | undefined> = {};
    await exec(emptyModel(false), (ctx) => {
      const level = building.level(ctx, { name: "Level 1", elevation: ft(0) });
      for (const kind of ["mechanical.refrigerant_suction", "mechanical.refrigerant_liquid", "mechanical.steam_supply", "refrigerant", "domestic_cold_water"]) {
        const y = ft(10 * Object.keys(trades).length);
        routes.along(ctx, { level, domain: "pipe", size: routes.pipe(inch(1), "copper"), height: ft(4), insulation: null, system: { id: ctx.id(kind), kind, name: kind }, points: [{ x: ft(0), y }, { x: ft(6), y }] });
        const at = units.in_(y, "ft");
        trades[kind] = checks.servicesInLayoutPoints(ctx, { box: { min: { x: ft(1), y: ft(at - 1), z: ft(3) }, max: { x: ft(5), y: ft(at + 1), z: ft(5) } } }).points[0]?.trade;
      }
    });
    expect(trades).toEqual({ "mechanical.refrigerant_suction": "hvac", "mechanical.refrigerant_liquid": "hvac", "mechanical.steam_supply": "hvac", refrigerant: "hvac", domestic_cold_water: "plumbing" });
  });

  it("computes exact #2277 site coordinates (with true north + grid scale factor) across wall, floor core, ceiling, and box zones", async () => {
    const start = emptyModel(true);
    let wallPts!: ServicesInLayoutPointSet;
    let floorCorePts!: ServicesInLayoutPointSet;
    let ceilingPts!: ServicesInLayoutPointSet;
    let boxPts!: ServicesInLayoutPointSet;
    let ids!: ReturnType<typeof buildFixture>;

    const { after } = await exec(start, (ctx) => {
      ids = buildFixture(ctx);
      wallPts = checks.servicesInLayoutPoints(
        ctx,
        { wall: ids.wall, face: "left", margin: inch(4) },
        { endpoints: true, includeZoneBounds: true, prefix: "W1" },
      );
      floorCorePts = checks.servicesInLayoutPoints(
        ctx,
        { floor: ids.floor, openingAt: { x: ft(5), y: ft(12) }, margin: inch(0) },
        { includeZoneBounds: true },
      );
      ceilingPts = checks.servicesInLayoutPoints(
        ctx,
        { ceiling: ids.ceiling, margin: inch(0) },
        { endpoints: true },
      );
      boxPts = checks.servicesInLayoutPoints(ctx, {
        box: { min: { x: ft(4), y: ft(-1), z: ft(3) }, max: { x: ft(5.5), y: ft(1), z: ft(5) } },
        margin: inch(0),
      });
    });

    const basisRes = layoutBasisOf(after);
    if ("problem" in basisRes) throw new Error(basisRes.problem);
    const { basis } = basisRes;

    // Wall zone: pipe, conduit, switch (in cut), duct (within 4 in. margin), plus endpoints for straight runs, plus 3 cut_zone points
    expect(wallPts.unit).toBe("ftUS");
    expect(wallPts.basis).toContain("EPSG:2283");
    expect(wallPts.basis).toContain("true north 15°");
    expect(wallPts.basis).toContain("grid scale factor 0.99995");
    expect(wallPts.basisProblem).toBeUndefined();
    expect(wallPts.note).toMatch(/never says one is off/i);

    const pipePt = wallPts.points.find((p) => p.elementId === ids.pipe && p.role === "crossing")!;
    expect(pipePt).toMatchObject({
      code: "pipe",
      trade: "plumbing",
      system: "Domestic cold water",
      carries: "Domestic cold water",
      inCut: true,
      linked: false,
      circuits: [],
    });
    expect(pipePt.name).toBe(`W1-${ids.pipe}`);
    expect(pipePt.local.x).toBeCloseTo(5 * FT, 1);
    expect(pipePt.local.y).toBeCloseTo(0, 1);
    expect(pipePt.local.z).toBeCloseTo(4 * FT, 1);
    expect(measureIn(pipePt.model.x, "mm")).toBeCloseTo(pipePt.local.x, 3);
    expect(measureIn(pipePt.clearFromFace!, "mm")).toBe(0);
    expect(measureIn(pipePt.depthFromFace!, "mm")).toBe(0);

    // Pipe endpoints (-S and -E) cross the 8 in. wall thickness
    const pipeEntry = wallPts.points.find((p) => p.elementId === ids.pipe && p.role === "entry")!;
    const pipeExit = wallPts.points.find((p) => p.elementId === ids.pipe && p.role === "exit")!;
    expect(pipeEntry.name).toBe(`W1-${ids.pipe}-S`);
    expect(pipeExit.name).toBe(`W1-${ids.pipe}-E`);
    expect(pipeEntry.local.y).toBeCloseTo(-4 * IN, 1);
    expect(pipeExit.local.y).toBeCloseTo(4 * IN, 1);

    // Conduit & dimmer switch carry energized circuit LP-1-3
    const conduitPt = wallPts.points.find((p) => p.elementId === ids.conduit && p.role === "crossing")!;
    expect(conduitPt).toMatchObject({
      code: "conduit",
      trade: "electrical",
      inCut: true,
      circuits: [expect.objectContaining({ circuit: "LP-1-3", panel: "LP-1", positions: [3] })],
    });
    const swPt = wallPts.points.find((p) => p.elementId === ids.switchId)!;
    expect(swPt).toMatchObject({
      name: "W1-SD-1",
      code: "electrical_part",
      trade: "electrical",
      role: "crossing",
      inCut: true,
      circuits: [expect.objectContaining({ circuit: "LP-1-3", panel: "LP-1" })],
    });
    // Parts have no -S/-E endpoints
    expect(wallPts.points.filter((p) => p.elementId === ids.switchId)).toHaveLength(1);

    // Duct is 3 in. off left face: inCut === false, clearFromFace === ~76.2 mm
    const ductPt = wallPts.points.find((p) => p.elementId === ids.duct && p.role === "crossing")!;
    expect(ductPt.code).toBe("duct");
    expect(ductPt.trade).toBe("hvac");
    expect(ductPt.inCut).toBe(false);
    expect(measureIn(ductPt.clearFromFace!, "mm")).toBeCloseTo(3 * IN, 0);

    // Zone bounds included for wall: ZONE-CTR, ZONE-MIN, ZONE-MAX
    const wallZonePts = wallPts.points.filter((p) => p.code === "cut_zone");
    expect(wallZonePts.map((p) => p.name)).toEqual(["W1-ZONE-CTR", "W1-ZONE-MIN", "W1-ZONE-MAX"]);

    // Verify EVERY site coordinate across all 4 zones matches layoutPointToSite exactly
    for (const set of [wallPts, floorCorePts, ceilingPts, boxPts]) {
      expect(layoutPointProblems(set.points.map((p) => ({ name: p.name, code: p.code, ...p.local })))).toEqual([]);
      for (const p of set.points) {
        expect(p.site).not.toBeNull();
        const expected = layoutPointToSite(basis, p.local);
        expect(p.site!.northing).toBe(Number(layoutCoordinateText(expected.northing)));
        expect(p.site!.easting).toBe(Number(layoutCoordinateText(expected.easting)));
        expect(p.site!.elevation).toBe(Number(layoutCoordinateText(expected.elevation)));
        const back = layoutPointFromSite(basis, p.site!);
        expect(Math.hypot(back.x - p.local.x, back.y - p.local.y, back.z - p.local.z)).toBeLessThan(0.1);
      }
    }

    // Floor core zone: riser pipe(s) + 5 planar cut_zone points on top of Level 2 slab (z = 10 ft)
    expect(floorCorePts.zone.kind).toBe("floor_opening");
    expect(floorCorePts.points.some((p) => p.code === "pipe" && p.inCut)).toBe(true);
    const floorZonePts = floorCorePts.points.filter((p) => p.code === "cut_zone");
    expect(floorZonePts.map((p) => p.name)).toEqual(["ZONE-CTR", "ZONE-C1", "ZONE-C2", "ZONE-C3", "ZONE-C4"]);
    for (const zp of floorZonePts) expect(zp.local.z).toBeCloseTo(10 * FT, 1);

    // Ceiling plenum: duct running from x = 8 ft to x = 16 ft across ceiling
    expect(ceilingPts.zone.kind).toBe("ceiling");
    const plenumCross = ceilingPts.points.find((p) => p.elementId === ids.plenumDuct && p.role === "crossing")!;
    const plenumS = ceilingPts.points.find((p) => p.elementId === ids.plenumDuct && p.role === "entry")!;
    const plenumE = ceilingPts.points.find((p) => p.elementId === ids.plenumDuct && p.role === "exit")!;
    expect(plenumCross.local.x).toBeCloseTo(12 * FT, 1);
    expect(plenumCross.local.y).toBeCloseTo(12 * FT, 1);
    expect(plenumCross.local.z).toBeCloseTo(9 * FT, 1);
    expect(plenumS.local.x).toBeCloseTo(8 * FT, 1);
    expect(plenumE.local.x).toBeCloseTo(16 * FT, 1);

    // Box zone: pipe only, depthFromFace is null
    expect(boxPts.zone.kind).toBe("box");
    expect(boxPts.points).toHaveLength(1);
    expect(boxPts.points[0]!.depthFromFace).toBeNull();
    expect(boxPts.points[0]!.elementId).toBe(ids.pipe);
  });

  it("round-trips through documents.exportModel for layout-points-csv, layout-points-dxf, and layout-points-landxml with revision & digest", async () => {
    const start = emptyModel(true);
    let pts!: ServicesInLayoutPointSet;

    const { output, after } = await exec(start, (ctx) => {
      const ids = buildFixture(ctx);
      pts = checks.servicesInLayoutPoints(
        ctx,
        { wall: ids.wall, face: "left", margin: inch(4) },
        { includeZoneBounds: true },
      );
      documents.exportModel(ctx, { format: "layout-points-csv", points: pts, fileName: "hidden-services.csv" });
      documents.exportModel(ctx, {
        format: "layout-points-csv",
        points: pts.points,
        columns: "easting_northing",
        fileName: "hidden-services-en.csv",
      });
      documents.exportModel(ctx, { format: "layout-points-dxf", points: pts, fileName: "hidden-services.dxf" });
      documents.exportModel(ctx, { format: "layout-points-landxml", points: pts, fileName: "hidden-services.xml" });
    });

    if (output.kind !== "edits") throw new Error("Expected edits output");
    const csvReq = output.exports?.find((e) => e.fileName === "hidden-services.csv");
    const csvEnReq = output.exports?.find((e) => e.fileName === "hidden-services-en.csv");
    const dxfReq = output.exports?.find((e) => e.target === "layout-points-dxf");
    const xmlReq = output.exports?.find((e) => e.target === "layout-points-landxml");
    expect(csvReq?.points).toHaveLength(pts.points.length);
    expect(csvEnReq?.columns).toBe("easting_northing");
    expect(dxfReq?.points).toHaveLength(pts.points.length);
    expect(xmlReq?.points).toHaveLength(pts.points.length);

    const baseInput = { model: after, project: { id: "p", name: "Core Drill" }, timeStamp: "2026-12-31T05:00:00Z", scope: { kind: "model" as const } };
    const csvArt = exportTo("layout-points-csv", { ...baseInput, fileName: "hidden-services.csv", options: { points: csvReq!.points } });
    const csvEnArt = exportTo("layout-points-csv", { ...baseInput, fileName: "hidden-services-en.csv", options: { points: csvEnReq!.points, columns: "easting_northing" } });
    const dxfArt = exportTo("layout-points-dxf", { ...baseInput, fileName: "hidden-services.dxf", options: { points: dxfReq!.points } });
    const xmlArt = exportTo("layout-points-landxml", { ...baseInput, fileName: "hidden-services.xml", options: { points: xmlReq!.points } });

    // Every exported artifact records revision, deterministic digest, and point counts
    for (const art of [csvArt, csvEnArt, dxfArt, xmlArt]) {
      expect(art.row.revision).toBe(after.revision);
      expect(art.row.digest).toMatch(/^sha(?:256|384):[0-9a-f]{64,96}$/);
      expect(art.row.counts?.points).toBe(pts.points.length);
    }

    const csvRows = readLayoutPointsCsv(new TextDecoder().decode(csvArt.bytes));
    const csvEnRows = readLayoutPointsCsv(new TextDecoder().decode(csvEnArt.bytes));
    const dxfRows = readLayoutPointsDxf(new TextDecoder().decode(dxfArt.bytes));
    const xmlRows = readLayoutPointsLandXml(new TextDecoder().decode(xmlArt.bytes));

    expect(csvRows).toEqual(csvEnRows);
    expect(csvRows).toEqual(dxfRows);
    expect(csvRows).toEqual(xmlRows);

    const basisRes = layoutBasisOf(after);
    if ("problem" in basisRes) throw new Error(basisRes.problem);
    for (const [i, row] of csvRows.entries()) {
      expect(row.name).toBe(pts.points[i]!.name);
      expect(row.code).toBe(pts.points[i]!.code);
      const back = layoutPointFromSite(basisRes.basis, row);
      const local = pts.points[i]!.local;
      expect(Math.hypot(back.x - local.x, back.y - local.y, back.z - local.z)).toBeLessThan(0.1);
    }
  });

  it("fails closed without a saved survey basis: site is null, basisProblem is populated, and export refuses", async () => {
    const noSurvey = emptyModel(false);
    let pts!: ServicesInLayoutPointSet;

    const { output, after } = await exec(noSurvey, (ctx) => {
      const ids = buildFixture(ctx);
      pts = checks.servicesInLayoutPoints(ctx, { wall: ids.wall, face: "left" });
      documents.exportModel(ctx, { format: "layout-points-csv", points: pts, fileName: "should-refuse.csv" });
    });

    expect(pts.basis).toBeNull();
    expect(pts.unit).toBeNull();
    expect(pts.basisProblem).toMatch(/no saved survey basis.*set_site_crs.*Nothing was written/i);
    expect(pts.points.length).toBeGreaterThan(0);
    for (const p of pts.points) {
      expect(p.site).toBeNull();
    }

    if (output.kind !== "edits") throw new Error("Expected edits");
    const req = output.exports?.find((e) => e.target === "layout-points-csv");
    for (const target of ["layout-points-csv", "layout-points-dxf", "layout-points-landxml"] as const) {
      expect(() =>
        exportTo(target, {
          model: after,
          project: { id: "p", name: "No Survey" },
          timeStamp: "2026-12-31T05:00:00Z",
          scope: { kind: "model" },
          options: { points: req!.points },
        }),
      ).toThrow(/no saved survey basis.*Nothing was written/i);
    }
  });

  it("preserves notChecked & skipped for unreadable services, honors layout.point_name, and deduplicates/sanitizes names", async () => {
    const base = emptyModel(true);
    const brokenPart = {
      kind: "part",
      id: asElementId("broken-sw"),
      version: 1,
      authoredRev: {},
      levelId: asElementId("L1"),
      typeId: asElementId("missing-type"),
      position: { x: 2 * FT, y: 0 },
      offsetMm: 4 * FT,
      rotationDeg: 0,
      mark: "BRK",
      values: {},
    } as const;
    const model: ModelState = { ...base, elements: { ...base.elements, "broken-sw": brokenPart } };

    let pts!: ServicesInLayoutPointSet;
    await exec(model, (ctx) => {
      const l1 = building.level(ctx, { id: "L1", name: "Level 1", elevation: ft(0) });
      const wall = building.wall(ctx, {
        level: l1,
        from: { x: ft(0), y: ft(0) },
        to: { x: ft(20), y: ft(0) },
        thickness: inch(8),
        height: ft(10),
      });
      // Two switches with identical mark containing commas/quotes + one with pinned layout.point_name
      const sw1 = equipment.place(ctx, { id: "sw-a", level: l1, type: "builtin:switch-dimmer@1", mark: 'SW, "1"', at: { x: ft(6), y: ft(0) }, height: ft(4) });
      const sw2 = equipment.place(ctx, { id: "sw-b", level: l1, type: "builtin:switch-dimmer@1", mark: 'SW, "1"', at: { x: ft(10), y: ft(0) }, height: ft(4) });
      const sw3 = equipment.place(ctx, { id: "sw-c", level: l1, type: "builtin:switch-dimmer@1", mark: "IGNORED", at: { x: ft(14), y: ft(0) }, height: ft(4) });
      documents.setLayoutPointName(ctx, sw3.id, "PINNED-SW3");
      pts = checks.servicesInLayoutPoints(ctx, { wall, face: "left" });
      expect([sw1.id, sw2.id, sw3.id]).toHaveLength(3);
    });

    // Unreadable part is preserved in both notChecked and skipped
    expect(pts.notChecked).toEqual([
      { id: "broken-sw", element: "part", reason: expect.stringMatching(/part type is missing/) },
    ]);
    expect(pts.skipped).toEqual([expect.stringMatching(/^broken-sw \(part\): .*part type is missing/)]);

    // Names are sanitized, unique, honor pinned layout.point_name, and pass kernel layoutPointProblems
    const names = pts.points.map((p) => p.name);
    expect(names).toContain("PINNED-SW3");
    expect(names).toContain("SW-1");
    expect(names).toContain("SW-1-2");
    expect(new Set(names).size).toBe(names.length);
    expect(layoutPointProblems(pts.points.map((p) => ({ name: p.name, code: p.code, ...p.local })))).toEqual([]);
  });

  it("validates options upfront with assertKnownOptions and refuses partial reads", async () => {
    const seeded = apply(emptyModel(true), [{ type: "create_space", spaces: [{ spaceId: "rm-1", name: "Room 1", number: "1" }] }]);
    await expect(
      exec(
        seeded,
        (ctx) => {
          checks.servicesInLayoutPoints(ctx, {
            box: { min: { x: ft(0), y: ft(0), z: ft(0) }, max: { x: ft(1), y: ft(1), z: ft(1) } },
          });
        },
        { levels: true, kinds: ["wall"] },
      ),
    ).rejects.toThrow(/reads: \{ all: true \}/);

    await exec(emptyModel(true), (ctx) => {
      const box = { min: { x: mm(0), y: mm(0), z: mm(0) }, max: { x: mm(100), y: mm(100), z: mm(100) } };
      expect(() => checks.servicesInLayoutPoints(ctx, { box, margn: inch(1) } as never)).toThrow(/margn.*did you mean "margin"/);
      expect(() => checks.servicesInLayoutPoints(ctx, { box }, { includeZoneBouds: true } as never)).toThrow(/includeZoneBouds.*did you mean "includeZoneBounds"/);
      expect(() => checks.servicesInLayoutPoints(ctx, { box }, { prefix: "bad,name" })).toThrow(/prefix must be 1 to 16/);
      expect(() => checks.servicesInLayoutPoints(ctx, { box }, { endpoints: "yes" as never })).toThrow(/endpoints must be true or false/);
    });
  });

  it("supports empty cut zones with includeZoneBounds: true and is discoverable without regressing documents.underlays", async () => {
    let emptyWithBounds!: ServicesInLayoutPointSet;
    await exec(emptyModel(true), (ctx) => {
      emptyWithBounds = checks.servicesInLayoutPoints(
        ctx,
        { box: { min: { x: ft(40), y: ft(40), z: ft(0) }, max: { x: ft(44), y: ft(44), z: ft(8) } } },
        { includeZoneBounds: true },
      );
    });
    expect(emptyWithBounds.points.map((p) => [p.name, p.code])).toEqual([
      ["ZONE-CTR", "cut_zone"],
      ["ZONE-MIN", "cut_zone"],
      ["ZONE-MAX", "cut_zone"],
    ]);

    expect(searchReference("export hidden services for site tools", 3).map((h) => h.name)).toContain("checks.servicesInLayoutPoints");
    expect(searchReference("hidden services site coordinates", 3).map((h) => h.name)).toContain("checks.servicesInLayoutPoints");
    expect(searchReference("export hidden services for total station", 3).map((h) => h.name)).toContain("checks.servicesInLayoutPoints");
    expect(searchReference("which PDF pages are linked", 3).map((h) => h.name)).toContain("documents.underlays");
  });
});
