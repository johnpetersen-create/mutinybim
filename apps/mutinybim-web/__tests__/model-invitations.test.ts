/**
 * @jest-environment node
 *
 * Invitations to a native hosted model (#26, closes #27). The sender names an
 * address and always gets the same reply; nothing is shared until an account
 * whose confirmed address matches accepts, while the inviter has sufficient
 * access. With mail off the sender copies a one-time link; with mail on it is
 * emailed. Only the link's digest is kept.
 */
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { promisify } from "node:util";
import { confirmAddress, shareByInvitation } from "../__fixtures__/invitation";
import { createApp, type App, type AppOptions } from "../src/app";
import type { WebConfig } from "../src/config";
import { openDb } from "../src/db";
import { openSupabaseStore } from "../src/db-supabase";
import { invitationMail, oneLine, type Mail, type Mailer } from "../src/mailer";
import { migrateSqliteToSupabase } from "../src/migrate-sqlite";
import type { Fetch } from "../src/oauth";
import { digest, hashPassword } from "../src/secrets";

let dataDir = "";
let app: App | null = null;
let base = "";

async function start(extra: Partial<WebConfig> = {}, more: AppOptions = {}): Promise<App> {
  const config = (port: number): WebConfig => ({ port, host: "127.0.0.1", origin: `http://127.0.0.1:${port}`, dataDir, modelLimit: 5, signupOpen: true, providers: [], quote: null, secure: false, ...extra });
  const probe = createApp(config(0), { editor: false, ...more });
  await probe.listen();
  const port = (probe.server.address() as AddressInfo).port;
  await probe.close();
  app = createApp(config(port), { editor: false, ...more });
  await app.listen();
  base = `http://127.0.0.1:${port}`;
  return app;
}

function recordingMailer(): Mailer & { readonly sent: Mail[] } {
  const sent: Mail[] = [];
  return { sent, async send(mail) { sent.push(mail); } };
}

