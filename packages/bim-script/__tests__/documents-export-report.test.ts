/**
 * @jest-environment node
 *
 * #2155: `documents.exportReport(ctx, spec)` exposes preflight export reports
 * for any registered export target implementing `report()` (GLB, OBJ, STL,
 * USDZ, DWG, DXF, IFC) through the kernel export point (`exportReportOf`),
 * strictly read-only, requiring `reads: { all: true }`, and refusing unknown
 * options, unknown formats, unsupported scopes, and targets without `report()`.
 */
import "@permitzip/bim-cad/export";
import "@permitzip/bim-ifc";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { exportTo, registerBuiltinExportTarget, type ExportTargetDef } from "@permitzip/bim-kernel/formats";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import {
  building,
  defineScript,
  documents,
  ifc,
  runScript,
  sliceModel,
  units,
  type ExportReportRead,
  type ScriptContext,
} from "../src";

installFirstPartyAddOns();
const { ft, in: inch } = units;
const empty = (): ModelState => ({
  modelId: "documents-export-report",
  revision: 0 as Revision,
  elements: {},
  connections: [],
  settings: DEFAULT_SETTINGS,
});

const NO_REPORT_TARGET: ExportTargetDef = {
  id: "zznoreport-script",
  label: "No-Report Test Format",
  extension: ".bin",
  mediaType: "application/octet-stream",
  scopes: ["model"],
  write: () => ({ bytes: new Uint8Array([0]), fileName: "x.bin", summary: "ok", warnings: [] }),
};
registerBuiltinExportTarget(NO_REPORT_TARGET);

async function run(model: ModelState, body: (ctx: ScriptContext) => void, slice?: { complete?: boolean; areaOnly?: boolean }) {
  const script = defineScript({
    kind: "layout",
    reads: { all: true },
    parameters: {},
    run(ctx) {
      body(ctx);
      ctx.report("status", "ok");
      ctx.label("Export report preflight");
    },
  });
  const full = sliceModel(model, script.manifest.reads, [], SERVER_FEATURES, {}, slice?.areaOnly ? { areaOnly: true } : undefined);
  const given = slice?.complete === false
    ? (Object.fromEntries(Object.entries(full).filter(([k]) => k !== "complete")) as typeof full)
    : full;
  return runScript(script, { slice: given, values: {}, scriptHash: "sha256:documents-export-report" });
}

