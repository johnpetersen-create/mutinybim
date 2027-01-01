/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { openDb } from "../src/db";
import { openSupabaseStore } from "../src/db-supabase";
import { migrateSqliteToSupabase } from "../src/migrate-sqlite";

const before = "2026-11-01T00:00:00.000Z";
const created = "2026-12-01T00:00:00.000Z";
const reason = "This project was commissioned and paid for by our firm.";

async function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "company-recovery-"));
  const sqlitePath = join(dir, "accounts.sqlite");
  const db = openDb(sqlitePath);
  const sql = new DatabaseSync(sqlitePath);
  sql.exec("PRAGMA foreign_keys=ON");
  for (const id of ["primary", "second", "third", "creator", "admin", "visitor"]) {
    const email = id + "@design.example";
    await db.createUser({ id, email, displayName: id, passwordHash: null });
    await db.confirmEmail(id, email);
  }
  sql.prepare("INSERT INTO teams(id,name,owner_id,created_at) VALUES ('firm','Firm','primary',?)").run(before);
  for (const id of ["second", "third", "creator", "admin"]) {
    sql.prepare("INSERT INTO team_members(team_id,user_id,role,created_at) VALUES ('firm',?,'member',?)").run(id, before);
  }
  sql.exec("INSERT INTO organization_permissions(team_id,user_id,permission) VALUES ('firm','admin','admin')");
  const coOwner = (id: string) => sql.prepare("INSERT INTO organization_co_owners(team_id,user_id,granted_at) VALUES ('firm',?,?)")
    .run(id, "2026-12-27T00:00:00.000Z");
  coOwner("second");
  await db.reserveCreation({ owner_id: "creator", creation_key: "receipt", model_id: "plan", name: "Plan", starter: "blank",
    state: "reserved", starter_hash: "a".repeat(64), audience: { organization_id: "firm", organization_role: "edit" } }, 2);
  await db.finishCreation("creator", "receipt", "ready");
  const dates = (stamp: string) => {
    sql.prepare("UPDATE models SET created_at=?").run(stamp);
    sql.prepare("UPDATE team_shares SET created_at=?").run(stamp);
  };
  dates(created);
  const { recoveries, recover } = db.companyModels;
  const act = (actor: string, id: string, action: "request" | "decline" | "approve" | "cancel", limit = 1, previous?: string) =>
    recover(actor, "plan", "firm", "creator", id, action, action === "request" ? reason : null, limit, previous);
  const close = async () => {
    await db.close();
    sql.close();
    rmSync(dir, { recursive: true, force: true });
  };
  return { sql, db, sqlitePath, coOwner, dates, recover, recoveries, act, close };
}

