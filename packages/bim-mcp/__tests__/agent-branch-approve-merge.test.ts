/**
 * @jest-environment node
 *
 * #850: `branches.approveMerge` end-to-end through the core MCP tools
 * (`bim_run_script` -> `bim_apply_output`) with real `InMemoryBranchHost`
 * and `LocalMerges` approval-gated merge execution.
 */
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { parseBranchModelId } from "@permitzip/bim-kernel";
import { InMemoryBranchHost, type AgentSocketFactory, type HubConnection, type SyncHub } from "@permitzip/bim-sync";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import {
  CORE_TOOL_BUDGET,
  LOCAL_SCHEMAS,
  MERGE_EXECUTION_UNAVAILABLE_MESSAGE,
  MERGE_REVIEWS_UNAVAILABLE_MESSAGE,
  createBimToolServer,
  type BranchMergeExecutor,
} from "@permitzip/bim-mcp";
import {
  LOCAL_RUNS_WHERE,
  createLocalHost,
  startInMemoryModelServer,
  starterModel,
  type LocalModelServer,
} from "@permitzip/bim-mcp/local";
import { LocalMerges, approveAndLandLocalBranchMerge, planLocalBranchMerge } from "../../bim-devserver/src/local-merges";

const REPO_ROOT = resolve(__dirname, "../../..");

type Body = Record<string, unknown>;

function bodyOf(result: unknown): Body {
  const content = (result as { content?: { type: string; text?: string }[] }).content ?? [];
  const text = content[0]?.text ?? "";
  return text.trimStart().startsWith("{") ? (JSON.parse(text) as Body) : { message: text };
}

function script(body: string, reads = "{}"): string {
  return [
    'import { defineScript, branches } from "@permitzip/bim-script";',
    "export default defineScript({",
    '  kind: "layout",',
    `  reads: ${reads},`,
    "  parameters: {},",
    "  run(ctx) {",
    `    ${body}`,
    "  },",
    "});",
    "",
  ].join("\n");
}

function localBranchServer(host: InMemoryBranchHost, baseModelId: string): LocalModelServer {
  const closeListeners = new Set<() => void>();
  const hubFor = async (modelId: string): Promise<SyncHub> => {
    const parsed = parseBranchModelId(modelId);
    if (!parsed) return host.main.hub;
    const opened = await host.open(modelId);
    if (!opened) throw new Error(`No hosted branch "${parsed.branchId}" exists on model "${parsed.baseModelId}".`);
    return opened.hub;
  };
  const socketFactory: AgentSocketFactory = (url, handlers) => {
    const modelId = new URL(url).searchParams.get("model");
    let joined: { hub: SyncHub; conn: HubConnection } | null = null;
    let closed = false;
    const ready = (async () => {
      if (!modelId) throw new Error("missing model");
      const hub = await hubFor(modelId);
      const conn: HubConnection = { id: randomUUID(), send: (data) => setTimeout(() => !closed && handlers.onMessage(data), 0) };
      hub.join(conn);
      joined = { hub, conn };
      handlers.onOpen();
    })().catch((err: unknown) => handlers.onClose(err instanceof Error ? err.message : String(err)));
    return {
      send: (data) => void ready.then(() => joined?.hub.handle(joined.conn, data)),
      close: () => {
        if (closed) return;
        closed = true;
        void ready.then(() => joined?.hub.leave(joined.conn));
        handlers.onClose("closed");
      },
    };
  };
  return {
    url: "memory://mutinybim/sync",
    socketFactory,
    models: () => [baseModelId],
    async seed() { throw new Error("already seeded"); },
    async head(modelId) {
      const parsed = parseBranchModelId(modelId);
      if (!parsed) return host.main.sequencer.head();
      const opened = await host.open(modelId);
      return opened ? opened.sequencer.head() : null;
    },
    onClose(listener) {
      closeListeners.add(listener);
      return () => closeListeners.delete(listener);
    },
    async close() {
      for (const listener of [...closeListeners]) listener();
      closeListeners.clear();
    },
  };
}

