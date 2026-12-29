/**
 * @jest-environment node
 *
 * Keep filesystem, index and authorization spies separate from the full
 * Showcase issue tests so their shared, exact starter remains available.
 */
import { chmod, readdir, rm } from "node:fs/promises";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { shareByInvitation } from "../__fixtures__/invitation";
import { HOSTED_PROJECT_ID } from "../src/assistant-tools";
import type { ObjectStore } from "@permitzip/bim-object-store";
import { openDb, type WebStore } from "../src/db";
import { createModelFileStore } from "../src/model-file-store";
import { memoryObjectStore } from "@permitzip/bim-object-store/memory";
import { ObjectStoreUnavailable } from "@permitzip/bim-object-store/errors";
import { err, ok, valueOrThrow } from "@permitzip/bim-object-store/result";
import { readAll } from "@permitzip/bim-object-store/streams";
import { modelFileId, type NewModelFile } from "../src/model-files";
import { dataDir, base, BUILDING, onDisk, start, stop, post, get, signUp, makeModel, seedExistingModel, rows, userId, connectAssistant, answerOf, sha, pdf, setsDir, storePrint, storeIssue, exists, useModelFilesHost } from "../__fixtures__/model-files";

useModelFilesHost();

test("deleting a model deletes its files' rows and contents and leaves another model's alone", async () => {
  await start();
  const owner = await signUp("owner@example.com", "Olive Owner");
  const doomed = await makeModel(owner, "East plant");
  const kept = await makeModel(owner, "West plant");
  const person = userId("owner@example.com");
  await stop();
  const print = await storePrint(person, doomed, { stamp: "2026-11-20T09:00:00.000Z", revision: 3, bytes: pdf("doomed print") });
  await storePrint(person, `${doomed}~b-1`, { stamp: "2026-11-20T10:00:00.000Z", revision: 4, bytes: pdf("doomed branch print"), folder: `${doomed}_b-1` });
  const issue = await storeIssue(person, doomed, { issueId: "11111111-2222-4333-8444-555555555555", name: "Issued for bid", stamp: "2026-11-21T09:00:00.000Z", revision: 5, bytes: pdf("doomed issue") });
  const keptPrint = await storePrint(person, kept, { stamp: "2026-11-22T09:00:00.000Z", revision: 2, bytes: pdf("kept print") });
  const keptIssue = await storeIssue(person, kept, { issueId: "99999999-2222-4333-8444-555555555555", name: "Issued for permit", stamp: "2026-11-23T09:00:00.000Z", revision: 2, bytes: pdf("kept issue") });
  const running = await start();
  await running.settled();
  expect(rows("SELECT count(*) AS n FROM model_files")).toEqual([{ n: 5 }]);

  expect((await post(`/models/${doomed}/delete`, {}, owner)).status).toBe(303);
  expect(rows("SELECT model_id FROM model_files ORDER BY created_at")).toEqual([{ model_id: kept }, { model_id: kept }]);
  const files = path.join(dataDir, "assistant-files");
  expect(await exists(path.join(files, print))).toBe(false);
  expect(await exists(path.join(files, issue))).toBe(false);
  expect(await exists(path.dirname(path.join(files, issue)))).toBe(false);
  expect((await readdir(path.join(setsDir(person), BUILDING, "sets"))).sort()).toEqual([kept]);
  expect((await readdir(path.join(setsDir(person), BUILDING, "issues"))).sort()).toEqual(["99999999-2222-4333-8444-555555555555"]);
  expect((await get(`/files/${modelFileId(print)}`, owner)).status).toBe(404);
  expect((await get(`/files/${modelFileId(keptPrint)}`, owner)).status).toBe(200);
  expect((await get(`/files/${modelFileId(keptIssue)}`, owner)).status).toBe(200);

  // A file the disk refuses to read is a 503 that says to try again, not a crash or a missing file.
  const unreadable = path.join(files, keptIssue);
  // Windows chmod changes the read-only attribute, and root can read mode 000.
  // Inject the same open failure only where a mode change cannot deny the read.
  const fs = jest.requireActual<typeof import("node:fs/promises")>("node:fs/promises");
  const openFile = fs.open;
  const denied = process.platform === "win32" || process.getuid?.() === 0
    ? jest.spyOn(fs, "open").mockImplementation(async (file, flags, mode) => {
        if (file === unreadable) throw Object.assign(new Error("Permission denied"), { code: "EACCES" });
        return openFile(file, flags, mode);
      })
    : null;
  if (!denied) await chmod(unreadable, 0o000);
  try {
    const refused = await get(`/files/${modelFileId(keptIssue)}`, owner);
    expect(refused.status).toBe(503);
    expect(await refused.text()).toContain("answering right now. Try the download again in a minute.");
  } finally {
    if (denied) denied.mockRestore();
    else await chmod(unreadable, 0o644);
  }

  // A listed file whose contents went missing says so instead of failing.
  await rm(path.join(files, keptPrint));
  const gone = await get(`/files/${modelFileId(keptPrint)}`, owner);
  expect(gone.status).toBe(404);
  expect(await gone.text()).toContain("no longer stored on this server");
});

