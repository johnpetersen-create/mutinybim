/** @jest-environment node */
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { DEFAULT_SETTINGS, asRevision, canonicalJson, planCommit, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { pinApprovedSchedule, previewScheduleRebase, reviewNativeStageDateRebase } from "@permitzip/bim-kernel/schedules";
import { runScriptThroughCoreTools } from "../src/examples";
import { createBimToolServer, LOCAL_SCHEMAS } from "../src";
import { createLocalHost, LOCAL_RUNS_WHERE, startInMemoryModelServer } from "../src/local";

const REPO_ROOT = path.resolve(__dirname, "../../..");
const SEED: ModelState = { modelId: "native-date-review", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
const actor = { id: "local-planner", name: "Planner", kind: "human" } as const;
const commit = (model: ModelState, command: Command) => withUpgradePolicy(() => true, () =>
  planCommit(model, [], { actor, command, idempotencyKey: `rebase-${model.revision}`, baseRevision: model.revision }, () => "2026-12-05T00:00:00Z"));
const save = (model: ModelState, command: Command) => {
  const result = commit(model, command);
  if (!result.ok) throw new Error(result.error.message);
  return result.model;
};

function fixture() {
  const model = ([
    { type: "create_level", levelId: "L1", name: "Ground", elevationMm: 0 },
    { type: "create_element", kind: "wall", elementId: "wall", levelId: "L1", placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 3000, y: 0 } }, size: { heightMm: 3000, thicknessMm: 150 } },
    { type: "add_construction_stage", stageId: "structure", name: "Structure", plannedStart: "2027-02-01", plannedFinish: "2027-03-01", baselineStart: "2027-01-15", baselineFinish: "2027-02-15", percentComplete: 20 },
    { type: "add_construction_stage", stageId: "install", name: "Install", plannedStart: "2027-03-01", plannedFinish: "2027-03-15", baselineStart: "2027-02-15", baselineFinish: "2027-03-01", percentComplete: 5, dependencies: [{ predecessorId: "structure", type: "FS" }] },
    { type: "add_construction_stage", stageId: "prep", name: "Preparation", plannedStart: "2027-01-25", plannedFinish: "2027-02-01" },
    { type: "set_construction_stage", stageId: "structure", elementIds: ["wall"] },
  ] satisfies Command[]).reduce(save, SEED);
  const approved = { id: "baseline", revision: "approved-1", status: "approved", anchor: { id: "notice", date: "2027-02-01" },
    lanes: [
      { id: "monthly", label: "Monthly", unit: "month", offset: 0, bands: [{ id: "structure", label: "Structure", phase: "implementation", start: 0, endExclusive: 1 }] },
      { id: "weekly", label: "Weekly", unit: "week", offset: 0, bands: [
        { id: "prep", label: "Preparation", phase: "pre_implementation", start: -1, endExclusive: 0 },
        { id: "install", label: "Install", phase: "implementation", start: 4, endExclusive: 6 },
      ] },
    ],
  };
  const proposed = { ...approved, id: "working", revision: "proposal-2", status: "proposed", basedOn: pinApprovedSchedule(approved) };
  const targetAnchor = "2027-04-01";
  const raw = { approved, proposed, targetAnchor };
  const depends = { id: "finish-before-install", from: { laneId: "monthly", bandId: "structure" }, to: { laneId: "weekly", bandId: "install" },
    relation: "FS", lag: { days: 0, calendar: "calendar_days" } };
  const logic = { proposal: previewScheduleRebase(raw).proposed.pin, dependencies: [depends] };
  const input = {
    ...raw, logic, modelId: model.modelId, mappingSource: { id: "mapping-source", revision: "map-1", digest: `sha256:${"a".repeat(64)}` },
    stages: [{ stageId: "structure", laneId: "monthly", bandId: "structure" }, { stageId: "install", laneId: "weekly", bandId: "install" }],
  };
  return { model, input };
}

function script(input: unknown, digest?: string) {
  return `import { defineScript, documents } from "@permitzip/bim-script";
export default defineScript({
  kind: "layout", reads: { kinds: ["construction_stage"] }, parameters: {},
  run(ctx) {
    const input = ${JSON.stringify(input)};
    const reviewed = ${digest ? `documents.applyNativeStageDateRebase(ctx, input, ${JSON.stringify(digest)})` : "documents.reviewNativeStageDateRebase(ctx, input)"};
    ctx.report("Native dates", reviewed);
  },
});`;
}

