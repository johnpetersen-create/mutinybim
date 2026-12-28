/**
 * @jest-environment node
 *
 * An assistant keeps the tool form it read when it connected. When a deploy
 * adds a field to what a preview returns, that form lacks it, and the client
 * sends its value as text: "true", "3" or "[…]". Real tool calls here, sent
 * both ways, must save the same thing, once.
 */
import { resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import type { LinkedSurfaceSource } from "@permitzip/bim-kernel";
import { LOCAL_SCHEMAS, createBimToolServer, type BimToolHost } from "../src";
import { createLocalHost, startInMemoryModelServer, starterModel, type LocalModelServer } from "../src/local";

type Body = Record<string, unknown>;

const script = (body: string, reads = "levels: true") => `import { branches, defineScript } from "@permitzip/bim-script";
export default defineScript({ kind: "layout", reads: { ${reads} }, parameters: {}, run(ctx) { ${body} } });`;
const attic = 'ctx.edit({ type: "create_level", levelId: "attic", name: "attic", elevationMm: 9000 });';
/** A reviewed action keeps what its preview read, private notes included, whatever its call says later. */
const reviewed = script(`${attic} ctx.reviewActions();`);
const LINKED: LinkedSurfaceSource = {
  modelId: "ifc-made-up", label: "Made-up structure.ifc", revision: "a".repeat(64), discipline: "structure", storeys: [{ name: "Level 1", elevationMm: 0 }],
  elements: [{ globalId: "linked-wall", name: "Linked wall", ifcClass: "IfcWall", kind: "wall", storey: "Level 1", box: [90_000, 0, 0, 90_200, 8000, 3000] }],
};
/** The arguments as a client sends them when its form lacks these fields: every value that isn't text, as text. */
const asText = (args: Body, fields = Object.keys(args)): Body =>
  Object.fromEntries(Object.entries(args).map(([key, value]) => [key, fields.includes(key) && typeof value !== "string" ? JSON.stringify(value) : value]));

describe("a save sent by a client whose tool form is older than the server", () => {
  let models: LocalModelServer;
  let host: ReturnType<typeof createLocalHost>;
  let nextModel = 0;
  let readsNotes = true;
  let runs = 0;
  const clients: Client[] = [];

  /** A server with nothing kept in memory, on the same models: what a restart leaves. */
  async function start() {
    const runner = host.runner(undefined);
    const guarded: BimToolHost = {
      ...host,
      runner: () => ({ ...runner, run: (...asked) => { runs += 1; return runner.run(...asked); } }),
      includePrivateNotes: async () => readsNotes,
      linkedSurfaces: async () => ({ sources: [LINKED], note: null, verify: async () => true }),
    };
    const client = new Client({ name: "older-form", version: "1.0.0" });
    clients.push(client);
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([createBimToolServer({ host: guarded, schemas: LOCAL_SCHEMAS }).connect(b), client.connect(a)]);
    const call = async (name: string, args: Body): Promise<Body> => {
      const answer = await client.callTool({ name, arguments: args });
      const text = (answer.content as { text?: string }[])[0]?.text ?? "";
      return text.trimStart().startsWith("{") ? JSON.parse(text) as Body : { message: text };
    };
    const preview = async (at: Body, source: string): Promise<Body> => {
      const made = await call("bim_run_script", { ...at, script: { source } });
      expect(made).toMatchObject({ status: "previewed" });
      return (made.apply_with as { args: Body }).args;
    };
    return { client, call, apply: (args: Body) => call("bim_apply_output", args), preview };
  }
  async function newBranch() {
    const model_id = `as-text-${++nextModel}`;
    await models.seed(starterModel(model_id));
    const session = await start();
    const made = await session.apply(await session.preview({ model_id, branch: "main" }, script('branches.create(ctx, { name: "Study" });')));
    // Named as a preview names it: a reviewed action is bound to the model id its preview was given.
    const branch = { model_id: `${model_id}~${(made.branch as { id: string }).id}` };
    const revision = async () => (await models.head(branch.model_id))?.revision;
    return { session, branch, revision };
  }

  beforeAll(() => {
    installFirstPartyAddOns();
    models = startInMemoryModelServer({ branches: true, seededModelsOnly: true });
    host = createLocalHost({ server: models, repoRoot: resolve(__dirname, "../../.."), approve: "auto" });
  });
  beforeEach(() => { readsNotes = true; });
  afterEach(async () => { for (const client of clients.splice(0)) await client.close(); });
  afterAll(async () => {
    host.dispose();
    await models.close();
  });

  it.each([
    ["true as text, then as a boolean", true, true], ["false as text, then as a boolean", false, true],
    ["true as a boolean, then as text", true, false], ["false as a boolean, then as text", false, false],
  ])("counts private_notes sent %s as one save", async (_way, notes, textFirst) => {
    readsNotes = notes;
    const { session, branch } = await newBranch();
    const args = await session.preview(branch, script(attic));
    expect(args.private_notes).toBe(notes);
    const text = { ...args, private_notes: String(notes) };
    const saved = await session.apply(textFirst ? text : args);
    expect(saved).toMatchObject({ status: "saved", changedIds: ["attic"] });
    // After a restart only the arguments' own key finds the save, so both ways must make the same key.
    const restarted = await start();
    runs = 0;
    expect(await restarted.apply(textFirst ? args : text)).toMatchObject({ status: "saved", already_saved: true, revision: saved.revision });
    expect(runs).toBe(0);
  }, 180_000);

  it.each([["false", true], ["true", false]])('refuses "%s" when the run says otherwise, as it refuses the boolean', async (said, notes) => {
    readsNotes = notes;
    const { session, branch, revision } = await newBranch();
    const args = await session.preview(branch, reviewed);
    expect(args.private_notes).toBe(notes);
    const before = await revision();
    const refused = await session.apply({ ...args, private_notes: said });
    expect(refused).toMatchObject({ status: "stale_preview", nothing_changed: true, message: expect.stringContaining("private_notes") });
    expect(await session.apply({ ...args, private_notes: !notes })).toEqual(refused);
    expect(await revision()).toBe(before);
  }, 120_000);

  it("doesn't save on notes the caller can no longer read", async () => {
    const { session, branch, revision } = await newBranch();
    const args = await session.preview(branch, script(attic));
    const before = await revision();
    readsNotes = false;
    expect(await session.apply({ ...args, private_notes: "true" })).toMatchObject({ status: "refused", nothing_changed: true, message: expect.stringContaining("internal notes") });
    expect(await revision()).toBe(before);
  }, 120_000);

  it("refuses any other text", async () => {
    const { session, branch, revision } = await newBranch();
    const args = await session.preview(branch, script(attic));
    const before = await revision();
    for (const said of ["", "TRUE", " true", "yes", "1", "null", '"true"', "[true]"]) {
      expect(await session.apply({ ...args, private_notes: said })).toMatchObject({ message: expect.stringMatching(/Invalid arguments[^]*private_notes/) });
    }
    for (const wrong of [{ steps: "1.5" }, { steps: " 1" }, { base_revision: "1e0" }, { changes: '{"creates":1}' }, { linked_revisions: "[1]" }]) {
      expect(await session.apply({ ...args, ...wrong })).toMatchObject({ message: expect.stringContaining("Invalid arguments") });
    }
    expect(await revision()).toBe(before);
  }, 120_000);

  it.each([
    ["an edit", script(attic), ["private_notes", "branch_start"]],
    ["an edit that read a linked model", script(attic, "levels: true, linked: true"), ["private_notes", "branch_start", "linked_revisions"]],
    ["a reviewed action", reviewed, ["private_notes", "action_receipt_id"]],
  ])("saves %s when the form lacks every optional field, and when it sends everything as text", async (_what, source, returned) => {
    const { session, branch } = await newBranch();
    const { tools } = await session.client.listTools();
    const required = tools.find((t) => t.name === "bim_apply_output")?.inputSchema.required ?? [];
    for (const everything of [false, true]) {
      const args = await session.preview(branch, everything ? source.replaceAll("attic", "loft").replace("9000", "12000") : source);
      expect(Object.keys(args)).toEqual(expect.arrayContaining(returned));
      const sent = asText(args, everything ? undefined : Object.keys(args).filter((key) => !required.includes(key)));
      expect(sent.private_notes).toBe("true");
      expect(await session.apply(sent)).toMatchObject({ status: "saved" });
    }
  }, 180_000);

  it("saves part types sent the same way", async () => {
    const { session, branch } = await newBranch();
    const args = await session.preview(branch, `import { defineScript, parts, units } from "@permitzip/bim-script";
export default defineScript({ kind: "part", reads: {}, parameters: {}, run(ctx) { const b = parts.part("Box", { type: "1 ft", category: "generic" }); b.box({ length: units.ft(1), width: units.ft(1), height: units.ft(1) }); ctx.parts.define("sample.text_box", b.build()); } });`);
    const saved = await session.call("bim_save_part_type", asText({ ...args, save_as: { key: "sample.text_box", name: "Text box", version: "1.0.0" } }));
    expect(saved).toMatchObject({ status: "saved" });
  }, 120_000);

  it("still publishes the fields' own types", async () => {
    const { client } = await start();
    const { tools } = await client.listTools();
    const form = tools.find((t) => t.name === "bim_apply_output")?.inputSchema;
    expect(form?.properties).toMatchObject({ private_notes: { type: "boolean" }, steps: { type: "integer" }, linked_revisions: { type: "array" }, changes: { type: "object" } });
    expect(form?.required).toEqual(["model_id", "base_revision", "output_hash", "label", "steps", "changes", "approval"]);
  });
});
