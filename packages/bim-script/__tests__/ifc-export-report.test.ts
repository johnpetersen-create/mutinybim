/**
 * @jest-environment node
 *
 * #2155: `ifc.exportReport` reads what an IFC export of the whole model would write, from the writer itself, with no
 * file: the same counts, entities, warnings and skipped kinds an export of the same model gives, plus coverage by IFC
 * class. It follows the script's own edits and refuses a partial read.
 *
 * Showcase G-932's table is recorded from this read. When the writer's coverage changes, record again:
 * RECORD_IFC_EXPORT_COVERAGE=1 npx jest packages/bim-script/__tests__/ifc-export-report.test.ts
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import "@permitzip/bim-ifc";
import { DEFAULT_SETTINGS, executeCommand, projectModelForAudience, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { exportTo } from "@permitzip/bim-kernel/formats";
import { PROTOCOL_FEATURES, serverProtocol } from "@permitzip/bim-sync";
import { building, defineScript, documents, ifc, runScript, schedule, sliceModel, units, type IfcExportReportRead, type ScriptContext } from "../src";
import { IFC_APPROXIMATION_KINDS, IFC_EXPORT_APPROXIMATED_SHOWCASE_TABLE, IFC_EXPORT_COVERAGE_CLASSES, IFC_EXPORT_COVERAGE_SHOWCASE_SHEET, IFC_EXPORT_COVERAGE_SHOWCASE_TABLE, IFC_QTO_CHECK_CLASSES, coverageShare, showcaseIfcExportApproximatedRows, showcaseIfcExportCoverageRows } from "../../bim-first-party/src/seed/showcase-ifc-export-coverage";
import { RECORDED_IFC_EXPORT_COVERAGE } from "../../bim-first-party/src/seed/showcase-ifc-export-coverage.recorded";

installFirstPartyAddOns();
const { ft, in: inch } = units;
const RECORDING = join(__dirname, "../../bim-first-party/src/seed/showcase-ifc-export-coverage.recorded.ts");
const empty = (): ModelState => ({ modelId: "ifc-export-report", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS });

const FEATURES = [...new Set([...Object.values(PROTOCOL_FEATURES), ...serverProtocol().features])];

async function run(model: ModelState, body: (ctx: ScriptContext) => void, slice?: { complete?: boolean; areaOnly?: boolean }) {
  // A read-only script must say something, so each run reports once.
  const script = defineScript({ kind: "layout", reads: { all: true }, parameters: {}, run(ctx) { body(ctx); ctx.report("read", "done"); ctx.label("Read the IFC export report"); } });
  const full = sliceModel(model, script.manifest.reads, [], FEATURES, {}, slice?.areaOnly ? { areaOnly: true } : undefined);
  // A slice that isn't the whole model carries no `complete` mark.
  const given = slice?.complete === false ? (Object.fromEntries(Object.entries(full).filter(([key]) => key !== "complete")) as typeof full) : full;
  return runScript(script, { slice: given, values: {}, scriptHash: "sha256:ifc-export-report" });
}

it("reads what the export would write for the wall and floor the script just drew, with coverage by class", async () => {
  let before: IfcExportReportRead | undefined, after: IfcExportReportRead | undefined;
  await run(empty(), (ctx) => {
    before = ifc.exportReport(ctx);
    const level = building.level(ctx, { name: "Level 1", elevation: ft(0) });
    building.wall(ctx, { level, from: { x: ft(0), y: ft(0) }, to: { x: ft(20), y: ft(0) }, thickness: inch(8), height: ft(10) });
    building.floor(ctx, { level, points: [{ x: ft(0), y: ft(0) }, { x: ft(20), y: ft(0) }, { x: ft(20), y: ft(12) }, { x: ft(0), y: ft(12) }], thickness: inch(6) });
    after = ifc.exportReport(ctx);
  });
  // An empty model writes no building element; the script's own edits are in the second read.
  expect(before?.coverage).toEqual({});
  expect(before?.byEntity.IfcWall).toBeUndefined();
  if (!after) throw new Error("no report");
  expect(after.schema).toBe("IFC4X3_ADD2");
  expect(after.byEntity.IfcWall).toBe(1);
  expect(after.counts.storeys).toBe(1);
  expect(after.coverage.IfcWall).toEqual({ elements: 1, withPropertySet: 1, withQuantitySet: 1 });
  expect(after.coverage.IfcSlab?.elements).toBeGreaterThanOrEqual(1);
  expect(after.coverage.IfcSlab?.withQuantitySet).toBe(after.coverage.IfcSlab?.elements);
  expect(after.summary).toMatch(/elements on 1 storeys/);
  expect(Array.isArray(after.warnings) && Array.isArray(after.notes) && Array.isArray(after.skipped)).toBe(true);
});

it("names each element the writer approximates, as it decided, and none of the ones it writes as drawn", async () => {
  let report: IfcExportReportRead | undefined;
  await run(empty(), (ctx) => {
    const level = building.level(ctx, { name: "Level 1", elevation: ft(0) });
    building.wall(ctx, { level, from: { x: ft(0), y: ft(0) }, to: { x: ft(20), y: ft(0) }, thickness: inch(8), height: ft(10) });
    report = ifc.exportReport(ctx);
  });
  // A plain wall is written as itself: nothing to name.
  expect(report?.approximated).toEqual([]);
});

it("excludes a deleted view from skipped counts in both the script read and the file", async () => {
  let model = empty();
  for (const cmd of [
    { type: "create_view", viewId: "kept", name: "Live", viewType: "detail" },
    { type: "create_view", viewId: "old", name: "Superseded", viewType: "detail" },
    { type: "delete_view", viewId: "old" },
  ] as const) {
    const result = executeCommand(model, cmd);
    if (!result.ok) throw Error(result.error.message);
    model = result.model;
  }
  expect(model.elements.old).toMatchObject({ deleted: true });
  let report: IfcExportReportRead | undefined;
  await run(model, (ctx) => { report = ifc.exportReport(ctx); });
  const file = exportTo("ifc", { model: projectModelForAudience(model), project: { id: model.modelId, name: model.modelId }, timeStamp: "1970-01-01T00:00:00.000Z", scope: { kind: "model" } });
  expect(report?.skipped.find((row) => row.kind === "view")?.count).toBe(1);
  expect(file.row.skipped).toEqual(report?.skipped);
});

it("refuses a read that doesn't bring the whole model, and says what to read", async () => {
  await expect(run(empty(), (ctx) => { ifc.exportReport(ctx); }, { complete: false })).rejects.toThrow(/reads: \{ all: true \}/);
  await expect(run(empty(), (ctx) => { ifc.exportReport(ctx); }, { areaOnly: true })).rejects.toThrow(/without a level or zone/);
});

it("supports include4d and schema: IFC4 options in ifc.exportReport and documents.exportModel (#2306)", async () => {
  let report4x3: IfcExportReportRead | undefined;
  let reportIfc4: IfcExportReportRead | undefined;
  const out = await run(empty(), (ctx) => {
    const level = building.level(ctx, { name: "Level 1", elevation: ft(0) });
    const w = building.wall(ctx, { level, from: { x: ft(0), y: ft(0) }, to: { x: ft(20), y: ft(0) }, thickness: inch(8), height: ft(10) });
    const s1 = schedule.addStage(ctx, {
      id: "st-1",
      name: "Walls",
      order: 1,
      plannedStart: "2027-01-04",
      plannedFinish: "2027-01-20",
      baselineStart: "2027-01-01",
      baselineFinish: "2027-01-18",
      percentComplete: 50,
    });
    schedule.assignElements(ctx, s1, [w]);
    report4x3 = ifc.exportReport(ctx, { include4d: true });
    reportIfc4 = ifc.exportReport(ctx, { schema: "IFC4", include4d: true });
    documents.exportModel(ctx, { format: "ifc", schema: "IFC4", include4d: true, fileName: "rv-4d.ifc" });
    documents.exportModel(ctx, { format: "ifc", scope: { elements: [w] }, include4d: true, fileName: "sel-4d.ifc" });
  });
  expect(report4x3?.schema).toBe("IFC4X3_ADD2");
  expect(report4x3?.counts).toMatchObject({ workSchedules: 2, tasks: 2, baselineTasks: 1, taskAssignments: 1 });
  expect(report4x3?.byEntity).toMatchObject({ IfcWorkSchedule: 2, IfcTask: 2, IfcRelAssignsToProcess: 1 });
  expect(reportIfc4?.schema).toBe("IFC4");
  expect(reportIfc4?.counts).toMatchObject({ workSchedules: 2, tasks: 2, baselineTasks: 1, taskAssignments: 1 });
  expect(reportIfc4?.byEntity).toMatchObject({ IfcWorkSchedule: 2, IfcTask: 2, IfcRelAssignsToProcess: 1 });
  if (out.kind !== "edits") throw new Error(`Expected edits output, got ${out.kind}`);
  expect(out.exports).toHaveLength(2);
  expect(out.exports?.[0]).toMatchObject({ target: "ifc", schema: "IFC4", include4d: true, fileName: "rv-4d.ifc" });
  expect(out.exports?.[1]).toMatchObject({ target: "ifc", include4d: true, fileName: "sel-4d.ifc" });

  // Non-IFC targets and IFC4 + elements/view scope still refuse include4d.
  await expect(run(empty(), (ctx) => {
    documents.exportModel(ctx, { format: "glb", include4d: true });
  })).rejects.toThrow(/include4d/);
  await expect(run(empty(), (ctx) => {
    const level = building.level(ctx, { name: "Level 1", elevation: ft(0) });
    const w = building.wall(ctx, { level, from: { x: ft(0), y: ft(0) }, to: { x: ft(20), y: ft(0) }, thickness: inch(8), height: ft(10) });
    documents.exportModel(ctx, { format: "ifc", schema: "IFC4", scope: { elements: [w] }, include4d: true });
  })).rejects.toThrow(/IFC4 requires the whole model or one level/);
});

test("G-932 shows the coverage ifc.exportReport reads on the Showcase, and the read agrees with an export", async () => {
  const model = createShowcaseDemoModel("showcase-demo");
  expect(model.elements[IFC_EXPORT_COVERAGE_SHOWCASE_SHEET]?.kind).toBe("sheet");
  let report: IfcExportReportRead | undefined;
  await run(model, (ctx) => { report = ifc.exportReport(ctx); });
  if (!report) throw new Error("no report");

  // One report, two readers: the read and the export's row say the same about the same model.
  const file = exportTo("ifc", { model: projectModelForAudience(model), project: { id: model.modelId, name: model.modelId }, timeStamp: "1970-01-01T00:00:00.000Z", scope: { kind: "model" } });
  expect(report.counts).toEqual(file.row.counts);
  expect(report.byEntity).toEqual(file.row.byEntity);
  expect(report.warnings).toEqual(file.row.warnings);
  expect(report.skipped).toEqual(file.row.skipped);
  expect(report.summary).toBe(file.row.summary);
  // The row carries the rest of the report too (#2155), and the element list is the read's, class for class.
  expect(file.row.schema).toBe(report.schema);
  expect(file.row.coverage).toEqual(report.coverage);
  expect((file.row.approximated ?? []).map((a) => ({ elementId: a.elementId, ifcClass: a.entity, kind: a.kind, why: a.why }))).toEqual(report.approximated);
  // Each approximation is of an element in the file, as the class the file writes it as, with the writer's own words.
  for (const a of report.approximated) {
    expect(IFC_APPROXIMATION_KINDS).toContain(a.kind);
    expect(report.byEntity[a.ifcClass]).toBeGreaterThan(0);
    expect(a.why.startsWith(`${a.elementId}: `)).toBe(true);
  }
  // The file includes roof slabs, stair flights and insulation products with no separate model record.
  for (const name of ["IfcSlab", "IfcStairFlight", "IfcCovering"]) {
    expect(report.byEntity[name]).toBeGreaterThan(0);
    expect(report.coverage[name]?.elements).toBe(report.byEntity[name]);
  }
  expect(report.coverage.IfcCovering?.withPropertySet).toBeGreaterThan(0);
  expect(report.coverage.IfcCovering?.withQuantitySet).toBeGreaterThan(0);

  const rows = IFC_EXPORT_COVERAGE_CLASSES.flatMap((ifcClass) => {
    const c = report?.coverage[ifcClass];
    return c ? [{ ifcClass, propertySet: coverageShare(c.withPropertySet, c.elements), quantitySet: coverageShare(c.withQuantitySet, c.elements) }] : [];
  });
  const approximated = IFC_APPROXIMATION_KINDS.map((kind) => {
    const classes = [...new Set(report?.approximated.filter((a) => a.kind === kind).map((a) => a.ifcClass))].sort();
    return { kind, ifcClasses: classes.length > 0 ? classes.join(", ") : "none" };
  });
  if (process.env.RECORD_IFC_EXPORT_COVERAGE === "1") {
    const body = JSON.stringify({ modelId: model.modelId, revision: model.revision, schema: report.schema, rows, approximated }, null, 2);
    writeFileSync(RECORDING, [
      "// SPDX-License-Identifier: Apache-2.0",
      "// Recorded from ifc.exportReport on the Showcase by packages/bim-script/__tests__/ifc-export-report.test.ts. Don't edit it by hand.",
      'import type { IfcApproximationRow, IfcCoverageRow } from "./showcase-ifc-export-coverage";',
      "",
      `export const RECORDED_IFC_EXPORT_COVERAGE: { readonly modelId: string; readonly revision: number; readonly schema: string; readonly rows: readonly IfcCoverageRow[]; readonly approximated: readonly IfcApproximationRow[] } = ${body};`,
      "",
    ].join("\n"));
  }
  // Every class on the sheet is in the Showcase's file, and the recording is the writer's answer class for class.
  expect(rows.map((r) => r.ifcClass)).toEqual([...IFC_EXPORT_COVERAGE_CLASSES]);
  expect(RECORDED_IFC_EXPORT_COVERAGE.rows).toEqual(rows);
  expect(RECORDED_IFC_EXPORT_COVERAGE.approximated).toEqual(approximated);
  expect(RECORDED_IFC_EXPORT_COVERAGE.schema).toBe(report.schema);
  // The revision is where the recording was made; any Showcase edit moves it, so it isn't compared.
  expect(RECORDED_IFC_EXPORT_COVERAGE.revision).toBeGreaterThan(0);
  const view = model.elements[IFC_EXPORT_COVERAGE_SHOWCASE_TABLE] as { props?: { scheduleV2?: { source?: { rows?: unknown } } } } | undefined;
  const sheetRows = showcaseIfcExportCoverageRows();
  expect(view?.props?.scheduleV2?.source?.rows).toEqual(sheetRows);
  for (const ifcClass of IFC_QTO_CHECK_CLASSES) {
    const cov = report.coverage[ifcClass];
    const sheetRow = sheetRows.find((r) => r.ifcClass === ifcClass);
    expect(cov).toBeDefined();
    expect(sheetRow?.qtoCheck).toBe(cov && cov.withQuantitySet >= cov.elements ? "PASS" : "FAIL — missing Qto");
  }
  const second = model.elements[IFC_EXPORT_APPROXIMATED_SHOWCASE_TABLE] as { props?: { scheduleV2?: { source?: { rows?: unknown } } } } | undefined;
  expect(second?.props?.scheduleV2?.source?.rows).toEqual(showcaseIfcExportApproximatedRows());
}, 300_000);
