/**
 * @jest-environment node
 *
 * The add-on as a person gets it: the local tool server started with `MUTINYBIM_OPT_IN_ADDONS=bim-pack-pid` and a
 * Showcase that pins it. A script reads the example's status, places a tag, previews and saves.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { asElementId, modelSetupOf } from "@permitzip/bim-kernel";
import { OPT_IN_ADDONS_ENV } from "@permitzip/bim-kernel/packs";
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { z } from "zod";
import { OPT_IN_EXAMPLE_SOURCES } from "../../bim-script/src/examples.generated";
import { parseArgs, startCli, type CliOptions, type Started } from "../../bim-mcp/src/cli";
import { declaredReads } from "../../bim-mcp/src/examples";
import { startInMemoryModelServer, type LocalModelServer } from "../../bim-mcp/src/local/model-server";
import { addOnPack, PACK_ID, PACK_VERSION, PID_STATUS_READ, PLACE_ON_PID, PID_SHOWCASE } from "../src";

const MODEL = "pid-showcase";
const ANSWER = z.looseObject({ content: z.array(z.looseObject({ text: z.string() })) });
const BODY = z.looseObject({ status: z.string().optional(), report: z.array(z.looseObject({ label: z.string(), value: z.unknown() })).optional(), apply_with: z.looseObject({ args: z.record(z.string(), z.unknown()) }).optional() });

const PLACE = `import { defineScript } from "@permitzip/bim-script";
export default defineScript({
  kind: "layout",
  reads: { kinds: ["pid.tag", "part"] },
  parameters: {},
  run(ctx) {
    ctx.note({ publicNote: "Move V-EX3 along its line." });
    ctx.edit({
      type: "${PLACE_ON_PID}",
      diagram: "${PID_SHOWCASE.pid}",
      records: [{ id: "pid-ex-tag-v-ex3", kind: "pid.tag", values: { of: "pid-ex-v-ex3", tag: "V-EX3", at: "600,150" } }],
    });
  },
});
`;

describe("a tool server that lists bim-pack-pid", () => {
  const client = new Client({ name: "pid-opt-in", version: "1" });
  const before = process.env[OPT_IN_ADDONS_ENV];
  let models: LocalModelServer;
  let cli: Started;

  beforeAll(async () => {
    process.env[OPT_IN_ADDONS_ENV] = "bim-pack-pid";
    models = startInMemoryModelServer({ seededModelsOnly: true });
    const options: CliOptions = parseArgs(["--approve", "auto"]) as CliOptions;
    // Build the opt-in script runner during setup so the first request only runs the example.
    let ready: Promise<{ readonly ok: boolean }> | undefined;
    cli = await startCli(options, process.cwd(), (host) => {
      ready = host.runner(undefined).availability();
      return [];
    }, { server: models, where: "a test model server" }, {
      serveStdio: async (make) => {
        const mcp = make();
        const [near, far] = InMemoryTransport.createLinkedPair();
        await Promise.all([client.connect(near), mcp.connect(far)]);
        return mcp;
      },
    });
    expect(await ready).toEqual({ ok: true });
    await models.seed(createShowcaseDemoModel(MODEL, { optIn: [addOnPack] }));
  }, 120_000);

  afterAll(async () => {
    await client.close();
    await cli.close();
    if (before === undefined) delete process.env[OPT_IN_ADDONS_ENV];
    else process.env[OPT_IN_ADDONS_ENV] = before;
  });

  const call = async (name: string, args: Record<string, unknown>) => {
    // A slow apply or branch check returns pending. Repeat exactly the same
    // request to join the existing run, retaining the test's time limit.
    for (;;) {
      const text = ANSWER.parse(await client.callTool({ name, arguments: args })).content[0]?.text ?? "";
      if (!text.trimStart().startsWith("{")) throw new Error(text);
      const body = BODY.parse(JSON.parse(text));
      if (body.status !== "pending") return body;
    }
  };

  it("puts the example P&ID in the Showcase only when it is chosen", async () => {
    const model = await models.head(MODEL);
    if (!model) throw new Error("the Showcase wasn't seeded");
    expect(modelSetupOf(model).pins).toContainEqual({ id: PACK_ID, version: PACK_VERSION });
    expect(model.elements[asElementId(PID_SHOWCASE.sheetId)]).toMatchObject({ number: PID_SHOWCASE.pid });
    expect(createShowcaseDemoModel("pid-not-chosen").elements[asElementId(PID_SHOWCASE.sheetId)]).toBeUndefined();
  });

  it("gives the reference's example, and it runs", async () => {
    const example = OPT_IN_EXAMPLE_SOURCES["pid-status"] ?? "";
    expect(await call("bim_script_reference", { target_add_ons: [PACK_ID], topic: PID_STATUS_READ })).toMatchObject({ example });
    const body = await call("bim_run_script", { model_id: MODEL, script: { reads: declaredReads(example), source: example } });
    expect(body.report).toEqual([{ label: `P&ID ${PID_SHOWCASE.pid}`, value: "matches the model" }]);
  }, 120_000);

  it("previews and saves a script that places a tag", async () => {
    const preview = await call("bim_run_script", { model_id: MODEL, script: { source: PLACE } });
    expect(preview.status).toBe("previewed");
    expect(await call("bim_apply_output", preview.apply_with?.args ?? {})).toMatchObject({ status: "saved" });
    expect((await models.head(MODEL))?.elements[asElementId("pid-ex-tag-v-ex3")]).toMatchObject({ values: { "pid.at": "600,150" } });
  }, 120_000);
});
