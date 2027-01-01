/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Command } from "@permitzip/bim-kernel";
import { openDb } from "../src/db";
import { ModelCreator } from "../src/model-creation";
import { ModelStore } from "../src/models";
import { hostedReconciliation, reconciliationRole } from "../src/reconciliation";

test("an authorized destination fork compares against its own r0, only while the original grant is live", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "reconcile-fork-"));
  const db = openDb(":memory:");
  const models = new ModelStore(dir, undefined, undefined, db);
  const creator = new ModelCreator(db, dir);
  const { prepare, updates } = hostedReconciliation(models, db, () => true);
  const actor = { id: "engineer", kind: "human" as const, name: "Engineer" };
  const source = "m-source";
  const edit = async (id: string, command: Command) => {
    const { sequencer } = (await models.host(id)).main;
    const outcome = await sequencer.submit({ idempotencyKey: randomUUID(), actor, baseRevision: (await sequencer.head()).revision, command });
    expect(outcome.status).toBe("committed");
  };
  try {
    for (const id of ["architect", "engineer"]) {
      const email = id + "@example.test";
      await db.createUser({ id, displayName: id, email, passwordHash: null });
      await db.confirmEmail(id, email);
    }
    await db.createModel({ id: source, ownerId: "architect", name: "Studio" });
    await models.create(source, "blank");
    await edit(source, { type: "create_level", levelId: "roof", name: "Roof", elevationMm: 5000 });
    expect(await db.share({ modelId: source, userId: actor.id, invitedBy: "architect", role: "edit" })).toBe(true);
    const grantId = (await db.sharesOf(source))[0]!.grant_id;
    const pin = { id: randomUUID(), grantId, ownerId: "architect", recipientId: actor.id, modelId: source, revision: 1 };
    expect(await db.forks?.set(pin, true)).toBe(true);
    const first = await creator.forkShared(actor.id, randomUUID(), "Design", await models.head(source), 5, pin);
    if (typeof first === "string") throw Error(first);
    const destination = first.model_id;
    await edit(destination, { type: "update_level", levelId: "roof", name: "Equipment" });
    await edit(source, { type: "update_level", levelId: "roof", elevationMm: 5300 });
    const permission = async () => reconciliationRole((await db.accessTo(actor.id, source))?.access,
      (await db.accessTo(actor.id, destination))?.access);
    const status = () => updates(actor.id, destination, async id => (await db.accessTo(actor.id, id))?.access ?? null);
    expect(await status()).toMatchObject({ sources: [{ id: source, sync: { forkRevision: 1, upstreamRevisions: 1,
      localRevisions: 1, reviewed: null, accepted: null } }] });
    expect(await db.reconciliationReviews.unlink(actor.id, destination, source)).toBe(true);
    expect(await status()).toMatchObject({ sources: [] });
    // The shared source disappeared while the browser picker was loading.
    const initial = await db.sharedWith(actor.id);
    expect(initial.map(m => m.id)).toContain(source);
    const shares = jest.spyOn(db, "sharedWith").mockResolvedValueOnce(initial).mockResolvedValueOnce([]);
    expect(await updates(actor.id, destination, async id => (await db.accessTo(actor.id, id))?.access ?? null, false))
      .toMatchObject({ sources: [] });
    shares.mockRestore();
    const selection = { source, revision: 2, destination: 1, choices: [] };
    const expectedForkBase = { modelId: source, revision: 1 };
    const direct = await prepare(actor, destination, selection, permission);
    expect(direct.review).toMatchObject({ canStage: false, forkBase: expectedForkBase,
      rows: expect.arrayContaining([expect.objectContaining({ id: "roof", state: "conflict", inherited: true })]) });
    expect(direct.review.forkBase).not.toHaveProperty("snapshot");
    await expect(direct.stage()).rejects.toThrow(/comparison only/);
    const next = { ...pin, id: randomUUID(), revision: 2 };
    expect(await db.forks?.set(pin, false)).toBe(true);
    expect(await db.forks?.set(next, true, pin.id)).toBe(true);
    const second = await creator.forkShared(actor.id, randomUUID(), "Later", await models.head(source), 5, next);
    if (typeof second === "string") throw Error(second);
    const compare = () => prepare(actor, destination, { ...selection, source: second.model_id, revision: 0, expectedForkBase },
      async () => "owner" as const);
    const retained = await compare();
    expect(retained.review).toMatchObject({ canStage: true, forkBase: expectedForkBase, upstream: { modelId: source, revision: 2 },
      rows: expect.arrayContaining([expect.objectContaining({ id: "roof", state: "conflict" })]) });
    const read = jest.spyOn(models, "readRevision");
    read.mockResolvedValueOnce(await models.readRevision(second.model_id, null, 0, actor.id)).mockResolvedValueOnce("history_unavailable");
    await expect(compare()).rejects.toThrow(/original destination fork revision/);
    read.mockRestore();
    expect(await db.unshare(source, actor.id, "architect")).toBe(true);
    await expect(compare()).rejects.toThrow(/relationship changed/);
    expect((await models.head(destination)).revision).toBe(1);
  } finally {
    await models.flush();
    await db.close();
    await rm(dir, { recursive: true, force: true });
  }
}, 60_000);
