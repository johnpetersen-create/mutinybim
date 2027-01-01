/**
 * @jest-environment node
 *
 * A model's stored files (#30): printed and issued sets get a row when the
 * tool families store them, the model's Files page lists them for everyone
 * who can open the model (view-only included) and nobody else, a download is
 * the stored bytes, sets stored before the table existed are listed once at
 * start, and restarts preserve captures.
 */
import { createHash, randomBytes } from "node:crypto";
import { readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { drawings } from "@permitzip/bim-mcp-packs";
import { shareByInvitation } from "../__fixtures__/invitation";
import { HOSTED_PROJECT_ID } from "../src/assistant-tools";
import { AwsClient } from "aws4fetch";
import type { ObjectStore } from "@permitzip/bim-object-store";
import { scopedObjectStore } from "@permitzip/bim-object-store/scoped";
import { parseObjectKey } from "@permitzip/bim-object-store/object-key";
import { describeObjectStore } from "../../../packages/bim-object-store/__tests__/contract";
import { parseStorage } from "../src/config";
import { openBucket } from "../src/s3-object-store";
import { openDb } from "../src/db";
import { createUploads } from "../src/uploads";
import { ifcReferences } from "../src/ifc-references";
import { PlanCutFailure } from "../src/ifc-plan-backgrounds";
import { managedFiles } from "../src/managed-files";
import { modelPictures } from "../client/model-pictures";
import { pictureBytes, readProjectPicture } from "@permitzip/bim-editor/host/project-picture";
import { checkPicture, PICTURE_LIMITS } from "@permitzip/bim-kernel";
import { AgentSession } from "@permitzip/bim-sync";
import WebSocket from "ws";
import { webRest, openSupabaseStore } from "../src/db-supabase";
import { createModelFileStore } from "../src/model-file-store";
import { ok, valueOrThrow } from "@permitzip/bim-object-store/result";
import { diskObjectStore } from "@permitzip/bim-object-store/disk";
import { downloadName, fileGroups, fileKindHint, fileKindLabel, formatBytes, isBearerExport, laterIssues, modelExportKind, modelFileId, type ModelFile, type NewModelFile } from "../src/model-files";
import { migrateSqliteToSupabase } from "../src/migrate-sqlite";
import { prepareStarterTemplates } from "../src/models";
import type { Fetch } from "../src/oauth";
import { dataDir, base, createDrawing, SETS_FAMILY, BUILDING, onDisk, start, stop, post, get, signUp, makeModel, seedExistingModel, rows, write, userId, connectAssistant, answerOf, sha, pdf, setsDir, storePrint, storeIssue, useModelFilesHost } from "../__fixtures__/model-files";

useModelFilesHost();

// Prepare the full sample at startup, as the hosted server does before it listens.
beforeAll(() => { prepareStarterTemplates(); });

test("a reader gets the exact active IFC upload and a stale panel cannot select another version", async () => {
  const id = "00000000-0000-4000-8000-000000000001";
  const versionId = "00000000-0000-4000-8000-000000000002";
  const fileId = "00000000-0000-4000-8000-000000000003";
  const newer = "00000000-0000-4000-8000-000000000004";
  const otherFile = "00000000-0000-4000-8000-000000000005";
  const bytes = await readFile(new URL("../../../scripts/bim/studio.ifc", import.meta.url), "utf8");
  const name = "L'entrée (A).ifc";
  const version = { id: versionId, fileId, number: 1, bytes: bytes.length, fragBytes: 8, originalFileName: name,
    createdAt: "2026-01-01", suppliedBy: { name: "Test", organization: null } };
  const reference = { id, label: "Entry", disciplines: ["architecture"], contributor: null, currentVersionId: versionId,
    adjustment: { x: 2, y: 0, z: 0, rotationDeg: 90 }, adjustedAt: null,
    versions: [{ ...version, id: newer, fileId: otherFile, number: 2 }, version] };
  let modelId = "";
  let linked = true;
  let onRead: (() => Promise<void>) | undefined;
  const fetchImpl: Fetch = async input => {
    const url = new URL(String(input));
    if (url.pathname.endsWith("/rpc/web_upload_usage")) return Response.json({ quota: 1000, used: bytes.length, reserved: 0, categories: { ifc: bytes.length } });
    if (url.pathname.endsWith("/uploads/" + fileId + "/0")) {
      await onRead?.();
      return new Response(bytes);
    }
    if (url.searchParams.get("model_id") !== "eq." + modelId) return Response.json([]);
    if (url.pathname.endsWith("/web_ifc_references")) return Response.json(linked ? [{ revision: 2, data: reference }] : []);
    if (url.pathname.endsWith("/storage_uploads") && url.searchParams.get("committed") === "is.true" && url.searchParams.get("id") === "eq." + fileId) {
      return Response.json([{ id: fileId, model_id: modelId, size_bytes: bytes.length, name, category: "ifc", committed: true, storage_backend_id: "test" }]);
    }
    return Response.json([]);
  };
  const config = { url: "https://example.test", secretKey: "test", fetchImpl };
  const db = webRest(config), managed = managedFiles(config);
  const uploads = createUploads(db, { id: "test", managed });
  const ifc = ifcReferences(db, uploads, managed);
  await start(undefined, { uploads, ifc });
  const owner = await signUp("owner@example.com", "Owner");
  const viewer = await signUp("reader@example.com", "Reader");
  const stranger = await signUp("other@example.com", "Other");
  modelId = await makeModel(owner, "Demo");
  await shareByInvitation(base, dataDir, { owner, recipient: viewer, modelId, email: "reader@example.com", role: "view" });
  const root = `/api/models/${modelId}/uploads`;
  const panel = await (await get(root + "/ifc", viewer)).json();
  expect(panel.canEdit).toBe(false);
  const session = await (await get(root + "/ifc?session", viewer)).json();
  expect(session[0].url).toBe(root + "/ifc/" + versionId);
  expect(session[0].sourceIfcDownloadPath).toBeUndefined();
  const plan = (cookie: string, extra = {}) => fetch(base + root + "/ifc?plan", {
    method: "POST", headers: { cookie, origin: base, "content-type": "application/json" },
    body: JSON.stringify({ kind: "plan", level: "Level 1", cutHeightMm: 1200, ...extra }),
  });
  expect((await plan(stranger)).status).toBe(404);
  const invalid = await plan(viewer, { fileId: otherFile });
  expect(invalid.status).toBe(409);
  expect(await invalid.json()).not.toHaveProperty("code");
  jest.spyOn(ifc, "plans").mockRejectedValueOnce(new PlanCutFailure("busy"));
  const busy = await plan(viewer);
  expect(busy.status).toBe(409);
  expect(await busy.json()).toMatchObject({ code: "plan_busy", error: expect.stringContaining("renderer is busy") });
  expect((await (await plan(viewer, { excludeReferenceIds: [id] })).json()).backgrounds).toEqual([]);
  const cut = await plan(viewer);
  expect(cut.status).toBe(200);
  expect(cut.headers.get("cache-control")).toContain("no-store");
  const background = (await cut.json()).backgrounds[0].plan;
  expect(background.id).toBe(id);
  // Studio IFC wall spans x=-2134..-2007 and y=5182..7315 mm. Rotate once and translate +2 m.
  expect(background.bounds).toEqual({ min: { x: -5315, y: -2134 }, max: { x: -3182, y: -2007 } });
  expect(background.layers[0].segments.length).toBeGreaterThan(0);
  const url = panel.references[0].sourceIfcDownloadPath;
  expect(url).toBe(`${root}/${fileId}?download&referenceId=${id}&versionId=${versionId}`);
  expect((await get(url)).status).toBe(401);
  expect((await get(url, stranger)).status).toBe(404);
  const file = await get(url, viewer);
  expect(file.headers.get("content-disposition")).toBe("attachment; filename*=UTF-8''L%27entr%C3%A9e%20%28A%29.ifc");
  expect(file.headers.get("cache-control")).toContain("no-store");
  expect(Buffer.from(await file.arrayBuffer())).toEqual(Buffer.from(bytes));
  expect((await get(url + "&versionId=" + newer, viewer)).status).toBe(404);
  // Switch while the storage provider is opening the file.
  onRead = async () => { reference.currentVersionId = newer; };
  expect((await get(url, viewer)).status).toBe(404);
  onRead = undefined;
  expect((await get(url, viewer)).status).toBe(404);
  expect((await get(url.replace(versionId, newer), viewer)).status).toBe(404);
  reference.currentVersionId = versionId;
  linked = false;
  expect((await get(url, viewer)).status).toBe(404);
  expect(await (await get(root + "/" + fileId + "?download", viewer)).text()).toBe(bytes);

  // Revoking either the viewer's share or the owner's session during storage I/O withholds the response.
  linked = true;
  onRead = async () => {
    const removed = await post(`/models/${modelId}/share/${userId("reader@example.com")}/delete`, {}, owner);
    expect(removed.status).toBe(200);
  };
  expect((await plan(viewer)).status).toBe(409);
  expect((await get(url, viewer)).status).toBe(404);
  onRead = async () => { expect((await post("/logout", {}, owner)).status).toBe(303); };
  expect((await get(url, owner)).status).toBe(404);
}, 120_000);

test("a picture painted on a part is read only through its own model, by people who can still open it", async () => {
  const fileId = "00000000-0000-4000-8000-000000000006";
  const bytes = new Uint8Array(32);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 9, 0, 0, 0, 9]);
  let modelId = "";
  let onRead: (() => Promise<void>) | undefined;
  // A store that holds one file, for one model, and answers only the exact row asked for.
  const fetchImpl: Fetch = async input => {
    const url = new URL(String(input));
    if (url.pathname.endsWith("/uploads/" + fileId + "/0")) {
      await onRead?.();
      return new Response(bytes);
    }
    if (url.pathname.endsWith("/rpc/web_upload_usage")) return Response.json({ quota: 1000, used: bytes.length, reserved: 0, categories: { asset: bytes.length } });
    const row = url.pathname.endsWith("/storage_uploads") && url.searchParams.get("model_id") === "eq." + modelId && url.searchParams.get("id") === "eq." + fileId;
    return Response.json(row ? [{ id: fileId, model_id: modelId, size_bytes: bytes.length, name: "logo.png", category: "asset", committed: true, storage_backend_id: "test" }] : []);
  };
  const config = { url: "https://example.test", secretKey: "test", fetchImpl };
  await start(undefined, { uploads: createUploads(webRest(config), { id: "test", managed: managedFiles(config) }) });
  const owner = await signUp("owner@example.com", "Owner");
  const viewer = await signUp("reader@example.com", "Reader");
  const stranger = await signUp("other@example.com", "Other");
  modelId = await makeModel(owner, "Demo");
  const elsewhere = await makeModel(owner, "Another");
  await shareByInvitation(base, dataDir, { owner, recipient: viewer, modelId, email: "reader@example.com", role: "view" });

  // The editor's own path: the material's mark, the page's port, this server, then the check on the bytes.
  const ref = { fileId, contentHash: `sha384:${createHash("sha384").update(bytes).digest("hex")}` };
  const read = async (model: string, cookie: string, id = fileId) => {
    const got = await readProjectPicture({ ...modelPictures(`/api/models/${model}/uploads/`, (url) => get(url, cookie)), upload: () => Promise.reject(new Error("not here")) }, model, id);
    return checkPicture(ref, got);
  };
  await expect(read(modelId, owner)).resolves.toMatchObject({ mime: "image/png" });
  await expect(read(modelId, viewer)).resolves.toMatchObject({ mime: "image/png" });
  expect((await get(`/api/models/${modelId}/uploads/${fileId}`, viewer)).headers.get("cache-control")).toBe("private, no-store");

  const refused = /isn't in this project, or you can't open it/;
  await expect(read(modelId, stranger)).rejects.toThrow(refused);
  // A record copied into another model names a file that model doesn't have, whoever opens it.
  await expect(read(elsewhere, owner)).rejects.toThrow(refused);
  // Nor can a record reach out of its model by what it calls the file.
  for (const id of [`../../${modelId}/uploads/${fileId}`, `${fileId}?download`, "https://example.test/x.png"]) {
    await expect(read(elsewhere, owner, id)).rejects.toThrow("The picture is no longer in the workspace");
  }

  // Sharing withdrawn while the file is being read holds the answer back, and every later one.
  onRead = async () => { expect((await post(`/models/${modelId}/share/${userId("reader@example.com")}/delete`, {}, owner)).status).toBe(200); };
  await expect(read(modelId, viewer)).rejects.toThrow(refused);
  onRead = undefined;
  await expect(read(modelId, viewer)).rejects.toThrow(refused);
  await expect(read(modelId, owner)).resolves.toMatchObject({ mime: "image/png" });
}, 120_000);

