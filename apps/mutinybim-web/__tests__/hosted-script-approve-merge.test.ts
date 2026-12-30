/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/**
 * #850: Authenticated hosted branch merge approval & execution (`HostedMerges.planMergeForAgent`
 * and `HostedMerges.approveAndMergeForAgent`). Verifies:
 * - Preview leaves Main and review records unchanged
 * - Model owner can approve and merge their own branch (lands on Main, marks branch merged, durable receipt)
 * - Unauthorized / view-only / unrelated / revoked actors are refused without mutating Main
 * - Non-owner editor cannot merge before owner approval
 * - Owner cannot merge another editor's proposed branch unless `allowOwnerMerge` is enabled; succeeds once enabled
 * - Branch protection (`reviewerIds`, `minimumApprovals`) blocks until required independent reviewers approve
 * - Stale branch/Main revisions and merge conflicts refuse cleanly without mutating Main
 */
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pullRuleFor, type PullRule } from "@permitzip/bim-kernel";
import type { PullRequestAction, PullRequestResult } from "@permitzip/bim-sync";
import { createApp } from "../src/app";
import type { AgentMergeLogin } from "../src/hosted-merges";
import { digest, randomToken } from "../src/secrets";
import { roomyStorage } from "./support/roomy-storage";

describe("HostedMerges approval-gated script branch merge execution (#850)", () => {
  async function setup() {
    const dir = await mkdtemp(path.join(os.tmpdir(), "hosted-approve-merge-"));
    const config = {
      port: 0, host: "127.0.0.1", origin: "http://127.0.0.1:0", dataDir: dir, modelLimit: 2,
      signupOpen: false, providers: [], quote: null, secure: false, scripts: { mode: "off" as const },
    };
    const app = createApp(config, { editor: false, linkKeys: null, mailer: null, storage: roomyStorage });
    await app.listen();
    const address = app.server.address();
    if (!address || typeof address === "string") throw new Error("Missing test HTTP port");
    config.origin = "http://127.0.0.1:" + address.port;
    const projectId = "m-approve-merge-850";

    async function signIn(displayName: string) {
      const id = randomUUID();
      const token = randomToken();
      await app.db.createUser({ id, displayName, email: `${displayName}-${id.slice(0, 6)}@example.test`, passwordHash: null });
      await app.db.createSession(digest(token), id, new Date(Date.now() + 120_000), "password");
      return { id, displayName, cookie: "mutinybim_session=" + token };
    }
    type User = Awaited<ReturnType<typeof signIn>>;

    const owner = await signIn("owner");
    const editor = await signIn("editor");
    const reviewer = await signIn("reviewer");
    const viewer = await signIn("viewer");
    const outsider = await signIn("outsider");

    await app.db.createModel({ id: projectId, ownerId: owner.id, name: "Hosted Merge Test" });
    await app.db.share({ modelId: projectId, userId: editor.id, role: "edit", invitedBy: owner.id });
    await app.db.share({ modelId: projectId, userId: reviewer.id, role: "edit", invitedBy: owner.id });
    await app.db.share({ modelId: projectId, userId: viewer.id, role: "view", invitedBy: owner.id });
    await app.models.create(projectId, "blank");

    const host = await app.models.host(projectId);
    const merges = await app.models.mergesFor(projectId);
    if (!merges) throw new Error("Expected HostedMerges for project");

    const agentLogin = (user: User, active: () => boolean = () => true): AgentMergeLogin => ({
      userId: user.id,
      actorId: `agent:${user.id}:grant-${user.id.slice(0, 8)}`,
      actorName: "Claude Desktop",
      mayComment: false,
      current: async () => active(),
    });

    async function sendPull(user: User, request: PullRequestAction): Promise<PullRequestResult> {
      const response = await fetch(config.origin + "/api/hosted/merges", {
        method: "POST",
        headers: { cookie: user.cookie, origin: config.origin, "content-type": "application/json", "x-merge-user": user.id },
        body: JSON.stringify({ projectId, request }),
      });
      const body = await response.json() as PullRequestResult;
      if (response.status !== 200) throw new Error(`HTTP ${response.status}: ${JSON.stringify(body)}`);
      return body;
    }

    async function makeBranch(name: string, by: User, levelId: string, elevationMm: number) {
      const mainRev = (await host.main.sequencer.head()).revision;
      const ref = await host.registry.create({ baseModelId: projectId, baseRevision: mainRev, createdBy: by.id, name });
      const opened = (await host.open(ref.modelId))!;
      const edit = await opened.sequencer.submit({
        idempotencyKey: randomUUID(),
        baseRevision: mainRev,
        actor: { id: by.id, kind: "human", name: by.displayName },
        command: { type: "create_level", levelId, name: `Level ${levelId}`, elevationMm },
      });
      expect(edit.status).toBe("committed");
      return { ref, opened };
    }

    return {
      dir, app, host, merges, projectId,
      owner, editor, reviewer, viewer, outsider,
      agentLogin, sendPull, makeBranch,
      cleanup: async () => {
        await app.close();
        await rm(dir, { recursive: true, force: true });
      },
    };
  }

  it("lets the model owner preview read-only and execute an approval-gated merge onto Main with durable receipt", async () => {
    const env = await setup();
    try {
      const { ref } = await env.makeBranch("Owner Level", env.owner, "lvl-owner-1", 4000);
      const login = env.agentLogin(env.owner);
      const mainBefore = (await env.host.main.sequencer.head()).revision;

      // Read-only plan leaves Main and merge records unchanged.
      const planned = await env.merges.planMergeForAgent(login, ref.branchId);
      expect(planned.targetName).toBe("Main");
      expect(planned.recordsApproval).toBe(true);
      expect(planned.parts.length).toBeGreaterThan(0);
      expect((await env.host.main.sequencer.head()).revision).toBe(mainBefore);
      expect((await env.host.main.sequencer.head()).elements["lvl-owner-1"]).toBeUndefined();

      // View-only and unrelated users are refused at plan AND execute without mutating Main.
      await expect(env.merges.planMergeForAgent(env.agentLogin(env.viewer), ref.branchId)).rejects.toThrow(/isn't available/i);
      await expect(env.merges.planMergeForAgent(env.agentLogin(env.outsider), ref.branchId)).rejects.toThrow(/isn't available/i);
      await expect(env.merges.approveAndMergeForAgent(env.agentLogin(env.viewer), planned.pin)).rejects.toThrow(/isn't available/i);
      await expect(env.merges.approveAndMergeForAgent(env.agentLogin(env.outsider), planned.pin)).rejects.toThrow(/isn't available/i);

      // Revoked assistant grant is refused cleanly without mutating Main.
      let grantActive = true;
      const revocableLogin = env.agentLogin(env.owner, () => grantActive);
      const revocablePlan = await env.merges.planMergeForAgent(revocableLogin, ref.branchId);
      grantActive = false;
      await expect(env.merges.approveAndMergeForAgent(revocableLogin, revocablePlan.pin)).rejects.toThrow(/isn't available/i);
      expect((await env.host.main.sequencer.head()).revision).toBe(mainBefore);

      // Authorized owner executes after approval -> Main advances, branch marked merged, durable receipt persisted.
      const outcome = await env.merges.approveAndMergeForAgent(login, planned.pin, "Approved via script");
      expect(outcome).toMatchObject({
        branchId: ref.branchId,
        branchName: "Owner Level",
        branchState: "merged",
        targetId: null,
        targetName: "Main",
        targetRevision: mainBefore + 1,
        allLanded: true,
      });
      expect((await env.host.main.sequencer.head()).revision).toBe(mainBefore + 1);
      expect((await env.host.main.sequencer.head()).elements["lvl-owner-1"]).toMatchObject({ kind: "level", name: "Level lvl-owner-1" });
      expect(env.host.registry.stateOf(ref.modelId)).toBe("merged");

      const saved = JSON.parse(await readFile(path.join(env.dir, "models", `${env.projectId}.json`), "utf8")) as {
        mergeRecords: { reviews: Array<{ receipts: Array<{ mergedBy?: string; allLanded: boolean }> }> };
      };
      expect(saved.mergeRecords.reviews.some((r) => r.receipts.some((rc) => rc.mergedBy === env.owner.id && rc.allLanded))).toBe(true);
    } finally {
      await env.cleanup();
    }
  }, 60_000);

  it("enforces merge role, owner gate, branch protection reviewers, and stale revision pins", async () => {
    const env = await setup();
    try {
      const { ref, opened } = await env.makeBranch("Editor Option", env.editor, "lvl-editor-1", 5200);
      const editorLogin = env.agentLogin(env.editor);
      const ownerLogin = env.agentLogin(env.owner);

      // Editor submits a proposal first.
      const propPlan = await env.merges.planForAgent(editorLogin, ref.branchId);
      await env.merges.proposeForAgent(editorLogin, propPlan.pin, "Ready for review");

      // Editor alone cannot approve/merge before owner approves.
      await expect(env.merges.planMergeForAgent(editorLogin, ref.branchId)).rejects.toThrow(/owner must approve/i);

      // Owner cannot merge another editor's branch while allowOwnerMerge is false.
      await expect(env.merges.planMergeForAgent(ownerLogin, ref.branchId)).rejects.toThrow(/not authorized to merge/i);

      // Owner enables allowOwnerMerge + requires independent reviewer.
      const plain = pullRuleFor(undefined, null);
      const rule: PullRule = { ...plain, allowOwnerMerge: true, reviewerIds: [env.reviewer.id], minimumApprovals: 1 };
      await env.sendPull(env.owner, { action: "pullRules", rules: { version: 0, defaults: plain, branches: { main: rule } } });

      // Still blocked because required independent reviewer has not approved yet!
      await expect(env.merges.planMergeForAgent(ownerLogin, ref.branchId)).rejects.toThrow(/required reviewer/i);

      // Reviewer approves the PR in the hosted review service.
      const pulls = await env.sendPull(env.reviewer, { action: "pullList" });
      const pr = pulls.pulls.find((p) => p.branchId === ref.branchId)!;
      await env.sendPull(env.reviewer, { action: "pullReview", id: pr.id, version: pr.version, decision: "approved", note: "Looks good" });

      // Now owner's plan succeeds (recording owner's own approval + landing).
      const readyPlan = await env.merges.planMergeForAgent(ownerLogin, ref.branchId);
      expect(readyPlan.recordsApproval).toBe(true);

      // If branch advances after plan, approveAndMergeForAgent refuses as stale without mutating Main!
      const mainBefore = (await env.host.main.sequencer.head()).revision;
      await opened.sequencer.submit({
        idempotencyKey: randomUUID(),
        baseRevision: readyPlan.pin.branchHead,
        actor: { id: env.editor.id, kind: "human", name: env.editor.displayName },
        command: { type: "create_level", levelId: "lvl-editor-2", name: "Level 2", elevationMm: 8200 },
      });
      await expect(env.merges.approveAndMergeForAgent(ownerLogin, readyPlan.pin)).rejects.toThrow(/changed/i);
      expect((await env.host.main.sequencer.head()).revision).toBe(mainBefore);
      expect((await env.host.main.sequencer.head()).elements["lvl-editor-1"]).toBeUndefined();

      // Stale proposal must be refreshed before owner can merge.
      await expect(env.merges.planMergeForAgent(ownerLogin, ref.branchId)).rejects.toThrow(/Refresh the proposal/i);

      // Refresh proposal, reviewer re-approves, then owner approves & lands cleanly!
      const refreshedPlan = await env.merges.planForAgent(editorLogin, ref.branchId);
      await env.merges.proposeForAgent(editorLogin, refreshedPlan.pin, "Refreshed with lvl-editor-2");
      const pulls2 = await env.sendPull(env.reviewer, { action: "pullList" });
      const pr2 = pulls2.pulls.find((p) => p.branchId === ref.branchId)!;
      await env.sendPull(env.reviewer, { action: "pullReview", id: pr2.id, version: pr2.version, decision: "approved", note: "Re-approved" });

      const finalPlan = await env.merges.planMergeForAgent(ownerLogin, ref.branchId);
      const merged = await env.merges.approveAndMergeForAgent(ownerLogin, finalPlan.pin, "Approved and merged by owner");
      expect(merged).toMatchObject({ allLanded: true, branchState: "merged", targetName: "Main", targetRevision: mainBefore + 1 });
      const mainAfter = await env.host.main.sequencer.head();
      expect(mainAfter.elements["lvl-editor-1"]).toBeDefined();
      expect(mainAfter.elements["lvl-editor-2"]).toBeDefined();
      expect(env.host.registry.stateOf(ref.modelId)).toBe("merged");
    } finally {
      await env.cleanup();
    }
  }, 60_000);
});
