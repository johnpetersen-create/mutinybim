/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { applyModelChange, pullRuleFor, type Command } from "@permitzip/bim-kernel";
import { SyncClient, type PullRequestAction, type PullRequestResult, type PullRequestView } from "@permitzip/bim-sync";
import { openDb } from "../src/db";
import { mergeLogin, mergeRequest, type AgentMergeLogin } from "../src/hosted-merges";
import { ModelStore } from "../src/models";

async function makeFixture(prefix: string) {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  const db = openDb(path.join(dir, "records.sqlite"));
  const projectId = "m-sib-" + randomUUID().slice(0, 12);
  let store = new ModelStore(dir, undefined, undefined, db);
  const closers: (() => void)[] = [];
  async function signIn(displayName: string) {
    const userId = randomUUID();
    const tokenHash = randomUUID();
    await db.createUser({ id: userId, displayName, email: `${displayName.toLowerCase()}-${userId.slice(0, 6)}@example.test`, passwordHash: null });
    await db.createSession(tokenHash, userId, new Date(Date.now() + 120_000), "password");
    return { userId, tokenHash, displayName };
  }
  const owner = await signIn("Robin");
  const editor = await signIn("Casey");
  const reviewer = await signIn("Morgan");
  const stranger = await signIn("Taylor");
  await db.createModel({ id: projectId, ownerId: owner.userId, name: "Civic Hall" });
  await store.create(projectId, "blank");
  await db.share({ modelId: projectId, userId: editor.userId, invitedBy: owner.userId, role: "edit" });
  await db.share({ modelId: projectId, userId: reviewer.userId, invitedBy: owner.userId, role: "edit" });

  const host = () => store.host(projectId);
  const book = async () => (await store.mergesFor(projectId))!;
  const head = async (modelId: string) => (await (await host()).open(modelId))!.sequencer.head();
  const edit = async (modelId: string, command: Command, who = owner) => {
    const served = (await (await host()).open(modelId))!;
    const outcome = await served.sequencer.submit({
      idempotencyKey: randomUUID(),
      actor: { id: who.userId, kind: "human", name: who.displayName },
      baseRevision: (await served.sequencer.head()).revision,
      command,
    });
    expect(outcome.status).toBe("committed");
    return (await served.sequencer.head()).revision;
  };
  const send = async (request: PullRequestAction, login = owner): Promise<PullRequestResult> => {
    const parsed = mergeRequest.parse({ projectId, request });
    const result = await (await book()).handle(login, parsed.request);
    if (!("pulls" in result)) throw new Error("Unexpected action result");
    return result;
  };
  const mutate = async (request: PullRequestAction, login = owner): Promise<PullRequestView> => {
    const { pull } = await send(request, login);
    if (!pull) throw new Error("Missing updated pull request");
    return pull;
  };
  const land = async (pull: PullRequestView, login = owner, override?: Partial<Pick<PullRequestView, "targetId" | "branchHead" | "mainHead" | "version">>) => {
    const req = mergeRequest.parse({
      projectId,
      request: {
        action: "landReview",
        id: pull.id,
        proposalId: pull.proposalId,
        branchId: pull.branchId,
        targetId: override?.targetId !== undefined ? override.targetId : pull.targetId,
        version: override?.version ?? pull.version,
        branchHead: override?.branchHead ?? pull.branchHead,
        mainHead: override?.mainHead ?? pull.mainHead,
      },
    });
    return (await book()).handle(login, req.request);
  };
  const session = async (modelId: string, login = owner) => {
    const served = (await (await host()).open(modelId))!;
    const pending: Promise<void>[] = [];
    const conn = { id: randomUUID(), send: (data: string) => client.receive(data) };
    const client: SyncClient = new SyncClient({
      send: data => { pending.push(mergeLogin.run(login, () => served.hub.handle(conn, data))); },
      close: () => served.hub.leave(conn),
    }, { id: login.userId, kind: "human", name: login.displayName }, {}, 60_000, { clientSessionId: conn.id, meter: null, modelId });
    served.hub.join(conn, { actorId: login.userId, actorKind: "human", canWrite: true });
    closers.push(() => client.dispose());
    client.opened();
    await Promise.all(pending);
    return client;
  };
  const restart = async () => {
    for (const close of closers.splice(0)) close();
    await store.flush();
    store = new ModelStore(dir, undefined, undefined, db);
  };
  const cleanup = async () => {
    for (const close of closers.splice(0)) close();
    await store.flush();
    await db.close();
    await rm(dir, { recursive: true, force: true });
  };

  return { dir, db, projectId, owner, editor, reviewer, stranger, host, book, head, edit, send, mutate, land, session, restart, cleanup, store: () => store };
}