describe("branches.approveMerge through core MCP tools (#850)", () => {
  const model_id = "approve-merge-demo";
  let branchHost: InMemoryBranchHost;
  let merges: LocalMerges;
  let server: LocalModelServer;
  let branchMerges: BranchMergeExecutor;
  let approve = true;
  const prompts: string[] = [];
  let client: Client;
  const call = async (name: string, args: Body) => bodyOf(await client.callTool({ name, arguments: args }));

  beforeAll(async () => {
    installFirstPartyAddOns();
    merges = new LocalMerges(model_id);
    branchHost = await InMemoryBranchHost.start(starterModel(model_id), {}, merges);
    server = localBranchServer(branchHost, model_id);
    branchMerges = {
      planMerge: (input) => planLocalBranchMerge(branchHost, merges, {
        projectId: input.baseModelId,
        userId: input.userId,
        branchId: input.branchId,
        ...(input.proposalId ? { proposalId: input.proposalId } : {}),
      }),
      approveMerge: (input) => approveAndLandLocalBranchMerge(branchHost, merges, {
        projectId: input.baseModelId,
        userId: input.userId,
        branchId: input.plan.branchId,
        baseRevision: input.plan.baseRevision,
        branchHead: input.plan.branchHead,
        targetHead: input.plan.targetHead,
        digests: input.plan.parts.map((p) => p.deltaDigest),
        ...(input.plan.proposalId ? { proposalId: input.plan.proposalId } : {}),
        ...(input.note ? { note: input.note } : {}),
      }),
    };
    const host = createLocalHost({ server, repoRoot: REPO_ROOT, approve: "ask", branchMerges });
    const mcp = createBimToolServer({ host, schemas: LOCAL_SCHEMAS, runsWhere: LOCAL_RUNS_WHERE });
    client = new Client({ name: "approve-merge-test", version: "1.0.0" }, { capabilities: { elicitation: {} } });
    client.setRequestHandler(ElicitRequestSchema, async (request) => {
      prompts.push(request.params.message);
      return approve ? { action: "accept", content: { approve: true } } : { action: "decline" };
    });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await Promise.all([mcp.connect(serverSide), client.connect(clientSide)]);
  }, 120_000);

  afterAll(async () => {
    await client.close();
    await server.close();
  });

  const apply = async (source: string, extra: Body = {}) => {
    const preview = await call("bim_run_script", { model_id, ...extra, script: { source } });
    expect(preview).toMatchObject({ status: "previewed" });
    return call("bim_apply_output", (preview.apply_with as { args: Body }).args);
  };

  it("stays within core tool budget and discovers branches.approveMerge naturally", async () => {
    expect((await client.listTools()).tools.length).toBeLessThanOrEqual(CORE_TOOL_BUDGET);
    for (const query of ["branches.approveMerge", "approve merge", "branches.merge", "approve and merge branch into main"]) {
      const found = await call("bim_script_reference", { search: query });
      expect((found.hits as { name: string }[]).slice(0, 5).map((h) => h.name)).toContain("branches.approveMerge");
    }
    const ns = await call("bim_script_reference", { namespace: "branches" });
    expect((ns.functions as { name: string }[]).map((f) => f.name)).toContain("branches.approveMerge");
  });

  it("previews without mutating Main, refuses on decline, and lands on Main only after human approval", async () => {
    const started = await apply(script('branches.create(ctx, { name: "Roof Addition" });'), { branch: "main" });
    const branchId = (started.branch as { id: string }).id;
    await apply(script('ctx.edit({ type: "create_level", levelId: "lvl-roof-850", name: "Roof 850", elevationMm: 7500 });', "{ levels: true }"), { branch: branchId });

    const mainBefore = (await branchHost.main.sequencer.head()).revision;
    expect((await branchHost.main.sequencer.head()).elements["lvl-roof-850"]).toBeUndefined();

    // Preview leaves Main completely untouched.
    const preview = await call("bim_run_script", {
      model_id,
      branch: "main",
      script: { source: script(`branches.approveMerge(ctx, { branch: ${JSON.stringify(branchId)}, note: "Reviewed Roof 850" });`) },
    });
    expect(preview).toMatchObject({
      status: "previewed",
      kind: "branch_action",
      approval: "ask_every_time",
      approval_asks: "every_time",
      nothing_changed: true,
      merge: {
        branch: { id: branchId, name: "Roof Addition" },
        target: { id: null, name: "Main" },
        records_approval: true,
      },
    });
    expect((await branchHost.main.sequencer.head()).revision).toBe(mainBefore);
    expect((await branchHost.main.sequencer.head()).elements["lvl-roof-850"]).toBeUndefined();

    // Declined human approval leaves Main unchanged and branch open.
    approve = false;
    const promptsBeforeDecline = prompts.length;
    const declined = await call("bim_apply_output", (preview.apply_with as { args: Body }).args);
    expect(prompts.length).toBe(promptsBeforeDecline + 1);
    expect(declined).toMatchObject({ status: "not_approved", nothing_changed: true });
    expect((await branchHost.main.sequencer.head()).revision).toBe(mainBefore);
    expect((await branchHost.registry.get(`${model_id}~${branchId}`))?.state).toBe("open");

    // Approved by human -> executes merge, lands on Main, marks branch merged.
    approve = true;
    const promptsBeforeApprove = prompts.length;
    const landed = await call("bim_apply_output", (preview.apply_with as { args: Body }).args);
    expect(prompts.length).toBe(promptsBeforeApprove + 1);
    expect(landed).toMatchObject({
      status: "saved",
      kind: "branch_action",
      action: "approve_merge",
      branch_result: "merged",
      all_landed: true,
      branch: { id: branchId, name: "Roof Addition", state: "merged" },
      target: { id: null, name: "Main", revision: mainBefore + 1 },
      landed_on: { model_id, branch: "main" },
    });

    // Fresh readback on Main sees the landed element and merged branch state.
    const mainAfter = await branchHost.main.sequencer.head();
    expect(mainAfter.revision).toBe(mainBefore + 1);
    expect(mainAfter.elements["lvl-roof-850"]).toMatchObject({ kind: "level", name: "Roof 850" });
    expect((await branchHost.registry.get(`${model_id}~${branchId}`))?.state).toBe("merged");
  }, 180_000);

  it("refuses stale branch revisions and conflicts cleanly without mutating Main", async () => {
    const started = await apply(script('branches.create(ctx, { name: "Stale Test" });'), { branch: "main" });
    const branchId = (started.branch as { id: string }).id;
    await apply(script('ctx.edit({ type: "create_level", levelId: "lvl-stale-1", name: "Stale 1", elevationMm: 8100 });', "{ levels: true }"), { branch: branchId });

    const preview = await call("bim_run_script", {
      model_id,
      branch: branchId,
      script: { source: script('branches.approveMerge(ctx, { note: "Approve Stale 1" });') },
    });
    expect(preview).toMatchObject({ status: "previewed" });

    // Advance the branch after preview -> apply MUST return stale_preview without prompting or mutating Main.
    await apply(script('ctx.edit({ type: "create_level", levelId: "lvl-stale-2", name: "Stale 2", elevationMm: 8600 });', "{ levels: true }"), { branch: branchId });
    const mainBefore = (await branchHost.main.sequencer.head()).revision;
    const promptsBefore = prompts.length;
    const stale = await call("bim_apply_output", (preview.apply_with as { args: Body }).args);
    expect(stale).toMatchObject({ status: "stale_preview", nothing_changed: true });
    expect(prompts.length).toBe(promptsBefore);
    expect((await branchHost.main.sequencer.head()).revision).toBe(mainBefore);

    // Conflict between branch and Main -> refused at preview with no apply_with.
    const conflictBranch = await apply(script('branches.create(ctx, { name: "Conflict Test" });'), { branch: "main" });
    const conflictId = (conflictBranch.branch as { id: string }).id;
    const firstLevel = Object.values((await branchHost.main.sequencer.head()).elements).find((el) => el.kind === "level" && !("deleted" in el && el.deleted))!;
    await apply(script(`ctx.edit({ type: "update_level", levelId: ${JSON.stringify(firstLevel.id)}, name: "Main Renamed" });`, "{ levels: true }"), { branch: "main" });
    await apply(script(`ctx.edit({ type: "update_level", levelId: ${JSON.stringify(firstLevel.id)}, name: "Branch Renamed" });`, "{ levels: true }"), { branch: conflictId });

    const mainBeforeConflict = (await branchHost.main.sequencer.head()).revision;
    const conflictPreview = await call("bim_run_script", {
      model_id,
      branch: conflictId,
      script: { source: script("branches.approveMerge(ctx);") },
    });
    expect(conflictPreview).toMatchObject({ status: "has_issues", nothing_changed: true, message: expect.stringMatching(/conflict/i) });
    expect(conflictPreview.apply_with).toBeUndefined();
    expect((await branchHost.main.sequencer.head()).revision).toBe(mainBeforeConflict);
  }, 180_000);

  it("never bypasses human approval under --approve auto or branches.setApprovals({ approvals: 'none' })", async () => {
    // Enable branch approvals: "none" on Main first.
    await apply(script('branches.setApprovals(ctx, { approvals: "none" });'), { branch: "main" });
    const started = await apply(script('branches.create(ctx, { name: "Auto Gate Check" });'), { branch: "main" });
    const branchId = (started.branch as { id: string }).id;
    await apply(script('ctx.edit({ type: "create_level", levelId: "lvl-auto-850", name: "Auto 850", elevationMm: 9100 });', "{ levels: true }"), { branch: branchId });

    // Connect a second client to an --approve auto host: approveMerge MUST STILL prompt via elicitation!
    const autoHost = createLocalHost({ server, repoRoot: REPO_ROOT, approve: "auto", branchMerges });
    const autoMcp = createBimToolServer({ host: autoHost, schemas: LOCAL_SCHEMAS, runsWhere: LOCAL_RUNS_WHERE });
    const autoClient = new Client({ name: "auto-check", version: "1.0.0" }, { capabilities: { elicitation: {} } });
    let autoPrompts = 0;
    autoClient.setRequestHandler(ElicitRequestSchema, async () => {
      autoPrompts += 1;
      return { action: "decline" };
    });
    const [cSide, sSide] = InMemoryTransport.createLinkedPair();
    await Promise.all([autoMcp.connect(sSide), autoClient.connect(cSide)]);
    try {
      const autoCall = async (name: string, args: Body) => bodyOf(await autoClient.callTool({ name, arguments: args }));
      const preview = await autoCall("bim_run_script", {
        model_id,
        branch: branchId,
        script: { source: script("branches.approveMerge(ctx);") },
      });
      expect(preview).toMatchObject({ status: "previewed", approval: "ask_every_time", approval_asks: "every_time" });
      expect(preview.lands_without_approval).toBeUndefined();
      const mainBefore = (await branchHost.main.sequencer.head()).revision;
      const res = await autoCall("bim_apply_output", (preview.apply_with as { args: Body }).args);
      expect(autoPrompts).toBe(1);
      expect(res).toMatchObject({ status: "not_approved", nothing_changed: true });
      expect((await branchHost.main.sequencer.head()).revision).toBe(mainBefore);
    } finally {
      await autoClient.close();
      autoHost.dispose();
    }
  }, 180_000);

  it("refuses cleanly on read-only hosts and servers without merge execution or merge reviews", async () => {
    const started = await apply(script('branches.create(ctx, { name: "Guard Test" });'), { branch: "main" });
    const branchId = (started.branch as { id: string }).id;
    await apply(script('ctx.edit({ type: "create_level", levelId: "lvl-guard-850", name: "Guard 850", elevationMm: 9600 });', "{ levels: true }"), { branch: branchId });

    // Read-only host refuses at preview.
    const roHost = createLocalHost({ server, repoRoot: REPO_ROOT, approve: "ask", readOnly: true, branchMerges });
    const roMcp = createBimToolServer({ host: roHost, schemas: LOCAL_SCHEMAS, runsWhere: LOCAL_RUNS_WHERE });
    const roClient = new Client({ name: "ro-check", version: "1.0.0" }, { capabilities: { elicitation: {} } });
    const [roC, roS] = InMemoryTransport.createLinkedPair();
    await Promise.all([roMcp.connect(roS), roClient.connect(roC)]);
    try {
      const roPreview = bodyOf(await roClient.callTool({
        name: "bim_run_script",
        arguments: { model_id, branch: branchId, script: { source: script("branches.approveMerge(ctx);") } },
      }));
      expect(roPreview).toMatchObject({ status: "has_issues", nothing_changed: true, message: expect.stringMatching(/read-only/i) });
      expect(roPreview.apply_with).toBeUndefined();
    } finally {
      await roClient.close();
      roHost.dispose();
    }

    // Host without branchMerges executor refuses with MERGE_EXECUTION_UNAVAILABLE_MESSAGE.
    const noExecHost = createLocalHost({ server, repoRoot: REPO_ROOT, approve: "ask" });
    const noExecMcp = createBimToolServer({ host: noExecHost, schemas: LOCAL_SCHEMAS, runsWhere: LOCAL_RUNS_WHERE });
    const noExecClient = new Client({ name: "no-exec", version: "1.0.0" }, { capabilities: { elicitation: {} } });
    const [neC, neS] = InMemoryTransport.createLinkedPair();
    await Promise.all([noExecMcp.connect(neS), noExecClient.connect(neC)]);
    try {
      const nePreview = bodyOf(await noExecClient.callTool({
        name: "bim_run_script",
        arguments: { model_id, branch: branchId, script: { source: script("branches.approveMerge(ctx);") } },
      }));
      expect(nePreview).toMatchObject({ status: "has_issues", nothing_changed: true, message: MERGE_EXECUTION_UNAVAILABLE_MESSAGE });
      expect(nePreview.apply_with).toBeUndefined();
    } finally {
      await noExecClient.close();
      noExecHost.dispose();
    }

    // Model server without merge reviews (branches:merge) refuses with MERGE_REVIEWS_UNAVAILABLE_MESSAGE.
    const plainModels = startInMemoryModelServer({ branches: true, seededModelsOnly: true });
    await plainModels.seed(starterModel("no-merge-reviews"));
    const plainHost = createLocalHost({ server: plainModels, repoRoot: REPO_ROOT, approve: "ask", branchMerges });
    const plainMcp = createBimToolServer({ host: plainHost, schemas: LOCAL_SCHEMAS, runsWhere: LOCAL_RUNS_WHERE });
    const plainClient = new Client({ name: "plain-check", version: "1.0.0" }, { capabilities: { elicitation: {} } });
    plainClient.setRequestHandler(ElicitRequestSchema, async () => ({ action: "accept", content: { approve: true } }));
    const [pC, pS] = InMemoryTransport.createLinkedPair();
    await Promise.all([plainMcp.connect(pS), plainClient.connect(pC)]);
    try {
      const created = bodyOf(await plainClient.callTool({
        name: "bim_run_script",
        arguments: { model_id: "no-merge-reviews", script: { source: script('branches.create(ctx, { name: "Plain" });') } },
      }));
      const saved = bodyOf(await plainClient.callTool({ name: "bim_apply_output", arguments: (created.apply_with as { args: Body }).args }));
      const plainId = (saved.branch as { id: string }).id;
      const preview = bodyOf(await plainClient.callTool({
        name: "bim_run_script",
        arguments: { model_id: "no-merge-reviews", branch: plainId, script: { source: script("branches.approveMerge(ctx);") } },
      }));
      expect(preview).toMatchObject({ status: "has_issues", nothing_changed: true, message: MERGE_REVIEWS_UNAVAILABLE_MESSAGE });
      expect(preview.apply_with).toBeUndefined();
    } finally {
      await plainClient.close();
      plainHost.dispose();
      await plainModels.close();
    }
  }, 180_000);
});
