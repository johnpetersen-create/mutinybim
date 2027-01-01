/**
 * @jest-environment node
 *
 * The add-on as a person gets it: the local tool server started with `MUTINYBIM_OPT_IN_ADDONS=@permitzip/bim-pack-geotech` and a
 * one-level Showcase preview that pins it. The script kit's own example places a boring, corrects it, previews and saves.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { OPT_IN_ADDONS_ENV } from "@permitzip/bim-kernel/packs";
import { createAddOnPreviewModel } from "@permitzip/bim-first-party/add-on-preview";
import { asElementId, modelSetupOf } from "@permitzip/bim-kernel";
import { PackSet, withPackSet } from "@permitzip/bim-pack";
import { z } from "zod";
import { OPT_IN_EXAMPLE_SOURCES } from "../../bim-script/src/examples.generated";
import { parseArgs, startCli, type CliOptions, type Started } from "../../bim-mcp/src/cli";
import { declaredReads } from "../../bim-mcp/src/examples";
import { startInMemoryModelServer, type LocalModelServer } from "../../bim-mcp/src/local/model-server";
import { addOnPack, readBorings } from "../src";

const MODEL = "geotech-showcase";
const ANSWER = z.looseObject({ content: z.array(z.looseObject({ text: z.string() })) });
const BODY = z.looseObject({ status: z.string().optional(), report: z.array(z.looseObject({ label: z.string(), value: z.unknown() })).optional(), apply_with: z.looseObject({ args: z.record(z.string(), z.unknown()) }).optional() });

describe("a tool server that lists the geotechnical add-on", () => {
  const client = new Client({ name: "geotech-opt-in", version: "1" });
  const before = process.env[OPT_IN_ADDONS_ENV];
  let models: LocalModelServer;
  let cli: Started;

  beforeAll(async () => {
    process.env[OPT_IN_ADDONS_ENV] = "@permitzip/bim-pack-geotech";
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
    // Exercise the pack's real showcase_commands, including its two logs
    // and section. geotech-showcase.test.ts also checks the full campus
    // both with and without this pack.
    const preview = createAddOnPreviewModel(MODEL, { optIn: [addOnPack] });
    expect(modelSetupOf(preview).pins).toContainEqual({ id: addOnPack.manifest.id, version: addOnPack.manifest.version });
    const names = withPackSet(PackSet.create([addOnPack]), () => readBorings(preview)).borings.map((b) => b.name);
    expect(names).toEqual(["B-1", "B-2"]);
    expect(preview.elements[asElementId("geotech-section")]).toBeDefined();
    expect(await ready).toEqual({ ok: true });
    await models.seed(preview);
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

  it("places a boring, corrects its log and reads it back in one script, then saves it", async () => {
    const source = OPT_IN_EXAMPLE_SOURCES["geotech-borings"] ?? "";
    const preview = await call("bim_run_script", { model_id: MODEL, script: { reads: declaredReads(source), source } });
    expect(preview).toMatchObject({ status: "previewed", report: [
      { label: "Contacts", value: expect.arrayContaining([{ boring: "B-3", contacts: ["Made ground, loose silty sand to Firm grey clay at 2.7"] }]) },
      { label: "Borings that can't be read", value: [] },
    ] });
    expect(await call("bim_apply_output", preview.apply_with?.args ?? {})).toMatchObject({ status: "saved" });
    const model = await models.head(MODEL);
    expect(model && withPackSet(PackSet.create([addOnPack]), () => readBorings(model)).borings.map((b) => b.name)).toEqual(["B-1", "B-2", "B-3"]);
  }, 120_000);

  it("reads two borings from a DIGGS file in one script, places them and saves", async () => {
    const source = OPT_IN_EXAMPLE_SOURCES["geotech-diggs-borings"] ?? "";
    const preview = await call("bim_run_script", { model_id: MODEL, script: { reads: declaredReads(source), source } });
    expect(preview).toMatchObject({ status: "previewed", report: [
      { label: "Borings in the file", value: [{ name: "D-1", placed: true, problems: [] }, { name: "D-2", placed: true, problems: [] }] },
      { label: "Notes", value: expect.arrayContaining([{ line: expect.any(Number), message: expect.stringMatching(/site grid.*doesn't name a vertical system/) }]) },
      { label: "Not read" },
    ] });
    expect(await call("bim_apply_output", preview.apply_with?.args ?? {})).toMatchObject({ status: "saved" });
    const model = await models.head(MODEL);
    const saved = model && withPackSet(PackSet.create([addOnPack]), () => readBorings(model)).borings;
    expect(saved?.filter((b) => b.name.startsWith("D-"))).toMatchObject([
      { name: "D-1", collar: { elevation: 12, unit: "ft", datum: "NAVD88" }, depthUnit: "ft", totalDepth: 20, source: { document: expect.stringMatching(/^made-up\.xml, borehole D-1, line \d+$/) } },
      { name: "D-2", collar: { elevation: 12, unit: "ft", datum: "NAVD88" }, totalDepth: 25 },
    ]);
  }, 120_000);

  it("offers the kit functions to someone looking for a boring log", async () => {
    const text = ANSWER.parse(await client.callTool({ name: "bim_script_reference", arguments: { search: "soil boring" } })).content[0]?.text ?? "";
    expect(text).toContain("civil.soilBoring");
    const file = ANSWER.parse(await client.callTool({ name: "bim_script_reference", arguments: { search: "import borings from a DIGGS file" } })).content[0]?.text ?? "";
    expect(file).toContain("civil.readDiggs");
  });
});
