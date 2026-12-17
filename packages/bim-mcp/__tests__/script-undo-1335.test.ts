/**
 * @jest-environment node
 *
 * #1335 through the core tools only: on Showcase, an agent saves a change,
 * then undoes its own saved revision from a script. bim_run_script previews
 * the undo as a normal result (the wall comes back with its original id);
 * bim_apply_output lands it, after approval, as the kernel's bare `undo`
 * (one undo step). Another person's revision is refused with the kernel's words.
 */
import { resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { KIT_EXAMPLE_SOURCES } from "@permitzip/bim-script";
import { AgentSession, agentActor } from "@permitzip/bim-sync";
import { LOCAL_SCHEMAS, createBimToolServer, type ApprovalProposal } from "../src";
import { createLocalHost, startInMemoryModelServer, type LocalModelServer } from "../src/local";
import { runConnectedScript } from "../src/examples";

const REPO_ROOT = resolve(__dirname, "../../..");
const MODEL = "undo-1335";
const WALL = "group-review-already";
const SOURCE = KIT_EXAMPLE_SOURCES["undo-own-revision"] ?? "";

describe("script undo of the agent's own saved revision through the core tools (#1335)", () => {
  let models: LocalModelServer;
  let client: Client;
  let dispose: () => void;
  const proposals: ApprovalProposal[] = [];

  beforeAll(() => installFirstPartyAddOns());

  beforeEach(async () => {
    proposals.length = 0;
    models = startInMemoryModelServer();
    await models.seed(createShowcaseDemoModel(MODEL));
    const host = createLocalHost({ server: models, repoRoot: REPO_ROOT });
    dispose = () => host.dispose();
    const server = createBimToolServer({
      schemas: LOCAL_SCHEMAS,
      host: { ...host, approvals: { mode: "elicitation", decide: async (_extra: unknown, proposal: ApprovalProposal) => { proposals.push(proposal); return { approved: true as const, by: "reviewer" }; } } },
    });
    client = new Client({ name: "script-undo-1335", version: "1.0.0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(b), client.connect(a)]);
  });

  afterEach(async () => {
    dispose();
    await client.close();
    await models.close();
  });

  const run = (values: Record<string, string | number>, apply: boolean) => runConnectedScript(client, { model_id: MODEL }, SOURCE, { apply, values });

  it("saves a change, previews the undo with the wall restored, and applies it as one undo step", async () => {
    const original = (await models.head(MODEL))?.elements[WALL];
    expect(original?.kind).toBe("wall");

    const saved = await run({ step: "save" }, true);
    expect(saved.applied).toMatchObject({ status: "saved" });
    const savedAt = Number(saved.applied?.revision);
    expect((await models.head(MODEL))?.elements[WALL]).toBeUndefined();

    const preview = await run({ step: "undo" }, false);
    expect(preview.checked.findings ?? []).toEqual([]);
    expect(preview.preview).toMatchObject({ status: "previewed", label: `Undo Rev ${savedAt}`, steps: 1 });
    // A normal result: counts and kernel checks, plus the ids the undo puts back (its own change note goes too).
    expect(preview.preview).toMatchObject({ changes: { creates: 1, edits: 0, deletes: 1 } });
    const report = (preview.preview?.report as { label: string; value: { restored: string[]; removed: string[] } }[] | undefined)?.find((r) => r.label === `Undo Rev ${savedAt}`);
    expect(report?.value.restored).toEqual([WALL]);
    expect(report?.value.removed).toHaveLength(1);
    expect((await models.head(MODEL))?.revision).toBe(savedAt);

    const undone = await run({ step: "undo" }, true);
    expect(undone.applied).toMatchObject({ status: "saved", revision: savedAt + 1 });
    const head = await models.head(MODEL);
    // The same element with its original id; only the record's version moves on, as for any saved change.
    expect({ ...head?.elements[WALL], version: 0 }).toEqual({ ...original, version: 0 });
    expect(head?.elements[WALL]?.id).toBe(WALL);
    expect(proposals.length).toBeGreaterThanOrEqual(2);
  }, 120_000);

  it("refuses to undo another person's revision, with the kernel's words, and changes nothing", async () => {
    const other = await AgentSession.open({ url: models.url, token: "local", modelId: MODEL, actor: agentActor("someone-else", "other-run", "Other agent"), socketFactory: models.socketFactory });
    const theirs = await other.edit({ type: "delete_elements", ids: [WALL], policy: "refuse" }, { idempotencyKey: "undo-1335-other-delete" });
    other.close();
    expect(theirs).toMatchObject({ status: "saved" });
    const revision = theirs.status === "saved" ? theirs.revision : -1;

    const preview = await run({ step: "undo", revision }, false);
    expect(preview.preview?.status).not.toBe("previewed");
    expect(JSON.stringify(preview.preview)).toMatch(/You can only undo your own changes; Other agent made revision/);
    expect((await models.head(MODEL))?.revision).toBe(revision);
    expect((await models.head(MODEL))?.elements[WALL]).toBeUndefined();
  }, 120_000);
});