test("a branch's pictures are Main's files, read by whoever can still open Main and by nobody else", async () => {
  const fileId = "00000000-0000-4000-8000-000000000007";
  const bytes = new Uint8Array([1, 2, 3]);
  let modelId = "";
  const fetchImpl: Fetch = async input => {
    const url = new URL(String(input));
    if (url.pathname.endsWith("/uploads/" + fileId + "/0")) return new Response(bytes);
    if (url.pathname.endsWith("/rpc/web_upload_usage")) return Response.json({ quota: 1000, used: 3, reserved: 0, categories: { asset: 3 } });
    const row = url.pathname.endsWith("/storage_uploads") && url.searchParams.get("model_id") === "eq." + modelId && url.searchParams.get("id") === "eq." + fileId;
    return Response.json(row ? [{ id: fileId, model_id: modelId, size_bytes: 3, name: "logo.png", category: "asset", committed: true, storage_backend_id: "test" }] : []);
  };
  const files = { url: "https://example.test", secretKey: "test", fetchImpl };
  const { models } = await start(undefined, { uploads: createUploads(webRest(files), { id: "test", managed: managedFiles(files) }) });
  const maker = await signUp("maker@example.com", "Maker");
  const guest = await signUp("guest@example.com", "Guest");
  const viewer = await signUp("reader@example.com", "Reader");
  const stranger = await signUp("other@example.com", "Other");
  modelId = await makeModel(maker, "Demo");
  await shareByInvitation(base, dataDir, { owner: maker, recipient: guest, modelId, email: "guest@example.com", role: "edit" });
  await shareByInvitation(base, dataDir, { owner: maker, recipient: viewer, modelId, email: "reader@example.com", role: "view" });
  const main = await AgentSession.open({
    url: `${base.replace(/^http/, "ws")}/sync`, token: "local", modelId, actor: { id: userId("maker@example.com"), kind: "human", name: "Maker" }, timeoutMs: 4000,
    socketFactory: (url, handles) => {
      const ws = new WebSocket(url, { headers: { cookie: maker } });
      ws.on("open", handles.onOpen);
      ws.on("message", (data) => handles.onMessage(data.toString()));
      ws.on("close", (_code, reason) => handles.onClose(reason.toString()));
      ws.on("error", (error) => handles.onClose(error.message));
      return ws;
    },
  });
  const made = await main.lineageRequest({ type: "lineage_create", name: "Study", role: "private_option" }).finally(() => main.close());
  if (made.type !== "lineage_saved") throw new Error(JSON.stringify(made));
  const branch = made.lineage.id;
  await expect(models.changeCopyShare(modelId, { copyId: branch, creatorId: userId("maker@example.com"), userId: userId("guest@example.com"), capability: "read" })).resolves.toBe(true);

  // The branch, and a picture from the address the editor on that branch reads it at, which is Main's.
  const reach = async (cookie: string) => ({
    branch: (await get(`/api/projects/${modelId}/building-model?branch=${branch}`, cookie)).status,
    picture: await readProjectPicture({ ...modelPictures(`/api/models/${modelId}/uploads/`, (url) => get(url, cookie)), upload: () => Promise.reject(new Error("not here")) }, modelId, fileId).then((got) => got.length, () => "refused"),
  });
  expect(await reach(maker)).toEqual({ branch: 200, picture: 3 });
  expect(await reach(guest)).toEqual({ branch: 200, picture: 3 });
  expect(await reach(viewer)).toEqual({ branch: 404, picture: 3 });
  expect(await reach(stranger)).toEqual({ branch: 404, picture: "refused" });
  // The branch's own name is no address for files.
  expect((await get(`/api/models/${encodeURIComponent(`${modelId}~${branch}`)}/uploads/${fileId}`, maker)).status).toBe(404);

  // Left with a grant on the branch alone, a person has neither: a branch opens only for people Main is open to.
  expect((await post(`/models/${modelId}/share/${userId("guest@example.com")}/delete`, {}, maker)).status).toBe(200);
  expect(await reach(guest)).toEqual({ branch: 404, picture: "refused" });
  expect(await reach(maker)).toEqual({ branch: 200, picture: 3 });
}, 120_000);

