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
import { canRepresent, Showcases } from "../src/showcases";
import { showcaseActions } from "../src/showcase-actions";
import type { ShowcaseRequest } from "@permitzip/bim-script";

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

async function placeWall(model: string, owner: string, id: string, x: number, y: number, endX: number, endY: number) {
  const { main } = await app.models.host(model);
  const wall: Command = { type: "create_element", elementId: asElementId(id), kind: "wall", levelId: "level-1",
    size: { thicknessMm: 200 }, placement: { kind: "line", start: { x, y }, end: { x: endX, y: endY } } };
  expect((await main.sequencer.submit({ actor: { id: owner, name: "Author", kind: "human" },
    idempotencyKey: id, baseRevision: (await app.models.head(model)).revision, command: wall })).status).toBe("committed");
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
  await placeWall(model, owner.id, "first", -4000, -3000, 4000, -3000);
  await placeWall(model, owner.id, "second", -4000, -3000, -4000, 3000);
  await placeWall(model, owner.id, "third", 4000, -3000, 4000, 3000);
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
  for (const endpoint of ["walk", "drawings", "poster"]) {
    expect((await fetch(base + "/showcase-preview/" + id + "/" + endpoint, member)).status).toBe(404);
  }
  const preview = base + "/showcase-preview/" + id + "/poster";
  expect((await fetch(preview)).status).toBe(404);
  const privateImage = await fetch(preview, { headers: { cookie: owner.cookie } });
  expect(privateImage.status).toBe(200);
  expect(privateImage.headers.get("cross-origin-resource-policy")).toBe("same-origin");
  const png = Buffer.from(await privateImage.arrayBuffer());
  expect(png.subarray(1, 4).toString()).toBe("PNG");
  expect(png.readUInt32BE(16)).toBe(720);
  expect(png.readUInt32BE(20)).toBe(450);
  expect(png.toString("latin1")).not.toContain("Private title");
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
  const poster = base + "/showcase/" + link + "/poster";
  const picture = await fetch(poster);
  expect(picture.headers.get("content-type")).toBe("image/png");
  expect(picture.headers.get("cache-control")).toBe("no-store");
  expect(picture.headers.get("cross-origin-resource-policy")).toBe("cross-origin");
  expect(Buffer.from(await picture.arrayBuffer()).equals(png)).toBe(true);
  await placeWall(model, owner.id, "later-wall", 0, 0, 4000, 0);
  expect(Buffer.from(await (await fetch(poster)).arrayBuffer()).equals(png)).toBe(true);
  expect(await (await fetch(walk)).text()).toBe(body);
  expect((await manage({ ...draft, revision: String((await app.models.head(model)).revision) })).status).toBe(409);
  expect((await manage({ action: "withdraw", id, link })).status).toBe(303);
  expect((await fetch(walk)).status).toBe(404);
  expect((await fetch(drawings)).status).toBe(404);
  expect((await fetch(poster)).status).toBe(404);
  expect((await manage({ id, action: "publish", consent: "yes" })).status).toBe(409);
  const fresh = (await page()).match(/showcase-preview\/([a-f0-9-]+)/)?.[1];
  if (!fresh) throw new Error("Missing refreshed private preview");
  expect((await manage({ id: fresh, action: "publish", consent: "yes", listed: "yes" })).status).toBe(303);
  expect(await feed()).toContain("Test tour");
  expect(await feed()).toContain('"hasPoster":true');
  expect((await fetch(poster)).status).toBe(404);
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
  await placeWall(model, owner.id, "studio-wall", 0, 0, 5000, 0);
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
  expect((await fetch(base + "/showcase/" + link + "/poster")).status).toBe(200);
  expect(await orgs.change(owner.id, { action: "share", model, team, grant: null, previous: "view" })).toBe(true);
  expect(await (await fetch(catalog)).text()).toBe("[]");
  expect((await fetch(base + "/showcase/" + link + "/walk")).status).toBe(404);
  expect((await fetch(base + "/showcase/" + link + "/poster")).status).toBe(404);
}, 60_000);

