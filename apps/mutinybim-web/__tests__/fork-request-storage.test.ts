/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { openDb } from "../src/db";
import { openSupabaseStore } from "../src/db-supabase";
import type { ForkRequest } from "../src/fork-permissions";

const example: ForkRequest = {
  id: "first", ownerId: "studio", recipientId: "designer", modelId: "school",
  grantId: "shared", revision: 7, state: "pending",
};

test("a pending request can authorize only its live personal grant and revision", async () => {
  const db = openDb(":memory:");
  try {
    const forks = db.forks, requests = forks?.requests;
    if (!forks || !requests) throw Error("Fork requests unavailable");
    const { modelId, ownerId, recipientId } = example;
    for (const id of [ownerId, recipientId]) {
      const email = id + "@example.test";
      await db.createUser({ id, displayName: id, email, passwordHash: null });
      await db.confirmEmail(id, email);
    }
    await db.createModel({ id: modelId, ownerId, name: "School" });
    const share = async () => {
      await db.share({ modelId, userId: recipientId, invitedBy: ownerId, role: "view" });
      return (await db.sharesOf(modelId))[0]!.grant_id;
    };
    const first = { ...example, grantId: await share() };
    const ask = (request: ForkRequest, previous: string | null) => requests.save(request, "request", previous, undefined, recipientId);
    const approve = (request: ForkRequest, id: string) => requests.save(request, "approve", null, id, ownerId);
    expect(await ask(first, null)).toBe(true);
    expect(await requests.list(ownerId)).toEqual([first]);
    expect(await requests.list("other")).toEqual([]);
    expect(await forks.list(recipientId)).toEqual([]);
    expect(await requests.save(first, "approve", null, "forged", recipientId)).toBe(false);
    expect(await ask({ ...first, id: "duplicate" }, first.id)).toBe(false);
    expect(await requests.save(first, "cancel", null, undefined, recipientId)).toBe(true);
    expect(await approve(first, "late")).toBe(false);

    const next = { ...first, id: "second" };
    expect(await ask(next, null)).toBe(false);
    expect(await ask(next, first.id)).toBe(true);
    expect(await approve(next, "grant")).toBe(true);
    expect(await requests.list(recipientId)).toEqual([{ ...next, state: "approved" }]);
    expect(await ask({ ...next, id: "duplicate" }, next.id)).toBe(false);
    const fresh = { ...first, id: "third", revision: 8 };
    expect(await ask(fresh, next.id)).toBe(true);
    expect(await approve(fresh, "grant")).toBe(false);
    expect(await approve(fresh, "grant2")).toBe(true);
    expect(await forks.list(recipientId)).toMatchObject([{ id: "grant2", revision: 8 }]);
    expect(await forks.set({ ...fresh, id: "grant2" }, false)).toBe(true);

    const direct = { ...fresh, id: "fourth" };
    expect(await ask(direct, fresh.id)).toBe(true);
    const manual = { ...fresh, id: "manual" };
    expect(await forks.set(manual, true, "grant2")).toBe(true);
    expect(await forks.set(manual, false)).toBe(true);
    expect(await approve(direct, "replay")).toBe(false);
    const stale = { ...fresh, id: "fifth" };
    expect(await ask(stale, direct.id)).toBe(true);
    await db.unshare(modelId, recipientId, ownerId);
    expect(await share()).not.toBe(stale.grantId);
    expect(await requests.list(ownerId)).toEqual([]);
    expect(await approve(stale, "wrong-share")).toBe(false);
    expect(await forks.list(ownerId)).toEqual([]);
  } finally { await db.close(); }
});

test("Supabase binds the actor and both IDs, and fails closed before the migration", async () => {
  const calls: { url: string; body: unknown }[] = [];
  let available = false;
  const db = openSupabaseStore({
    url: "https://storage.example.test", secretKey: "example",
    fetchImpl: async (url, init) => {
      calls.push({ url, body: JSON.parse(String(init?.body)) });
      if (!available) return Response.json({ code: "PGRST202" }, { status: 404 });
      return Response.json(url.endsWith("/web_fork_requests") ? [example] : true);
    },
  });
  const requests = db.forks?.requests;
  if (!requests) throw Error("Missing fork requests");
  const approve = () => requests.save(example, "approve", null, "permission", example.ownerId);
  expect(await requests.list(example.ownerId)).toBeNull();
  expect(await approve()).toBe(false);
  available = true;
  expect(await requests.list(example.ownerId)).toEqual([example]);
  expect(await approve()).toBe(true);
  expect(calls.at(-1)).toEqual({
    url: "https://storage.example.test/rest/v1/rpc/web_save_fork_request",
    body: { p_actor: "studio", p_source_owner: "studio", p_recipient: "designer", p_source: "school",
      p_grant: "shared", p_revision: 7, p_action: "approve", p_request: "first", p_permission: "permission", p_previous: null },
  });
});