test("a painted picture's download stops at its limit, whatever file the mark names", async () => {
  const port = (answer: Response) => ({ link: async () => Response.json({ download_url: "/x" }), bytes: async () => answer, upload: () => Promise.reject(new Error("not here")) });
  const over = /over 8 MB, the most a painted one may be/;
  // A server that says how big the file is: nothing of it is read.
  let pulled = 0;
  const endless = () => new ReadableStream<Uint8Array>({ pull: (c) => { pulled++; c.enqueue(new Uint8Array(1024 * 1024)); } }, { highWaterMark: 0 });
  await expect(readProjectPicture(port(new Response(endless(), { headers: { "content-length": String(500 * 1024 * 1024) } })), "m", "f")).rejects.toThrow(over);
  expect(pulled).toBe(0);
  // One that doesn't: reading stops at the limit.
  await expect(readProjectPicture(port(new Response(endless())), "m", "f")).rejects.toThrow(over);
  expect(pulled).toBe(PICTURE_LIMITS.bytes / 1024 / 1024 + 1);
  // Someone who stops waiting stops the request itself, through the page's own port.
  const asked: (AbortSignal | undefined)[] = [];
  const signal = new AbortController().signal;
  await readProjectPicture({ ...modelPictures("/files/", async (_url, given) => { asked.push(given); return new Response(new Uint8Array(1)); }), upload: port(new Response()).upload }, "m", "0".repeat(36), signal);
  expect(asked).toEqual([signal]);
  // One at the limit comes whole, and a picture on a sheet keeps the limits it had.
  const whole = new Uint8Array(PICTURE_LIMITS.bytes).fill(7);
  await expect(readProjectPicture(port(new Response(whole)), "m", "f")).resolves.toEqual(whole);
  await expect(pictureBytes(port(new Response(new Uint8Array(PICTURE_LIMITS.bytes + 1))), "/x")).resolves.toHaveLength(PICTURE_LIMITS.bytes + 1);
});

async function checkSetDownloads(bucket?: ObjectStore) {
  await start(bucket);
  const owner = await signUp("owner@example.com", "Olive Owner");
  const viewer = await signUp("viewer@example.com", "Vic Viewer");
  const stranger = await signUp("stranger@example.com", "Sid Stranger");
  const teammate = await signUp("teammate@example.com", "Tess Teammate");
  const modelId = await makeModel(owner, "Creative Studio", "sample");
  await shareByInvitation(base, dataDir, { owner, recipient: viewer, modelId, email: "viewer@example.com", role: "view" });

  const empty = await (await get(`/models/${modelId}/files`, owner)).text();
  expect(empty).toContain("No files yet");
  // The page says where it is and leads back: My models, the model, then Files.
  const trail = /<nav[^>]*data-testid="files-trail"[^>]*>([\s\S]*?)<\/nav>/.exec(empty)?.[1] ?? "";
  expect(trail).toContain('href="/models"');
  expect(trail).toContain(`href="/m/${modelId}?view=plan"`);
  expect(trail).toMatch(/aria-current="page"[^>]*>\s*Files\s*</);

  const assistant = await connectAssistant(owner, SETS_FAMILY);
  const printed = answerOf(await assistant.callTool({ name: "bim_print_set_pdf", arguments: { project_id: HOSTED_PROJECT_ID, model_id: modelId, sheets: ["M-501"] } }));
  expect(printed).toMatchObject({ status: "printed", sheets: [expect.objectContaining({ number: "M-501" })] });
  const issue = () => assistant.callTool({ name: "bim_issue_set", arguments: {
    project_id: HOSTED_PROJECT_ID, model_id: modelId, name: "Issued for permit", expected_revision: printed.revision, sheets: ["M-501"],
  } }).then(answerOf);
  const [first, second] = await Promise.all([issue(), issue()]).finally(() => assistant.close());
  const [issued, retry] = first.status === "issued" ? [first, second] : [second, first];
  expect(issued).toMatchObject({ status: "issued", filed: { status: "not_filed", reason: expect.stringContaining("Files page") } });
  expect(retry).toMatchObject({ status: "already_issued", pdf_sha256: issued.pdf_sha256, manifest_url: issued.manifest_url });

  // The links the tools hand back are this app's own, not paths on the server's disk.
  expect(printed.download_url).toMatch(new RegExp(`^${base}/files/f-[0-9a-f]{32}$`));
  expect(issued.download_url).toMatch(new RegExp(`^${base}/files/f-[0-9a-f]{32}$`));
  expect(issued.manifest_url).toBe(`${issued.download_url}/manifest`);
  const record = new URL(String(issued.manifest_url)).pathname;
  expect(await (await get(record, viewer)).json()).toMatchObject({ issueId: issued.issue_id, pdfSha256: issued.pdf_sha256 });
  expect((await get(record, stranger)).status).toBe(404);
  expect((await get(new URL(String(printed.download_url)).pathname + "/manifest", owner)).status).toBe(404);

  const saved = rows("SELECT kind, name, revision, sha256, size_bytes, content_type, created_by FROM model_files WHERE model_id = ? ORDER BY kind", modelId);
  expect(saved).toEqual([
    { kind: "issued_set", name: "Issued for permit", revision: issued.revision, sha256: issued.pdf_sha256, size_bytes: expect.any(Number), content_type: "application/pdf", created_by: userId("owner@example.com") },
    { kind: "printed_set", name: "Printed set", revision: printed.revision, sha256: printed.sha256, size_bytes: printed.bytes, content_type: "application/pdf", created_by: userId("owner@example.com") },
  ]);

  // A team the model is shared with to view: its member has no share of their own. The stranger's team has no grant.
  const at = "2026-11-30T00:00:00.000Z";
  write("INSERT INTO teams (id, name, owner_id, created_at) VALUES ('t-site', 'Site crew', ?, ?), ('t-other', 'Other crew', ?, ?)", userId("owner@example.com"), at, userId("stranger@example.com"), at);
  write("INSERT INTO team_members (team_id, user_id, role, created_at) VALUES ('t-site', ?, 'member', ?)", userId("teammate@example.com"), at);
  write("INSERT INTO team_shares (model_id, team_id, role, created_at) VALUES (?, 't-site', 'view', ?)", modelId, at);
  expect(rows("SELECT 1 AS own FROM model_shares WHERE user_id = ?", userId("teammate@example.com"))).toEqual([]);

  for (const [who, cookie] of [["the owner", owner], ["a view-only person", viewer], ["a view-only team member", teammate]] as const) {
    const page = await get(`/models/${modelId}/files`, cookie);
    expect([who, page.status]).toEqual([who, 200]);
    const html = await page.text();
    expect(html).toContain("Issued for permit");
    expect(html).toContain("Printed set");
    expect(html).toContain("from Olive Owner’s assistant (Test Assistant)");
    // Issued sets come first under their own heading, then check prints; each names its sheets from its own record.
    const text = html.replace(/<!-- -->/g, "").replace(/\s+/g, " ");
    expect(text.indexOf("Issued sets")).toBeGreaterThan(-1);
    expect(text.indexOf("Printed sets")).toBeGreaterThan(text.indexOf("Issued sets"));
    expect(text.match(/data-testid="model-file-sheets"/g)).toHaveLength(2);
    expect(text).toMatch(/1 sheet: M-501/);
    expect(text).toMatch(/M-501<\/span> [A-Z]/);
    // The kind label says what it means when pointed at, and doesn't share the Download button's colour.
    expect(text).toContain("Later edits never change it.");
    expect(text).toContain("Check prints of the saved model, for review. They are not issued.");
    expect(text).toContain("for review. It has not been issued.");
    const issuedLabel = /<span[^>]*title="Issued set:[^"]*"[^>]*>/.exec(text)?.[0] ?? "";
    expect(issuedLabel).toContain("border-(--mutiny-border)");
    expect(issuedLabel).not.toContain("bg-(--mutiny-accent)");
    expect(html.match(/href="\/files\/f-[0-9a-f]{32}"/g)).toHaveLength(2);
    const download = await get(new URL(String(printed.download_url)).pathname, cookie);
    expect([who, download.status]).toEqual([who, 200]);
    expect(download.headers.get("content-type")).toBe("application/pdf");
    expect(download.headers.get("content-disposition")).toBe(`attachment; filename="Creative-Studio-Printed-set-rev${String(printed.revision)}.pdf"`);
    expect(download.headers.get("x-content-type-options")).toBe("nosniff");
    const bytes = new Uint8Array(await download.arrayBuffer());
    expect(bytes.byteLength).toBe(printed.bytes);
    expect(sha(bytes)).toBe(printed.sha256);
    expect(new TextDecoder().decode(bytes.slice(0, 5))).toBe("%PDF-");
  }
  const issuedDownload = await get(new URL(String(issued.download_url)).pathname, viewer);
  expect(sha(new Uint8Array(await issuedDownload.arrayBuffer()))).toBe(issued.pdf_sha256);

  // Someone the model isn't shared with gets the same answer as for a file that never existed.
  expect((await get(`/models/${modelId}/files`, stranger)).status).toBe(404);
  const refused = await get(new URL(String(printed.download_url)).pathname, stranger);
  const unknown = await get(`/files/${modelFileId("nobody/sets/nothing.pdf")}`, stranger);
  expect([refused.status, unknown.status]).toEqual([404, 404]);
  expect((await refused.text()).replace(/\s+/g, " ")).toContain("That file isn&#x27;t here.");
  expect(await unknown.text()).not.toContain("%PDF-");
  const signedOut = await get(new URL(String(printed.download_url)).pathname);
  expect(signedOut.status).toBe(303);
  expect(signedOut.headers.get("location")).toMatch(/^\/login\?return_to=%2Ffiles%2Ff-/);

  // My models links to the page for the owner and for the person it is shared with.
  expect(await (await get("/models", owner)).text()).toContain(`href="/models/${modelId}/files"`);
  expect(await (await get("/models", viewer)).text()).toContain(`href="/models/${modelId}/files"`);
  expect(await (await get("/models", teammate)).text()).toContain(`href="/models/${modelId}/files"`);
  return { owner, stranger, file: new URL(String(issued.download_url)).pathname, digest: issued.pdf_sha256 };
}

