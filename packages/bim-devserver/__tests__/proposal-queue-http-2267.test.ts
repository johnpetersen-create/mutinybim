/**
 * @jest-environment node
 *
 * Unit tests for DevProposalQueue baseRevision pinning, idempotent
 * deduplication, command validation, and HTTP security boundaries (#2267).
 */
import type { AddressInfo } from "node:net";
import { createServer as createHttpServer } from "node:http";
import { InMemoryBranchHost } from "@permitzip/bim-sync";
import { DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { createDevProposalQueueHandler, DevProposalQueue, ProposalQueueConflictError } from "../src/showcase-proposals";

describe("DevProposalQueue HTTP and enqueue invariants (#2267)", () => {
  test("enforces baseRevision pinning, idempotent deduplication, command validation, and HTTP security boundaries", async () => {
    const modelId = "proposal-http-guard-test";
    let model: ModelState = { modelId, revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
    const init = withUpgradePolicy(() => true, () => executeCommand(model, { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 } as Command));
    if (!init.ok) throw new Error(init.error.message);
    model = init.model;

    const host = await InMemoryBranchHost.start(model);
    const queue = new DevProposalQueue(host, () => "2026-12-30T00:00:00.000Z");
    const headRev = Number((await host.main.sequencer.head()).revision);

    const batchCmd = {
      type: "batch_edits",
      label: "Add two walls",
      commands: [
        {
          type: "create_element",
          elementId: "w-1",
          kind: "wall",
          levelId: "L1",
          size: { thicknessMm: 150, heightMm: 3000 },
          placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 3000, y: 0 } },
        },
        {
          type: "create_element",
          elementId: "w-2",
          kind: "wall",
          levelId: "L1",
          size: { thicknessMm: 150, heightMm: 3000 },
          placement: { kind: "line", start: { x: 0, y: 2000 }, end: { x: 3000, y: 2000 } },
        },
      ],
    } as unknown as Command;

    // Stale baseRevision throws ProposalQueueConflictError("stale_revision")
    await expect(queue.enqueueWithMeta({
      id: "mcp-stale",
      title: "Add two walls",
      summary: "Two walls",
      agent: "MCP Client",
      modelId,
      baseRevision: headRev + 1,
      commands: [batchCmd],
    })).rejects.toThrow(ProposalQueueConflictError);

    // Server-only commands are refused
    await expect(queue.enqueueWithMeta({
      id: "mcp-bad-cmd",
      title: "Bad server command",
      summary: "Bad",
      agent: "MCP Client",
      modelId,
      baseRevision: headRev,
      commands: [{ type: "merge_branch_part", branchModelId: modelId, discipline: "review", label: "spoof" } as Command],
    })).rejects.toThrow();

    // First enqueue succeeds with deduplicated: false and counts nested batch steps
    const first = await queue.enqueueWithMeta({
      id: "mcp-dedupe-1",
      title: "Add two walls",
      summary: "Two walls",
      agent: "MCP Client",
      modelId,
      baseRevision: headRev,
      commands: [batchCmd],
    });
    expect(first.deduplicated).toBe(false);
    const view1 = await queue.describeById("mcp-dedupe-1");
    expect(view1?.stepCount).toBe(2);

    // Identical re-enqueue deduplicates without changing reviewVersion
    const second = await queue.enqueueWithMeta({
      id: "mcp-dedupe-1",
      title: "Add two walls",
      summary: "Two walls",
      agent: "MCP Client",
      modelId,
      baseRevision: headRev,
      commands: [batchCmd],
    });
    expect(second.deduplicated).toBe(true);
    expect(second.record.reviewVersion).toBe(first.record.reviewVersion);

    // HTTP handler checks: 415 non-JSON, 403 cross-origin, 403 sec-fetch-site, 409 stale baseRevision, 200 deduplicated, 400 invalid command
    const handler = createDevProposalQueueHandler(queue, { defaultModelId: modelId });
    const server = createHttpServer((req, res) => {
      const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "127.0.0.1"}`);
      void handler(req, res, url).then((handled) => {
        if (!handled) {
          res.writeHead(404);
          res.end();
        }
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const { port } = server.address() as AddressInfo;
    const base = `http://127.0.0.1:${port}`;
    try {
      const wrongType = await fetch(`${base}/api/dev/proposals`, {
        method: "POST",
        headers: { "content-type": "text/plain" },
        body: "{}",
      });
      expect(wrongType.status).toBe(415);

      const crossOrigin = await fetch(`${base}/api/dev/proposals`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: "https://evil.example" },
        body: JSON.stringify({ title: "x", agent: "a", modelId, commands: [batchCmd] }),
      });
      expect(crossOrigin.status).toBe(403);

      const crossSite = await fetch(`${base}/api/dev/proposals`, {
        method: "POST",
        headers: { "content-type": "application/json", "sec-fetch-site": "cross-site" },
        body: JSON.stringify({ title: "x", agent: "a", modelId, commands: [batchCmd] }),
      });
      expect(crossSite.status).toBe(403);

      const badCmdHttp = await fetch(`${base}/api/dev/proposals`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ title: "Bad", agent: "MCP Client", modelId, baseRevision: headRev, commands: [{ type: "not_a_real_command" }] }),
      });
      expect(badCmdHttp.status).toBe(400);

      const staleHttp = await fetch(`${base}/api/dev/proposals`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: "mcp-stale-http", title: "Add two walls", agent: "MCP Client", modelId, baseRevision: headRev + 5, commands: [batchCmd] }),
      });
      expect(staleHttp.status).toBe(409);

      const dedupeHttp = await fetch(`${base}/api/dev/proposals`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: "mcp-dedupe-1", title: "Add two walls", summary: "Two walls", agent: "MCP Client", modelId, baseRevision: headRev, commands: [batchCmd] }),
      });
      expect(dedupeHttp.status).toBe(200);
      expect(await dedupeHttp.json()).toMatchObject({ deduplicated: true, proposal: { id: "mcp-dedupe-1", reviewVersion: first.record.reviewVersion } });
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  test("returns 404 when disabled (external authority mode)", async () => {
    const modelId = "disabled-queue-test";
    const model: ModelState = { modelId, revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
    const host = await InMemoryBranchHost.start(model);
    const queue = new DevProposalQueue(host);
    const handler = createDevProposalQueueHandler(queue, { defaultModelId: modelId, disabled: true });
    const server = createHttpServer((req, res) => {
      const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "127.0.0.1"}`);
      void handler(req, res, url).then((handled) => {
        if (!handled) {
          res.writeHead(404);
          res.end();
        }
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const { port } = server.address() as AddressInfo;
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/dev/proposals`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      });
      expect(res.status).toBe(404);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
