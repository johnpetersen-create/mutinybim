/**
 * @jest-environment node
 *
 * #447: an add-on on the host's opt-in list is on the server for models that
 * pin it, never on the installed list `bim_set_active_group_and_phase`
 * switches from. Asked to switch one on, the tool says that, and leaves the
 * model alone. An add-on the server has nowhere keeps the existing words.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { installOptInPacks } from "@permitzip/bim-editor/contracts/building-model/installed-packs";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { LOCAL_SCHEMAS, createBimToolServer } from "@permitzip/bim-mcp";
import { createLocalHost, startInMemoryModelServer, starterModel, type LocalModelServer } from "@permitzip/bim-mcp/local";
import { definePack } from "@permitzip/bim-pack/runtime";
import { localToolPacks } from "@permitzip/bim-mcp-packs";

const REPO_ROOT = resolve(__dirname, "../../..");
const PROJECT = "00000000-0000-4000-8000-000000000001";
const OPT_IN = definePack({ id: "optinswitch", name: "Opt-in switch", version: "0.1.0", kernel: "^1.13.0", description: "A synthetic opt-in add-on with nothing in it." }, []);

const textOf = (r: unknown): string => (r as { content?: { text?: string }[] }).content?.[0]?.text ?? "";

describe("switching on an opt-in add-on", () => {
  let models: LocalModelServer;
  let dir: string;

  beforeAll(async () => {
    installFirstPartyAddOns();
    models = startInMemoryModelServer();
    await models.seed(starterModel("demo"));
    dir = mkdtempSync(join(tmpdir(), "opt-in-switch-"));
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  async function switchOn(id: string): Promise<string> {
    const host = createLocalHost({ server: models, repoRoot: REPO_ROOT, approve: "auto" });
    const server = createBimToolServer({ host, schemas: LOCAL_SCHEMAS, packs: [localToolPacks(host, dir)], families: "all" });
    const client = new Client({ name: "opt-in-switch", version: "1.0.0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(b), client.connect(a)]);
    try {
      return textOf(await client.callTool({ name: "bim_set_active_group_and_phase", arguments: { project_id: PROJECT, model_id: "demo", addon: { id, on: true } } }));
    } finally {
      await client.close();
    }
  }

  it("says a listed add-on is for models that pin it, and changes nothing", async () => {
    const undo = installOptInPacks([OPT_IN]);
    try {
      const before = await models.head("demo");
      const words = await switchOn("optinswitch");
      expect(words).toContain("optinswitch 0.1.0 is on this server for models that pin it, and this switch turns on installed add-ons only. Pin that version in the model's settings (settings.packs) to use it.");
      expect(words).not.toContain("is installed here");
      expect((await models.head("demo"))?.revision).toBe(before?.revision);
      // The add-on's name finds it too, as it does for an installed one.
      expect(await switchOn("opt-in switch")).toContain("optinswitch 0.1.0 is on this server for models that pin it");
    } finally {
      undo();
    }
  });

  it("keeps the existing words for an add-on the server doesn't have", async () => {
    expect(await switchOn("optinswitch")).toContain('No add-on "optinswitch" is installed here.');
    const undo = installOptInPacks([OPT_IN]);
    try {
      expect(await switchOn("elsewhere")).toContain('No add-on "elsewhere" is installed here.');
    } finally {
      undo();
    }
  });
});