/** The manifest can outlive a failed history write. Retry the same issue on another clock. */
async function checkIssueRecovery(store: ObjectStore) {
  const capturedAt = "2026-11-30T10:00:00.000Z";
  let interrupted = false;
  let manifestKey = "";
  let truncateManifest = false;
  const running = await start({
    ...store,
    async getBytes(key, options) {
      const result = await store.getBytes(key, options);
      if (truncateManifest && key === manifestKey && result.ok && result.value) return ok(result.value.slice(0, 12));
      return result;
    },
    async put(key, body, options) {
      if (!interrupted && key.endsWith("/manifest.json") && body instanceof Uint8Array) {
        manifestKey = key;
        // Model a capture on another writer's clock without changing the clock used for bucket signing.
        body = Buffer.from(JSON.stringify({ ...JSON.parse(new TextDecoder().decode(body)), capturedAt }));
      }
      if (!interrupted && key.includes(`${BUILDING}/sets/`) && key.includes("/issues/") && key.endsWith(".json")) {
        interrupted = true;
        throw new Error("interrupted before history");
      }
      return store.put(key, body, options);
    },
  });
  const owner = await signUp("owner@example.com", "Olive Owner");
  const modelId = await makeModel(owner, "Studio", "blank");
  await createDrawing(modelId, owner);
  const assistant = await connectAssistant(owner, SETS_FAMILY);
  const args = { project_id: HOSTED_PROJECT_ID, model_id: modelId, sheets: ["A-101"] };
  const rowsForIssue = () => rows("SELECT created_at, sha256 FROM model_files WHERE model_id = ? AND kind = 'issued_set'", modelId);
  const issueAndRetry = async () => {
    const printed = answerOf(await assistant.callTool({ name: "bim_print_set_pdf", arguments: args }));
    const issue = () => assistant.callTool({ name: "bim_issue_set", arguments: { ...args, name: "Permit", expected_revision: printed.revision } });
    expect((await issue()).isError).toBe(true);
    expect(interrupted).toBe(true);
    expect(rowsForIssue()).toEqual([]);
    const firstManifest = valueOrThrow(await store.getBytes(manifestKey));
    if (!firstManifest) throw new Error("missing manifest");
    truncateManifest = true;
    expect(await issue()).toMatchObject({ isError: true, content: [{ text: "Cannot confirm the saved manifest for this issue." }] });
    expect(rowsForIssue()).toEqual([]);
    truncateManifest = false;
    const issued = answerOf(await issue());
    expect(issued.status).toBe("issued");
    const retry = answerOf(await issue());
    expect(retry).toMatchObject({ status: "already_issued", issue_id: issued.issue_id, pdf_sha256: issued.pdf_sha256, download_url: issued.download_url });
    expect(valueOrThrow(await store.getBytes(manifestKey))).toEqual(firstManifest);
    expect(JSON.parse(new TextDecoder().decode(firstManifest))).toMatchObject({ capturedAt, issueId: issued.issue_id, pdfSha256: issued.pdf_sha256 });
    const files = createModelFileStore({ store, files: running.db.files, origin: base }).setFilesFor(userId("owner@example.com"))({} as never, HOSTED_PROJECT_ID);
    const history = await drawings.drawingSetHistory({ files, projectId: HOSTED_PROJECT_ID, modelId });
    expect(history.issues).toEqual([expect.objectContaining({ issueId: issued.issue_id, issuedAt: capturedAt, downloadUrl: issued.download_url })]);
    expect(rowsForIssue()).toEqual([{ created_at: capturedAt, sha256: issued.pdf_sha256 }]);
    return issued;
  };
  const issued = await issueAndRetry().finally(() => assistant.close());
  await stop();
  await start(store);
  const reopened = await get(new URL(String(issued.download_url)).pathname, owner);
  expect(sha(new Uint8Array(await reopened.arrayBuffer()))).toBe(issued.pdf_sha256);
  expect(rowsForIssue()).toEqual([{ created_at: capturedAt, sha256: issued.pdf_sha256 }]);
}

test("an interrupted issue retains its original capture on disk", async () => {
  await checkIssueRecovery(diskObjectStore(path.join(dataDir, "assistant-files")));
}, 120_000);

