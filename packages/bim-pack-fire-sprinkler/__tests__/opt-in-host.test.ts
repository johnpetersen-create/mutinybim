/**
 * @jest-environment node
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * End-to-end opt-in host test for `@permitzip/bim-pack-fire-sprinkler`:
 * starts the real local MCP server with `MUTINYBIM_OPT_IN_ADDONS=@permitzip/bim-pack-fire-sprinkler`
 * over InMemoryTransport, verifies tool count <= 10, verifies reference discovery via `target_add_ons`,
 * executes the opt-in coverage report script on a pinned model, and confirms refusal on an unpinned model.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { DEFAULT_SETTINGS, executeCommand, type ModelState } from "@permitzip/bim-kernel";
import { OPT_IN_ADDONS_ENV } from "@permitzip/bim-kernel/packs";
import { createAddOnPreviewModel } from "@permitzip/bim-first-party/add-on-preview";
import { OPT_IN_EXAMPLE_SOURCES } from "../../bim-script/src/examples.generated";
import { parseArgs, startCli, type CliOptions, type CliTransportOverrides, type Started } from "../../bim-mcp/src/cli";
import { declaredReads } from "../../bim-mcp/src/examples";
import { startInMemoryModelServer, type LocalModelServer } from "../../bim-mcp/src/local/model-server";
import {
  FIRE_SPRINKLER_PACK_ID,
  FIRE_SPRINKLER_PACK_VERSION,
  FIRE_SPRINKLER_READ_IDS,
  addOnPack,
} from "../src";

const LISTED = "@permitzip/bim-pack-fire-sprinkler";
const PIN = { id: FIRE_SPRINKLER_PACK_ID, version: FIRE_SPRINKLER_PACK_VERSION };

type RunBody = {
  status?: string;
  code?: string;
  message?: string;
  report?: { label: string; value: unknown }[];
};
type ToolResult = { content: { text: string }[] };

function unpinnedLevel(modelId: string): ModelState {
  const empty: ModelState = {
    modelId,
    revision: 0 as ModelState["revision"],
    elements: {},
    connections: [],
    settings: { ...DEFAULT_SETTINGS, packs: [] },
  };
  const made = executeCommand(empty, { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
  if (!made.ok) throw new Error(made.error.message);
  return { ...made.model, revision: 0 as ModelState["revision"] };
}

function connect(client: Client): CliTransportOverrides {
  return {
    serveStdio: async (make) => {
      const mcp = make();
      const [a, b] = InMemoryTransport.createLinkedPair();
      await Promise.all([client.connect(a), mcp.connect(b)]);
      return mcp;
    },
  };
}

function withOptInEnv(value: string): { set(): void; restore(): void } {
  let before: string | undefined;
  return {
    set() {
      before = process.env[OPT_IN_ADDONS_ENV];
      process.env[OPT_IN_ADDONS_ENV] = value;
    },
    restore() {
      if (before === undefined) delete process.env[OPT_IN_ADDONS_ENV];
      else process.env[OPT_IN_ADDONS_ENV] = before;
    },
  };
}

describe("opt-in host with @permitzip/bim-pack-fire-sprinkler", () => {
  const client = new Client({ name: "fire-sprinkler-opt-in", version: "1" });
  const envGuard = withOptInEnv(LISTED);
  let models: LocalModelServer;
  let cli: Started;

  beforeAll(async () => {
    envGuard.set();
    models = startInMemoryModelServer({ seededModelsOnly: true });
    // Build the actual opt-in runner as part of host setup, as the PID pack does.
    // Discovery and script execution keep their existing request time limits.
    let ready: Promise<{ readonly ok: boolean }> | undefined;
    cli = await startCli(
      parseArgs(["--approve", "auto"]) as CliOptions,
      process.cwd(),
      (host) => {
        ready = host.runner(undefined).availability();
        return [];
      },
      { server: models, where: "fire-sprinkler test model server" },
      connect(client),
    );
    expect(await ready).toEqual({ ok: true });
    await models.seed(createAddOnPreviewModel("fp-pinned", { optIn: [addOnPack] }));
    await models.seed(unpinnedLevel("fp-unpinned"));
  }, 120_000);

  afterAll(async () => {
    await client.close();
    await cli.close();
    envGuard.restore();
  });

  const reference = async (args: Record<string, unknown>): Promise<Record<string, unknown>> =>
    JSON.parse(((await client.callTool({ name: "bim_script_reference", arguments: args })) as ToolResult).content[0]?.text ?? "{}");

  const runScript = async (modelId: string, source: string, reads: unknown): Promise<RunBody> => {
    const res = (await client.callTool({
      name: "bim_run_script",
      arguments: { model_id: modelId, script: { reads, source } },
    })) as ToolResult;
    const text = res.content[0]?.text ?? "";
    return text.trimStart().startsWith("{") ? (JSON.parse(text) as RunBody) : { message: text };
  };

  it("keeps core MCP tool count at 10 or fewer and advertises fire_sprinkler in bim_script_reference", async () => {
    const listed = await client.listTools();
    expect(listed.tools.length).toBeLessThanOrEqual(10);

    const rootRef = await reference({});
    expect(String(rootRef.opt_in_add_ons)).toContain(FIRE_SPRINKLER_PACK_ID);

    const addOnRef = await reference({ target_add_ons: [FIRE_SPRINKLER_PACK_ID] });
    const readsJson = JSON.stringify(addOnRef.addon_reads);
    for (const id of FIRE_SPRINKLER_READ_IDS) {
      expect(readsJson).toContain(id);
    }

    const topic = await reference({
      target_add_ons: [FIRE_SPRINKLER_PACK_ID],
      topic: "fire_sprinkler.coverage_report",
    });
    expect(topic).toMatchObject({ example: OPT_IN_EXAMPLE_SOURCES["fire-sprinkler-coverage-report"] });
  });

  it("runs the opt-in coverage report script on a pinned model and refuses an unpinned model", async () => {
    const example = OPT_IN_EXAMPLE_SOURCES["fire-sprinkler-coverage-report"] ?? "";
    expect(example.length).toBeGreaterThan(20);
    expect(PIN.id).toBe(FIRE_SPRINKLER_PACK_ID);

    const ok = await runScript("fp-pinned", example, declaredReads(example));
    expect(ok.status).toBe("reported");
    expect(ok.report).toMatchObject([
      { label: "Fire sprinkler hazard summary", value: { classifiedSpaces: 2 } },
      { label: "Fire sprinkler head schedule", value: { totalHeads: 8, unratedHeads: 0 } },
      { label: "Fire sprinkler pipe network", value: { systemCount: 1, unconnectedHeadIds: [] } },
      { label: "Fire sprinkler coverage report", value: { roomCount: 2, compliantRooms: 2, nonCompliantRooms: 0 } },
    ]);

    const denied = await runScript("fp-unpinned", example, declaredReads(example));
    expect(denied).toMatchObject({ code: "script_error" });
    expect(denied.message).toContain("No add-on read");
  }, 120_000);
});
