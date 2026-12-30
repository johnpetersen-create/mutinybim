/** @jest-environment node */
import { mkdtemp, writeFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { asRevision, type Changeset, type SavedVersion } from "@permitzip/bim-kernel";
import { createApp } from "../src/app";
import type { WebConfig } from "../src/config";
import { blankModel } from "../src/models";
import { readSavedVersionSummary, SAVED_SUMMARY_LIMITS, SavedSummaryUnavailable, savedVersionPath } from "../src/saved-version-summary";

async function fixture() {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "mutiny-saved-version-"));
  const config: WebConfig = {
    port: 0, host: "127.0.0.1", origin: "http://saved-version.example.test", dataDir,
    modelLimit: 5, signupOpen: true, providers: [], quote: null, secure: false,
  };
  const app = createApp(config, { editor: false });
  await app.listen();
  const base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  const get = (at: string, cookie = "") => fetch(`${base}${at}`, { redirect: "manual", headers: { cookie } });
  const post = (at: string, form: Record<string, string>, cookie = "") => fetch(`${base}${at}`, {
    method: "POST", redirect: "manual", headers: { origin: base, cookie, "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(form).toString(),
  });
  const account = async (email: string, name: string) => {
    const response = await post("/signup", { name, email, password: "example-fixture-passphrase" });
    const cookie = (response.headers.get("set-cookie") ?? "").match(/mutinybim_session=[^;]+/)?.[0];
    const user = await app.db.userByEmail(email);
    if (response.status !== 303 || !cookie || !user) throw new Error("The test account could not sign in.");
    return { cookie, user, email };
  };
  const model = async (ownerId: string, modelId: string) => {
    await app.models.create(modelId, "blank");
    await app.db.createModel({ id: modelId, ownerId, name: "Sample Workshop" });
    return modelId;
  };
  return { app, dataDir, config, account, model, get, post };
}

function links(html: string): URL[] {
  return [...html.matchAll(/data-testid="saved-version-link"[^>]*value="([^"]+)"/g)].map((match) => new URL(match[1] ?? ""));
}

function drawnIn(html: string, scheme: "light" | "dark"): boolean {
  return html.includes(`data-mutiny-scheme="${scheme}"`) && html.includes("--mutiny-surface:");
}