test("two current owners including the primary approve only the attested model, preserving grants and audit", async () => {
  const { db, sql, coOwner, act, recover, recoveries, close } = await fixture();
  try {
    coOwner("third");
    const request = randomUUID();
    const [card] = await recoveries("second");
    expect(card).toMatchObject({ modelId: "plan", organization: "firm", ownerId: "creator", custodianId: "primary",
      state: "eligible", canRequest: true, canDecide: false, canCancel: false, requestId: null });
    expect(await db.organizations.change("primary", { team: "firm", action: "remove", person: "second", since: before })).toBe(false);
    expect(await db.share({ modelId: "plan", invitedBy: "creator", userId: "visitor", role: "view" })).toBe(true);
    for (const actor of ["visitor", "creator", "admin"]) {
      expect(await recoveries(actor, "plan")).toEqual([]);
      expect(await act(actor, request, "request")).toBe(false);
    }
    for (const invalid of ["short", "x".repeat(501), reason + "\nnext", " " + reason]) {
      expect(await recover("second", "plan", "firm", "creator", request, "request", invalid, 1)).toBe(false);
    }
    expect(await act("second", request, "request", 0)).toBe(false);
    expect(await act("second", request, "request")).toBe(true);
    expect(await act("primary", randomUUID(), "request")).toBe(false);
    expect(await recoveries("primary")).toMatchObject([{ state: "pending", reason, requestedBy: "second", canDecide: true }]);
    expect(await recoveries("second")).toMatchObject([{ state: "pending", canCancel: true, canDecide: false }]);
    for (const actor of ["admin", "second", "third", "visitor"]) expect(await act(actor, request, "approve")).toBe(false);
    expect(await act("primary", request, "cancel")).toBe(false);
    expect(await act("primary", request, "approve", 0)).toBe(false);
    expect(await act("primary", randomUUID(), "approve")).toBe(false);
    expect(await recover("primary", "plan", "firm", "visitor", request, "approve", null, 1)).toBe(false);
    expect(await db.companyModels.read("primary", "plan")).toBeNull();
    expect(await act("primary", request, "approve")).toBe(true);
    expect(await act("primary", request, "approve")).toBe(false);
    expect(await recoveries("second")).toMatchObject([{ state: "recovered", reason, requestId: request, requestedBy: "second",
      decidedBy: "primary", canRequest: false, canCancel: false, canDecide: false }]);
    expect(await db.companyModels.read("second", "plan")).toMatchObject({ team: "firm", creatorId: "creator", canManage: true });
    expect((await db.accessTo("visitor", "plan"))?.access).toBe("view");
    expect((await db.accessTo("creator", "plan"))?.access).toBe("edit");
    expect(await db.deleteModel("plan", "primary")).toBe(true);
    expect(sql.prepare("SELECT request_id,reason,state FROM company_model_recoveries").get())
      .toMatchObject({ request_id: request, reason, state: "recovered" });
  } finally { await close(); }
});

test("a request expires after seven days or role loss, and restored rights cannot replay it", async () => {
  const { sql, act, coOwner, recoveries, close, sqlitePath } = await fixture();
  try {
    const one = randomUUID(), two = randomUUID(), three = randomUUID(), four = randomUUID();
    expect(await act("primary", one, "request")).toBe(true);
    expect(await act("second", one, "decline")).toBe(true);
    expect(await act("primary", one, "request", 1, one)).toBe(false);
    expect(await act("primary", two, "request")).toBe(false);
    expect(await act("primary", two, "request", 1, one)).toBe(true);
    expect(await act("primary", two, "cancel")).toBe(true);
    expect(await act("primary", three, "request", 1, one)).toBe(false);
    expect(await act("primary", three, "request", 1, two)).toBe(true);
    const [pending] = await recoveries("second");
    const expires = Date.parse(pending!.expiresAt!);
    expect(expires - Date.parse(pending!.requestedAt!)).toBe(7 * 86400000);
    const clock = jest.spyOn(Date, "now").mockReturnValue(expires);
    try {
      expect(await recoveries("second")).toMatchObject([{ state: "expired", canDecide: false }]);
      expect(await act("second", three, "approve")).toBe(false);
    } finally { clock.mockRestore(); }
    sql.exec("DELETE FROM organization_co_owners");
    expect(await recoveries("second")).toEqual([]);
    coOwner("second");
    expect(await act("second", three, "approve")).toBe(false);
    expect(await act("primary", four, "request", 1, three)).toBe(true);
    sql.exec("UPDATE team_shares SET role='view'; UPDATE team_shares SET role='edit'");
    expect(await act("second", four, "approve")).toBe(false);
    sql.exec("DELETE FROM organization_co_owners");
    expect(sql.prepare("SELECT state FROM company_model_recoveries ORDER BY rowid").all().map(r => r.state))
      .toEqual(["declined", "cancelled", "expired", "expired"]);
    await expect(migrateSqliteToSupabase({ sqlitePath, supabaseUrl: "https://test.invalid", secretKey: "test",
      fetchImpl: async () => { throw new Error("must not contact database"); } })).rejects.toThrow(/recovery history/);
  } finally { await close(); }
});

