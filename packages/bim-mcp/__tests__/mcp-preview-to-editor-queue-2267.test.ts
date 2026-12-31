/**
 * @jest-environment node
 *
 * Issue #2267 (Later Step 1): Routing a `bim_run_script` preview from an
 * outside MCP client into the editor's Proposal Review Queue without
 * auto-applying or adding a new MCP tool.
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { resolve } from "node:path";
import { WebSocketServer } from "ws";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { InMemoryBranchHost, presenceSender, type SyncHub } from "@permitzip/bim-sync";
import { createDevProposalQueueHandler, DevProposalQueue } from "../../bim-devserver/src/showcase-proposals";
import { proposalQueueSchema } from "../../bim-editor/src/editor/proposals/schemas";
import { CORE_TOOLS, CORE_TOOL_BUDGET, createBimToolServer, LOCAL_SCHEMAS } from "@permitzip/bim-mcp";
import { createLocalHost, devServerProposalQueue, READ_ONLY_REFUSAL, remoteModelServer, startInMemoryModelServer, starterModel } from "@permitzip/bim-mcp/local";

const REPO_ROOT = resolve(__dirname, "../../..");

const TWO_WALLS_SCRIPT = `
import { defineScript, building, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true },
  parameters: {},
  run(ctx) {
    ctx.label("Add two studio partition walls");
    ctx.note({ publicNote: "Proposed partition walls routed from MCP preview." });
    const level = ctx.model.levels()[0]!;
    const w1 = building.wall(ctx, {
      id: "w-mcp-2267-a",
      level: level.id,
      from: { x: units.ft(10), y: units.ft(10) },
      to: { x: units.ft(20), y: units.ft(10) },
      thickness: units.in(6),
      height: units.ft(10),
    });
    const w2 = building.wall(ctx, {
      id: "w-mcp-2267-b",
      level: level.id,
      from: { x: units.ft(10), y: units.ft(18) },
      to: { x: units.ft(20), y: units.ft(18) },
      thickness: units.in(6),
      height: units.ft(10),
    });
    ctx.report("walls", [w1, w2]);
  },
});
`;

const READ_ONLY_SCRIPT = `
import { defineScript } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true },
  parameters: {},
  run(ctx) {
    ctx.report("level_count", ctx.model.levels().length);
  },
});
`;

const PART_TYPE_SCRIPT = `
import { defineScript, parts, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "part",
  reads: {},
  parameters: {},
  run(ctx) {
    const p = parts.part("Test Box", { type: "Test", category: "mechanical_equipment" });
    p.box({ length: units.in(24), width: units.in(24), height: units.in(24) });
    ctx.parts.define("acme.test_box", p.build());
  },
});
`;

function parseToolJson(result: Awaited<ReturnType<Client["callTool"]>>): Record<string, unknown> {
  const blocks = result.content as { type: string; text?: string }[];
  const text = blocks.find((b) => b.type === "text")?.text ?? "";
  return JSON.parse(text) as Record<string, unknown>;
}

interface LiveSyncWithQueue {
  readonly origin: string;
  readonly wsUrl: string;
  readonly modelId: string;
  readonly host: InMemoryBranchHost;
  readonly queue: DevProposalQueue;
  close(): Promise<void>;
}

async function startLiveSyncWithQueue(modelId: string): Promise<LiveSyncWithQueue> {
  const model = starterModel(modelId);
  const host = await InMemoryBranchHost.start(model);
  const queue = new DevProposalQueue(host);
  const proposalHandler = createDevProposalQueueHandler(queue, { defaultModelId: modelId });

  const httpServer = createServer((req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "127.0.0.1"}`);
    void proposalHandler(req, res, url).then((handled) => {
      if (!handled) {
        res.writeHead(404, { "content-type": "text/plain" });
        res.end("Not found");
      }
    });
  });

  const wss = new WebSocketServer({ server: httpServer, path: "/sync" });
  wss.on("connection", (socket, request) => {
    const conn = { id: `test-${Math.random().toString(36).slice(2)}`, send: presenceSender(socket, request.socket) };
    let joined: SyncHub | null = null;
    let chain: Promise<void> = Promise.resolve();
    const receive = async (raw: string) => {
      if (!joined) {
        const parsed = JSON.parse(raw) as { type?: string; modelId?: string };
        const target = (parsed.modelId ? await host.open(parsed.modelId) : null) ?? host.main;
        joined = target.hub;
        joined.join(conn);
      }
      await joined.handle(conn, raw);
    };
    socket.on("message", (data) => {
      chain = chain.then(() => receive(data.toString()));
    });
    socket.on("close", () => {
      chain = chain.then(() => joined?.leave(conn));
    });
  });

  await new Promise<void>((resolveListen) => httpServer.listen(0, "127.0.0.1", () => resolveListen()));
  const { port } = httpServer.address() as AddressInfo;
  const origin = `http://127.0.0.1:${port}`;
  const wsUrl = `ws://127.0.0.1:${port}/sync`;

  return {
    origin,
    wsUrl,
    modelId,
    host,
    queue,
    async close() {
      for (const client of wss.clients) client.terminate();
      await new Promise<void>((r) => wss.close(() => r()));
      httpServer.closeAllConnections();
      await new Promise<void>((r) => httpServer.close(() => r()));
    },
  };
}

describe("MCP bim_run_script preview to editor proposal review queue (#2267)", () => {
  beforeAll(() => {
    installFirstPartyAddOns();
  });

  test("routes a checked edits preview into the live editor queue without mutating the model, deduplicates retries, and supports decline, approve, and partial keep", async () => {
    const modelId = "mcp-queue-e2e";
    const live = await startLiveSyncWithQueue(modelId);
    const remote = remoteModelServer(live.wsUrl, [modelId]);
    const mcpHost = createLocalHost({
      server: remote,
      repoRoot: REPO_ROOT,
      approve: "auto",
      queueEditorProposal: devServerProposalQueue(live.wsUrl),
    });
    const server = createBimToolServer({ host: mcpHost, schemas: LOCAL_SCHEMAS });
    const client = new Client({ name: "outside-mcp-client", version: "1.0.0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(b), client.connect(a)]);

    try {
      // Core tool count stays strictly within CORE_TOOL_BUDGET (10 tools; no new MCP tool added).
      const listedTools = (await client.listTools()).tools.map((t) => t.name);
      expect(listedTools.length).toBeLessThanOrEqual(CORE_TOOL_BUDGET);
      expect(listedTools).toEqual([...CORE_TOOLS]);

      const beforeHead = await live.host.main.sequencer.head();
      const beforeRev = Number(beforeHead.revision);

      // 1. Preview WITHOUT queue_in_editor stays 100% backward compatible and leaves the editor queue empty.
      const normalPreview = parseToolJson(await client.callTool({
        name: "bim_run_script",
        arguments: {
          model_id: modelId,
          script: { source: TWO_WALLS_SCRIPT, reads: { levels: true } },
        },
      }));
      expect(normalPreview).toMatchObject({ status: "previewed" });
      expect(normalPreview.editor_queue).toBeUndefined();
      expect(await live.queue.list(modelId)).toHaveLength(0);
      expect(Number((await live.host.main.sequencer.head()).revision)).toBe(beforeRev);

      // 2. Preview WITH queue_in_editor: true routes the exact proposal into the editor queue without saving.
      const queuedPreview = parseToolJson(await client.callTool({
        name: "bim_run_script",
        arguments: {
          model_id: modelId,
          script: { source: TWO_WALLS_SCRIPT, reads: { levels: true } },
          queue_in_editor: true,
        },
      }));
      expect(queuedPreview.status).toBe("previewed");
      expect(queuedPreview.editor_queue).toMatchObject({
        status: "queued",
        proposal_id: expect.stringMatching(/^mcp-[0-9a-f]{16}$/),
        review_version: expect.any(String),
        model_id: modelId,
        base_revision: beforeRev,
        deduplicated: false,
        review_url: `${live.origin}/m/${encodeURIComponent(modelId)}`,
      });
      // Model revision MUST NOT change on preview/enqueue!
      expect(Number((await live.host.main.sequencer.head()).revision)).toBe(beforeRev);
      expect((await live.host.main.sequencer.head()).elements["w-mcp-2267-a-1"]).toBeUndefined();

      // Editor GET /api/dev/proposals returns a valid proposalQueueSchema payload with exact diff + elements.
      const queueRes = await fetch(`${live.origin}/api/dev/proposals?model=${encodeURIComponent(modelId)}`);
      expect(queueRes.status).toBe(200);
      const parsedQueue = proposalQueueSchema.safeParse(await queueRes.json());
      expect(parsedQueue.success).toBe(true);
      if (!parsedQueue.success) throw new Error(parsedQueue.error.message);
      expect(parsedQueue.data.proposals).toHaveLength(1);
      const queued = parsedQueue.data.proposals[0]!;
      const eq = queuedPreview.editor_queue as { proposal_id: string; review_version: string };
      expect(queued.id).toBe(eq.proposal_id);
      expect(queued.reviewVersion).toBe(eq.review_version);
      expect(queued.baseRevision).toBe(beforeRev);
      expect(queued.status).toBe("pending");
      expect(queued.title).toBe("Add two studio partition walls");
      expect(queued.agent).toBe("MCP Client");
      expect(queued.stepCount).toBeGreaterThanOrEqual(2);
      expect(queued.diff.counts.added).toBeGreaterThanOrEqual(2);
      expect(queued.diff.changedIds).toEqual(expect.arrayContaining(["w-mcp-2267-a-1", "w-mcp-2267-b-1"]));
      expect(queued.afterElements["w-mcp-2267-a-1"]).toBeTruthy();
      expect(queued.afterElements["w-mcp-2267-b-1"]).toBeTruthy();

      // 3. Re-previewing the exact same script deduplicates cleanly without creating a duplicate or changing reviewVersion.
      const retryPreview = parseToolJson(await client.callTool({
        name: "bim_run_script",
        arguments: {
          model_id: modelId,
          script: { source: TWO_WALLS_SCRIPT, reads: { levels: true } },
          queue_in_editor: true,
        },
      }));
      expect(retryPreview.editor_queue).toMatchObject({
        status: "queued",
        proposal_id: eq.proposal_id,
        review_version: eq.review_version,
        deduplicated: true,
      });
      expect(await live.queue.list(modelId)).toHaveLength(1);

      // 4. Reviewer declines in the editor: proposal becomes declined and model stays at beforeRev.
      const declineRes = await fetch(`${live.origin}/api/dev/proposals/${encodeURIComponent(queued.id)}/decline`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ reviewVersion: queued.reviewVersion }),
      });
      expect(declineRes.status).toBe(200);
      expect(Number((await live.host.main.sequencer.head()).revision)).toBe(beforeRev);
      expect((await live.queue.describeById(queued.id))?.status).toBe("declined");

      // 5. Re-queueing after decline creates a fresh pending reviewVersion, and partial Keep lands ONLY the kept wall!
      const requeued = parseToolJson(await client.callTool({
        name: "bim_run_script",
        arguments: {
          model_id: modelId,
          script: { source: TWO_WALLS_SCRIPT, reads: { levels: true } },
          queue_in_editor: true,
        },
      }));
      const eq2 = requeued.editor_queue as { status: string; proposal_id: string; review_version: string; deduplicated: boolean };
      expect(eq2.status).toBe("queued");
      expect(eq2.deduplicated).toBe(false);
      expect(eq2.review_version).not.toBe(eq.review_version);

      const keepRes = await fetch(`${live.origin}/api/dev/proposals/${encodeURIComponent(eq2.proposal_id)}/keep`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          reviewVersion: eq2.review_version,
          actor: "Reviewer",
          keep: ["w-mcp-2267-a-1"],
          note: "Hold the second partition for furniture layout.",
        }),
      });
      expect(keepRes.status).toBe(200);
      const afterKeepHead = await live.host.main.sequencer.head();
      expect(Number(afterKeepHead.revision)).toBe(beforeRev + 1);
      expect(afterKeepHead.elements["w-mcp-2267-a-1"]).toBeDefined();
      expect(afterKeepHead.elements["w-mcp-2267-b-1"]).toBeUndefined();

      // 6. Calling bim_apply_output with the old preview's apply_with.args now safely refuses without mutating the model!
      const applyWith = requeued.apply_with as { tool: string; args: Record<string, unknown> };
      const staleApply = parseToolJson(await client.callTool({
        name: applyWith.tool,
        arguments: applyWith.args,
      }));
      expect(["stale_preview", "refused"]).toContain(staleApply.status);
      expect(staleApply.nothing_changed).toBe(true);
      expect(Number((await live.host.main.sequencer.head()).revision)).toBe(beforeRev + 1);
    } finally {
      await client.close();
      mcpHost.dispose();
      await remote.close();
      await live.close();
    }
  }, 60_000);

  test("honestly reports skipped, unsupported, unavailable, and read-only refusal outcomes", async () => {
    const models = startInMemoryModelServer();
    await models.seed(starterModel("local-demo"));

    // Standalone host without queueEditorProposal -> unavailable
    const standaloneHost = createLocalHost({ server: models, repoRoot: REPO_ROOT, approve: "auto" });
    const standaloneServer = createBimToolServer({ host: standaloneHost, schemas: LOCAL_SCHEMAS });
    const standaloneClient = new Client({ name: "standalone", version: "1.0.0" });
    const [a1, b1] = InMemoryTransport.createLinkedPair();
    await Promise.all([standaloneServer.connect(b1), standaloneClient.connect(a1)]);

    // Read-only host -> refused with READ_ONLY_REFUSAL
    const readOnlyHost = createLocalHost({
      server: models,
      repoRoot: REPO_ROOT,
      readOnly: true,
      queueEditorProposal: async () => {
        throw new Error("should never be called on read-only host");
      },
    });
    const readOnlyServer = createBimToolServer({ host: readOnlyHost, schemas: LOCAL_SCHEMAS });
    const readOnlyClient = new Client({ name: "readonly", version: "1.0.0" });
    const [a2, b2] = InMemoryTransport.createLinkedPair();
    await Promise.all([readOnlyServer.connect(b2), readOnlyClient.connect(a2)]);

    try {
      const unavail = parseToolJson(await standaloneClient.callTool({
        name: "bim_run_script",
        arguments: {
          model_id: "local-demo",
          script: { source: TWO_WALLS_SCRIPT, reads: { levels: true } },
          queue_in_editor: true,
        },
      }));
      expect(unavail).toMatchObject({ status: "previewed" });
      expect(unavail.editor_queue).toMatchObject({
        status: "unavailable",
        reason: expect.stringContaining("not connected to an editor review queue"),
      });

      const readOnlyRes = parseToolJson(await readOnlyClient.callTool({
        name: "bim_run_script",
        arguments: {
          model_id: "local-demo",
          script: { source: TWO_WALLS_SCRIPT, reads: { levels: true } },
          queue_in_editor: true,
        },
      }));
      expect(readOnlyRes.status).toBe("previewed");
      expect(readOnlyRes.editor_queue).toEqual({
        status: "refused",
        reason: READ_ONLY_REFUSAL,
      });

      const noEdits = parseToolJson(await standaloneClient.callTool({
        name: "bim_run_script",
        arguments: {
          model_id: "local-demo",
          script: { source: READ_ONLY_SCRIPT, reads: { levels: true } },
          queue_in_editor: true,
        },
      }));
      expect(noEdits.status).toBe("reported");
      expect(noEdits.editor_queue).toMatchObject({
        status: "skipped",
        reason: expect.stringContaining("no model edits"),
      });

      const partTypes = parseToolJson(await standaloneClient.callTool({
        name: "bim_run_script",
        arguments: {
          model_id: "local-demo",
          script: { source: PART_TYPE_SCRIPT, reads: {} },
          queue_in_editor: true,
        },
      }));
      expect(partTypes.status).toBe("previewed");
      expect(partTypes.editor_queue).toMatchObject({
        status: "unsupported",
        reason: expect.stringContaining("part-library saves"),
      });
    } finally {
      await standaloneClient.close();
      await readOnlyClient.close();
      standaloneHost.dispose();
      readOnlyHost.dispose();
      await models.close();
    }
  }, 60_000);

  test("devServerProposalQueue restricts to loopback and maps HTTP 404, 403, 409, mismatch, and network errors cleanly", async () => {
    expect(devServerProposalQueue("wss://app.mutinybim.com/sync?key=secret")).toBeUndefined();
    expect(devServerProposalQueue("not-a-url")).toBeUndefined();

    const sampleInput = {
      id: "mcp-0123456789abcdef",
      modelId: "showcase-demo",
      baseRevision: 5,
      title: "Test change",
      summary: "Test summary",
      agent: "MCP Client",
      commands: [{ type: "create_level", levelId: "L9", name: "Level 9", elevationMm: 9000 }],
    } as const;

    const mockFetch = (status: number, body: unknown) =>
      async () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

    const q404 = devServerProposalQueue("ws://127.0.0.1:3095/sync", mockFetch(404, { error: "No queue" }))!;
    expect(await q404({}, sampleInput)).toEqual({ status: "unavailable", reason: "No queue" });

    const q403 = devServerProposalQueue("ws://127.0.0.1:3095/sync", mockFetch(403, { error: "Loopback only" }))!;
    expect(await q403({}, sampleInput)).toEqual({ status: "refused", reason: "Loopback only" });

    const q409 = devServerProposalQueue("ws://127.0.0.1:3095/sync", mockFetch(409, { error: "Model moved to Rev 6" }))!;
    expect(await q409({}, sampleInput)).toEqual({ status: "conflict", reason: "Model moved to Rev 6" });

    const qMismatch = devServerProposalQueue(
      "ws://127.0.0.1:3095/sync",
      mockFetch(201, { proposal: { id: sampleInput.id, reviewVersion: "rv-1", modelId: "other-model", baseRevision: 5 } }),
    )!;
    expect(await qMismatch({}, sampleInput)).toMatchObject({
      status: "failed",
      reason: expect.stringContaining("did not match"),
    });

    const qNet = devServerProposalQueue("ws://127.0.0.1:3095/sync", async () => {
      throw new Error("ECONNREFUSED");
    })!;
    expect(await qNet({}, sampleInput)).toMatchObject({
      status: "failed",
      reason: expect.stringContaining("ECONNREFUSED"),
    });
  });
});
