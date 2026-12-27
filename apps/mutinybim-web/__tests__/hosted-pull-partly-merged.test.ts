/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { asElementId, type Command } from "@permitzip/bim-kernel";
import type { PullRequestAction, PullRequestView } from "@permitzip/bim-sync";
import { openDb } from "../src/db";
import { mergeRequest, type AgentMergeLogin, type MergeRecords } from "../src/hosted-merges";
import { ModelStore } from "../src/models";

/**
 * Someone saves to Main between two approved parts, so one part merges and the
 * others wait. Before: the assistant that fixed what was left was told "Choose
 * an open pull request.", though its person could submit it in the editor.
 */
test("an assistant submits what is left of a partly merged pull request, and nothing already merged comes back", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "hosted-partly-merged-"));
  const db = openDb(path.join(dir, "records.sqlite"));
  const projectId = "m-partly-merged";
  const store = new ModelStore(dir, undefined, undefined, db);
  const signIn = async (displayName: string) => {
    const userId = randomUUID(), tokenHash = randomUUID();
    await db.createUser({ id: userId, displayName, email: displayName + "@example.test", passwordHash: null });
    await db.createSession(tokenHash, userId, new Date(Date.now() + 120_000), "password");
    return { userId, tokenHash };
  };
  try {
    const owner = await signIn("Robin");
    const editor = await signIn("Casey");
    await db.createModel({ id: projectId, ownerId: owner.userId, name: "Sample Hall" });
    await store.create(projectId, "blank");
    await db.share({ modelId: projectId, userId: editor.userId, invitedBy: owner.userId, role: "edit" });
    const host = await store.host(projectId);
    const book = (await store.mergesFor(projectId))!;
    const actor = { id: owner.userId, kind: "human" as const, name: "Robin" };
    const edit = async (modelId: string, command: Command) => {
      const { sequencer } = (await host.open(modelId))!;
      const outcome = await sequencer.submit({ idempotencyKey: randomUUID(), actor, baseRevision: (await sequencer.head()).revision, command });
      expect(outcome.status).toBe("committed");
    };
    const branch = await host.registry.create({ baseModelId: projectId, baseRevision: 0, createdBy: owner.userId, name: "Details" });
    const disciplines = ["electrical", "mechanical", "structure"];
    for (const discipline of disciplines) {
      await edit(branch.modelId, { type: "create_view", viewId: discipline, name: discipline, viewType: "detail", props: { discipline } });
    }
    const pull = async (request: PullRequestAction, login = owner): Promise<PullRequestView> => {
      const result = await book.handle(login, mergeRequest.parse({ projectId, request }).request);
      if (!("pull" in result) || !result.pull) throw new Error("Unexpected action result");
      return result.pull;
    };
    const land = (p: PullRequestView) => book.handle(owner, mergeRequest.parse({ projectId, request: { action: "landReview",
      id: p.id, version: p.version, proposalId: p.proposalId, branchId: p.branchId, targetId: p.targetId, branchHead: p.branchHead, mainHead: p.mainHead } }).request);
    const agent: AgentMergeLogin = { userId: owner.userId, actorId: "agent:" + owner.userId + ":run", actorName: "Assistant", mayComment: false, current: async () => true };
    const plan = (login = agent) => book.planForAgent(login, branch.branchId);
    const mainViews = async () => Object.keys((await store.head(projectId)).elements).filter(id => disciplines.includes(id)).sort();

    const created = await pull({ action: "pullCreate", branchId: branch.branchId, title: "Details", body: "Three details", draft: false, reviewerIds: [], branchHead: 3, mainHead: 0 });
    const approved = await pull({ action: "pullReview", id: created.id, version: created.version, decision: "approved" });
    let between: Promise<void> | undefined;
    const stop = host.main.sequencer.onCommit(() => {
      stop();
      between = edit(projectId, { type: "create_level", levelId: "roof", name: "Roof", elevationMm: 6000 });
    });
    expect(await land(approved)).toMatchObject({ allLanded: false, landed: [expect.any(String)], waiting: [{}, {}] });
    await between;
    const [first, ...others] = await mainViews();
    expect(others).toEqual([]);
    const left = disciplines.filter(id => id !== first);
    const [fixed, kept] = left as [string, string];

    // The assistant fixes one of the parts that are left. Only the author or the owner may submit it.
    await edit(branch.modelId, { type: "rename_view", viewId: fixed, name: "Fixed detail" });
    const partly = await pull({ action: "pullGet", id: created.id });
    expect(partly).toMatchObject({ status: "open", outdated: true });
    const mainBefore = await store.head(projectId);
    await expect(plan({ ...agent, userId: editor.userId, actorId: "agent:" + editor.userId + ":run" })).rejects.toMatchObject({ status: 403 });
    const planned = await plan();
    expect(planned).toMatchObject({ refreshes: created.id, conflicts: [],
      pin: { branchHead: 4, mainHead: mainBefore.revision, pull: { id: created.id, version: partly.version } } });
    expect(planned.parts.flatMap(p => p.elementIds).sort()).toEqual([...left].sort());
    await expect(book.proposeForAgent(agent, { ...planned.pin, mainHead: 0 })).rejects.toMatchObject({ status: 409 });
    await expect(book.proposeForAgent(agent, { ...planned.pin, pull: { id: created.id, version: partly.version - 1 } })).rejects.toMatchObject({ status: 409 });
    await expect(book.proposeForAgent({ ...agent, current: async () => false }, planned.pin)).rejects.toMatchObject({ status: 404 });
    expect(await book.proposeForAgent(agent, planned.pin, "Fixed the detail")).toMatchObject({ refreshed: true });

    // The discussion and what merged stay. Only the unchanged part keeps its approval, so nothing can merge yet.
    const refreshed = await pull({ action: "pullGet", id: created.id });
    expect(refreshed).toMatchObject({ status: "open", body: "Three details", branchHead: 4, mainHead: mainBefore.revision, canMerge: false,
      reviewers: [{ id: owner.userId, state: "pending" }] });
    expect(refreshed).not.toHaveProperty("outdated");
    expect(refreshed.events.map(e => e.kind)).toEqual(["opened", "approved", "landed", "refreshed"]);
    expect(refreshed.events.at(-1)).toMatchObject({ agent: { name: "Assistant" }, body: expect.stringContaining("Fixed the detail") });
    await store.flush();
    const { mergeRecords } = JSON.parse(await readFile(path.join(dir, projectId + ".json"), "utf8")) as { mergeRecords: MergeRecords };
    const [review] = mergeRecords.reviews;
    expect(review!.receipts).toMatchObject([{ allLanded: false, landed: [{ elementIds: [first] }] }]);
    expect(review!.decisions.map(d => d.delta_digest)).toEqual(review!.preview.parts.filter(p => p.elementIds.includes(asElementId(kept))).map(p => p.deltaDigest));
    expect(await store.head(projectId)).toEqual(mainBefore);
    await expect(plan()).rejects.toMatchObject({ status: 409, message: "This pull request already has the latest revisions." });

    // The rest merges after a person approves it. A closed or merged pull request still can't be submitted again.
    const closed = await pull({ action: "pullTransition", id: created.id, version: refreshed.version, event: "close" });
    await expect(plan()).rejects.toMatchObject({ status: 409, message: "Choose an open pull request." });
    const reopened = await pull({ action: "pullTransition", id: created.id, version: closed.version, event: "reopen" });
    const again = await pull({ action: "pullReview", id: created.id, version: reopened.version, decision: "approved" });
    expect(await land(again)).toMatchObject({ allLanded: true, waiting: [] });
    expect(await mainViews()).toEqual(disciplines);
    expect((await store.head(projectId)).elements[fixed]).toMatchObject({ name: "Fixed detail" });
    await expect(plan()).rejects.toMatchObject({ status: 404 });
  } finally {
    await store.flush();
    await db.close();
    await rm(dir, { recursive: true, force: true });
  }
}, 60_000);