function post(pathname: string, form: Record<string, string> | URLSearchParams, cookie = ""): Promise<Response> {
  return fetch(`${base}${pathname}`, { method: "POST", redirect: "manual", headers: { origin: base, cookie, "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(form).toString() });
}

function get(pathname: string, cookie = ""): Promise<Response> {
  return fetch(`${base}${pathname}`, { redirect: "manual", headers: { cookie } });
}

async function signUp(email: string, name: string): Promise<string> {
  const response = await post("/signup", { name, email, password: "correct-horse" });
  expect(response.status).toBe(303);
  const list = typeof response.headers.getSetCookie === "function" ? response.headers.getSetCookie() : [];
  const raw = list.find((c) => c.startsWith("mutinybim_session="));
  if (!raw) throw new Error("no session cookie");
  return raw.split(";")[0] ?? "";
}

async function signUpOwner(email: string, name: string): Promise<string> {
  const cookie = await signUp(email, name);
  confirmAddress(dataDir, email);
  return cookie;
}

async function makeModel(cookie: string, name: string, audience?: string): Promise<string> {
  const response = await post("/models", { name, start: "blank", ...(audience && { audience }) }, cookie);
  const id = response.headers.get("location")?.match(/^\/m\/([a-z0-9-]+)/)?.[1];
  if (!id) throw new Error(`making ${name} answered ${response.status}`);
  return id;
}

async function idOf(email: string): Promise<string> {
  const id = (await app?.db.userByEmail(email))?.id;
  if (!id) throw new Error(`no account for ${email}`);
  return id;
}

const LINK = /value="(http:\/\/127\.0\.0\.1:\d+\/invitations\/([A-Za-z0-9_-]{20,80}))"/;

/** The token from a mail-off reply's one-time link. */
function linkToken(page: string): string {
  const token = page.match(LINK)?.[2];
  if (!token) throw new Error("the reply showed no invitation link");
  return token;
}

/** A page with the parts that name the address, model, link or ids replaced, to compare two replies' shape. */
function shape(page: string, ...names: string[]): string {
  let out = page.replace(LINK, 'value="LINK"').replace(/\/invitations\/[A-Za-z0-9_-]{20,80}/g, "/invitations/TOKEN")
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, "UUID")
    .replace(/expires [^<]+</g, "expires WHEN<");
  for (const n of names) out = out.split(n).join("NAME");
  return out;
}

function rows(sql: string, ...params: string[]): Record<string, unknown>[] {
  const db = new DatabaseSync(path.join(dataDir, "accounts.sqlite"));
  try { return db.prepare(sql).all(...params) as Record<string, unknown>[]; } finally { db.close(); }
}

function exec(sql: string, ...params: string[]): void {
  const db = new DatabaseSync(path.join(dataDir, "accounts.sqlite"));
  try { db.prepare(sql).run(...params); } finally { db.close(); }
}

beforeEach(async () => {
  dataDir = await mkdtemp(path.join(os.tmpdir(), "mutinybim-web-invite-"));
});
afterEach(async () => {
  jest.restoreAllMocks();
  await app?.close();
  app = null;
  await rm(dataDir, { recursive: true, force: true });
});

describe("invitations from shared models", () => {
  test("the owner can manage releases from a model share page until it becomes a template", async () => {
    const { db } = await start();
    const owner = await signUpOwner("alex@example.test", "Alex");
    const id = await makeModel(owner, "Plant room");
    const release = `/models/${id}/releases`;
    const page = async () => {
      const response = await get(`/models/${id}/share`, owner);
      expect(response.status).toBe(200);
      return response.text();
    };
    expect(await page()).toContain(release);
    expect((await get(release, owner)).status).toBe(200);
    expect(await db.markTemplate?.(id, await idOf("alex@example.test"))).toBe(true);
    expect(await page()).not.toContain(release);
    expect((await get(release, owner)).status).toBe(404);
  });

  test.each(["view", "edit"] as const)("%s members can invite within their role without seeing owner controls", async (role) => {
    const { db } = await start();
    const owner = await signUpOwner("alex@example.test", "Alex");
    const member = await signUpOwner("bea@example.test", "Bea");
    const recipient = await signUpOwner("cam@example.test", "Cam");
    const id = await makeModel(owner, "Plant room");
    const ownerId = await idOf("alex@example.test");
    const memberId = await idOf("bea@example.test");
    const share = `/models/${id}/share`;
    await db.share({ modelId: id, userId: memberId, role, invitedBy: ownerId });
    await post(share, { email: "private@example.test", role: "edit" }, owner);
    expect(await (await get("/models", member)).text()).toContain(share);
    const page = await (await get(share, member)).text();
    expect(page).toContain("Invite someone");
    expect(page).not.toContain('data-testid="who-can-open"');
    expect(page).not.toContain(`/models/${id}/releases`);
    expect((await get(`/models/${id}/releases`, member)).status).toBe(403);
    expect(page).not.toMatch(/private@example.test|Owner and personal shares|Transfer ownership|No invitations waiting/);
    expect(page.includes('value="edit"')).toBe(role === "edit");
    expect((await post(share, { email: "private@example.test", role }, member)).status).toBe(409);
    const email = "cam@example.test";
    if (role === "view") {
      expect((await post(share, { email, role: "edit" }, member)).status).toBe(403);
      expect(await db.invitations.inbox(email)).toEqual([]);
    }
    // A missing, unrecognized or repeated field must never turn into an edit invitation.
    for (const roles of [[], ["owner"], ["edit", "view"]]) {
      const invalid = new URLSearchParams({ email });
      for (const value of roles) invalid.append("role", value);
      expect((await post(share, invalid, member)).status).toBe(400);
    }
    expect(await db.invitations.inbox(email)).toEqual([]);
    const token = linkToken(await (await post(share, { email, role }, member)).text());
    const [card] = await db.invitations.inbox(email);
    expect(card).toMatchObject({ role, invited_by: memberId, inviter_name: "Bea" });
    expect(await (await get(`/invitations/${token}`, recipient)).text()).toContain("Bea invited");
    expect(await (await get(share, owner)).text()).toContain(email);
    const cancel = `/models/${id}/invitations/${card!.id}/cancel`;
    expect((await post(cancel, {}, member)).status).toBe(403);
    expect((await post(cancel, {}, owner)).status).toBe(200);
    expect(await db.invitations.inbox(email)).toEqual([]);
    await shareByInvitation(base, dataDir, { owner: member, recipient, modelId: id, email, role });
    const recipientId = await idOf(email);
    expect(await db.accessTo(recipientId, id)).toMatchObject({ access: role });
    expect((await post(`${share}/${memberId}/delete`, {}, member)).status).toBe(403);

    // Accepting another invitation from the collaborator cannot undo the owner's role change.
    const before = (await db.sharesOf(id)).find(s => s.user_id === recipientId)!;
    const changed = role === "view" ? "edit" : "view";
    expect(await db.changeShareRole(id, recipientId, ownerId, before.grant_id, changed)).toBe(true);
    await shareByInvitation(base, dataDir, { owner: member, recipient, modelId: id, email, role });
    expect((await db.sharesOf(id)).find(s => s.user_id === recipientId)).toEqual({ ...before, role: changed });
    await db.unshare(id, memberId, ownerId);
    expect(await db.accessTo(recipientId, id)).toMatchObject({ access: changed });
  });

  test("a revoked inviter's link, inbox card and pending acceptance stop working", async () => {
    const { db } = await start();
    const owner = await signUpOwner("alex@example.test", "Alex");
    const member = await signUpOwner("bea@example.test", "Bea");
    const email = "cam@example.test";
    await signUpOwner(email, "Cam");
    const id = await makeModel(owner, "Plant room");
    const ownerId = await idOf("alex@example.test");
    const memberId = await idOf("bea@example.test");
    await db.share({ modelId: id, userId: memberId, role: "edit", invitedBy: ownerId });
    const share = `/models/${id}/share`;
    await post(share, { email, role: "edit" }, member);
    const [card] = await db.invitations.inbox(email);
    expect(card).toBeDefined();
    const hash = rows("SELECT token_hash FROM model_invitations WHERE id = ?", card!.id)[0]?.token_hash;
    await db.unshare(id, memberId, ownerId);
    expect(await db.invitations.inbox(email)).toEqual([]);
    expect(await db.invitations.byToken(String(hash))).toBeNull();
    expect(await db.invitations.respond(card!.id, await idOf(email), "accept")).toBe("unavailable");
    expect((await post(share, { email, role: "view" }, member)).status).toBe(404);
    expect(await db.accessTo(await idOf(email), id)).toBeNull();
  });
});

describe("the owner's reply", () => {
  test.each([false, true])("blocks invitation creation until the owner confirms the address (mail on: %s)", async (mailOn) => {
    const mailer = mailOn ? recordingMailer() : null;
    const a = await start({}, { mailer });
    const ownerEmail = "alex@example.test";
    const alex = await signUp(ownerEmail, "Alex");
    const id = "shared-plant";
    await a.db.createModel({ id, ownerId: await idOf(ownerEmail), name: "Plant room" });
    for (const scheme of ["light", "dark"]) {
      expect((await post("/settings/scheme", { scheme }, alex)).status).toBe(303);
      const page = await (await get(`/models/${id}/share`, alex)).text();
      expect(page).toContain(`data-mutiny-scheme="${scheme}"`);
      expect(page).toContain(mailOn ? "Send a confirmation link from Settings" : "Ask whoever runs it to confirm your address");
      expect(page).not.toContain('name="email"');
    }
    const reply = await post(`/models/${id}/share`, { email: "person@example.test", role: "view" }, alex);
    expect(reply.status).toBe(403);
    expect(await reply.text()).toContain("Confirm your email before sending invitations.");
    await a.settled();
    expect(rows("SELECT * FROM model_invitations")).toEqual([]);
    expect(mailer?.sent.filter((m) => m.purpose === "invite") ?? []).toHaveLength(0);

    if (mailer) {
      expect(mailer.sent.map((mail) => mail.purpose)).toEqual(["confirm"]);
      const confirmation = mailer.sent[0]?.text.match(/(\/confirm\/[A-Za-z0-9_-]{20,80})$/m)?.[1];
      if (!confirmation) throw new Error("signup sent no confirmation link");
      expect((await post(confirmation, {}, alex)).status).toBe(303);
    } else {
      confirmAddress(dataDir, ownerEmail);
    }
    const sent = await post(`/models/${id}/share`, { email: "person@example.test", role: "view" }, alex);
    expect(sent.status).toBe(200);
    await a.settled();
    expect(rows("SELECT email, state FROM model_invitations")).toEqual([{ email: "person@example.test", state: "open" }]);
    if (mailer) expect(mailer.sent.map((mail) => mail.purpose)).toEqual(["confirm", "invite"]);
  });

  test("is the same whether or not an account uses the address, and nothing is shared until someone accepts (mail off)", async () => {
    const logs = jest.spyOn(console, "log");
    await start();
    const alex = await signUpOwner("alex@example.test", "Alex");
    await signUp("bea@example.test", "Bea");
    const first = await makeModel(alex, "Plant room");
    const second = await makeModel(alex, "Plant room");

    const known = await post(`/models/${first}/share`, { email: "Bea@Example.test", role: "edit" }, alex);
    const unknown = await post(`/models/${second}/share`, { email: "nobody@example.test", role: "edit" }, alex);
    expect(known.status).toBe(200);
    expect(unknown.status).toBe(200);
    const [knownPage, unknownPage] = [await known.text(), await unknown.text()];
    expect(knownPage).toContain("Invitation saved for bea@example.test. Nothing is shared until they accept.");
    expect(knownPage).not.toContain("No MutinyBIM account");
    expect(shape(knownPage, "bea@example.test", first)).toBe(shape(unknownPage, "nobody@example.test", second));

    // Nothing shared; only the link's digest is kept, and nothing logged names the address or link.
    const beaId = await idOf("bea@example.test");
    expect(await app?.db.sharedWith(beaId)).toEqual([]);
    const token = linkToken(knownPage);
    const saved = rows("SELECT * FROM model_invitations WHERE model_id = ?", first);
    expect(saved).toEqual([expect.objectContaining({ email: "bea@example.test", role: "edit", token_hash: digest(token), state: "open" })]);
    expect(JSON.stringify(rows("SELECT * FROM model_invitations"))).not.toContain(token);
    const logged = JSON.stringify(logs.mock.calls);
    expect(logged).not.toContain("bea@example.test");
    expect(logged).not.toContain(token);

    // The link is shown once: the Share page doesn't show it again.
    const again = await (await get(`/models/${first}/share`, alex)).text();
    expect(again).not.toContain(token);
    expect(again).toContain("bea@example.test");
    expect(again).toMatch(/data-testid="invitations"[\s\S]*Can edit/);
  });

  test("with mail on, every address gets the same reply and an email whose link's digest is the only copy kept", async () => {
    const mailer = recordingMailer();
    await start({}, { mailer });
    const alex = await signUpOwner("alex@example.test", "Alex\nBcc: evil@example.test");
    await signUp("bea@example.test", "Bea");
    const first = await makeModel(alex, "Plant room");
    const second = await makeModel(alex, "Plant room");
    const known = await (await post(`/models/${first}/share`, { email: "bea@example.test", role: "view" }, alex)).text();
    const unknown = await (await post(`/models/${second}/share`, { email: "nobody@example.test", role: "view" }, alex)).text();
    expect(known).toContain("Invitation saved. We&#x27;re emailing a link to bea@example.test.");
    expect(known).not.toContain('data-testid="invitation-link"');
    expect(shape(known, "bea@example.test", first)).toBe(shape(unknown, "nobody@example.test", second));

    await app?.settled();
    const invites = mailer.sent.filter((m) => m.purpose === "invite");
    expect(invites.map((m) => [m.to, m.purpose, m.subject])).toEqual([
      ["bea@example.test", "invite", "You're invited to a model on MutinyBIM"],
      ["nobody@example.test", "invite", "You're invited to a model on MutinyBIM"],
    ]);
    const mail = invites[0]?.text ?? "";
    expect(mail).toContain('to view the model "Plant room"');
    expect(mail.split("\n").some((line) => line.startsWith("Bcc:"))).toBe(false);
    const token = mail.match(/\/invitations\/([A-Za-z0-9_-]{20,80})$/m)?.[1] ?? "";
    expect(rows("SELECT token_hash FROM model_invitations WHERE model_id = ?", first)).toEqual([{ token_hash: digest(token) }]);
  });

  test("invitation emails to one address stop at three an hour, and the replies never change", async () => {
    const mailer = recordingMailer();
    await start({}, { mailer });
    const alex = await signUpOwner("alex@example.test", "Alex");
    const id = await makeModel(alex, "Plant room");
    const replies: string[] = [];
    for (let i = 0; i < 4; i++) replies.push(shape(await (await post(`/models/${id}/share`, { email: "bea@example.test", role: "view" }, alex)).text(), id));
    await app?.settled();
    expect(new Set(replies).size).toBe(1);
    expect(mailer.sent.filter((m) => m.purpose === "invite")).toHaveLength(3);
    // Each new invitation replaced the last, so one stays open.
    expect(rows("SELECT state, count(*) AS n FROM model_invitations GROUP BY state")).toEqual([{ state: "cancelled", n: 3 }, { state: "open", n: 1 }]);
  });

  test("refuses an owner's own address or a malformed one, and someone else's model, an unconfirmed editor or a linked alias takes none", async () => {
    const a = await start();
    const alex = await signUpOwner("alex@example.test", "Alex");
    const cam = await signUp("cam@example.test", "Cam");
    const id = await makeModel(alex, "Plant room");
    expect((await post(`/models/${id}/share`, { email: "ALEX@example.test", role: "edit" }, alex)).status).toBe(400);
    expect((await post(`/models/${id}/share`, { email: "two@example.test, three@example.test", role: "edit" }, alex)).status).toBe(400);
    expect((await post(`/models/${id}/share`, { email: "", role: "edit" }, alex)).status).toBe(400);

    const camId = await idOf("cam@example.test");
    await a.db.share({ modelId: id, userId: camId, role: "edit", invitedBy: await idOf("alex@example.test") });
    expect((await post(`/models/${id}/share`, { email: "pat@example.test", role: "edit" }, cam)).status).toBe(403);
    const camsOwn = await makeModel(cam, "Cam's job");
    expect((await post(`/models/${camsOwn}/share`, { email: "pat@example.test", role: "edit" }, alex)).status).toBe(404);

    // A linked host's entry lists under an alias; the hosted invitation and share routes don't know it.
    await a.db.replaceLinkedModels(await idOf("alex@example.test"), "org",
      [{ remoteModelId: "rm-1", remoteProjectId: "rp-1", label: "Tower", canEdit: true, openUrl: "https://org.example.test/m/1" }], () => "lm-tower");
    expect((await post("/models/lm-tower/share", { email: "pat@example.test", role: "edit" }, alex)).status).toBe(404);
    expect((await post(`/models/lm-tower/share/${camId}/role`, { role: "edit" }, alex)).status).toBe(404);
    expect(rows("SELECT * FROM model_invitations")).toEqual([]);
    expect(await a.db.sharesOf("lm-tower")).toEqual([]);
    expect(rows("SELECT * FROM team_shares")).toEqual([]);
    // The native model next to it still takes an invitation.
    expect((await post(`/models/${id}/share`, { email: "pat@example.test", role: "edit" }, alex)).status).toBe(200);
  });
});

describe("answering an invitation", () => {
  test("a new invitee returns through signup and opens the shared model only after accepting", async () => {
    await start();
    const owner = await signUpOwner("alex@example.test", "Alex");
    const model = "shared-plant";
    await app!.db.createModel({ id: model, ownerId: await idOf("alex@example.test"), name: "Shared plant" });
    const token = linkToken(await (await post(`/models/${model}/share`, { email: "new@example.test", role: "view" }, owner)).text());
    const invitePage = `/invitations/${token}`;
    const returnQuery = `return_to=${encodeURIComponent(invitePage)}`;
    const signedOut = await get(invitePage);
    expect(signedOut.headers.get("location")).toBe(`/login?${returnQuery}`);
    const login = await get(signedOut.headers.get("location") ?? "");
    expect(login.headers.get("referrer-policy")).toBe("strict-origin");
    expect(await login.text()).toContain(`href="/signup?${returnQuery}"`);
    const signup = await get(`/signup?${returnQuery}`);
    const render = await signup.text();
    expect(render).toContain(`name="return_to" value="${invitePage}"`);
    expect(render).toContain(`href="/login?${returnQuery}"`);
    const fields = { email: "new@example.test", name: "New invitee", return_to: invitePage };
    const failed = await post("/signup", { ...fields, password: "short" });
    expect(failed.status).toBe(400);
    expect(await failed.text()).toContain(`name="return_to" value="${invitePage}"`);
    const complete = await post("/signup", { ...fields, password: "correct-horse" });
    expect(complete.status).toBe(303);
    expect(complete.headers.get("location")).toBe(invitePage);
    const cookie = (complete.headers.getSetCookie().find((c) => c.startsWith("mutinybim_session=")) ?? "").split(";")[0] ?? "";
    expect(await (await get(invitePage, cookie)).text()).toContain("Confirm your email first");
    expect(await app?.db.accessTo(await idOf(fields.email), model)).toBeNull();

    confirmAddress(dataDir, fields.email);
    const opened = await (await get(invitePage, cookie)).text();
    const accept = opened.match(/action="(\/invitations\/[0-9a-f-]{36}\/accept)"/)?.[1];
    if (!accept) throw new Error("the confirmed invitee was not offered the invitation");
    const accepted = await post(accept, { return_to: "//outside.example.test" }, cookie);
    expect(accepted.status).toBe(303);
    expect(accepted.headers.get("location")).toBe(`/m/${model}?view=plan`);
    expect((await app?.db.accessTo(await idOf(fields.email), model))?.access).toBe("view");
  });

  test.each(["https://outside.example.test", "//outside.example.test", "/\\outside.example.test", "/\t/outside.example.test"])("rejects unsafe signup return path %p", async (destination) => {
    await start();
    const page = await get(`/signup?return_to=${encodeURIComponent(destination)}`);
    expect(await page.text()).toContain('name="return_to" value="/models"');
    const signup = await post("/signup", { email: "new@example.test", name: "New account", password: "correct-horse", return_to: destination });
    expect(signup.status).toBe(303);
    expect(signup.headers.get("location")).toBe("/models?welcome=1");
  });

  test("only a confirmed account with the invited address can accept, once", async () => {
    await start();
    const alex = await signUpOwner("alex@example.test", "Alex");
    const bea = await signUp("bea@example.test", "Bea");
    const pat = await signUp("pat@example.test", "Pat");
    confirmAddress(dataDir, "pat@example.test");
    const id = await makeModel(alex, "East plant");
    const token = linkToken(await (await post(`/models/${id}/share`, { email: "bea@example.test", role: "edit" }, alex)).text());
    const [{ id: invitationId }] = rows("SELECT id FROM model_invitations") as [{ id: string }];
    const beaId = await idOf("bea@example.test");

    // Signed out: sent to log in, and back.
    const signedOut = await get(`/invitations/${token}`);
    expect(signedOut.status).toBe(303);
    expect(signedOut.headers.get("location")).toBe(`/login?return_to=${encodeURIComponent(`/invitations/${token}`)}`);

    // The right address, not yet confirmed: no card, no model name, and no acceptance.
    expect(await (await get("/models", bea)).text()).not.toContain('data-testid="invitation"');
    const unconfirmed = await get(`/invitations/${token}`, bea);
    expect(unconfirmed.status).toBe(200);
    expect(unconfirmed.headers.get("referrer-policy")).toBe("strict-origin");
    const unconfirmedPage = await unconfirmed.text();
    expect(unconfirmedPage).toContain("Confirm your email first");
    expect(unconfirmedPage).not.toContain("East plant");
    expect((await post(`/invitations/${invitationId}/accept`, {}, bea)).status).toBe(410);
    expect((await post(`/invitations/${invitationId}/decline`, {}, bea)).status).toBe(410);

    // A confirmed account with another address, or the owner: nothing about the invitation shows.
    for (const who of [pat, alex]) {
      const other = await get(`/invitations/${token}`, who);
      expect(other.status).toBe(404);
      const page = await other.text();
      expect(page).toContain("This invitation doesn&#x27;t work here");
      expect(page).not.toContain("East plant");
      expect((await post(`/invitations/${invitationId}/accept`, {}, who)).status).toBe(410);
    }
    expect(await app?.db.sharedWith(beaId)).toEqual([]);
    expect(rows("SELECT state FROM model_invitations")).toEqual([{ state: "open" }]);

    // Confirmed: My models and the link both offer it; accepting shares it once.
    confirmAddress(dataDir, "bea@example.test");
    const models = await (await get("/models", bea)).text();
    expect(models).toContain('aria-label="Accept the invitation to East plant"');
    expect(models).toContain("Alex invited you to edit this.");
    expect(await (await get(`/invitations/${token}`, bea)).text()).toContain("Join “East plant”?");
    const accepted = await post(`/invitations/${invitationId}/accept`, {}, bea);
    expect(accepted.status).toBe(303);
    expect(accepted.headers.get("location")).toBe(`/m/${id}?view=plan`);
    expect(await (await get(`/m/${id}?view=plan`, bea)).text()).toContain("The editor is off");
    expect((await app?.db.accessTo(beaId, id))?.access).toBe("edit");
    expect((await post(`/invitations/${invitationId}/accept`, {}, bea)).status).toBe(410);
    expect((await get(`/invitations/${token}`, bea)).status).toBe(404);
    const sharePage = await (await get(`/models/${id}/share`, alex)).text();
    expect(sharePage).toMatch(/data-testid="shares"[\s\S]*Bea/);
    expect(sharePage).toContain("No invitations waiting.");
  });

  test("declining shares nothing and clears the owner's list", async () => {
    await start();
    const alex = await signUpOwner("alex@example.test", "Alex");
    const bea = await signUp("bea@example.test", "Bea");
    confirmAddress(dataDir, "bea@example.test");
    const id = await makeModel(alex, "East plant");
    await post(`/models/${id}/share`, { email: "bea@example.test", role: "view" }, alex);
    const [{ id: invitationId }] = rows("SELECT id FROM model_invitations") as [{ id: string }];
    const declined = await post(`/invitations/${invitationId}/decline`, {}, bea);
    expect(declined.headers.get("location")).toBe("/models?invitation=declined");
    expect(await app?.db.sharedWith(await idOf("bea@example.test"))).toEqual([]);
    expect(await (await get(`/models/${id}/share`, alex)).text()).toContain("No invitations waiting.");
    expect((await post(`/invitations/${invitationId}/accept`, {}, bea)).status).toBe(410);
  });

  test("the owner cancels or replaces an invitation, and an expired one can't be accepted", async () => {
    await start();
    const alex = await signUpOwner("alex@example.test", "Alex");
    const bea = await signUp("bea@example.test", "Bea");
    confirmAddress(dataDir, "bea@example.test");
    const id = await makeModel(alex, "East plant");
    const share = `/models/${id}/share`;

    const old = linkToken(await (await post(share, { email: "bea@example.test", role: "view" }, alex)).text());
    const fresh = linkToken(await (await post(share, { email: "bea@example.test", role: "edit" }, alex)).text());
    expect((await get(`/invitations/${old}`, bea)).status).toBe(404);
    expect(await (await get(`/invitations/${fresh}`, bea)).text()).toContain("to edit this model");
    const open = rows("SELECT id, role FROM model_invitations WHERE state = 'open'");
    expect(open).toEqual([expect.objectContaining({ role: "edit" })]);

    const cancelled = await post(`/models/${id}/invitations/${String(open[0]?.id)}/cancel`, {}, alex);
    expect(await cancelled.text()).toContain("Invitation cancelled. Its link no longer works.");
    expect((await get(`/invitations/${fresh}`, bea)).status).toBe(404);
    expect(await (await get("/models", bea)).text()).not.toContain('data-testid="invitation"');
    expect(await (await post(`/models/${id}/invitations/${String(open[0]?.id)}/cancel`, {}, alex)).text()).toContain("already answered, replaced or cancelled");
    // Only the owner cancels.
    await post(share, { email: "bea@example.test", role: "view" }, alex);
    const [{ id: third }] = rows("SELECT id FROM model_invitations WHERE state = 'open'") as [{ id: string }];
    expect((await post(`/models/${id}/invitations/${third}/cancel`, {}, bea)).status).toBe(404);

    exec("UPDATE model_invitations SET expires_at = '2026-01-01T00:00:00.000Z' WHERE id = ?", third);
    const page = await (await get(share, alex)).text();
    expect(page).toContain("Expired");
    expect(page).toContain(">Remove<");
    expect(await (await get("/models", bea)).text()).not.toContain('data-testid="invitation"');
    expect((await post(`/invitations/${third}/accept`, {}, bea)).status).toBe(410);
    expect(await app?.db.sharedWith(await idOf("bea@example.test"))).toEqual([]);
  });

  test("existing shares keep working without a confirmed address, and a role change needs no invitation", async () => {
    const a = await start();
    const alex = await signUp("alex@example.test", "Alex");
    const cam = await signUp("cam@example.test", "Cam");
    const id = await makeModel(alex, "East plant");
    const camId = await idOf("cam@example.test");
    // A share saved before invitations existed: Cam's address was never confirmed.
    await a.db.share({ modelId: id, userId: camId, role: "view", invitedBy: await idOf("alex@example.test") });
    expect(await (await get("/models", cam)).text()).toContain("East plant");
    const page = await (await get(`/models/${id}/share`, alex)).text();
    const grantId = page.match(/name="grant_id" value="([^"]+)"/)?.[1];
    if (!grantId) throw new Error("the role form is missing its grant");
    const form = { grant_id: grantId, role: "edit" };
    const changed = await post(`/models/${id}/share/${camId}/role`, form, alex);
    expect(await changed.text()).toContain("Saved Cam’s personal share as Can edit.");
    expect((await a.db.accessTo(camId, id))?.access).toBe("edit");
    expect(rows("SELECT * FROM model_invitations")).toEqual([]);
    await post(`/models/${id}/share/${camId}/delete`, {}, alex);
    expect((await post(`/models/${id}/share/${camId}/role`, form, alex)).status).toBe(404);
    expect(await a.db.accessTo(camId, id)).toBeNull();
    await a.db.share({ modelId: id, userId: camId, role: "view", invitedBy: await idOf("alex@example.test") });
    expect((await post(`/models/${id}/share/${camId}/role`, form, alex)).status).toBe(409);
    expect((await a.db.accessTo(camId, id))?.access).toBe("view");
  });

  test("removing a share between the role form's lookup and write leaves access revoked", async () => {
    const a = await start();
    const owner = await signUp("alex@example.test", "Alex");
    await signUp("cam@example.test", "Cam");
    const model = await makeModel(owner, "East plant");
    const ownerId = await idOf("alex@example.test");
    const recipient = await idOf("cam@example.test");
    await a.db.share({ modelId: model, userId: recipient, invitedBy: ownerId, role: "view" });
    const shares = await a.db.sharesOf(model);
    const grant = shares[0]?.grant_id;
    if (!grant) throw new Error("missing grant");
    // Return the snapshot the handler read just before another owner request revoked it.
    const lookup = jest.spyOn(a.db, "sharesOf").mockImplementationOnce(async () => {
      await a.db.unshare(model, recipient, ownerId);
      return shares;
    });
    try {
      expect((await post(`/models/${model}/share/${recipient}/role`, { role: "edit", grant_id: grant }, owner)).status).toBe(409);
      expect(await a.db.accessTo(recipient, model)).toBeNull();
    } finally { lookup.mockRestore(); }
  });

  test("an ownership handover leaves the earlier owner's invitations unusable", async () => {
    const a = await start();
    const alex = await signUpOwner("alex@example.test", "Alex");
    const bea = await signUp("bea@example.test", "Bea");
    const cam = await signUp("cam@example.test", "Cam");
    confirmAddress(dataDir, "bea@example.test");
    const id = await makeModel(alex, "East plant");
    const token = linkToken(await (await post(`/models/${id}/share`, { email: "bea@example.test", role: "edit" }, alex)).text());
    const [{ id: invitationId }] = rows("SELECT id FROM model_invitations") as [{ id: string }];
    const [alexId, camId] = [await idOf("alex@example.test"), await idOf("cam@example.test")];
    await a.db.share({ modelId: id, userId: camId, role: "view", invitedBy: alexId });
    await a.db.transfers.offer("offer-1", id, alexId, camId, "none");
    expect(await a.db.transfers.respond("offer-1", camId, "accept", 5)).toMatchObject({ state: "accepted" });

    expect(await (await get("/models", bea)).text()).not.toContain('data-testid="invitation"');
    expect((await get(`/invitations/${token}`, bea)).status).toBe(404);
    expect((await post(`/invitations/${invitationId}/accept`, {}, bea)).status).toBe(410);
    expect(await (await get(`/models/${id}/share`, cam)).text()).toContain("No invitations waiting.");
    expect(await a.db.accessTo(await idOf("bea@example.test"), id)).toBeNull();

    // Handed back: the earlier invitation stays ended.
    await a.db.share({ modelId: id, userId: alexId, role: "view", invitedBy: camId });
    await a.db.transfers.offer("offer-2", id, camId, alexId, "none");
    expect(await a.db.transfers.respond("offer-2", alexId, "accept", 5)).toMatchObject({ state: "accepted" });
    expect((await post(`/invitations/${invitationId}/accept`, {}, bea)).status).toBe(410);
    expect((await get(`/invitations/${token}`, bea)).status).toBe(404);
    expect(rows("SELECT state FROM model_invitations")).toEqual([{ state: "cancelled" }]);
  });
});

describe("Google through Supabase", () => {
  const SUPABASE_URL = "https://example-project.supabase.co";
  const googleUser = (id: string, email: string) => ({ id, email, email_confirmed_at: "2026-11-27T12:00:00Z", user_metadata: { display_name: "Bea" },
    app_metadata: { provider: "google", providers: ["google"] }, identities: [{ provider: "google", identity_data: { email, email_verified: true } }] });

  async function googleSignIn(): Promise<Response> {
    const begin = await fetch(`${base}/auth/supabase/google/start?return_to=%2Fmodels`, { redirect: "manual" });
    const list = typeof begin.headers.getSetCookie === "function" ? begin.headers.getSetCookie() : [];
    const pkce = (list.find((c) => c.startsWith("mutinybim_sb_pkce=")) ?? "").split(";")[0] ?? "";
    return fetch(`${base}/auth/supabase/callback?code=google-code`, { headers: { cookie: pkce }, redirect: "manual" });
  }

  test.each([
    ["a pre-migration account that still holds a password someone chose stays unconfirmed, so that person can't accept", "squatter-pass", false],
    ["an account with no local password is confirmed by the same sign-in, and can accept", null, true],
  ])("%s", async (_label, password, confirmed) => {
    const a = await start({ supabase: { url: SUPABASE_URL, publishableKey: "test-publishable-key", google: true } }, { fetchImpl: async (input) => {
      if (String(input) === `${SUPABASE_URL}/auth/v1/token?grant_type=pkce`) return Response.json({ access_token: "a", user: googleUser("00000000-0000-4000-8000-0000000000b1", "bea@example.test") });
      return new Response("unexpected", { status: 404 });
    } });
    // Someone made a local account with Bea's address before the move to Supabase sign-in.
    await a.db.createUser({ id: "legacy-bea", email: "bea@example.test", displayName: "Not Bea", passwordHash: password === null ? null : await hashPassword(password) });
    await a.db.createUser({ id: "legacy-alex", email: "alex@example.test", displayName: "Alex", passwordHash: null });
    await a.db.createModel({ id: "plant", ownerId: "legacy-alex", name: "East plant" });
    await a.db.invitations.create({ id: "i-1", modelId: "plant", inviterId: "legacy-alex", email: "bea@example.test", role: "edit", tokenHash: "h", expiresAt: new Date(Date.now() + 86_400_000) });

    // The real Bea signs in with Google: Variant B attaches the subject to the existing account.
    expect((await googleSignIn()).status).toBe(303);
    expect(await a.db.userByIdentity("supabase", "00000000-0000-4000-8000-0000000000b1")).toMatchObject({ id: "legacy-bea" });
    expect(Boolean((await a.db.userById("legacy-bea"))?.email_confirmed_at)).toBe(confirmed);
    expect(await a.db.invitations.respond("i-1", "legacy-bea", "accept")).toBe(confirmed ? "accepted" : "unavailable");
  });
});

describe("the operator command", () => {
  /** Runs `npm run web:confirm-email`'s command against this server's data folder. */
  async function confirmEmail(...args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
    const root = path.resolve(__dirname, "../../..");
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("MUTINYBIM_")));
    try {
      const { stdout, stderr } = await promisify(execFile)(process.execPath, ["--import", "tsx", "apps/mutinybim-web/src/admin.ts", "confirm-email", ...args], {
        cwd: root, env: { ...env, TSX_TSCONFIG_PATH: "apps/mutinybim-web/tsconfig.runtime.json", MUTINYBIM_WEB_DATA: dataDir, MUTINYBIM_WEB_ORIGIN: base },
      });
      return { code: 0, stdout, stderr };
    } catch (err) {
      const failed = err as { code?: number; stdout?: string; stderr?: string };
      return { code: failed.code ?? -1, stdout: failed.stdout ?? "", stderr: failed.stderr ?? "" };
    }
  }

  test("confirms an address on a server with no email and no sign-in provider, so its invitation can be accepted", async () => {
    await start();
    const alex = await signUpOwner("alex@example.test", "Alex");
    const bea = await signUp("bea@example.test", "Bea");
    const id = await makeModel(alex, "East plant");
    const token = linkToken(await (await post(`/models/${id}/share`, { email: "bea@example.test", role: "edit" }, alex)).text());
    expect(await (await get(`/invitations/${token}`, bea)).text()).toContain("ask whoever runs this server to confirm it");

    const ran = await confirmEmail("Bea@Example.test");
    expect(ran).toMatchObject({ code: 0 });
    expect(ran.stdout).toContain("Confirmed bea@example.test. Invitations to this address can now be accepted.");
    const first = (await app?.db.userByEmail("bea@example.test"))?.email_confirmed_at;
    expect(first).toEqual(expect.any(String));
    expect(await (await get("/models", bea)).text()).toContain('aria-label="Accept the invitation to East plant"');
    const [{ id: invitationId }] = rows("SELECT id FROM model_invitations") as [{ id: string }];
    expect((await post(`/invitations/${invitationId}/accept`, {}, bea)).status).toBe(303);
    expect((await app?.db.accessTo(await idOf("bea@example.test"), id))?.access).toBe("edit");

    // Again: says so and keeps the first time.
    const again = await confirmEmail("bea@example.test");
    expect(again).toMatchObject({ code: 0 });
    expect(again.stdout).toContain(`bea@example.test was already confirmed on ${first}. Nothing changed.`);
    expect((await app?.db.userByEmail("bea@example.test"))?.email_confirmed_at).toBe(first);

    // An unknown address or a missing one changes nothing.
    expect(await confirmEmail("nobody@example.test")).toMatchObject({ code: 1, stderr: expect.stringContaining("No account uses nobody@example.test") });
    expect(await confirmEmail()).toMatchObject({ code: 2, stderr: expect.stringContaining("npm run web:confirm-email -- person@example.com") });
    expect(rows("SELECT email FROM users WHERE email_confirmed_at IS NOT NULL ORDER BY email")).toEqual([{ email: "alex@example.test" }, { email: "bea@example.test" }]);
  }, 60_000);
});

