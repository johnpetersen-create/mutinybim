/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { mergeProposalChecks, type ProposalCheckRunner } from "@permitzip/bim-lint";
import type { PullRequestAction, PullRequestView } from "@permitzip/bim-sync";
import { openDb } from "../src/db";
import { mergeRequest, type AgentMergeLogin } from "../src/hosted-merges";
import { ModelStore } from "../src/models";

/** The answer to an assistant's save asks which revision is up for review. It must never send an assistant to a proposal that would be refused. */
test("an assistant reads which branch revision is up for review, only where it could submit the branch, without waiting for checks", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "hosted-submitted-"));
  const db = openDb(path.join(dir, "records.sqlite"));
  const projectId = "m-submitted-head";
  let gate: Promise<void> | undefined;
  let checking = Promise.withResolvers<void>();
  const checks: ProposalCheckRunner = async (model, { changedIds, ...options }) => {
    checking.resolve();
    await gate;
    return mergeProposalChecks(model, changedIds, options);
  };
  const store = new ModelStore(dir, undefined, undefined, db, true, { run: checks });
  const signIn = async (displayName: string) => {
    const userId = randomUUID(), tokenHash = randomUUID();
    await db.createUser({ id: userId, displayName, email: displayName + "@example.test", passwordHash: null });
    await db.createSession(tokenHash, userId, new Date(Date.now() + 120_000), "password");
    return { userId, tokenHash };
  };
  try {
    const owner = await signIn("Robin"), author = await signIn("Casey"), editor = await signIn("Morgan"), viewer = await signIn("Taylor");
    await db.createModel({ id: projectId, ownerId: owner.userId, name: "Sample Hall" });
    await store.create(projectId, "blank");
    for (const [person, role] of [[author, "edit"], [editor, "edit"], [viewer, "view"]] as const) {
      await db.share({ modelId: projectId, userId: person.userId, invitedBy: owner.userId, role });
    }
    const host = await store.host(projectId);
    const book = (await store.mergesFor(projectId))!;
    const branch = await host.registry.create({ baseModelId: projectId, baseRevision: 0, createdBy: author.userId, name: "Study" });
    const edit = async (levelId: string, elevationMm: number) => {
      const { sequencer } = (await host.open(branch.modelId))!;
      const outcome = await sequencer.submit({ idempotencyKey: randomUUID(), actor: { id: author.userId, kind: "human", name: "Casey" },
        baseRevision: (await sequencer.head()).revision, command: { type: "create_level", levelId, name: levelId, elevationMm } });
      expect(outcome.status).toBe("committed");
    };
    const pull = async (request: PullRequestAction): Promise<PullRequestView> => {
      const result = await book.handle(author, mergeRequest.parse({ projectId, request }).request);
      if (!("pull" in result) || !result.pull) throw new Error("Unexpected action result");
      return result.pull;
    };
    const agentOf = (person: typeof owner, current = async () => true): AgentMergeLogin =>
      ({ userId: person.userId, actorId: `agent:${person.userId}:run`, actorName: "Assistant", mayComment: false, current });
    const head = (person: typeof owner) => book.submittedHeadForAgent(agentOf(person), branch.branchId);

    await edit("roof", 6000);
    expect(await Promise.all([owner, author, editor].map(head))).toEqual([null, null, null]);
    const opened = await pull({ action: "pullCreate", branchId: branch.branchId, title: "Roof", body: "", draft: false, reviewerIds: [], branchHead: 1, mainHead: 0 });
    // The author and the model's owner may submit newer revisions. Another editor would be refused.
    expect(await Promise.all([owner, author, editor].map(head))).toEqual([1, 1, undefined]);
    await expect(head(viewer)).rejects.toMatchObject({ status: 404 });
    await expect(book.submittedHeadForAgent(agentOf(author, async () => false), branch.branchId)).rejects.toMatchObject({ status: 404 });

    // A save's answer doesn't wait for the checks of the next proposal.
    await edit("attic", 9000);
    const hold = Promise.withResolvers<void>();
    gate = hold.promise;
    checking = Promise.withResolvers<void>();
    const planned = book.planForAgent(agentOf(author), branch.branchId);
    await checking.promise;
    expect(await head(author)).toBe(1);
    hold.resolve();
    await planned;

    const draft = await pull({ action: "pullTransition", id: opened.id, version: opened.version, event: "draft" });
    expect(await head(author)).toBeUndefined();
    await pull({ action: "pullTransition", id: opened.id, version: draft.version, event: "close" });
    expect(await head(author)).toBeUndefined();
    await expect(book.planForAgent(agentOf(author), branch.branchId)).rejects.toMatchObject({ status: 409 });
  } finally {
    await store.flush();
    await db.close();
    await rm(dir, { recursive: true, force: true });
  }
}, 60_000);