test("pending decisions precede available models until answered", async () => {
  const { db, dates, act, recoveries, close } = await fixture();
  try {
    await db.reserveCreation({ owner_id: "creator", creation_key: "other", model_id: "alpha", name: "Alpha", starter: "blank",
      state: "reserved", starter_hash: "a".repeat(64), audience: { organization_id: "firm", organization_role: "edit" } }, 2);
    await db.finishCreation("creator", "other", "ready");
    dates(created);
    const id = randomUUID();
    expect(await act("primary", id, "request")).toBe(true);
    expect((await recoveries("second")).map(row => row.modelId)).toEqual(["plan", "alpha"]);
    expect(await act("second", id, "decline")).toBe(true);
    expect((await recoveries("second")).map(row => row.modelId)).toEqual(["alpha", "plan"]);
  } finally { await close(); }
});

test("a revoked fork cannot become a legacy company claim", async () => {
  const { db, recoveries, close } = await fixture();
  try {
    await db.share({ modelId: "plan", invitedBy: "creator", userId: "visitor", role: "edit" });
    const pin = { modelId: "plan", id: "pin", ownerId: "creator", recipientId: "visitor", revision: 5,
      grantId: (await db.sharesOf("plan"))[0]!.grant_id };
    expect(await db.forks!.set(pin, true)).toBe(true);
    expect(await db.forks!.set(pin, false)).toBe(true);
    expect(await recoveries("primary")).toEqual([]);
  } finally { await close(); }
});

test("a failure during binding rolls back the owner change and the decision together", async () => {
  const { db, sql, act, recoveries, close } = await fixture();
  try {
    const id = randomUUID();
    expect(await act("primary", id, "request")).toBe(true);
    sql.exec("CREATE TRIGGER fail_binding BEFORE INSERT ON company_models BEGIN SELECT RAISE(ABORT,'failed binding'); END");
    await expect(act("second", id, "approve")).rejects.toThrow("failed binding");
    expect((await db.modelById("plan"))?.owner_id).toBe("creator");
    expect(await recoveries("second")).toMatchObject([{ state: "pending", decidedBy: null }]);
    sql.exec("DROP TRIGGER fail_binding");
    expect(await act("second", id, "approve")).toBe(true);
    expect(await recoveries("primary")).toMatchObject([{ state: "recovered", decidedBy: "second" }]);
  } finally { await close(); }
});

test("recovery excludes newer models, later shares and transfers", async () => {
  const { db, sql, recoveries, dates, close } = await fixture();
  try {
    const empty = async () => expect(await recoveries("primary")).toEqual([]);
    dates("2027-01-01T03:43:27.000Z");
    await empty();
    dates(created);
    sql.prepare("UPDATE team_shares SET created_at=?").run("2026-12-01T00:00:01.000Z");
    await empty();
    dates(created);
    expect(await recoveries("primary")).toHaveLength(1);
    await db.share({ modelId: "plan", invitedBy: "creator", userId: "visitor", role: "edit" });
    expect(await db.transfers.offer("transfer", "plan", "creator", "visitor", "edit")).toMatchObject({ state: "open" });
    await empty();
  } finally { await close(); }
});

test.each([
  "UPDATE team_members SET created_at='2026-12-01T00:00:00.000Z' WHERE user_id='second'",
  "UPDATE team_members SET created_at='2026-12-31T00:00:00.000Z' WHERE user_id='creator'",
  "UPDATE users SET email_confirmed_at=NULL WHERE id='primary'",
  "UPDATE users SET email='external@client.example' WHERE id='second'; UPDATE users SET email_confirmed_at='2026-12-01'",
  "UPDATE users SET email=id||'@gmail.com'; UPDATE users SET email_confirmed_at='2026-12-01'",
  "UPDATE team_shares SET shared_by='admin'",
  "UPDATE model_creations SET organization_role='view'",
  "DELETE FROM model_creations",
  "DELETE FROM organization_co_owners",
])("recovery refuses a changed prerequisite (%s)", async statement => {
  const { sql, recoveries, close } = await fixture();
  try {
    expect(await recoveries("primary")).toHaveLength(1);
    sql.exec(statement);
    expect(await recoveries("primary")).toEqual([]);
  } finally { await close(); }
});

