/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { AgentSession, agentActor, builtinWebSocketFactory } from "@permitzip/bim-sync";
import { shareByInvitation } from "../__fixtures__/invitation";
import { createApp } from "../src/app";
import { forkOrigin, forkUpdates } from "../src/fork-permissions";
import type { WebConfig } from "../src/config";

function modelIdOf(response: Response) {
  expect(response.status).toBe(303);
  const id = response.headers.get("location")?.match(/^\/m\/([a-z0-9-]+)/)?.[1];
  if (!id) throw new Error("Expected an editor redirect");
  return id;
}

test("an invited editor can keep an independent model only with the owner's specific fork permission", async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "shared-fork-"));
  const config = (port: number): WebConfig => ({
    port, host: "127.0.0.1", origin: `http://127.0.0.1:${port}`, dataDir,
    modelLimit: 3, signupOpen: true, providers: [], quote: null, secure: false,
  });
  const probe = createApp(config(0), { editor: false });
  await new Promise<void>(resolve => probe.server.listen(0, "127.0.0.1", resolve));
  const address = probe.server.address();
  await probe.close();
  if (!address || typeof address === "string") throw new Error("Missing test port");
  const settings = config(address.port);
  const app = createApp(settings, { editor: false });
  const base = settings.origin;
  const get = (route: string, cookie: string) => fetch(base + route, { headers: { cookie }, redirect: "manual" });
  const post = (route: string, fields: Record<string, string>, cookie = "") => fetch(base + route, {
    method: "POST", redirect: "manual", headers: { origin: base, cookie }, body: new URLSearchParams(fields),
  });
  async function signUp(email: string, name: string) {
    const response = await post("/signup", { name, email, password: "correct-horse" });
    expect(response.status).toBe(303);
    const cookie = response.headers.get("set-cookie")?.match(/mutinybim_session=[^;]+/)?.[0];
    if (!cookie) throw new Error("Missing sign-up session");
    return cookie;
  }

  try {
    await app.listen();
    const owner = await signUp("architect@example.test", "Architect");
    const email = "engineer@example.test";
    const recipient = await signUp(email, "Engineer");
    const modelId = modelIdOf(await post("/models", { name: "Architecture", start: "blank" }, owner));
    const share = `/models/${modelId}/share`;
    const permission = `/models/${modelId}/fork-permission`;
    const fork = `/models/${modelId}/fork`;
    const invite = async () => {
      await shareByInvitation(base, dataDir, { owner, recipient, modelId, email, role: "edit" });
      const [grant] = await app.db.sharesOf(modelId);
      if (!grant || grant.email !== email) throw new Error("Missing accepted share");
      return { recipient: grant.user_id, grant_id: grant.grant_id };
    };
    const form = async () => {
      const response = await get(fork, recipient);
      expect(response.status).toBe(200);
      const html = await response.text();
      const creation_key = html.match(/name="creation_key" value="([^"]+)"/)?.[1];
      const source_revision = html.match(/name="source_revision" value="(\d+)"/)?.[1];
      const fork_permission = html.match(/name="fork_permission" value="([a-f0-9-]{36})"/)?.[1];
      if (!creation_key || !source_revision || !fork_permission) throw new Error("Missing shared fork fields");
      return { creation_key, source_revision, fork_permission, name: "Mechanical design" };
    };
    const grant = await invite();
    const source = await app.models.head(modelId);
    const allow = { ...grant, action: "allow", source_revision: String(source.revision) };
    expect((await get(fork, recipient)).status).toBe(403);
    expect(await (await get("/models", recipient)).text()).not.toContain(`href="${fork}"`);
    expect((await post(permission, allow, recipient)).status).toBe(403);
    expect(await (await get(share, owner)).text()).toContain(`action="${permission}"`);
    const endpoint = `/models/${modelId}/fork-request`;
    const ask = { action: "requestFork", grant_id: grant.grant_id, source_revision: String(source.revision) };
    expect(await (await get(share, recipient)).text()).toContain("Request fork");
    expect((await post(endpoint, ask, recipient)).status).toBe(303);
    expect((await post(endpoint, ask, recipient)).status).toBe(409);
    expect(await (await get("/models", owner)).text()).toContain("Review fork requests");
    const request_id = (await (await get(share, owner)).text()).match(/name="request_id" value="([^"]+)"/)?.[1];
    if (!request_id) throw Error("Missing owner decision");
    const answer = { request_id, action: "declineForkRequest", source_revision: ask.source_revision };
    expect((await post(endpoint, answer, recipient)).status).toBe(403);
    expect((await post(endpoint, answer, owner)).status).toBe(303);
    expect((await post(endpoint, { ...answer, action: "approveForkRequest" }, owner)).status).toBe(409);
    expect((await get(fork, recipient)).status).toBe(403);
    const allowed = await post(permission, allow, owner);
    expect(allowed.status).toBe(303);
    expect(allowed.headers.get("location")).toBe(share);
    expect(await (await get("/models", recipient)).text()).toContain(`href="${fork}"`);

    // A temporarily unavailable model summary must not strand the owner.
    const summary = jest.spyOn(app.models, "summaryOf").mockRejectedValueOnce(new Error("temporarily unavailable"));
    try {
      const controls = await (await get(share, owner)).text();
      expect(controls).toContain("Stop allowing forks");
      expect(controls).toContain(`action="${share}/${grant.recipient}/delete"`);
      expect(summary).toHaveBeenCalledWith(modelId);
    } finally { summary.mockRestore(); }
    const stale = await form();
    const { creation_key, source_revision, name } = stale;
    expect([403, 409]).toContain((await post(fork, { creation_key, source_revision, name }, recipient)).status);
    expect((await post(permission, { ...allow, action: "revoke", fork_permission: stale.fork_permission }, owner)).status).toBe(303);
    expect((await get(fork, recipient)).status).toBe(403);
    expect((await post(permission, allow, owner)).status).toBe(409);
    expect(await (await get(share, owner)).text()).toContain(`name="previous_permission" value="${stale.fork_permission}"`);
    expect((await post(permission, { ...allow, previous_permission: stale.fork_permission }, owner)).status).toBe(303);
    expect((await post(fork, stale, recipient)).status).toBe(409);

    const pending = await form();
    expect(pending.fork_permission).not.toBe(stale.fork_permission);
    expect((await post(`${share}/${grant.recipient}/delete`, {}, owner)).status).toBe(200);
    const replacement = await invite();
    expect(replacement.grant_id).not.toBe(grant.grant_id);
    expect((await get(fork, recipient)).status).toBe(403);
    expect((await post(permission, allow, owner)).status).toBe(409);
    expect((await post(permission, { ...allow, ...replacement }, owner)).status).toBe(303);
    expect((await post(fork, pending, recipient)).status).toBe(409);

    const exact = await form();
    expect((await post(fork, { ...exact, source_revision: String(source.revision + 1) }, recipient)).status).toBe(409);
    expect(await app.db.countModelsOf(grant.recipient)).toBe(0);
    const copyId = modelIdOf(await post(fork, exact, recipient));
    expect(copyId).not.toBe(modelId);
    // Retry against the granted source. The new owner may already have edited the destination.
    const reads = jest.spyOn(app.models, "head");
    try {
      expect(modelIdOf(await post(fork, exact, recipient))).toBe(copyId);
      expect(reads).toHaveBeenCalledWith(modelId);
      expect(reads).not.toHaveBeenCalledWith(copyId);
    } finally { reads.mockRestore(); }
    expect(await app.db.countModelsOf(grant.recipient)).toBe(1);
    expect(await app.db.modelById(copyId)).toMatchObject({ owner_id: grant.recipient, name: exact.name });
    expect(await app.db.sharesOf(copyId)).toEqual([]);
    expect((await get(`/api/hosted/models/${copyId}/summary`, owner)).status).toBe(404);

    const origin = { modelId, revision: source.revision };
    expect(await forkOrigin(app.db, grant.recipient, copyId)).toEqual(origin);
    expect(await forkOrigin(app.db, (await app.db.modelById(modelId))!.owner_id, copyId)).toBeNull();
    const cards = async () => (await (await get("/models", recipient)).text()).replaceAll("<!-- -->", "");
    expect(await cards()).toContain("Source unchanged");
    // Stopping new copies does not erase provenance while the direct share remains.
    expect((await post(permission, { ...allow, ...replacement, action: "revoke", fork_permission: exact.fork_permission }, owner)).status).toBe(303);
    const current = await app.models.summaryOf!(modelId);
    const changed = jest.spyOn(app.models, "summaryOf").mockResolvedValueOnce({ ...current, revision: source.revision + 1 });
    try {
      const list = await cards();
      expect(list).toContain("Forked from");
      expect(list).toContain("1 revision since fork");
      changed.mockRejectedValueOnce(new Error("offline"));
      expect(await cards()).toContain("Latest revision unavailable");
    } finally { changed.mockRestore(); }

    const destination = modelIdOf(await post("/models", { name: "Existing engineering", start: "blank" }, recipient));
    const compare = (expectedOrigin: typeof origin | null) => fetch(base + "/api/models/" + destination + "/reconcile", {
      method: "POST", headers: { origin: base, cookie: recipient, "content-type": "application/json" },
      body: JSON.stringify({ source: copyId, revision: 0, choices: [], expectedOrigin }),
    });
    expect(await (await compare(origin)).json()).toMatchObject({ upstream: origin, canStage: true, revision: 0 });
    expect((await compare(null)).status).toBe(409);

    // Revocation during the head read hides even an in-flight result. The copy survives.
    const updates = await forkUpdates(app.db, grant.recipient, async () => {
      expect((await post(`${share}/${grant.recipient}/delete`, {}, owner)).status).toBe(200);
      return source.revision + 1;
    });
    expect(updates.has(copyId)).toBe(false);
    expect((await compare(origin)).status).toBe(409);
    expect(await (await compare(null)).json()).toMatchObject({ upstream: null, canStage: true });
    expect(await forkOrigin(app.db, grant.recipient, copyId)).toBeNull();
    expect(await cards()).not.toContain("Forked from");
    expect((await get(`/api/hosted/models/${modelId}/summary`, recipient)).status).toBe(404);
    const keyPage = await (await post("/connect/keys", { label: "Mechanical edits" }, recipient)).text();
    const key = keyPage.match(/data-testid="new-agent-key">(mbk_[A-Za-z0-9_-]+)<\/code>/)?.[1];
    if (!key) throw new Error("Missing test editing key");
    const session = await AgentSession.open({
      modelId: copyId, token: "local", url: `${base.replace(/^http/, "ws")}/sync?key=${key}`,
      actor: agentActor("local-user", "fork", "Fork test"), socketFactory: builtinWebSocketFactory(),
    });
    try {
      expect(await session.edit({ type: "create_level", levelId: "mechanical", name: "Mechanical", elevationMm: 3000 },
        { idempotencyKey: "add-mechanical-level" })).toMatchObject({ status: "saved" });
      expect((await app.models.head(copyId)).elements.mechanical).toBeDefined();
      expect(await app.models.head(modelId)).toEqual(source);
    } finally { session.close(); }
  } finally {
    await app.close();
    await rm(dataDir, { recursive: true, force: true });
  }
}, 60_000);