test("sibling pull request merges distinct source and destination edits, enforces destination rules, preserves Main, and survives restart", async () => {
  const f = await makeFixture("sibling-pr-distinct-");
  try {
    const h = await f.host();
    const base = { baseModelId: f.projectId, baseRevision: 0, createdBy: f.owner.userId };
    const dest = await h.registry.create({ ...base, name: "Coordination" });
    const src = await h.registry.create({ ...base, name: "HVAC Routing" });
    const childOfSrc = await h.registry.createChild({ parent: src, baseRevision: 0, createdBy: f.owner.userId, name: "HVAC Detail" });
    const closedSibling = await h.registry.create({ ...base, name: "Retired Option" });
    await h.registry.close(closedSibling.modelId);

    // Distinct edits on source and destination while Main stays at Rev 0.
    await f.edit(dest.modelId, { type: "create_level", levelId: "coord-mech", name: "Mechanical Penthouse", elevationMm: 9000 });
    await f.edit(src.modelId, { type: "create_level", levelId: "hvac-mezz", name: "HVAC Mezzanine", elevationMm: 4500 }, f.editor);

    // Protect the destination branch: require reviewer approval, checks, and resolved threads; block direct edits.
    const defaults = pullRuleFor(undefined, null);
    const destRule = { ...defaults, blockDirectEdits: true, requireChecks: true, requireResolved: true, minimumApprovals: 1, reviewerIds: [f.reviewer.userId] };
    await f.send({ action: "pullRules", rules: { version: 0, defaults, branches: { [dest.branchId]: destRule } } });

    // Non-sibling / invalid destinations are refused.
    const baseCreate = { action: "pullCreate" as const, branchId: src.branchId, title: "Bring HVAC mezzanine to Coordination", body: "Ready for coordination review", draft: false, reviewerIds: [], branchHead: 1, mainHead: 1 };
    await expect(f.send({ ...baseCreate, targetId: src.branchId }, f.editor)).rejects.toMatchObject({ status: 404 });
    await expect(f.send({ ...baseCreate, targetId: childOfSrc.branchId, mainHead: 0 }, f.editor)).rejects.toMatchObject({ status: 404 });
    await expect(f.send({ ...baseCreate, targetId: closedSibling.branchId, mainHead: 0 }, f.editor)).rejects.toMatchObject({ status: 404 });
    await expect(f.send({ ...baseCreate, targetId: dest.branchId }, f.stranger)).rejects.toMatchObject({ status: 404 });
    // Stale head on destination is refused.
    await expect(f.send({ ...baseCreate, targetId: dest.branchId, mainHead: 0 }, f.editor)).rejects.toMatchObject({ status: 409 });

    // Socket merge_preview with explicit sibling targetId returns exact comparison against destination.
    const srcClient = await f.session(src.modelId, f.editor);
    const previewReply = await srcClient.mergeRequest({ type: "merge_preview", targetId: dest.branchId });
    expect(previewReply).toMatchObject({
      type: "merge_preview_result",
      preview: {
        targetId: dest.branchId,
        branchId: src.branchId,
        branchHead: 1,
        mainHead: 1,
        conflicts: [],
      },
    });
    expect(previewReply.type === "merge_preview_result" && previewReply.preview.parts.flatMap(p => p.elementIds)).toEqual(["hvac-mezz"]);

    // Open the sibling pull request as editor.
    let pull = await f.mutate({ ...baseCreate, targetId: dest.branchId }, f.editor);
    expect(pull).toMatchObject({
      status: "open",
      branchId: src.branchId,
      branchName: "HVAC Routing",
      targetId: dest.branchId,
      targetName: "Coordination",
      branchHead: 1,
      mainHead: 1,
      elementIds: ["hvac-mezz"],
      checks: { revision: 1, complete: true },
      canMerge: false,
    });

    // Live comparison shows destination's edits in `before` and source's edits in `after`.
    const liveCompare = await f.send({ action: "pullGet", id: pull.id, live: true, compare: { branchHead: 1, mainHead: 1, changesOnly: true } }, f.reviewer);
    expect(liveCompare.comparison?.before.elements["coord-mech"]).toBeDefined();
    expect(liveCompare.comparison?.before.elements["hvac-mezz"]).toBeUndefined();
    const reconstructedAfter = applyModelChange(liveCompare.comparison!.before, liveCompare.comparison!.change!);
    expect(reconstructedAfter.elements["hvac-mezz"]).toBeDefined();
    expect(reconstructedAfter.elements["coord-mech"]).toBeUndefined();

    // Discussion thread blocks landing while unresolved (destination rule: requireResolved).
    pull = await f.mutate({ action: "pullComment", id: pull.id, version: pull.version, body: "Confirm elevation clearance." }, f.reviewer);
    const threadId = pull.threads[0]!.id;
    pull = await f.mutate({ action: "pullReview", id: pull.id, version: pull.version, decision: "approved" }, f.owner);
    pull = await f.mutate({ action: "pullReview", id: pull.id, version: pull.version, decision: "approved" }, f.reviewer);
    expect(pull.canMerge).toBe(false);
    await expect(f.land(pull, f.editor)).rejects.toMatchObject({ status: 409 });

    // Resolve thread -> ready to merge, but mismatched targetId pin (e.g., Main null) is still refused.
    pull = await f.mutate({ action: "pullResolve", id: pull.id, version: pull.version, threadId, resolved: true }, f.editor);
    expect(pull.canMerge).toBe(true);
    await expect(f.land(pull, f.editor, { targetId: null })).rejects.toMatchObject({ status: 409 });

    // Persist and restart BEFORE landing -> pinned sibling PR survives restart and lands onto Coordination only!
    await f.restart();
    const reopened = (await f.send({ action: "pullGet", id: pull.id }, f.editor)).pull!;
    expect(reopened).toMatchObject({
      status: "open",
      targetId: dest.branchId,
      targetName: "Coordination",
      branchHead: 1,
      mainHead: 1,
      canMerge: true,
    });
    expect(await f.land(reopened, f.editor)).toMatchObject({ allLanded: true });

    // Destination has BOTH distinct edits; Main is 100% untouched at Rev 0!
    const destHead = await f.head(dest.modelId);
    expect(destHead.revision).toBe(2);
    expect(destHead.elements["coord-mech"]).toBeDefined();
    expect(destHead.elements["hvac-mezz"]).toBeDefined();
    const mainHead = await f.head(f.projectId);
    expect(mainHead.revision).toBe(0);
    expect(mainHead.elements["coord-mech"]).toBeUndefined();
    expect(mainHead.elements["hvac-mezz"]).toBeUndefined();

    // Destination commit log records the merge from source with sourceFork.
    const destStore = (await (await f.host()).open(dest.modelId))!.store;
    const destLog = await destStore.changesSince(1);
    expect(destLog[0]?.command).toMatchObject({
      type: "merge_branch_part",
      branchModelId: src.modelId,
      sourceRevision: 1,
      sourceFork: { baseRevision: 0 },
    });

    // Restart AFTER landing -> merged history and archived comparison still show Coordination and leave Main untouched.
    await f.restart();
    const archived = await f.send({ action: "pullGet", id: pull.id, live: true, compare: { branchHead: 1, mainHead: 1 } }, f.owner);
    expect(archived.pull).toMatchObject({
      status: "merged",
      targetId: dest.branchId,
      targetName: "Coordination",
      branchHead: 1,
      mainHead: 1,
    });
    expect(archived.pull?.events).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "merged", mainHead: 2, body: expect.stringContaining("Coordination") }),
    ]));
    expect(archived.comparison?.before.elements["coord-mech"]).toBeDefined();
    expect(archived.comparison?.after?.elements["hvac-mezz"]).toBeDefined();
    expect((await f.head(f.projectId)).revision).toBe(0);
  } finally {
    await f.cleanup();
  }
}, 90_000);

