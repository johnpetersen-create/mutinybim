/**
 * @jest-environment node
 *
 * Automatic branch review submission rules (#4417) belong to Main's manager:
 * - Only a manager can set or clear `branchReviewRules` on Main.
 * - An editor and an editor's agent are refused with `BRANCH_REVIEW_RULES_MANAGER_ONLY`.
 * - `branch_list` reports Main's live `reviewRules` to authorized readers on Main and branches.
 * - Private/shop copies always report empty `reviewRules` without reading Main.
 * - Callers without read access to Main do not receive Main's `reviewRules`.
 */
import {
  DEFAULT_BRANCH_REVIEW_RULES,
  DEFAULT_SETTINGS,
  branchReviewRulesOf,
  type Actor,
  type Command,
  type ModelState,
} from "@permitzip/bim-kernel";
import {
  BRANCH_REVIEW_RULES_MANAGER_ONLY,
  BranchService,
  InMemoryBranchRegistry,
  InMemoryCommitStore,
  InMemoryModelMemberStore,
  NativeModelAuthorizer,
  Sequencer,
  SyncClient,
  SyncHub,
  agentActor,
  authorizeConnection,
  type BranchCaller,
  type CommitOutcome,
  type PrincipalLineage,
} from "../src";
import { attach, avery, expectAnswer, jordan, settle, startHost } from "./support/b8-branch-host";

const MODEL = "sample-review-rules";
const MANAGER = "11111111-1111-4111-8111-111111111111";
const EDITOR = "22222222-2222-4222-8222-222222222222";
const human = (id: string, name: string): Actor => ({ id, name, kind: "human" });
const ENABLE_PATTERNS: Command = {
  type: "set_branch_review_rules",
  autoSubmitBranches: ["agent/*", "Option ?"],
  expected: [],
};

const empty = (modelId: string): ModelState => ({
  modelId,
  revision: 0 as ModelState["revision"],
  elements: {},
  connections: [],
  settings: DEFAULT_SETTINGS,
});

async function setup() {
  const sequencer = await Sequencer.start(new InMemoryCommitStore(empty(MODEL)));
  const hub = new SyncHub(sequencer);
  const members = new InMemoryModelMemberStore();
  members.set(MODEL, MANAGER, "manager");
  members.set(MODEL, EDITOR, "editor");
  return { hub, sequencer, authorizer: new NativeModelAuthorizer(members) };
}

async function page(env: Awaited<ReturnType<typeof setup>>, actor: Actor, userId: string, name: string) {
  const decided = await authorizeConnection(env.authorizer, { actor, verifiedUserId: userId, modelId: MODEL, token: "t" });
  if (!decided.ok) throw new Error(decided.reason);
  const outcomes: CommitOutcome[] = [];
  const conn = { id: name, send: (data: string) => client.receive(data) };
  const client: SyncClient = new SyncClient(
    { send: (data) => void env.hub.handle(conn, data), close: () => env.hub.leave(conn) },
    actor,
    { onOutcome: (_r, o) => outcomes.push(o) },
    60_000,
    { clientSessionId: `${name}-session`, meter: null, modelId: MODEL },
  );
  env.hub.join(conn, decided.principal);
  client.opened();
  await settle();
  return { client, outcomes };
}

