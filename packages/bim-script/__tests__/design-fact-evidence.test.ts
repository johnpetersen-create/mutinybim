/** @jest-environment node */
import { asElementId, asRevision, DEFAULT_SETTINGS, type ModelState } from "@permitzip/bim-kernel";
import { defineScript, documents, runScript, sliceModel } from "../src";

const id = asElementId("saved-fact");
const fact = { subjectKind: "model", subjectId: null, key: "design.nominal_clearance" };
const model: ModelState = {
  modelId: "specimen", revision: asRevision(1), settings: DEFAULT_SETTINGS, connections: [],
  elements: { [id]: { id, kind: "determination", version: 1, authoredRev: {}, determination: {
    subject: { kind: "model" }, key: fact.key, status: "recorded", confidence: "high", value: 900, unit: "mm",
    inputs: [], reasoning: "Synthetic feasibility review", decidedBy: "Synthetic reviewer", privateNote: "Do not include this private note.",
  } } },
};

it("reports exact, saved native fact pins without editing or including private notes", async () => {
  const script = defineScript({ kind: "layout", reads: { kinds: ["determination"] }, parameters: {},
    run(ctx) { ctx.report("Saved design basis", documents.designFactEvidence(ctx, fact)); } });
  const report = await runScript(script, { slice: sliceModel(model, script.manifest.reads), values: {}, scriptHash: "design-fact" });
  expect(report).toMatchObject({ kind: "edits", steps: 0, report: [{ value: [{ id, version: 1, value: 900, unit: "mm" }] }] });
  expect(JSON.stringify(report)).not.toContain("Do not include");
});

it("accepts a declared whole-model read and returns only the saved public fact", async () => {
  const script = defineScript({ kind: "layout", reads: { all: true }, parameters: {},
    run(ctx) { ctx.report("Saved design basis", documents.designFactEvidence(ctx, fact)); } });
  const slice = sliceModel(model, script.manifest.reads, [], [], {}, { includePrivateNotes: true });
  const report = await runScript(script, { slice, values: {}, scriptHash: "design-fact-all" });
  expect(report).toMatchObject({ kind: "edits", steps: 0, report: [{ value: [{ id, version: 1, value: 900, unit: "mm" }] }] });
  expect(JSON.stringify(report)).not.toContain("Do not include");
});

it("refuses an incomplete determination slice rather than reporting a missing fact", async () => {
  const script = defineScript({ kind: "layout", reads: { ids: [id] }, parameters: {},
    run(ctx) { ctx.report("Saved design basis", documents.designFactEvidence(ctx, fact)); } });
  await expect(runScript(script, { slice: sliceModel(model, script.manifest.reads), values: {}, scriptHash: "partial-fact" })).rejects.toThrow(/determination.*reads\.kinds/);
});