test("simultaneous calls issue one set on disk and only model readers can download it", async () => {
  await checkSetDownloads();
}, 120_000);

test("sets stored before the table existed are listed once at start, for the model each belongs to", async () => {
  await start();
  const owner = await signUp("owner@example.com", "Olive Owner");
  const first = await makeModel(owner, "East plant");
  const second = await makeModel(owner, "West plant");
  const person = userId("owner@example.com");
  await stop();

  const older = await storePrint(person, first, { stamp: "2026-11-20T09:00:00.000Z", revision: 3, bytes: pdf("first print") });
  await storePrint(person, first, { stamp: "2026-11-21T09:00:00.000Z", revision: 4, bytes: pdf("second print") });
  // A branch's sets folder (`<model>~<branch>` with the separator replaced) belongs to its model.
  await storePrint(person, `${first}~b-1`, { stamp: "2026-11-22T09:00:00.000Z", revision: 5, bytes: pdf("branch print"), folder: `${first}_b-1` });
  const issue = await storeIssue(person, second, { issueId: "11111111-2222-4333-8444-555555555555", name: "Issued for bid", stamp: "2026-11-23T09:00:00.000Z", revision: 7, bytes: pdf("the issue") });
  // Left out: a set of a model that is gone, a record whose PDF is missing, and a record that points outside the sets folders.
  await storePrint(person, "m-00000000000000000000", { stamp: "2026-11-24T09:00:00.000Z", revision: 1, bytes: pdf("orphan") });
  const lost = await storePrint(person, first, { stamp: "2026-11-25T09:00:00.000Z", revision: 6, bytes: pdf("lost") });
  await rm(path.join(dataDir, "assistant-files", lost));
  await writeFile(path.join(setsDir(person), BUILDING, "sets", first, "prints", "escape.json"), JSON.stringify({ kind: "set_print", modelId: first, modelRevision: 1,
    pdfFile: "../../../../accounts.sqlite", pdfSha256: "x", sheets: [], printedBy: person, printedAt: "2026-11-26T09:00:00.000Z" }));

  const running = await start();
  await running.settled();
  expect(rows("SELECT model_id, kind, name, revision, created_at FROM model_files ORDER BY created_at")).toEqual([
    { model_id: first, kind: "printed_set", name: "Printed set", revision: 3, created_at: "2026-11-20T09:00:00.000Z" },
    { model_id: first, kind: "printed_set", name: "Printed set", revision: 4, created_at: "2026-11-21T09:00:00.000Z" },
    { model_id: first, kind: "printed_set", name: "Printed set", revision: 5, created_at: "2026-11-22T09:00:00.000Z" },
    { model_id: second, kind: "issued_set", name: "Issued for bid", revision: 7, created_at: "2026-11-23T09:00:00.000Z" },
  ]);
  const listed = await (await get(`/models/${first}/files`, owner)).text();
  expect(listed).toContain("3 files. Issued sets first, each list newest first.");
  expect(listed.indexOf("Model Rev 5")).toBeLessThan(listed.indexOf("Model Rev 3"));
  const download = await get(`/files/${modelFileId(older)}`, owner);
  expect(Buffer.from(await download.arrayBuffer()).equals(pdf("first print"))).toBe(true);
  expect(Buffer.from(await (await get(`/files/${modelFileId(issue)}`, owner)).arrayBuffer()).equals(pdf("the issue"))).toBe(true);

  // Done once: a later start doesn't read the folders again, and listing the same sets twice saves nothing new.
  await stop();
  await storePrint(person, first, { stamp: "2026-11-27T09:00:00.000Z", revision: 8, bytes: pdf("written by hand later") });
  const again = await start();
  await again.settled();
  expect(rows("SELECT count(*) AS n FROM model_files")).toEqual([{ n: 4 }]);
  await rm(path.join(dataDir, "assistant-files", ".model-files-backfilled-v1"));
  const store = createModelFileStore({ ...onDisk(path.join(dataDir, "assistant-files")), files: again.db.files, origin: base });
  expect(await store.backfill()).toEqual({ found: 8, saved: 1, failed: 0 });
  expect(await store.backfill()).toBe("done_before");
});

test("the Supabase store records and lists files through RPCs", async () => {
  const seen: { path: string; body: unknown }[] = [];
  const row = { id: "f-1", model_id: "plant", created_by: "alex", created_by_name: "Alex", kind: "issued_set", name: "Issued for permit", content_type: "application/pdf",
    size_bytes: 2048, sha256: "abc", revision: 4, created_at: "2026-11-30T10:00:00+00:00", storage_key: "alex/sets/x.pdf" };
  const store = openSupabaseStore({ url: "https://example-project.supabase.co", secretKey: "test-secret", fetchImpl: async (input, init) => {
    const url = new URL(String(input));
    const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : null;
    seen.push({ path: url.pathname, body });
    if (url.pathname === "/rest/v1/rpc/web_record_model_file") return Response.json(body?.p_model === "plant" ? "saved" : "no_model");
    if (url.pathname === "/rest/v1/rpc/web_model_files") return Response.json(body?.p_model === "plant" || body?.p_id === "f-1" ? [row] : []);
    return Response.json([]);
  } });
  const file: NewModelFile = { modelId: "plant", createdBy: "alex", kind: "issued_set", name: "Issued for permit", contentType: "application/pdf", sizeBytes: 2048, sha256: "abc",
    revision: 4, createdAt: "2026-11-30T10:00:00.000Z", storageKey: "alex/sets/x.pdf" };
  expect(await store.files.record(file)).toBe("saved");
  expect(await store.files.record({ ...file, modelId: "gone" })).toBe("no_model");
  expect(await store.files.of("plant")).toEqual([row]);
  expect(await store.files.byId("f-1")).toEqual(row);
  expect(await store.files.byId("f-2")).toBeNull();
  expect(seen[0]).toEqual({ path: "/rest/v1/rpc/web_record_model_file", body: { p_id: modelFileId("alex/sets/x.pdf"), p_model: "plant", p_created_by: "alex", p_kind: "issued_set",
    p_name: "Issued for permit", p_content_type: "application/pdf", p_size_bytes: 2048, p_sha256: "abc", p_revision: 4, p_created_at: "2026-11-30T10:00:00.000Z", p_storage_key: "alex/sets/x.pdf" } });
  expect(seen.slice(2).map((s) => s.body)).toEqual([{ p_model: "plant", p_id: null }, { p_model: null, p_id: "f-1" }, { p_model: null, p_id: "f-2" }]);
});

test("the copier carries file rows to Postgres with the maker's remapped account", async () => {
  const sqlitePath = path.join(dataDir, "accounts.sqlite");
  const sqlite = openDb(sqlitePath);
  await sqlite.createUser({ id: "local-ada", email: "ada@example.com", displayName: "Ada", passwordHash: null });
  await sqlite.confirmEmail("local-ada", "ada@example.com");
  await sqlite.createModel({ id: "mdl-1", ownerId: "local-ada", name: "Studio" });
  await sqlite.files.record({ modelId: "mdl-1", createdBy: "local-ada", kind: "printed_set", name: "Printed set", contentType: "application/pdf", sizeBytes: 9, sha256: "abc",
    revision: 1, createdAt: "2026-11-30T10:00:00.000Z", storageKey: "local-ada/sets/x.pdf" });
  await sqlite.close();
  const posted: { path: string; body: unknown }[] = [];
  const fetchImpl: Fetch = async (input, init) => {
    const url = new URL(String(input));
    if (url.pathname === "/rest/v1/users" && (init?.method ?? "GET") === "GET") return Response.json([{ id: "pg-ada", email: "ada@example.com", password_hash: null, email_confirmed_at: "2026-11-01T00:00:00.000Z" }]);
    posted.push({ path: url.pathname, body: init?.body ? JSON.parse(String(init.body)) : null });
    return new Response(null, { status: 204 });
  };
  const summary = await migrateSqliteToSupabase({ sqlitePath, supabaseUrl: "https://example-project.supabase.co", secretKey: "test-secret", fetchImpl });
  expect(summary.tables.model_files).toBe(1);
  // The contents stay under the folder of the account that made them, so the key is copied as it is.
  expect(posted.find((p) => p.path === "/rest/v1/model_files")?.body).toEqual([
    { id: modelFileId("local-ada/sets/x.pdf"), model_id: "mdl-1", created_by: "pg-ada", kind: "printed_set", name: "Printed set", content_type: "application/pdf", size_bytes: 9,
      sha256: "abc", revision: 1, created_at: "2026-11-30T10:00:00.000Z", storage_key: "local-ada/sets/x.pdf" },
  ]);
});

