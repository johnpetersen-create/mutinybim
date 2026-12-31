/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { branchModelId } from "@permitzip/bim-kernel";
import { mergeProposalChecks, type ProposalCheckRunner } from "@permitzip/bim-lint";
import type { PullRequestAction } from "@permitzip/bim-sync";
import { openDb } from "../src/db";
import { mergeRequest } from "../src/hosted-merges";
import { ModelStore } from "../src/models";

const projectId = "m-follow-source";
const patterns = ["WORK/*"];

async function setup() {
  const dir = await mkdtemp(path.join(os.tmpdir(), "hosted-follow-"));
  const db = openDb(path.join(dir, "records.sqlite"));
  let pause: (() => Promise<void>) | undefined;
  const run: ProposalCheckRunner = async (model, { changedIds, ...options }) => {
    await pause?.();
    return mergeProposalChecks(model, changedIds, options);
  };
  const store = new ModelStore(dir, undefined, undefined, db, true, { run });
  async function signIn(name: string) {
    const userId = randomUUID(), tokenHash = randomUUID();
    await db.createUser({ id: userId, displayName: name, email: name + "@example.test", passwordHash: null });
    await db.createSession(tokenHash, userId, new Date(Date.now() + 120_000), "password");
    return { userId, tokenHash };
  }
  const owner = await signIn("Robin"), author = await signIn("Sam");
  const agent = { userId: author.userId, actorId: "agent:" + author.userId + ":run", actorName: "Assistant",
    mayComment: false, current: async () => true };
  await db.createModel({ id: projectId, ownerId: owner.userId, name: "Library" });
  await db.share({ modelId: projectId, userId: author.userId, invitedBy: owner.userId, role: "edit" });
  await store.create(projectId, "blank");
  const host = await store.host(projectId);
  const book = (await store.mergesFor(projectId))!;
  const policy = async (enabled: boolean) => {
    const result = await host.main.sequencer.submit({ idempotencyKey: randomUUID(), baseRevision: (await store.head(projectId)).revision,
      actor: { id: owner.userId, kind: "human", name: "Robin" },
      command: { type: "set_branch_review_rules", autoSubmitBranches: enabled ? patterns : [], expected: enabled ? [] : patterns } });
    expect(result).toMatchObject({ status: "committed" });
  };
  const pull = async (request: PullRequestAction, login = owner) => {
    const result = await book.handle(login, mergeRequest.parse({ projectId, request }).request);
    if (!("pull" in result) || !result.pull) throw new Error("Missing pull request");
    return result.pull;
  };
  const edit = async (branchId: string, kind: "agent" | "human" = "human", editorId = author.userId) => {
    const { sequencer } = (await host.open(branchModelId(projectId, branchId)))!;
    const baseRevision = (await sequencer.head()).revision;
    const result = await sequencer.submit({ idempotencyKey: randomUUID(), baseRevision,
      actor: kind === "human" ? { id: editorId, name: "Sam", kind } : { id: agent.actorId, name: "Assistant", kind },
      command: { type: "create_level", name: "Study " + baseRevision, levelId: "test-floor-" + baseRevision, elevationMm: 4000 * (baseRevision + 1) } });
    expect(result).toMatchObject({ status: "committed" });
  };
  const branch = async (name: string) => {
    const { branchId } = await host.registry.create({ baseModelId: projectId, baseRevision: 1, name, createdBy: author.userId });
    await edit(branchId);
    return branchId;
  };
  const create = (branchId: string, draft = false, targetId?: string) => pull({ action: "pullCreate", branchId, targetId, draft,
    title: "Levels", body: "Check heights", branchHead: 2, mainHead: 1, reviewerIds: [owner.userId] }, author);
  return { db, host, owner, author, agent, signIn, book, policy, store, pull, edit, branch, create, dir,
    waitDuringChecks: (fn: () => Promise<void>) => { pause = fn; },
    cleanup: async () => { await store.flush(); await db.close(); await rm(dir, { recursive: true, force: true }); } };
}

