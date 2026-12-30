/**
 * @jest-environment node
 *
 * Issue #1488 (#787 §3): Script kit `branches.reverseMerge` through live MCP
 * core tools (`bim_script_reference`, `bim_run_script`, `bim_apply_output`).
 *
 * Proves:
 * - Default MCP tool count stays within `CORE_TOOL_BUDGET` (<= 10).
 * - `bim_script_reference` discovers `branches.reverseMerge` for natural queries
 *   ("reverse merge", "revert merge", "undo a specific merge") while preserving
 *   prior rankings ("merge branch" -> `branches.proposeMerge`).
 * - `bim_run_script` previews `branches.reverseMerge({ revision: 2 })` without
 *   modifying Main or creating any branch, reporting removed lobby elements and
 *   kept later roof revisions.
 * - `bim_apply_output` requires approval, refuses stale previews if Main advances
 *   between preview and apply, and on approval creates a new open reversal branch
 *   forked from Main while leaving Main unchanged until reviewed & merged.
 */
import { resolve } from "node:path";
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { InMemoryBranchHost, sequencerLander, type HubConnection } from "@permitzip/bim-sync";
import {
  CORE_TOOL_BUDGET,
  LOCAL_SCHEMAS,
  createBimToolServer,
} from "@permitzip/bim-mcp";
import {
  LOCAL_RUNS_WHERE,
  createLocalHost,
  starterModel,
  type LocalModelServer,
} from "@permitzip/bim-mcp/local";

const REPO_ROOT = resolve(__dirname, "../../..");

type Body = Record<string, unknown>;

function bodyOf(result: unknown): Body {
  const content = (result as { content?: { type: string; text?: string }[] }).content ?? [];
  const text = content[0]?.text ?? "";
  return text.trimStart().startsWith("{") ? (JSON.parse(text) as Body) : { message: text };
}

function reverseScript(revision: number, summary?: string): string {
  const sum = summary ? `, summary: ${JSON.stringify(summary)}` : "";
  return [
    'import { defineScript, branches } from "@permitzip/bim-script";',
    "export default defineScript({",
    '  kind: "layout",',
    "  reads: {},",
    "  parameters: {},",
    "  run(ctx) {",
    `    branches.reverseMerge(ctx, { revision: ${revision}${sum} });`,
    `    ctx.label("Reverse merge Rev ${revision}");`,
    "  },",
    "});",
    "",
  ].join("\n");
}

