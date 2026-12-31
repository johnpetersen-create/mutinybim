/**
 * @jest-environment node
 *
 * Who can open a hosted model, and why (#2334). Only the owner sees the list
 * and share history, or can remove a direct share from the card; team grants
 * stay read-only with role and date only, never the team's name.
 */
import { mkdtemp, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { shareByInvitation } from "../__fixtures__/invitation";
import { createApp, type App } from "../src/app";
import type { WebConfig } from "../src/config";
import type { ShareRow } from "../src/db";
import { openDb } from "../src/db";
import { openSupabaseStore } from "../src/db-supabase";
import {
  buildModelAudience,
  INVITATION_HISTORY_LIMIT,
  SHARE_HISTORY_LIMIT,
  type AnsweredInvitation,
  type AudienceInput,
  type ShareEvent,
} from "../src/model-audience";

const OWNER = { display_name: "Alex", email: "alex@example.test" };
const share = (user_id: string, created_at: string, role: ShareRow["role"] = "edit"): ShareRow =>
  ({ grant_id: `g-${user_id}`, user_id, email: `${user_id}@example.test`, display_name: user_id, role, created_at });
const answer = (id: string, answered_at: string, more: Partial<AnsweredInvitation> = {}): AnsweredInvitation =>
  ({ id, email: `${id}@example.test`, role: "view", state: "declined", created_at: "2026-12-01T00:00:00.000Z", answered_at, answered_by: null, ...more });
const event = (id: string, recorded_at: string, more: Partial<ShareEvent> = {}): ShareEvent => ({
  id,
  model_id: "plant",
  target_user_id: "bea",
  target_name: "Bea",
  target_email: "bea@example.test",
  actor_user_id: "alex",
  actor_name: "Alex",
  event_kind: "granted",
  previous_role: null,
  role: "view",
  recorded_at,
  ...more,
});
const input = (more: Partial<AudienceInput> = {}): AudienceInput =>
  ({ owner: OWNER, shares: [], teams: [], accepted: [], answered: [], open: [], shareEvents: [], fileCount: 0, ...more });

describe("the access list builder", () => {
  test("an owner-only model lists just the owner", () => {
    expect(buildModelAudience(input())).toEqual({
      ways: [{ kind: "owner", name: "Alex", email: "alex@example.test" }],
      fileCount: 0,
      shareHistory: [],
      history: [],
    });
  });

  test("a share names the accepted invitation behind it, and a share without one says so", () => {
    const bea = share("bea", "2026-12-02T10:00:00.000Z");
    const cam = share("cam", "2026-12-01T10:00:00.000Z", "view");
    const accepted = answer("i-bea", "2026-12-02T10:00:00.000Z", { state: "accepted", answered_by: "bea", email: "bea@work.test", role: "edit" });
    const { ways } = buildModelAudience(input({ shares: [bea, cam], accepted: [accepted] }));
    expect(ways.slice(1)).toEqual([
      { kind: "share", userId: "cam", name: "cam", email: "cam@example.test", role: "view", since: cam.created_at, invitation: null },
      {
        kind: "share", userId: "bea", name: "bea", email: "bea@example.test", role: "edit", since: bea.created_at,
        invitation: { email: "bea@work.test", sent: accepted.created_at, accepted: accepted.answered_at },
      },
    ]);
  });

  test("an acceptance from before the share was made again isn't credited", () => {
    const old = answer("i-old", "2026-11-01T00:00:00.000Z", { state: "accepted", answered_by: "bea" });
    const { ways } = buildModelAudience(input({ shares: [share("bea", "2026-12-05T00:00:00.000Z")], accepted: [old] }));
    expect(ways[1]).toMatchObject({ kind: "share", invitation: null });
  });

  test("accepting a later invitation without changing the grant never replaces its source", () => {
    const bea = share("bea", "2026-12-02T10:00:00.000Z");
    // On Supabase the transaction starts before the acceptance timestamp is recorded.
    const original = answer("original", "2026-12-02T10:00:00.001+00:00", { state: "accepted", answered_by: "bea" });
    const later = answer("later", "2026-12-04T00:00:00.000Z", {
      state: "accepted", answered_by: "bea", created_at: "2026-12-03T00:00:00.000Z",
    });
    const behind = (accepted: readonly AnsweredInvitation[]) => buildModelAudience(input({ shares: [bea], accepted })).ways[1];
    expect(behind([later, original])).toMatchObject({ invitation: { email: original.email } });
    expect(behind([later])).toMatchObject({ invitation: null });
  });

  test("a team grant carries its role and date and no team name", () => {
    const team = { role: "edit", created_at: "2026-12-03T00:00:00.000Z", name: "Secret structural team", id: "t-1" } as const;
    const audience = buildModelAudience(input({ teams: [team] }));
    expect(audience.ways[1]).toEqual({ kind: "team", role: "edit", since: team.created_at });
    expect(JSON.stringify(audience)).not.toContain("Secret structural team");
    expect(JSON.stringify(audience)).not.toContain("t-1");
  });

  test("invitation history is newest first and capped at 20", () => {
    const answered = Array.from({ length: 25 }, (_, i) => answer(`i-${String(i).padStart(2, "0")}`, new Date(Date.UTC(2026, 11, 1, i)).toISOString()));
    const { history } = buildModelAudience(input({ answered }));
    expect(INVITATION_HISTORY_LIMIT).toBe(20);
    expect(history).toHaveLength(20);
    expect(history[0]?.id).toBe("i-24");
    expect(history.at(-1)?.id).toBe("i-05");
  });

  test("share history is newest first and capped at 20", () => {
    const shareEvents = Array.from({ length: 25 }, (_, i) =>
      event(`e-${String(i).padStart(2, "0")}`, new Date(Date.UTC(2026, 11, 1, i)).toISOString()),
    );
    const { shareHistory } = buildModelAudience(input({ shareEvents }));
    expect(SHARE_HISTORY_LIMIT).toBe(20);
    expect(shareHistory).toHaveLength(20);
    expect(shareHistory[0]?.id).toBe("e-24");
    expect(shareHistory.at(-1)?.id).toBe("e-05");
  });

  test("a resend in the same millisecond hides the cancelled invitation regardless of id order", () => {
    const at = "2026-12-02T10:00:00.000Z";
    const email = "bea@example.test";
    const answered = [answer("z", at, { email, state: "cancelled", created_at: at })];
    const open = [{ id: "a", email, created_at: at }];
    expect(buildModelAudience(input({ answered, open })).history).toEqual([]);
  });

  test("history keeps each address's latest invitation, so re-sends and open ones don't pile up", () => {
    const at = (day: number) => `2026-12-${String(day).padStart(2, "0")}T00:00:00.000Z`;
    const answered = [
      answer("i-1", at(2), { email: "bea@example.test", state: "cancelled", created_at: at(1) }),
      answer("i-2", at(4), { email: "bea@example.test", state: "declined", created_at: at(3) }),
      answer("i-3", at(6), { email: "cam@example.test", state: "cancelled", created_at: at(5) }),
    ];
    const open = [{ id: "i-4", email: "cam@example.test", created_at: at(6) }];
    expect(buildModelAudience(input({ answered, open })).history.map((i) => i.id)).toEqual(["i-2"]);
  });
});

describe("the stores", () => {
  test("SQLite reads team grants without names, answered invitations, and owner-gated share history newest first", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "mutiny-audience-"));
    const file = path.join(dir, "accounts.sqlite");
    const store = openDb(file);
    const raw = new DatabaseSync(file);
    try {
      await store.createUser({ id: "alex", email: "alex@example.test", displayName: "Alex", passwordHash: null });
      await store.createUser({ id: "bea", email: "bea@example.test", displayName: "Bea", passwordHash: null });
      await store.createUser({ id: "cam", email: "cam@example.test", displayName: "Cam", passwordHash: null });
      await store.createModel({ id: "plant", ownerId: "alex", name: "Plant room" });
      raw.prepare("INSERT INTO teams (id, name, owner_id, created_at) VALUES ('t-1', 'Secret structural team', 'bea', '2026-12-01T00:00:00Z')").run();
      raw.prepare("INSERT INTO team_shares (model_id, team_id, role, created_at) VALUES ('plant', 't-1', 'view', '2026-12-02T00:00:00Z')").run();
      const invite = raw.prepare(`INSERT INTO model_invitations (id, model_id, email, role, token_hash, invited_by, created_at, expires_at, state, answered_by, answered_at)
        VALUES (?, 'plant', ?, 'edit', ?, 'alex', '2026-12-01T00:00:00Z', '2026-12-08T00:00:00Z', ?, ?, ?)`);
      invite.run("i-open", "open@example.test", "h0", "open", null, null);
      invite.run("i-acc", "bea@example.test", "h1", "accepted", "bea", "2026-12-03T00:00:00Z");
      invite.run("i-dec", "dee@example.test", "h2", "declined", null, "2026-12-04T00:00:00Z");
      invite.run("i-can", "cy@example.test", "h3", "cancelled", null, "2026-12-05T00:00:00Z");

      // Record share grant -> role change -> no-op role change -> removal -> no-op removal.
      expect(await store.share({ modelId: "plant", userId: "bea", role: "view", invitedBy: "alex" })).toBe(true);
      const grantId = (await store.sharesOf("plant"))[0]!.grant_id;
      expect(await store.changeShareRole("plant", "bea", "alex", grantId, "edit")).toBe(true);
      expect(await store.changeShareRole("plant", "bea", "alex", grantId, "edit")).toBe(true);
      expect(await store.unshare("plant", "bea", "alex")).toBe(true);
      expect(await store.unshare("plant", "bea", "alex")).toBe(true);

      const history = await store.shareHistoryOf("plant", "alex", 20);
      expect(history.map((e) => [e.event_kind, e.previous_role, e.role, e.target_user_id, e.actor_user_id])).toEqual([
        ["removed", "edit", null, "bea", "alex"],
        ["role_changed", "view", "edit", "bea", "alex"],
        ["granted", null, "view", "bea", "alex"],
      ]);
      // Non-owners (both previously shared and outsiders) cannot read share history.
      expect(await store.shareHistoryOf("plant", "bea", 20)).toEqual([]);
      expect(await store.shareHistoryOf("plant", "cam", 20)).toEqual([]);
      expect((await store.shareHistoryOf("plant", "alex", 2)).map((e) => e.event_kind)).toEqual(["removed", "role_changed"]);

      const teams = await store.teamGrantsOf("plant");
      expect(teams).toEqual([{ role: "view", created_at: "2026-12-02T00:00:00Z" }]);
      expect((await store.invitations.answered("plant", "alex", 20)).map((i) => [i.id, i.state])).toEqual([["i-can", "cancelled"], ["i-dec", "declined"], ["i-acc", "accepted"]]);
      expect((await store.invitations.answered("plant", "alex", 2)).map((i) => i.id)).toEqual(["i-can", "i-dec"]);
      expect(await store.invitations.answered("plant", "bea", 20)).toEqual([]);
      expect((await store.invitations.accepted("plant")).map((i) => [i.id, i.answered_by])).toEqual([["i-acc", "bea"]]);
      expect(JSON.stringify(await store.invitations.answered("plant", "alex", 20))).not.toContain("h1");
    } finally {
      raw.close();
      await store.close();
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("Supabase asks only for a team grant's role and date, reads owner-gated share history via RPC, and refuses damaged rows", async () => {
    const seen: { url: URL; body: unknown }[] = [];
    let teamRows: unknown = [{ role: "edit", created_at: "2026-12-02T00:00:00+00:00" }];
    let shareEventRows: unknown = [
      {
        id: "ev-1",
        model_id: "plant",
        target_user_id: "bea",
        target_name: "Bea",
        target_email: "bea@example.test",
        actor_user_id: "alex",
        actor_name: "Alex",
        event_kind: "removed",
        previous_role: "edit",
        role: null,
        recorded_at: "2026-12-03T00:00:00+00:00",
      },
    ];
    const store = openSupabaseStore({
      url: "https://example-project.supabase.co",
      secretKey: "test-secret",
      fetchImpl: async (request, init) => {
        const url = new URL(String(request));
        seen.push({ url, body: typeof init?.body === "string" ? JSON.parse(init.body) : null });
        if (url.pathname === "/rest/v1/team_shares") return Response.json(teamRows);
        if (url.pathname === "/rest/v1/rpc/web_model_share_events") return Response.json(shareEventRows);
        return Response.json([{
          id: "i-1", email: "dee@example.test", role: "view", state: "declined", created_at: "2026-12-01T00:00:00+00:00",
          answered_at: "2026-12-02T00:00:00+00:00", answered_by: null,
        }]);
      },
    });
    expect(await store.teamGrantsOf("plant")).toEqual([{ role: "edit", created_at: "2026-12-02T00:00:00+00:00" }]);
    expect(await store.invitations.answered("plant", "alex", 20)).toHaveLength(1);
    expect(await store.invitations.accepted("plant")).toHaveLength(1);
    expect(await store.shareHistoryOf("plant", "alex", 20)).toHaveLength(1);
    expect(Object.fromEntries(seen[0]!.url.searchParams)).toEqual({ select: "role,created_at", model_id: "eq.plant", order: "created_at.asc" });
    expect(Object.fromEntries(seen[1]!.url.searchParams)).toEqual({
      select: "id,email,role,state,created_at,answered_at,answered_by",
      model_id: "eq.plant", invited_by: "eq.alex", state: "neq.open", order: "answered_at.desc,id.desc", limit: "20",
    });
    expect(Object.fromEntries(seen[2]!.url.searchParams)).toMatchObject({ model_id: "eq.plant", state: "eq.accepted", answered_by: "not.is.null" });
    expect(seen[3]!.url.pathname).toBe("/rest/v1/rpc/web_model_share_events");
    expect(seen[3]!.body).toEqual({ p_model: "plant", p_owner: "alex", p_limit: 20 });

    teamRows = { role: "edit", created_at: "2026-12-02T00:00:00+00:00" };
    await expect(store.teamGrantsOf("plant")).rejects.toThrow(/team grants/);
    teamRows = [{ role: "edit", created_at: "not a timestamp" }];
    await expect(store.teamGrantsOf("plant")).rejects.toThrow(/team grants: row 0 is not valid/);
    teamRows = [{ role: "owner", created_at: "2026-12-02T00:00:00+00:00" }];
    await expect(store.teamGrantsOf("plant")).rejects.toThrow(/team grants: row 0 is not valid/);

    // Invalid share event shapes must fail closed.
    shareEventRows = [{
      id: "ev-bad", model_id: "plant", target_user_id: "bea", target_name: "Bea", target_email: "bea@example.test",
      actor_user_id: "alex", actor_name: "Alex", event_kind: "removed", previous_role: "edit", role: "view",
      recorded_at: "2026-12-03T00:00:00+00:00",
    }];
    await expect(store.shareHistoryOf("plant", "alex", 20)).rejects.toThrow(/share history: row 0 is not valid/);
    shareEventRows = [{
      id: "ev-bad2", model_id: "plant", target_user_id: "bea", target_name: "Bea", target_email: "bea@example.test",
      actor_user_id: "alex", actor_name: "Alex", event_kind: "role_changed", previous_role: "edit", role: "edit",
      recorded_at: "2026-12-03T00:00:00+00:00",
    }];
    await expect(store.shareHistoryOf("plant", "alex", 20)).rejects.toThrow(/share history: row 0 is not valid/);
  });
});

describe("the Share page", () => {
  let dataDir = "";
  let app: App | null = null;
  let base = "";

  beforeEach(async () => { dataDir = await mkdtemp(path.join(os.tmpdir(), "mutinybim-web-audience-")); });
  afterEach(async () => {
    await app?.close();
    app = null;
    await rm(dataDir, { recursive: true, force: true });
  });

  async function start(): Promise<App> {
    const config = (port: number): WebConfig => ({ port, host: "127.0.0.1", origin: `http://127.0.0.1:${port}`, dataDir, modelLimit: 5, signupOpen: true, providers: [], quote: null, secure: false });
    const probe = createApp(config(0), { editor: false });
    await probe.listen();
    const port = (probe.server.address() as AddressInfo).port;
    await probe.close();
    app = createApp(config(port), { editor: false });
    await app.listen();
    base = `http://127.0.0.1:${port}`;
    return app;
  }
  const post = (pathname: string, form: Record<string, string>, cookie: string, extraHeaders: Record<string, string> = {}) => fetch(
    `${base}${pathname}`,
    {
      method: "POST",
      redirect: "manual",
      headers: { origin: base, cookie, "content-type": "application/x-www-form-urlencoded", ...extraHeaders },
      body: new URLSearchParams(form).toString(),
    },
  );
  const get = (pathname: string, cookie: string) => fetch(`${base}${pathname}`, { redirect: "manual", headers: { cookie } });
  async function signUp(email: string, name: string): Promise<string> {
    const response = await post("/signup", { name, email, password: "correct-horse" }, "");
    const raw = response.headers.getSetCookie().find((c) => c.startsWith("mutinybim_session="));
    if (!raw) throw new Error("no session cookie");
    return raw.split(";")[0] ?? "";
  }

  test("an owner who becomes an editor during a Share page read gets no audience or share history", async () => {
    const a = await start();
    const alex = await signUp("alex@example.test", "Alex");
    const bea = await signUp("bea@example.test", "Bea");
    const owner = (await a.db.userByEmail("alex@example.test"))!.id;
    const recipient = (await a.db.userByEmail("bea@example.test"))!.id;
    await a.db.createModel({ id: "plant", ownerId: owner, name: "Plant room" });
    await shareByInvitation(base, dataDir, { owner: alex, recipient: bea, modelId: "plant", email: "bea@example.test", role: "view" });
    expect(await a.db.transfers.offer("handover", "plant", owner, recipient, "edit")).toMatchObject({ state: "open" });
    const grants = a.db.teamGrantsOf.bind(a.db);
    jest.spyOn(a.db, "teamGrantsOf").mockImplementationOnce(async (id) => {
      expect(await a.db.transfers.respond("handover", recipient, "accept", 5)).toMatchObject({ state: "accepted" });
      return grants(id);
    });
    const reply = await get("/models/plant/share", alex);
    expect((await a.db.accessTo(owner, "plant"))?.access).toBe("edit");
    expect(reply.status).toBe(403);
    const page = await reply.text();
    expect(page).not.toContain("who-can-open");
    expect(page).not.toContain("share-history");
    expect(page).not.toContain("bea@example.test");
    expect(await (await get("/models/plant/share", bea)).text()).toContain("who-can-open");
  });

  test("the owner sees each way in, share history, and a card Remove action on direct shares only; non-owners get no access list or history", async () => {
    const a = await start();
    const alex = await signUp("alex@example.test", "Alex");
    const bea = await signUp("bea@example.test", "Bea");
    const owner = (await a.db.userByEmail("alex@example.test"))!.id;
    const beaId = (await a.db.userByEmail("bea@example.test"))!.id;
    await a.db.createModel({ id: "plant", ownerId: owner, name: "Plant room" });
    await shareByInvitation(base, dataDir, { owner: alex, recipient: bea, modelId: "plant", email: "bea@example.test", role: "view" });
    const raw = new DatabaseSync(path.join(dataDir, "accounts.sqlite"));
    try {
      raw.prepare("INSERT INTO teams (id, name, owner_id, created_at) VALUES ('t-1', 'Secret structural team', ?, '2026-12-01T00:00:00Z')").run(owner);
      raw.prepare("INSERT INTO team_shares (model_id, team_id, role, created_at) VALUES ('plant', 't-1', 'edit', '2026-12-02T00:00:00Z')").run();
    } finally { raw.close(); }
    await a.db.files.record({
      modelId: "plant", createdBy: owner, kind: "issued_set", name: "Issued for permit", contentType: "application/pdf", sizeBytes: 12,
      sha256: "abc", revision: 1, createdAt: "2026-12-03T00:00:00.000Z", storageKey: `${owner}/sets/plant.pdf`,
    });

    for (const scheme of ["light", "dark"]) {
      expect((await post("/settings/scheme", { scheme }, alex)).status).toBe(303);
      const reply = await get("/models/plant/share", alex);
      expect(reply.status).toBe(200);
      const page = await reply.text();
      expect(page).toContain(`data-mutiny-scheme="${scheme}"`);
      const card = page.slice(page.indexOf('data-testid="who-can-open"'));
      expect(card).toContain("Who can open this model");
      expect(card.match(/data-way="(\w+)"/g)).toEqual(['data-way="owner"', 'data-way="share"', 'data-way="team"']);
      expect(card).toContain("Personal share since");
      expect(card).toContain("Accepted an invitation to bea@example.test");
      expect(card).toContain("Everyone listed can download this model&#x27;s 1 stored file");
      // Direct share row has a Remove form; team row is read-only and never shows the team name.
      const shareRow = card.slice(card.indexOf('data-way="share"'), card.indexOf('data-way="team"'));
      expect(shareRow).toContain(`action="/models/plant/share/${beaId}/delete"`);
      expect(shareRow).toContain("Remove");
      const teamRow = card.slice(card.indexOf('data-way="team"'), card.indexOf('data-testid="download-reach"'));
      expect(teamRow).not.toContain("/delete");
      expect(teamRow).not.toContain("Remove");
      expect(teamRow).toContain('href="/organizations"');
      // Share history records the initial grant.
      expect(card).toContain('data-testid="share-history"');
      expect(card).toContain('data-event="granted"');
      expect(card).toContain("Shared as View only by Alex");
      // The organizations card above names the owner's own team; this card must not.
      expect(card).not.toContain("Secret structural team");
    }

    const teams = jest.spyOn(a.db, "teamGrantsOf");
    const accepted = jest.spyOn(a.db.invitations, "accepted");
    const answered = jest.spyOn(a.db.invitations, "answered");
    const shareHistory = jest.spyOn(a.db, "shareHistoryOf");
    const viewer = await get("/models/plant/share", bea);
    expect(viewer.status).toBe(200);
    const inviteOnly = await viewer.text();
    expect(inviteOnly).toContain("Invite someone");
    expect(inviteOnly).not.toContain("who-can-open");
    expect(inviteOnly).not.toContain("share-history");
    expect(inviteOnly).not.toContain("alex@example.test");
    expect(inviteOnly).not.toContain("Secret structural team");
    expect(teams).not.toHaveBeenCalled();
    expect(accepted).not.toHaveBeenCalled();
    expect(answered).not.toHaveBeenCalled();
    expect(shareHistory).not.toHaveBeenCalled();
  });

  test("changing a role and removing a share from the access card revokes access and records full history in order", async () => {
    const a = await start();
    const alex = await signUp("alex@example.test", "Alex");
    const bea = await signUp("bea@example.test", "Bea");
    const cam = await signUp("cam@example.test", "Cam");
    const owner = (await a.db.userByEmail("alex@example.test"))!.id;
    const beaId = (await a.db.userByEmail("bea@example.test"))!.id;
    await a.db.createModel({ id: "plant", ownerId: owner, name: "Plant room" });

    // 1. Grant Bea view access via invitation.
    await shareByInvitation(base, dataDir, { owner: alex, recipient: bea, modelId: "plant", email: "bea@example.test", role: "view" });
    expect((await get("/models/plant/share", bea)).status).toBe(200);

    // 2. Change Bea's role view -> edit.
    const grantId = (await a.db.sharesOf("plant"))[0]!.grant_id;
    const roleChanged = await post(`/models/plant/share/${beaId}/role`, { grant_id: grantId, role: "edit" }, alex);
    expect(roleChanged.status).toBe(200);
    const afterRolePage = await roleChanged.text();
    const afterRoleCard = afterRolePage.slice(afterRolePage.indexOf('data-testid="who-can-open"'));
    expect(afterRoleCard.match(/data-event="(\w+)"/g)).toEqual(['data-event="role_changed"', 'data-event="granted"']);
    expect(afterRoleCard).toContain("Role changed from View only to Can edit by Alex");

    // 3. Non-owner (editor Bea) and outsider (Cam) cannot remove the share; CSRF cross-site POST is rejected.
    expect((await post(`/models/plant/share/${beaId}/delete`, {}, bea)).status).toBe(403);
    expect((await post(`/models/plant/share/${beaId}/delete`, {}, cam)).status).toBe(404);
    expect((await post(`/models/plant/share/${beaId}/delete`, {}, alex, { origin: "https://evil.example" })).status).toBe(403);
    expect((await post(`/models/plant/share/${beaId}/delete`, {}, alex, { "sec-fetch-site": "cross-site" })).status).toBe(403);
    // Bea still has her share and no removed event was recorded.
    expect(await a.db.sharesOf("plant")).toHaveLength(1);
    expect((await a.db.shareHistoryOf("plant", owner, 20)).map((e) => e.event_kind)).toEqual(["role_changed", "granted"]);

    // 4. Extract the Remove action directly from the WhoCanOpenCard and submit it as the owner.
    const removeFormMatch = afterRoleCard.match(/data-way="share"[\s\S]*?(<form\b[^>]*>)/);
    expect(removeFormMatch?.[1]).toContain('method="post"');
    const removeActionMatch = removeFormMatch?.[1]?.match(/action="([^"]+)"/);
    expect(removeActionMatch?.[1]).toBe(`/models/plant/share/${beaId}/delete`);
    const removed = await post(removeActionMatch![1]!, {}, alex);
    expect(removed.status).toBe(200);
    const afterRemovePage = await removed.text();
    const afterRemoveCard = afterRemovePage.slice(afterRemovePage.indexOf('data-testid="who-can-open"'));
    // Bea is gone from access-ways, cannot open the model, and share-history shows removed -> role_changed -> granted.
    expect(afterRemoveCard.match(/data-way="(\w+)"/g)).toEqual(['data-way="owner"']);
    expect(afterRemoveCard.match(/data-event="(\w+)"/g)).toEqual(['data-event="removed"', 'data-event="role_changed"', 'data-event="granted"']);
    expect(afterRemoveCard).toContain("Removed (Can edit) by Alex");
    expect(afterRemoveCard).toContain("Role changed from View only to Can edit by Alex");
    expect(afterRemoveCard).toContain("Shared as View only by Alex");
    expect((await get("/models/plant/share", bea)).status).toBe(404);
    expect(await a.db.accessTo(beaId, "plant")).toBeNull();
  });
});