test("sibling pull request handles conflicts, prior #1339 merge history, stale approvals, destination closure, and nested siblings", async () => {
  const f = await makeFixture("sibling-pr-conflicts-history-");
  try {
    const h = await f.host();
    // Create a shared parent branch P with a level, then two nested siblings S and T under P.
    const parent = await h.registry.create({ baseModelId: f.projectId, baseRevision: 0, createdBy: f.owner.userId, name: "Level 2 Study" });
    await f.edit(parent.modelId, { type: "create_level", levelId: "shared-lvl", name: "Shared Level", elevationMm: 4000 });
    const src = await h.registry.createChild({ parent, baseRevision: 1, createdBy: f.owner.userId, name: "Arch Option" });
    const dest = await h.registry.createChild({ parent, baseRevision: 1, createdBy: f.owner.userId, name: "MEP Coordination" });

    // Prior #1339 merge history: src creates `early-lvl`, merges into dest via ordinary unprotected branch_merge_into.
    await f.edit(src.modelId, { type: "create_level", levelId: "early-lvl", name: "Early Level", elevationMm: 2000 });
    const srcClient = await f.session(src.modelId, f.owner);
    const priorMerge = await srcClient.request({ type: "branch_merge_into", source: src.branchId, target: dest.branchId });
    expect(priorMerge).toMatchObject({ type: "branch_merge_into_result", status: "merged" });

    // After the prior merge: dest refines `early-lvl` AND edits `shared-lvl`; src adds `new-lvl` AND edits `shared-lvl` (conflict!).
    await f.edit(dest.modelId, { type: "update_level", levelId: "early-lvl", name: "Early Level (MEP verified)" });
    await f.edit(dest.modelId, { type: "update_level", levelId: "shared-lvl", name: "Shared Level (MEP)" });
    await f.edit(src.modelId, { type: "create_level", levelId: "new-lvl", name: "New Level", elevationMm: 6000 });
    await f.edit(src.modelId, { type: "update_level", levelId: "shared-lvl", name: "Shared Level (Arch)" });

    // Explicitly targeting Main on a nested branch whose parent is open is refused.
    await expect(f.send({
      action: "pullCreate", branchId: src.branchId, targetId: null, title: "Skip parent", body: "",
      draft: false, reviewerIds: [], branchHead: (await f.head(src.modelId)).revision, mainHead: 0,
    })).rejects.toMatchObject({ status: 404 });

    // Open sibling PR from src -> dest: prior merge history means `early-lvl` is NOT re-proposed or reverted; `shared-lvl` conflicts naming both siblings (never Main).
    let pull = await f.mutate({
      action: "pullCreate", branchId: src.branchId, targetId: dest.branchId, title: "Sync Arch Option to MEP", body: "",
      draft: false, reviewerIds: [],
      branchHead: (await f.head(src.modelId)).revision,
      mainHead: (await f.head(dest.modelId)).revision,
    });
    expect(pull.targetId).toBe(dest.branchId);
    expect(pull.targetName).toBe("MEP Coordination");
    expect(pull.elementIds).not.toContain("early-lvl");
    expect(pull.elementIds).toContain("new-lvl");
    expect(pull.conflicts).toEqual([
      expect.objectContaining({
        elementId: "shared-lvl",
        kind: "both_modified",
        words: expect.stringContaining("MEP Coordination"),
      }),
    ]);
    expect(pull.conflicts?.[0]?.words).not.toContain("Main");
    expect(pull.canMerge).toBe(false);

    // Resolve the conflict on source, refresh, and approve.
    await f.edit(src.modelId, { type: "update_level", levelId: "shared-lvl", name: "Shared Level (MEP)" });
    pull = await f.mutate({ action: "pullTransition", id: pull.id, version: pull.version, event: "refresh" });
    expect(pull.conflicts ?? []).toEqual([]);
    expect(pull.elementIds).toEqual(["new-lvl"]);
    pull = await f.mutate({ action: "pullReview", id: pull.id, version: pull.version, decision: "approved" });
    expect(pull.canMerge).toBe(true);

    // Stale approval: destination advances after approval -> PR becomes outdated and refuses to land!
    await f.edit(dest.modelId, { type: "create_level", levelId: "dest-extra", name: "MEP Extra", elevationMm: 7500 });
    const staleView = (await f.send({ action: "pullGet", id: pull.id })).pull!;
    expect(staleView).toMatchObject({ outdated: true, canMerge: false, canReview: false, targetId: dest.branchId });
    await expect(f.land(pull)).rejects.toMatchObject({ status: 409 });
    expect(await srcClient.mergeRequest({ type: "merge_apply", proposalId: pull.proposalId })).toMatchObject({ type: "merge_refused" });

    // Refreshing against the moved sibling invalidates the stale approval so owner must re-approve.
    pull = await f.mutate({ action: "pullTransition", id: staleView.id, version: staleView.version, event: "refresh" });
    expect(pull.reviewers).toContainEqual(expect.objectContaining({ id: f.owner.userId, state: "pending" }));
    expect(pull.canMerge).toBe(false);

    // Re-approve and land via socket merge_apply: lands on MEP Coordination, preserves `early-lvl` MEP edit and `dest-extra`, leaves Parent & Main untouched!
    pull = await f.mutate({ action: "pullReview", id: pull.id, version: pull.version, decision: "approved" });
    expect(await srcClient.mergeRequest({ type: "merge_apply", proposalId: pull.proposalId })).toMatchObject({ type: "merge_apply_result", allLanded: true });

    const destAfter = await f.head(dest.modelId);
    expect(destAfter.elements["early-lvl"]).toMatchObject({ name: "Early Level (MEP verified)" });
    expect(destAfter.elements["shared-lvl"]).toMatchObject({ name: "Shared Level (MEP)" });
    expect(destAfter.elements["new-lvl"]).toBeDefined();
    expect(destAfter.elements["dest-extra"]).toBeDefined();
    expect((await f.head(parent.modelId)).revision).toBe(1);
    expect((await f.head(f.projectId)).revision).toBe(0);

    // Closing a pinned sibling destination fails closed — NEVER falls back to parent or Main.
    const src2 = await h.registry.createChild({ parent, baseRevision: 1, createdBy: f.owner.userId, name: "Lighting Option" });
    const dest2 = await h.registry.createChild({ parent, baseRevision: 1, createdBy: f.owner.userId, name: "Ceiling Coord" });
    await f.edit(src2.modelId, { type: "create_level", levelId: "clg-1", name: "Ceiling 1", elevationMm: 3200 });
    let pinnedPull = await f.mutate({
      action: "pullCreate", branchId: src2.branchId, targetId: dest2.branchId, title: "Lighting to Ceiling", body: "",
      draft: false, reviewerIds: [], branchHead: 2, mainHead: 1,
    });
    pinnedPull = await f.mutate({ action: "pullReview", id: pinnedPull.id, version: pinnedPull.version, decision: "approved" });
    expect(pinnedPull.canMerge).toBe(true);
    await h.registry.close(dest2.modelId);
    const afterClose = (await f.send({ action: "pullGet", id: pinnedPull.id })).pull!;
    expect(afterClose).toMatchObject({ status: "closed", targetId: dest2.branchId, targetName: "Ceiling Coord", canMerge: false, canReview: false });
    await expect(f.land(pinnedPull)).rejects.toMatchObject({ status: 404 });
    await expect(f.send({ action: "pullTransition", id: pinnedPull.id, version: pinnedPull.version, event: "refresh" })).rejects.toMatchObject({ status: 403 });
    expect((await f.head(parent.modelId)).revision).toBe(1);
    expect((await f.head(f.projectId)).revision).toBe(0);
  } finally {
    await f.cleanup();
  }
}, 90_000);

