/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Command } from "@permitzip/bim-kernel";
import { SyncClient, type PullRequestAction, type PullRequestResult } from "@permitzip/bim-sync";
import { openDb } from "../src/db";
import { mergeLogin, mergeRequest } from "../src/hosted-merges";
import { ModelStore } from "../src/models";

test("reopening a branch leaves its prior review closed without its old approval, even after a restart", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "reopen-approval-"));
  const db = openDb(path.join(dir, "records.sqlite"));
  const projectId = "m-reopen-approval";
  const store = new ModelStore(dir, undefined, undefined, db);
  const closers: (() => void)[] = [];
  try {
    const userId = randomUUID();
    const tokenHash = randomUUID();
    await db.createUser({ id: userId, displayName: "Robin", email: "robin@example.test", passwordHash: null });
    await db.createSession(tokenHash, userId, new Date(Date.now() + 120_000), "password");
    const owner = { userId, tokenHash };
    await db.createModel({ id: projectId, ownerId: userId, name: "Sample Hall" });
    await store.create(projectId, "blank");
    const host = await store.host(projectId);
    const book = (await store.mergesFor(projectId))!;
    const actor = { id: userId, kind: "human" as const, name: "Robin" };
    const edit = async (modelId: string, command: Command) => {
      const served = (await host.open(modelId))!;
      const outcome = await served.sequencer.submit({ idempotencyKey: randomUUID(), actor, baseRevision: (await served.sequencer.head()).revision, command });
      expect(outcome.status).toBe("committed");
      return (await served.sequencer.head()).revision;
    };
    const head = async (modelId: string) => (await host.open(modelId))!.sequencer.head();
    const send = async (request: PullRequestAction): Promise<PullRequestResult> => {
      const result = await book.handle(owner, mergeRequest.parse({ projectId, request }).request);
      if (!("pulls" in result)) throw new Error("Unexpected action result");
      return result;
    };
    /** The editor's session on a branch, signed in as the owner. */
    const session = async (modelId: string) => {
      const served = (await host.open(modelId))!;
      const pending: Promise<void>[] = [];
      const conn = { id: randomUUID(), send: (data: string) => client.receive(data) };
      const client: SyncClient = new SyncClient({
        send: data => { pending.push(mergeLogin.run(owner, () => served.hub.handle(conn, data))); },
        close: () => served.hub.leave(conn),
      }, actor, {}, 60_000, { clientSessionId: conn.id, meter: null, modelId });
      served.hub.join(conn, { actorId: actor.id, actorKind: actor.kind, canWrite: true });
      closers.push(() => client.dispose());
      client.opened();
      await Promise.all(pending);
      return client;
    };
    const open = async (branchId: string, modelId: string, title: string, targetModelId = projectId) => {
      const pull = (await send({ action: "pullCreate", branchId, title, body: "", draft: false, reviewerIds: [],
        branchHead: (await head(modelId)).revision, mainHead: (await head(targetModelId)).revision })).pull!;
      return pull;
    };
    const branch = await host.registry.create({baseModelId: projectId, createdBy: userId, name: "Assembly", baseRevision: (await head(projectId)).revision});
    await edit(branch.modelId, { type: "create_level", levelId: "upper", name: "Upper floor", elevationMm: 4200 });
    const proposal = await open(branch.branchId, branch.modelId, "Assembly review");
    const approved = (await send({ action: "pullReview", id: proposal.id, version: proposal.version, decision: "approved" })).pull!;
    expect(approved.canMerge).toBe(true);
    const main = await session(projectId);
    const branchId = branch.branchId;
    expect(await main.request({ type: "branch_close", branchId })).toMatchObject({ type: "branch_saved", branch: { state: "closed" } });
    expect(await main.request({ type: "branch_reopen", branchId })).toMatchObject({ type: "branch_saved", branch: { state: "open" } });
    const archived = (await send({ action: "pullGet", id: proposal.id })).pull!;
    expect(archived).toMatchObject({ status: "closed", canMerge: false, title: "Assembly review" });
    expect(archived.version).toBeGreaterThan(approved.version);
    expect(archived.proposalId).not.toBe(approved.proposalId);
    expect(archived.reviewers.some(r => r.state === "approved")).toBe(false);
    expect((await head(projectId)).elements.upper).toBeUndefined();
    await store.flush();
    const restarted = new ModelStore(dir, undefined, undefined, db);
    try {
      const reopened = await restarted.host(projectId);
      expect(reopened.registry.stateOf(branch.modelId)).toBe("open");
      expect((await (await reopened.open(branch.modelId))?.store.head())?.elements.upper).toMatchObject({ name: "Upper floor" });
      const again = (await restarted.mergesFor(projectId))!;
      const detail = await again.handle(owner, { action: "pullGet", id: proposal.id });
      expect(detail).toMatchObject({ pull: { status: "closed", canMerge: false, version: archived.version } });
    } finally {
      await restarted.flush();
    }
  } finally {
    for (const close of closers) close();
    await store.flush();
    await db.close();
    await rm(dir, { recursive: true, force: true });
  }
}, 90_000);
