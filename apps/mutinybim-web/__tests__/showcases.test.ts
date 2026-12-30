/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from "node:crypto";
import { asElementId, type Command } from "@permitzip/bim-kernel";
import { modelFileId } from "../src/model-files";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createApp, type App } from "../src/app";
import type { WebConfig } from "../src/config";
import { canRepresent } from "../src/showcases";

let dataDir = "";
let app: App;
let base = "";
const config = (port: number): WebConfig => ({
  port, host: "127.0.0.1", origin: `http://127.0.0.1:${port}`, dataDir, modelLimit: 3, signupOpen: true, providers: [], quote: null, secure: false,
});

beforeAll(async () => {
  dataDir = await mkdtemp(path.join(os.tmpdir(), "mutinybim-web-guests-"));
  const probe = createApp(config(0), { editor: false });
  await new Promise<void>((resolve) => probe.server.listen(0, "127.0.0.1", resolve));
  const address = probe.server.address();
  if (!address || typeof address === "string") throw new Error("no port");
  await probe.close();
  app = createApp(config(address.port), { editor: false });
  await app.listen();
  base = `http://127.0.0.1:${address.port}`;
}, 60_000);
afterAll(async () => {
  await app.close();
  await rm(dataDir, { recursive: true, force: true });
});

const form = (pathname: string, fields: Record<string, string>, cookie = "") =>
  fetch(base + pathname, { method: "POST", redirect: "manual", headers: { origin: base, cookie, "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(fields).toString() });

async function signUp(name: string): Promise<{ cookie: string; id: string }> {
  const email = `${name.toLowerCase()}@example.test`;
  const cookie = (await form("/signup", { name, email, password: "correct-horse" })).headers.get("set-cookie")?.match(/mutinybim_session=[^;]+/)?.[0];
  const account = await app.db.userByEmail(email);
  if (!cookie || !account) throw new Error("no session");
  return { cookie, id: account.id };
}

test("only managers and owners of an organization with a share may represent it", () => {
  const team = { id: "org", name: "Company", owner: "A", size: 3, rights: [] };
  expect(canRepresent({ ...team, role: "owner", grant: "view" })).toBe(true);
  expect(canRepresent({ ...team, role: "manager", grant: "edit" })).toBe(true);
  expect(canRepresent({ ...team, role: "member", grant: "edit" })).toBe(false);
  expect(canRepresent({ ...team, role: "member", rights: ["admin"], grant: "edit" })).toBe(false);
  expect(canRepresent({ ...team, role: "member", rights: ["share"], grant: "view" })).toBe(false);
  expect(canRepresent({ ...team, role: "owner", grant: null })).toBe(false);
});

test("only explicit releases can be opened and withdrawing retires every old link", async () => {
  const owner = await signUp("Author");
  await app.db.confirmEmail(owner.id, "author@example.test");
  const other = await signUp("Other");
  const created = await form("/models", { name: "Private title", start: "blank" }, owner.cookie);
  const model = created.headers.get("location")?.match(/\/m\/([a-z0-9-]+)/)?.[1];
  if (!model) throw new Error("Expected a new model");
  const revision = (await app.models.head(model)).revision;
  const route = "/models/" + model + "/releases";
  const prefix = owner.id + "/sets/projects/office/building-model/sets/";
  const storageKey = prefix + model + "/prints/release.pdf";
  const fileId = modelFileId(storageKey);
  const pdf = Buffer.from("%PDF-1.7\n%Private sheet A-101\n%%EOF");
  const target = path.join(dataDir, "assistant-files", storageKey);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, pdf);
  expect(await app.db.files.record({ storageKey, modelId: model, createdBy: owner.id, kind: "printed_set", name: "Sheets",
    contentType: "application/pdf", sizeBytes: pdf.length, sha256: "a".repeat(64), revision, createdAt: new Date().toISOString() })).toBe("saved");
  const draft = { action: "save", revision: String(revision), title: "Test tour", organization: "", slug: "", file: fileId, description: "" };
  const branchKey = prefix + model + "_copy/prints/release.pdf";
  await app.db.files.record({ storageKey: branchKey, modelId: model, createdBy: owner.id, kind: "printed_set", name: "Branch sheets",
    contentType: "application/pdf", sizeBytes: pdf.length, sha256: "b".repeat(64), revision, createdAt: new Date().toISOString() });
  const manage = (fields: Record<string, string>) => form(route, fields, owner.cookie);
  const page = () => fetch(base + route, { headers: { cookie: owner.cookie } }).then(r => r.text());
  const feed = () => fetch(base + "/api/showcases").then(r => r.text());
  expect(await page()).not.toContain("Branch sheets");
  expect((await manage({ ...draft, file: modelFileId(branchKey) })).status).toBe(409);
  expect((await form(route, draft, other.cookie)).status).toBeGreaterThanOrEqual(400);
  expect((await manage({ ...draft, revision: String(revision + 1) })).status).toBe(409);
  expect((await manage(draft)).status).toBe(303);
  const id = (await page()).match(/showcase-preview\/([a-f0-9-]+)/)?.[1];
  if (!id) throw new Error("Missing private preview");
  // A personal grant lets the member invite others without exposing the
  // owner's roster or the private preview, even if they know its URL.
  expect(await app.db.share({ modelId: model, userId: other.id, invitedBy: owner.id, role: "view" })).toBe(true);
  const member = { headers: { cookie: other.cookie } };
  const memberShare = await (await fetch(base + "/models/" + model + "/share", member)).text();
  expect(memberShare).toContain("Invite someone");
  expect(memberShare).not.toContain("who-can-open");
  expect(memberShare).not.toContain(route);
  expect(memberShare).not.toContain(id);
  for (const endpoint of ["walk", "drawings"]) {
    expect((await fetch(base + "/showcase-preview/" + id + "/" + endpoint, member)).status).toBe(404);
  }
  await app.db.unshare(model, other.id, owner.id);
  expect((await fetch(base + "/showcase-preview/" + id + "/walk")).status).toBe(404);
  expect((await fetch(base + "/showcase/" + id + "/walk")).status).toBe(404);
  expect(await feed()).toBe("[]");
  expect((await manage({ id, action: "publish" })).status).toBe(409);
  expect((await manage({ id, action: "publish", consent: "yes", portfolio: "yes" })).status).toBe(409);
  expect((await manage({ id, action: "publish", consent: "yes" })).status).toBe(303);
  const link = (await page()).match(/showcase\/([a-f0-9-]+)/)?.[1];
  if (!link) throw new Error("Missing public link");
  expect(await feed()).toBe("[]");
  const drawings = base + "/showcase/" + link + "/drawings";
  expect(await (await fetch(drawings)).text()).toBe(pdf.toString());
  const walk = base + "/showcase/" + link + "/walk";
  const body = await (await fetch(walk)).text();
  expect(body).toContain('"modelId":"play"');
  expect(body).not.toContain("Private title");
  expect(body).not.toContain(owner.id);
  const { main } = await app.models.host(model);
  const wall: Command = { type: "create_element", elementId: asElementId("later-wall"), kind: "wall", levelId: "level-1",
    size: { thicknessMm: 200 }, placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 4000, y: 0 } } };
  expect((await main.sequencer.submit({ actor: { id: owner.id, name: "Author", kind: "human" },
    idempotencyKey: "wall", baseRevision: revision, command: wall })).status).toBe("committed");
  expect(await (await fetch(walk)).text()).toBe(body);
  expect((await manage({ ...draft, revision: String((await app.models.head(model)).revision) })).status).toBe(409);
  expect((await manage({ action: "withdraw", id, link })).status).toBe(303);
  expect((await fetch(walk)).status).toBe(404);
  expect((await fetch(drawings)).status).toBe(404);
  expect((await manage({ id, action: "publish", consent: "yes" })).status).toBe(409);
  const fresh = (await page()).match(/showcase-preview\/([a-f0-9-]+)/)?.[1];
  if (!fresh) throw new Error("Missing refreshed private preview");
  expect((await manage({ id: fresh, action: "publish", consent: "yes", listed: "yes" })).status).toBe(303);
  expect(await feed()).toContain("Test tour");
  expect((await fetch(walk)).status).toBe(404);
  expect((await manage({ action: "withdraw", id, link })).status).toBe(409);
}, 60_000);