test("the script host and browser share one release, recheck authority, and reject stale decisions", async () => {
  const account = await signUp("Publisher");
  await app.db.confirmEmail(account.id, "publisher@example.test");
  const owner = await app.db.userById(account.id);
  const editor = await app.db.userById((await signUp("Editor")).id);
  if (!owner || !editor) throw new Error("Expected two accounts");
  const created = await form("/models", { name: "Test workshop", start: "blank" }, account.cookie);
  const model = created.headers.get("location")?.match(/\/m\/([a-z0-9-]+)/)?.[1];
  if (!model) throw new Error("Expected a model");
  const revision = (await app.models.head(model)).revision;
  const team = randomUUID();
  const orgs = app.db.organizations;
  expect(await orgs.change(owner.id, { action: "create", name: "Workshop", team })).toBe(true);
  expect(await orgs.change(owner.id, { action: "share", model, team, grant: "view", previous: null })).toBe(true);
  const releases = new Showcases(path.join(dataDir, "showcases.sqlite"), app.db);
  try {
    const { run } = showcaseActions({
      origin: base, db: app.db, models: app.models, releases,
      revisionOf: (id, requested) => app.models.revisionOf(id, requested),
      fileStore: { describe: async () => new Map(), open: async () => { throw new Error("Unexpected render"); } }, meshFiles: async () => null, allowSave: () => true,
    });
    const live = async () => {};
    const revoked = async () => { throw new Error("Grant revoked"); };
    const act = (request: ShowcaseRequest, apply = false, check: () => Promise<void> = live) =>
      run(owner, model, revision, request, apply, check);
    const save = { action: "save", requestId: randomUUID(), title: "Workbench", organization: team } as const;
    await expect(run(editor, model, revision, { action: "status" }, false, live)).rejects.toMatchObject({ status: 404 });
    expect(await app.db.share({ modelId: model, userId: editor.id, invitedBy: owner.id, role: "edit" })).toBe(true);
    await expect(run(editor, model, revision, save, true, live)).rejects.toMatchObject({ status: 403 });
    await expect(run(owner, model, revision + 1, save, true, live)).rejects.toMatchObject({ status: 409 });
    await expect(act(save)).resolves.toMatchObject({ title: save.title, revision, company: "Workshop" });
    await expect(act(save, true, revoked)).rejects.toThrow("Grant revoked");
    await expect(act({ action: "status" })).resolves.toMatchObject({
      releases: [], organizations: [{ id: team, name: "Workshop" }], files: [],
    });
    const [draft, retry] = await Promise.all([act(save, true), act(save, true)]);
    expect(draft).toEqual(retry);
    expect(releases.mine(model, owner.id)).toHaveLength(1);
    await expect(act(save, true, revoked)).rejects.toThrow("Grant revoked");
    await expect(act({ ...save, title: "Changed" }, true)).rejects.toMatchObject({ status: 409 });
    const id = draft.id;
    if (typeof id !== "string") throw new Error("No private release");
    const page = () => fetch(base + "/models/" + model + "/releases", { headers: { cookie: account.cookie } }).then(r => r.text());
    expect(await page()).toContain("/showcase-preview/" + id);
    const publish = { action: "publish", id, consent: true, listed: true, portfolio: true } as const;
    await expect(act(publish)).resolves.toMatchObject({ id, link: null, listed: true, portfolio: true });
    await expect(act(publish, true, revoked)).rejects.toThrow("Grant revoked");
    expect(await releases.catalog(team, "")).toEqual([]);
    expect(await orgs.change(owner.id, { action: "share", model, team, grant: null, previous: "view" })).toBe(true);
    await expect(act(publish, true)).rejects.toMatchObject({ status: 409 });
    expect(await orgs.change(owner.id, { action: "share", model, team, grant: "view", previous: null })).toBe(true);
    const result = await act(publish, true);
    const link = result.link;
    if (typeof link !== "string") throw new Error("No public release");
    const url = base + "/showcase/" + link;
    await expect(act({ action: "status" })).resolves.toMatchObject({ releases: [{ id, link, available: true, requestId: save.requestId }] });
    expect(result.url).toBe(url);
    expect(result.embed).toContain(`<iframe src="${url}"`);
    expect(await page()).toContain(url);
    expect(await act(publish, true)).toEqual(result);
    await expect(act({ ...publish, listed: false }, true)).rejects.toMatchObject({ status: 409 });
    for (const feed of ["/api/showcases", "/api/showcases?organization=" + team]) {
      expect(await (await fetch(base + feed)).text()).toContain(link);
    }
    expect((await fetch(url + "/poster")).status).toBe(404); // Empty model has no poster.
    const withdraw = { action: "withdraw", id, link } as const;
    await expect(act(withdraw)).resolves.toMatchObject({ link, url });
    await expect(act(withdraw, true, revoked)).rejects.toThrow("Grant revoked");
    expect((await fetch(url + "/walk")).status).toBe(200);
    expect(await orgs.change(owner.id, { action: "share", model, team, grant: null, previous: "view" })).toBe(true);
    await expect(act({ action: "status" })).resolves.toMatchObject({ releases: [{ id, link, available: false }] });
    const retired = await act(withdraw, true);
    expect(retired).toMatchObject({ link: null, listed: false, portfolio: false });
    expect(retired.id).not.toBe(id);
    await expect(act(publish, true)).rejects.toMatchObject({ status: 409 });
    await expect(act(withdraw, true)).rejects.toMatchObject({ status: 409 });
    expect(await orgs.change(owner.id, { action: "share", model, team, grant: "view", previous: null })).toBe(true);
    expect((await fetch(url + "/walk")).status).toBe(404);
    expect(await releases.catalog(team, "")).toEqual([]);
    expect((await act(save, true)).id).toBe(retired.id);
    expect(releases.mine(model, owner.id)).toHaveLength(1);
  } finally {
    releases.close();
  }
}, 60_000);