const initialVersion = "00000000-0000-4000-8000-000000000000";

test("only confirmed owners choose the primary contact and enrollment controls direct recovery", async () => {
  const { db, sql, close } = await fixture();
  try {
    const { setOwnerSettings: set, read } = db.organizations;
    const initial = (await read("second")).groups[0]!;
    expect(initial).toMatchObject({ owner: "primary", primaryOwnerId: "primary", ownerRecoveryAvailable: false,
      ownerRecovery: false, settingsVersion: initialVersion, owners: [{ id: "primary" }, { id: "second" }] });
    expect(await set("second", "firm", "second", true, initialVersion)).toBe(false);
    expect(await set("second", "firm", "admin", false, initialVersion)).toBe(false);
    for (const actor of ["visitor", "creator", "admin"]) {
      expect(await set(actor, "firm", "second", false, initialVersion)).toBe(false);
      expect((await read(actor)).groups[0]?.owners ?? []).toEqual([]);
    }
    expect(await set("primary", "firm", "second", false, initialVersion)).toBe(true);
    expect((await read("creator")).groups[0]).toMatchObject({ owner: "second", primaryOwner: "second" });
    expect(await db.organizations.change("primary", { action: "invite", team: "firm",
      invitations: [{ id: randomUUID(), email: "visitor@design.example" }] })).toBe(true);
    expect((await read("visitor")).inbox[0]?.owner).toBe("second");
    expect(await db.companyModels.custodian("second", "firm")).toBe("primary");
    expect((await db.modelById("plan"))?.owner_id).toBe("creator");
    expect(await set("primary", "firm", "primary", false, initialVersion)).toBe(false);
    sql.exec("INSERT INTO organization_owner_recovery_access(team_id) VALUES ('firm')");
    const version = (await read("second")).groups[0]!.settingsVersion!;
    expect(await set("second", "firm", "second", true, version)).toBe(true);
    const row = (await read("primary")).groups[0]!;
    expect(row).toMatchObject({ primaryOwnerId: "second", ownerRecoveryAvailable: true, ownerRecovery: true });
    sql.exec("DELETE FROM organization_owner_recovery_access; INSERT INTO organization_owner_recovery_access(team_id) VALUES ('firm')");
    expect((await read("primary")).groups[0]?.ownerRecovery).toBe(false);
    expect(await set("primary", "firm", "primary", true, row.settingsVersion!)).toBe(false);
    sql.exec("DELETE FROM organization_co_owners");
    expect((await read("primary")).groups[0]?.primaryOwnerId).toBe("primary");
    expect((await read("second")).groups[0]?.settingsVersion).toBeNull();
  } finally { await close(); }
});