describe("documents.exportReport (#2155)", () => {
  it("reports GLB, OBJ, STL, USDZ, DXF, DWG, and IFC preflight matching write() with zero mutations or queued exports", async () => {
    const reports: Record<string, ExportReportRead> = {};
    let ifcLegacyCount = 0;

    const out = await run(empty(), (ctx) => {
      const level = building.level(ctx, { name: "Level 1", elevation: ft(0) });
      building.wall(ctx, {
        level,
        from: { x: ft(0), y: ft(0) },
        to: { x: ft(20), y: ft(0) },
        thickness: inch(8),
        height: ft(10),
      });
      building.floor(ctx, {
        level,
        points: [
          { x: ft(0), y: ft(0) },
          { x: ft(20), y: ft(0) },
          { x: ft(20), y: ft(12) },
          { x: ft(0), y: ft(12) },
        ],
        thickness: inch(6),
      });
      const plan = documents.planView(ctx, { level: "Level 1", name: "L1 Plan" });
      const sheet = documents.sheet(ctx, { number: "A-101", name: "Floor Plan" });
      documents.place(ctx, sheet, plan, { x: units.mm(250), y: units.mm(250) });

      for (const fmt of ["glb", "obj", "stl", "usdz", "dxf", "dwg", "ifc"] as const) {
        reports[fmt] = documents.exportReport(ctx, { format: fmt });
      }
      // Also test shorthand scope forms: levelId, viewId, sheetId
      reports.dxfView = documents.exportReport(ctx, { format: "dxf", viewId: plan, unit: "in" });
      reports.dwgSheet = documents.exportReport(ctx, { format: "dwg", sheetId: sheet, unit: "in" });
      reports.glbLevel = documents.exportReport(ctx, { format: "glb", levelId: "Level 1", detail: "coarse" });
      reports.dxf2d = documents.exportReport(ctx, { format: "dxf", scope: "model", mode: "2d", unit: "mm" });

      // Backwards compatibility: ifc.exportReport still agrees with documents.exportReport({ format: "ifc" })
      ifcLegacyCount = ifc.exportReport(ctx).counts.elements ?? 0;
    });

    expect(out.kind).toBe("edits");
    if (out.kind === "edits") {
      expect(out.exports ?? []).toEqual([]);
    }

    expect(reports.glb?.counts.objects).toBeGreaterThanOrEqual(2);
    expect(reports.glb?.schema).toBe("glTF 2.0");
    expect(reports.glb?.skipped.some((s) => s.kind === "view")).toBe(true);
    expect(reports.obj?.counts.objects).toBe(reports.glb?.counts.objects);
    expect(reports.stl?.counts.triangles).toBeGreaterThan(0);
    expect(reports.usdz?.schema).toBe("USDZ");
    expect(reports.dxf?.counts.layers).toBeGreaterThanOrEqual(1);
    expect(reports.dwg?.schema).toBe("DWG AC1018");
    expect(reports.dxfView?.scope.kind).toBe("view");
    expect(reports.dwgSheet?.scope.kind).toBe("sheet");
    expect(reports.glbLevel?.scope.kind).toBe("level");
    expect(reports.dxf2d?.approximated.some((a) => a.kind === "flattened_2d")).toBe(true);
    expect(reports.ifc?.counts.elements).toBe(ifcLegacyCount);
    expect(reports.ifc?.byEntity?.IfcWall).toBe(1);
    expect(reports.ifc?.coverage?.IfcWall?.elements).toBe(1);
  });

  it("is strictly read-only when called alone (returns report output with zero edits and matches exportTo)", async () => {
    let glbReport: ExportReportRead | undefined;
    let dxfReport: ExportReportRead | undefined;
    const model = empty();
    const out = await run(model, (ctx) => {
      glbReport = documents.exportReport(ctx, { format: "glb" });
      dxfReport = documents.exportReport(ctx, { format: "dxf" });
    });
    expect(out.kind).toBe("edits");
    if (out.kind === "edits") {
      expect(out.batches).toEqual([]);
      expect(out.exports ?? []).toEqual([]);
    }
    const glbWritten = exportTo("glb", {
      model,
      project: { id: model.modelId, name: model.modelId },
      timeStamp: "1970-01-01T00:00:00.000Z",
      scope: { kind: "model" },
    });
    expect(glbReport?.summary).toBe(glbWritten.row.summary);
    expect(glbReport?.counts).toEqual(glbWritten.row.counts);
    expect(dxfReport?.target).toBe("dxf");
  });

  it("refuses partial reads, unknown formats, targets without report(), unknown options, and conflicting scope shorthands", async () => {
    await expect(run(empty(), (ctx) => { documents.exportReport(ctx, { format: "glb" }); }, { complete: false }))
      .rejects.toThrow(/reads: \{ all: true \}/);
    await expect(run(empty(), (ctx) => { documents.exportReport(ctx, { format: "dxf" }); }, { areaOnly: true }))
      .rejects.toThrow(/without a level or zone/);
    await expect(run(empty(), (ctx) => { documents.exportReport(ctx, { format: "unknown-fmt" }); }))
      .rejects.toThrow(/No writer for "unknown-fmt"/);
    await expect(run(empty(), (ctx) => { documents.exportReport(ctx, { format: "zznoreport-script" }); }))
      .rejects.toThrow(/doesn't say what it would write/);
    await expect(run(empty(), (ctx) => {
      documents.exportReport(ctx, { format: "glb", bogusOption: true } as never);
    })).rejects.toThrow(/bogusOption/);
    await expect(run(empty(), (ctx) => {
      documents.exportReport(ctx, { format: "glb", scope: { badKey: "x" } as never });
    })).rejects.toThrow(/badKey/);
    await expect(run(empty(), (ctx) => {
      documents.exportReport(ctx, { format: "glb", scope: "model", levelId: "L1" });
    })).rejects.toThrow(/at most one of scope, levelId, viewId, or sheetId/);
  });
});
