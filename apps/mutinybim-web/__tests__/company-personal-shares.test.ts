/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { openDb } from "../src/db";
import { openSupabaseStore } from "../src/db-supabase";

test("personal grant decisions expire on removal and invalidate outstanding transfer offers", async () => {
  const db = openDb(":memory:");
  try {
    for (const id of ["artist", "guest"]) {
      const email = id + "@example.test";
      await db.createUser({ id, email, displayName: id, passwordHash: null });
      await db.confirmEmail(id, email);
    }
    const modelId = "library";
    await db.createModel({ id: modelId, ownerId: "artist", name: "Library" });
    const share = { modelId, invitedBy: "artist", userId: "guest", role: "view" as const };
    expect(await db.share(share)).toBe(true);
    const { personal } = db.companyModels;
    const grant = (await db.sharesOf(modelId))[0]!.grant_id;
    expect(await db.transfers.offer("transfer", modelId, "artist", "guest", "edit")).toMatchObject({ state: "open" });
    expect(await personal("artist", modelId, "guest", grant, "view", "edit")).toBe(true);
    expect(await personal("artist", modelId, "guest", grant, "view", null)).toBe(false);
    expect(await db.transfers.outgoing(modelId)).toMatchObject({ state: "open" });
    expect(await personal("artist", modelId, "guest", grant, "edit", null)).toBe(true);
    expect(await db.transfers.outgoing(modelId)).toBeNull();
    expect(await db.share(share)).toBe(true);
    expect(await personal("artist", modelId, "guest", grant, "view", null)).toBe(false);
    expect(await db.sharesOf(modelId)).toMatchObject([{ role: "view" }]);
  } finally { await db.close(); }
});

test("company authority follows the live binding and role, and never permits self-grants", async () => {
  const db = openDb(":memory:");
  try {
    const team = "studio", ownerId = "owner", modelId = "garage";
    const change = db.organizations.change;
    for (const id of [ownerId, "admin", "guest"]) {
      const email = id + "@example.test";
      await db.createUser({ id, email, displayName: id, passwordHash: null });
      await db.confirmEmail(id, email);
    }
    expect(await change(ownerId, { action: "create", team, name: "Studio" })).toBe(true);
    expect(await change(ownerId, { action: "invite", team, invitations: [{ id: "inv", email: "admin@example.test" }] })).toBe(true);
    expect(await change("admin", { action: "accept", id: "inv" })).toBe(true);
    const member = (await db.organizations.read(ownerId, undefined, true)).members.find(m => m.id === "admin")!;
    const admin = { action: "permissions" as const, team, person: "admin", since: member.since };
    expect(await change(ownerId, { ...admin, previous: "member:", rights: ["admin"] })).toBe(true);

    await db.createModel({ id: modelId, ownerId, name: "Garage" });
    expect(await change(ownerId, { action: "share", team, model: modelId, grant: "edit", previous: null })).toBe(true);
    const { adopt, personal, fork, answerFork, cancelInvite } = db.companyModels;
    const share = async (userId: string) => {
      expect(await db.share({ modelId, invitedBy: ownerId, userId, role: "view" })).toBe(true);
      return (await db.sharesOf(modelId)).find(s => s.user_id === userId)!.grant_id;
    };
    const grantId = await share("guest");
    const pin = { id: "first", modelId, ownerId, grantId, revision: 4, recipientId: "guest" };
    const edit = () => personal("admin", modelId, "guest", grantId, "view", "edit");
    const remove = () => personal("admin", modelId, "guest", grantId, "edit", null);
    expect(await edit()).toBe(false);
    expect(await fork("admin", pin, true)).toBe(false);
    const invite = (id: string) => db.invitations.create({
      id, modelId, email: "candidate@example.test", inviterId: ownerId, role: "view", tokenHash: id,
      expiresAt: new Date(Date.now() + 86400000),
    });
    expect(await invite("before")).toBe(true);
    expect(await cancelInvite("admin", modelId, "before")).toBe(false);
    expect(await db.invitations.cancel("before", modelId, ownerId)).toBe(true);
    expect(await adopt(ownerId, modelId, team, 10)).toBe(true);
    expect(await invite("current")).toBe(true);
    expect(await cancelInvite("guest", modelId, "current")).toBe(false);
    expect(await cancelInvite("admin", modelId, "before")).toBe(false);
    const ownGrant = await share("admin");
    expect(await personal("admin", modelId, "admin", ownGrant, "view", "edit")).toBe(false);
    expect(await fork("admin", { ...pin, recipientId: "admin", grantId: ownGrant }, true)).toBe(false);
    expect(await fork("admin", { ...pin, ownerId: "admin" }, true)).toBe(false);
    expect(await fork("admin", { ...pin, grantId: ownGrant }, true)).toBe(false);
    expect(await edit()).toBe(true);
    expect(await edit()).toBe(false);
    expect(await db.shareHistoryOf(modelId, ownerId, 1)).toMatchObject([{
      actor_user_id: "admin", target_user_id: "guest", previous_role: "view", role: "edit", event_kind: "role_changed",
    }]);
    expect(await fork("admin", pin, true)).toBe(true);
    expect(await fork("admin", { ...pin, revision: 5 }, false)).toBe(false);
    expect(await fork("admin", pin, false)).toBe(true);
    expect(await fork("admin", pin, true)).toBe(false);
    expect(await fork("admin", { ...pin, id: "second" }, true, "first")).toBe(true);
    expect(await change(ownerId, { ...admin, previous: "member:admin", rights: [] })).toBe(true);
    expect(await remove()).toBe(false);
    expect(await fork("admin", { ...pin, id: "second" }, false)).toBe(false);
    expect(await db.forks!.list("guest")).toMatchObject([{ id: "second" }]);
    expect(await change(ownerId, { ...admin, previous: "member:", rights: ["share"] })).toBe(true);
    expect(await remove()).toBe(false);
    expect(await fork("admin", { ...pin, id: "second" }, false)).toBe(false);
    expect(await cancelInvite("admin", modelId, "current")).toBe(false);
    expect(await change(ownerId, { ...admin, previous: "member:share", rights: ["admin"] })).toBe(true);
    expect(await cancelInvite("admin", modelId, "current")).toBe(true);
    expect(await cancelInvite("admin", modelId, "current")).toBe(false);
    expect(await db.invitations.outgoing(modelId, ownerId)).toEqual([]);
    expect(await db.invitations.answered(modelId, ownerId, 2)).toContainEqual(expect.objectContaining({
      id: "current", state: "cancelled",
    }));
    const request = { ...pin, id: "ask", state: "pending" as const, revision: 5 };
    const requests = db.forks!.requests!;
    expect(await requests.save(request, "request", null, undefined, "guest")).toBe(true);
    expect(await answerFork("guest", request, "third")).toBe(false);
    expect(await answerFork("admin", { ...request, revision: 4 }, "third")).toBe(false);
    expect(await answerFork("admin", request, null)).toBe(true);
    expect(await answerFork("admin", request, "third")).toBe(false);
    expect(await db.forks!.list("guest")).toMatchObject([{ id: "second" }]);
    const next = { ...request, id: "again" };
    expect(await requests.save(next, "request", "ask", undefined, "guest")).toBe(true);
    expect(await answerFork("admin", request, "third")).toBe(false);
    expect(await answerFork("admin", next, "third")).toBe(true);
    expect(await db.forks!.list("guest")).toMatchObject([{ id: "third", revision: 5 }]);
    expect(await requests.list("guest")).toMatchObject([{ id: "again", state: "approved" }]);
    expect(await remove()).toBe(true);
    expect(await db.forks!.list("guest")).toEqual([]);
    expect(await db.shareHistoryOf(modelId, ownerId, 1)).toMatchObject([{
      actor_user_id: "admin", target_user_id: "guest", previous_role: "edit", role: null, event_kind: "removed",
    }]);
  } finally { await db.close(); }
});