test("a download's name, a size and a kind read plainly", () => {
  expect(downloadName("Sample Warehouse", { name: "Issued for permit", revision: 12, content_type: "application/pdf" })).toBe("Sample-Warehouse-Issued-for-permit-rev12.pdf");
  expect(downloadName("Café \"A\"\r\nx: y/../z", { name: "Set; rm -rf", revision: null, content_type: "application/pdf" })).toBe("Cafe-Ax-y..z-Set-rm--rf.pdf");
  expect(downloadName("“”", { name: "…", revision: null, content_type: "text/plain" })).toBe("file");
  expect([formatBytes(512), formatBytes(2048), formatBytes(350 * 1024), formatBytes(5.5 * 1024 * 1024), formatBytes(64 * 1024 * 1024)]).toEqual(["512 B", "2.0 KB", "350 KB", "5.5 MB", "64 MB"]);
  expect([fileKindLabel("printed_set"), fileKindLabel("issued_set"), fileKindLabel("printed_sheet")]).toEqual(["Printed set", "Issued set", "printed sheet"]);
  expect(fileKindHint({ kind: "issued_set", revision: 12 })).toBe("Issued set: drawn from a capture of the model at Rev 12 and kept as issued. Later edits never change it.");
  expect(fileKindHint({ kind: "printed_set", revision: null })).toBe("Printed set: a check print of the saved model, for review. It has not been issued.");
  expect(fileKindHint({ kind: "printed_sheet" as ModelFile["kind"], revision: 3 })).toBe("printed sheet");
  // Issued sets lead, a kind from a later release gets its own group, and a kind with no file gets none.
  const of = (id: string, kind: string) => ({ id, kind }) as unknown as ModelFile;
  const groups = fileGroups([of("a", "printed_set"), of("b", "printed_sheet"), of("c", "issued_set"), of("d", "printed_set")]);
  expect(groups.map((g) => [g.title, g.files.map((f) => f.id)])).toEqual([["Issued sets", ["c"]], ["Printed sets", ["a", "d"]], ["Printed sheet", ["b"]]]);
  expect(fileGroups([of("a", "printed_set")]).map((g) => g.title)).toEqual(["Printed sets"]);
  expect(downloadName("Sample Warehouse", { name: "RTU-1.glb", revision: 4, content_type: "model/gltf-binary" })).toBe("Sample-Warehouse-RTU-1-rev4.glb");
  expect(downloadName("Sample Warehouse", { name: "RTU-1.obj", revision: 4, content_type: "model/obj" })).toBe("Sample-Warehouse-RTU-1-rev4.obj");
  expect([fileKindLabel("export_3d"), fileKindLabel("export_ifc")]).toEqual(["3D export", "IFC export"]);
  expect(fileGroups([of("a", "export_3d"), of("b", "issued_set")]).map((g) => g.title)).toEqual(["Issued sets", "3D exports"]);
  // A script's renders: their own kind and group, saved as PNG or ZIP, and never released to a model token.
  expect([modelExportKind("still"), modelExportKind("flythrough"), modelExportKind("glb"), modelExportKind("ifc")]).toEqual(["export_render", "export_render", "export_3d", "export_ifc"]);
  expect(fileKindLabel("export_render")).toBe("Render");
  expect(fileKindHint({ kind: "export_render", revision: 7 })).toBe("Render: a path-traced still (PNG) or flythrough frames (ZIP of PNG) made from the saved model at Rev 7.");
  expect(fileGroups([of("a", "export_render"), of("b", "export_3d")]).map((g) => g.title)).toEqual(["3D exports", "Renders"]);
  expect(downloadName("Sample Pavilion", { name: "entry.png", revision: 5, content_type: "image/png" })).toBe("Sample-Pavilion-entry-rev5.png");
  expect(downloadName("Sample Pavilion", { name: "approach.zip", revision: 5, content_type: "application/zip" })).toBe("Sample-Pavilion-approach-rev5.zip");
  expect([isBearerExport("export_render", "image/png"), isBearerExport("export_render", "application/zip"), isBearerExport("export_3d", "model/gltf-binary")]).toEqual([false, false, true]);
  // LandXML and Radiance file exports get their own kinds, groups, and extensions, and require signed-in browser access.
  expect([modelExportKind("landxml"), modelExportKind("civil.landxml"), modelExportKind("radiance"), modelExportKind("electrical.radiance")]).toEqual([
    "export_landxml", "export_landxml", "export_radiance", "export_radiance",
  ]);
  expect([fileKindLabel("export_landxml"), fileKindLabel("export_radiance")]).toEqual(["LandXML export", "Radiance scene"]);
  expect(fileKindHint({ kind: "export_landxml", revision: 9 })).toBe("LandXML export: LandXML 1.2 surfaces, alignments, and pipe networks exported from the model at Rev 9.");
  expect(fileKindHint({ kind: "export_radiance", revision: 9 })).toBe("Radiance scene: ZIP archive of LBNL Radiance .rad, .ies, and .pts files exported from the model at Rev 9.");
  expect(fileGroups([of("a", "export_radiance"), of("b", "export_landxml"), of("c", "export_3d")]).map((g) => g.title)).toEqual([
    "3D exports", "LandXML exports", "Radiance scenes",
  ]);
  expect(downloadName("Sample Site", { name: "site-export.xml", revision: 9, content_type: "application/xml" })).toBe("Sample-Site-site-export-rev9.xml");
  expect([isBearerExport("export_landxml", "application/xml"), isBearerExport("export_radiance", "application/zip")]).toEqual([false, false]);
  // Individual view PDFs and saved drawing PNGs have their own kinds/groups and require signed-in access.
  expect([
    modelExportKind("pdf", "sheet"),
    modelExportKind("pdf", "view"),
    modelExportKind("view_pdf"),
    modelExportKind("png", "sheet"),
    modelExportKind("png", "view"),
    modelExportKind("sheet_png"),
    modelExportKind("view_png"),
  ]).toEqual(["export_pdf", "export_view_pdf", "export_view_pdf", "export_png", "export_png", "export_png", "export_png"]);
  expect([fileKindLabel("export_view_pdf"), fileKindLabel("export_png")]).toEqual(["View PDF", "Drawing PNG"]);
  expect(fileKindHint({ kind: "export_view_pdf", revision: 4 })).toBe("Review print of a single view at Rev 4. It has not been issued.");
  expect(fileKindHint({ kind: "export_png", revision: 4 })).toBe("Saved sheet or view PNG image from the model at Rev 4.");
  expect(fileGroups([of("a", "export_png"), of("b", "export_view_pdf"), of("c", "export_pdf")]).map((g) => g.title)).toEqual([
    "Sheet PDFs", "View PDFs", "Drawing PNGs",
  ]);
  expect([isBearerExport("export_view_pdf", "application/pdf"), isBearerExport("export_png", "image/png")]).toEqual([false, false]);
});