test("the owner gets one link per share, and only that person opens it, while the share lasts", async () => {
  const f = await fixture();
  try {
    const owner = await f.account("owner@example.test", "Owner");
    const viewer = await f.account("reviewer@example.test", "Reviewer");
    const other = await f.account("another@example.test", "Other reviewer");
    const outsider = await f.account("outsider@example.test", "Outsider");
    const modelId = await f.model(owner.user.id, "sample-workshop");
    const host = await f.app.models.host(modelId);
    const saved = await host.registry.saveVersion({ modelId, revision: 0, name: "Tuesday review", savedBy: owner.user.id });
    const setup = `/models/${modelId}/saved-versions/${saved.versionId}/0/share`;

    // A team member can open the model, but has no personal grant for a saved-version link.
    const db = new DatabaseSync(path.join(f.dataDir, "accounts.sqlite"));
    try {
      const now = new Date().toISOString();
      db.prepare("INSERT INTO teams (id, name, owner_id, created_at) VALUES ('crew', 'Private crew', ?, ?)").run(owner.user.id, now);
      db.prepare("INSERT INTO team_members (team_id, user_id, role, created_at) VALUES ('crew', ?, 'member', ?)").run(viewer.user.id, now);
      db.prepare("INSERT INTO team_shares (model_id, team_id, role, created_at) VALUES (?, 'crew', 'view', ?)").run(modelId, now);
    } finally { db.close(); }
    expect((await f.app.db.accessTo(viewer.user.id, modelId))?.access).toBe("view");
    const none = await (await f.get(setup, owner.cookie)).text();
    expect(none).toContain("No personal shares yet");
    expect(none).toContain("Team access alone does not create a link");
    expect(none).not.toContain("Private crew");
    expect(links(none)).toHaveLength(0);

    expect(await f.app.db.share({ modelId, userId: viewer.user.id, role: "view", invitedBy: owner.user.id })).toBe(true);
    expect(await f.app.db.share({ modelId, userId: other.user.id, role: "edit", invitedBy: owner.user.id })).toBe(true);
    await f.app.db.setColorScheme(owner.user.id, "light");
    await f.app.db.setColorScheme(viewer.user.id, "dark");

    const listed = await f.get(setup, owner.cookie);
    const listing = await listed.text();
    expect(listed.status).toBe(200);
    expect(listed.headers.get("cache-control")).toBe("private, no-store");
    expect(drawnIn(listing, "light")).toBe(true);
    expect(listing).toContain("Tuesday review");
    expect(listing).toContain("Saved version 0");
    expect(listing).not.toContain(outsider.email);
    // Shares can have the same creation time. Match the links by grant, not by row order.
    const grants = await f.app.db.sharesOf(modelId);
    const listedLinks = links(listing);
    const linkFor = (userId: string) => {
      const grant = grants.find((row) => row.user_id === userId);
      return grant?.grant_id ? listedLinks.find((link) => link.pathname === savedVersionPath(saved, grant.grant_id)) : undefined;
    };
    const mine = linkFor(viewer.user.id);
    const theirs = linkFor(other.user.id);
    if (!mine || !theirs) throw new Error("Expected a link for each share.");
    expect(listedLinks).toHaveLength(2);
    expect(mine.origin).toBe(f.config.origin);
    expect(mine.pathname).not.toBe(theirs.pathname);

    // A later edit to the model doesn't show on the saved version's page.
    const later = await host.main.sequencer.submit({
      idempotencyKey: "saved-version-later-level", baseRevision: 0, actor: { id: owner.user.id, name: "Owner", kind: "human" },
      command: { type: "create_level", levelId: "later-level", name: "Later roof level", elevationMm: 3000 },
    });
    expect(later.status).toBe("committed");
    const opened = await f.get(mine.pathname, viewer.cookie);
    const page = await opened.text();
    expect(opened.status).toBe(200);
    expect(opened.headers.get("cache-control")).toBe("private, no-store");
    expect(opened.headers.get("referrer-policy")).toBe("same-origin");
    expect(opened.headers.get("x-robots-tag")).toBe("noindex, nofollow");
    expect(drawnIn(page, "dark")).toBe(true);
    expect(page).toContain("Tuesday review");
    expect(page).toContain("Saved version 0");
    expect(page).toContain("Read only");
    expect(page).toContain("Level 1");
    expect(page).not.toContain("Later roof level");
    expect(page).not.toContain(other.email);
    expect((await host.main.sequencer.head()).revision).toBe(1);

    // The link names one share: nobody else opens it, and it isn't a key.
    expect((await f.get(theirs.pathname, other.cookie)).status).toBe(200);
    expect((await f.get(mine.pathname, other.cookie)).status).toBe(404);
    expect((await f.get(mine.pathname, owner.cookie)).status).toBe(404);
    expect((await f.get(mine.pathname, outsider.cookie)).status).toBe(404);
    expect((await f.get(setup, viewer.cookie)).status).toBe(404);
    expect((await f.get(mine.pathname.replace("/0/", "/1/"), viewer.cookie)).status).toBe(404);
    const anonymous = await f.get(mine.pathname);
    expect(anonymous.status).toBe(303);
    expect(await anonymous.text()).not.toContain("Tuesday review");

    // Removing the share ends the link, and sharing again makes a new one.
    expect((await f.post(`/models/${modelId}/share/${viewer.user.id}/delete`, {}, owner.cookie)).status).toBe(200);
    expect((await f.app.db.accessTo(viewer.user.id, modelId))?.access).toBe("view");
    expect((await f.get(mine.pathname, viewer.cookie)).status).toBe(404);
    expect(await f.app.db.share({ modelId, userId: viewer.user.id, role: "view", invitedBy: owner.user.id })).toBe(true);
    expect((await f.get(mine.pathname, viewer.cookie)).status).toBe(404);
    const fresh = links(await (await f.get(setup, owner.cookie)).text()).find((link) => link.pathname !== theirs.pathname);
    if (!fresh) throw new Error("No link for the new share.");
    expect(fresh.pathname).not.toBe(mine.pathname);
    expect((await f.get(fresh.pathname, viewer.cookie)).status).toBe(200);

    // A deleted saved version has no page.
    await host.registry.deleteVersion(modelId, saved.versionId);
    expect((await f.get(fresh.pathname, viewer.cookie)).status).toBe(404);
    expect((await f.get(setup, owner.cookie)).status).toBe(404);
  } finally { await f.app.close(); }
}, 60_000);

test("a former owner gets no recipients when ownership transfers during the share list read", async () => {
  const f = await fixture();
  try {
    const owner = await f.account("owner@example.test", "Owner");
    const viewer = await f.account("viewer@example.test", "Viewer");
    const modelId = await f.model(owner.user.id, "handover");
    const host = await f.app.models.host(modelId);
    const saved = await host.registry.saveVersion({ modelId, revision: 0, name: "Before handover", savedBy: owner.user.id });
    await f.app.db.share({ modelId, userId: viewer.user.id, role: "view", invitedBy: owner.user.id });
    expect(await f.app.db.transfers.offer("transfer", modelId, owner.user.id, viewer.user.id, "edit")).toMatchObject({ state: "open" });
    const list = f.app.db.sharesOf.bind(f.app.db);
    jest.spyOn(f.app.db, "sharesOf").mockImplementationOnce(async (id) => {
      const rows = await list(id);
      expect(await f.app.db.transfers.respond("transfer", viewer.user.id, "accept", 5)).toMatchObject({ state: "accepted" });
      return rows;
    });
    const response = await f.get(`/models/${modelId}/saved-versions/${saved.versionId}/0/share`, owner.cookie);
    expect((await f.app.db.accessTo(owner.user.id, modelId))?.access).toBe("edit");
    expect(response.status).toBe(404);
    const page = await response.text();
    expect(page).not.toContain(viewer.email);
    expect(links(page)).toHaveLength(0);
  } finally { await f.app.close(); }
}, 60_000);