describe("MCP branches.reverseMerge (#1488)", () => {
  jest.setTimeout(60_000);

  beforeAll(() => {
    installFirstPartyAddOns();
  });

  it("discovers branches.reverseMerge, previews without mutating Main, refuses stale Main moves, and creates a reversal branch on approval", async () => {
    const modelId = "mcp-reverse-1488";
    const branchHost = await InMemoryBranchHost.start(starterModel(modelId));
    const modelServer: LocalModelServer = {
      url: "memory://mutinybim/sync",
      models: () => [modelId],
      async seed() {},
      async head(id) {
        if (id === modelId) return branchHost.main.sequencer.head();
        const opened = await branchHost.open(id);
        return opened ? opened.sequencer.head() : null;
      },
      async close() {},
      socketFactory: (url, handlers) => {
        const parsed = new URL(url);
        const requested = parsed.searchParams.get("model") ?? modelId;
        const connId = `mcp-${Math.random().toString(36).slice(2)}`;
        let joinedHub: typeof branchHost.main.hub | null = null;
        const conn: HubConnection = { id: connId, send: (data) => handlers.onMessage(data) };
        const ready = (async () => {
          const served = requested === modelId ? branchHost.main : await branchHost.open(requested);
          if (!served) throw new Error(`Unknown model ${requested}`);
          joinedHub = served.hub;
          served.hub.join(conn);
          queueMicrotask(() => handlers.onOpen());
        })();
        return {
          send: (data) => {
            void ready.then(() => joinedHub?.handle(conn, data));
          },
          close: () => {
            void ready.then(() => {
              joinedHub?.leave(conn);
              handlers.onClose("closed");
            });
          },
        };
      },
    };
    const host = createLocalHost({
      server: modelServer,
      repoRoot: REPO_ROOT,
      approve: "ask",
    });
    const mcpServer = createBimToolServer({
      host,
      schemas: LOCAL_SCHEMAS,
      runsWhere: LOCAL_RUNS_WHERE,
      version: "0.2.0-test",
    });

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client(
      { name: "reverse-merge-test", version: "1.0.0" },
      { capabilities: { elicitation: { form: {} } } },
    );
    let approveDecision: "accept" | "decline" = "accept";
    client.setRequestHandler(ElicitRequestSchema, async () => ({
      action: approveDecision,
      ...(approveDecision === "accept" ? { content: { approve: true } } : {}),
    }));

    try {
      await mcpServer.connect(serverTransport);
      await client.connect(clientTransport);

      // 1. Default MCP tool budget stays <= 10.
      const tools = await client.listTools();
      expect(tools.tools.length).toBeLessThanOrEqual(CORE_TOOL_BUDGET);

      // 2. Natural reference discovery finds branches.reverseMerge without regressing "merge branch".
      const revSearch = bodyOf(await client.callTool({ name: "bim_script_reference", arguments: { search: "reverse merge" } }));
      const revNames = ((revSearch.hits as { name: string }[] | undefined) ?? []).map((f) => f.name);
      expect(revNames[0]).toBe("branches.reverseMerge");

      const mergeSearch = bodyOf(await client.callTool({ name: "bim_script_reference", arguments: { search: "merge branch" } }));
      const mergeNames = ((mergeSearch.hits as { name: string }[] | undefined) ?? []).map((f) => f.name);
      expect(mergeNames[0]).toBe("branches.proposeMerge");

      // 3. Seed exact Issue #1488 history on the real local InMemoryBranchHost:
      //    Rev 1: seed roof wall on Main
      //    Rev 2: merge "Add lobby" branch (adds wall-lobby) onto Main via sequencerLander
      //    Rev 3: unrelated roof edit on Main
      const alice = { id: "alice", name: "Alice", kind: "human" as const };
      const bob = { id: "bob", name: "Bob", kind: "human" as const };
      const levelId = Object.values((await branchHost.main.sequencer.head()).elements).find((el) => el.kind === "level")!.id;
      const seed = await branchHost.main.sequencer.submit({
        idempotencyKey: "seed-1488-roof",
        baseRevision: 0,
        actor: alice,
        command: {
          type: "add_architecture",
          levelId,
          walls: [
            {
              wallId: "wall-roof",
              start: { x: 0, y: 0 },
              end: { x: 8000, y: 0 },
              heightMm: 3000,
              thicknessMm: 200,
            },
          ],
          openings: [],
          rooms: [],
          casework: [],
        },
      });
      expect(seed.status).toBe("committed");

      const lobbyBranch = await branchHost.registry.create({
        baseModelId: modelId,
        name: "Add lobby",
        baseRevision: 1,
        createdBy: alice.id,
      });
      const servedLobby = (await branchHost.open(lobbyBranch.modelId))!;
      const addLobby = await servedLobby.sequencer.submit({
        idempotencyKey: "add-lobby-wall",
        baseRevision: 1,
        actor: alice,
        command: {
          type: "add_architecture",
          levelId,
          walls: [
            {
              wallId: "wall-lobby",
              start: { x: 0, y: 4000 },
              end: { x: 5000, y: 4000 },
              heightMm: 3000,
              thicknessMm: 200,
            },
          ],
          openings: [],
          rooms: [],
          casework: [],
        },
      });
      expect(addLobby.status).toBe("committed");
      const lobbyWallRecord = (await servedLobby.sequencer.head()).elements["wall-lobby"]!;
      const landedLobby = await sequencerLander({
        sequencer: branchHost.main.sequencer,
        actor: alice,
        branchModelId: lobbyBranch.modelId,
      }).land({
        writes: [{ elementId: lobbyWallRecord.id, record: lobbyWallRecord }],
        add: [],
        remove: [],
        label: 'Merge "Add lobby"',
        discipline: "architecture",
        mainHead: 1,
        sourceRevision: 2,
      });
      expect(landedLobby).toEqual({ ok: true, revision: 2 });
      await branchHost.registry.markMerged(lobbyBranch.modelId);

      const roofEdit = await branchHost.main.sequencer.submit({
        idempotencyKey: "edit-roof-1488",
        baseRevision: 2,
        actor: bob,
        command: {
          type: "set_element_thickness",
          elementIds: ["wall-roof"],
          thicknessMm: 260,
        },
      });
      expect(roofEdit.status).toBe("committed");
      expect((await branchHost.main.sequencer.head()).revision).toBe(3);

      // 4. Preview `branches.reverseMerge({ revision: 2 })` via bim_run_script.
      const preview = bodyOf(
        await client.callTool({
          name: "bim_run_script",
          arguments: {
            model_id: modelId,
            script: { source: reverseScript(2, "Reverse lobby merge") },
          },
        }),
      );
      expect(preview).toMatchObject({ status: "previewed", nothing_changed: true });
      const revPreview = preview.reverse_merge as Record<string, unknown>;
      expect(revPreview).toMatchObject({
        status: "preview",
        main_head: 3,
        deletes: ["wall-lobby"],
      });
      expect((revPreview.kept_later_revisions as { revision: number }[]).map((k) => k.revision)).toEqual([3]);
      // Main stayed untouched.
      expect((await branchHost.main.sequencer.head()).revision).toBe(3);

      // 5. Declining approval leaves nothing changed.
      const applyArgs = (preview.apply_with as { args: Record<string, unknown> }).args;
      approveDecision = "decline";
      const declined = bodyOf(await client.callTool({ name: "bim_apply_output", arguments: applyArgs }));
      expect(declined.nothing_changed).toBe(true);
      expect((await branchHost.registry.list(modelId)).length).toBe(1);

      // 6. Approving creates the reversal branch while keeping Main at Rev 3!
      approveDecision = "accept";
      const applied = bodyOf(await client.callTool({ name: "bim_apply_output", arguments: applyArgs }));
      expect(applied.status).toBe("saved");
      expect(applied.branch_result).toBe("created");
      const createdInfo = applied.reverse_merge as { branch?: { id: string; model_id: string }; branch_head?: number };
      expect(createdInfo.branch?.id).toBeTruthy();
      expect(createdInfo.branch_head).toBe(4);

      // Main is STILL unchanged at Rev 3 until the reversal branch is reviewed & merged!
      const mainAfter = await branchHost.main.sequencer.head();
      expect(mainAfter.revision).toBe(3);
      expect(mainAfter.elements["wall-lobby"]).toBeDefined();

      // The reversal branch has wall-lobby removed and wall-roof kept!
      const revServed = (await branchHost.open(createdInfo.branch!.model_id))!;
      const revHead = await revServed.sequencer.head();
      expect(revHead.elements["wall-lobby"]).toBeUndefined();
      expect((revHead.elements["wall-roof"] as { thickness?: number })?.thickness).toBe(260);

      // 7. Stale preview check: advance Main to Rev 4 and attempt to apply the earlier Rev 3 preview -> stale_preview!
      await branchHost.main.sequencer.submit({
        idempotencyKey: "edit-roof-again-1488",
        baseRevision: 3,
        actor: bob,
        command: {
          type: "set_element_thickness",
          elementIds: ["wall-roof"],
          thicknessMm: 280,
        },
      });
      const stale = bodyOf(await client.callTool({ name: "bim_apply_output", arguments: applyArgs }));
      expect(stale.status).toBe("stale_preview");
      expect(stale.nothing_changed).toBe(true);
    } finally {
      await client.close();
      await mcpServer.close();
      host.dispose();
      await modelServer.close();
    }
  });
});
