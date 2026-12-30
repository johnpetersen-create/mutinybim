/**
 * @jest-environment node
 *
 * Issue #3237: Share individual issued sheets without granting model access.
 *
 * Verifies:
 * - Authenticated, recipient-specific HTTPS grants bound to one exact immutable
 *   issued sheet file, SHA-256 digest, model revision, and linked source revisions.
 * - Forwarding the link to any other authenticated account fails (403) with no metadata leak.
 * - Unauthenticated requests fail (401), unconfirmed accounts fail (403), and bearer tokens fail (401).
 * - Expiry and immediate revocation block new downloads (410), including mid-I/O revocation and reused cookies.
 * - Recipients gain zero access to the underlying model, its history, other files, other exports, or Files page.
 * - Only authorized model owners and editors can create, list, or revoke grants; view-only, unrelated, and revoked actors are denied.
 * - Non-issued files (printed_set, export_pdf, export_3d) cannot be shared via recipient links.
 * - Supabase RPC adapter and SQLite-to-Supabase migration preserve issued_sheet_shares cleanly.
 */
import path from "node:path";
import { readFile, writeFile } from "node:fs/promises";
import { memoryObjectStore } from "@permitzip/bim-object-store/memory";
import type { ObjectStore } from "@permitzip/bim-object-store";
import { confirmAddress, shareByInvitation } from "../__fixtures__/invitation";
import {
  BUILDING,
  base,
  dataDir,
  get,
  makeModel,
  onDisk,
  pdf,
  post,
  rows,
  sha,
  signUp,
  start,
  storePrint,
  useModelFilesHost,
  userId,
  write,
} from "../__fixtures__/model-files";
import { HOSTED_PROJECT_ID } from "../src/assistant-tools";
import { openDb } from "../src/db";
import { openSupabaseStore } from "../src/db-supabase";
import { createModelFileStore } from "../src/model-file-store";
import { migrateSqliteToSupabase } from "../src/migrate-sqlite";
import { MAX_INTEGRITY_BUFFER_BYTES, resolveIssuedArtifactBinding } from "../src/issued-sheet-shares";
import { modelFileId, type ModelFile } from "../src/model-files";

useModelFilesHost();

interface IssuedFixtureOptions {
  readonly issueId: string;
  readonly name: string;
  readonly revision: number;
  readonly stamp: string;
  readonly bytes: Buffer;
  readonly sheets: ReadonlyArray<{ readonly number: string; readonly title: string; readonly revision?: string }>;
  readonly references?: ReadonlyArray<{
    readonly id: string;
    readonly revision?: number | string;
    readonly versionId?: string;
    readonly file?: string;
    readonly sha256?: string;
    readonly views?: readonly string[];
  }>;
  readonly perSheetPdfs?: ReadonlyArray<{ readonly number: string; readonly fileName: string; readonly bytes: Buffer }>;
}

async function storeVerifiedIssue(
  running: Awaited<ReturnType<typeof start>>,
  personId: string,
  modelId: string,
  opts: IssuedFixtureOptions,
  bucket?: ObjectStore,
): Promise<{ readonly fileId: string; readonly sha256: string; readonly storageKey: string }> {
  const store = createModelFileStore({
    ...(bucket ? { store: bucket } : onDisk(path.join(dataDir, "assistant-files"))),
    files: running.db.files,
    origin: base,
  });
  const sets = store.setFilesFor(personId)({} as never, HOSTED_PROJECT_ID);
  const issueDir = `${BUILDING}/issues/${opts.issueId}`;
  const pdfName = `set-rev${opts.revision}-${opts.issueId.slice(0, 8)}.pdf`;
  const pdfPath = `${issueDir}/${pdfName}`;
  const pdfHash = sha(opts.bytes);
  await sets.put(pdfPath, opts.bytes, "application/pdf");

  const sheetFiles: Array<{ sheetId: string; number: string; file: string; sha256: string }> = [];
  for (const sheet of opts.perSheetPdfs ?? []) {
    const rel = `sheets/${sheet.fileName}`;
    await sets.put(`${issueDir}/${rel}`, sheet.bytes, "application/pdf");
    sheetFiles.push({ sheetId: `sh-${sheet.number}`, number: sheet.number, file: rel, sha256: sha(sheet.bytes) });
  }

  const manifest = {
    kind: "drawing_set",
    issueId: opts.issueId,
    name: opts.name,
    modelId,
    modelRevision: opts.revision,
    pdfFile: pdfName,
    pdfSha256: pdfHash,
    capturedAt: opts.stamp,
    sheets: opts.sheets.map((s) => ({ number: s.number, title: s.title, revision: s.revision ?? null })),
    references: opts.references ?? [],
    ...(sheetFiles.length > 0 ? { sheetFiles } : {}),
  };
  await sets.put(`${issueDir}/manifest.json`, Buffer.from(JSON.stringify(manifest, null, 2)), "application/json");
  await sets.put(
    `${BUILDING}/sets/${modelId}/issues/${opts.issueId}.json`,
    Buffer.from(JSON.stringify({
      issueId: opts.issueId,
      name: opts.name,
      modelRevision: opts.revision,
      issuedAt: opts.stamp,
      issuedBy: personId,
      issuedByName: "Firm A Engineer",
      pdfFile: pdfPath,
      sheets: opts.sheets.map((s) => ({ number: s.number, title: s.title, revision: s.revision ?? null })),
    })),
    "application/json",
  );
  const storageKey = `${personId}/sets/${pdfPath}`;
  return { fileId: modelFileId(storageKey), sha256: pdfHash, storageKey };
}