test.each(["primary", "second"])("owner %s can recover directly with a new audit entry and preserve custody", async actor => {
  const { db, sql, close, recoveries, act } = await fixture();
  try {
    const { recoverByOwner: move } = db.companyModels;
    const prior = randomUUID(), id = randomUUID();
    expect(await act(actor, prior, "request")).toBe(true);
    sql.exec("INSERT INTO organization_owner_recovery_access(team_id) VALUES ('firm')");
    expect(await db.organizations.setOwnerSettings(actor, "firm", "second", true, initialVersion)).toBe(true);
    const card = (await recoveries(actor, "plan"))[0]!;
    const version = card.settingsVersion!;
    expect(card).toMatchObject({ state: "pending", canRecover: true, direct: false, canDecide: false });
    for (const user of [actor === "primary" ? "second" : "primary", "admin", "creator", "visitor"]) {
      expect(await move(user, "plan", "firm", "creator", id, reason, 1, prior, version)).toBe(false);
    }
    expect(await move(actor, "plan", "firm", "creator", id, reason, 1, null, version)).toBe(false);
    expect(await move(actor, "plan", "firm", "creator", id, reason, 1, prior, initialVersion)).toBe(false);
    expect(await move(actor, "plan", "firm", "creator", prior, reason, 1, prior, version)).toBe(false);
    expect(await move(actor, "plan", "firm", "creator", id, reason, 0, prior, version)).toBe(false);
    expect(await move(actor, "plan", "firm", "creator", id, "short", 1, prior, version)).toBe(false);
    sql.exec("CREATE TRIGGER fail_binding BEFORE INSERT ON company_models BEGIN SELECT RAISE(ABORT,'failed binding'); END");
    await expect(move(actor, "plan", "firm", "creator", id, reason, 1, prior, version)).rejects.toThrow("failed binding");
    expect(await recoveries(actor)).toMatchObject([{ state: "pending", requestId: prior }]);
    sql.exec("DROP TRIGGER fail_binding");
    expect(await move(actor, "plan", "firm", "creator", id, reason, 1, prior, version)).toBe(true);
    expect(await move(actor, "plan", "firm", "creator", id, reason, 1, prior, version)).toBe(false);
    expect(await act(actor, prior, "approve")).toBe(false);
    expect(sql.prepare("SELECT state,decided_by FROM company_model_recoveries WHERE request_id=?").get(prior))
      .toMatchObject({ state: "cancelled", decided_by: actor });
    expect(await recoveries("second")).toMatchObject([{ direct: true, requestedBy: actor, requestId: id, reason,
      canRecover: false, canRequest: false, canDecide: false, decidedBy: null, decidedAt: null, expiresAt: null, state: "recovered" }]);
    expect((await db.modelById("plan"))?.owner_id).toBe("primary");
    expect((await db.accessTo("creator", "plan"))?.access).toBe("edit");
    expect(await db.companyModels.read("second", "plan")).toMatchObject({ canManage: true, creatorId: "creator", team: "firm" });
  } finally { await close(); }
});

test("direct recovery with a sole owner still requires the original grant and enrollment", async () => {
  const { db, sql, close, recoveries } = await fixture();
  try {
    sql.exec("DELETE FROM organization_co_owners; INSERT INTO organization_owner_recovery_access(team_id) VALUES ('firm')");
    expect(await recoveries("primary")).toEqual([]);
    const version = (await db.organizations.read("primary")).groups[0]!.settingsVersion!;
    expect(version).not.toBe(initialVersion);
    expect(await db.organizations.setOwnerSettings("primary", "firm", "primary", true, initialVersion)).toBe(false);
    expect(await db.organizations.setOwnerSettings("primary", "firm", "primary", true, version)).toBe(true);
    const [row] = await recoveries("primary");
    expect(row).toMatchObject({ canRecover: true, canRequest: false });
    const move = () => db.companyModels.recoverByOwner("primary", "plan", "firm", "creator", randomUUID(), reason,
      1, null, row!.settingsVersion!);
    sql.exec("UPDATE team_shares SET role='view'");
    expect(await move()).toBe(false);
    sql.exec("UPDATE team_shares SET role='edit'");
    expect(await move()).toBe(true);
  } finally { await close(); }
});