describe("the SQLite store", () => {
  async function store() {
    const file = path.join(dataDir, "accounts.sqlite");
    const db = openDb(file);
    const second = openDb(file);
    for (const id of ["alex", "bea", "cam"]) await db.createUser({ id, email: `${id}@example.test`, displayName: id, passwordHash: null });
    await db.createModel({ id: "plant", ownerId: "alex", name: "Plant room" });
    const raw = new DatabaseSync(file);
    raw.exec("UPDATE users SET email_confirmed_at = '2026-11-27T00:00:00.000Z'");
    const invite = (id: string, email: string, role: "view" | "edit" = "edit") => db.invitations.create({ id, modelId: "plant", inviterId: "alex", email, role,
      tokenHash: `hash-${id}`, expiresAt: new Date(Date.now() + 86_400_000) });
    return { db, second, raw, invite };
  }

  test("a role edit can update only the displayed grant, even when another connection removes or replaces it", async () => {
    const { db, second, raw } = await store();
    try {
      const share = { modelId: "plant", userId: "bea", invitedBy: "alex", role: "view" } as const;
      await db.share(share);
      const grant = (await db.sharesOf("plant"))[0]?.grant_id;
      if (!grant) throw new Error("missing initial grant");
      expect(await db.changeShareRole("plant", "bea", "cam", grant, "edit")).toBe(false);
      await second.unshare("plant", "bea", "alex");
      expect(await db.changeShareRole("plant", "bea", "alex", grant, "edit")).toBe(false);
      expect(await db.sharesOf("plant")).toEqual([]);
      await second.share(share);
      expect(await db.changeShareRole("plant", "bea", "alex", grant, "edit")).toBe(false);
      const [replacement] = await db.sharesOf("plant");
      expect(replacement?.role).toBe("view");
      expect(replacement?.grant_id).not.toBe(grant);
    } finally { raw.close(); await second.close(); await db.close(); }
  });

  test("collaborator invitations respect grant limits and leave an existing personal role intact", async () => {
    const { db, second, raw } = await store();
    try {
      await db.share({ modelId: "plant", userId: "bea", role: "view", invitedBy: "alex" });
      await db.share({ modelId: "plant", userId: "cam", role: "edit", invitedBy: "alex" });
      const request = { id: "i", modelId: "plant", inviterId: "bea", email: "cam@example.test",
        tokenHash: "hash-i", expiresAt: new Date(Date.now() + 86_400_000) };
      expect(await db.invitations.create({ ...request, role: "edit" })).toBe(false);
      expect(await db.invitations.create({ ...request, role: "view" })).toBe(true);
      expect(await second.invitations.outgoing("plant", "bea")).toEqual([]);
      expect(await second.invitations.cancel("i", "plant", "bea")).toBe(false);
      expect(await second.invitations.respond("i", "cam", "accept")).toBe("accepted");
      expect(await db.accessTo("cam", "plant")).toMatchObject({ access: "edit" });
    } finally { raw.close(); second.close(); db.close(); }
  });

  test("accepting takes the invitation's role, keeps an existing share's grant, and only one of two answers wins", async () => {
    const { db, second, raw, invite } = await store();
    try {
      await db.share({ modelId: "plant", userId: "bea", role: "view", invitedBy: "alex" });
      const grant = raw.prepare("SELECT grant_id FROM model_shares WHERE user_id = 'bea'").get()?.grant_id;
      expect(await invite("i-1", "bea@example.test")).toBe(true);
      const answers = await Promise.all([db.invitations.respond("i-1", "bea", "accept"), second.invitations.respond("i-1", "bea", "decline")]);
      expect(answers.sort()).toEqual(["accepted", "unavailable"]);
      expect(raw.prepare("SELECT role, grant_id FROM model_shares WHERE user_id = 'bea'").get()).toEqual({ role: "edit", grant_id: grant });
      expect(raw.prepare("SELECT state, answered_by FROM model_invitations WHERE id = 'i-1'").get()).toEqual({ state: "accepted", answered_by: "bea" });
    } finally { raw.close(); await second.close(); await db.close(); }
  });

  test("answering in the store itself refuses another address, the owner, an expired invitation and one from a former owner", async () => {
    const { db, second, raw, invite } = await store();
    try {
      await invite("i-bea", "bea@example.test");
      await invite("i-alex", "alex@example.test");
      expect(await db.invitations.respond("i-bea", "cam", "accept")).toBe("unavailable");
      expect(await db.invitations.respond("i-alex", "alex", "accept")).toBe("unavailable");
      raw.exec("UPDATE model_invitations SET expires_at = '2026-01-01T00:00:00.000Z' WHERE id = 'i-bea'");
      expect(await db.invitations.respond("i-bea", "bea", "accept")).toBe("unavailable");
      await invite("i-bea-2", "bea@example.test");
      raw.exec("UPDATE models SET owner_id = 'cam' WHERE id = 'plant'");
      expect(await db.invitations.respond("i-bea-2", "bea", "accept")).toBe("unavailable");
      raw.exec("UPDATE models SET owner_id = 'alex' WHERE id = 'plant'");
      expect(await db.invitations.respond("i-bea-2", "bea", "accept")).toBe("unavailable");
      expect(raw.prepare("SELECT count(*) AS n FROM model_shares").get()).toEqual({ n: 0 });
      expect(raw.prepare("SELECT count(*) AS n FROM model_invitations WHERE state IN ('accepted', 'declined')").get()).toEqual({ n: 0 });
    } finally { raw.close(); await second.close(); await db.close(); }
  });

  test("an operator's confirmation keeps the first time and refuses an address the account no longer uses", async () => {
    const { db, second, raw } = await store();
    try {
      raw.exec("UPDATE users SET email_confirmed_at = NULL WHERE id = 'cam'");
      expect(await db.confirmEmail("cam", "cam@elsewhere.test")).toBe(false);
      expect((await db.userById("cam"))?.email_confirmed_at).toBeNull();
      expect(await db.confirmEmail("cam", "cam@example.test")).toBe(true);
      const first = (await db.userById("cam"))?.email_confirmed_at;
      expect(first).toEqual(expect.any(String));
      expect(await second.confirmEmail("cam", "cam@example.test")).toBe(true);
      expect((await db.userById("cam"))?.email_confirmed_at).toBe(first);
    } finally { raw.close(); await second.close(); await db.close(); }
  });

  test("a changed address, a lost confirmation or a deleted model ends an invitation; a stranger's model takes none", async () => {
    const { db, second, raw, invite } = await store();
    try {
      await invite("i-1", "cam@example.test");
      raw.exec("UPDATE users SET email = 'cam@elsewhere.test' WHERE id = 'cam'");
      expect(await db.invitations.respond("i-1", "cam", "accept")).toBe("unavailable");
      raw.exec("UPDATE users SET email = 'cam@example.test' WHERE id = 'cam'");
      // Changing the address cleared its confirmation; changing it back doesn't restore it.
      expect(await db.invitations.respond("i-1", "cam", "accept")).toBe("unavailable");
      expect(await db.invitations.inbox("cam@example.test")).toHaveLength(1);

      expect(await db.invitations.create({ id: "i-2", modelId: "plant", inviterId: "bea", email: "x@example.test", role: "edit", tokenHash: "h2", expiresAt: new Date(Date.now() + 1000) })).toBe(false);
      await db.deleteModel("plant", "alex");
      expect(raw.prepare("SELECT count(*) AS n FROM model_invitations").get()).toEqual({ n: 0 });
    } finally { raw.close(); await second.close(); await db.close(); }
  });
});

