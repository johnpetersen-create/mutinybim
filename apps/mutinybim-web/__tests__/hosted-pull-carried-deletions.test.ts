/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Command } from "@permitzip/bim-kernel";
import { SyncClient, type PullRequestAction, type PullRequestView } from "@permitzip/bim-sync";
import { scriptPullRequestSchema } from "@permitzip/bim-script";
import { openDb } from "../src/db";
import { mergeLogin, mergeRequest, type AgentMergeLogin, type MergeRecords } from "../src/hosted-merges";
import { ModelStore } from "../src/models";

/**
 * "First" made levels, "Second" took them along and brought them to Main. Then
 * First deleted two. Before: First's pull request said nothing about either.
 * One came with a whole merge, so the deletion is proposed. The other was
 * picked by id, which records too little to prove it, so the page lists it.
 */
test("a hosted pull request proposes a deletion that came through another branch, lists the unproven one, and never lands one its approval didn't show", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "hosted-carried-"));
  const db = openDb(path.join(dir, "records.sqlite"));
  const projectId = "m-carried";
  const store = new ModelStore(dir, undefined, undefined, db);
  const clients: SyncClient[] = [];
  try {
    const owner = { userId: randomUUID(), tokenHash: randomUUID() };
    await db.createUser({ id: owner.userId, displayName: "Robin", email: "robin@example.test", passwordHash: null });
    await db.createSession(owner.tokenHash, owner.userId, new Date(Date.now() + 120_000), "password");
    await db.createModel({ id: projectId, ownerId: owner.userId, name: "Sample Hall" });
    await store.create(projectId, "blank");
    const host = await store.host(projectId);
    const book = (await store.mergesFor(projectId))!;
    const actor = { id: owner.userId, kind: "human" as const, name: "Robin" };
    const edit = async (modelId: string, command: Command) => {
      const { sequencer } = (await host.open(modelId))!;
      const outcome = await sequencer.submit({ idempotencyKey: randomUUID(), actor, baseRevision: (await sequencer.head()).revision, command });
      expect(outcome).toMatchObject({ status: "committed" });
    };
    const level = (modelId: string, levelId: string, elevationMm: number) => edit(modelId, { type: "create_level", levelId, name: `Level ${levelId}`, elevationMm });
    const first = await host.registry.create({ baseModelId: projectId, baseRevision: 0, createdBy: owner.userId, name: "First" });
    const second = await host.registry.create({ baseModelId: projectId, baseRevision: 0, createdBy: owner.userId, name: "Second" });
    const served = (await host.open(first.modelId))!;
    const pending: Promise<void>[] = [];
    const conn = { id: "session", send: (data: string) => client.receive(data) };
    const client: SyncClient = new SyncClient({ send: (data) => { pending.push(mergeLogin.run(owner, () => served.hub.handle(conn, data))); }, close: () => served.hub.leave(conn) },
      actor, {}, 60_000, { clientSessionId: "carried-client", meter: null, modelId: first.modelId });
    clients.push(client);
    served.hub.join(conn, { actorId: actor.id, actorKind: actor.kind, canWrite: true });
    client.opened();
    await Promise.all(pending);
    const carry = async (includeIds?: string[]) => expect(await client.request({ type: "branch_merge_into", source: first.branchId, target: second.branchId, ...(includeIds ? { includeIds } : {}) } as Parameters<SyncClient["request"]>[0])).toMatchObject({ status: "merged" });

    const pull = async (request: PullRequestAction): Promise<PullRequestView> => {
      const result = await book.handle(owner, mergeRequest.parse({ projectId, request }).request);
      if (!("pull" in result) || !result.pull) throw new Error("Unexpected action result");
      return result.pull;
    };
    const land = (p: PullRequestView) => book.handle(owner, mergeRequest.parse({ projectId, request: { action: "landReview",
      id: p.id, version: p.version, proposalId: p.proposalId, branchId: p.branchId, targetId: p.targetId, branchHead: p.branchHead, mainHead: p.mainHead } }).request);
    const head = async (modelId: string) => (await (await host.open(modelId))!.sequencer.head()).revision;
    const open = async (branch: typeof first) => pull({ action: "pullCreate", branchId: branch.branchId, title: branch.name, body: "", draft: false, reviewerIds: [], branchHead: await head(branch.modelId), mainHead: await head(projectId) });
    const approve = (p: PullRequestView) => pull({ action: "pullReview", id: p.id, version: p.version, decision: "approved" });
    const levels = async () => Object.keys((await store.head(projectId)).elements).filter((id) => ["whole", "picked"].includes(id)).sort();

    await level(first.modelId, "whole", 3000);
    await carry();
    await level(first.modelId, "picked", 6000);
    await carry(["picked"]);
    expect(await land(await approve(await open(second)))).toMatchObject({ allLanded: true });
    expect(await levels()).toEqual(["picked", "whole"]);
    await edit(first.modelId, { type: "delete_elements", ids: ["whole"], policy: "refuse" } as Command);
    await edit(first.modelId, { type: "delete_elements", ids: ["picked"], policy: "refuse" } as Command);

    const created = await open(first);
    const left = [{ elementId: "picked", name: "Level picked" }];
    expect(created).toMatchObject({ elementIds: ["whole"], notDeleted: left });
    // A script and an assistant's preview read the same list. The request list doesn't carry it.
    const agent: AgentMergeLogin = { userId: owner.userId, actorId: `agent:${owner.userId}:run`, actorName: "Assistant", mayComment: false, current: async () => true };
    const read = (await book.forAgent(agent, { action: "pullGet", id: created.id, live: true })).pull!;
    expect(scriptPullRequestSchema.parse(read).notDeleted).toEqual(left);
    expect((await book.forAgent(agent, { action: "pullList" })).pulls.find((p) => p.id === created.id)).not.toHaveProperty("notDeleted");

    // A request approved under the older rule: its saved part doesn't have the deletion, so its digest is another one.
    const records = book as unknown as { read(): MergeRecords; save(next: MergeRecords): Promise<void> };
    const approved = await approve(created);
    const saved = records.read();
    const shown = saved.reviews.find((r) => r.pull?.id === created.id)!;
    const older = "0".repeat(64);
    await records.save({ ...saved, reviews: saved.reviews.map((r) => (r !== shown ? r : {
      ...r, preview: { ...r.preview, parts: r.preview.parts.map((p) => ({ ...p, deltaDigest: older })) }, decisions: r.decisions.map((d) => ({ ...d, delta_digest: older })),
    })) });
    expect(await land(approved)).toMatchObject({ allLanded: false, landed: [], waiting: [{ words: expect.any(String) }] });
    expect(await levels()).toEqual(["picked", "whole"]);

    // Its author rechecks it, the owner approves what it shows now, and only the proven deletion lands.
    const again = await pull({ action: "pullTransition", id: created.id, version: approved.version, event: "refresh" });
    expect(again).toMatchObject({ elementIds: ["whole"], notDeleted: left, canMerge: false });
    expect(await land(await approve(again))).toMatchObject({ allLanded: true });
    expect(await levels()).toEqual(["picked"]);
  } finally {
    clients.forEach((c) => c.dispose());
    await store.flush();
    await db.close();
    await rm(dir, { recursive: true, force: true });
  }
}, 60_000);