test("co-owners cannot recover each other's work, and revocation invalidates a pending preview", async () => {
  const { db, sql, close, recoveries, coOwner } = await fixture();
  try {
    sql.exec("INSERT INTO organization_owner_recovery_access(team_id) VALUES ('firm')");
    expect(await db.organizations.setOwnerSettings("second", "firm", "second", true, initialVersion)).toBe(true);
    const [row] = await recoveries("second");
    expect(row?.canRecover).toBe(true);
    const move = () => db.companyModels.recoverByOwner("second", "plan", "firm", "creator", randomUUID(), reason,
      1, null, row!.settingsVersion!);
    coOwner("creator");
    expect(await move()).toBe(false);
    sql.exec("DELETE FROM organization_co_owners WHERE user_id='creator'");
    expect(await move()).toBe(false);
    expect((await db.organizations.read("second")).groups[0]?.ownerRecovery).toBe(false);
    expect(sql.prepare("SELECT source,actor_id FROM organization_owner_events ORDER BY rowid").all())
      .toEqual([{ source: "owner", actor_id: "second" }, { source: "revocation", actor_id: null }]);
  } finally { await close(); }
});

test("a declined request cannot be bypassed through a new request or cancellation", async () => {
  const { db, sql, close, recoveries, act } = await fixture();
  try {
    sql.exec("INSERT INTO organization_owner_recovery_access(team_id) VALUES ('firm')");
    expect(await db.organizations.setOwnerSettings("second", "firm", "second", true, initialVersion)).toBe(true);
    const [row] = await recoveries("primary");
    const version = row!.settingsVersion!;
    const move = (prior: string | null) => db.companyModels.recoverByOwner("second", "plan", "firm", "creator",
      randomUUID(), reason, 1, prior, version);
    const prior = randomUUID();
    expect(await act("primary", prior, "request")).toBe(true);
    expect(await act("second", prior, "decline")).toBe(true);
    expect(await move(prior)).toBe(false);
    const next = randomUUID();
    expect(await act("second", next, "request", 1, prior)).toBe(true);
    expect(await move(next)).toBe(false);
    expect(await act("second", next, "cancel")).toBe(true);
    expect(await move(next)).toBe(false);
  } finally { await close(); }
});

test("hosted recovery adapter pins all parties and denies a missing RPC", async () => {
  const calls: unknown[] = [];
  const db = openSupabaseStore({ url: "https://studio.example.test", secretKey: "test",
    fetchImpl: async (url, init) => {
      calls.push({ rpc: String(url).split("/").pop(), args: JSON.parse(String(init?.body)) });
      return Response.json(null);
    },
  });
  const id = randomUUID();
  expect(await db.companyModels.recoveries("owner")).toEqual([]);
  expect(await db.companyModels.recover("owner", "plan", "firm", "creator", id, "request", reason, 1)).toBe(false);
  const prior = randomUUID();
  expect(await db.companyModels.recover("owner", "plan", "firm", "creator", id, "request", reason, 1, prior)).toBe(false);
  const version = randomUUID();
  expect(await db.organizations.setOwnerSettings("owner", "firm", "second", true, version)).toBe(false);
  expect(await db.companyModels.recoverByOwner("owner", "plan", "firm", "creator", id, reason, 1, prior, version)).toBe(false);
  expect(calls).toEqual([
    { rpc: "web_company_recoveries", args: { p_actor: "owner", p_model: null } },
    { rpc: "web_recover_company_model", args: { p_actor: "owner", p_model: "plan", p_team: "firm", p_owner: "creator",
      p_request: id, p_action: "request", p_reason: reason, p_limit: 1, p_previous: null } },
    { rpc: "web_recover_company_model", args: { p_actor: "owner", p_model: "plan", p_team: "firm", p_owner: "creator",
      p_request: id, p_action: "request", p_reason: reason, p_limit: 1, p_previous: prior } },
    { rpc: "web_set_owner_settings", args: { p_actor: "owner", p_team: "firm", p_primary: "second",
      p_recovery: true, p_previous: version } },
    { rpc: "web_recover_by_owner", args: { p_actor: "owner", p_model: "plan", p_team: "firm", p_owner: "creator",
      p_request: id, p_reason: reason, p_limit: 1, p_previous: prior, p_version: version } },
  ]);
});