test("the Supabase store keeps invitations through PostgREST and answers them in one RPC", async () => {
  const seen: { method: string; path: string; query: string; body: unknown }[] = [];
  const card = { id: "i-1", model_id: "plant", email: "bea@example.test", role: "edit", invited_by: "alex",
    created_at: "2026-11-27T00:00:00+00:00", expires_at: "2026-12-04T00:00:00+00:00", model_name: "Plant room", inviter_name: "Alex" };
  const store = openSupabaseStore({ url: "https://example-project.supabase.co", secretKey: "test-secret", fetchImpl: async (input, init) => {
    const url = new URL(String(input));
    const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : null;
    seen.push({ method: init?.method ?? "GET", path: url.pathname, query: url.search, body });
    if (url.pathname === "/rest/v1/rpc/web_update_model_share_role") return Response.json(body?.p_grant === "current-grant");
    if (url.pathname === "/rest/v1/rpc/web_create_model_invitation") return Response.json(true);
    if (url.pathname === "/rest/v1/rpc/web_open_model_invitations") return Response.json([card]);
    if (url.pathname === "/rest/v1/rpc/web_respond_model_invitation") return Response.json(body?.p_action === "accept" ? "accepted" : "unavailable");
    if (url.pathname === "/rest/v1/rpc/web_cancel_model_invitation") return Response.json(true);
    if (url.pathname === "/rest/v1/rpc/web_outgoing_model_invitations") return Response.json([card]);
    return Response.json([]);
  } });
  expect(await store.invitations.create({ id: "i-1", modelId: "plant", inviterId: "alex", email: " Bea@Example.test ", role: "edit", tokenHash: "h", expiresAt: new Date("2026-12-04T00:00:00Z") })).toBe(true);
  expect(await store.invitations.inbox("BEA@example.test")).toEqual([card]);
  expect(await store.invitations.byToken("h")).toEqual(card);
  expect(await store.invitations.respond("i-1", "bea", "accept")).toBe("accepted");
  expect(await store.invitations.respond("i-1", "bea", "decline")).toBe("unavailable");
  expect(await store.invitations.cancel("i-1", "plant", "alex")).toBe(true);
  expect(seen.map((s) => [s.method, s.path, s.body])).toEqual([
    ["POST", "/rest/v1/rpc/web_create_model_invitation", { p_id: "i-1", p_model: "plant", p_owner: "alex", p_email: "bea@example.test", p_role: "edit", p_token_hash: "h", p_expires_at: "2026-12-04T00:00:00.000Z" }],
    ["POST", "/rest/v1/rpc/web_open_model_invitations", { p_email: "bea@example.test", p_token_hash: null }],
    ["POST", "/rest/v1/rpc/web_open_model_invitations", { p_email: null, p_token_hash: "h" }],
    ["POST", "/rest/v1/rpc/web_respond_model_invitation", { p_id: "i-1", p_user: "bea", p_action: "accept" }],
    ["POST", "/rest/v1/rpc/web_respond_model_invitation", { p_id: "i-1", p_user: "bea", p_action: "decline" }],
    ["POST", "/rest/v1/rpc/web_cancel_model_invitation", { p_id: "i-1", p_model: "plant", p_owner: "alex" }],
  ]);
  seen.length = 6;
  expect(await store.confirmEmail("bea", "bea@example.test")).toBe(false);
  expect(seen[6]).toMatchObject({ method: "POST", path: "/rest/v1/rpc/web_confirm_email_by_operator", body: { p_user_id: "bea", p_email: "bea@example.test" } });
  expect(await store.changeShareRole("plant", "bea", "alex", "current-grant", "view")).toBe(true);
  expect(seen[7]).toMatchObject({ method: "POST", path: "/rest/v1/rpc/web_update_model_share_role",
    body: { p_model: "plant", p_user: "bea", p_owner: "alex", p_grant: "current-grant", p_role: "view" } });
  expect(await store.changeShareRole("plant", "bea", "alex", "removed-grant", "edit")).toBe(false);
  expect(await store.invitations.outgoing("plant", "alex")).toMatchObject([{ id: "i-1" }]);
  expect(seen.at(-1)).toMatchObject({ path: "/rest/v1/rpc/web_outgoing_model_invitations", body: { p_model: "plant", p_owner: "alex" } });
});

