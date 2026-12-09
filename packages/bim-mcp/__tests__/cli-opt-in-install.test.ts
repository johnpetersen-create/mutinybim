/**
 * @jest-environment node
 *
 * #447: what the local tool server's opt-in list installs at startup, and
 * what its close takes back. The list makes an add-on available to models
 * that pin it; it registers no tool (the add-on's agent tools stay off the
 * tool list, `--packs` or not). Startup registers its binder below nothing
 * that comes later, so a pack tool that sets up the first-party add-ons
 * afterwards doesn't hide it, and close leaves the process as it found it.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ensureFirstPartyAddOns } from "@permitzip/bim-editor/contracts/building-model/installed-packs";
import { modelSetupHostPacks } from "@permitzip/bim-kernel";
import { OPT_IN_ADDONS_ENV, modelStatePackSet } from "@permitzip/bim-kernel/packs";
import { localToolPacks } from "@permitzip/bim-mcp-packs";
import { parseArgs, startCli, starterModel, type CliOptions, type CliTransportOverrides, type Started } from "../src/cli";
import { installLocalOptInAddOns } from "../src/local/opt-in";

// A listed package, as the host imports it by name: the slice 1 read fixture plus one agent tool for that read.
jest.mock(
  "bim-pack-optintools",
  () => {
    const { AGENT_TOOL_POINT, contribute, definePack } = jest.requireActual("@permitzip/bim-pack/runtime");
    const { addOnPack: reads } = jest.requireActual("../../bim-script-runner/__tests__/fixtures/opt-in-addon");
    const tool = { name: "optintest_answer", title: "Opt-in answer", description: "The opt-in fixture's answer.", input: { type: "object", properties: {} }, permission: "read", target: { kind: "read", read: "optintest.answer" } };
    return { addOnPack: definePack(reads.manifest, [...reads.contributions, contribute(AGENT_TOOL_POINT, [tool])]) };
  },
  { virtual: true },
);

const PIN = { id: "optintest", version: "0.1.0" };
const REPO_ROOT = process.cwd();

async function withList<T>(work: () => Promise<T>): Promise<T> {
  const before = process.env[OPT_IN_ADDONS_ENV];
  process.env[OPT_IN_ADDONS_ENV] = "bim-pack-optintools";
  try {
    return await work();
  } finally {
    if (before === undefined) delete process.env[OPT_IN_ADDONS_ENV];
    else process.env[OPT_IN_ADDONS_ENV] = before;
  }
}

/** Starts the CLI on stdio with an in-memory client in place of the process's stdio. */
async function start(argv: readonly string[]): Promise<{ cli: Started; client: Client }> {
  const client = new Client({ name: "opt-in-install", version: "1" });
  const transportsOverride: CliTransportOverrides = {
    serveStdio: async (make) => {
      const mcp = make();
      const [a, b] = InMemoryTransport.createLinkedPair();
      await Promise.all([client.connect(a), mcp.connect(b)]);
      return mcp;
    },
  };
  const cli = await startCli(parseArgs(argv) as CliOptions, REPO_ROOT, (host, files) => [localToolPacks(host, files)], undefined, transportsOverride);
  return { cli, client };
}

const pinned = (modelId: string) => {
  const model = starterModel(modelId);
  return { ...model, settings: { ...model.settings, packs: [PIN] } };
};

describe("the local opt-in list at startup", () => {
  it("close takes back every binder startup registered, and a second start installs it again", async () => {
    expect(modelSetupHostPacks()).toBeNull();
    await withList(async () => {
      for (let round = 0; round < 2; round++) {
        const { cli, client } = await start([]);
        expect(modelSetupHostPacks()?.map((p) => p.manifest.id)).toEqual(["optintest"]);
        expect(modelStatePackSet(pinned(`round-${round}`))?.has("optintest")).toBe(true);
        await client.close();
        await cli.close();
        expect(modelSetupHostPacks()).toBeNull();
      }
    });
  });

  it("its undo runs once: a second call changes nothing", async () => {
    await withList(async () => {
      const undo = await installLocalOptInAddOns();
      expect(modelSetupHostPacks()?.map((p) => p.manifest.id)).toEqual(["optintest"]);
      undo?.();
      undo?.();
      expect(modelSetupHostPacks()).toBeNull();
    });
  });

  it("a pack tool setting up the first-party add-ons after startup doesn't hide the listed add-on", async () => {
    await withList(async () => {
      const { cli, client } = await start([]);
      try {
        ensureFirstPartyAddOns();
        expect(modelStatePackSet(pinned("after-ensure"))?.has("optintest")).toBe(true);
        expect(modelStatePackSet(starterModel("unpinned"))?.has("optintest") ?? false).toBe(false);
      } finally {
        await client.close();
        await cli.close();
      }
      // Startup set the first-party add-ons up, so close took that binder back too; the next ensureFirstPartyAddOns registers it again.
      expect(modelSetupHostPacks()).toBeNull();
    });
  });

  it("keeps the first-party setup the process made before startup", async () => {
    ensureFirstPartyAddOns();
    expect(modelSetupHostPacks()).toEqual([]);
    await withList(async () => {
      const { cli, client } = await start([]);
      expect(modelStatePackSet(pinned("before-ensure"))?.has("optintest")).toBe(true);
      await client.close();
      await cli.close();
    });
    expect(modelSetupHostPacks()).toEqual([]);
  });

  it("registers none of a listed add-on's agent tools, with every tool family on", async () => {
    await withList(async () => {
      const { cli, client } = await start(["--packs", "all"]);
      try {
        const names = (await client.listTools()).tools.map((t) => t.name);
        expect(names).toContain("bim_script_reference");
        expect(names).not.toContain("optintest_answer");
      } finally {
        await client.close();
        await cli.close();
      }
    });
  });
});