test("sibling pull request enforces current grants, private copy sharing, revocation, and agent plan/propose/approve flow", async () => {
  const f = await makeFixture("sibling-pr-access-agent-");
  try {
    const h = await f.host();
    const base = { baseModelId: f.projectId, baseRevision: 0, createdBy: f.owner.userId };
    const src = await h.registry.create({ ...base, name: "Envelope" });
    const privateDest = await h.registry.createCopy({
      baseModelId: f.projectId,
      editScope: "named",
      lineage: {
        name: "Owner Private Dest",
        parent: { lineageId: "main", revision: 0 },
        role: "private_option",
        state: "open",
        returnPolicy: "merge",
        createdBy: { provider: "host", kind: "person", subject: f.owner.userId },
        createdAt: new Date().toISOString(),
      },
    });
    const publicDest = await h.registry.create({ ...base, name: "Shared Coordination" });
    await f.edit(src.modelId, { type: "create_level", levelId: "facade", name: "Facade", elevationMm: 3500 }, f.editor);

    // Editor cannot target owner's unshared private sibling.
    await expect(f.send({
      action: "pullCreate", branchId: src.branchId, targetId: privateDest.lineage.id, title: "Secret", body: "",
      draft: false, reviewerIds: [], branchHead: 1, mainHead: 0,
    }, f.editor)).rejects.toMatchObject({ status: 404 });

    // Owner cannot assign unshared reviewer to a PR targeting privateDest.
    await expect(f.send({
      action: "pullCreate", branchId: src.branchId, targetId: privateDest.lineage.id, title: "Private PR", body: "",
      draft: false, reviewerIds: [f.reviewer.userId], branchHead: 1, mainHead: 0,
    }, f.owner)).rejects.toMatchObject({ status: 400 });

    // Share privateDest with editor (edit) -> editor opens PR targeting privateDest -> owner revokes share mid-review -> fails closed!
    expect(await f.store().changeCopyShare(f.projectId, { copyId: privateDest.lineage.id, creatorId: f.owner.userId, userId: f.editor.userId, capability: "edit" })).toBe(true);
    let privPull = await f.mutate({
      action: "pullCreate", branchId: src.branchId, targetId: privateDest.lineage.id, title: "Envelope to Private", body: "",
      draft: false, reviewerIds: [], branchHead: 1, mainHead: 0,
    }, f.editor);
    privPull = await f.mutate({ action: "pullReview", id: privPull.id, version: privPull.version, decision: "approved" }, f.owner);
    expect(privPull.canMerge).toBe(false); // owner is not author; check editor sees canMerge: true
    expect((await f.send({ action: "pullGet", id: privPull.id }, f.editor)).pull?.canMerge).toBe(true);

    // Revoke privateDest share from editor -> editor loses access and landing fails closed!
    expect(await f.store().changeCopyShare(f.projectId, { copyId: privateDest.lineage.id, creatorId: f.owner.userId, userId: f.editor.userId, capability: null })).toBe(true);
    await expect(f.send({ action: "pullGet", id: privPull.id }, f.editor)).rejects.toMatchObject({ status: 404 });
    await expect(f.land(privPull, f.editor)).rejects.toMatchObject({ status: 404 });
    expect((await f.send({ action: "pullGet", id: privPull.id }, f.owner)).pull?.blockers).toContain("The author no longer has edit access.");

    // Agent flow: planForAgent / proposeForAgent / planMergeForAgent / approveAndMergeForAgent with sibling destination!
    const src2 = await h.registry.create({ ...base, name: "Interiors" });
    await f.edit(src2.modelId, { type: "create_level", levelId: "interior-1", name: "Interior Level", elevationMm: 3100 }, f.owner);
    const ownerAgent: AgentMergeLogin = { userId: f.owner.userId, actorId: `agent:${f.owner.userId}:run`, actorName: "Assistant", mayComment: false, current: async () => true };
    const plan = await (await f.book()).planForAgent(ownerAgent, src2.branchId, publicDest.branchId);
    expect(plan).toMatchObject({ targetName: "Shared Coordination", pin: { targetId: publicDest.branchId, branchHead: 1, mainHead: 0 } });
    const proposed = await (await f.book()).proposeForAgent(ownerAgent, plan.pin, "Send interiors to Shared Coordination");
    expect(proposed.refreshed).toBe(false);

    // Approve and land via agent merge flow -> lands on Shared Coordination, Main untouched!
    const mergePlan = await (await f.book()).planMergeForAgent(ownerAgent, src2.branchId, proposed.id);
    expect(mergePlan).toMatchObject({ targetName: "Shared Coordination", pin: { targetId: publicDest.branchId, branchHead: 1, mainHead: 0 } });
    const outcome = await (await f.book()).approveAndMergeForAgent(ownerAgent, mergePlan.pin, "Approved for Shared Coordination");
    expect(outcome).toMatchObject({
      targetId: publicDest.branchId,
      targetName: "Shared Coordination",
      targetRevision: 1,
      allLanded: true,
    });
    expect((await f.head(publicDest.modelId)).elements["interior-1"]).toBeDefined();
    expect((await f.head(f.projectId)).revision).toBe(0);

    // Revoking project access mid-review fails closed for project-shared editor too.
    const src3 = await h.registry.create({ ...base, name: "Plumbing" });
    await f.edit(src3.modelId, { type: "create_level", levelId: "plumb-1", name: "Plumbing Mezz", elevationMm: 2800 }, f.editor);
    let p3 = await f.mutate({
      action: "pullCreate", branchId: src3.branchId, targetId: publicDest.branchId, title: "Plumbing to Coord", body: "",
      draft: false, reviewerIds: [f.reviewer.userId], branchHead: 1, mainHead: 1,
    }, f.editor);
    p3 = await f.mutate({ action: "pullReview", id: p3.id, version: p3.version, decision: "approved" }, f.owner);
    p3 = await f.mutate({ action: "pullReview", id: p3.id, version: p3.version, decision: "approved" }, f.reviewer);
    await f.db.unshare(f.projectId, f.reviewer.userId, f.owner.userId);
    expect((await f.send({ action: "pullGet", id: p3.id }, f.editor)).pull?.canMerge).toBe(false);
    await expect(f.land(p3, f.editor)).rejects.toMatchObject({ status: 409 });
    expect((await f.head(f.projectId)).revision).toBe(0);
  } finally {
    await f.cleanup();
  }
}, 90_000);