test("covers are private by default, pinned, versioned and revoked with both listings", async () => {
  const owner = await signUp("Illustrator");
  await app.db.confirmEmail(owner.id, "illustrator@example.test");
  const other = await signUp("Bystander");
  const created = await form("/models", { name: "Covers", start: "blank" }, owner.cookie);
  const model = created.headers.get("location")?.match(/\/m\/([a-z0-9-]+)/)?.[1];
  if (!model) throw new Error("No model");
  const team = randomUUID();
  const orgs = app.db.organizations;
  expect(await orgs.change(owner.id, { action: "create", name: "Atelier", team })).toBe(true);
  expect(await orgs.change(owner.id, { action: "share", model, team, grant: "view", previous: null })).toBe(true);
  await placeWall(model, owner.id, "pinned", 0, 0, 6000, 0);
  const revision = (await app.models.head(model)).revision;
  const route = "/models/" + model + "/releases";
  const manage = (data: Record<string, string>) => form(route, data, owner.cookie);
  expect((await manage({ action: "save", revision: String(revision), title: "Gallery", organization: team,
    description: "", slug: "", file: "" })).status).toBe(303);
  const releases = new Showcases(path.join(dataDir, "showcases.sqlite"), app.db);
  try {
    const latest = () => releases.mine(model, owner.id)[0]!;
    const first = latest();
    const original = releases.poster(first);
    expect(original).toBeTruthy();
    const change = (item: typeof first, data: Buffer<ArrayBuffer> | null, cookie = owner.cookie, origin = base) =>
      fetch(base + route + "/" + item.id + "/cover", { method: "POST", body: data, headers: {
        cookie, origin, "content-type": "application/octet-stream", "x-cover-action": data ? "upload" : "auto",
        "x-cover-version": item.coverVersion ?? "original", "x-cover-link": item.link ?? "private",
      } });
    const pixels = Buffer.alloc(960 * 540 * 3, 120);
    expect((await change(first, pixels, other.cookie)).status).toBe(404);
    expect((await change(first, pixels, owner.cookie, "https://elsewhere.test")).status).toBe(403);
    expect((await change(first, Buffer.from("not pixels"))).status).toBe(400);
    expect((await change(first, pixels)).status).toBe(204);
    const draft = latest();
    expect(draft.id).not.toBe(first.id);
    expect(draft.customCover).toBe(true);
    expect((await fetch(base + "/showcase-preview/" + draft.id + "/poster")).status).toBe(404);
    const publish = { action: "publish", listed: "yes", portfolio: "yes", consent: "yes" };
    expect((await manage({ ...publish, id: first.id })).status).toBe(409);
    expect((await manage({ ...publish, id: draft.id })).status).toBe(303);
    const live = latest();
    expect((await change(draft, pixels)).status).toBe(409);
    const url = base + "/showcase/" + live.link;
    const read = async (suffix: string) => Buffer.from(await (await fetch(url + suffix)).arrayBuffer());
    const walk = await read("/walk");
    const uploaded = await read("/poster");
    expect(uploaded.readUInt32BE(16)).toBe(960);
    expect(uploaded.readUInt32BE(20)).toBe(540);
    for (const org of ["", team]) expect(await releases.catalog(org, "")).toContainEqual(
      expect.objectContaining({ id: live.link, hasPoster: true }));
    expect((await change(live, pixels.fill(40))).status).toBe(204);
    expect((await change(live, pixels)).status).toBe(409);
    expect(await read("/poster")).not.toEqual(uploaded);
    await placeWall(model, owner.id, "new", 0, 0, 0, 4500);
    expect((await change(latest(), null)).status).toBe(204);
    expect(await read("/poster")).toEqual(Buffer.from(original!));
    expect(await read("/walk")).toEqual(walk);
    expect(latest().link).toBe(live.link);
    expect(await orgs.change(owner.id, { action: "share", model, team, grant: null, previous: "view" })).toBe(true);
    expect((await change(latest(), pixels)).status).toBe(404);
    expect((await fetch(url + "/poster")).status).toBe(404);
    expect((await manage({ action: "withdraw", id: live.id, link: live.link! })).status).toBe(303);
    expect((await fetch(url + "/poster")).status).toBe(404);
  } finally { releases.close(); }
}, 60_000);