test("hosted company changes pin the actor, permission and previous role", async () => {
  const calls: { url: string; body: unknown }[] = [];
  const db = openSupabaseStore({
    url: "https://studio.example.test", secretKey: "test",
    fetchImpl: async (url, init) => {
      calls.push({ url: String(url), body: JSON.parse(String(init?.body)) });
      return Response.json(true);
    },
  });
  const { personal, fork } = db.companyModels;
  expect(await personal("admin", "plan", "guest", "grant", "edit", null)).toBe(true);
  expect(calls[0]).toEqual({
    url: "https://studio.example.test/rest/v1/rpc/web_manage_personal_share",
    body: { p_actor: "admin", p_model: "plan", p_recipient: "guest", p_grant_id: "grant", p_previous: "edit", p_role: null },
  });
  const pin = { id: "new", ownerId: "custodian", recipientId: "guest", modelId: "plan", grantId: "grant", revision: 4 };
  expect(await fork("admin", pin, true, "old")).toBe(true);
  expect(calls[1]).toEqual({
    url: "https://studio.example.test/rest/v1/rpc/web_manage_company_fork",
    body: { p_actor: "admin", p_permission: "new", p_source: "plan", p_source_owner: "custodian", p_recipient: "guest",
      p_grant: "grant", p_revision: 4, p_allow: true, p_previous: "old", p_request: null },
  });
  expect(await db.companyModels.answerFork("admin", { ...pin, state: "pending" }, null)).toBe(true);
  expect(await db.companyModels.cancelInvite("admin", "plan", "invite")).toBe(true);
  expect(calls[3]).toEqual({
    url: "https://studio.example.test/rest/v1/rpc/web_cancel_company_invitation",
    body: { p_actor: "admin", p_model: "plan", p_id: "invite" },
  });
  expect(calls[2]).toMatchObject({ body: { p_actor: "admin", p_permission: null, p_allow: false, p_request: "new" } });
});
