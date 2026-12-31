/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import {
  DEFAULT_SETTINGS,
  asRevision,
  buildSheetSceneFor,
  executeCommand,
  sceneToSvg,
  sheetProof,
  withUpgradePolicy,
  type Command,
  type ModelState,
} from "@permitzip/bim-kernel";
import {
  exportTo,
  layoutBasisOf,
  layoutPointFromSite,
  parseLayoutPointsGeoJson,
  parseLayoutPointsGsi,
  readLayoutPointsDxf,
  readLayoutPointsLandXml,
} from "@permitzip/bim-kernel/formats";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { defineScript, documents, runScript, searchReference, sliceModel, units, type ScriptOutput } from "../src";
import layoutPointsSheetExample from "../examples/layout-points-sheet";

installFirstPartyAddOns();

const FT = 304.8;

function apply(model: ModelState, cmds: readonly Command[]): ModelState {
  let m = model;
  for (const c of cmds) {
    const r = withUpgradePolicy(() => true, () => executeCommand(m, c));
    if (!r.ok) throw new Error(`${c.type}: ${r.error.message}`);
    m = { ...r.model, revision: asRevision(m.revision + 1) };
  }
  return m;
}

function sampleBuilding(withSurvey = true): ModelState {
  const empty: ModelState = { modelId: "layout-sheet-kit", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  return apply(empty, [
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    { type: "create_element", elementId: "g-1", levelId: "L1", kind: "grid", label: "1", placement: { kind: "line", start: { x: 0, y: -1500 }, end: { x: 0, y: 11500 } } },
    { type: "create_element", elementId: "g-2", levelId: "L1", kind: "grid", label: "2", placement: { kind: "line", start: { x: 8000, y: -1500 }, end: { x: 8000, y: 11500 } } },
    { type: "create_element", elementId: "g-a", levelId: "L1", kind: "grid", label: "A", placement: { kind: "line", start: { x: -1500, y: 0 }, end: { x: 9500, y: 0 } } },
    { type: "create_element", elementId: "g-b", levelId: "L1", kind: "grid", label: "B", placement: { kind: "line", start: { x: -1500, y: 10000 }, end: { x: 9500, y: 10000 } } },
    { type: "create_element", elementId: "w1", kind: "wall", levelId: "L1", placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 8000, y: 0 } }, size: { thicknessMm: 200, heightMm: 3500 } },
    { type: "create_hosted", elementId: "sl-w1", kind: "opening", openingType: "opening", hostId: "w1", side: 1, s: 3000, size: { widthMm: 150, heightMm: 150 }, mark: "WS-1", values: { "opening.sill_mm": 1000, "opening.shape": "round" } },
    { type: "create_element", elementId: "col-1", kind: "column", levelId: "L1", placement: { kind: "point", position: { x: 0, y: 0 } }, size: { widthMm: 400, depthMm: 400, heightMm: 4000 }, values: { mark: "C1" } },
    { type: "create_element", elementId: "col-2", kind: "column", levelId: "L1", placement: { kind: "point", position: { x: 8000, y: 10000 } }, size: { widthMm: 400, depthMm: 400, heightMm: 4000 }, values: { mark: "C2" } },
    {
      type: "create_element", elementId: "slab-1", kind: "slab", levelId: "L1",
      placement: {
        kind: "area",
        outline: [{ x: 0, y: 0 }, { x: 8000, y: 0 }, { x: 8000, y: 10000 }, { x: 0, y: 10000 }],
        holes: [[{ x: 3500, y: 4500 }, { x: 4500, y: 4500 }, { x: 4500, y: 5500 }, { x: 3500, y: 5500 }]],
      },
      size: { thicknessMm: 200 },
      values: { mark: "S1" },
    },
    ...(withSurvey
      ? [
          { type: "set_site_crs", crs: { crsCode: "EPSG:2283", crsLabel: "NAD83 / Virginia North (ftUS)", horizontalDatum: "NAD83", verticalDatum: "NAVD88", linearUnit: "ftUS", gridScaleFactor: 0.99995 } } as Command,
          { type: "set_project_origin", mode: "relocate_project", shared: { eastWest: 3_000_000 * FT, northSouth: 1_000_000 * FT, elevation: 102 * FT } } as Command,
        ]
      : []),
  ]);
}