it("reviews and applies exact mapped native dates through the core tools, without changing progress, published dates or membership", async () => {
  const { model, input } = fixture();
  const pinnedSources = canonicalJson(input);
  const read = await runScriptThroughCoreTools(model, script(input), { repoRoot: REPO_ROOT, apply: false, acceptReports: true });
  expect(read).toMatchObject({ ok: true, stage: "bim_run_script", preview: { status: "reported" }, applied: null });
  expect(read.model.revision).toBe(model.revision);
  const review = reviewNativeStageDateRebase(model, input);
  expect(review).toMatchObject({ status: "ready", approved: input.proposed.basedOn, stages: [
    { stageId: "install", before: { plannedStart: "2027-03-01", plannedFinish: "2027-03-15" }, after: { plannedStart: "2027-05-06", plannedFinish: "2027-05-20" } },
    { stageId: "structure", after: { plannedStart: "2027-04-01", plannedFinish: "2027-05-01" } },
  ] });
  const preview = await runScriptThroughCoreTools(model, script(input, review.digest), { repoRoot: REPO_ROOT, apply: false });
  expect(preview).toMatchObject({ ok: true, preview: { status: "previewed" }, applied: null });
  expect(preview.model.revision).toBe(model.revision);
  const applied = await runScriptThroughCoreTools(model, script(input, review.digest), { repoRoot: REPO_ROOT, apply: true });
  expect(applied).toMatchObject({ ok: true, applied: { status: "saved" } });
  expect(applied.model.elements.install).toMatchObject({ stage: { plannedStart: "2027-05-06", plannedFinish: "2027-05-20",
    baselineStart: "2027-02-15", baselineFinish: "2027-03-01", percentComplete: 5, dependencies: [{ predecessorId: "structure", type: "FS" }] } });
  expect(applied.model.elements.structure).toMatchObject({ stage: { plannedStart: "2027-04-01", plannedFinish: "2027-05-01",
    baselineStart: "2027-01-15", baselineFinish: "2027-02-15", percentComplete: 20 } });
  expect(applied.model.elements.wall).toEqual(model.elements.wall);
  expect(applied.model.elements.prep).toEqual(model.elements.prep);
  expect(canonicalJson(input)).toBe(pinnedSources);
}, 60_000);

it("refuses stale, ambiguous, blocked and differently pinned inputs atomically at the native command boundary", () => {
  const { model, input } = fixture();
  const review = reviewNativeStageDateRebase(model, input);
  const cmd = { type: "apply_construction_stage_date_rebase", input, reviewedDigest: review.digest } as const;
  const stale = save(model, { type: "edit_construction_stage", stageId: "structure", name: "Changed after review" });
  const before = canonicalJson(stale);
  expect(commit(stale, cmd)).toMatchObject({ ok: false, error: { message: expect.stringContaining("evidence changed") } });
  expect(canonicalJson(stale)).toBe(before);
  expect(commit(model, { ...cmd, input: { ...input, stages: [input.stages[0]!, input.stages[0]!] } })).toMatchObject({
    ok: false, error: { message: expect.stringContaining("ambiguous") },
  });
  expect(commit(model, { ...cmd, input: { ...input, approved: { ...input.approved, revision: "other-approved" } } })).toMatchObject({
    ok: false, error: { message: expect.stringContaining("exact approved baseline") },
  });
  const graph = save(model, { type: "add_construction_stage", stageId: "final", name: "Final review", plannedStart: "2027-03-15", plannedFinish: "2027-03-20",
    dependencies: [{ predecessorId: "install", type: "FS" }] });
  expect(reviewNativeStageDateRebase(graph, input)).toMatchObject({ status: "blocked", blockers: [{ kind: "native_dependency_violation", stageId: "final" }] });
  expect(commit(graph, cmd)).toMatchObject({ ok: false, error: { message: expect.stringContaining("native_dependency_violation") } });
  expect(graph.elements.install).toEqual(model.elements.install);
  const original = input.logic.dependencies[0]!;
  const cycle = { ...input, logic: { ...input.logic, dependencies: [original, { ...original, id: "reverse", from: original.to, to: original.from }] } };
  expect(reviewNativeStageDateRebase(model, cycle)).toMatchObject({ status: "blocked",
    blockers: expect.arrayContaining([{ kind: "external_schedule_needs_review" }]),
    logic: { blockers: expect.arrayContaining([expect.objectContaining({ kind: "cycle_or_depends_on_cycle" })]) },
  });
  expect(commit(model, { ...cmd, input: cycle }).ok).toBe(false);
});

it("refuses a core apply when another stage edit lands after the approved-date preview", async () => {
  const { model, input } = fixture();
  const approvedReview = reviewNativeStageDateRebase(model, input);
  const models = startInMemoryModelServer();
  const client = new Client({ name: "stage-date-replay", version: "1.0.0" });
  try {
    await models.seed(model);
    const host = createLocalHost({ server: models, repoRoot: REPO_ROOT, approve: "auto" });
    const server = createBimToolServer({ host, schemas: LOCAL_SCHEMAS, runsWhere: LOCAL_RUNS_WHERE });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(b), client.connect(a)]);
    const call = async (name: string, args: Record<string, unknown>) => {
      const result = await client.callTool({ name, arguments: args });
      const first = Array.isArray(result.content) ? result.content[0] : null;
      if (!first || first.type !== "text" || typeof first.text !== "string") throw new Error("Missing core tool result.");
      return JSON.parse(first.text);
    };
    const datePreview = await call("bim_run_script", { model_id: model.modelId, script: { source: script(input, approvedReview.digest) } });
    expect(datePreview.status).toBe("previewed");
    const changeSource = `import { defineScript } from "@permitzip/bim-script";
export default defineScript({ kind: "layout", reads: { kinds: ["construction_stage"] }, parameters: {}, run(ctx) {
  ctx.edit({ type: "edit_construction_stage", stageId: "structure", name: "Review changed this stage" });
} });`;
    const changed = await call("bim_run_script", { model_id: model.modelId, script: { source: changeSource } });
    expect(changed.status).toBe("previewed");
    expect((await call("bim_apply_output", changed.apply_with.args)).status).toBe("saved");
    const before = await models.head(model.modelId);
    expect((await call("bim_apply_output", datePreview.apply_with.args)).status).not.toBe("saved");
    expect(await models.head(model.modelId)).toEqual(before);
    expect(before?.elements.install).toEqual(model.elements.install);
  } finally {
    await client.close();
    await models.close();
  }
}, 60_000);
