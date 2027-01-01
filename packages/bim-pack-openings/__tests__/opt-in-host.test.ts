/**
 * @jest-environment node
 *
 * The add-on through the opt-in route (#447), with no host file edited: the
 * Showcase seed given `addOnPack`, and the local tool server started with
 * `MUTINYBIM_OPT_IN_ADDONS=bim-pack-openings`. Nothing is mocked: the listed
 * name resolves to this workspace package, the runner build probes and
 * carries it, and a run loads it only for a model that pins it. All values
 * are made up.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { DEFAULT_SETTINGS, executeCommand, modelSetupOf, type ModelState } from "@permitzip/bim-kernel";
import { OPT_IN_ADDONS_ENV } from "@permitzip/bim-kernel/packs";
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { OPT_IN_EXAMPLE_SOURCES } from "../../bim-script/src/examples.generated";
import { parseArgs, startCli, type CliOptions, type CliTransportOverrides, type Started } from "../../bim-mcp/src/cli";
import { declaredReads } from "../../bim-mcp/src/examples";
import type { LocalHost } from "../../bim-mcp/src/local/host";
import { startInMemoryModelServer, type LocalModelServer } from "../../bim-mcp/src/local/model-server";
import { OPENINGS_READ_IDS, OPENINGS_SHOWCASE_DOORS, OPENINGS_SHOWCASE_SHEET, PACK_ID, PACK_VERSION, addOnPack, openings } from "../src";

const LISTED = "bim-pack-openings";
const PIN = { id: PACK_ID, version: PACK_VERSION };
const PART = "L9080P 06A";

const READ_SCRIPT = `import { defineScript } from "@permitzip/bim-script";
export default defineScript({
  kind: "layout",
  reads: { levels: true },
  parameters: {},
  run(ctx) {
    ctx.report("reads", ctx.reads().map((r) => r.id).filter((id) => id.startsWith("openings.")).sort());
    ctx.report("part", ctx.read("openings.read_part", { text: ${JSON.stringify(PART)} }));
    const { commands } = ctx.read("openings.showcase_commands", { levelId: "L1", tables: "add" });
    ctx.report("sheet", commands.filter((c) => c.type === "create_sheet").map((c) => c.number));
  },
});
`;

function level(modelId: string, packs: readonly { id: string; version: string }[]): ModelState {
  const empty: ModelState = { modelId, revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: { ...DEFAULT_SETTINGS, packs: [...packs] } };
  const made = executeCommand(empty, { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
  if (!made.ok) throw new Error(made.error.message);
  return { ...made.model, revision: 0 as ModelState["revision"] };
}

/** The standard Showcase, pinning `packs` in its settings only (the Openings sheet not yet added). */
function showcase(modelId: string, packs: readonly { id: string; version: string }[]): ModelState {
  const plain = createShowcaseDemoModel(modelId);
  return { ...plain, revision: 0 as ModelState["revision"], settings: { ...plain.settings, packs: [...packs] } };
}

type RunBody = { status?: string; code?: string; message?: string; apply_with?: { args: Record<string, unknown> }; report?: { label: string; value: unknown }[] };
type Tool = { content: { text: string }[] };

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

// The first reference lookup probes the real script runner. Build it for
// this server's pack list during setup, before the MCP request clock starts.
async function startReadyCli(client: Client, server: LocalModelServer, options: CliOptions): Promise<Started> {
  let host: LocalHost | undefined;
  const cli = await startCli(options, process.cwd(), (local) => {
    host = local;
    return [];
  }, { server, where: "a test model server" }, connect(client));
  try {
    if (!host) throw new Error("The CLI did not create a local host.");
    expect(await host.runner({}).availability()).toMatchObject({ ok: true });
    return cli;
  } catch (error) {
    await cli.close();
    throw error;
  }
}

function withList(value: string | undefined): { set(): void; restore(): void } {
  let before: string | undefined;
  return {
    set() {
      before = process.env[OPT_IN_ADDONS_ENV];
      if (value === undefined) delete process.env[OPT_IN_ADDONS_ENV];
      else process.env[OPT_IN_ADDONS_ENV] = value;
    },
    restore() {
      if (before === undefined) delete process.env[OPT_IN_ADDONS_ENV];
      else process.env[OPT_IN_ADDONS_ENV] = before;
    },
  };
}

