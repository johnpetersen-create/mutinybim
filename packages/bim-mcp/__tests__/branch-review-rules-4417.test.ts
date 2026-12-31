/**
 * @jest-environment node
 *
 * Issue #4417: Independent, manager-controlled rule on Main for submitting and
 * updating reviews automatically by source branch name or pattern.
 *
 * Proves end-to-end through the real MCP tool server:
 * 1. Unconfigured models still require confirmation on `branches.proposeMerge`, even when unattended edits are enabled.
 * 2. Setting `branches.setReviewRules` on Main always requires explicit human approval and is refused on branches.
 * 3. Matching open development branches (exact name or glob `*`/`?`) submit and update reviews without a separate confirmation,
 *    completely independent of `branches.setApprovals` (unattended edits still ask when `branchApprovals` is default).
 * 4. Non-matching branches still ask for confirmation.
 * 5. When a matching source branch gets later commits, its existing open review updates automatically:
 *    - keeps the exact same proposal/discussion ID
 *    - expires outdated review approval decisions
 *    - refreshes automated checks against the new source revision
 * 6. Private/unknown copies, missing access to either branch, explicit confirmation (`confirm: true` / `ask_first: true`),
 *    revocation mid-flight, and the separate human decision for `branches.approveMerge` are all strictly preserved.
 */
import { resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { BRANCH_REVIEW_RULES_ON_MAIN_ONLY } from "@permitzip/bim-kernel";
import {
  BRANCH_REVIEW_RULE_NOTE,
  LOCAL_SCHEMAS,
  branchReviewRuleApplies,
  createActiveBranchStore,
  createBimToolServer,
  createMergeProposalStore,
  elicitationApproval,
  sessionBranchActions,
  type ApprovalGate,
  type ApprovalProposal,
} from "@permitzip/bim-mcp";
import { LOCAL_RUNS_WHERE, createLocalHost, startInMemoryModelServer, starterModel, type LocalModelServer } from "@permitzip/bim-mcp/local";
import type { MergeApprovalSource } from "@permitzip/bim-sync";

const REPO_ROOT = resolve(__dirname, "../../..");
const MERGE_REVIEWS: MergeApprovalSource = {
  responsibilitiesFor: async () => ({ responsibilities: [], approvals: [], leads: [], rules: {} }),
  proposalFor: async () => null,
};

type Body = Record<string, unknown>;

function bodyOf(result: unknown): Body {
  const text = ((result as { content?: { text?: string }[] }).content ?? [])[0]?.text ?? "";
  return text.trimStart().startsWith("{") ? (JSON.parse(text) as Body) : { message: text };
}

const script = (body: string, reads = "{}") =>
  [
    'import { defineScript, branches } from "@permitzip/bim-script";',
    "export default defineScript({",
    '  kind: "layout",',
    `  reads: ${reads},`,
    "  parameters: {},",
    "  run(ctx) {",
    `    ${body}`,
    "  },",
    "});",
    "",
  ].join("\n");

const addLevel = (id: string, name: string, elev: number) =>
  script(`ctx.edit({ type: "create_level", levelId: ${JSON.stringify(id)}, name: ${JSON.stringify(name)}, elevationMm: ${elev} });`, "{ levels: true }");

describe("automatic branch review submissions and updates (#4417)", () => {
  let models: LocalModelServer;
  let client: Client;
  const proposalStore = createMergeProposalStore();
  const seenProposals: ApprovalProposal[] = [];
  let asked = 0;
  let copyRole: "proposal" | "private" | "unsupported" = "proposal";
  let mainWritable: boolean | undefined = true;
  let withdrawAtGate = false;
  let withdrawn = false;
  const model_id = "review-rules-demo";

  const call = async (name: string, args: Body) => bodyOf(await client.callTool({ name, arguments: args }));
  const preview = async (source: string, extra: Body = {}) => {
    const body = await call("bim_run_script", { model_id, ...extra, script: { source } });
    expect(body).toMatchObject({ status: "previewed" });
    return body;
  };
  const apply = async (body: Body, overrides: Body = {}) =>
    call("bim_apply_output", { ...(body.apply_with as { args: Body }).args, ...overrides });
  const applyCounting = async (body: Body, overrides: Body = {}) => {
    const before = asked;
    const result = await apply(body, overrides);
    return { result, asked: asked > before };
  };

  beforeAll(async () => {
    installFirstPartyAddOns();
    models = startInMemoryModelServer({ branches: true, seededModelsOnly: true, merges: MERGE_REVIEWS });
    await models.seed(starterModel(model_id));
    const local = createLocalHost({
      server: models,
      repoRoot: REPO_ROOT,
      approve: "auto",
      branches: sessionBranchActions(createActiveBranchStore(), proposalStore),
    });
    const inner = elicitationApproval();
    const gate: ApprovalGate = {
      mode: "elicitation",
      async decide(extra, proposal) {
        seenProposals.push(proposal);
        if (withdrawAtGate && proposal.branchReviewRule) withdrawn = true;
        return inner.decide(extra, proposal, { confirm: async () => { asked += 1; return "approved"; } });
      },
    };
    const withModel: typeof local.withModel = (extra, args, work) =>
      local.withModel(extra, args, async (session) => {
        if (args.branch === "main" && !session.branch()) {
          const origModel = session.model.bind(session);
          session.model = () =>
            withdrawn ? { ...origModel(), settings: { ...origModel().settings, branchReviewRules: { autoSubmitBranches: [] } } } : origModel();
          if (mainWritable !== undefined) {
            session.canWrite = () => mainWritable;
          }
          if (copyRole !== "unsupported") {
            session.lineageRequest = async () => {
              const listed = await session.request({ type: "branch_list" });
              if (listed.type !== "branches") throw new Error("no branch list");
              return {
                type: "lineages",
                requestId: "fixture",
                lineages: listed.branches.map((b) => ({
                  id: b.branchId,
                  state: "open",
                  role: copyRole,
                  name: b.name,
                  createdAt: b.createdAt,
                  createdBy: { provider: "fixture", subject: "fixture", kind: "person" },
                  parent: { lineageId: b.parentBranchId ?? "main", revision: b.baseRevision },
                  returnPolicy: "merge",
                })),
              };
            };
          }
        }
        return work(session);
      });
    const server = createBimToolServer({
      host: { ...local, withModel, approvals: gate },
      schemas: LOCAL_SCHEMAS,
      runsWhere: LOCAL_RUNS_WHERE,
    });
    client = new Client({ name: "branch-review-rules-4417", version: "1.0.0" });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  }, 120_000);

  afterAll(async () => {
    await client.close();
    await models.close();
  });

  let agentBranchId = "";
  let manualBranchId = "";
  let optionBranchId = "";
  let firstProposalId = "";

  it("preserves default confirmation on unconfigured models and keeps review rules independent of unattended edits", async () => {
    // Create three development branches
    const b1 = await applyCounting(await preview(script('branches.create(ctx, { name: "agent/coord-1" });'), { branch: "main" }));
    agentBranchId = (b1.result.branch as { id: string }).id;
    const b2 = await applyCounting(await preview(script('branches.create(ctx, { name: "Manual Review" });'), { branch: "main" }));
    manualBranchId = (b2.result.branch as { id: string }).id;
    const b3 = await applyCounting(await preview(script('branches.create(ctx, { name: "Option A" });'), { branch: "main" }));
    optionBranchId = (b3.result.branch as { id: string }).id;

    // Make an edit on agent/coord-1 (asks because branchApprovals is default "each_step")
    const edit1 = await applyCounting(await preview(addLevel("lvl-ag-1", "Agent L1", 10000), { branch: "agent/coord-1" }));
    expect(edit1).toMatchObject({ asked: true, result: { status: "saved" } });

    // Even before configuring review rules, proposeMerge asks
    const defaultPropose = await preview(script('branches.proposeMerge(ctx, { summary: "Unconfigured default" });'), { branch: "agent/coord-1" });
    expect(defaultPropose).not.toHaveProperty("submits_without_confirmation");
    expect(defaultPropose).not.toHaveProperty("lands_without_approval");

    // Branch cannot set review rules (kit error + raw kernel command refusal)
    const fromBranch = await call("bim_run_script", {
      model_id,
      branch: "agent/coord-1",
      script: { source: script('branches.setReviewRules(ctx, { autoSubmitBranches: ["agent/*"] });') },
    });
    expect(JSON.stringify(fromBranch)).toContain("the rule is set on Main");
    const rawOnBranch = await call("bim_run_script", {
      model_id,
      branch: "agent/coord-1",
      script: { source: script('ctx.edit({ type: "set_branch_review_rules", autoSubmitBranches: ["agent/*"], expected: [] });') },
    });
    expect(JSON.stringify(rawOnBranch)).toContain(BRANCH_REVIEW_RULES_ON_MAIN_ONLY);

    // Manager configures Main's review rule (always asks explicit approval!)
    const configure = await preview(
      script('branches.setReviewRules(ctx, { autoSubmitBranches: ["agent/*", "Option ?"] }); ctx.label("Enable auto reviews");'),
      { branch: "main" },
    );
    expect(configure).toMatchObject({ approval: "ask_every_time" });
    const configured = await applyCounting(configure);
    expect(configured).toMatchObject({ asked: true, result: { status: "saved" } });
    expect(seenProposals.at(-1)).toMatchObject({ changesBranchReviewRules: true });

    // Independence check: branchApprovals is STILL "each_step", so edits on agent/coord-1 STILL ask!
    const edit2 = await applyCounting(await preview(addLevel("lvl-ag-2", "Agent L2", 14000), { branch: "agent/coord-1" }));
    expect(edit2).toMatchObject({ asked: true, result: { status: "saved" } });

    // Matching branch submits review WITHOUT a separate confirmation!
    const autoPreview = await preview(script('branches.proposeMerge(ctx, { summary: "Initial agent review" });'), { branch: "agent/coord-1" });
    expect(autoPreview).toMatchObject({
      lands_without_approval: true,
      submits_without_confirmation: true,
      approval_rule: expect.stringContaining("branches.setReviewRules"),
    });
    const autoSubmit = await applyCounting(autoPreview);
    expect(autoSubmit.asked).toBe(false);
    expect(autoSubmit.result).toMatchObject({
      status: "saved",
      branch_result: "proposed",
      refreshed: false,
      approved_by: "branch_review_rule",
      approval_note: BRANCH_REVIEW_RULE_NOTE,
    });
    firstProposalId = autoSubmit.result.proposal_id as string;
    expect(firstProposalId).toBeTruthy();

    // Unit guard assertions on branchReviewRuleApplies
    const reviewProposal = seenProposals.at(-1)!;
    expect(branchReviewRuleApplies(reviewProposal)).toBe(true);
    expect(branchReviewRuleApplies({ ...reviewProposal, submitsBranchReview: undefined })).toBe(false);
    expect(branchReviewRuleApplies({ ...reviewProposal, approvesBranchMerge: true })).toBe(false);
    expect(branchReviewRuleApplies({ ...reviewProposal, changesBranchApprovals: true })).toBe(false);
    expect(branchReviewRuleApplies({ ...reviewProposal, changesBranchReviewRules: true })).toBe(false);
    expect(branchReviewRuleApplies({ ...reviewProposal, exportDetails: ["out.pdf"] })).toBe(false);
    expect(branchReviewRuleApplies({ ...reviewProposal, modelId: model_id })).toBe(false);

    // Non-matching branch still asks for confirmation!
    await applyCounting(await preview(addLevel("lvl-man-1", "Manual L1", 20000), { branch: "Manual Review" }));
    const manualPreview = await preview(script('branches.proposeMerge(ctx, { summary: "Manual review" });'), { branch: "Manual Review" });
    expect(manualPreview).not.toHaveProperty("submits_without_confirmation");
    expect(manualPreview).not.toHaveProperty("lands_without_approval");
    const manualSubmit = await applyCounting(manualPreview);
    expect(manualSubmit.asked).toBe(true);
    expect(manualSubmit.result).toMatchObject({ status: "saved", branch_result: "proposed" });
    expect(manualSubmit.result).not.toHaveProperty("approved_by");

    // Pattern with `?` matches "Option A" without confirmation
    await applyCounting(await preview(addLevel("lvl-opt-1", "Option L1", 25000), { branch: "Option A" }));
    const optSubmit = await applyCounting(await preview(script('branches.proposeMerge(ctx, { summary: "Option A review" });'), { branch: "Option A" }));
    expect(optSubmit.asked).toBe(false);
    expect(optSubmit.result).toMatchObject({ status: "saved", branch_result: "proposed", approved_by: "branch_review_rule" });
    expect(optionBranchId).toBeTruthy();
    expect(manualBranchId).toBeTruthy();
  }, 240_000);

  it("keeps the same discussion, expires outdated decisions, and refreshes checks when source commits land", async () => {
    const scopeKey = JSON.stringify(["local", model_id]);
    const beforeRecord = proposalStore.list(scopeKey).find((p) => p.branchId === agentBranchId);
    expect(beforeRecord).toBeDefined();
    const headBefore = beforeRecord!.branchHead;

    // Reviewer approves the proposal at headBefore
    proposalStore.recordDecision!(scopeKey, agentBranchId, {
      approverId: "reviewer-1",
      decision: "approved",
      branchHead: headBefore,
      decidedAt: "2026-12-30T10:00:00.000Z",
      note: "Looks good at rev " + headBefore,
    });
    expect(proposalStore.list(scopeKey).find((p) => p.branchId === agentBranchId)?.decisions).toHaveLength(1);

    // Later commit lands on agent/coord-1 -> automatically updates the open review!
    const laterEdit = await applyCounting(await preview(addLevel("lvl-ag-3", "Agent L3", 18000), { branch: "agent/coord-1" }));
    expect(laterEdit.result).toMatchObject({
      status: "saved",
      review_updated: {
        proposal_id: firstProposalId,
        refreshed: true,
        previous_branch_head: headBefore,
        branch_head: headBefore + 1,
        expired_decisions: 1,
        approved_by: "branch_review_rule",
      },
    });
    // No stale-PR nudge because the review was automatically refreshed
    expect(laterEdit.result.next).toBeUndefined();

    // Verify stored proposal: same discussion ID, outdated decision expired, fresh checks at new head!
    const afterRecord = proposalStore.list(scopeKey).find((p) => p.branchId === agentBranchId)!;
    expect(afterRecord.id).toBe(firstProposalId);
    expect(afterRecord.branchHead).toBe(headBefore + 1);
    expect(afterRecord.checks.revision).toBe(headBefore + 1);
    expect(afterRecord.decisions ?? []).toHaveLength(0);
    expect(afterRecord.expiredDecisions).toHaveLength(1);
    expect(afterRecord.expiredDecisions![0]).toMatchObject({
      approverId: "reviewer-1",
      decision: "approved",
      branchHead: headBefore,
      expiredAtBranchHead: headBefore + 1,
    });
    expect(afterRecord.revisionHistory?.length).toBeGreaterThanOrEqual(2);
  }, 180_000);

  it("preserves explicit prompts on request, private-copy restrictions, target access checks, revocation, and separate merge approval", async () => {
    // 1. Explicit confirm: true on branches.proposeMerge forces confirmation even on a matching branch
    const forced = await preview(script('branches.proposeMerge(ctx, { summary: "Explicit confirm", confirm: true });'), { branch: "agent/coord-1" });
    expect(forced).not.toHaveProperty("submits_without_confirmation");
    expect((forced.apply_with as { args: Body }).args).toMatchObject({ ask_first: true });
    const forcedApplied = await applyCounting(forced);
    expect(forcedApplied.asked).toBe(true);
    expect(forcedApplied.result).toMatchObject({ status: "saved", branch_result: "proposed", proposal_id: firstProposalId, refreshed: true });
    expect(forcedApplied.result).not.toHaveProperty("approved_by");

    // 2. Explicit ask_first: true on an edit suppresses automatic review refresh
    const editWithAskFirst = await applyCounting(
      await preview(addLevel("lvl-ag-4", "Agent L4", 22000), { branch: "agent/coord-1" }),
      { ask_first: true },
    );
    expect(editWithAskFirst.result).toMatchObject({ status: "saved" });
    expect(editWithAskFirst.result).not.toHaveProperty("review_updated");
    expect(String(editWithAskFirst.result.next)).toContain("branches.proposeMerge");

    // 3. Private and unknown copy roles never auto-submit
    try {
      for (const role of ["private", "unsupported"] as const) {
        copyRole = role;
        const p = await preview(script('branches.proposeMerge(ctx, { summary: "Private check" });'), { branch: "agent/coord-1" });
        expect(p).not.toHaveProperty("submits_without_confirmation");
        expect(p).not.toHaveProperty("lands_without_approval");
      }
    } finally {
      copyRole = "proposal";
    }

    // 4. Read-only target (Main canWrite === false) prevents auto-submit
    try {
      mainWritable = false;
      const ro = await preview(script('branches.proposeMerge(ctx, { summary: "Read-only target" });'), { branch: "agent/coord-1" });
      expect(ro).not.toHaveProperty("submits_without_confirmation");
      expect(ro).not.toHaveProperty("lands_without_approval");
    } finally {
      mainWritable = true;
    }

    // 5. Revocation between gate and apply refuses cleanly
    try {
      const waiting = await preview(script('branches.proposeMerge(ctx, { summary: "Revoked mid-flight" });'), { branch: "agent/coord-1" });
      expect(waiting).toMatchObject({ submits_without_confirmation: true });
      withdrawAtGate = true;
      const refused = await applyCounting(waiting);
      expect(refused.result).toMatchObject({ status: "refused", nothing_changed: true });
    } finally {
      withdrawAtGate = false;
      withdrawn = false;
    }

    // 6. Inspect rule on Main via branches.reviewRules
    const read = await call("bim_run_script", {
      model_id,
      branch: "main",
      script: { source: script('ctx.report("rules", branches.reviewRules(ctx));') },
    });
    expect(read).toMatchObject({
      status: "reported",
      report: [{ label: "rules", value: { autoSubmitBranches: ["agent/*", "Option ?"] } }],
    });

    // 7. Clearing the rule restores asking every time
    const clear = await preview(script('branches.setReviewRules(ctx, { autoSubmitBranches: [] });'), { branch: "main" });
    expect(await applyCounting(clear)).toMatchObject({ asked: true, result: { status: "saved" } });
    const afterClear = await preview(script('branches.proposeMerge(ctx, { summary: "After clear" });'), { branch: "agent/coord-1" });
    expect(afterClear).not.toHaveProperty("submits_without_confirmation");
    expect((await applyCounting(afterClear)).asked).toBe(true);
  }, 240_000);
});