function postJson(pathname: string, body: unknown, cookie = ""): Promise<Response> {
  return fetch(`${base}${pathname}`, {
    method: "POST",
    redirect: "manual",
    headers: { origin: base, cookie, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

test("owner shares one immutable issued sheet with a designated recipient without granting model access", async () => {
  const running = await start();
  const ownerEmail = "owner@firm-a.example";
  const recipientEmail = "contractor@firm-b.example";
  const forwardeeEmail = "bystander@firm-c.example";
  const owner = await signUp(ownerEmail, "Firm A Owner");
  const recipient = await signUp(recipientEmail, "Firm B Contractor");
  const forwardee = await signUp(forwardeeEmail, "Firm C Bystander");
  confirmAddress(dataDir, ownerEmail);
  confirmAddress(dataDir, recipientEmail);
  confirmAddress(dataDir, forwardeeEmail);

  const modelId = await makeModel(owner, "Confidential Hospital Wing");
  const ownerId = userId(ownerEmail);

  const rev12Bytes = pdf("Issued sheet A-101 rev 12 exact bytes");
  const linkedSha = sha(Buffer.from("linked-arch-ifc-rev4"));
  const issued12 = await storeVerifiedIssue(running, ownerId, modelId, {
    issueId: "11111111-2222-4333-8444-555555555512",
    name: "Issued for permit",
    revision: 12,
    stamp: "2026-12-01T10:00:00.000Z",
    bytes: rev12Bytes,
    sheets: [{ number: "A-101", title: "Level 1 Floor Plan", revision: "1" }],
    references: [
      { id: "arch-shell", revision: 4, file: "arch-shell-r4.ifc", sha256: linkedSha, views: ["Level 1 Plan"] },
      { id: "struct-grid", revision: 2, views: ["Level 1 Plan"] },
    ],
  });

  // Also store a later Rev 13 issue and a non-issued check print + 3D export on the same model.
  const rev13Bytes = pdf("Later Rev 13 issue — must never be served by Rev 12 grant");
  const issued13 = await storeVerifiedIssue(running, ownerId, modelId, {
    issueId: "11111111-2222-4333-8444-555555555513",
    name: "Issued for construction",
    revision: 13,
    stamp: "2026-12-05T10:00:00.000Z",
    bytes: rev13Bytes,
    sheets: [{ number: "A-101", title: "Level 1 Floor Plan", revision: "2" }],
  });
  const printKey = await storePrint(ownerId, modelId, { stamp: "2026-12-02T10:00:00.000Z", revision: 12, bytes: pdf("internal check print") });
  await running.db.files.record({
    modelId, createdBy: ownerId, kind: "printed_set", name: "Internal Check Print", contentType: "application/pdf",
    sizeBytes: pdf("internal check print").byteLength, sha256: sha(pdf("internal check print")), revision: 12,
    createdAt: "2026-12-02T10:00:00.000Z", storageKey: printKey,
  });
  const printFileId = modelFileId(printKey);

  // Owner mints an authenticated, recipient-specific grant bound to the Rev 12 issued sheet.
  const expiresAt = new Date(Date.now() + 7 * 86_400_000).toISOString();
  const created = await postJson(`/api/models/${modelId}/issued-sheet-shares`, {
    fileId: issued12.fileId,
    recipientEmail: "  CONTRACTOR@FIRM-B.EXAMPLE ",
    expiresAt,
  }, owner);
  expect(created.status).toBe(201);
  expect(created.headers.get("cache-control")).toContain("no-store");
  const body = (await created.json()) as {
    grant: {
      id: string;
      fileId: string;
      fileName: string;
      sheetNumber: string | null;
      sha256: string;
      sizeBytes: number;
      modelRevision: number;
      linkedSourceRevisions: Array<{ id: string; revision?: number; file?: string; sha256?: string; views?: string[] }>;
      recipientEmail: string;
      status: string;
      expiresAt: string;
      revokedAt: string | null;
    };
    shareUrl: string;
    downloadUrl: string;
    metadataUrl: string;
  };
  expect(body.grant).toMatchObject({
    fileId: issued12.fileId,
    fileName: "Issued for permit",
    sheetNumber: "A-101",
    sha256: issued12.sha256,
    sizeBytes: rev12Bytes.byteLength,
    modelRevision: 12,
    recipientEmail,
    status: "active",
    revokedAt: null,
  });
  expect(body.grant.linkedSourceRevisions).toEqual([
    { id: "arch-shell", revision: 4, file: "arch-shell-r4.ifc", sha256: linkedSha, views: ["Level 1 Plan"] },
    { id: "struct-grid", revision: 2, views: ["Level 1 Plan"] },
  ]);
  expect(body.shareUrl).toMatch(new RegExp(`^${base}/shared-sheets/[A-Za-z0-9_-]{20,80}$`));
  expect(body.downloadUrl).toBe(`${body.shareUrl}/download`);
  expect(body.metadataUrl).toBe(`${base}/api/shared-sheets/${body.shareUrl.split("/").at(-1)}`);

  // Database never stores the raw secret token.
  const token = body.shareUrl.split("/").at(-1)!;
  const storedRows = rows("SELECT token_hash, recipient_email, model_revision, sha256 FROM issued_sheet_shares WHERE id = ?", body.grant.id);
  expect(storedRows).toHaveLength(1);
  expect(storedRows[0]?.token_hash).not.toBe(token);
  expect(storedRows[0]?.token_hash).toMatch(/^[a-f0-9]{64}$/);

  const sharePath = new URL(body.shareUrl).pathname;
  const downloadPath = new URL(body.downloadUrl).pathname;
  const metadataPath = new URL(body.metadataUrl).pathname;

  // 1. Designated authenticated recipient reads metadata (with zero model_id or storage_key leakage) and downloads exact bytes.
  const metaRes = await get(metadataPath, recipient);
  expect(metaRes.status).toBe(200);
  expect(metaRes.headers.get("cache-control")).toContain("no-store");
  expect(metaRes.headers.get("referrer-policy")).toBe("no-referrer");
  expect(metaRes.headers.get("x-robots-tag")).toContain("noindex");
  const metaJson = (await metaRes.json()) as { share: Record<string, unknown>; downloadUrl: string };
  expect(metaJson.share).toMatchObject({
    id: body.grant.id,
    fileId: issued12.fileId,
    fileName: "Issued for permit",
    sheetNumber: "A-101",
    sha256: issued12.sha256,
    sizeBytes: rev12Bytes.byteLength,
    modelRevision: 12,
    recipientEmail,
    linkedSourceRevisions: [
      { id: "arch-shell", revision: 4, file: "arch-shell-r4.ifc", sha256: linkedSha, views: ["Level 1 Plan"] },
      { id: "struct-grid", revision: 2, views: ["Level 1 Plan"] },
    ],
  });
  expect(metaJson.share.model_id).toBeUndefined();
  expect(metaJson.share.modelId).toBeUndefined();
  expect(metaJson.share.storage_key).toBeUndefined();
  expect(metaJson.share.storageKey).toBeUndefined();
  expect(JSON.stringify(metaJson)).not.toContain(modelId);
  expect(JSON.stringify(metaJson)).not.toContain("Confidential Hospital Wing");

  const pageRes = await get(sharePath, recipient);
  expect(pageRes.status).toBe(200);
  expect(pageRes.headers.get("referrer-policy")).toBe("strict-origin");
  const pageHtml = await pageRes.text();
  expect(pageHtml).toContain("Issued for permit");
  expect(pageHtml).toContain("A-101");
  expect(pageHtml).toContain(issued12.sha256);
  expect(pageHtml).toContain("arch-shell");
  expect(pageHtml).toContain("Model Rev 12");
  expect(pageHtml).not.toContain(`/m/${modelId}`);
  expect(pageHtml).not.toContain(`/models/${modelId}/files`);
  expect(pageHtml).not.toContain("Confidential Hospital Wing");

  for (const dl of [downloadPath, `${metadataPath}/download`]) {
    const dlRes = await get(dl, recipient);
    expect(dlRes.status).toBe(200);
    expect(dlRes.headers.get("content-type")).toBe("application/pdf");
    expect(dlRes.headers.get("x-content-type-options")).toBe("nosniff");
    expect(dlRes.headers.get("cache-control")).toContain("no-store");
    expect(dlRes.headers.get("etag")).toBe(`"${issued12.sha256}"`);
    expect(dlRes.headers.get("x-issued-sheet-sha256")).toBe(issued12.sha256);
    expect(dlRes.headers.get("x-issued-sheet-revision")).toBe("12");
    expect(dlRes.headers.get("content-disposition")).not.toContain("Confidential");
    const dlBytes = new Uint8Array(await dlRes.arrayBuffer());
    expect(Buffer.from(dlBytes)).toEqual(rev12Bytes);
    expect(sha(dlBytes)).toBe(issued12.sha256);
  }

  // 2. Forwarding the link to ANY other authenticated account fails (403) with zero metadata or bytes leaked.
  for (const [label, cookie] of [["bystander", forwardee], ["even the owner account", owner]] as const) {
    for (const target of [metadataPath, downloadPath, `${metadataPath}/download`, sharePath]) {
      const forwarded = await get(target, cookie);
      expect([label, target, forwarded.status]).toEqual([label, target, 403]);
      const text = await forwarded.text();
      expect(text).not.toContain("%PDF-");
      expect(text).not.toContain(issued12.sha256);
      expect(text).not.toContain("Issued for permit");
      expect(text).not.toContain("arch-shell");
    }
  }

  // 3. Unauthenticated callers fail (401) on API / downloads / non-HTML fetches; HTML browser redirects to login with strict-origin.
  for (const target of [metadataPath, downloadPath, `${metadataPath}/download`, sharePath]) {
    const anon = await get(target);
    expect([target, anon.status]).toEqual([target, 401]);
    expect(await anon.text()).not.toContain("%PDF-");
  }
  const browserAnon = await fetch(`${base}${sharePath}`, { redirect: "manual", headers: { accept: "text/html" } });
  expect(browserAnon.status).toBe(303);
  expect(browserAnon.headers.get("location")).toBe(`/login?return_to=${encodeURIComponent(sharePath)}`);
  expect(browserAnon.headers.get("referrer-policy")).toBe("strict-origin");

  // Bearer token cannot redeem recipient-specific HTTPS links either.
  const bearerTry = await fetch(`${base}${downloadPath}`, {
    headers: { authorization: "Bearer fake-assistant-token", cookie: recipient },
  });
  expect(bearerTry.status).toBe(401);

  // 4. Recipient MUST NOT gain access to the model, history, Files page, other exports, or even the direct /files/:id URL!
  const modelsHtml = await (await get("/models", recipient)).text();
  expect(modelsHtml).not.toContain(modelId);
  expect(modelsHtml).not.toContain("Confidential Hospital Wing");
  expect((await get(`/m/${modelId}`, recipient)).status).toBe(404);
  expect((await get(`/models/${modelId}/files`, recipient)).status).toBe(404);
  expect((await get(`/models/${modelId}/share`, recipient)).status).toBe(404);
  expect((await get(`/files/${issued12.fileId}`, recipient)).status).toBe(404);
  expect((await get(`/files/${issued12.fileId}/manifest`, recipient)).status).toBe(404);
  expect((await get(`/files/${issued13.fileId}`, recipient)).status).toBe(404);
  expect((await get(`/files/${printFileId}`, recipient)).status).toBe(404);
  expect((await get(`/api/projects/${modelId}/building-model`, recipient)).status).toBe(404);
  expect((await get(`/api/hosted/models/${modelId}/summary`, recipient)).status).toBe(404);
  expect((await get(`/api/models/${modelId}/issued-sheet-shares`, recipient)).status).toBe(403);
  expect((await postJson(`/api/models/${modelId}/issued-sheet-shares`, { fileId: issued12.fileId, recipientEmail: forwardeeEmail }, recipient)).status).toBe(403);
  expect((await postJson(`/api/models/${modelId}/issued-sheet-shares/${body.grant.id}/revoke`, {}, recipient)).status).toBe(403);
});

test("unconfirmed account matching recipient email is denied (403) until email is confirmed", async () => {
  const running = await start();
  const ownerEmail = "issuer@firm-a.example";
  const recipientEmail = "unconfirmed@firm-b.example";
  const owner = await signUp(ownerEmail, "Issuer");
  const unconfirmedRecipient = await signUp(recipientEmail, "Squatter");
  confirmAddress(dataDir, ownerEmail);
  // Deliberately do NOT confirm recipientEmail yet.

  const modelId = await makeModel(owner, "Warehouse");
  const issued = await storeVerifiedIssue(running, userId(ownerEmail), modelId, {
    issueId: "22222222-2222-4333-8444-555555555501",
    name: "Permit Issue",
    revision: 3,
    stamp: "2026-12-01T10:00:00.000Z",
    bytes: pdf("secret issued drawing"),
    sheets: [{ number: "M-101", title: "Mechanical Plan" }],
  });

  const minted = await postJson(`/api/models/${modelId}/issued-sheet-shares`, {
    fileId: issued.fileId,
    recipientEmail,
    expiresInDays: 5,
  }, owner);
  expect(minted.status).toBe(201);
  const { shareUrl, downloadUrl, metadataUrl } = (await minted.json()) as { shareUrl: string; downloadUrl: string; metadataUrl: string };

  for (const url of [shareUrl, downloadUrl, metadataUrl]) {
    const res = await get(new URL(url).pathname, unconfirmedRecipient);
    expect(res.status).toBe(403);
    const body = await res.text();
    expect(body).not.toContain("%PDF-");
    expect(body).not.toContain("Permit Issue");
    expect(body).not.toContain(issued.sha256);
  }

  // Once the recipient confirms their email, access succeeds.
  confirmAddress(dataDir, recipientEmail);
  const allowed = await get(new URL(downloadUrl).pathname, unconfirmedRecipient);
  expect(allowed.status).toBe(200);
  expect(sha(new Uint8Array(await allowed.arrayBuffer()))).toBe(issued.sha256);
});

test("expiry and immediate revocation block new downloads (410) even on a reused session cookie", async () => {
  const bucket = memoryObjectStore();
  const running = await start(bucket);
  const ownerEmail = "owner@firm-a.example";
  const recipientEmail = "consultant@firm-b.example";
  const owner = await signUp(ownerEmail, "Owner");
  const recipient = await signUp(recipientEmail, "Consultant");
  confirmAddress(dataDir, ownerEmail);
  confirmAddress(dataDir, recipientEmail);

  const modelId = await makeModel(owner, "Plant Room");
  const exactBytes = pdf("Immutable issued sheet M-501");
  const issued = await storeVerifiedIssue(running, userId(ownerEmail), modelId, {
    issueId: "33333333-2222-4333-8444-555555555501",
    name: "Issued for bid",
    revision: 8,
    stamp: "2026-12-01T10:00:00.000Z",
    bytes: exactBytes,
    sheets: [{ number: "M-501", title: "Plant Room Plan" }],
  }, bucket);

  // Past expiry date is rejected at creation time.
  const pastRes = await postJson(`/api/models/${modelId}/issued-sheet-shares`, {
    fileId: issued.fileId,
    recipientEmail,
    expiresAt: new Date(Date.now() - 60_000).toISOString(),
  }, owner);
  expect(pastRes.status).toBe(400);

  // Mint grant A (for revocation test) and grant B (for expiry test).
  const createGrant = async () => {
    const res = await postJson(`/api/models/${modelId}/issued-sheet-shares`, {
      fileId: issued.fileId,
      recipientEmail,
      expiresInDays: 7,
    }, owner);
    expect(res.status).toBe(201);
    return (await res.json()) as { grant: { id: string }; shareUrl: string; downloadUrl: string; metadataUrl: string };
  };
  const grantA = await createGrant();
  const grantB = await createGrant();

  // First download succeeds with the recipient's session cookie.
  const first = await get(new URL(grantA.downloadUrl).pathname, recipient);
  expect(first.status).toBe(200);
  expect(Buffer.from(await first.arrayBuffer())).toEqual(exactBytes);

  // Revoke grant A -> immediate 410 on reused session cookie for metadata, HTML, and download!
  const revoked = await postJson(`/api/models/${modelId}/issued-sheet-shares/${grantA.grant.id}/revoke`, {}, owner);
  expect(revoked.status).toBe(200);
  expect(await revoked.json()).toMatchObject({ revoked: true, alreadyRevoked: false, grant: { id: grantA.grant.id, status: "revoked" } });

  for (const url of [grantA.metadataUrl, grantA.downloadUrl, grantA.shareUrl]) {
    const blocked = await get(new URL(url).pathname, recipient);
    expect(blocked.status).toBe(410);
    const text = await blocked.text();
    expect(text).not.toContain("%PDF-");
    expect(text).not.toContain(issued.sha256);
    expect(text).not.toContain("Issued for bid");
  }

  // Underlying file remains intact and downloadable by the owner.
  const ownerDownload = await get(`/files/${issued.fileId}`, owner);
  expect(ownerDownload.status).toBe(200);
  expect(Buffer.from(await ownerDownload.arrayBuffer())).toEqual(exactBytes);

  // Mid-I/O revocation on grant B: revoke while object store is reading the file -> 410, no bytes sent.
  const originalOpen = bucket.get.bind(bucket);
  jest.spyOn(bucket, "get").mockImplementationOnce(async (key) => {
    const stored = await originalOpen(key);
    const revokeDuringIo = await postJson(`/api/models/${modelId}/issued-sheet-shares/${grantB.grant.id}/revoke`, {}, owner);
    expect(revokeDuringIo.status).toBe(200);
    return stored;
  });
  const midIo = await get(new URL(grantB.downloadUrl).pathname, recipient);
  expect(midIo.status).toBe(410);
  expect(await midIo.text()).not.toContain("%PDF-");

  // Grant C: expire by backdating created_at and expires_at into the past -> immediate 410 across all endpoints.
  const grantC = await createGrant();
  expect((await get(new URL(grantC.downloadUrl).pathname, recipient)).status).toBe(200);
  write(
    "UPDATE issued_sheet_shares SET created_at = ?, expires_at = ? WHERE id = ?",
    new Date(Date.now() - 60_000).toISOString(),
    new Date(Date.now() - 5_000).toISOString(),
    grantC.grant.id,
  );
  for (const url of [grantC.metadataUrl, grantC.downloadUrl, grantC.shareUrl]) {
    const expired = await get(new URL(url).pathname, recipient);
    expect(expired.status).toBe(410);
    const text = await expired.text();
    expect(text).not.toContain("%PDF-");
    expect(text).not.toContain(issued.sha256);
  }
});

test("multi-sheet issued set can share one individual sheet PDF without exposing other sheets, and rejects tampered bytes", async () => {
  const running = await start();
  const ownerEmail = "owner@firm-a.example";
  const recipientEmail = "sub@firm-b.example";
  const owner = await signUp(ownerEmail, "Owner");
  const recipient = await signUp(recipientEmail, "Subcontractor");
  confirmAddress(dataDir, ownerEmail);
  confirmAddress(dataDir, recipientEmail);

  const modelId = await makeModel(owner, "Office Core");
  const ownerId = userId(ownerEmail);
  const fullSetBytes = pdf("Full combined set A-101 + M-501");
  const sheetA101Bytes = pdf("Individual sheet A-101 ONLY");
  const sheetM501Bytes = pdf("Individual sheet M-501 ONLY — confidential mechanical");

  const issued = await storeVerifiedIssue(running, ownerId, modelId, {
    issueId: "44444444-2222-4333-8444-555555555501",
    name: "DD Package",
    revision: 6,
    stamp: "2026-12-01T10:00:00.000Z",
    bytes: fullSetBytes,
    sheets: [
      { number: "A-101", title: "Architectural Plan" },
      { number: "M-501", title: "Mechanical Plan" },
    ],
    perSheetPdfs: [
      { number: "A-101", fileName: "sheet-A-101.pdf", bytes: sheetA101Bytes },
      { number: "M-501", fileName: "sheet-M-501.pdf", bytes: sheetM501Bytes },
    ],
  });

  const endpoint = `/api/models/${modelId}/issued-sheet-shares`;
  const request = { fileId: issued.fileId, recipientEmail };
  expect((await postJson(endpoint, request, owner)).status).toBe(400);
  expect((await postJson(endpoint, { ...request, sheetNumber: "A-101", wholeSet: true }, owner)).status).toBe(400);
  const all = await postJson(endpoint, { ...request, wholeSet: true }, owner);
  expect(all.status).toBe(201);
  const entire = await all.json() as { downloadUrl: string };
  expect(Buffer.from(await (await get(new URL(entire.downloadUrl).pathname, recipient)).arrayBuffer())).toEqual(fullSetBytes);

  const filesPage = await (await get(`/models/${modelId}/files`, owner)).text();
  expect(filesPage).toContain('name="sheet_number"');
  expect(filesPage).toContain('name="whole_set"');
  const form = { file_id: issued.fileId, recipient_email: recipientEmail, expires_days: "7" };
  const action = `/models/${modelId}/issued-sheet-shares`;
  expect((await post(action, form, owner)).status).toBe(400);
  const selected = await post(action, { ...form, sheet_number: "M-501" }, owner);
  expect(selected.status).toBe(200);
  const link = /value="[^"]*(\/shared-sheets\/[A-Za-z0-9_-]+)"/.exec(await selected.text())?.[1];
  expect(link).toBeDefined();
  expect(Buffer.from(await (await get(`${link}/download`, recipient)).arrayBuffer())).toEqual(sheetM501Bytes);

  // Unknown sheet number is rejected.
  expect((await postJson(`/api/models/${modelId}/issued-sheet-shares`, {
    fileId: issued.fileId,
    recipientEmail,
    sheetNumber: "E-999",
  }, owner)).status).toBe(400);

  // Share ONLY A-101.
  const minted = await postJson(`/api/models/${modelId}/issued-sheet-shares`, {
    fileId: issued.fileId,
    recipientEmail,
    sheetNumber: "A-101",
    expiresInDays: 10,
  }, owner);
  expect(minted.status).toBe(201);
  const data = (await minted.json()) as { grant: { sheetNumber: string; sha256: string; sizeBytes: number }; downloadUrl: string };
  expect(data.grant.sheetNumber).toBe("A-101");
  expect(data.grant.sha256).toBe(sha(sheetA101Bytes));
  expect(data.grant.sizeBytes).toBe(sheetA101Bytes.byteLength);

  const dl = await get(new URL(data.downloadUrl).pathname, recipient);
  expect(dl.status).toBe(200);
  const got = Buffer.from(await dl.arrayBuffer());
  expect(got).toEqual(sheetA101Bytes);
  expect(got.toString()).not.toContain("M-501");

  // If the stored file on disk is tampered with (same length, altered byte), server refuses to serve it (409).
  const tampered = Buffer.from(sheetA101Bytes);
  tampered[tampered.length - 2] = tampered[tampered.length - 2]! ^ 0x01;
  const sheetDiskPath = path.join(dataDir, "assistant-files", ownerId, "sets", BUILDING, "issues", "44444444-2222-4333-8444-555555555501", "sheets", "sheet-A-101.pdf");
  await writeFile(sheetDiskPath, tampered);
  const refused = await get(new URL(data.downloadUrl).pathname, recipient);
  expect(refused.status).toBe(409);
  expect(await refused.text()).not.toContain("%PDF-");
});

test("a sheet number must identify exactly one drawing in the verified issue manifest", async () => {
  const running = await start();
  const email = "owner@firm-a.example";
  const owner = await signUp(email, "Owner");
  confirmAddress(dataDir, email);
  const modelId = await makeModel(owner, "Campus");
  const issueId = "84444444-2222-4333-8444-555555555501";
  const issued = await storeVerifiedIssue(running, userId(email), modelId, {
    issueId, name: "DD", revision: 1, stamp: "2026-12-01T10:00:00.000Z",
    bytes: pdf("DD set"), sheets: [{ number: "A", title: "A" }, { number: "B", title: "B" }],
    perSheetPdfs: [{ number: "A", fileName: "A.pdf", bytes: pdf("A") }],
  });
  const manifest = path.join(dataDir, "assistant-files", path.dirname(issued.storageKey), "manifest.json");
  const known = JSON.parse(await readFile(manifest, "utf8")) as { sheetFiles: object[] };
  const request = { fileId: issued.fileId, recipientEmail: "reader@firm-b.example", sheetNumber: "A" };
  for (const changed of [
    {}, { ...known, issueId: "other" }, { ...known, capturedAt: "2025-12-01T10:00:00Z" },
    { ...known, sheets: [{ number: "A" }, { number: "A" }] },
    { ...known, sheetFiles: [...known.sheetFiles, ...known.sheetFiles] },
    { ...known, sheetFiles: [{ ...known.sheetFiles[0], file: path.basename(issued.storageKey), sha256: issued.sha256 }] },
  ]) {
    await writeFile(manifest, JSON.stringify(changed));
    expect((await postJson(`/api/models/${modelId}/issued-sheet-shares`, request, owner)).status).toBe(409);
  }
  expect(await running.db.issuedSheetShares.ofModel(modelId)).toEqual([]);
});

test("a large issued PDF must still match the grant before the first byte is sent", async () => {
  const running = await start();
  const email = "owner@firm-a.example", recipientEmail = "reader@firm-b.example";
  const owner = await signUp(email, "Owner"), reader = await signUp(recipientEmail, "Reader");
  confirmAddress(dataDir, email);
  confirmAddress(dataDir, recipientEmail);
  const modelId = await makeModel(owner, "Campus");
  const bytes = Buffer.alloc(MAX_INTEGRITY_BUFFER_BYTES + 1);
  pdf("A-101").copy(bytes);
  const issued = await storeVerifiedIssue(running, userId(email), modelId, {
    issueId: "94444444-2222-4333-8444-555555555501", name: "DD", revision: 1, stamp: "2026-12-01T10:00:00.000Z",
    bytes, sheets: [{ number: "A-101", title: "Plan" }],
  });
  const grant = await postJson(`/api/models/${modelId}/issued-sheet-shares`, { fileId: issued.fileId, recipientEmail }, owner);
  expect(grant.status).toBe(201);
  const { downloadUrl } = await grant.json() as { downloadUrl: string };
  const download = () => get(new URL(downloadUrl).pathname, reader);
  const good = await download();
  expect(good.status).toBe(200);
  expect(sha(new Uint8Array(await good.arrayBuffer()))).toBe(issued.sha256);
  bytes[bytes.length - 1] = 1;
  await writeFile(path.join(dataDir, "assistant-files", issued.storageKey), bytes);
  const rejected = await download();
  expect(rejected.status).toBe(409);
  expect(await rejected.text()).not.toContain("%PDF-");
});

test("authorization boundaries: owners and editors manage grants; view-only, unrelated, revoked, and non-issued files are refused", async () => {
  const running = await start();
  const ownerEmail = "owner@firm-a.example";
  const editorEmail = "editor@firm-a.example";
  const viewerEmail = "viewer@firm-a.example";
  const strangerEmail = "stranger@other.example";
  const recipientEmail = "consultant@firm-b.example";

  const owner = await signUp(ownerEmail, "Owner");
  const editor = await signUp(editorEmail, "Editor");
  const viewer = await signUp(viewerEmail, "Viewer");
  const stranger = await signUp(strangerEmail, "Stranger");
  const recipient = await signUp(recipientEmail, "Consultant");
  for (const email of [ownerEmail, editorEmail, viewerEmail, strangerEmail, recipientEmail]) confirmAddress(dataDir, email);

  const modelId = await makeModel(owner, "Project Alpha");
  const strangerModel = await makeModel(stranger, "Stranger Project");
  await shareByInvitation(base, dataDir, { owner, recipient: editor, modelId, email: editorEmail, role: "edit" });
  await shareByInvitation(base, dataDir, { owner, recipient: viewer, modelId, email: viewerEmail, role: "view" });

  const ownerId = userId(ownerEmail);
  const issued = await storeVerifiedIssue(running, ownerId, modelId, {
    issueId: "55555555-2222-4333-8444-555555555501",
    name: "Permit Set",
    revision: 5,
    stamp: "2026-12-01T10:00:00.000Z",
    bytes: pdf("Permit Set Rev 5"),
    sheets: [{ number: "A-101", title: "Plan" }],
  });

  // Non-issued files (printed_set, export_pdf, export_3d) are rejected even for the owner.
  const store = createModelFileStore({ ...onDisk(path.join(dataDir, "assistant-files")), files: running.db.files, origin: base });
  const reviewPdf = await store.saveExport({
    personId: ownerId, modelId, target: "pdf", label: "M-101 review", fileName: "M-101.pdf",
    mime: "application/pdf", bytes: pdf("unissued review print"), sha256: sha(pdf("unissued review print")), revision: 5,
  });
  const glbExport = await store.saveExport({
    personId: ownerId, modelId, target: "glb", label: "Model mesh", fileName: "model.glb",
    mime: "model/gltf-binary", bytes: Buffer.from("glTF-fake-mesh"), sha256: sha(Buffer.from("glTF-fake-mesh")), revision: 5,
  });
  for (const nonIssuedId of [reviewPdf.fileId, glbExport.fileId]) {
    expect((await postJson(`/api/models/${modelId}/issued-sheet-shares`, { fileId: nonIssuedId, recipientEmail }, owner)).status).toBe(400);
  }

  // Unauthenticated -> 401.
  expect((await get(`/api/models/${modelId}/issued-sheet-shares`)).status).toBe(401);
  expect((await postJson(`/api/models/${modelId}/issued-sheet-shares`, { fileId: issued.fileId, recipientEmail })).status).toBe(401);

  // View-only collaborator and unrelated stranger -> 403 on list & create.
  for (const deniedCookie of [viewer, stranger]) {
    expect((await get(`/api/models/${modelId}/issued-sheet-shares`, deniedCookie)).status).toBe(403);
    expect((await postJson(`/api/models/${modelId}/issued-sheet-shares`, { fileId: issued.fileId, recipientEmail }, deniedCookie)).status).toBe(403);
  }

  // Stranger cannot mint a grant for Project Alpha's file under Stranger's own model (cross-model file substitution -> 404).
  expect((await postJson(`/api/models/${strangerModel}/issued-sheet-shares`, { fileId: issued.fileId, recipientEmail }, stranger)).status).toBe(404);

  // Authorized editor CAN create, list, and revoke grants.
  const editorMinted = await postJson(`/api/models/${modelId}/issued-sheet-shares`, {
    fileId: issued.fileId,
    recipientEmail,
    expiresInDays: 3,
  }, editor);
  expect(editorMinted.status).toBe(201);
  const { grant, downloadUrl } = (await editorMinted.json()) as { grant: { id: string }; downloadUrl: string };
  expect((await get(new URL(downloadUrl).pathname, recipient)).status).toBe(200);

  const editorListed = await get(`/api/models/${modelId}/issued-sheet-shares`, editor);
  expect(editorListed.status).toBe(200);
  expect(((await editorListed.json()) as { grants: Array<{ id: string }> }).grants.map((g) => g.id)).toEqual([grant.id]);

  write("UPDATE users SET email_confirmed_at = NULL WHERE email = ?", editorEmail);
  const api = `/api/models/${modelId}/issued-sheet-shares`;
  expect((await get(api, editor)).status).toBe(403);
  expect((await postJson(`${api}/${grant.id}/revoke`, {}, editor)).status).toBe(403);
  expect((await post(`/models/${modelId}/issued-sheet-shares/${grant.id}/revoke`, {}, editor)).status).toBe(403);
  expect(await (await get(`/models/${modelId}/files`, editor)).text()).not.toContain(recipientEmail);
  confirmAddress(dataDir, editorEmail);
  expect((await get(new URL(downloadUrl).pathname, recipient)).status).toBe(200);

  // View-only user's Files page does NOT expose recipient-specific grants or creation forms.
  const viewerFilesHtml = await (await get(`/models/${modelId}/files`, viewer)).text();
  expect(viewerFilesHtml).not.toContain('data-testid="issued-sheet-shares-card"');
  expect(viewerFilesHtml).not.toContain(recipientEmail);
  expect((await post(`/models/${modelId}/issued-sheet-shares`, { file_id: issued.fileId, recipient_email: recipientEmail, expires_days: "7" }, viewer)).status).toBe(403);

  // Stranger and viewer cannot revoke the grant.
  for (const deniedCookie of [viewer, stranger]) {
    expect((await postJson(`/api/models/${modelId}/issued-sheet-shares/${grant.id}/revoke`, {}, deniedCookie)).status).toBe(403);
  }

  // Revoking the editor's model share immediately removes their ability to list, mint, or revoke grants.
  expect((await post(`/models/${modelId}/share/${userId(editorEmail)}/delete`, {}, owner)).status).toBe(200);
  expect((await get(`/api/models/${modelId}/issued-sheet-shares`, editor)).status).toBe(403);
  expect((await postJson(`/api/models/${modelId}/issued-sheet-shares`, { fileId: issued.fileId, recipientEmail }, editor)).status).toBe(403);
  expect((await postJson(`/api/models/${modelId}/issued-sheet-shares/${grant.id}/revoke`, {}, editor)).status).toBe(403);

  // Owner revokes via DELETE endpoint cleanly.
  const del = await fetch(`${base}/api/models/${modelId}/issued-sheet-shares/${grant.id}`, {
    method: "DELETE",
    headers: { origin: base, cookie: owner },
  });
  expect(del.status).toBe(200);
  expect(await del.json()).toMatchObject({ revoked: true, grant: { id: grant.id, status: "revoked" } });
  expect((await get(new URL(downloadUrl).pathname, recipient)).status).toBe(410);
});

test("Files page HTML workflow creates one-time HTTPS link and revokes it cleanly", async () => {
  const running = await start();
  const ownerEmail = "owner@firm-a.example";
  const recipientEmail = "reviewer@firm-b.example";
  const owner = await signUp(ownerEmail, "Owner");
  const recipient = await signUp(recipientEmail, "Reviewer");
  confirmAddress(dataDir, ownerEmail);
  confirmAddress(dataDir, recipientEmail);

  const modelId = await makeModel(owner, "Civic Library");
  const exactBytes = pdf("Civic Library Issued Sheet A-201");
  const issued = await storeVerifiedIssue(running, userId(ownerEmail), modelId, {
    issueId: "66666666-2222-4333-8444-555555555501",
    name: "Permit Submission",
    revision: 4,
    stamp: "2026-12-01T10:00:00.000Z",
    bytes: exactBytes,
    sheets: [{ number: "A-201", title: "Exterior Elevations" }],
  });

  const createdPage = await post(`/models/${modelId}/issued-sheet-shares`, {
    file_id: issued.fileId,
    recipient_email: recipientEmail,
    expires_days: "14",
  }, owner);
  expect(createdPage.status).toBe(200);
  expect(createdPage.headers.get("referrer-policy")).toBe("strict-origin");
  const html = await createdPage.text();
  expect(html).toContain('data-testid="issued-sheet-share-created"');
  const linkMatch = new RegExp(`value="(${base.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/shared-sheets/[A-Za-z0-9_-]{20,80})"`).exec(html);
  expect(linkMatch?.[1]).toBeTruthy();
  const sharePath = new URL(linkMatch![1]!).pathname;

  // Recipient downloads exact bytes through the link minted on the Files page.
  const downloaded = await get(`${sharePath}/download`, recipient);
  expect(downloaded.status).toBe(200);
  expect(Buffer.from(await downloaded.arrayBuffer())).toEqual(exactBytes);

  // Owner revokes via the HTML revoke form on the Files page.
  const revokeAction = /action="(\/models\/[a-z0-9-]+\/issued-sheet-shares\/[0-9a-f-]{36}\/revoke)"/.exec(html)?.[1];
  expect(revokeAction).toBeTruthy();
  const revokedPage = await post(revokeAction!, {}, owner);
  expect(revokedPage.status).toBe(200);
  const revokedHtml = await revokedPage.text();
  expect(revokedHtml).toContain("Revoked");
  expect(revokedHtml).not.toContain(linkMatch![1]!);

  // Next download fails immediately with 410.
  expect((await get(`${sharePath}/download`, recipient)).status).toBe(410);
});

test("Supabase RPC adapter and SQLite-to-Supabase migration preserve issued_sheet_shares", async () => {
  const seen: Array<{ path: string; body: unknown }> = [];
  const row = {
    id: "77777777-2222-4333-8444-555555555501",
    model_id: "plant",
    file_id: "f-0123456789abcdef0123456789abcdef",
    storage_key: "alex/sets/projects/hosted/building-model/issues/1/set.pdf",
    file_name: "Issued for permit",
    sheet_number: "M-501",
    sha256: "a".repeat(64),
    size_bytes: 4096,
    model_revision: 12,
    linked_source_revisions: [{ id: "arch", revision: 3 }],
    recipient_email: "sub@firm-b.example",
    granted_by: "alex",
    granted_by_name: "Alex",
    created_at: "2026-12-01T10:00:00.000Z",
    expires_at: "2026-12-15T10:00:00.000Z",
    revoked_at: null,
    revoked_by: null,
  };
  const store = openSupabaseStore({
    url: "https://example-project.supabase.co",
    secretKey: "test-secret",
    fetchImpl: async (input, init) => {
      const url = new URL(String(input));
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null;
      seen.push({ path: url.pathname, body });
      if (url.pathname === "/rest/v1/rpc/web_create_issued_sheet_share") return Response.json("saved");
      if (url.pathname === "/rest/v1/rpc/web_issued_sheet_shares") return Response.json([row]);
      if (url.pathname === "/rest/v1/rpc/web_revoke_issued_sheet_share") return Response.json("revoked");
      return Response.json([]);
    },
  });

  expect(await store.issuedSheetShares.create({
    id: row.id, modelId: row.model_id, fileId: row.file_id, storageKey: row.storage_key,
    fileName: row.file_name, sheetNumber: row.sheet_number, sha256: row.sha256, sizeBytes: row.size_bytes,
    modelRevision: row.model_revision, linkedSourceRevisions: [{ id: "arch", revision: 3 }],
    recipientEmail: "SUB@FIRM-B.EXAMPLE", tokenHash: "b".repeat(64), grantedBy: "alex",
    createdAt: row.created_at, expiresAt: row.expires_at,
  })).toBe("saved");
  expect(await store.issuedSheetShares.ofModel("plant")).toEqual([row]);
  expect(await store.issuedSheetShares.byId(row.id)).toEqual(row);
  expect(await store.issuedSheetShares.byTokenHash("b".repeat(64))).toEqual(row);
  expect(await store.issuedSheetShares.revoke(row.id, "plant", "alex")).toBe("revoked");
  expect(seen.map((s) => s.path)).toEqual([
    "/rest/v1/rpc/web_create_issued_sheet_share",
    "/rest/v1/rpc/web_issued_sheet_shares",
    "/rest/v1/rpc/web_issued_sheet_shares",
    "/rest/v1/rpc/web_issued_sheet_shares",
    "/rest/v1/rpc/web_revoke_issued_sheet_share",
  ]);

  // SQLite-to-Supabase migration remaps granted_by and parses linked_source_revisions JSON into array.
  const sqlitePath = path.join(dataDir, "migrate-shares.sqlite");
  const sqlite = openDb(sqlitePath);
  await sqlite.createUser({ id: "local-ada", email: "ada@example.com", displayName: "Ada", passwordHash: null });
  await sqlite.confirmEmail("local-ada", "ada@example.com");
  await sqlite.createModel({ id: "mdl-1", ownerId: "local-ada", name: "Studio" });
  const storageKey = "local-ada/sets/projects/hosted/building-model/issues/1/set.pdf";
  await sqlite.files.record({
    modelId: "mdl-1", createdBy: "local-ada", kind: "issued_set", name: "Issued for permit",
    contentType: "application/pdf", sizeBytes: 128, sha256: "a".repeat(64), revision: 12,
    createdAt: "2026-12-01T10:00:00.000Z", storageKey,
  });
  expect(await sqlite.issuedSheetShares.create({
    id: row.id, modelId: "mdl-1", fileId: modelFileId(storageKey), storageKey,
    fileName: "Issued for permit", sheetNumber: "A-101", sha256: "a".repeat(64), sizeBytes: 128,
    modelRevision: 12, linkedSourceRevisions: [{ id: "arch", revision: 3 }],
    recipientEmail: "sub@firm-b.example", tokenHash: "c".repeat(64), grantedBy: "local-ada",
    createdAt: "2026-12-01T10:00:00.000Z", expiresAt: "2026-12-15T10:00:00.000Z",
  })).toBe("saved");
  await sqlite.close();

  const posted: Array<{ path: string; body: unknown }> = [];
  const summary = await migrateSqliteToSupabase({
    sqlitePath,
    supabaseUrl: "https://example-project.supabase.co",
    secretKey: "test-secret",
    fetchImpl: async (input, init) => {
      const url = new URL(String(input));
      if (url.pathname === "/rest/v1/users" && (init?.method ?? "GET") === "GET") {
        return Response.json([{ id: "pg-ada", email: "ada@example.com", password_hash: null, email_confirmed_at: "2026-11-01T00:00:00.000Z" }]);
      }
      posted.push({ path: url.pathname, body: init?.body ? (JSON.parse(String(init.body)) as unknown) : null });
      return new Response(null, { status: 204 });
    },
  });
  expect(summary.tables.issued_sheet_shares).toBe(1);
  expect(posted.find((p) => p.path === "/rest/v1/issued_sheet_shares")?.body).toEqual([
    expect.objectContaining({
      id: row.id,
      model_id: "mdl-1",
      granted_by: "pg-ada",
      linked_source_revisions: [{ id: "arch", revision: 3 }],
      recipient_email: "sub@firm-b.example",
    }),
  ]);
});

describe("one sheet per link", () => {
  const capturedAt = "2026-12-01T10:00:00.000Z";
  const file: ModelFile = {
    id: "file", model_id: "model", created_by: null, created_by_name: null, kind: "issued_set",
    name: "Set", content_type: "application/pdf", size_bytes: 100, sha256: "a".repeat(64),
    revision: 4, created_at: capturedAt, storage_key: "owner/sets/project/issues/issued/set.pdf",
  };
  const manifest = {
    kind: "drawing_set", issueId: "issued", modelId: "model", modelRevision: 4,
    pdfFile: "set.pdf", pdfSha256: file.sha256, capturedAt,
    sheets: [{ number: "A", views: ["Plan"] }, { number: "B", views: ["Section"] }],
    sheetFiles: [{ number: "A", file: "sheets/A.pdf", sha256: "b".repeat(64) }],
  };
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value));

  test("requires a number instead of sharing the whole issue", () => {
    expect(resolveIssuedArtifactBinding(file, encode(manifest))).toMatchObject({ ok: false, status: 400 });
  });

  test.each([null, encode({}), encode({ ...manifest, issueId: "other" })])("requires a matching issue manifest, case %#", (bytes) => {
    expect(resolveIssuedArtifactBinding(file, bytes, "A")).toMatchObject({ ok: false, status: 409 });
  });

  test("rejects ambiguous sheet numbers", () => {
    const sheets = [{ number: "A" }, { number: "A" }];
    expect(resolveIssuedArtifactBinding(file, encode({ ...manifest, sheets }), "A")).toMatchObject({ ok: false, status: 409 });
  });

  test("keeps only the selected sheet's source revisions and view names", () => {
    const references = [
      { id: "shared", revision: 4, views: ["Plan", "Section"] },
      { id: "other", revision: 2, views: ["Section"] },
    ];
    expect(resolveIssuedArtifactBinding(file, encode({ ...manifest, references }), "A")).toMatchObject({
      ok: true, binding: { linkedSourceRevisions: [{ id: "shared", revision: 4, views: ["Plan"] }] },
    });
  });

  test("withholds a linked sheet without captured source identity", () => {
    const references = [{ id: "unversioned", views: ["Plan"] }];
    expect(resolveIssuedArtifactBinding(file, encode({ ...manifest, references }), "A")).toMatchObject({ ok: false, status: 409 });
  });

  test("retains every captured source for an explicitly shared whole set", () => {
    const references = [
      { id: "shared", revision: 4, views: ["Plan", "Section"] },
      { id: "walls", revision: 2, views: ["Section"] },
    ];
    expect(resolveIssuedArtifactBinding(file, encode({ ...manifest, references }), null, true)).toMatchObject({
      ok: true, binding: { storageKey: file.storage_key, linkedSourceRevisions: references },
    });
  });

  test("withholds ambiguous source membership when two views share a name", () => {
    const references = [{ id: "shared", revision: 4, views: ["Plan"] }];
    const sheets = [{ number: "A", views: ["Plan"] }, { number: "B", views: ["Plan"] }];
    expect(resolveIssuedArtifactBinding(file, encode({ ...manifest, references, sheets }), "A")).toMatchObject({ ok: false, status: 409 });
  });
});
