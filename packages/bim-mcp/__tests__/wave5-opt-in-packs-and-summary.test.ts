// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * Wave 5 Part 1 MCP & sync integration tests covering:
 *  - Issue #898: opt-in add-on catalog records (`save_catalog_entry`) parse and
 *    check cleanly through `parseScriptOutput`, `checkScriptOutput`, and
 *    `bim_check_output` under the model's pinned pack set
 *  - `pinned_add_ons` summary metadata (`{ id, version, digest?, tier?, loaded }`)
 *    in `summarizeModel` and `bim_model_summary`
 *  - Branch-deleted viewport tombstones hidden from `bim_model_summary` and
 *    `bim_query_elements`
 *  - #3987 native-first advisory warnings in `bim_check_output` (both script and output)
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  CATALOG_ENTRY_POINT,
  DEFAULT_SETTINGS,
  asElementId,
  executeCommand,
  type ModelState,
  type Viewport,
} from "@permitzip/bim-kernel";
import {
  PackSet,
  bindModelPacks,
  contribute,
  unbindModelPacks,
  definePack,
  setModelStateBinder,
} from "@permitzip/bim-kernel/packs";
import { checkScriptOutput, parseScriptOutput } from "@permitzip/bim-script";
import { summarizeModel } from "@permitzip/bim-sync";
import { hostDecidedApproval } from "../src/approvals";
import { registerBimSummaryReadTools } from "../src/reads/tools";
import { registerBimScriptTools } from "../src/scripts/tools";
import type { ReadToolHost, ScriptToolHost } from "../src/host";

const PROJECT_ID = "00000000-0000-4000-8000-000000000001";
const OPT_IN_PACK_ID = "acmeracks";
const OPT_IN_PACK_VERSION = "1.0.0";
const OPT_IN_RECORD_TYPE = "acmeracks.rack_type";

const optInPack = definePack(
  {
    id: OPT_IN_PACK_ID,
    version: OPT_IN_PACK_VERSION,
    kernel: "^1.0.0",
    name: "Acme Rack Catalog",
    description: "Test opt-in add-on registering a custom catalog entry type.",
  },
  [
    contribute(CATALOG_ENTRY_POINT, [
      {
        type: OPT_IN_RECORD_TYPE,
        idPrefix: "acmeracks_rack",
        label: "Rack type",
        schema: z.object({
          type: z.literal(OPT_IN_RECORD_TYPE),
          name: z.string().trim().min(1).max(80),
          rackUnits: z.number().int().positive(),
        }),
        nameOf: (entry) => (entry as { name: string }).name,
        summary: (entry) => `${(entry as { name: string }).name} (${(entry as { rackUnits: number }).rackUnits}U)`,
      },
    ]),
  ],
);

const optInPackSet = PackSet.create([optInPack]);