test("a host response with the wrong model, version or summary revision never reaches the recipient", async () => {
  const f = await fixture();
  try {
    const owner = await f.account("owner@example.test", "Owner");
    const viewer = await f.account("reviewer@example.test", "Reviewer");
    const modelId = await f.model(owner.user.id, "pinned-model");
    const host = await f.app.models.host(modelId);
    const version = await host.registry.saveVersion({ modelId, revision: 0, name: "Review", savedBy: owner.user.id });
    await f.app.db.share({ modelId, userId: viewer.user.id, role: "view", invitedBy: owner.user.id });
    const [grant] = await f.app.db.sharesOf(modelId);
    if (!grant?.grant_id) throw new Error("No personal share");
    const link = savedVersionPath(version, grant.grant_id);
    const summary = { revision: 0, elements: 1, connections: 0, byKind: { level: 1 }, levels: ["Wrong summary"] };
    const read = jest.spyOn(f.app.models, "savedVersionSummary");
    for (const mismatch of [
      { version: { ...version, modelId: "other" }, summary },
      { version: { ...version, versionId: "different" }, summary },
      { version: { ...version, revision: 1 }, summary },
      { version, summary: { ...summary, revision: 1 } },
    ]) {
      read.mockResolvedValueOnce(mismatch);
      const reply = await f.get(link, viewer.cookie);
      expect(reply.status).toBe(404);
      expect(await reply.text()).not.toContain("Wrong summary");
    }
  } finally { await f.app.close(); }
}, 60_000);

test("a saved version whose history is gone says so, and never shows the current model", async () => {
  const f = await fixture();
  try {
    const owner = await f.account("owner@example.test", "Owner");
    const modelId = await f.model(owner.user.id, "sample-workshop");
    // An old bare file: a head at revision 2 and no changes kept before it.
    await writeFile(path.join(f.dataDir, "models", `${modelId}.json`), JSON.stringify({ ...blankModel(modelId), revision: asRevision(2) }));
    const host = await f.app.models.host(modelId);
    const saved = await host.registry.saveVersion({ modelId, revision: 1, name: "Old named version", savedBy: owner.user.id });
    const response = await f.get(`/models/${modelId}/saved-versions/${saved.versionId}/1/share`, owner.cookie);
    const text = await response.text();
    expect(response.status).toBe(409);
    expect(text).toContain("The history needed to rebuild this saved version is no longer kept.");
    expect(links(text)).toHaveLength(0);
    expect((await host.main.sequencer.head()).revision).toBe(2);
  } finally { await f.app.close(); }
}, 60_000);

describe("the summary's limits", () => {
  const version = (revision: number): SavedVersion => ({ modelId: "limits", versionId: "v1", revision, name: "Saved", savedBy: "owner", savedAt: "2026-01-01T00:00:00Z" });
  const noChanges = async (): Promise<readonly Changeset[]> => [];

  test("a version too far behind the current model is out of range", async () => {
    const head = { ...blankModel("limits"), revision: asRevision(SAVED_SUMMARY_LIMITS.revisionsBack + 5) };
    await expect(readSavedVersionSummary(head, version(4), noChanges)).rejects.toThrow(`up to ${SAVED_SUMMARY_LIMITS.revisionsBack} revisions back`);
    await expect(readSavedVersionSummary(head, version(5), noChanges)).rejects.toThrow("no longer kept");
  });

  test("a model past the size limit is too large", async () => {
    const base = blankModel("limits");
    const connections = Array.from({ length: SAVED_SUMMARY_LIMITS.connections + 1 }, () => base.connections[0]);
    const head = { ...base, connections } as unknown as typeof base;
    await expect(readSavedVersionSummary(head, version(0), noChanges)).rejects.toThrow("too large");
  });

  test("a version newer than the model, or of another model, isn't there", async () => {
    const head = blankModel("limits");
    await expect(readSavedVersionSummary(head, version(3), noChanges)).rejects.toBeInstanceOf(SavedSummaryUnavailable);
    await expect(readSavedVersionSummary(head, { ...version(0), modelId: "other" }, noChanges)).rejects.toBeInstanceOf(SavedSummaryUnavailable);
  });

  test("the current version reads without history", async () => {
    const summary = await readSavedVersionSummary(blankModel("limits"), version(0), noChanges);
    expect(summary.revision).toBe(0);
    expect(summary.levels).toContain("Level 1");
  });

  test("each share gets its own path for the same version", () => {
    const a = savedVersionPath(version(2), "grant-a");
    expect(a).toMatch(/^\/models\/limits\/saved-versions\/v1\/2\/[A-Za-z0-9_-]{64}$/);
    expect(savedVersionPath(version(2), "grant-b")).not.toBe(a);
    expect(savedVersionPath(version(2), "grant-a")).toBe(a);
  });
});
