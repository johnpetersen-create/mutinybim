/**
 * #2155: `exportReportOf` asks a writer what it would write, with no file, through the same lookup, scope check and
 * outside-reader projection as `exportTo`. A writer with no report entry, an unknown writer and a scope the writer
 * can't write are refused in words.
 */
import { made, reed } from "./fixtures/reed";
import { asElementId, type PartInstance, type PartTypeElement, DEFAULT_SETTINGS, type ModelState, type Revision } from "../src";
import { ExportTargetError, exportReportOf, exportTargetRowProblems, registerBuiltinExportTarget, type ExportTargetDef, type ExportTargetInput } from "../src/formats";

const model: ModelState = { modelId: "export-report", revision: 3 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
const input = (scope: ExportTargetInput["scope"] = { kind: "model" }): ExportTargetInput => ({ model, project: { id: "p", name: "P" }, timeStamp: "1970-01-01T00:00:00.000Z", scope });

const written: string[] = [];
const withReport: ExportTargetDef = {
  id: "zzreport", label: "Report test", extension: ".txt", mediaType: "text/plain", scopes: ["model"],
  write: () => { written.push("write"); return { bytes: new Uint8Array([1]), fileName: "x.txt", summary: "one", warnings: [] }; },
  report: () => ({ summary: "one", warnings: ["w"], counts: { elements: 1 }, schema: "T1", notes: ["n"], coverage: { Thing: { elements: 1, withPropertySet: 1, withQuantitySet: 0 } } }),
};
const withoutReport: ExportTargetDef = {
  id: "zznoreport", label: "No report test", extension: ".txt", mediaType: "text/plain", scopes: ["model"],
  write: () => ({ bytes: new Uint8Array([1]), fileName: "x.txt", summary: "one", warnings: [] }),
};
registerBuiltinExportTarget(withReport);
registerBuiltinExportTarget(withoutReport);

it("gives the writer's report with which writer, revision and scope, and writes nothing", () => {
  expect(exportReportOf("zzreport", input())).toEqual({
    target: "zzreport", targetLabel: "Report test", modelId: "export-report", revision: 3, scope: { kind: "model" },
    summary: "one", warnings: ["w"], counts: { elements: 1 }, schema: "T1", notes: ["n"],
    coverage: { Thing: { elements: 1, withPropertySet: 1, withQuantitySet: 0 } },
  });
  expect(written).toEqual([]);
});

it("refuses an unknown writer, a scope it can't write and a writer with no report, in words", () => {
  expect(() => exportReportOf("nope", input())).toThrow(ExportTargetError);
  expect(() => exportReportOf("nope", input())).toThrow(/No writer for "nope"/);
  expect(() => exportReportOf("zzreport", input({ kind: "level", levelId: "l" as never }))).toThrow(/not one level/);
  expect(() => exportReportOf("zznoreport", input())).toThrow(/doesn't say what it would write/);
});

it("names a report that isn't a function as a row problem", () => {
  expect(exportTargetRowProblems([{ ...withoutReport, report: 1 as never }])).toEqual(["export format zznoreport: its report must be a function"]);
  expect(exportTargetRowProblems([withReport])).toEqual([]);
});

it("requires only the surface files used by placed parts in the current model", () => {
  const file = made();
  const base = { version: 1, authoredRev: {} };
  const type: PartTypeElement = { ...base, kind: "part_type", id: asElementId("t"), definition: reed(file) };
  const part: PartInstance = {
    ...base, kind: "part", id: asElementId("reed"), typeId: type.id, levelId: asElementId("level"),
    mark: "Reed", values: {}, offsetMm: 0, position: { x: 0, y: 0 }, rotationDeg: 0,
  };
  const report = (parts: PartInstance[], missing = [file.info.digest]) =>
    exportReportOf("zzreport", { ...input(), model: {
      ...model, elements: { [type.id]: type, ...Object.fromEntries(parts.map((p) => [p.id, p])) },
    } }, missing);
  const planned = { ...part, planned: {}, id: asElementId("future") };
  const deleted = { ...part, deleted: true, id: asElementId("removed") };
  expect(report([]).summary).toBe("one");
  expect(report([planned, deleted]).summary).toBe("one");
  expect(report([part], []).summary).toBe("one");
  expect(() => report([planned, deleted, part])).toThrow(/reed.*surface file.*host/i);
});