test("a saved source updates one open review, retaining its discussion but never its approval", async () => {
  const f = await setup();
  try {
    await f.policy(true);
    const branchId = await f.branch("work/levels");
    const { id, version } = await f.create(branchId);
    const comment = await f.pull({ action: "pullComment", id, version, body: "Check roof",
      anchor: { kind: "element", revision: 2, id: "test-floor-1" } });
    const approved = await f.pull({ action: "pullReview", id, version: comment.version, decision: "approved" });
    expect(approved.canMerge).toBe(false); // Only the author may land it.
    expect(approved.reviewers[0]?.state).toBe("approved");
    await f.edit(branchId);
    await f.store.flush();
    const reopened = new ModelStore(f.dir, undefined, undefined, f.db);
    try {
      const reviews = (await reopened.mergesFor(projectId))!;
      const result = await reviews.handle(f.owner, { action: "pullGet", id, live: true });
      if (!("pull" in result) || !result.pull) throw new Error("Missing pull request");
      const current = result.pull;
      expect(current).toMatchObject({ id, number: approved.number, author: approved.author, status: "open",
        branchHead: 3, mainHead: 1, version: approved.version + 1, checks: { revision: 3, complete: true },
        canReview: true, threads: approved.threads, reviewers: [{ id: f.owner.userId, state: "pending" }] });
      expect(current.proposalId).not.toBe(approved.proposalId);
      expect(current.events.map(e => e.kind)).toEqual(["opened", "commented", "approved", "refreshed"]);
      expect(current.submitted).toBeUndefined();
      expect(await reviews.waitingForAgent(f.agent)).toMatchObject([{ id, branchHead: 3, checks: { revision: 3 } }]);
      await expect(reviews.handle(f.owner, { action: "pullReview", id, version: approved.version, decision: "approved" }))
        .rejects.toMatchObject({ status: 409 });
      await expect(reviews.planMergeForAgent(f.agent, branchId)).rejects.toMatchObject({ status: 403 });
      expect((await reopened.head(projectId)).revision).toBe(1);
    } finally { await reopened.flush(); }
  } finally { await f.cleanup(); }
}, 60_000);

test("an assistant proposal follows the source and keeps its sibling destination and stable discussion ID", async () => {
  const f = await setup();
  try {
    await f.policy(true);
    const target = await f.host.registry.create({ baseModelId: projectId, baseRevision: 1, name: "Study", createdBy: f.author.userId });
    const source = await f.branch("work/roof");
    const plan = await f.book.planForAgent(f.agent, source, target.branchId);
    const { id } = await f.book.proposeForAgent(f.agent, plan.pin, "Review roof");
    await f.edit(source);
    await f.book.settleUpdates();
    const latest = await f.pull({ action: "pullGet", id });
    expect(latest).toMatchObject({ id, targetId: target.branchId, mainHead: 1, branchHead: 3,
      canReview: true, body: "Review roof", checks: { revision: 3 } });
    expect(latest.events[0]?.agent?.id).toBe(f.agent.actorId);
    expect(await f.book.submittedHeadForAgent(f.agent, source)).toBe(3);
    expect((await f.store.headFor(projectId, target.modelId))?.revision).toBe(1);
    expect((await f.store.head(projectId)).revision).toBe(1);
  } finally { await f.cleanup(); }
}, 60_000);

test("an unmatched branch, a draft, a closed review and a private copy stay on their submitted revisions", async () => {
  const f = await setup();
  try {
    await f.policy(true);
    const privateCopy = await f.host.registry.createCopy({ baseModelId: projectId, editScope: "named", lineage: {
      name: "work/private", role: "private_option", state: "open", returnPolicy: "merge", parent: { lineageId: "main", revision: 1 },
      createdBy: { provider: "host", kind: "person", subject: f.author.userId }, createdAt: new Date().toISOString() } });
    await f.edit(privateCopy.lineage.id);
    const restricted = await f.pull({ action: "pullCreate", branchId: privateCopy.lineage.id, draft: false,
      title: "Private", body: "", branchHead: 2, mainHead: 1, reviewerIds: [] }, f.author);
    const manual = await f.create(await f.branch("other/levels"));
    const draft = await f.create(await f.branch("work/draft"), true);
    const open = await f.create(await f.branch("work/closed"));
    const closed = await f.pull({ action: "pullTransition", id: open.id, version: open.version, event: "close" }, f.author);
    const checked = f.book.checkWork.checked;
    for (const pr of [manual, draft, closed, restricted]) {
      await f.edit(pr.branchId);
      await f.book.settleUpdates();
      expect(await f.pull({ action: "pullGet", id: pr.id }, f.author)).toMatchObject({ branchHead: 2, version: pr.version });
    }
    expect(f.book.checkWork.checked).toBe(checked);
  } finally { await f.cleanup(); }
}, 60_000);