test("the base model file store refuses private-copy exports and drawing PDFs before writing bytes", async () => {
  const running = await start();
  const cookie = await signUp("copy-file-author@example.com", "Copy file author");
  const modelId = await makeModel(cookie, "Approved documents");
  const person = userId("copy-file-author@example.com");
  const root = path.join(dataDir, "copy-file-store");
  const sources: string[] = [];
  const store = createModelFileStore({ ...onDisk(root), files: running.db.files, origin: base, canPublishFrom: async (source) => {
    sources.push(source);
    return source === modelId;
  } });
  const copy = `${modelId}~private_wip`;
  const pdfPath = `${BUILDING}/sets/${modelId}_private_wip/prints/drawing.pdf`;
  const files = store.setFilesFor(person)({} as never, HOSTED_PROJECT_ID);
  const bytes = pdf("not for the shared Files page");
  await expect(files.put(pdfPath, bytes, "application/pdf")).rejects.toThrow("not published to Main");
  await expect(store.saveExport({
    personId: person, modelId: copy, target: "obj", label: "Private model", fileName: "draft.obj",
    mime: "model/obj", bytes, sha256: sha(bytes), revision: 1,
  })).rejects.toThrow("not published to Main");
  // Only the drawing PDF reaches the Main-publication policy. A script export never tries that path for a copy.
  expect(sources).toEqual([copy]);
  expect(rows("SELECT count(*) AS n FROM model_files")).toEqual([{ n: 0 }]);
  await expect(stat(root)).rejects.toMatchObject({ code: "ENOENT" });
});

test("sheet exports have their own review grouping, authenticated PDF link and original bytes", async () => {
  await start();
  const owner = await signUp("print@example.com", "Alex");
  const other = await signUp("elsewhere@example.com", "Dee");
  const modelId = await makeModel(owner, "Plan print");
  const db = openDb(path.join(dataDir, "accounts.sqlite"));
  const store = createModelFileStore({ ...onDisk(path.join(dataDir, "assistant-files")), files: db.files, origin: base });
  const bytes = Buffer.from("%PDF-1.7\nreview fixture\n");
  const saved = await store.saveExport({
    personId: userId("print@example.com"), modelId, target: "pdf",
    label: "M-101", fileName: "M-101.pdf", mime: "application/pdf", bytes, sha256: sha(bytes), revision: 2,
  });
  await db.close();
  const pathName = new URL(saved.downloadUrl).pathname;
  expect((await get(pathName, other)).status).toBe(404);
  const page = await (await get(`/models/${modelId}/files`, owner)).text();
  expect(page).toContain("Sheet PDFs");
  const file = await get(pathName, owner);
  expect(file.headers.get("content-type")).toBe("application/pdf");
  expect(file.headers.get("content-disposition")).toContain(".pdf");
  expect(Buffer.from(await file.arrayBuffer())).toEqual(bytes);
});

test("3D exports saved via saveExport appear in model files and download exact bytes", async () => {
  await start();
  const cookie = await signUp("exporter@example.com", "Alex");
  const modelId = await makeModel(cookie, "Export Shop", "sample");
  const userId = String(rows("SELECT id FROM users WHERE email = ?", "exporter@example.com")[0]?.id ?? "");
  const db = openDb(path.join(dataDir, "accounts.sqlite"));
  const store = createModelFileStore({ ...onDisk(path.join(dataDir, "assistant-files")), files: db.files, origin: base });
  const glbBytes = new Uint8Array([0x67, 0x6c, 0x54, 0x46, 2, 0, 0, 0, 12, 0, 0, 0]);
  const sha256 = createHash("sha256").update(glbBytes).digest("hex");
  const saved = await store.saveExport({
    personId: userId,
    modelId,
    target: "glb",
    label: "RTU-1 (GLB)",
    fileName: "RTU-1.glb",
    mime: "model/gltf-binary",
    bytes: glbBytes,
    sha256,
    revision: 2,
  });
  await db.close();

  expect(saved.downloadUrl).toBe(`${base}/files/${saved.fileId}`);
  const listPage = await get(`/models/${modelId}/files`, cookie);
  expect(listPage.status).toBe(200);
  const pageHtml = await listPage.text();
  expect(pageHtml).toContain("3D exports");
  expect(pageHtml).toContain("RTU-1 (GLB)");

  const dl = await get(`/files/${saved.fileId}`, cookie);
  expect(dl.status).toBe(200);
  expect(dl.headers.get("content-type")).toBe("model/gltf-binary");
  expect(dl.headers.get("content-disposition")).toContain(".glb");
  expect(new Uint8Array(await dl.arrayBuffer())).toEqual(glbBytes);
});

test("withdrawing a live-model share denies an existing issued PDF link without changing the saved bytes", async () => {
  const running = await start();
  const ownerEmail = "engineer@firm-a.example";
  const reviewerEmail = "coordinator@firm-b.example";
  const owner = await signUp(ownerEmail, "Firm A Engineer");
  const reviewer = await signUp(reviewerEmail, "Firm B Coordinator");
  const modelId = await makeModel(owner, "Sample Coordination Building");
  const bytes = pdf("approved coordination sheet");
  const person = userId(ownerEmail);
  const store = createModelFileStore({ ...onDisk(path.join(dataDir, "assistant-files")), files: running.db.files, origin: base });
  const sets = store.setFilesFor(person)({} as never, HOSTED_PROJECT_ID);
  const issueId = "11111111-2222-4333-8444-555555555555";
  const pdfFile = `${BUILDING}/issues/${issueId}/set.pdf`;
  // Use the same write path as the issuing tool. The test above covers rendering the PDF.
  const { downloadUrl } = await sets.put(pdfFile, bytes, "application/pdf");
  await sets.put(`${BUILDING}/sets/${modelId}/issues/${issueId}.json`, Buffer.from(JSON.stringify({
    issueId, name: "Approved coordination sheet", modelRevision: 12,
    issuedAt: "2026-11-23T09:00:00.000Z", issuedBy: person, issuedByName: "Firm A Engineer", pdfFile, sheets: [],
  })), "application/json");
  const file = new URL(downloadUrl).pathname;
  expect((await get(file, reviewer)).status).toBe(404);

  await shareByInvitation(base, dataDir, { owner, recipient: reviewer, modelId, email: reviewerEmail, role: "view" });
  const visible = await get(file, reviewer);
  expect(visible.status).toBe(200);
  expect(visible.headers.get("cache-control")).toBe("private, no-store");
  expect(sha(new Uint8Array(await visible.arrayBuffer()))).toBe(sha(bytes));

  const removed = await post("/models/" + modelId + "/share/" + userId(reviewerEmail) + "/delete", {}, owner);
  expect(removed.status).toBe(200);
  expect((await get("/models/" + modelId + "/files", reviewer)).status).toBe(404);
  const denied = await get(file, reviewer);
  expect(denied.status).toBe(404);
  expect(await denied.text()).not.toContain("%PDF-");
  const retained = await get(file, owner);
  expect(retained.status).toBe(200);
  expect(sha(new Uint8Array(await retained.arrayBuffer()))).toBe(sha(bytes));
});