async function exec(model: ModelState, script: Parameters<typeof runScript>[0], values: Readonly<Record<string, string | number | boolean>> = {}): Promise<{ output: ScriptOutput; after: ModelState }> {
  const output = await runScript(script, {
    slice: { ...sliceModel(model, script.manifest.reads), features: Object.values(PROTOCOL_FEATURES) },
    values,
    scriptHash: "sha256:layout-points-sheet-kit",
  });
  const after = output.kind === "edits" ? apply(model, output.batches.flatMap((b) => b.commands)) : model;
  return { output, after };
}

describe("documents.layoutPointsSheet, setLayoutPointName, and multi-format point exports", () => {
  it("pins stable point names, builds a collision-free layout sheet (0 proofSheet findings), and queues DXF + LandXML exports", async () => {
    const start = sampleBuilding(true);
    const script = defineScript({
      kind: "layout",
      reads: { levels: true, kinds: ["site", "grid", "wall", "opening", "column", "slab"] },
      parameters: {},
      run(ctx) {
        documents.setLayoutPointName(ctx, "col-1", "COL-A1");
        documents.setLayoutPointName(ctx, "sl-w1", "PT-101");
        const include = ["grid_intersections", "column_center", "sleeves", "floor_sleeve"] as const;
        const pts = documents.layoutPoints(ctx, { level: "Level 1", include });
        const sheet = documents.layoutPointsSheet(ctx, {
          level: "Level 1",
          number: "G-946",
          name: "LEVEL 1 FIELD LAYOUT POINTS",
          include,
        });
        const proof = documents.proofSheet(ctx, sheet.sheetId);
        documents.exportModel(ctx, { format: "layout-points-dxf", points: pts, fileName: "L1.dxf" });
        documents.exportModel(ctx, { format: "layout-points-landxml", points: pts, fileName: "L1.xml" });
        ctx.report("result", { sheet, names: pts.points.map((p) => p.name), proofCount: proof.findings.length });
      },
    });

    const { output, after } = await exec(start, script);
    if (output.kind !== "edits") throw new Error("Expected edits output");
    const report = output.report?.find((r) => r.label === "result")?.value as {
      sheet: { sheetId: string; planViewId: string; scheduleViewId: string; pointCount: number; unit: string };
      names: string[];
      proofCount: number;
    };
    expect(report.names).toContain("COL-A1");
    expect(report.names).toContain("PT-101");
    expect(report.names).toContain("S1-FS1");
    expect(report.sheet.pointCount).toBe(8);
    expect(report.sheet.unit).toBe("ftUS");
    expect(report.proofCount).toBe(0);

    // Proof the committed sheet directly in kernel too: 0 findings!
    const proofAfter = sheetProof(after, report.sheet.sheetId, { projectName: "Layout Test" });
    expect(proofAfter.findings).toEqual([]);

    // Rendered SVG has both crosshair plan markers and live coordinate table with revision & survey basis footer.
    const svg = sceneToSvg(buildSheetSceneFor(after, report.sheet.sheetId, { projectName: "Layout Test" })).replace(/\u00a0/g, " ");
    expect(svg).toContain("COL-A1");
    expect(svg).toContain("PT-101");
    expect(svg).toContain("S1-FS1");
    expect(svg).toContain("NORTHING");
    expect(svg).toContain("EASTING");
    expect(svg).toContain("EPSG:2283");
    expect(svg).toContain(`REV ${after.revision}`);

    // Both DXF and LandXML export requests were staged and write valid round-tripping bytes.
    const dxfReq = output.exports?.find((e) => e.target === "layout-points-dxf");
    const xmlReq = output.exports?.find((e) => e.target === "layout-points-landxml");
    expect(dxfReq?.points).toHaveLength(8);
    expect(xmlReq?.points).toHaveLength(8);

    const found = layoutBasisOf(after);
    if ("problem" in found) throw new Error(found.problem);
    const dxfArt = exportTo("layout-points-dxf", { model: after, project: { id: "p", name: "P" }, timeStamp: "2026-12-30T14:30:00Z", scope: { kind: "model" }, options: { points: dxfReq!.points } });
    const xmlArt = exportTo("layout-points-landxml", { model: after, project: { id: "p", name: "P" }, timeStamp: "2026-12-30T14:30:00Z", scope: { kind: "model" }, options: { points: xmlReq!.points } });
    const dxfBack = readLayoutPointsDxf(new TextDecoder().decode(dxfArt.bytes));
    const xmlBack = readLayoutPointsLandXml(new TextDecoder().decode(xmlArt.bytes));
    expect(dxfBack).toEqual(xmlBack);
    for (const [i, r] of xmlBack.entries()) {
      const back = layoutPointFromSite(found.basis, r);
      const p = xmlReq!.points![i]!;
      expect(Math.hypot(back.x - p.x, back.y - p.y, back.z - p.z)).toBeLessThan(0.1);
    }
  });

  it("refuses layoutPointsSheet when no survey basis is saved or when stored point names collide", async () => {
    const noSurvey = sampleBuilding(false);
    const makeSheet = defineScript({
      kind: "layout",
      reads: { levels: true, kinds: ["site", "grid", "column"] },
      parameters: {},
      run(ctx) {
        documents.layoutPointsSheet(ctx, { level: "Level 1", number: "G-946", include: ["grid_intersections", "column_center"] });
      },
    });
    await expect(exec(noSurvey, makeSheet)).rejects.toThrow(/no saved survey basis/);

    const dupScript = defineScript({
      kind: "layout",
      reads: { levels: true, kinds: ["site", "column"] },
      parameters: {},
      run(ctx) {
        documents.setLayoutPointName(ctx, "col-1", "COL-DUP");
        documents.setLayoutPointName(ctx, "col-2", "COL-DUP");
        const pts = documents.layoutPoints(ctx, { level: "Level 1", include: ["column_center"] });
        ctx.report("dups", pts.duplicates);
        documents.layoutPointsSheet(ctx, { level: "Level 1", number: "G-946", include: ["column_center"] });
      },
    });
    await expect(exec(sampleBuilding(true), dupScript)).rejects.toThrow(/COL-DUP/);
  });

  it("refuses columns option on DXF and LandXML exports", async () => {
    const bad = defineScript({
      kind: "layout",
      reads: { levels: true, kinds: ["site", "grid"] },
      parameters: {},
      run(ctx) {
        const pts = documents.layoutPoints(ctx, { level: "Level 1", include: ["grid_intersections"] });
        documents.exportModel(ctx, { format: "layout-points-dxf", points: pts, columns: "easting_northing" });
      },
    });
    await expect(exec(sampleBuilding(true), bad)).rejects.toThrow(/columns is for format "layout-points-csv" only/);
  });

  it("runs the layout-points-sheet worked example cleanly and exposes new APIs via reference search", async () => {
    const { output, after } = await exec(sampleBuilding(true), layoutPointsSheetExample, { sheetNumber: "G-946" });
    if (output.kind !== "edits") throw new Error("Expected edits");
    const sheet = output.report?.find((r) => r.label === "Layout sheet")?.value as { sheetId: string; pointCount: number };
    expect(sheet.pointCount).toBeGreaterThanOrEqual(8);
    expect(sheetProof(after, sheet.sheetId, { projectName: "Example" }).findings).toEqual([]);
    expect(output.exports?.map((e) => e.target)).toEqual(["layout-points-dxf", "layout-points-landxml"]);

    expect(searchReference("export layout points to landxml").map((e) => e.name)).toContain("documents.layoutPoints");
    expect(searchReference("export layout points to geojson").map((e) => e.name)).toContain("documents.layoutPoints");
    expect(searchReference("export layout points to leica gsi").map((e) => e.name)).toContain("documents.layoutPoints");
    expect(searchReference("make a layout points sheet").map((e) => e.name)).toContain("documents.layoutPointsSheet");
    expect(searchReference("set stable layout point name").map((e) => e.name)).toContain("documents.setLayoutPointName");
  });

  it("queues layout-points-geojson and layout-points-gsi via documents.exportModel and refuses invalid options", async () => {
    const start = sampleBuilding(true);
    const script = defineScript({
      kind: "layout",
      reads: { levels: true, kinds: ["site", "grid", "wall", "opening", "column", "slab"] },
      parameters: {},
      run(ctx) {
        const pts = documents.layoutPoints(ctx, { level: "Level 1", include: ["grid_intersections", "column_center", "sleeves", "floor_sleeve"] });
        documents.exportModel(ctx, { format: "layout-points-geojson", points: pts, fileName: "L1-layout.geojson", label: "Level 1 layout points (GeoJSON)" });
        documents.exportModel(ctx, { format: "layout-points-gsi", points: pts, fileName: "L1-layout.gsi", label: "Level 1 layout points (Leica GSI-16)" });
      },
    });
    const { output, after } = await exec(start, script);
    if (output.kind !== "edits") throw new Error("Expected edits output");
    expect(output.batches).toEqual([]);
    const geoReq = output.exports?.find((e) => e.target === "layout-points-geojson");
    const gsiReq = output.exports?.find((e) => e.target === "layout-points-gsi");
    expect(geoReq?.points).toHaveLength(8);
    expect(gsiReq?.points).toHaveLength(8);

    const found = layoutBasisOf(after);
    if ("problem" in found) throw new Error(found.problem);
    const geoArt = exportTo("layout-points-geojson", { model: after, project: { id: "p", name: "P" }, timeStamp: "2026-12-31T05:30:00Z", scope: { kind: "model" }, fileName: geoReq!.fileName, options: { points: geoReq!.points } });
    const gsiArt = exportTo("layout-points-gsi", { model: after, project: { id: "p", name: "P" }, timeStamp: "2026-12-31T05:30:00Z", scope: { kind: "model" }, fileName: gsiReq!.fileName, options: { points: gsiReq!.points } });

    const geoParsed = parseLayoutPointsGeoJson(new TextDecoder().decode(geoArt.bytes));
    const gsiParsed = parseLayoutPointsGsi(new TextDecoder().decode(gsiArt.bytes));
    expect(geoParsed.unit).toBe("ftUS");
    expect(gsiParsed.unitIndicator).toBe("7");
    expect(geoParsed.rows).toHaveLength(8);
    expect(gsiParsed.rows).toHaveLength(8);
    for (const [i, r] of geoParsed.rows.entries()) {
      const gsiRow = gsiParsed.rows[i]!;
      expect(gsiRow.name).toBe(r.name);
      expect(gsiRow.code).toBe(r.code);
      expect(gsiRow.easting).toBeCloseTo(r.easting, 4);
      expect(gsiRow.northing).toBeCloseTo(r.northing, 4);
      expect(gsiRow.elevation).toBeCloseTo(r.elevation, 4);
      const back = layoutPointFromSite(found.basis, r);
      const orig = geoReq!.points![i]!;
      expect(Math.hypot(back.x - orig.x, back.y - orig.y, back.z - orig.z)).toBeLessThan(0.1);
    }

    // columns is refused on both new formats
    for (const format of ["layout-points-geojson", "layout-points-gsi"] as const) {
      const badCols = defineScript({
        kind: "layout",
        reads: { levels: true, kinds: ["site", "grid"] },
        parameters: {},
        run(ctx) {
          const pts = documents.layoutPoints(ctx, { level: "Level 1", include: ["grid_intersections"] });
          documents.exportModel(ctx, { format, points: pts, columns: "easting_northing" });
        },
      });
      await expect(exec(start, badCols)).rejects.toThrow(/columns is for format "layout-points-csv" only/);

      const missingPoints = defineScript({
        kind: "layout",
        reads: { levels: true, kinds: ["site", "grid"] },
        parameters: {},
        run(ctx) {
          documents.exportModel(ctx, { format });
        },
      });
      await expect(exec(start, missingPoints)).rejects.toThrow(/needs its points/);
    }
  });

  it("supports custom crop and explicit scale on layoutPointsSheet", async () => {
    const script = defineScript({
      kind: "layout",
      reads: { levels: true, kinds: ["site", "grid", "column"] },
      parameters: {},
      run(ctx) {
        const sheet = documents.layoutPointsSheet(ctx, {
          level: "Level 1",
          number: "G-947",
          titleBlock: "iso_a2_mutinybim",
          scale: 100,
          crop: { min: { x: units.m(-3), y: units.m(-3) }, max: { x: units.m(11), y: units.m(13) } },
          include: ["grid_intersections", { columns: ["col-1", "col-2"] }],
        });
        ctx.report("sheet", sheet);
      },
    });
    const { output, after } = await exec(sampleBuilding(true), script);
    if (output.kind !== "edits") throw new Error("Expected edits");
    const sheet = output.report?.[0]?.value as { sheetId: string };
    expect(sheetProof(after, sheet.sheetId, { projectName: "A2" }).findings).toEqual([]);
  });
});