test("the copier carries invitations to Postgres with the inviter's remapped account and the link digest", async () => {
  const sqlitePath = path.join(dataDir, "accounts.sqlite");
  const sqlite = openDb(sqlitePath);
  await sqlite.createUser({ id: "local-ada", email: "ada@example.com", displayName: "Ada", passwordHash: null });
  await sqlite.confirmEmail("local-ada", "ada@example.com");
  await sqlite.createModel({ id: "mdl-1", ownerId: "local-ada", name: "Studio" });
  await sqlite.invitations.create({ id: "i-1", modelId: "mdl-1", inviterId: "local-ada", email: "bea@example.test", role: "view", tokenHash: "kept-digest", expiresAt: new Date(Date.now() + 86_400_000) });
  await sqlite.close();
  const posted: { path: string; body: unknown }[] = [];
  const fetchImpl: Fetch = async (input, init) => {
    const url = new URL(String(input));
    if (url.pathname === "/rest/v1/users" && (init?.method ?? "GET") === "GET") return Response.json([{ id: "pg-ada", email: "ada@example.com", password_hash: null, email_confirmed_at: "2026-11-01T00:00:00.000Z" }]);
    posted.push({ path: url.pathname, body: init?.body ? JSON.parse(String(init.body)) : null });
    return new Response(null, { status: 204 });
  };
  const summary = await migrateSqliteToSupabase({ sqlitePath, supabaseUrl: "https://example-project.supabase.co", secretKey: "test-secret", fetchImpl });
  expect(summary.tables.model_invitations).toBe(1);
  expect(posted.find((p) => p.path === "/rest/v1/model_invitations")?.body).toEqual([
    expect.objectContaining({ id: "i-1", model_id: "mdl-1", email: "bea@example.test", invited_by: "pg-ada", token_hash: "kept-digest", state: "open", answered_by: null }),
  ]);
});

