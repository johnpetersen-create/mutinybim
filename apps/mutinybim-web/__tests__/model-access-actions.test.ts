/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { openDb } from "../src/db";
import { modelAccessActions } from "../src/model-access-actions";
import { ModelCreator } from "../src/model-creation";

test("creation uses receipts and only the owner can grant or remove organization access", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "model-access-"));
  const db = openDb(":memory:");
  try {
    const creator = new ModelCreator(db, dir);
    const refreshed: string[] = [];
    const extraSlots = new Set<string>();
    const run = modelAccessActions({ db, creator, origin: "https://example.test", modelLimit: owner => extraSlots.has(owner) ? 2 : 1,
      refresh: async id => { refreshed.push(id); } });
    const live = async () => {};
    const revoked = async () => { throw new Error("Disconnected"); };
    const owner = await db.createUser({ id: randomUUID(), displayName: "Owner", email: "owner@example.test", passwordHash: null });
    const colleague = await db.createUser({ id: randomUUID(), displayName: "Partner", email: "partner@example.test", passwordHash: null });
    const team = randomUUID();
    const request = { action: "create", name: "Test clinic", requestId: randomUUID(), start: "blank", organization: team, grant: "view" } as const;
    await expect(run(owner, "new", request, false, live)).rejects.toMatchObject({ status: 403 });
    await db.confirmEmail(owner.id, owner.email);
    await db.confirmEmail(colleague.id, colleague.email);
    const org = db.organizations;
    expect(await org.change(colleague.id, { action: "create", team, name: "Team" })).toBe(true);
    await expect(run(owner, "new", request, true, live)).rejects.toMatchObject({ status: 403 });
    const id = randomUUID();
    expect(await org.change(colleague.id, { action: "invite", team, invitations: [{ id, email: owner.email }] })).toBe(true);
    expect(await org.change(owner.id, { action: "accept", id })).toBe(true);
    const status = { action: "status" } as const;
    const account = await run(owner, "new", status, false, live);
    expect(account.organizations).toEqual([{ id: team, name: "Team", role: "member", grant: "none", canRepresent: false,
      primaryOwnerId: colleague.id, primaryOwner: "Partner" }]);
    await expect(run(owner, "new", request, false, live)).resolves.toMatchObject({ ready: false, company: "Team", grant: "view" });
    await expect(run(owner, "new", request, true, revoked)).rejects.toThrow("Disconnected");
    expect(await db.creationByKey(owner.id, request.requestId)).toBeNull();
    const created = await run(owner, "new", request, true, live);
    const model = created.modelId;
    if (typeof model !== "string" || model === "new") throw new Error("Expected a real model");
    expect(created).toMatchObject({ ready: true, grant: "view", canRepresent: false });
    expect(await run(owner, "new", request, false, live)).toEqual(created);
    await expect(run(owner, "new", { ...request, name: "Other" }, true, live)).rejects.toMatchObject({ status: 409 });
    await expect(run(owner, "new", { ...request, requestId: randomUUID() }, true, live)).rejects.toThrow(/slot/);
    await expect(run(colleague, model, status, false, live)).rejects.toMatchObject({ status: 403 });
    const share = { action: "share", organization: team, previous: "view", grant: "edit" } as const;
    await expect(run(colleague, model, share, true, live)).rejects.toMatchObject({ status: 403 });
    await expect(run(owner, model, share, true, revoked)).rejects.toThrow("Disconnected");
    expect((await db.accessTo(colleague.id, model))?.access).toBe("view");
    await run(owner, model, share, true, live);
    expect((await db.accessTo(colleague.id, model))?.access).toBe("edit");
    await expect(run(owner, model, share, true, live)).rejects.toMatchObject({ status: 409 });
    const member = (await org.read(owner.id, undefined, true)).members.find(m => m.id === owner.id);
    if (!member) throw new Error("Expected a membership");
    expect(await org.change(owner.id, { action: "remove", team, person: owner.id, since: member.since })).toBe(true);
    await expect(run(owner, model, { ...share, previous: "edit", grant: "view" }, true, live)).rejects.toMatchObject({ status: 403 });
    await run(owner, model, { ...share, previous: "edit", grant: "none" }, true, live);
    expect(refreshed).toEqual([model, model]);
    expect(await run(owner, "new", request, true, live)).toMatchObject({ ready: true, modelId: model, grant: "none" });
    expect(await db.accessTo(colleague.id, model)).toBeNull();
    expect(await db.modelsOf(owner.id)).toHaveLength(1);
    extraSlots.add(owner.id);
    await expect(run(owner, "new", {
      action: "create", name: "Private studio", requestId: randomUUID(), start: "blank",
    }, true, live)).resolves.toMatchObject({ ready: true, grant: "none" });
    expect(await db.modelsOf(owner.id)).toHaveLength(2);
  } finally {
    await db.close();
    await rm(dir, { recursive: true, force: true });
  }
}, 60_000);
