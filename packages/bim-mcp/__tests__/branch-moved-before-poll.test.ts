/**
 * @jest-environment node
 *
 * A branch can be saved after a call that answered "pending" has ended and
 * before the agent reads it. An apply already saved: its receipt is read back
 * and it never saves twice. A run only read: it is read back while nothing it
 * read has changed (`pull-discussion-receipt.test.ts` has a review that did).
 */
import { resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import type { ScriptPullRequest } from "@permitzip/bim-script";
import type { MergeApprovalSource } from "@permitzip/bim-sync";
import { LOCAL_SCHEMAS, createBimToolServer, type BimToolHost } from "../src";
import { sessionBranchActions, type BranchActions } from "../src/branches";
import { createLocalHost, startInMemoryModelServer, starterModel, type LocalModelServer } from "../src/local";

type Body = Record<string, unknown>;

const script = (body: string, reads = "{}") => ({ source: `import { branches, defineScript, pullRequests } from "@permitzip/bim-script";
export default defineScript({ kind: "layout", reads: ${reads}, parameters: {}, run(ctx) { ${body} } });` });
/** Merges are reviewed here, so a proposal has somewhere to go. */
const REVIEWS: MergeApprovalSource = {
  responsibilitiesFor: async () => ({ responsibilities: [], approvals: [], leads: [], rules: {} }),
  proposalFor: async () => null,
};
const until = async (ready: () => boolean) => {
  while (!ready()) await new Promise((later) => setTimeout(later, 10));
  await new Promise((later) => setTimeout(later, 50));
};

describe("a branch saved between the end of a pending call and the next poll", () => {
  let models: LocalModelServer;
  let client: Client;
  /** What the next plan or review read waits for: the automated checks. */
  let checks: Promise<void> | undefined;
  let proposed: number[];
  let ended: number;
  let reviewReads: number;
  const pullId = "00000000-0000-4000-8000-000000000001";

  const call = async (name: string, args: Body) => JSON.parse(((await client.callTool({ name, arguments: args })).content as { text: string }[])[0]!.text) as Body;
  /** The same call until it ends, as an agent polls it. */
  const finish = async (name: string, args: Body) => {
    for (;;) {
      const answer = await call(name, args);
      if (answer.status !== "pending") return answer;
      await new Promise((later) => setTimeout(later, 20));
    }
  };
  const save = async (args: Body) => {
    const preview = await finish("bim_run_script", args);
    expect(preview).toMatchObject({ status: "previewed" });
    return finish("bim_apply_output", (preview.apply_with as { args: Body }).args);
  };

  beforeAll(() => { installFirstPartyAddOns(); });
  beforeEach(async () => {
    checks = undefined;
    proposed = [];
    ended = reviewReads = 0;
    models = startInMemoryModelServer({ branches: true, seededModelsOnly: true, merges: REVIEWS });
    await models.seed(starterModel("demo"));
    const local = createLocalHost({ server: models, repoRoot: resolve(__dirname, "../../.."), approve: "auto" });
    const own = sessionBranchActions();
    const branches: BranchActions = async (extra, projectId) => ({
      ...await own(extra, projectId),
      async planProposal({ session }) {
        const branch = session.branch()!;
        const branchHead = session.model().revision;
        await checks;
        return { status: "planned", plan: { branchId: branch.branchId, branchName: branch.name, targetName: "Main", baseRevision: branch.baseRevision, branchHead, targetHead: 0, conflicts: [], parts: [] } };
      },
      async proposeMerge({ plan }) {
        proposed.push(plan!.branchHead);
        return { status: "proposed", proposalId: `proposal-${proposed.length}`, message: "Proposed." };
      },
    });
    const review = (): ScriptPullRequest => ({
      id: pullId, number: 1, version: 4, title: "Check level", body: "", status: "open", author: { id: "author", name: "Alex" }, createdAt: "", updatedAt: "",
      branchId: "upper", branchName: "Upper", targetId: null, targetName: "Main", branchHead: 3, mainHead: 2, baseRevision: 2,
      elementIds: ["level"], blockers: ["Findings of Rev 3"], canComment: true, reviewers: [], checks: null, threads: [], events: [],
    });
    const host: BimToolHost = {
      ...local,
      branches,
      applyAnswerMs: 150,
      applyEnded: () => { ended += 1; },
      pullRequests: {
        async read() {
          await checks;
          reviewReads += 1;
          return [review()];
        },
        comment: async () => ({ id: pullId, version: 5 }),
      },
    };
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    client = new Client({ name: "branch-moved", version: "1.0.0" });
    await Promise.all([createBimToolServer({ host, schemas: LOCAL_SCHEMAS }).connect(serverSide), client.connect(clientSide)]);
  }, 60_000);
  afterEach(async () => {
    await client.close();
    await models.close();
  });

  it("gives a saved proposal's own receipt, and proposes once", async () => {
    expect(await save({ model_id: "demo", script: script('branches.create(ctx, { name: "Annex" });') })).toMatchObject({ branch_result: "started" });
    const level = (id: string, elevationMm: number) => save({ model_id: "demo", branch: "Annex", script: script(`ctx.edit({ type: "create_level", levelId: "${id}", name: "${id}", elevationMm: ${elevationMm} });`) });
    expect(await level("annex", 9000)).toMatchObject({ status: "saved" });

    const preview = await finish("bim_run_script", { model_id: "demo", branch: "Annex", script: script('branches.proposeMerge(ctx, { summary: "Ready" });') });
    expect(preview).toMatchObject({ status: "previewed" });
    const { args } = preview.apply_with as { args: Body };
    const slow = Promise.withResolvers<void>();
    checks = slow.promise;
    const pending = await call("bim_apply_output", args);
    expect(pending).toMatchObject({ status: "pending", apply_id: expect.any(String) });
    const before = ended;
    slow.resolve();
    await until(() => ended > before);
    expect(proposed).toHaveLength(1);

    expect(await level("attic", 12_000)).toMatchObject({ status: "saved" });
    expect(await call("bim_apply_output", args)).toMatchObject({ status: "saved", apply_id: pending.apply_id, proposal_id: "proposal-1" });
    expect(proposed).toHaveLength(1);
  }, 60_000);

  it("reads an unchanged review's one run", async () => {
    const args = { model_id: "demo", script: script('ctx.report("Blockers", pullRequests.get(ctx)?.blockers);', `{ pullRequests: "${pullId}" }`) };
    const slow = Promise.withResolvers<void>();
    checks = slow.promise;
    const pending = await call("bim_run_script", args);
    slow.resolve();
    await until(() => reviewReads === 2);
    expect(await call("bim_run_script", args)).toMatchObject({ status: "reported", run_id: pending.run_id, report: [{ value: ["Findings of Rev 3"] }] });
    // Read once more to see that nothing changed. Running the script again would have read it three times.
    expect(reviewReads).toBe(3);
  }, 60_000);
});