function makeModel(modelId: string, pins: NonNullable<ModelState["settings"]["packs"]>): ModelState {
  const empty: ModelState = {
    modelId,
    revision: 0 as ModelState["revision"],
    elements: {},
    connections: [],
    settings: { ...DEFAULT_SETTINGS, packs: [...pins] },
  };
  const made = executeCommand(empty, { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
  if (!made.ok) throw new Error(made.error.message);
  return made.model;
}

function makeModelWithDeletedViewport(modelId: string): ModelState {
  const base = makeModel(modelId, [
    { id: OPT_IN_PACK_ID, version: OPT_IN_PACK_VERSION, digest: "sha256:abc123", tier: "external" },
    { id: "acmeother", version: "0.2.0" },
  ]);
  const liveVp: Viewport = {
    id: asElementId("vp-live"),
    kind: "viewport",
    version: 1,
    authoredRev: {},
    sheetId: asElementId("sheet-1"),
    viewId: asElementId("view-1"),
    center: { x: 150, y: 150 },
    size: { x: 150, y: 100 },
    scale: 48,
  };
  const deletedVp: Viewport = {
    ...liveVp,
    id: asElementId("vp-deleted"),
    viewId: asElementId("view-2"),
    deleted: true,
  };
  return {
    ...base,
    elements: {
      ...base.elements,
      [liveVp.id]: liveVp,
      [deletedVp.id]: deletedVp,
    },
  };
}

function makeTestHost(models: Map<string, ModelState>): ReadToolHost & ScriptToolHost {
  const getModel = (modelId?: string) => {
    const m = modelId ? models.get(modelId) : undefined;
    if (!m) throw new Error(`Unknown model ${modelId}`);
    return m;
  };
  const makeSession = (model: ModelState) => ({
    model: () => model,
    upgradePolicy: () => () => true,
    branchesAvailable: () => false,
    branch: () => null,
    request: async () => ({ type: "branches" as const, branches: [] }),
  });

  const host: ReadToolHost & ScriptToolHost = {
    withArea: async (_extra, args, fn) => fn(makeSession(getModel(args.model_id)) as never, undefined),
    withModel: async (_extra, args, fn) => fn(makeSession(getModel(args.model_id)) as never),
    edit: async () => ({ content: [{ type: "text", text: JSON.stringify({ status: "refused" }) }] }),
    scope: (_extra, projectId) => ({ projectId, conversationId: "test-conv" }),
    author: () => ({ provider: "host", subject: "test-user", kind: "agent", displayName: "Test User" }),
    authorize: async () => ({ ok: true as const }),
    runner: () => ({
      availability: async () => ({ ok: true as const }),
      run: async () => ({ ok: false as const, code: "runner_error" as const, message: "not used", ms: 0 }),
    }),
    library: async () => ({
      callerId: "test-user",
      firmWrite: { allowed: false, reason: "test" },
      scripts: async () => [],
      partTypes: async () => [],
      saveScript: async () => ({ status: "refused" as const, code: "disabled", message: "test" }),
      savePartTypesFromRun: async () => [],
      approvals: { approvalOf: async () => null },
    }),
    approvals: hostDecidedApproval,
  };
  return host;
}

function parseToolText(result: unknown): Record<string, unknown> {
  const items = ((result as { content?: Array<{ type: string; text?: string }> }).content ?? []);
  const first = items.find((c) => c.type === "text" && typeof c.text === "string");
  if (!first?.text) throw new Error("Expected JSON text response");
  if (!first.text.trimStart().startsWith("{")) throw new Error(`Tool answered with text, not JSON: ${first.text.slice(0, 600)}`);
  return JSON.parse(first.text) as Record<string, unknown>;
}

describe("Wave 5 #898 opt-in add-on catalog records, pinned_add_ons, tombstones, and #3987 bim_check_output", () => {
  let client: Client;
  let server: McpServer;
  let restoreBinder: () => void;
  let pinnedModel: ModelState;

  beforeAll(async () => {
    pinnedModel = makeModelWithDeletedViewport("model-pinned");
    bindModelPacks(pinnedModel.modelId, optInPackSet);
    restoreBinder = setModelStateBinder((m) =>
      m.settings.packs?.some((p) => p.id === OPT_IN_PACK_ID && p.version === OPT_IN_PACK_VERSION)
        ? optInPackSet
        : null,
    );

    const models = new Map<string, ModelState>([[pinnedModel.modelId, pinnedModel]]);
    const host = makeTestHost(models);

    server = new McpServer({ name: "wave5-test", version: "1.0.0" });
    registerBimSummaryReadTools(server, host);
    registerBimScriptTools(server, host);

    client = new Client({ name: "wave5-client", version: "1.0.0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([client.connect(a), server.connect(b)]);
  });

  afterAll(async () => {
    await client.close();
    await server.close();
    unbindModelPacks(pinnedModel.modelId);
    restoreBinder();
  });

  it("parses and checks opt-in add-on save_catalog_entry outputs directly and via bim_check_output (#898)", async () => {
    const rawOutput = {
      format: 1,
      kind: "edits",
      label: "Save opt-in rack type",
      steps: 1,
      batches: [
        {
          type: "batch_edits",
          label: "Save opt-in rack type",
          commands: [
            {
              type: "save_catalog_entry",
              entry: {
                type: OPT_IN_RECORD_TYPE,
                name: "R42",
                rackUnits: 42,
              },
            },
          ],
        },
      ],
    };

    const parsed = parseScriptOutput(rawOutput, optInPackSet);
    expect(parsed.kind).toBe("edits");

    const checked = checkScriptOutput(pinnedModel, rawOutput);
    expect(checked.ok).toBe(true);

    const mcpResp = await client.callTool({
      name: "bim_check_output",
      arguments: {
        project_id: PROJECT_ID,
        model_id: pinnedModel.modelId,
        output: rawOutput,
      },
    });
    const body = parseToolText(mcpResp);
    expect(body.status).toBe("ok");
    expect((body.output as { status?: string })?.status).toBe("ok");
  });

  it("exposes pinned_add_ons and hides deleted viewports in summarizeModel, bim_model_summary, and bim_query_elements", async () => {
    const directSummary = summarizeModel(pinnedModel);
    expect(directSummary.countsByKind["viewport"]).toBe(1);
    expect(directSummary.pinned_add_ons).toEqual([
      {
        id: OPT_IN_PACK_ID,
        version: OPT_IN_PACK_VERSION,
        digest: "sha256:abc123",
        tier: "external",
        loaded: true,
      },
      {
        id: "acmeother",
        version: "0.2.0",
        loaded: false,
      },
    ]);

    const summaryResp = await client.callTool({
      name: "bim_model_summary",
      arguments: { project_id: PROJECT_ID, model_id: pinnedModel.modelId },
    });
    const summaryBody = parseToolText(summaryResp);
    expect((summaryBody.countsByKind as Record<string, number>)["viewport"]).toBe(1);
    expect(summaryBody.pinned_add_ons).toEqual(directSummary.pinned_add_ons);

    const queryResp = await client.callTool({
      name: "bim_query_elements",
      arguments: {
        project_id: PROJECT_ID,
        model_id: pinnedModel.modelId,
        kinds: ["viewport"],
      },
    });
    const queryBody = parseToolText(queryResp);
    const rows = queryBody.rows as Array<{ id: string }>;
    expect(rows.map((e) => e.id)).toEqual(["vp-live"]);
    expect(queryBody.total).toBe(1);
  });

  it("surfaces advisory native_first warnings in bim_check_output for hand-drawn schematics and tables (#3987)", async () => {
    const schematicScript = `import { defineScript, drafting, units } from "@permitzip/bim-script";
export default defineScript({
  kind: "layout",
  reads: { levels: true },
  parameters: {},
  run(ctx) {
    const v = drafting.detailView(ctx, { name: "Plumbing Riser Schematic", scale: 12 });
    drafting.line(ctx, v, { from: [units.ft(0), units.ft(0)], to: [units.ft(0), units.ft(10)] });
  },
});`;

    const resp = await client.callTool({
      name: "bim_check_output",
      arguments: {
        script: { source: schematicScript, reads: { levels: true } },
      },
    });
    const body = parseToolText(resp);
    expect(body.status).toBe("ok");
    const warnings = body.warnings as Array<{ rule: string; code?: string; message: string }>;
    expect(warnings.some((w) => w.rule === "native_first" && w.code === "hand_drawn_schematic")).toBe(true);
  });
});