const endpoint = process.env.MUTINYBIM_TEST_S3_ENDPOINT;
if (endpoint) describe("private S3 bucket", () => {
  const settings = valueOrThrow(parseStorage({
    MUTINYBIM_WEB_STORAGE: "s3", MUTINYBIM_WEB_STORAGE_ENDPOINT: endpoint, MUTINYBIM_WEB_STORAGE_PATH_STYLE: "1",
    MUTINYBIM_WEB_STORAGE_BUCKET: `test-${randomBytes(6).toString("hex")}`,
    MUTINYBIM_WEB_STORAGE_ACCESS_KEY_ID: process.env.MUTINYBIM_TEST_S3_KEY,
    MUTINYBIM_WEB_STORAGE_SECRET_ACCESS_KEY: process.env.MUTINYBIM_TEST_S3_SECRET,
  }));
  if (!settings) throw new Error("Expected bucket storage");
  let store: ObjectStore;
  beforeAll(async () => {
    const { bucket, accessKeyId, secretAccessKey, region } = settings;
    const aws = new AwsClient({ accessKeyId, secretAccessKey, region, service: "s3" });
    expect((await aws.fetch(`${endpoint}/${bucket}`, { method: "PUT" })).ok).toBe(true);
    store = valueOrThrow(await openBucket(settings));
  });
  describeObjectStore("S3", () => scopedObjectStore(store, valueOrThrow(parseObjectKey(randomBytes(8).toString("hex")))));

  test("a direct upload cannot overspend, overwrite or escape into assistant files", async () => {
    const files = valueOrThrow(await openBucket(settings, "uploads"));
    const key = randomBytes(16).toString("hex");
    const { url, headers } = valueOrThrow(await files.signPutUrl!(key, 4, 60));
    const put = (body: string) => fetch(url, { headers, method: "PUT", body });
    expect((await put("12345")).ok).toBe(false);
    expect((await put("1234")).ok).toBe(true);
    expect([409, 412]).toContain((await put("5678")).status);
    expect(valueOrThrow(await store.head(key))).toBeNull();
    const slice = valueOrThrow(await files.getRange!(key, { start: 1, end: 2, total: 4 }));
    expect(await new Response(slice?.body).text()).toBe("23");
    valueOrThrow(await files.delete(key));
  });

  test("an interrupted issue retains its original capture in a bucket", () => checkIssueRecovery(store), 120_000);

  test("two simultaneous calls publish one set and only authorized readers get its bytes or signed link", async () => {
    // Force different calls to win the PDF and manifest writes on the real bucket.
    const manifest = Promise.withResolvers<void>();
    const { owner, stranger, file, digest } = await checkSetDownloads({
      ...store,
      async put(key, body, options) {
        const result = await store.put(key, body, options);
        if (key.endsWith("/manifest.json")) manifest.resolve();
        if (result.ok && !result.value.existed && key.includes("/issues/") && key.endsWith(".pdf")) await manifest.promise;
        return result;
      },
    });
    await stop();
    await start(valueOrThrow(await openBucket({ ...settings, downloads: "signed" })));
    expect((await get(file, stranger)).status).toBe(404);
    const redirect = await get(file, owner);
    expect(redirect.status).toBe(302);
    const url = new URL(redirect.headers.get("location") ?? "");
    expect(url.searchParams.get("X-Amz-Expires")).toBe("300");
    const signed = await fetch(url);
    expect(signed.headers.get("content-disposition")).toMatch(/^attachment/);
    expect(sha(new Uint8Array(await signed.arrayBuffer()))).toBe(digest);
  }, 120_000);
});

test("an issued set lists the sheets a later issued set issued again, and stays as issued", () => {
  const file = (id: string, at: string, kind = "issued_set"): ModelFile => ({ id, model_id: "m-1", created_by: null, created_by_name: null, kind, name: `Set ${id}`,
    content_type: "application/pdf", size_bytes: 1, sha256: "0".repeat(64), revision: 1, created_at: at, storage_key: `${id}.pdf` });
  const sheets = (...numbers: string[]) => ({ sheets: numbers.map((number) => ({ number, title: null, revision: null })), madeWith: null, issueSheetNumbers: numbers });
  const first = file("f-first", "2026-11-01T00:00:00.000Z");
  const second = file("f-second", "2026-11-08T00:00:00.000Z");
  const third = file("f-third", "2026-11-15T00:00:00.000Z");
  const print = file("f-print", "2026-11-20T00:00:00.000Z", "printed_set");
  const details = new Map([[first.id, sheets("A-101", "A-102", "A-103")], [second.id, sheets("A-102")], [third.id, sheets("A-101", "A-102")], [print.id, sheets("A-103")]]);

  const again = laterIssues([third, print, first, second], details);
  // Each sheet is credited to its next issue: A-102 to the second set, A-101 to the third. A check print issues nothing.
  expect(again.get(first.id)).toEqual({ every: false, later: [
    { file: { id: second.id, name: second.name, created_at: second.created_at, revision: 1 }, sheets: ["A-102"] },
    { file: { id: third.id, name: third.name, created_at: third.created_at, revision: 1 }, sheets: ["A-101"] },
  ] });
  expect(again.get(second.id)).toEqual({ every: true, later: [{ file: { id: third.id, name: third.name, created_at: third.created_at, revision: 1 }, sheets: ["A-102"] }] });
  expect(again.has(third.id)).toBe(false);
  expect(again.has(print.id)).toBe(false);
  // A simultaneous issue cannot hide the actual next one or steal a match across models.
  const other = { ...second, id: "other", model_id: "other-model" };
  const tied = laterIssues([third, { ...second, created_at: first.created_at }, other, first],
    new Map([...details, [other.id, sheets("A-103")]]));
  expect(tied.get(first.id)?.later.map(({ file, sheets }) => [file.id, sheets])).toEqual([[third.id, ["A-101", "A-102"]]]);
  expect(tied.get(first.id)?.every).toBe(false);
  expect(tied.get(second.id)?.every).toBe(true);
  expect(tied.has(other.id)).toBe(false);
  // The card and exact issue manifest must agree before the page describes those displayed sheets.
  const conflicting = new Map(details);
  conflicting.set(second.id, { ...sheets("A-104"), issueSheetNumbers: ["A-102"] });
  expect(laterIssues([first, second], conflicting).size).toBe(0);
  expect(laterIssues([second, third], conflicting).size).toBe(0);
  // A set whose record names no sheets, or one issued at the same instant, is never called issued again.
  expect(laterIssues([first, second], new Map([[second.id, sheets("A-102")]])).size).toBe(0);
  expect(laterIssues([first, { ...second, created_at: first.created_at }], details).size).toBe(0);
  expect(laterIssues([first, { ...second, created_at: "2026-11-01T04:00:00+04:00" }], details).size).toBe(0);
  expect(laterIssues([first, { ...second, model_id: "another-model" }], details).size).toBe(0);
});

test("a hosted reissue keeps both original generated artifact identities", async () => {
  const running = await start();
  const owner = await signUp("author@example.com", "Issue Author");
  const modelId = await seedExistingModel(running, userId("author@example.com"), "Drawing issue exercise", "sample");
  const assistant = await connectAssistant(owner, SETS_FAMILY);
  try {
    const args = { project_id: HOSTED_PROJECT_ID, model_id: modelId, sheets: ["M-501"] };
    const printed = answerOf(await assistant.callTool({ name: "bim_print_set_pdf", arguments: args }));
    expect(printed.status).toBe("printed");
    const issue = async (name: string) => answerOf(await assistant.callTool({
      name: "bim_issue_set", arguments: { ...args, name, expected_revision: printed.revision },
    }));
    const first = await issue("Exercise first issue");
    const next = await issue("Exercise later issue");
    expect([first.status, next.status]).toEqual(["issued", "issued"]);
    expect(first.download_url).not.toBe(next.download_url);
    expect(first.pdf_sha256).not.toBe(next.pdf_sha256);
    const page = await get(`/models/${modelId}/files`, owner);
    const html = (await page.text()).replace(/<!-- -->/g, "").replace(/\s+/g, " ");
    expect(html).toContain("Every sheet was issued again later: M-501 in “Exercise later issue”");
    for (const artifact of [first, next]) {
      const url = new URL(String(artifact.download_url));
      expect(url.origin).toBe(base);
      const response = await get(url.pathname, owner);
      expect(response.status).toBe(200);
      expect(response.headers.get("location")).toBeNull();
      expect(response.headers.get("cache-control")).toBe("private, no-store");
      expect(sha(new Uint8Array(await response.arrayBuffer()))).toBe(artifact.pdf_sha256);
    }
  } finally { await assistant.close(); }
}, 120_000);
