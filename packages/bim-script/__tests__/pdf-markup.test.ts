// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import {
  asRevision, DEFAULT_SETTINGS, pdfMarkupOf, planCommit, questionAt, withUpgradePolicy,
  type Command, type ModelState, type PdfMarkupSpec,
} from "@permitzip/bim-kernel";
import { defineScript, markups, runScript, sliceModel, type ScriptContext } from "../src";

const empty: ModelState = { modelId: "pdf-marks", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
const save = (model: ModelState, command: Command) => {
  const outcome = withUpgradePolicy(() => true, () => planCommit(model, [], {
    baseRevision: model.revision, actor: { id: "demo", name: "Reviewer", kind: "human" },
    idempotencyKey: "pdf-" + model.revision, command,
  }, () => "2026-12-25T10:00:00.000Z"));
  if (!outcome.ok) throw new Error(outcome.error.message);
  return outcome.model;
};
const reads = ["wall", "question", "question_answer", "question_reply"];
async function preview(model: ModelState, run: (ctx: ScriptContext) => void, kinds = reads) {
  const script = defineScript({ kind: "layout", reads: { kinds, levels: true }, parameters: {}, run });
  const result = await runScript(script, { values: {}, slice: sliceModel(model, script.manifest.reads, [], ["graph:document_evidence"]), scriptHash: "pdf-markup" });
  if (result.kind !== "edits") throw new Error("Expected an edit preview.");
  return result;
}
const seed = () => ([
  { type: "create_level", levelId: "L", name: "Ground", elevationMm: 0 },
  ...["a", "b"].map((elementId, i): Command => ({
    type: "create_element", kind: "wall", elementId, levelId: "L",
    placement: { kind: "line", start: { x: 0, y: i * 1000 }, end: { x: 4000, y: i * 1000 } },
    size: { thicknessMm: 200, heightMm: 3000 },
  })),
  { type: "add_question", questions: [{ questionId: "ordinary", text: "A different question", askOf: "internal", anchor: { elementIds: ["b"] } }] },
] satisfies Command[]).reduce<ModelState>(save, empty);

const spec: PdfMarkupSpec = {
  style: "rect", elementIds: ["a"], note: "Check clearance.",
  evidence: { assetRef: "file-3", digest: "sha384:" + "3".repeat(96), reading: "direct",
    locator: { kind: "pdf_page", page: 1, region: { left: 0, top: 0, right: 0.8, bottom: 1 } } },
};

it("saves a branch-local question, moves the evidence and linked element in place, and removes only that question", async () => {
  const original = seed();
  const create = await preview(original, ctx => {
    const id = markups.addPdf(ctx, spec);
    ctx.report("marks", markups.listPdf(ctx, { assetRef: "file-3", elementId: "a" }));
    ctx.report("id", id);
  });
  const id = String(create.report?.[1]?.value);
  expect(create.report?.[0]?.value).toMatchObject([{ id, ...spec }]);
  const first = save(original, create.batches[0]!);
  expect(questionAt(original.elements, id)).toBeUndefined();
  expect(questionAt(first.elements, id)).toMatchObject({ blocksIssue: false, status: "open", evidence: [spec.evidence] });
  const old = pdfMarkupOf(first.elements[id])!;
  const moved = { ...spec.evidence, locator: { kind: "pdf_page" as const, page: 2, region: { left: 0.2, top: 0.5, right: 0.7, bottom: 0.6 } } };
  const change = await preview(first, ctx => {
    markups.updatePdf(ctx, id, { style: "arrow", note: "Review", elementIds: ["b"], evidence: moved }, old.version);
  });
  const next = save(first, change.batches[0]!);
  expect(questionAt(next.elements, id)?.evidence).toEqual([moved]);
  expect(pdfMarkupOf(first.elements[id])).toEqual(old);
  const read = await preview(JSON.parse(JSON.stringify(next)), ctx => {
    ctx.report("current", markups.listPdf(ctx, { elementId: "b", digest: spec.evidence.digest, page: 2 }));
    ctx.report("old", markups.listPdf(ctx, { page: 1 }));
    ctx.report("wrong digest", markups.listPdf(ctx, { digest: "sha384:" + "b".repeat(96) }));
  });
  expect(read.steps).toBe(0);
  expect(read.report?.map(row => row.value)).toMatchObject([[{ id, note: "Review", elementIds: ["b"], style: "arrow", evidence: moved }], [], []]);
  await expect(preview(next, ctx => markups.removePdf(ctx, id, old.version))).rejects.toThrow(/changed/);
  const remove = await preview(next, ctx => markups.removePdf(ctx, id));
  const done = save(next, remove.batches[0]!);
  expect(questionAt(done.elements, id)).toBeUndefined();
  expect(questionAt(done.elements, "ordinary")).toBeDefined();
});

it("refuses missing elements, incomplete reads and edits to another kind of question", async () => {
  const original = seed();
  await expect(preview(original, ctx => { markups.addPdf(ctx, { ...spec, elementIds: ["missing"] }); })).rejects.toThrow(/missing/);
  await expect(preview(original, ctx => markups.removePdf(ctx, "ordinary"))).rejects.toThrow(/PDF markup/);
  await expect(preview(original, ctx => { markups.listPdf(ctx); }, ["wall"])).rejects.toThrow(/reads.kinds/);
});

it("rejects an empty, inverted or unpinned page region", async () => {
  const original = seed();
  for (const evidence of [
    { ...spec.evidence, assetRef: "https://example.org/file" }, { ...spec.evidence, digest: "" },
    { ...spec.evidence, locator: { kind: "pdf_page" as const, page: 1 } },
    { ...spec.evidence, locator: { kind: "pdf_page" as const, page: 1, region: { left: 1, top: 0, right: 0, bottom: 0.5 } } },
  ]) await expect(preview(original, ctx => { markups.addPdf(ctx, { ...spec, evidence }); })).rejects.toThrow(/exact PDF/);
});

it("preserves external links, keeps private notes out of the markup list and refuses an ambiguous second citation", async () => {
  const original = seed();
  const plan = await preview(original, ctx => { ctx.report("id", markups.addPdf(ctx, spec)); });
  const id = String(plan.report?.[0]?.value);
  const first = save(original, plan.batches[0]!);
  const external = { provider: "sample.ref", ref: "sheet-123" };
  const linked = save(first, { type: "edit_question", questionId: id, externalRefs: [...(questionAt(first.elements, id)?.externalRefs ?? []), external] });
  const annotated = save(linked, { type: "set_record_notes", recordId: id, privateNote: { partyId: "example", text: "PRIVATE" } });
  expect(JSON.stringify(pdfMarkupOf(annotated.elements[id]))).not.toContain("PRIVATE");
  const edit = await preview(annotated, ctx => markups.updatePdf(ctx, id, { style: "highlight" }));
  const changed = save(annotated, edit.batches[0]!);
  expect(questionAt(changed.elements, id)?.externalRefs).toContainEqual(external);
  const ambiguous = save(changed, { type: "attach_record_evidence", recordId: id, evidence: { ...spec.evidence, assetRef: "another" } });
  expect(pdfMarkupOf(ambiguous.elements[id])).toBeNull();
  await expect(preview(ambiguous, ctx => markups.removePdf(ctx, id))).rejects.toThrow(/PDF markup/);
});