test.each(["author", "policy"])("losing %s access during checks stops the automatic update", async (revoked) => {
  const f = await setup();
  const hold = Promise.withResolvers<void>();
  try {
    await f.policy(true);
    const branchId = await f.branch("work/heights");
    const { id, version } = await f.create(branchId);
    const checking = Promise.withResolvers<void>();
    f.waitDuringChecks(() => { checking.resolve(); return hold.promise; });
    await f.edit(branchId);
    await checking.promise;
    if (revoked === "author") await f.db.unshare(projectId, f.author.userId, f.owner.userId);
    else await f.policy(false);
    hold.resolve();
    await f.book.settleUpdates();
    expect(await f.pull({ action: "pullGet", id })).toMatchObject({ branchHead: 2, version, canReview: false, outdated: true });
  } finally { hold.resolve(); await f.cleanup(); }
}, 60_000);

test("a burst of edits while checks run follows only the latest revision and keeps concurrent comments", async () => {
  const f = await setup();
  const hold = Promise.withResolvers<void>();
  try {
    await f.policy(true);
    const branchId = await f.branch("work/steps");
    const { id, version } = await f.create(branchId);
    const checking = Promise.withResolvers<void>();
    f.waitDuringChecks(() => { checking.resolve(); return hold.promise; });
    await f.edit(branchId);
    await checking.promise;
    expect(await f.book.submittedHeadForAgent(f.agent, branchId)).toBe(2);
    const comment = await f.pull({ action: "pullComment", id, version, body: "Keep this comment" });
    await f.edit(branchId);
    await f.edit(branchId);
    hold.resolve();
    await f.book.settleUpdates();
    const updated = await f.pull({ action: "pullGet", id });
    expect(updated).toMatchObject({ branchHead: 5, mainHead: 1, version: comment.version + 1,
      threads: comment.threads, checks: { revision: 5 }, canReview: true });
    expect(updated.events.map(e => e.kind)).toEqual(["opened", "commented", "refreshed"]);
    expect(await f.book.submittedHeadForAgent(f.agent, branchId)).toBe(5);
  } finally { hold.resolve(); await f.cleanup(); }
}, 60_000);

test("agent saves leave the refresh decision to MCP, including explicit requests for confirmation", async () => {
  const f = await setup();
  try {
    await f.policy(true);
    const source = await f.branch("work/agent");
    const { id, version } = await f.create(source);
    const checked = f.book.checkWork.checked;
    await f.edit(source, "agent");
    await f.book.settleUpdates();
    expect(f.book.checkWork.checked).toBe(checked);
    expect(await f.book.submittedHeadForAgent(f.agent, source)).toBe(2);
    expect(await f.pull({ action: "pullGet", id })).toMatchObject({ version, branchHead: 2, outdated: true });
  } finally { await f.cleanup(); }
}, 60_000);

test("a later agent save cannot ride a pending editor refresh past the confirmation gate", async () => {
  const f = await setup();
  const hold = Promise.withResolvers<void>();
  try {
    await f.policy(true);
    const source = await f.branch("Work/mixed");
    const { id, version } = await f.create(source);
    const checking = Promise.withResolvers<void>();
    f.waitDuringChecks(() => { checking.resolve(); return hold.promise; });
    await f.edit(source);
    await checking.promise;
    await f.edit(source, "agent");
    hold.resolve();
    await f.book.settleUpdates();
    expect(await f.book.submittedHeadForAgent(f.agent, source)).toBe(2);
    expect(await f.pull({ action: "pullGet", id })).toMatchObject({ version, branchHead: 2, outdated: true });
  } finally { hold.resolve(); await f.cleanup(); }
}, 60_000);

test("another editor cannot refresh a review, but the owner can", async () => {
  const f = await setup();
  try {
    await f.policy(true);
    const editor = await f.signIn("Alex");
    await f.db.share({ modelId: projectId, userId: editor.userId, invitedBy: f.owner.userId, role: "edit" });
    const source = await f.branch("work/shared");
    const { id, version } = await f.create(source);
    await f.edit(source, "human", editor.userId);
    await f.book.settleUpdates();
    expect(await f.pull({ action: "pullGet", id })).toMatchObject({ version, branchHead: 2, outdated: true });
    await f.edit(source, "human", f.owner.userId);
    await f.book.settleUpdates();
    expect(await f.pull({ action: "pullGet", id })).toMatchObject({ branchHead: 4, version: version + 1 });
  } finally { await f.cleanup(); }
}, 60_000);