describe("the hosted set store", () => {
  async function store(): Promise<{ db: WebStore; sets: ReturnType<ReturnType<ReturnType<typeof createModelFileStore>["setFilesFor"]>>; files: ReturnType<typeof createModelFileStore> }> {
    const db = openDb(path.join(dataDir, "accounts.sqlite"));
    await db.createUser({ id: "alex", email: "alex@example.test", displayName: "Alex", passwordHash: null });
    await db.createModel({ id: "m-plantroom", ownerId: "alex", name: "Plant room" });
    const files = createModelFileStore({ ...onDisk(path.join(dataDir, "assistant-files")), files: db.files, origin: "https://app.example.test" });
    return { db, files, sets: files.setFilesFor("alex")({} as never, HOSTED_PROJECT_ID) };
  }

  test("records a set when its record lands, once, and links its PDF to the app", async () => {
    const { db, sets, files } = await store();
    try {
      const stem = `${BUILDING}/sets/m-plantroom/prints/2026-11-30T10-00-00-000Z-rev2-abc`;
      const bytes = pdf("a print");
      const stored = await sets.put(`${stem}.pdf`, bytes, "application/pdf");
      const id = modelFileId(`alex/sets/${stem}.pdf`);
      expect(stored).toEqual({ existed: false, downloadUrl: `https://app.example.test/files/${id}`, expiresInSeconds: 86_400 });
      // Nothing is listed until the record that names the PDF is stored, as the tools read a print.
      expect(await db.files.of("m-plantroom")).toEqual([]);
      const record = new TextEncoder().encode(JSON.stringify({ kind: "set_print", modelId: "m-plantroom", modelRevision: 2, pdfFile: `${stem}.pdf`, pdfSha256: sha(bytes),
        sheets: [], printedBy: "alex", printedAt: "2026-11-30T10:00:00.000Z" }));
      expect((await sets.put(`${stem}.json`, record, "application/json")).downloadUrl).toMatch(/^file:\/\//);
      expect(await db.files.of("m-plantroom")).toEqual([{ id, model_id: "m-plantroom", created_by: "alex", created_by_name: "Alex", kind: "printed_set", name: "Printed set",
        content_type: "application/pdf", size_bytes: bytes.byteLength, sha256: sha(bytes), revision: 2, created_at: "2026-11-30T10:00:00.000Z", storage_key: `alex/sets/${stem}.pdf` }]);
      // A retried tool call stores the same paths again and changes nothing.
      expect((await sets.put(`${stem}.pdf`, bytes, "application/pdf")).existed).toBe(true);
      await sets.put(`${stem}.json`, record, "application/json");
      expect(await db.files.of("m-plantroom")).toHaveLength(1);
      expect(await sets.link(`${stem}.pdf`)).toEqual({ downloadUrl: `https://app.example.test/files/${id}`, expiresInSeconds: 86_400 });
      expect((await sets.link(`${stem}.json`)).downloadUrl).toMatch(/^file:\/\//);
      expect(await sets.list(`${BUILDING}/sets/m-plantroom/prints`, 10)).toHaveLength(2);
      expect(new TextDecoder().decode((await sets.read(`${stem}.pdf`)) ?? new Uint8Array())).toContain("a print");
      expect(await sets.fileInProject({ storagePath: `${stem}.pdf`, name: "x", sizeBytes: 1, sha256: "x", userId: "alex" })).toMatchObject({ status: "not_filed" });
      const opened = valueOrThrow(await files.open({ storage_key: `alex/sets/${stem}.pdf` }));
      expect(opened?.info.sizeBytes).toBe(bytes.byteLength);
      expect(opened ? Buffer.from(await readAll(opened.body)).equals(Buffer.from(bytes)) : false).toBe(true);
      expect(await files.open({ storage_key: "../accounts.sqlite" })).toEqual(ok(null));
      expect(await files.open({ storage_key: "alex/sets/nothing.pdf" })).toEqual(ok(null));
    } finally { await db.close(); }
  });

  test("a retry after a failed index uses the published summary, not the attempted replacement", async () => {
    const { db, sets } = await store();
    try {
      const issueId = "11111111-2222-4333-8444-555555555555";
      const pdfFile = `${BUILDING}/issues/${issueId}/set.pdf`;
      const record = `${BUILDING}/sets/m-plantroom/issues/${issueId}.json`;
      const issuedAt = "2026-11-30T10:00:00.000Z";
      const bytes = pdf("one issue");
      const summary = (at: string) => Buffer.from(JSON.stringify({
        issueId, name: "Permit", modelRevision: 2, issuedAt: at, issuedBy: "alex", pdfFile, sheets: [],
      }));
      await sets.put(pdfFile, bytes, "application/pdf");
      jest.spyOn(db.files, "record").mockRejectedValueOnce(new Error("interrupted index"));
      await expect(sets.put(record, summary(issuedAt), "application/json")).rejects.toThrow("interrupted index");
      expect(await db.files.of("m-plantroom")).toEqual([]);
      expect((await sets.put(record, summary("2026-11-30T10:00:02.000Z"), "application/json")).existed).toBe(true);
      expect(await sets.read(record)).toEqual(new Uint8Array(summary(issuedAt)));
      expect(await db.files.of("m-plantroom")).toEqual([expect.objectContaining({ created_at: issuedAt, sha256: sha(bytes) })]);
    } finally { await db.close(); }
  });

  test("runs on any object store: records, reads, backfills and removes without a disk folder", async () => {
    const db = openDb(path.join(dataDir, "accounts.sqlite"));
    try {
      await db.createUser({ id: "alex", email: "alex@example.test", displayName: "Alex", passwordHash: null });
      await db.createModel({ id: "m-plantroom", ownerId: "alex", name: "Plant room" });
      const objects = memoryObjectStore();
      const files = createModelFileStore({ store: objects, localFileUrl: (key) => `memory:${key}`, files: db.files, origin: "https://app.example.test" });
      // SAFETY: the hosted set store never reads the tool call's context; the other tests here pass it the same way.
      const sets = files.setFilesFor("alex")({} as never, HOSTED_PROJECT_ID);
      const stem = `${BUILDING}/sets/m-plantroom/prints/2026-11-30T10-00-00-000Z-rev2-abc`;
      const bytes = pdf("a print in memory");
      await sets.put(`${stem}.pdf`, bytes, "application/pdf");
      await sets.put(`${stem}.json`, new TextEncoder().encode(JSON.stringify({ kind: "set_print", modelId: "m-plantroom", modelRevision: 2, pdfFile: `${stem}.pdf`,
        pdfSha256: sha(bytes), sheets: [{ number: "M-101", title: "Plant room" }], printedBy: "alex", printedByName: "Alex's assistant", printedAt: "2026-11-30T10:00:00.000Z" })), "application/json");
      const [row] = await db.files.of("m-plantroom");
      expect(row).toMatchObject({ kind: "printed_set", storage_key: `alex/sets/${stem}.pdf`, sha256: sha(bytes) });
      if (!row) throw new Error("no row");
      expect((await files.describe([row])).get(row.id)).toEqual({ sheets: [{ number: "M-101", title: "Plant room", revision: null }], madeWith: "Alex's assistant" });
      const opened = valueOrThrow(await files.open(row));
      expect(opened ? sha(await readAll(opened.body)) : null).toBe(sha(bytes));
      expect(await files.backfill()).toEqual({ found: 1, saved: 0, failed: 0 });
      expect(await files.backfill()).toBe("done_before");
      await files.removeStored("m-plantroom", [row]);
      expect(await files.open(row)).toEqual(ok(null));
      expect(await objects.list(`alex/sets/${BUILDING}/sets`)).toEqual(ok({ objects: [], folders: [] }));
    } finally { await db.close(); }
  });

  test.each([
    { on: "disk", store: () => onDisk(path.join(dataDir, "assistant-files")).store },
    { on: "object storage", store: () => memoryObjectStore() },
  ])("removes a deleted model's other folders after one fails, and logs the one left ($on)", async ({ store: open }) => {
    const db = openDb(path.join(dataDir, "accounts.sqlite"));
    const logged = jest.spyOn(console, "error").mockImplementation(() => {});
    try {
      const objects = open();
      const files = createModelFileStore({ store: objects, files: db.files, origin: "https://app.example.test" });
      const project = `alex/sets/${BUILDING}`;
      const rows = [`${project}/issues/issue-1/set.pdf`, `${project}/issues/issue-2/set.pdf`, `${project}/sets/m-plantroom_draft/prints/one.pdf`];
      const [first] = rows;
      // No row names these: Main's issue summary, and one for a branch that never printed.
      const [summary, branchSummary] = [`${project}/sets/m-plantroom/issues/issue-1.json`, `${project}/sets/m-plantroom_other/issues/issue-2.json`];
      const all = [...rows, summary, branchSummary];
      const fill = async () => { for (const key of all) valueOrThrow(await objects.put(key, pdf(key), { contentType: "application/pdf" })); };
      const kept = async () => (await Promise.all(all.map(async (key) => (valueOrThrow(await objects.head(key)) ? [key] : [])))).flat();
      const remove = () => files.removeStored("m-plantroom", rows.map((storage_key) => ({ storage_key })));
      const refused = (operation: "deletePrefix" | "list", folder: string) => err(new ObjectStoreUnavailable(operation, folder, "test", "refused"));

      await fill();
      const { deletePrefix, list } = objects;
      objects.deletePrefix = async (folder) => folder.endsWith("/issue-1") ? refused("deletePrefix", folder) : deletePrefix(folder);
      await remove();
      expect(await kept()).toEqual([first]);
      expect(logged.mock.calls.map(([, about]) => about)).toEqual([expect.objectContaining({ modelId: "m-plantroom", folder: `${project}/issues/issue-1` })]);

      // Only a branch folder that no row names needs the listing. When that fails, the rest still goes.
      logged.mockClear();
      objects.deletePrefix = deletePrefix;
      await fill();
      objects.list = async (folder) => refused("list", folder);
      await remove();
      expect(await kept()).toEqual([branchSummary]);
      expect(logged.mock.calls.map(([, about]) => about)).toEqual([expect.objectContaining({ modelId: "m-plantroom", folder: `${project}/sets` })]);

      // A later page that fails doesn't lose the branch folder an earlier page found.
      logged.mockClear();
      valueOrThrow(await objects.put(`${project}/sets/z-other/issues/issue-3.json`, pdf("another model's"), { contentType: "application/json" }));
      objects.list = async (folder, options) => options?.cursor === undefined ? list(folder, { limit: 1 }) : refused("list", folder);
      await remove();
      objects.list = list;
      expect(await kept()).toEqual([]);
      expect(logged).toHaveBeenCalledTimes(1);
      expect(valueOrThrow(await objects.head(`${project}/sets/z-other/issues/issue-3.json`))).not.toBeNull();
    } finally { logged.mockRestore(); await db.close(); }
  });

  test("the store keeps a row once, without a maker when the account is gone, never for a missing model, and drops it with its model", async () => {
    const { db } = await store();
    try {
      const file: NewModelFile = { modelId: "m-plantroom", createdBy: "nobody", kind: "issued_set", name: "Issued for permit", contentType: "application/pdf", sizeBytes: 12, sha256: "abc",
        revision: 4, createdAt: "2026-11-30T10:00:00.000Z", storageKey: "nobody/sets/x.pdf" };
      expect(await db.files.record(file)).toBe("saved");
      expect(await db.files.record({ ...file, name: "Changed" })).toBe("exists");
      expect(await db.files.record({ ...file, modelId: "m-missing", storageKey: "nobody/sets/y.pdf" })).toBe("no_model");
      expect(await db.files.byId(modelFileId("nobody/sets/x.pdf"))).toMatchObject({ name: "Issued for permit", created_by: null, created_by_name: null });
      expect(await db.files.byId(modelFileId("nobody/sets/y.pdf"))).toBeNull();
      await db.deleteModel("m-plantroom", "alex");
      expect(await db.files.byId(modelFileId("nobody/sets/x.pdf"))).toBeNull();
    } finally { await db.close(); }
  });
});

test.each([
  { suffix: "", revoke: "share" },
  { suffix: "/manifest", revoke: "share" },
  { suffix: "", revoke: "session" },
  { suffix: "/manifest", revoke: "session" },
  { suffix: "", revoke: "signing" },
  { suffix: "", revoke: "listing" },
])("rechecks access to remote issued file$suffix after revocation ($revoke)", async ({ suffix, revoke }) => {
  const bucket: ObjectStore = memoryObjectStore();
  const running = await start(bucket);
  const ownerEmail = "owner@example.test";
  const reviewerEmail = "reviewer@example.test";
  const owner = await signUp(ownerEmail, "Olive Owner");
  const reviewer = await signUp(reviewerEmail, "Rae Reviewer");
  const modelId = await makeModel(owner, "Studio");
  const files = createModelFileStore({ store: bucket, files: running.db.files, origin: base });
  const sets = files.setFilesFor(userId(ownerEmail))({} as never, HOSTED_PROJECT_ID);
  const issueId = "11111111-2222-4333-8444-555555555555";
  const folder = `${BUILDING}/issues/${issueId}`;
  const pdfFile = folder + "/set.pdf";
  const { downloadUrl } = await sets.put(pdfFile, pdf("studio"), "application/pdf");
  await sets.put(folder + "/manifest.json", Buffer.from(JSON.stringify({ issueId })), "application/json");
  await sets.put(`${BUILDING}/sets/${modelId}/issues/${issueId}.json`, Buffer.from(JSON.stringify({
    issueId, name: "Studio issue", modelRevision: 0, issuedAt: "2026-11-23T09:00:00Z", pdfFile,
  })), "application/json");
  const file = new URL(downloadUrl).pathname + suffix;
  await shareByInvitation(base, dataDir, { owner, recipient: reviewer, modelId, email: reviewerEmail, role: "view" });
  const before = await get(file, reviewer);
  expect(before.status).toBe(200);
  const bytes = new Uint8Array(await before.arrayBuffer());

  const logout = async () => { expect((await post("/logout", {}, reviewer)).status).toBe(303); };
  if (revoke === "signing") {
    const signed = "https://example.invalid/synthetic";
    bucket.signReadUrl = async () => { await logout(); return ok(signed); };
    const denied = await get(file, reviewer);
    expect(denied.status).toBe(404);
    expect(denied.headers.get("location")).toBeNull();
    bucket.signReadUrl = async () => ok(signed);
    expect((await get(file, owner)).headers.get("location")).toBe(signed);
    return;
  }
  if (revoke === "listing") {
    const page = `/models/${modelId}/files`;
    expect((await get(page, reviewer)).status).toBe(200);
    const read = bucket.getBytes.bind(bucket);
    jest.spyOn(bucket, "getBytes").mockImplementationOnce(async (key, options) => {
      const record = await read(key, options);
      await logout();
      return record;
    });
    const denied = await get(page, reviewer);
    expect(denied.status).toBe(404);
    expect(await denied.text()).not.toContain("Studio issue");
    expect(await (await get(page, owner)).text()).toContain("Studio issue");
    return;
  }

  const open = bucket.get.bind(bucket);
  const cancelled = jest.fn();
  jest.spyOn(bucket, "get").mockImplementationOnce(async (key) => {
    const stored = await open(key);
    if (!stored.ok || !stored.value) throw new Error("Missing stored fixture");
    const body = stored.value.body;
    const cancel = body.cancel.bind(body);
    jest.spyOn(body, "cancel").mockImplementation(async () => { cancelled(); await cancel(); });
    if (revoke === "session") await logout();
    else {
      const removed = await post(`/models/${modelId}/share/${userId(reviewerEmail)}/delete`, {}, owner);
      expect(removed.status).toBe(200);
    }
    return stored;
  });
  expect((await get(file, reviewer)).status).toBe(404);
  expect(cancelled).toHaveBeenCalledTimes(1);
  expect(new Uint8Array(await (await get(file, owner)).arrayBuffer())).toEqual(bytes);
});

test("the Files page describes later exact issues only for model members, leaving both downloads intact", async () => {
  const running = await start(undefined, undefined, true);
  const ownerEmail = "engineer@firm-a.example";
  const reviewerEmail = "coordinator@firm-b.example";
  const owner = await signUp(ownerEmail, "Firm A Engineer");
  const reviewer = await signUp(reviewerEmail, "Firm B Coordinator");
  const outsider = await signUp("not-shared@example.com", "No Access");
  const person = userId(ownerEmail);
  const modelId = await seedExistingModel(running, person, "Sample Coordination Building");
  const store = createModelFileStore({ ...onDisk(path.join(dataDir, "assistant-files")), files: running.db.files, origin: base });
  const sets = store.setFilesFor(person)({} as never, HOSTED_PROJECT_ID);
  const issue = async (issueId: string, name: string, issuedAt: string, numbers: readonly string[], matchHash = true) => {
    const pdfFile = `${BUILDING}/issues/${issueId}/set.pdf`;
    const bytes = pdf(name);
    const sheets = numbers.map((number) => ({ number, title: `Sheet ${number}`, revision: "A" }));
    await sets.put(pdfFile, bytes, "application/pdf");
    await sets.put(`${BUILDING}/issues/${issueId}/manifest.json`, Buffer.from(JSON.stringify({
      kind: "drawing_set", modelId, modelRevision: 12, issueId, pdfFile: "set.pdf", pdfSha256: matchHash ? sha(bytes) : "0".repeat(64), capturedAt: issuedAt, sheets,
    })), "application/json");
    await sets.put(`${BUILDING}/sets/${modelId}/issues/${issueId}.json`, Buffer.from(JSON.stringify({
      issueId, name, modelRevision: 12, issuedAt, issuedBy: person, issuedByName: "Firm A Engineer", pdfFile,
      sheets,
    })), "application/json");
    return sha(bytes);
  };
  const firstSha = await issue("11111111-2222-4333-8444-555555555551", "Issued for coordination", "2026-11-23T09:00:00.000Z", ["M-101", "M-102"]);
  const reissueSha = await issue("11111111-2222-4333-8444-555555555552", "Reissued for coordination", "2026-11-30T09:00:00.000Z", ["M-102"]);
  await issue("11111111-2222-4333-8444-555555555554", "Wrong manifest fingerprint", "2026-12-01T09:00:00.000Z", ["M-101", "M-102"], false);
  await issue("11111111-2222-4333-8444-555555555555", "Oversize sheet index", "2026-12-02T09:00:00.000Z",
    ["M-101", "M-102", ...Array.from({ length: 499 }, (_, i) => `X-${i}`)]);
  await shareByInvitation(base, dataDir, { owner, recipient: reviewer, modelId, email: reviewerEmail, role: "view" });

  for (const cookie of [owner, reviewer]) {
    const page = await get(`/models/${modelId}/files`, cookie);
    expect(page.headers.get("cache-control")).toMatch(/no-store/);
    const text = (await page.text()).replace(/<!-- -->/g, "").replace(/\s+/g, " ");
    const notes = [...text.matchAll(/data-testid="model-file-issued-again">([^<]*)</g)].map((m) => m[1]);
    expect(notes).toEqual([expect.stringContaining("Issued again later: M-102 in “Reissued for coordination”")]);
    expect(notes[0]).toContain("This set stays as it was issued; copies already downloaded are not changed.");
    // One of the two sheets was issued again, so the first set is not marked as wholly issued again.
    expect(text).not.toContain('data-testid="model-file-issued-again-badge"');
  }
  const source = `import { defineScript, documents } from "@permitzip/bim-script";
    export default defineScript({ kind: "layout", reads: { issuedAgain: true }, parameters: {},
      run(ctx) { ctx.report("History", documents.issuedAgain(ctx)); } });`;
  const call = (client: Client) => client.callTool({ name: "bim_run_script", arguments: { project_id: HOSTED_PROJECT_ID, model_id: modelId, script: { source } } });
  const reader = await connectAssistant(reviewer, "");
  const stranger = await connectAssistant(outsider, "");
  const warnings = jest.spyOn(console, "warn").mockImplementation(() => {});
  try {
    const report = answerOf(await call(reader));
    expect(report).toMatchObject({ status: "reported", report: [{ label: "History", value: [{
      every: false, name: "Issued for coordination", nextName: "Reissued for coordination", sheets: ["M-102"],
    }] }] });
    expect(JSON.stringify(report)).not.toMatch(/storage_key|manifest.json|Wrong manifest|Oversize/);
    expect(warnings).toHaveBeenCalledWith(expect.stringContaining("invalid issue manifest"), expect.objectContaining({
      key: expect.stringContaining("11111111-2222-4333-8444-555555555555/manifest.json"),
    }));
    expect(JSON.stringify(await call(stranger))).not.toContain("Reissued for coordination");
    const noAccess = jest.spyOn(running.db, "accessTo").mockResolvedValue(null);
    try { expect(JSON.stringify(await call(reader))).not.toContain("Reissued for coordination"); }
    finally { noAccess.mockRestore(); }
  } finally { warnings.mockRestore(); await reader.close(); await stranger.close(); }
  // Both exact URLs retain their own bytes. Neither is a redirect or grants model access.
  const firstRow = rows("SELECT id FROM model_files WHERE model_id = ? AND name = 'Issued for coordination'", modelId)[0];
  const laterRow = rows("SELECT id FROM model_files WHERE model_id = ? AND name = 'Reissued for coordination'", modelId)[0];
  expect(firstRow?.id).not.toEqual(laterRow?.id);
  expect(firstSha).not.toBe(reissueSha);
  for (const [fileId, digest] of [[firstRow?.id, firstSha], [laterRow?.id, reissueSha]]) {
    const route = `/files/${String(fileId)}`;
    const served = await get(route, reviewer);
    expect(served.status).toBe(200);
    expect(served.headers.get("location")).toBeNull();
    expect(sha(new Uint8Array(await served.arrayBuffer()))).toBe(digest);
    const denied = await get(route, outsider);
    expect(denied.status).toBe(404);
    expect(await denied.text()).not.toContain("%PDF-");
  }
  const hidden = await get(`/models/${modelId}/files`, outsider);
  expect(hidden.status).toBe(404);
  expect(await hidden.text()).not.toMatch(/Issued for coordination|Reissued for coordination/);

  // The reader had access at request start, then lost it during the object-store read.
  const initial = await running.db.accessTo(userId(reviewerEmail), modelId);
  expect(initial?.access).toBe("view");
  const results: number[] = [];
  for (const route of ["/models/" + modelId + "/files", "/files/" + String(firstRow?.id)]) {
    const access = jest.spyOn(running.db, "accessTo").mockResolvedValueOnce(initial).mockResolvedValue(null);
    try {
      const response = await get(route, reviewer);
      results.push(response.status);
      expect(await response.text()).not.toMatch(/Issued for coordination|Reissued for coordination|%PDF-/);
    } finally { access.mockRestore(); }
  }
  expect(results).toEqual([404, 404]);

  await issue("11111111-2222-4333-8444-555555555553", "Issued for construction", "2026-12-07T09:00:00.000Z", ["M-101", "M-102"]);
  const text = (await (await get(`/models/${modelId}/files`, reviewer)).text()).replace(/<!-- -->/g, "").replace(/\s+/g, " ");
  expect(text.match(/data-testid="model-file-issued-again-badge"/g)).toHaveLength(2);
  expect(text).toContain("Every sheet was issued again later: M-102 in “Reissued for coordination”");
  expect(text).toContain("; M-101 in “Issued for construction”");
}, 120_000);