describe("the Showcase seed", () => {
  it("pins the add-on and adds sheet OP-101 through openings.showcase_commands when it's selected", () => {
    const model = createShowcaseDemoModel("openings-selected", { optIn: [addOnPack] });
    expect(modelSetupOf(model).pins).toContainEqual(PIN);
    const sheets = Object.values(model.elements).filter((el) => el.kind === "sheet") as unknown as { number: string; name?: string }[];
    expect(sheets.filter((s) => s.number === OPENINGS_SHOWCASE_SHEET.number)).toHaveLength(1);
    const marks = Object.values(model.elements).map((el) => (el as unknown as { mark?: string }).mark);
    for (const mark of Object.keys(OPENINGS_SHOWCASE_DOORS)) expect(marks).toContain(mark);
  });

  it("without it, the standard Showcase is unchanged: no pin, no Openings sheet", () => {
    const model = createShowcaseDemoModel("openings-not-selected");
    expect(modelSetupOf(model).pins).toEqual([]);
    expect(Object.values(model.elements).some((el) => (el as unknown as { number?: string }).number === OPENINGS_SHOWCASE_SHEET.number)).toBe(false);
    expect(Object.keys(model.elements).some((id) => id.startsWith("op-"))).toBe(false);
  });
});

describe("a tool server that lists bim-pack-openings", () => {
  const client = new Client({ name: "openings-opt-in", version: "1" });
  const list = withList(LISTED);
  let models: LocalModelServer;
  let cli: Started;

  beforeAll(async () => {
    list.set();
    models = startInMemoryModelServer({ seededModelsOnly: true });
    cli = await startReadyCli(client, models, parseArgs(["--approve", "auto"]) as CliOptions);
    await models.seed(level("pinned", [PIN]));
    await models.seed(level("unpinned", []));
    await models.seed(showcase("showcase-pinned", [PIN]));
    await models.seed(createShowcaseDemoModel("showcase-hardware", { optIn: [addOnPack] }));
    await models.seed(createShowcaseDemoModel("handover-pinned", { optIn: [addOnPack] }));
  }, 120_000);

  afterAll(async () => {
    await client.close();
    await cli?.close();
    list.restore();
  });

  async function run(modelId: string, source = READ_SCRIPT, reads: unknown = { levels: true }): Promise<RunBody> {
    const result = (await client.callTool({ name: "bim_run_script", arguments: { model_id: modelId, script: { reads, source } } })) as Tool;
    const text = result.content[0]?.text ?? "";
    return text.trimStart().startsWith("{") ? (JSON.parse(text) as RunBody) : { message: text };
  }
  const reference = async (args: Record<string, unknown>): Promise<Record<string, unknown>> => JSON.parse(((await client.callTool({ name: "bim_script_reference", arguments: args })) as Tool).content[0]?.text ?? "{}");

  it("the reference names the add-on, and target_add_ons lists its reads", async () => {
    expect(String((await reference({})).opt_in_add_ons)).toContain("openings");
    const listed = JSON.stringify((await reference({ target_add_ons: ["openings"] })).addon_reads);
    for (const id of OPENINGS_READ_IDS) expect(listed).toContain(id);
  });

  it("a model that pins the add-on reaches its reads", async () => {
    const body = await run("pinned");
    expect(body.report).toEqual([
      { label: "reads", value: [...OPENINGS_READ_IDS].sort() },
      { label: "part", value: JSON.parse(JSON.stringify(openings.readPart(PART))) },
      { label: "sheet", value: [OPENINGS_SHOWCASE_SHEET.number] },
    ]);
  }, 120_000);

  it("a model that doesn't pin it is refused, though the server carries it", async () => {
    const body = await run("unpinned");
    expect(body).toMatchObject({ code: "script_error" });
    expect(body.message).toContain('No add-on read "openings.read_part" on this model. ctx.reads() lists them.');
  }, 120_000);

  it("previews and saves an Openings catalog edit on a pinned Showcase", async () => {
    // The catalog record's type belongs to the opt-in add-on: the host must
    // check and apply it with the model's pinned add-ons, not its own set.
    const source = `import { defineScript } from "@permitzip/bim-script";
export default defineScript({
  kind: "layout",
  reads: { ids: ["op-wall"], kinds: ["opening", "service_catalog"] },
  parameters: {},
  run(ctx) {
    const door = ctx.model.ofKind("opening").find((record) => record.id === "op-door-1");
    if (!door) throw new Error("Open the OP-101 Showcase with the Openings add-on pinned first.");
    ctx.note({ publicNote: "Give OP-1 a push-to-exit hardware set." });
    ctx.edit({
      type: "save_catalog_entry",
      entry: { type: "openings.hardware_set", id: "op-hw-push-demo", name: "Synthetic push-to-exit set",
        closingDevice: "closer", latching: "panic_hardware", holdOpen: "none", pairHardware: "none",
        handed: "non_handed", mechanicalLock: "one_operation" },
    });
    ctx.edit({ type: "set_element_values", elementIds: [door.id], values: { "openings.hardware_set": "op-hw-push-demo" } });
  },
});
`;
    const model_id = "showcase-hardware";
    const call = async (name: string, args: Record<string, unknown>): Promise<RunBody> =>
      JSON.parse(((await client.callTool({ name, arguments: args })) as Tool).content[0]?.text ?? "{}");
    const before = await models.head(model_id);
    const preview = await call("bim_run_script", { model_id, script: { source } });
    expect(preview).toMatchObject({ status: "previewed", apply_with: { args: expect.any(Object) } });
    expect(await models.head(model_id)).toBe(before);
    expect(await call("bim_apply_output", preview.apply_with!.args)).toMatchObject({ status: "saved" });
    const after = await models.head(model_id);
    expect(after?.revision).toBe((before?.revision ?? -1) + 1);
    expect(after?.elements["op-door-1"]).toMatchObject({ values: { "openings.hardware_set": "op-hw-push-demo" } });
  }, 120_000);

  it("the reference's handover example reads the saved annotations without approval or edits", async () => {
    const example = OPT_IN_EXAMPLE_SOURCES["openings-door-rating-handover"] ?? "";
    expect(await reference({ target_add_ons: ["openings"], topic: "openings.door_rating_handover" })).toMatchObject({ example });
    const body = await run("handover-pinned", example, declaredReads(example));
    expect(body.report).toMatchObject([{ label: "Door rating handover", value: { doors: [
      { mark: "OP-2", status: "explicit_not_rated", readBy: "visual", rating: null },
      { mark: "OP-3", status: "unannotated", readBy: "held", rating: null },
    ] } }]);
    expect(body.status).toBe("reported");
  }, 120_000);

  it.each(["door operation", "rolling door", "closure label"])("finds the closure read for %s only with Openings enabled", async (search) => {
    const query = { search, target_add_ons: ["openings"] };
    const { hits } = await reference(query);
    if (!Array.isArray(hits)) throw new Error("Expected reference search results");
    expect(hits.slice(0, 3)).toContainEqual(expect.objectContaining({ name: "openings.closure_label" }));
    expect((await reference({ search })).hits).not.toContainEqual(expect.objectContaining({ name: "openings.closure_label" }));
  });

  it("the reference's access-gaps and closure-label examples run on a pinned Showcase, read only", async () => {
    const gaps = OPT_IN_EXAMPLE_SOURCES["openings-access-gaps"] ?? "";
    expect(await reference({ target_add_ons: ["openings"], topic: "openings.access_gaps" })).toMatchObject({ example: gaps });
    const gapsBody = await run("handover-pinned", gaps, declaredReads(gaps));
    expect(gapsBody.report).toMatchObject([
      { value: { unnamed: [{ mark: "OP-2" }] } },
      { value: { unnamed: [], readerDoors: [{ mark: "OP-2", levels: ["Synthetic review level"] }] } },
    ]);
    const closure = OPT_IN_EXAMPLE_SOURCES["openings-closure-label"] ?? "";
    expect(await reference({ target_add_ons: ["openings"], topic: "openings.closure_label" })).toMatchObject({ example: closure });
    const body = await run("handover-pinned", closure, declaredReads(closure));
    expect(body.report).toMatchObject([
      { label: "Closure label for op-door-1", value: { closure: "hinged", rating: { s: "rated", hours: 1 } } },
      { label: "Closure label for op-door-5", value: { closure: "rolling", operation: "ROLLINGUP", rating: { s: "rated", hours: 0.75 } } },
    ]);
    expect(body.status).toBe("reported");
  }, 120_000);

  it("the reference's Showcase example proposes the Openings sheet on a pinned Showcase", async () => {
    const example = OPT_IN_EXAMPLE_SOURCES.showcase ?? "";
    expect(example).toContain(".showcase_commands");
    const body = await run("showcase-pinned", example, declaredReads(example));
    const proposed = body.report?.find((r) => (r.value as { read?: string }).read === "openings.showcase_commands")?.value as { commands: string[] } | undefined;
    expect(proposed?.commands).toContain("create_sheet");
    expect(proposed?.commands).toContain("create_hosted");
  }, 120_000);
});

describe("a tool server with no opt-in list", () => {
  const client = new Client({ name: "openings-no-list", version: "1" });
  const list = withList(undefined);
  let cli: Started;

  beforeAll(async () => {
    list.set();
    cli = await startReadyCli(client, startInMemoryModelServer({ seededModelsOnly: true }), parseArgs([]) as CliOptions);
  }, 120_000);

  afterAll(async () => {
    await client.close();
    await cli?.close();
    list.restore();
  });

  it("names no opt-in add-on and lists none of the Openings reads", async () => {
    const index = JSON.parse(((await client.callTool({ name: "bim_script_reference", arguments: {} })) as Tool).content[0]?.text ?? "{}") as Record<string, unknown>;
    expect(index.opt_in_add_ons).toBeUndefined();
    const targeted = ((await client.callTool({ name: "bim_script_reference", arguments: { target_add_ons: ["openings"] } })) as Tool).content[0]?.text ?? "";
    expect(targeted).not.toContain("openings.read_part");
  });
});