test("an invitation email keeps names out of the subject and on one line in the body", () => {
  expect(oneLine("Alex\r\nBcc: evil@example.test x", 80)).toBe("Alex Bcc: evil@example.test x");
  expect(oneLine("a".repeat(200), 80)).toHaveLength(80);
  const mail = invitationMail("https://app.example.test", "bea@example.test", "tok", { inviter: "Alex\nSubject: hi", model: "Plant\nroom", role: "edit" });
  expect(mail.subject).toBe("You're invited to a model on MutinyBIM");
  expect(mail.text.split("\n")[0]).toBe('Alex Subject: hi invited bea@example.test to edit the model "Plant room" on MutinyBIM.');
  expect(mail.text).toContain("https://app.example.test/invitations/tok");
  expect(() => invitationMail("https://app.example.test", "bea@example.test\nBcc: x@example.test", "tok", { inviter: "A", model: "M", role: "view" })).toThrow();
});

describe("organization membership and model access", () => {
  test("the private catalog checks the session, origin and organization even for a model editor", async () => {
    const { db } = await start({}, { mailer: recordingMailer() });
    const owner = await signUpOwner("owner@example.test", "Owner");
    const guest = await signUpOwner("guest@example.test", "Guest");
    const ownerId = await idOf("owner@example.test");
    const guestId = await idOf("guest@example.test");
    await post("/organizations", { action: "create", name: "Studio" }, owner);
    const team = (await db.organizations.read(ownerId)).groups[0]!.id;
    await post("/models", { name: "Studio plan", creation_key: randomUUID(), audience: `edit:${team}` }, owner);
    const model = (await db.modelsOf(ownerId))[0]!.id;
    await db.share({ modelId: model, userId: guestId, role: "edit", invitedBy: ownerId });
    expect(await db.accessTo(guestId, model)).toMatchObject({ access: "edit" });
    const catalog = (cookie: string, actor: string, origin = base) => fetch(base + "/api/organization-library", {
      method: "POST", headers: { cookie, origin, "content-type": "application/json", "x-library-user": actor },
      body: JSON.stringify({ action: "catalog", team }),
    });
    expect((await catalog("", ownerId)).status).toBe(401);
    expect((await catalog(owner, ownerId, "https://other.example.test")).status).toBe(403);
    expect((await catalog(guest, ownerId)).status).toBe(403);
    expect((await catalog(guest, guestId)).status).toBe(403);
    const response = await catalog(owner, ownerId);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toMatchObject({ canPublish: true, entries: [] });
  });

  test("one batch, confirmed recipients only, dynamic access and independent personal shares", async () => {
    const mailer = recordingMailer();
    const { db } = await start({}, { mailer });
    const owner = await signUpOwner("owner@example.test", "Owner");
    const bea = await signUp("bea@example.test", "Bea");
    const cam = await signUpOwner("cam@example.test", "Cam");
    const ownerId = await idOf("owner@example.test");
    const beaId = await idOf("bea@example.test");
    const camId = await idOf("cam@example.test");
    const org = (cookie: string, form: Record<string, string>) => post("/organizations", form, cookie);
    expect((await org(owner, { action: "create", name: "Studio" })).status).toBe(303);
    const team = (await db.organizations.read(ownerId)).groups[0]!.id;
    expect(await (await get("/models", owner)).text()).toContain(`company:${team}`);
    expect((await org(cam, { action: "invite", team, emails: "outsider@example.test" })).status).toBe(409);
    expect((await org(owner, { action: "invite", team, emails: "bea@example.test, broken" })).status).toBe(400);
    expect((await org(owner, { action: "invite", team, emails: "Bea@example.test, bea@example.test\ncam@example.test" })).status).toBe(303);
    await app?.settled();
    expect(mailer.sent.filter((m) => m.purpose === "invite").map((m) => m.to)).toEqual(["bea@example.test", "cam@example.test"]);
    const roster = () => db.organizations.read(ownerId, undefined, true);
    const invitation = (await roster()).pending.find((i) => i.email === "bea@example.test")!;
    const join = { action: "accept", id: invitation.id };
    expect((await org(cam, join)).status).toBe(409);
    expect((await org(bea, join)).status).toBe(409);
    expect((await db.organizations.read(beaId)).inbox).toEqual([]);
    confirmAddress(dataDir, "bea@example.test");
    expect(await (await get("/models", bea)).text()).toContain("Join Studio?");
    const request = { name: "Studio plan", creation_key: randomUUID(), audience: `edit:${team}` };
    expect((await post("/models", request, cam)).status).toBe(400);
    expect(await db.modelsOf(camId)).toEqual([]);
    expect((await post("/models", request, owner)).status).toBe(303);
    const id = (await db.modelsOf(ownerId))[0]!.id;
    expect(await db.accessTo(beaId, id)).toBeNull();
    expect((await org(bea, join)).status).toBe(303);
    expect((await org(bea, join)).status).toBe(409);
    expect(await db.accessTo(beaId, id)).toMatchObject({ access: "edit" });
    expect(await db.sharesOf(id)).toEqual([]);
    expect(await db.accessTo(camId, id)).toBeNull();
    expect((await db.organizations.read(beaId, undefined, true)).pending).toEqual([]);
    expect((await org(bea, { action: "invite", team, emails: "new@example.test" })).status).toBe(409);
    // Organization membership management and personal model invitations have different authority.
    const personal = { email: "cam@example.test", role: "edit" };
    expect((await post(`/models/${id}/share`, personal, bea)).status).toBe(200);
    const [pending] = await db.invitations.inbox(personal.email);
    expect(pending).toMatchObject({ model_id: id, invited_by: beaId, role: "edit" });
    const privateId = await makeModel(bea, "Personal", "personal");
    expect(await db.accessTo(ownerId, privateId)).toBeNull();
    const route = `/models/${privateId}/organizations`;
    const share = { team, grant: "view", previous: "" };
    expect((await post(route, share, owner)).status).toBe(404);
    expect((await post(route, share, bea)).status).toBe(303);
    expect((await post(route, { team, grant: "edit", previous: "view" }, owner)).status).toBe(403);
    expect(await (await get("/models", bea)).text()).toContain('data-find="Personal Studio"');
    expect((await post(route, share, bea)).status).toBe(409);
    expect(await db.accessTo(ownerId, privateId)).toMatchObject({ access: "view" });
    const member = (await roster()).members.find((m) => m.id === beaId)!;
    const fields = { team, person: beaId, since: member.since };
    expect((await org(owner, { ...fields, action: "promote" })).status).toBe(303);
    expect((await org(bea, { action: "invite", team, emails: "new@example.test" })).status).toBe(303);
    expect((await org(owner, { ...fields, action: "remove", since: "2020-01-01" })).status).toBe(409);
    await shareByInvitation(base, dataDir, { owner, recipient: bea, modelId: id, email: "bea@example.test", role: "view" });
    expect((await org(owner, { ...fields, action: "remove" })).status).toBe(303);
    expect((await roster()).pending.map((p) => p.email)).toEqual(["cam@example.test"]);
    expect(await db.accessTo(beaId, id)).toMatchObject({ access: "view" });
    expect(await db.invitations.inbox(personal.email)).toEqual([]);
    expect(await db.invitations.respond(pending!.id, camId, "accept")).toBe("unavailable");
    expect((await post(`/models/${id}/share`, personal, bea)).status).toBe(403);
    expect(await db.accessTo(beaId, privateId)).toMatchObject({ access: "owner" });
    expect((await post(route, { team, grant: "remove", previous: "view" }, bea)).status).toBe(303);
    expect(await db.accessTo(ownerId, privateId)).toBeNull();
    expect((await post(`/models/${id}/organizations`, { team, grant: "remove", previous: "edit" }, owner)).status).toBe(303);
    expect((await post("/models", request, owner)).status).toBe(409);
    expect((await db.organizations.read(ownerId, id)).groups[0]?.grant).toBeNull();
    expect(await db.modelsOf(ownerId)).toHaveLength(1);
  }, 30_000);

  test("the roles form validates all columns, saves unchecked boxes and rejects stale changes", async () => {
    const { db } = await start();
    const owner = await signUpOwner("owner@example.test", "Owner");
    const peer = await signUpOwner("member@example.test", "Member");
    const ownerId = await idOf("owner@example.test");
    const person = await idOf("member@example.test");
    const org = async (cookie: string, data: Record<string, string> | URLSearchParams) =>
      (await post("/organizations", data, cookie)).status;
    expect(await org(owner, { action: "create", name: "Workshop Studio" })).toBe(303);
    const team = (await db.organizations.read(ownerId)).groups[0]!.id;
    expect(await org(owner, { action: "invite", team, emails: "member@example.test" })).toBe(303);
    expect(await org(peer, { action: "accept", id: (await db.organizations.read(person)).inbox[0]!.id })).toBe(303);
    const roles = new URLSearchParams({ action: "roles", team, previous: "null", admin: "publish" });
    roles.append("admin", "share");
    roles.append("includedRole", "admin");
    roles.append("includedRole", "manager");
    expect(await org(owner, roles)).toBe(400);
    roles.append("includedRole", "member");
    expect(await org(owner, roles)).toBe(400); // Previous form has no cover checkbox.
    for (const task of ["invite", "remove", "share", "publish"]) roles.append("includedCapability", task);
    expect(await org(owner, roles)).toBe(400);
    roles.append("includedCapability", "covers");
    roles.append("manager", "covers");
    expect(await org(peer, roles)).toBe(409);
    expect(await org(owner, roles)).toBe(303);
    expect(await org(owner, roles)).toBe(409);
    const { members } = await db.organizations.read(ownerId, undefined, true);
    const member = members.find(m => m.id === person)!;
    expect(member.policy).toEqual({ admin: ["publish", "share"], manager: ["covers"], member: [] });
    const older = new URLSearchParams(roles);
    older.set("previous", JSON.stringify(member.policy));
    older.delete("manager");
    older.delete("includedCapability");
    expect(await org(owner, older)).toBe(400);
    const assign = { action: "assignRole", team, person, since: member.since, previous: "member:", role: "admin" };
    expect(await org(owner, { ...assign, policy: "null" })).toBe(409);
    expect(await org(owner, { ...assign, policy: JSON.stringify(member.policy) })).toBe(303);
    expect(await (await get("/organizations", peer)).text()).toContain("You’re an admin");
  }, 30_000);

  test("admin delegation is scoped, versioned and independent of the model owner's consent", async () => {
    const { db } = await start();
    const owner = await signUpOwner("owner@example.test", "Owner");
    const bea = await signUpOwner("bea@example.test", "Bea");
    const cam = await signUpOwner("cam@example.test", "Cam");
    const ownerId = await idOf("owner@example.test");
    const beaId = await idOf("bea@example.test");
    const camId = await idOf("cam@example.test");
    const org = async (cookie: string, form: Record<string, string>) => (await post("/organizations", form, cookie)).status;
    const roster = (actor: string) => db.organizations.read(actor, undefined, true);
    expect(await org(owner, { action: "create", name: "Studio" })).toBe(303);
    const team = (await roster(ownerId)).groups[0]!.id;
    expect(await org(owner, { action: "invite", team, emails: "bea@example.test,cam@example.test" })).toBe(303);
    for (const [cookie, actor] of [[bea, beaId], [cam, camId]] as const) {
      expect(await org(cookie, { action: "accept", id: (await roster(actor)).inbox[0]!.id })).toBe(303);
    }
    const members = (await roster(ownerId)).members;
    const fields = (person: string) => ({ action: "permissions", team, person, previous: "member:",
      since: members.find((m) => m.id === person)!.since });
    const admin = { ...fields(beaId), permission: "admin" };
    expect(await org(bea, admin)).toBe(409);
    expect(await org(owner, { ...admin, permission: "owner" })).toBe(400);
    expect(await org(owner, admin)).toBe(303);
    expect(await org(owner, { ...admin, action: "promote" })).toBe(409);
    expect(await org(bea, { ...fields(camId), permission: "admin" })).toBe(409);
    expect(await org(bea, { ...fields(ownerId), previous: "owner:", permission: "invite" })).toBe(409);
    expect(await org(bea, { ...fields(camId), permission: "invite" })).toBe(303);
    expect(await org(owner, { ...fields(camId), permission: "share" })).toBe(409);
    expect(await org(cam, { ...fields(beaId), action: "remove" })).toBe(409);
    expect(await org(cam, { action: "invite", team, emails: "test@example.test" })).toBe(303);
    expect((await roster(camId)).pending).toHaveLength(1);
    const model = await makeModel(owner, "Plan", "personal");
    const route = `/models/${model}/organizations`;
    const delegate = { team, action: "delegate", previous: "view" };
    expect((await post(route, delegate, owner)).status).toBe(409);
    expect((await post(route, { team, previous: "", grant: "view" }, owner)).status).toBe(303);
    expect((await post(route, delegate, bea)).status).toBe(403);
    expect((await roster(beaId)).delegated).toEqual([]);
    expect((await post(route, delegate, owner)).status).toBe(303);
    expect((await roster(camId)).delegated).toEqual([]);
    const id = (await roster(beaId)).delegated[0]!.id;
    const upgrade = { action: "manageShare", team, model, id, previous: "view", grant: "edit" };
    expect(await org(cam, upgrade)).toBe(409);
    expect(await org(bea, { ...fields(camId), previous: "member:invite", permission: "share" })).toBe(303);
    expect((await roster(ownerId)).pending).toEqual([]);
    expect(await org(cam, { action: "invite", team, emails: "guest@example.test" })).toBe(409);
    expect(await org(cam, { ...upgrade, team: "other" })).toBe(409);
    expect(await org(cam, upgrade)).toBe(303);
    expect(await org(bea, upgrade)).toBe(409);
    expect(await db.accessTo(beaId, model)).toMatchObject({ access: "edit" });
    expect(await db.accessTo(ownerId, model)).toMatchObject({ access: "owner" });
    // Managing an organization's grant does not confer model ownership.
    const inviteOnly = await (await get(`/models/${model}/share`, cam)).text();
    expect(inviteOnly).toContain("Invite someone");
    expect(inviteOnly).not.toContain('data-testid="who-can-open"');
    const ownerPage = await (await get(`/models/${model}/share`, owner)).text();
    expect(ownerPage).toContain('data-way="team"');
    const downgrade = { ...upgrade, grant: "view", previous: "edit" };
    expect(await org(owner, { ...fields(camId), previous: "member:share" })).toBe(303);
    expect(await org(cam, downgrade)).toBe(409);
    expect((await post(route, { team, id, action: "revoke", previous: "edit" }, owner)).status).toBe(303);
    expect(await org(bea, downgrade)).toBe(409);
    expect((await post(route, { ...delegate, previous: "edit" }, owner)).status).toBe(303);
    expect(await org(bea, downgrade)).toBe(409);
    expect(await org(bea, { ...downgrade, id: (await roster(beaId)).delegated[0]!.id, grant: "remove" })).toBe(303);
    expect(await db.accessTo(camId, model)).toBeNull();
    expect((await roster(beaId)).delegated).toEqual([]);
    expect(await org(owner, { ...fields(beaId), previous: "member:admin" })).toBe(303);
    expect(await org(bea, { ...fields(camId), permission: "remove" })).toBe(409);
  }, 30_000);

  test("a cancelled, replaced, declined or expired invitation cannot add a member", async () => {
    const { db } = await start();
    const owner = await signUpOwner("alex@example.test", "Alex");
    const bea = await signUpOwner("bea@example.test", "Bea");
    const actor = await idOf("alex@example.test");
    const person = await idOf("bea@example.test");
    await post("/organizations", { action: "create", name: "Studio" }, owner);
    const team = (await db.organizations.read(actor)).groups[0]!.id;
    const invite = async () => {
      await post("/organizations", { action: "invite", team, emails: "bea@example.test" }, owner);
      return (await db.organizations.read(person)).inbox[0]!.id;
    };
    const replaced = await invite();
    const cancelled = await invite();
    expect((await post("/organizations", { action: "cancel", id: cancelled }, owner)).status).toBe(303);
    const declined = await invite();
    expect((await post("/organizations", { action: "decline", id: declined }, bea)).status).toBe(303);
    const expired = await invite();
    exec("UPDATE organization_invitations SET expires_at = '2000-01-01' WHERE id = ?", expired);
    for (const id of [replaced, cancelled, declined, expired]) {
      expect((await post("/organizations", { action: "accept", id }, bea)).status).toBe(409);
    }
    expect((await db.organizations.read(person)).groups).toEqual([]);
  });
});