test("portfolio publication requires a live grant and never opts into the general gallery", async () => {
  const owner = await signUp("Studio");
  await app.db.confirmEmail(owner.id, "studio@example.test");
  const created = await form("/models", { name: "Studio model", start: "blank" }, owner.cookie);
  const model = created.headers.get("location")?.match(/\/m\/([a-z0-9-]+)/)?.[1];
  if (!model) throw new Error("Expected a new model");
  const team = randomUUID();
  const orgs = app.db.organizations;
  expect(await orgs.change(owner.id, { action: "create", name: "Studio", team })).toBe(true);
  const route = "/models/" + model + "/releases";
  const save = { action: "save", title: "House", description: "Visit the house", organization: team, slug: "house",
    file: "", revision: String((await app.models.head(model)).revision) };
  expect((await form(route, save, owner.cookie)).status).toBe(409);
  expect(await orgs.change(owner.id, { action: "share", model, team, grant: "view", previous: null })).toBe(true);
  expect((await form(route, save, owner.cookie)).status).toBe(303);
  const page = await (await fetch(base + route, { headers: { cookie: owner.cookie } })).text();
  const id = page.match(/showcase-preview\/([a-f0-9-]+)/)?.[1];
  if (!id) throw new Error("Missing studio preview");
  expect((await form(route, { id, action: "publish", consent: "yes", portfolio: "yes" }, owner.cookie)).status).toBe(303);
  const catalog = base + "/api/showcases?organization=" + team;
  const tours = await (await fetch(catalog + "&slug=house")).text();
  expect(tours).toContain("Visit the house");
  expect(await (await fetch(catalog + "&slug=other")).text()).toBe("[]");
  expect(await (await fetch(base + "/api/showcases")).text()).not.toContain("Visit the house");
  const link = tours.match(/"id":"([a-f0-9-]+)"/)?.[1];
  if (!link) throw new Error("Missing studio link");
  expect((await fetch(base + "/showcase/" + link + "/walk")).status).toBe(200);
  expect(await orgs.change(owner.id, { action: "share", model, team, grant: null, previous: "view" })).toBe(true);
  expect(await (await fetch(catalog)).text()).toBe("[]");
  expect((await fetch(base + "/showcase/" + link + "/walk")).status).toBe(404);
}, 60_000);