test("a company can delegate listed covers to viewers and revoke permission during generation", async () => {
  const owner = await signUp("Curator");
  const member = await signUp("Designer");
  await app.db.confirmEmail(owner.id, "curator@example.test");
  await app.db.confirmEmail(member.id, "designer@example.test");
  const actor = await app.db.userById(member.id);
  const created = await form("/models", { name: "House", start: "blank" }, owner.cookie);
  const model = created.headers.get("location")?.match(/\/m\/([a-z0-9-]+)/)?.[1];
  if (!model || !actor) throw new Error("Missing model or account");
  const team = randomUUID(), id = randomUUID();
  const { change } = app.db.organizations;
  expect(await change(owner.id, { action: "create", team, name: "Office" })).toBe(true);
  expect(await change(owner.id, { action: "invite", team, invitations: [{ id, email: "designer@example.test" }] })).toBe(true);
  expect(await change(member.id, { action: "accept", id })).toBe(true);
  expect(await change(owner.id, { action: "share", model, team, grant: "view", previous: null })).toBe(true);
  await placeWall(model, owner.id, "house", 0, 0, 6000, 0);
  const revision = (await app.models.head(model)).revision;
  const route = "/models/" + model + "/releases";
  const read = (url = route) => fetch(base + url, { headers: { cookie: member.cookie } });
  const manage = (fields: Record<string, string>) => form(route, fields, owner.cookie);
  const releases = new Showcases(path.join(dataDir, "showcases.sqlite"), app.db);
  try {
    const listed = () => releases.mine(model, owner.id).find(r => r.title === "Gallery")!;
    for (const title of ["Gallery", "Link only", "Draft"]) {
      expect((await manage({ action: "save", revision: String(revision), title, organization: team,
        description: "", slug: "", file: "" })).status).toBe(303);
      if (title === "Draft") continue;
      const snapshot = releases.mine(model, owner.id).find(r => r.title === title)!;
      expect((await manage({ action: "publish", id: snapshot.id, listed: title === "Gallery" ? "yes" : "", consent: "yes" })).status).toBe(303);
    }
    expect((await read()).status).toBe(403);
    const policy = { admin: [], manager: [], member: ["covers" as const] };
    expect(await change(owner.id, { action: "roles", team, previous: null, policy })).toBe(true);
    const current = listed(), link = current.link!;
    expect(await (await read("/models/" + model + "/share")).text()).toContain("Manage showcase covers");
    const page = await (await read()).text();
    expect(page).toContain(link);
    expect(page).not.toContain(current.id);
    expect(page).not.toMatch(/Link only|Draft|Withdraw/);
    expect((await form(route, { action: "withdraw", id: current.id, link }, member.cookie)).status).toBe(403);
    const upload = () => fetch(base + route + "/" + link + "/cover", { method: "POST", body: Buffer.alloc(960 * 540 * 3, 110),
      headers: { cookie: member.cookie, origin: base, "content-type": "application/octet-stream", "x-cover-action": "upload",
        "x-cover-version": current.coverVersion ?? "original", "x-cover-link": link } });
    expect((await upload()).status).toBe(204);
    expect((await upload()).status).toBe(409);
    const saved = listed();
    const { run } = showcaseActions({
      origin: base, db: app.db, models: app.models, releases,
      revisionOf: (key, requested) => app.models.revisionOf(key, requested),
      fileStore: { describe: async () => new Map(), open: async () => { throw new Error("Unexpected render"); } },
      meshFiles: async () => null, allowSave: () => true,
    });
    const request = { action: "cover", id: link, link, coverVersion: saved.coverVersion!,
      source: "auto", consent: true } as const;
    await expect(run(actor, model, revision, request, true, async () => {
      expect(await change(owner.id, { action: "roles", team, previous: policy, policy: { ...policy, member: [] } })).toBe(true);
    })).rejects.toMatchObject({ status: 409 });
    expect(listed().coverVersion).toBe(saved.coverVersion);
    // A new request after revocation has no prior lookup to confirm.
    await expect(run(actor, model, revision, request, false, async () => {})).rejects.toMatchObject({ status: 404 });
    expect((await read()).status).toBe(403);
    expect((await upload()).status).toBe(404);
  } finally { releases.close(); }
}, 120_000);
