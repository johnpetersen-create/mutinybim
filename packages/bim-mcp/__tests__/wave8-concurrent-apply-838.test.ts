/**
 * @jest-environment node
 *
 * Wave 8 (#838.4): Concurrent MCP edit ergonomics (`bim_apply_output`).
 * - (a) Non-strict concurrent head advance between `runScriptFor` and `helpers.edit`
 *       auto-retries once cleanly against the fresh head revision and returns `rebased_from_revision`.
 * - (b) Strict mode (`pinBaseRevision` and `action_receipt_id`) refuses immediately on revision
 *       mismatch with `code: "stale_base"`, `expected_revision`, `current_revision`, and never bypasses receipts.
 * - (c) Persistent conflict (still advancing after the single bounded retry, or conflicting edit on retry)
 *       returns structured `code: "stale_base"` with `branches.create` isolation guidance and zero writes.
 */
import { resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { AgentSession, agentActor } from "@permitzip/bim-sync";
import { LOCAL_SCHEMAS, createBimToolServer, type ApprovalProposal, type BimToolHost } from "../src";
import { createLocalHost, startInMemoryModelServer, starterModel, type LocalModelServer } from "../src/local";
import { outputHash } from "../src/scripts/change-summary";

type Body = Record<string, unknown>;

const DISJOINT_SOURCE = `import { defineScript } from "@permitzip/bim-script";
export default defineScript({ kind: "layout", reads: { levels: true }, parameters: {}, run(ctx) {
  ctx.label("Add Level 838");
  ctx.edit({ type: "create_level", levelId: "level-838", name: "Level 838", elevationMm: 8380 });
} });`;

const DISJOINT_OUTPUT = {
  kind: "edits" as const,
  label: "Add Level 838",
  steps: 1,
  batches: [
    {
      type: "batch_edits" as const,
      label: "Add Level 838",
      commands: [{ type: "create_level" as const, levelId: "level-838", name: "Level 838", elevationMm: 8380 }],
    },
  ],
};

const RECEIPT_SOURCE = `import { defineScript } from "@permitzip/bim-script";
export default defineScript({ kind: "layout", reads: { levels: true }, parameters: {}, run(ctx) {
  ctx.reviewActions();
} });`;

const RECEIPT_OUTPUT = {
  kind: "edits" as const,
  label: "Reviewed Level 838",
  steps: 1,
  reviewActions: true,
  batches: [
    {
      type: "batch_edits" as const,
      label: "Reviewed Level 838",
      commands: [{ type: "create_level" as const, levelId: "level-838-reviewed", name: "Reviewed Level 838", elevationMm: 8500 }],
    },
  ],
};

const argsOf = (preview: Body) => (preview.apply_with as { args: Body }).args;

describe("Wave 8 (#838.4): concurrent MCP bim_apply_output ergonomics", () => {
  let models: LocalModelServer;
  let client: Client | undefined;
  const approval = jest.fn<
    Promise<{ approved: true; by: string } | { approved: false; message: string }>,
    [unknown, ApprovalProposal]
  >();

  beforeAll(() => installFirstPartyAddOns());

  beforeEach(async () => {
    models = startInMemoryModelServer();
    await models.seed(starterModel("demo"));
    approval.mockReset().mockResolvedValue({ approved: true, by: "reviewer" });
  });

  afterEach(async () => {
    await client?.close();
    await models.close();
  });

  async function concurrentCommit(levelId: string, elevationMm: number, key: string, modelId = "demo") {
    const session = await AgentSession.open({
      url: models.url,
      token: "local",
      modelId,
      actor: agentActor("other-user", "concurrent-run", "Other agent"),
      socketFactory: models.socketFactory,
    });
    try {
      const res = await session.edit(
        { type: "create_level", levelId, name: `Concurrent ${levelId}`, elevationMm },
        { idempotencyKey: key },
      );
      expect(res).toMatchObject({ status: "saved" });
      return res;
    } finally {
      session.close();
    }
  }

  async function connect(options: {
    output: unknown;
    pinBaseRevision?: boolean;
    wrapHost?: (host: BimToolHost) => Partial<BimToolHost>;
  }) {
    const runCount = { value: 0 };
    const baseHost = createLocalHost({
      server: models,
      repoRoot: resolve(__dirname, "../../.."),
      runner: {
        id: "wave8-concurrent-fixture",
        limits: { memoryMb: 128, outputBytes: 65536, wallMs: 2000 },
        async run() {
          runCount.value += 1;
          return { ok: true, output: options.output, bytes: 128, ms: 1 };
        },
      },
    });
    const host: BimToolHost = {
      ...baseHost,
      approvals: {
        mode: "elicitation",
        decide: approval,
        ...(options.pinBaseRevision ? { pinBaseRevision: true } : {}),
      },
      ...(options.wrapHost ? options.wrapHost(baseHost) : {}),
    };
    const server = createBimToolServer({ schemas: LOCAL_SCHEMAS, host });
    const [a, b] = InMemoryTransport.createLinkedPair();
    const connected = new Client({ name: "wave8-concurrent-test", version: "1.0.0" });
    client = connected;
    await Promise.all([server.connect(b), connected.connect(a)]);
    const call = async (name: string, args: Body): Promise<Body> => {
      const read = await connected.callTool({ name, arguments: args });
      const text = (read.content as { text: string }[])[0]!.text;
      return JSON.parse(text) as Body;
    };
    return { call, runCount };
  }

  it("requires a fresh analysis preview after its saved receipt leaves the session cache (#1186)", async () => {
    let executions = 0;
    const { call } = await connect({
      output: { kind: "edits", label: "Analyze", steps: 0, batches: [], analyses: [{ engine: "mock-energy", writeback: true }] },
      wrapHost: () => ({
        runAnalyses: async ({ dryRun }) => [{
          engine: "mock-energy", status: "completed",
          writebackCommands: [{ type: "update_level", levelId: "level-1", name: `Analyzed-${dryRun ? 1 : ++executions}` }],
        }],
      }),
    });
    const source = `import { defineScript } from "@permitzip/bim-script";
      export default defineScript({ kind: "layout", reads: { levels: true }, parameters: {}, run(ctx) {
        ctx.analyze({ engine: "mock-energy", writeback: true });
      } });`;
    const preview = async (model_id = "demo") => argsOf(await call("bim_run_script", { model_id, script: { source } }));
    const first = await preview();
    const apply = (args: Body) => call("bim_apply_output", args);
    expect(await apply(first)).toMatchObject({ status: "saved", revision: 1 });

    // Fill the 256-result cache, then overflow the bounded history of evicted analysis keys.
    for (const count of [257, 513]) {
      for (let revision = executions + 1; revision <= count; revision++) {
        expect(await apply(await preview())).toMatchObject({ status: "saved", revision });
      }
      const retries = await Promise.all([apply(first), apply(first)]);
      for (const result of retries) {
        expect(result).toMatchObject({ status: "stale_preview", nothing_changed: true });
        expect(result.next).toContain("bim_run_script");
      }
      expect(executions).toBe(count);
      expect((await models.head("demo"))?.revision).toBe(count);
    }
    const fresh = await preview();
    const saved = await apply(fresh);
    expect(saved).toMatchObject({ status: "saved", revision: 514 });
    expect(await apply(fresh)).toEqual(saved);
    expect(executions).toBe(514);

    // The discarded digest only covered an old base in demo. Unrelated
    // edits cannot turn unused previews here or in a second model into retries.
    await models.seed(starterModel("other"));
    for (const [modelId, revision] of [["demo", 514], ["other", 0]] as const) {
      const pending = await preview(modelId);
      await concurrentCommit("peer", 4200, "after-overflow-" + modelId, modelId);
      const landed = await apply(pending);
      expect(landed).toMatchObject({ status: "saved", rebased_from_revision: revision, revision: revision + 2 });
      expect(await apply(pending)).toEqual(landed);
    }
    expect(await apply(first)).toMatchObject({ status: "stale_preview", nothing_changed: true });
    expect(executions).toBe(516);
  }, 120_000);

  it("(a) auto-retries once cleanly when non-strict head advances between runScriptFor and helpers.edit", async () => {
    const { call, runCount } = await connect({ output: DISJOINT_OUTPUT });
    const baseRev = (await models.head("demo"))!.revision;

    const preview = await call("bim_run_script", {
      model_id: "demo",
      script: { source: DISJOINT_SOURCE },
    });
    expect(preview).toMatchObject({ status: "previewed" });
    const runsAfterPreview = runCount.value;

    // Simulate a concurrent disjoint edit landing while approval is in flight (between runScriptFor and helpers.edit).
    approval.mockImplementationOnce(async () => {
      await concurrentCommit("level-peer-1", 4500, "peer-commit-1");
      return { approved: true, by: "reviewer" };
    });

    const applied = await call("bim_apply_output", argsOf(preview));

    expect(applied).toMatchObject({
      status: "saved",
      rebased_from_revision: baseRev,
    });
    // Exactly 1 initial apply run + 1 bounded retry re-run.
    expect(runCount.value - runsAfterPreview).toBe(2);
    const head = (await models.head("demo"))!;
    expect(head.elements["level-peer-1"]).toBeDefined();
    expect(head.elements["level-838"]).toBeDefined();
  });

  async function applyArgs(call: (name: string, args: Body) => Promise<Body>, path: string) {
    if (path === "script") {
      return argsOf(await call("bim_run_script", { model_id: "demo", script: { source: DISJOINT_SOURCE } }));
    }
    return {
      model_id: "demo",
      base_revision: (await models.head("demo"))!.revision,
      output: DISJOINT_OUTPUT,
      provenance: { script_hash: `sha256:${"a".repeat(64)}`, kit_version: "0.1.0", client: "test-outside" },
      output_hash: outputHash(DISJOINT_OUTPUT),
      label: DISJOINT_OUTPUT.label,
      steps: 1,
      changes: { creates: 1, edits: 0, deletes: 0 },
      approval: "ask_every_time",
    };
  }

  it.each(["script", "outside"])("keeps the original authority key across a %s retry", async (path) => {
    const keys: string[] = [];
    const { call } = await connect({
      output: DISJOINT_OUTPUT,
      wrapHost: (host) => ({
        edit: (tool, extra, args, editArgs, build, afterSave) =>
          host.edit(tool, extra, args, editArgs, (model, key) => {
            keys.push(key);
            return build(model, key);
          }, afterSave),
      }),
    });
    const args = await applyArgs(call, path);
    approval.mockImplementationOnce(async () => {
      await concurrentCommit("level-peer-key", 4600, "peer-key");
      return { approved: true, by: "reviewer" };
    });
    expect(await call("bim_apply_output", args)).toMatchObject({ status: "saved", rebased_from_revision: args.base_revision });
    expect(keys).toHaveLength(2);
    expect(keys[1]).toBe(keys[0]);
  });

  it.each(["script", "outside"])("refuses a %s retry if the target resolves to a different model", async (path) => {
    await models.seed(starterModel("other"));
    let rerouted = false;
    let edits = 0;
    const { call, runCount } = await connect({
      output: DISJOINT_OUTPUT,
      wrapHost: (host) => ({
        withModel: (extra, args, work) =>
          host.withModel(extra, rerouted ? { ...args, model_id: "other" } : args, work),
        edit: async (tool, extra, args, editArgs, build, afterSave) => {
          edits++;
          const result = await host.edit(tool, extra, rerouted ? { ...args, model_id: "other" } : args, editArgs, build, afterSave);
          rerouted = true;
          return result;
        },
      }),
    });
    const args = await applyArgs(call, path);
    const before = runCount.value;
    approval.mockImplementationOnce(async () => {
      await concurrentCommit("level-peer-target", 4600, "peer-target");
      return { approved: true, by: "reviewer" };
    });
    expect(await call("bim_apply_output", args)).toMatchObject({
      status: "refused", code: "stale_base", retry_attempted: true, nothing_changed: true,
    });
    expect(edits).toBe(1);
    expect(runCount.value - before).toBe(path === "script" ? 1 : 0);
    expect((await models.head("demo"))!.elements["level-838"]).toBeUndefined();
    expect((await models.head("other"))!.elements["level-838"]).toBeUndefined();
  });

  it("(b) preserves strict refusals (pinBaseRevision & action_receipt_id) with code: stale_base", async () => {
    // 1. pinBaseRevision strict host refuses without retrying when head advances during approval.
    const pinned = await connect({ output: DISJOINT_OUTPUT, pinBaseRevision: true });
    const baseRev = (await models.head("demo"))!.revision;
    const pinnedPreview = await pinned.call("bim_run_script", {
      model_id: "demo",
      script: { source: DISJOINT_SOURCE },
    });
    const runsAfterPinnedPreview = pinned.runCount.value;

    approval.mockImplementationOnce(async () => {
      await concurrentCommit("level-peer-strict", 4600, "peer-commit-strict");
      return { approved: true, by: "reviewer" };
    });

    const pinnedResult = await pinned.call("bim_apply_output", argsOf(pinnedPreview));
    expect(pinnedResult).toMatchObject({
      status: "refused",
      code: "stale_base",
      expected_revision: baseRev,
      current_revision: baseRev + 1,
      nothing_changed: true,
    });
    expect(String(pinnedResult.message)).toContain("branches.create");
    // Must not auto-retry in strict mode (only 1 run during apply).
    expect(pinned.runCount.value - runsAfterPinnedPreview).toBe(1);
    expect((await models.head("demo"))!.elements["level-838"]).toBeUndefined();

    await client?.close();
    client = undefined;

    // 2. action_receipt_id strict mode refuses on revision mismatch with code: stale_base and never bypasses receipt.
    const receipted = await connect({ output: RECEIPT_OUTPUT });
    const receiptBaseRev = (await models.head("demo"))!.revision;
    const receiptPreview = await receipted.call("bim_run_script", {
      model_id: "demo",
      script: { source: RECEIPT_SOURCE },
    });
    const receiptId = (receiptPreview.action_receipt as { id: string }).id;

    approval.mockImplementationOnce(async () => {
      await concurrentCommit("level-peer-receipt", 4700, "peer-commit-receipt");
      return { approved: true, by: "reviewer" };
    });

    const receiptResult = await receipted.call("bim_apply_output", argsOf(receiptPreview));
    expect(receiptResult).toMatchObject({
      status: "stale_preview",
      code: "stale_base",
      expected_revision: receiptBaseRev,
      current_revision: receiptBaseRev + 1,
      nothing_changed: true,
      action_receipt: { id: receiptId, status: "unattempted" },
    });
    expect(String(receiptResult.message)).toContain("branches.create");
    expect((await models.head("demo"))!.elements["level-838-reviewed"]).toBeUndefined();
  });

  it("(c) returns structured stale_base with branches.create hint when head keeps advancing on the single retry", async () => {
    let editCalls = 0;
    const { call, runCount } = await connect({
      output: DISJOINT_OUTPUT,
      wrapHost: (baseHost) => ({
        edit: async (tool, extra, args, editArgs, build, afterSave) => {
          editCalls += 1;
          // Advance HEAD right before BOTH the first edit and the bounded retry edit!
          await concurrentCommit(
            `level-race-${editCalls}`,
            5000 + editCalls * 500,
            `peer-race-${editCalls}`,
          );
          return baseHost.edit(tool, extra, args, editArgs, build, afterSave);
        },
      }),
    });

    const preview = await call("bim_run_script", {
      model_id: "demo",
      script: { source: DISJOINT_SOURCE },
    });
    const runsAfterPreview = runCount.value;
    const baseRev = (await models.head("demo"))!.revision;

    const result = await call("bim_apply_output", argsOf(preview));

    expect(result).toMatchObject({
      status: "refused",
      code: "stale_base",
      expected_revision: baseRev + 1,
      current_revision: baseRev + 2,
      retry_attempted: true,
      nothing_changed: true,
    });
    expect(String(result.message)).toContain("branches.create");
    expect(String(result.next)).toContain("branches.create");
    // Bounded to at most 1 retry: 2 edit attempts, 2 script runs during apply.
    expect(editCalls).toBe(2);
    expect(runCount.value - runsAfterPreview).toBe(2);
    expect((await models.head("demo"))!.elements["level-838"]).toBeUndefined();
  });
});
