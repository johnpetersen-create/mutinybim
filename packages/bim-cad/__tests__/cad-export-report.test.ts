/**
 * @jest-environment node
 *
 * #2155: Built-in CAD export targets (`dwg`, `dxf`) provide `report()` derived
 * from the exact same export pass as `write()`, without serializing DWG/DXF bytes.
 */
import {
  asElementId,
  asRevision,
  DEFAULT_SETTINGS,
  executeCommand,
  withUpgradePolicy,
  type Command,
  type ModelState,
  type PartTypeDefinition,
} from "@permitzip/bim-kernel";
import { ExportTargetError, exportReportOf, exportTo } from "@permitzip/bim-kernel/formats";
import "../src";

const FT = 304.8;
const PROJECT = { id: "cad-report-proj", name: "CAD Report Fixture" };
const TIME_STAMP = "2026-12-31T00:00:00.000Z";

function runAll(base: ModelState, commands: readonly Command[]): ModelState {
  return withUpgradePolicy(() => true, () => {
    let model = base;
    for (const cmd of commands) {
      const res = executeCommand(model, cmd);
      if (!res.ok) throw new Error(`${cmd.type} failed: ${res.error.message}`);
      model = { ...res.model, revision: asRevision(model.revision + 1) };
    }
    return model;
  });
}

function buildCadModel(): ModelState {
  const base: ModelState = {
    modelId: "cad-report-model",
    revision: asRevision(0),
    elements: {},
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
  const detailedType: PartTypeDefinition = {
    familyName: "Equipment",
    typeName: "Detailed Fan",
    category: "generic",
    typeParams: [],
    typeValues: {},
    instanceParams: [],
    connectors: [],
    symbol: [{ kind: "rect", center: [0, 0], size: [600, 600] }],
    tagFields: ["mark"],
    source: { kind: "builtin", libraryVersion: "1.0.0" },
    geometry: [{ kind: "box", center: [0, 0, 300], size: [600, 600, 600] }],
    visualAsset: { format: "glb", uri: "data:model/gltf-binary;base64,Z2xURgIAAAAMAAAA" },
  };
  return runAll(base, [
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    { type: "create_element", elementId: "g-1", kind: "grid", levelId: "L1", label: "A", placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 20 * FT, y: 0 } } },
    { type: "create_element", elementId: "w-south", kind: "wall", levelId: "L1", placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 20 * FT, y: 0 } }, size: { thicknessMm: 200, heightMm: 10 * FT } },
    { type: "place_part", partId: "fan-1", typeId: "pt-fan", partType: detailedType, levelId: "L1", position: { x: 10 * FT, y: 6 * FT }, rotationDeg: 0, mark: "EF-1" },
    { type: "create_view", viewId: "v-plan", name: "Level 1 Plan", viewType: "floor_plan", props: { level: "L1", scale: 48 } },
    { type: "create_sheet", sheetId: "sheet-a1", number: "A-101", name: "FLOOR PLAN" },
    { type: "place_viewport", viewportId: "vp-1", sheetId: "sheet-a1", viewId: "v-plan", center: { x: 300, y: 260 }, scale: 48 },
  ]);
}

describe("CAD export targets (dwg, dxf) report() matches write() (#2155)", () => {
  it.each(["dxf", "dwg"] as const)("matches write() across model 3D, model 2D, view, and sheet scopes for %s", (format) => {
    const model = buildCadModel();
    const before = JSON.stringify(model);

    const cases = [
      { scope: { kind: "model" as const }, options: { unit: "in", mode: "3d", version: "AC1018" } },
      { scope: { kind: "model" as const }, options: { unit: "mm", mode: "2d", version: "AC1032" } },
      { scope: { kind: "level" as const, levelId: asElementId("L1") }, options: { unit: "ft" } },
      { scope: { kind: "view" as const, viewId: asElementId("v-plan") }, options: { unit: "in" } },
      { scope: { kind: "sheet" as const, sheetId: asElementId("sheet-a1") }, options: { unit: "in", version: "AC1018" } },
    ];

    for (const c of cases) {
      const input = { model, project: PROJECT, timeStamp: TIME_STAMP, scope: c.scope, options: c.options };
      const report = exportReportOf(format, input);
      const written = exportTo(format, input);

      expect(report.target).toBe(format);
      expect(report.summary).toBe(written.row.summary);
      expect(report.counts).toEqual(written.row.counts);
      expect(report.warnings).toEqual(written.row.warnings);
      expect(report.skipped).toEqual(written.row.skipped);
      expect(report.approximated).toEqual(written.row.approximated);
      expect(report.schema).toBe(written.row.schema);
      expect(report.notes).toEqual(written.row.notes);
      expect("bytes" in report).toBe(false);
    }

    // Model 3D draws grids (so grid is NOT listed as skipped), skips views/sheets/levels, and flags omitted detailed model
    const model3d = exportReportOf(format, { model, project: PROJECT, timeStamp: TIME_STAMP, scope: { kind: "model" }, options: { mode: "3d" } });
    expect(model3d.counts.layers).toBeGreaterThanOrEqual(2);
    expect(model3d.skipped?.some((s) => s.kind === "grid")).toBe(false);
    expect(model3d.skipped?.some((s) => s.kind === "view")).toBe(true);
    expect(model3d.approximated).toEqual(
      expect.arrayContaining([expect.objectContaining({ elementId: "fan-1", kind: "detailed_model_omitted", entity: "3DFACE" })]),
    );

    // Model 2D records flattened_2d approximations
    const model2d = exportReportOf(format, { model, project: PROJECT, timeStamp: TIME_STAMP, scope: { kind: "model" }, options: { mode: "2d" } });
    expect(model2d.approximated).toEqual(
      expect.arrayContaining([expect.objectContaining({ elementId: "w-south", kind: "flattened_2d", entity: "LINE" })]),
    );

    // Strictly read-only
    expect(JSON.stringify(model)).toBe(before);
  });

  it("reports AC1015 DWG flattened sheet viewports in both warnings and approximated, and refuses missing views/sheets", () => {
    const model = buildCadModel();
    const input = {
      model,
      project: PROJECT,
      timeStamp: TIME_STAMP,
      scope: { kind: "sheet" as const, sheetId: asElementId("sheet-a1") },
      options: { version: "AC1015", unit: "in" },
    };
    const report = exportReportOf("dwg", input);
    const written = exportTo("dwg", input);
    expect(report.approximated).toEqual(written.row.approximated);
    expect(report.approximated).toEqual([
      expect.objectContaining({ elementId: "sheet-a1", entity: "LAYOUT", kind: "flattened_viewports" }),
    ]);
    expect(report.warnings.some((w) => w.includes("AC1015"))).toBe(true);

    expect(() =>
      exportReportOf("dxf", { model, project: PROJECT, timeStamp: TIME_STAMP, scope: { kind: "view", viewId: asElementId("missing-view") } }),
    ).toThrow(ExportTargetError);
    expect(() =>
      exportReportOf("dwg", { model, project: PROJECT, timeStamp: TIME_STAMP, scope: { kind: "sheet", sheetId: asElementId("missing-sheet") } }),
    ).toThrow(ExportTargetError);
  });
});
