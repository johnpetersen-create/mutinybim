/**
 * @jest-environment node
 *
 * An agent's save on a model branch used to say nothing about review, so agents kept adding to the branch and
 * never opened a model pull request. The answer now names that next step, only while the branch isn't up for
 * review, and never at the cost of the save.
 */
import { resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { LOCAL_SCHEMAS, createBimToolServer, type CallerBranchActions } from "@permitzip/bim-mcp";
import { LOCAL_RUNS_WHERE, createLocalHost, startInMemoryModelServer, starterModel, type LocalModelServer } from "@permitzip/bim-mcp/local";
import type { MergeApprovalSource } from "@permitzip/bim-sync";
import { modelPullNudge } from "../src/scripts/model-pull-nudge";

const REPO_ROOT = resolve(__dirname, "../../..");
type Body = Record<string, unknown>;

const REVIEWS: MergeApprovalSource = {
  responsibilitiesFor: async () => ({ responsibilities: [], approvals: [], leads: [], rules: {} }),
  proposalFor: async () => null,
};

function bodyOf(result: unknown): Body {
  const content = (result as { content?: { type: string; text?: string }[] }).content ?? [];
  return JSON.parse(content[0]?.text ?? "") as Body;
}

const script = (body: string) => `import { defineScript, branches } from "@permitzip/bim-script";
export default defineScript({ kind: "layout", reads: {}, parameters: {}, run(ctx) { ${body} } });
`;
const level = (id: string, elevationMm: number) =>
  script(`ctx.edit({ type: "create_level", levelId: "${id}", name: "${id}", elevationMm: ${elevationMm} }); ctx.label("Add ${id}");`);

type Submitted = NonNullable<CallerBranchActions["submittedHead"]>;

async function start(model_id: string, merges?: MergeApprovalSource) {
  const models: LocalModelServer = startInMemoryModelServer({ branches: true, seededModelsOnly: true, ...(merges ? { merges } : {}) });
  await models.seed(starterModel(model_id));
  const host = createLocalHost({ server: models, repoRoot: REPO_ROOT, approve: "ask" });
  const lookup: { instead?: Submitted } = {};
  const server = createBimToolServer({
    host, schemas: LOCAL_SCHEMAS, runsWhere: LOCAL_RUNS_WHERE,
    branches: async (extra, project) => {
      const actions = await host.branches!(extra, project);
      return lookup.instead ? { ...actions, submittedHead: lookup.instead } : actions;
    },
  });
  const client = new Client({ name: "model-pull-nudge", version: "1.0.0" }, { capabilities: { elicitation: {} } });
  client.setRequestHandler(ElicitRequestSchema, async () => ({ action: "accept", content: { approve: true } }));
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  const call = async (name: string, args: Body) => bodyOf(await client.callTool({ name, arguments: args }));
  const apply = async (source: string, extra: Body = {}) => {
    const preview = await call("bim_run_script", { model_id, ...extra, script: { source } });
    expect(preview).toMatchObject({ status: "previewed" });
    const saved = await call("bim_apply_output", (preview.apply_with as { args: Body }).args);
    expect(saved).toMatchObject({ status: "saved" });
    return saved;
  };
  return { models, client, apply, lookup, close: async () => { await client.close(); await models.close(); } };
}

beforeAll(() => { installFirstPartyAddOns(); });

test("says the next step in one sentence, and nothing when the pull request holds the saved revision", () => {
  const branch = { name: "West hall", baseRevision: 4 };
  expect(modelPullNudge(branch, 7, null)).toBe("No open model pull request was found for this model branch (3 revisions since it started): " +
    "when this piece of work is finished, stop and run branches.proposeMerge so the person can review it, and don't keep adding to the branch.");
  expect(modelPullNudge(branch, 5, null)).toContain("(1 revision since it started)");
  expect(modelPullNudge(branch, 9, 7)).toBe("The open model pull request for this model branch holds Rev 7, not Rev 9 (5 revisions since it started): " +
    "when this piece of work is finished, stop and run branches.proposeMerge to update it so the person can review it, and don't keep adding to the branch.");
  expect(modelPullNudge(branch, 9, 9)).toBeNull();
});

test("a save on a model branch names the review step until its pull request holds that revision, and Main never does", async () => {
  const { apply, client, lookup, close } = await start("nudge-demo", REVIEWS);
  try {
    // Read before any tool call: the server's instructions and the reference both give the rule.
    expect(client.getInstructions()).toContain("When a piece of work on a model branch is finished, stop and run branches.proposeMerge");
    const reference = bodyOf(await client.callTool({ name: "bim_script_reference", arguments: {} }));
    expect(reference.workflow).toContain("Model branch work finished: stop, run branches.proposeMerge");

    expect(await apply(level("roof", 9000))).not.toHaveProperty("next");
    const created = await apply(script('branches.create(ctx, { name: "West hall" });'));
    expect(created).not.toHaveProperty("next");
    const branch = (created.branch as { id: string }).id;

    const first = await apply(level("west-1", 12_000), { branch });
    expect(first.landed_on).toMatchObject({ branch: { id: branch, name: "West hall" } });
    expect(first.next).toMatch(/^No open model pull request was found for this model branch \(1 revision since it started\)/);
    const second = await apply(level("west-2", 15_000), { branch });
    expect(second.next).toContain("(2 revisions since it started)");

    // Proposing is the hand-over, so it adds no reminder of its own. Work after it does.
    expect(await apply(script("branches.proposeMerge(ctx);"), { branch })).not.toHaveProperty("next");
    const after = await apply(level("west-3", 18_000), { branch });
    expect(after.next).toContain(`holds Rev ${String(second.revision)}, not Rev ${String(after.revision)} (3 revisions since it started)`);

    // A host that can't tell, fails or hangs leaves the saved answer as it was, soon after the save.
    const warned = jest.spyOn(console, "warn").mockImplementation(() => {});
    lookup.instead = async () => undefined;
    expect(await apply(level("west-4", 21_000), { branch })).not.toHaveProperty("next");
    lookup.instead = async () => { throw new Error("review store offline"); };
    expect(await apply(level("west-5", 24_000), { branch })).toMatchObject({ revision: Number(after.revision) + 2 });
    expect(warned).toHaveBeenCalledWith(expect.stringContaining("open pull request"), "review store offline");
    lookup.instead = () => new Promise(() => {});
    expect(await apply(level("west-6", 27_000), { branch })).not.toHaveProperty("next");
    warned.mockRestore();
  } finally { await close(); }
}, 120_000);

test("a model server that takes no merge proposals gets no reminder to make one", async () => {
  const { apply, close } = await start("no-reviews-demo");
  try {
    const created = await apply(script('branches.create(ctx, { name: "West hall" });'));
    expect(await apply(level("west-1", 12_000), { branch: (created.branch as { id: string }).id })).not.toHaveProperty("next");
  } finally { await close(); }
}, 120_000);
