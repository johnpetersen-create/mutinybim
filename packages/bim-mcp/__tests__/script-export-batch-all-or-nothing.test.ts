/**
 * @jest-environment node
 *
 * #800: a script that asks for two exports, where the target refuses the
 * second, writes nothing. The refusal says "Nothing was written", and the
 * export folder agrees, so no file is left on disk that the answer doesn't
 * name.
 *
 * Fails on main: the first file was persisted before the second request was
 * refused.
 *
 * Saving the whole batch after building it saves files back to back, often in
 * one millisecond: two exports with the same file name still get two files.
 */
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { danglingReferences, entityCounts, readStep } from "@permitzip/bim-ifc";
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { defineScript, documents, runScript, sliceModel, type ScriptExportRequest } from "@permitzip/bim-script";
import { localScriptFileExporter } from "../src/local/export-files";

it("writes no file when a later export in the batch is refused", async () => {
  const model = createShowcaseDemoModel("showcase-export-batch-800");
  const script = defineScript({
    kind: "layout",
    reads: { levels: true, kinds: ["wall", "sheet"] },
    parameters: {},
    run(ctx) {
      const sheet = ctx.model.ofKind("sheet")[0];
      if (!sheet) throw new Error("the Showcase has sheets");
      documents.exportModel(ctx, { format: "ifc", fileName: "batch-first.ifc" });
      documents.exportModel(ctx, { format: "ifc", scope: { sheet: sheet.id }, fileName: "batch-second.ifc" });
    },
  });
  const output = await runScript(script, { slice: sliceModel(model, script.manifest.reads), values: {}, scriptHash: "export-batch-800" });
  if (output.kind !== "edits") throw new Error(`expected edits, got ${output.kind}`);
  const requests = output.exports ?? [];
  expect(requests).toHaveLength(2);

  const outDir = await mkdtemp(path.join(tmpdir(), "mutinybim-export-batch-"));
  try {
    const exporter = localScriptFileExporter(outDir);
    await expect(exporter(null, { project_id: "local", model_id: model.modelId }, model, requests)).rejects.toThrow(/IFC writes the whole model or one level or one view or chosen elements, not one sheet\. Nothing was written/);
    const written = await readdir(path.join(outDir, model.modelId));
    expect(written).toEqual([]);
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
}, 120_000);

it("keeps two same-named exports in one batch as two files", async () => {
  const model = createShowcaseDemoModel("showcase-export-batch-800-names");
  const wall = Object.values(model.elements).find((e) => e.kind === "wall");
  if (!wall) throw new Error("the Showcase has walls");
  const request = (unit: "mm" | "in"): ScriptExportRequest => ({ target: "stl", scope: { kind: "elements", ids: [wall.id] }, label: `wall in ${unit}`, fileName: "same.stl", unit });
  const outDir = await mkdtemp(path.join(tmpdir(), "mutinybim-export-names-"));
  // Both saves in the same millisecond, as a batch usually gets them.
  const sameMillisecond = () => new Date("2026-12-10T12:00:00.000Z");
  try {
    const exported = await localScriptFileExporter(outDir, sameMillisecond)(null, { project_id: "local", model_id: model.modelId }, model, [request("mm"), request("in")]);
    expect(exported).toHaveLength(2);
    expect(new Set(exported.map((f) => f.sha256)).size).toBe(2);
    expect(new Set(exported.map((f) => f.filePath)).size).toBe(2);
    expect(await readdir(path.join(outDir, model.modelId))).toHaveLength(2);
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
}, 120_000);

it("writes separate IFC selections on shared L1 and rejects an incomplete batch without leaving a file", async () => {
  const model = createShowcaseDemoModel("campus-ifc-batch");
  const request = (name: string, ids: string[]): ScriptExportRequest => ({
    target: "ifc", scope: { kind: "elements", ids }, label: name, fileName: name + ".ifc",
  });
  const studio = request("studio", ["slab-l1-main", "sa-main-s3"]);
  const hall = request("hall", ["slab-dh-l1", "show-hall-tray-s1"]);
  const dir = await mkdtemp(path.join(tmpdir(), "campus-ifc-"));
  const write = (requests: ScriptExportRequest[]) => localScriptFileExporter(dir)(null, { project_id: "local", model_id: model.modelId }, model, requests);
  try {
    await expect(write([studio, request("invalid", ["slab-dh-l1", "unknown"])])).rejects.toThrow(/Nothing was written/);
    expect(await readdir(path.join(dir, model.modelId))).toEqual([]);
    const exports = await write([studio, hall]);
    expect(exports).toHaveLength(2);
    for (const [index, artifact] of exports.entries()) {
      if (!artifact.filePath) throw new Error("Missing saved IFC");
      const file = readStep(await readFile(artifact.filePath, "utf8"));
      expect(danglingReferences(file)).toEqual([]);
      const counts = entityCounts(file);
      expect(counts.IFCSLAB).toBe(1);
      expect(counts.IFCDUCTSEGMENT ?? 0).toBe(index === 0 ? 1 : 0);
      expect(counts.IFCCABLECARRIERSEGMENT ?? 0).toBe(index === 1 ? 1 : 0);
      expect(counts.IFCCOVERING ?? 0).toBe(index === 0 ? 1 : 0);
      expect(counts.IFCSPACE).toBeUndefined();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 120_000);

it("resolves a list of part marks and type names in order, deduplicates IDs and preserves out-of-slice IDs for the host", async () => {
  const model = createShowcaseDemoModel("showcase-export-marks");
  const elements = Object.values(model.elements);
  const part = elements.find((el) => el.kind === "part" && el.mark === "G-W");
  const type = elements.find((el) => el.kind === "part_type" && el.definition.typeName.trim());
  const wall = elements.find((el) => el.kind === "wall");
  if (part?.kind !== "part" || type?.kind !== "part_type" || !wall) throw new Error("Missing Showcase parts or walls");
  const refs = [" g-w ", type.definition.typeName.toUpperCase(), part.id, "G-W", wall.id];
  const script = defineScript({
    kind: "layout", reads: { kinds: ["part", "part_type"] }, parameters: {},
    run(ctx) { documents.exportModel(ctx, { format: "glb", scope: { elements: refs } }); },
  });
  const output = await runScript(script, { slice: sliceModel(model, script.manifest.reads), values: {}, scriptHash: "export-mark-list" });
  expect(output).toMatchObject({ kind: "edits", exports: [{ scope: { kind: "elements", ids: [part.id, type.id, wall.id] } }] });
});