describe("automatic branch review submission rules: manager-only authority & visibility (#4417)", () => {
  it("only a model manager can configure or clear branchReviewRules on Main", async () => {
    const env = await setup();
    const editor = await page(env, human(EDITOR, "Editor"), EDITOR, "editor");
    editor.client.submit(ENABLE_PATTERNS);
    await settle();
    expect(editor.outcomes[0]).toMatchObject({ status: "rejected", error: { message: BRANCH_REVIEW_RULES_MANAGER_ONLY } });

    const agent = await page(env, agentActor(EDITOR, "run-1", "Agent"), EDITOR, "agent");
    agent.client.submit(ENABLE_PATTERNS);
    await settle();
    expect(agent.outcomes[0]).toMatchObject({ status: "rejected", error: { message: BRANCH_REVIEW_RULES_MANAGER_ONLY } });
    expect(branchReviewRulesOf((await env.sequencer.head()).settings)).toEqual(DEFAULT_BRANCH_REVIEW_RULES);

    // Control: ordinary edits by the editor still succeed.
    editor.client.submit({ type: "create_level", levelId: "lvl-2", name: "Level 2", elevationMm: 4000 });
    await settle();
    expect(editor.outcomes[1]?.status).toBe("committed");

    const manager = await page(env, human(MANAGER, "Manager"), MANAGER, "manager");
    manager.client.submit(ENABLE_PATTERNS);
    await settle();
    expect(manager.outcomes[0]?.status).toBe("committed");
    expect(branchReviewRulesOf((await env.sequencer.head()).settings)).toEqual({
      autoSubmitBranches: ["agent/*", "Option ?"],
    });

    // An editor cannot clear or alter the rule either.
    editor.client.submit({
      type: "set_branch_review_rules",
      autoSubmitBranches: [],
      expected: ["agent/*", "Option ?"],
    });
    await settle();
    expect(editor.outcomes[2]).toMatchObject({ status: "rejected", error: { message: BRANCH_REVIEW_RULES_MANAGER_ONLY } });
    expect(branchReviewRulesOf((await env.sequencer.head()).settings)).toEqual({
      autoSubmitBranches: ["agent/*", "Option ?"],
    });
  });

  it("reports Main's live reviewRules on branch_list for Main and branches, and hides from private copies or unauthorized readers", async () => {
    const host = await startHost();
    const main = attach(host.main.hub, avery, "main-avery", { modelId: "site-1" });
    await settle();
    const { branch } = expectAnswer(await main.client.request({ type: "branch_create", name: "agent/lobby" }), "branch_saved");
    const served = await host.open(branch.modelId);
    if (!served) throw new Error("branch not served");
    const onBranch = attach(served.hub, jordan, "branch-jordan", { modelId: branch.modelId });
    await settle();

    const rulesOn = async (at: typeof main) => expectAnswer(await at.client.request({ type: "branch_list" }), "branches").reviewRules;
    expect(await rulesOn(main)).toEqual({ autoSubmitBranches: [] });
    expect(await rulesOn(onBranch)).toEqual({ autoSubmitBranches: [] });

    main.client.submit(ENABLE_PATTERNS);
    await settle();
    expect(await rulesOn(main)).toEqual({ autoSubmitBranches: ["agent/*", "Option ?"] });
    expect(await rulesOn(onBranch)).toEqual({ autoSubmitBranches: ["agent/*", "Option ?"] });

    // Private and shop copies always see empty reviewRules without reading Main, and readers without Main read access see undefined.
    const configured = { settings: { ...DEFAULT_SETTINGS, branchReviewRules: { autoSubmitBranches: ["*"] } } } as unknown as ModelState;
    const history = { headRevision: async () => 1, elementsAt: async () => ({}), changesBetween: async () => [] };
    const reads = (readable: (id: string) => boolean): PrincipalLineage => ({
      lineageId: "main",
      rights: new Map(),
      rightsOf: ((chain: readonly { readonly lineage: { readonly id: string } }[]) =>
        new Map(chain.filter((r) => readable(r.lineage.id)).map((r) => [r.lineage.id, new Set(["read"])]))) as PrincipalLineage["rightsOf"],
    });
    const queryCopy = async (role: "proposal" | "private_option" | "shop", mainFn: () => Promise<ModelState>, lineage?: BranchCaller["lineage"]) => {
      const registry = new InMemoryBranchRegistry();
      const [root] = await registry.rows("site-1");
      const row = await registry.createCopy({
        baseModelId: "site-1",
        editScope: "named",
        lineage: { ...root!.lineage, name: "agent/private", role, returnPolicy: "merge", parent: { lineageId: root!.lineage.id, revision: 1 as never }, state: "open" },
      });
      const copyBranch = await registry.get(`site-1~${row.lineage.id}`);
      const service = new BranchService({ modelId: copyBranch!.modelId, registry, history, branch: copyBranch, mainHead: mainFn });
      const ans = await service.handle({ type: "branch_list", requestId: "r1" }, { actorId: "u", canWrite: false, ...(lineage ? { lineage } : {}) });
      if (ans.type !== "branches") throw new Error(JSON.stringify(ans));
      return ans.reviewRules;
    };

    const mainSpy = jest.fn(async () => configured);
    expect(await queryCopy("private_option", mainSpy)).toEqual(DEFAULT_BRANCH_REVIEW_RULES);
    expect(await queryCopy("shop", mainSpy)).toEqual(DEFAULT_BRANCH_REVIEW_RULES);
    expect(mainSpy).not.toHaveBeenCalled();

    expect(await queryCopy("proposal", mainSpy, reads((id) => id !== "main"))).toBeUndefined();
    expect(await queryCopy("proposal", mainSpy, reads(() => true))).toEqual({ autoSubmitBranches: ["*"] });
  });
});
