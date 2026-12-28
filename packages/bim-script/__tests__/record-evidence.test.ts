/** @jest-environment node */
import { DEFAULT_SETTINGS, asRevision, planCommit, withUpgradePolicy, type Command, type DocumentEvidenceAnchor, type ModelState } from "@permitzip/bim-kernel";
import type { ScriptReads } from "@permitzip/bim-library";
import { defineScript, documents, runScript, sliceModel, type ScriptContext } from "../src";

const FEATURES = ["graph:determinations", "graph:document_evidence"];
const EMPTY: ModelState = { modelId: "record-evidence-demo", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
const page: DocumentEvidenceAnchor = {
  assetRef: "g19-synthetic-drawing.pdf", digest: "sha256:3aa0540e0bc814c2abc5cba1f3f72d05ce1331b209602f7cffd44862d17d3b35", reading: "direct",
  locator: { kind: "pdf_page", page: 2 },
};

async function run(model: ModelState, reads: ScriptReads, body: (ctx: ScriptContext) => void) {
  const script = defineScript({ kind: "layout", reads, parameters: {}, run: body });
  return runScript(script, { slice: sliceModel(model, script.manifest.reads, [], FEATURES), values: {}, scriptHash: "sha256:record-evidence" });
}

const DECISION: Command = {
  type: "record_determination", determinationId: "det-a", subject: { kind: "model" }, key: "demo.clearance", value: 950, unit: "mm",
  inputs: [{ key: "drawing.clearance", value: 950, unit: "mm", evidence: page }], reasoning: "Synthetic.", decidedBy: "Synthetic reviewer", confidence: "medium",
};

function saved(command: Command): ModelState {
  const outcome = withUpgradePolicy((feature) => FEATURES.includes(feature), () => planCommit(EMPTY, [], {
    baseRevision: EMPTY.revision, idempotencyKey: "record-evidence-seed", actor: { id: "sample-reviewer", kind: "human", name: "Sample reviewer" }, command,
  }, () => "2026-12-28T12:00:00.000Z"));
  if (!outcome.ok) throw new Error(outcome.error.message);
  return outcome.model;
}

it("lists a decision recorded earlier in the same run, beside the value each citation supports", async () => {
  const out = await run(EMPTY, { kinds: ["determination"] }, (ctx) => {
    ctx.edit(DECISION);
    ctx.report("rows", documents.recordEvidence(ctx, "det-a").rows.map((r) => `${r.supports} @ ${r.where}`));
  });
  expect(out.report?.find((r) => r.label === "rows")?.value).toEqual(["drawing.clearance = 950 mm @ Page 2"]);
});

it("lists a saved decision for a script that reads decisions", async () => {
  const out = await run(saved(DECISION), { kinds: ["determination"] }, (ctx) => { ctx.report("n", documents.recordEvidence(ctx, "det-a").rows.length); });
  expect(out.report?.find((r) => r.label === "n")?.value).toBe(1);
});

it("refuses a missing id, a blank id, and an id outside what the script reads, without an empty list", async () => {
  const cases: [ScriptReads, string, string][] = [
    [{ all: true }, "no-such-record", 'No record "no-such-record"'],
    [{ kinds: ["wall"] }, "det-a", 'add its kind (such as "determination") to reads.kinds'],
    [{ kinds: ["wall"] }, "constructor", "add its kind"],
    [{ all: true }, " ", "Name the record"],
  ];
  for (const [reads, id, words] of cases) {
    await expect(run(saved(DECISION), reads, (ctx) => { documents.recordEvidence(ctx, id); })).rejects.toThrow(words);
  }
});

it("lists project evidence without returning notes belonging to either party", async () => {
  const model = saved({ ...DECISION, privateNotes: [
    { partyId: "alpha", text: "Owner-only note" }, { partyId: "beta", text: "Consultant-only note" },
  ] });
  const script = defineScript({
    kind: "layout", reads: { kinds: ["determination"] }, parameters: {},
    run(ctx) { ctx.report("evidence", documents.recordEvidence(ctx, "det-a")); },
  });
  for (const includePrivateNotes of [true, false]) {
    const slice = sliceModel(model, script.manifest.reads, [], FEATURES, {}, { includePrivateNotes });
    expect(JSON.stringify(slice.elements).includes("Owner-only note")).toBe(includePrivateNotes);
    const out = await runScript(script, { slice, values: {}, scriptHash: "evidence-privacy" });
    expect(out.report?.[0]?.value).toMatchObject({ rows: [{ where: "Page 2" }], sourceBytes: "not_opened" });
    expect(JSON.stringify(out.report)).not.toMatch(/privateNote|Owner-only|Consultant-only|alpha|beta/);
    if (out.kind !== "edits") throw new Error("Expected a read-only layout report");
    expect(out.steps).toBe(0);
  }
});
