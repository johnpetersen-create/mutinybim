/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/**
 * End-to-end verification of issue #1556:
 * - Plain-text briefs (.txt) as download-only references (UTF-8 validation, attachment, nosniff, excluded from CAD/IFC pickers)
 * - Source-file audience restriction ('editors' vs 'all') enforced in the shared host file service
 *   across listing, pre-pagination filtering, metadata, GET, HEAD, Range, HTML Files page, and scoped CLI bearer access
 * - Actors: owner, editor, viewer, unrelated user, editor demoted to viewer (before commit, before read, mid-read), and revoked user
 * - Model-wide PDF kept as control throughout.
 */
import { createHash, randomBytes } from "node:crypto";
import { modelFiles } from "@permitzip/bim-script/model-files";
import { listDrawingFiles } from "../client/drawing-files";
import { webRest } from "../src/db-supabase";
import { managedFiles } from "../src/managed-files";
import type { Fetch } from "../src/oauth";
import { createUploads, type UploadAudience } from "../src/uploads";
import { shareByInvitation } from "../__fixtures__/invitation";
import { base, dataDir, get, makeModel, post, signUp, start, useModelFilesHost, userId } from "../__fixtures__/model-files";

useModelFilesHost();

interface StoredRow {
  id: string;
  user_id: string;
  model_id: string;
  storage_backend_id: string;
  name: string;
  category: string;
  size_bytes: number;
  committed: boolean;
  cancelled: boolean;
  audience: UploadAudience;
  created_at: string;
}

function createUploadBackend(checkEdit: (user: string, model: string) => Promise<boolean>) {
  const rows: StoredRow[] = [];
  const objects = new Map<string, Uint8Array>();
  let onObjectRead: ((path: string) => Promise<void>) | undefined;
  let seq = 0;

  const fetchImpl: Fetch = async (input, init) => {
    const url = new URL(String(input));
    const pathname = url.pathname;
    if (pathname.includes("/storage/v1/bucket")) return Response.json({ public: false });
    if (pathname.includes("/storage/v1/object/")) {
      if (init?.method === "DELETE") return Response.json([]);
      if (init?.method === "POST") {
        if (objects.has(pathname)) return new Response(null, { status: 409 });
        objects.set(pathname, Uint8Array.from(init.body as Uint8Array));
        return Response.json({});
      }
      await onObjectRead?.(pathname);
      const bytes = objects.get(pathname);
      return bytes ? new Response(Uint8Array.from(bytes)) : new Response(null, { status: 404 });
    }
    const body = typeof init?.body === "string" ? JSON.parse(init.body) as Record<string, unknown> : {};
    if (pathname.endsWith("/rpc/web_upload_usage")) {
      const uid = String(body.p_user ?? "");
      const used = rows.filter(r => r.user_id === uid && r.committed).reduce((sum, r) => sum + r.size_bytes, 0);
      const reserved = rows.filter(r => r.user_id === uid && !r.committed).reduce((sum, r) => sum + r.size_bytes, 0);
      return Response.json({ quota: 100 * 1024 ** 2, used, reserved, categories: {} });
    }
    if (pathname.endsWith("/rpc/web_reserve_upload")) {
      const pUser = String(body.p_user);
      const pModel = String(body.p_model);
      const pAudience = (body.p_audience ?? "all") as UploadAudience;
      if (pAudience !== "all" && pAudience !== "editors") return Response.json("denied");
      if (!await checkEdit(pUser, pModel)) return Response.json("denied");
      rows.push({
        id: String(body.p_id),
        user_id: pUser,
        model_id: pModel,
        storage_backend_id: String(body.p_backend),
        name: String(body.p_name),
        category: String(body.p_category),
        size_bytes: Number(body.p_size),
        committed: false,
        cancelled: false,
        audience: pAudience,
        created_at: new Date(Date.UTC(2026, 11, 30, 0, 0, ++seq)).toISOString(),
      });
      return Response.json("reserved");
    }
    if (pathname.endsWith("/rpc/web_commit_upload")) {
      const item = rows.find(r => r.id === body.p_id && r.user_id === body.p_user && r.storage_backend_id === body.p_backend && r.size_bytes === body.p_size);
      if (!item || item.cancelled || !await checkEdit(item.user_id, item.model_id)) return Response.json(false);
      item.committed = true;
      return Response.json(true);
    }
    if (pathname.endsWith("/rpc/web_set_upload_audience")) {
      const pAudience = String(body.p_audience);
      if (pAudience !== "all" && pAudience !== "editors") return Response.json("denied");
      if (!await checkEdit(String(body.p_user), String(body.p_model))) return Response.json("denied");
      const item = rows.find(r => r.id === body.p_id && r.model_id === body.p_model && r.committed);
      if (!item) return Response.json("missing");
      item.audience = pAudience;
      return Response.json("updated");
    }
    if (pathname.endsWith("/storage_uploads")) {
      const matches = (r: StoredRow) => {
        for (const [key, value] of url.searchParams.entries()) {
          if (key === "order" || key === "limit" || key === "offset" || key === "select") continue;
          if (key === "expires_at") continue;
          const field = r[key as keyof StoredRow];
          if (value.startsWith("eq.") && String(field) !== value.slice(3)) return false;
          if (value.startsWith("neq.") && String(field) === value.slice(4)) return false;
          if (value.startsWith("is.") && String(field) !== value.slice(3)) return false;
        }
        return true;
      };
      if (init?.method === "PATCH") {
        for (const r of rows) if (matches(r) && body.cancelled === true) r.cancelled = true;
        return Response.json([]);
      }
      if (init?.method === "DELETE") {
        for (let i = rows.length - 1; i >= 0; i--) {
          const candidate = rows[i];
          if (candidate && matches(candidate)) rows.splice(i, 1);
        }
        return Response.json([]);
      }
      // Enforce SQL WHERE filtering BEFORE ORDER BY / OFFSET / LIMIT, matching Postgres.
      const filtered = rows
        .filter(matches)
        .sort((a, b) => b.created_at.localeCompare(a.created_at) || a.id.localeCompare(b.id));
      const offset = Number(url.searchParams.get("offset") ?? "0");
      const limit = Number(url.searchParams.get("limit") ?? String(filtered.length));
      return Response.json(filtered.slice(offset, offset + limit));
    }
    return Response.json([]);
  };

  const config = { url: "https://example.test", secretKey: "test", fetchImpl };
  const uploads = createUploads(webRest(config), { id: "test", managed: managedFiles(config) });
  return {
    uploads,
    rows,
    objects,
    setOnObjectRead(fn: ((path: string) => Promise<void>) | undefined) { onObjectRead = fn; },
  };
}

async function mintCliFileToken(cookie: string, modelId: string): Promise<string> {
  const redirectUri = "http://127.0.0.1:41999/callback";
  const reg = await (await fetch(`${base}/oauth/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      client_name: "Test CLI",
      redirect_uris: [redirectUri],
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
    }),
  })).json() as { client_id: string };
  const verifier = randomBytes(32).toString("base64url");
  const resource = `${base}/mcp`;
  const params = new URLSearchParams({
    response_type: "code",
    client_id: reg.client_id,
    redirect_uri: redirectUri,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
    state: "cli-1",
    scope: `cli:files:${modelId}`,
    resource,
  });
  const allowed = await post("/oauth/authorize", { request: params.toString(), decision: "allow" }, cookie);
  const code = new URL(allowed.headers.get("location") ?? "").searchParams.get("code") ?? "";
  const tokens = await (await fetch(`${base}/oauth/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: redirectUri,
      client_id: reg.client_id,
      code_verifier: verifier,
      resource,
    }).toString(),
  })).json() as { access_token: string };
  return tokens.access_token;
}

async function browserUpload(
  cookie: string,
  modelId: string,
  name: string,
  bytes: Uint8Array,
  audience?: UploadAudience,
) {
  const startRes = await fetch(`${base}/api/models/${modelId}/uploads`, {
    method: "POST",
    headers: { cookie, origin: base, "content-type": "application/json" },
    body: JSON.stringify({ name, size: bytes.byteLength, ...(audience ? { audience } : {}) }),
  });
  if (!startRes.ok) return { step: "start" as const, status: startRes.status, body: await startRes.json() };
  const target = await startRes.json() as { id: string; url: string; headers: Record<string, string> };
  const putRes = await fetch(`${base}${target.url}`, {
    method: "PUT",
    headers: { cookie, origin: base, ...target.headers },
    body: Buffer.from(bytes),
  });
  if (!putRes.ok) return { step: "put" as const, status: putRes.status, id: target.id };
  const commitRes = await fetch(`${base}/api/models/${modelId}/uploads/${target.id}/commit`, {
    method: "POST",
    headers: { cookie, origin: base, "content-type": "application/json" },
    body: JSON.stringify({}),
  });
  return { step: "commit" as const, status: commitRes.status, id: target.id, body: await commitRes.json() };
}

test("plain-text briefs and editor-only audience are enforced across browser HTTP, pagination, scoped CLI, demotion, and revocation", async () => {
  let checkEdit: (user: string, model: string) => Promise<boolean> = async () => false;
  const backend = createUploadBackend((user, model) => checkEdit(user, model));
  const running = await start(undefined, { uploads: backend.uploads });
  checkEdit = async (user, model) => {
    const access = await running.db.accessTo(user, model);
    return !!access && access.access !== "view";
  };

  const owner = await signUp("owner@example.com", "Olive Owner");
  const editor = await signUp("editor@example.com", "Edna Editor");
  const viewer = await signUp("viewer@example.com", "Vic Viewer");
  const stranger = await signUp("stranger@example.com", "Sid Stranger");
  const modelId = await makeModel(owner, "Scope Brief Demo");
  await shareByInvitation(base, dataDir, { owner, recipient: editor, modelId, email: "editor@example.com", role: "edit" });
  await shareByInvitation(base, dataDir, { owner, recipient: viewer, modelId, email: "viewer@example.com", role: "view" });

  // Synthetic fixtures: 1,400-byte plain-text brief, model-wide control PDF, editor-restricted PDF, invalid binary .txt.
  const briefText = ("Scope brief: Level 1 ceiling 3.2m. Restricted engineering notes.\n").repeat(22).slice(0, 1400);
  const briefBytes = new TextEncoder().encode(briefText);
  expect(briefBytes.byteLength).toBe(1400);
  const controlPdfBytes = new TextEncoder().encode("%PDF-1.4\n%control-model-wide-pdf\n%%EOF\n");
  const restrictedPdfBytes = new TextEncoder().encode("%PDF-1.4\n%restricted-editors-only-pdf\n%%EOF\n");
  const binaryTxtBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x00, 0x00, 0xff, 0xfe]);

  // 1. Uploads: control model-wide PDF (default audience 'all'), restricted PDF ('editors'), restricted brief ('editors').
  const controlUp = await browserUpload(owner, modelId, "control-shared.pdf", controlPdfBytes);
  expect(controlUp).toMatchObject({ step: "commit", status: 200 });
  if (controlUp.step !== "commit") throw new Error("Expected committed control upload");
  const controlId = controlUp.id;

  const restrictedPdfUp = await browserUpload(editor, modelId, "restricted-plan.pdf", restrictedPdfBytes, "editors");
  expect(restrictedPdfUp).toMatchObject({ step: "commit", status: 200 });
  if (restrictedPdfUp.step !== "commit") throw new Error("Expected committed restricted PDF upload");
  const restrictedPdfId = restrictedPdfUp.id;

  const briefUp = await browserUpload(editor, modelId, "scope-brief.txt", briefBytes, "editors");
  expect(briefUp).toMatchObject({ step: "commit", status: 200 });
  if (briefUp.step !== "commit") throw new Error("Expected committed brief upload");
  const briefId = briefUp.id;

  // Binary bytes renamed to .txt are refused at commit time (400) and never committed.
  const badBrief = await browserUpload(editor, modelId, "fake-binary.txt", binaryTxtBytes, "editors");
  expect(badBrief).toMatchObject({ step: "commit", status: 400 });

  // Viewer cannot upload even with a forged role field in JSON body.
  const viewerUpload = await fetch(`${base}/api/models/${modelId}/uploads`, {
    method: "POST",
    headers: { cookie: viewer, origin: base, "content-type": "application/json" },
    body: JSON.stringify({ name: "sneaky.txt", size: 10, audience: "all", role: "edit" }),
  });
  expect(viewerUpload.status).toBe(403);

  const root = `/api/models/${modelId}/uploads`;

  const viewerTree = await (await get(root + "?tree=1", viewer)).json();
  expect(viewerTree).toMatchObject({ files: [{ id: controlId, canOpenPdf: true, parentId: null }], nextPage: null });
  expect(await (await get(root + "?tree=1", editor)).json()).toMatchObject({ files: [
    { id: briefId, canOpenPdf: false }, { id: restrictedPdfId, canOpenPdf: true }, { id: controlId, canOpenPdf: true },
  ] });

  // 2. Plain-text brief headers: download-only attachment + nosniff on GET, HEAD, and Range (even without ?download).
  for (const method of ["GET", "HEAD"] as const) {
    const res = await fetch(`${base}${root}/${briefId}`, { method, headers: { cookie: editor } });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(res.headers.get("content-disposition")).toBe("attachment; filename*=UTF-8''scope-brief.txt");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("content-security-policy")).toContain("sandbox");
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    if (method === "GET") expect(await res.text()).toBe(briefText);
  }
  const briefRange = await fetch(`${base}${root}/${briefId}`, { headers: { cookie: owner, range: "bytes=0-10" } });
  expect(briefRange.status).toBe(206);
  expect(briefRange.headers.get("content-range")).toBe("bytes 0-10/1400");
  expect(briefRange.headers.get("content-disposition")).toBe("attachment; filename*=UTF-8''scope-brief.txt");
  expect(briefRange.headers.get("x-content-type-options")).toBe("nosniff");
  expect(await briefRange.text()).toBe(briefText.slice(0, 11));

  // 3. CAD picker excludes plain-text briefs and preserves audience on drawings.
  const realFetch = globalThis.fetch;
  try {
    globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) =>
      realFetch(String(input).startsWith("/") ? `${base}${String(input)}` : input, { ...init, headers: { cookie: editor } })) as typeof fetch;
    const picked = await listDrawingFiles(root, new AbortController().signal);
    expect(picked).toEqual([
      { id: restrictedPdfId, name: "restricted-plan.pdf", audience: "editors" },
      { id: controlId, name: "control-shared.pdf", audience: "all" },
    ]);
  } finally {
    globalThis.fetch = realFetch;
  }

  // 4. Actor matrix across Browser HTTP (list, HTML Files page, metadata, GET, HEAD, Range) + forged role headers.
  const ownerList = await (await get(`${root}?page=0`, owner)).json() as { files: { id: string; audience: string }[] };
  expect(ownerList.files.map(f => f.id)).toEqual([briefId, restrictedPdfId, controlId]);
  const editorList = await (await get(`${root}?page=0`, editor)).json() as { files: { id: string; audience: string }[] };
  expect(editorList.files.map(f => f.id)).toEqual([briefId, restrictedPdfId, controlId]);

  // Viewer sees ONLY the control model-wide PDF, never restricted files, even with client-supplied role params/headers.
  const viewerList = await (await fetch(`${base}${root}?page=0&role=edit&audience=editors`, {
    headers: { cookie: viewer, "x-role": "edit" },
  })).json() as { more: boolean; files: { id: string; audience: string }[] };
  expect(viewerList.files.map(f => f.id)).toEqual([controlId]);
  expect(viewerList.more).toBe(false);

  const viewerHtml = await (await get(`/models/${modelId}/files`, viewer)).text();
  expect(viewerHtml).toContain("control-shared.pdf");
  expect(viewerHtml).toContain(`/m/${modelId}?pdf=${controlId}`);
  expect(viewerHtml).not.toContain(restrictedPdfId);
  expect(viewerHtml).not.toContain("restricted-plan.pdf");
  expect(viewerHtml).not.toContain("scope-brief.txt");

  const editorHtml = await (await get(`/models/${modelId}/files`, editor)).text();
  expect(editorHtml).toContain("control-shared.pdf");
  expect(editorHtml).toContain("restricted-plan.pdf");
  expect(editorHtml).toContain(`/m/${modelId}?pdf=${restrictedPdfId}`);
  expect(editorHtml).not.toContain(`?pdf=${briefId}`);
  expect(editorHtml).toContain("scope-brief.txt");
  expect(editorHtml).toContain("Owner and editors only");

  // Viewer gets 404 on restricted IDs across metadata, GET, HEAD, GET Range, HEAD Range (and never 416!).
  for (const restrictedId of [restrictedPdfId, briefId]) {
    expect((await get(`${root}/${restrictedId}?metadata`, viewer)).status).toBe(404);
    expect((await get(`${root}/${restrictedId}`, viewer)).status).toBe(404);
    expect((await get(`${root}/${restrictedId}?download`, viewer)).status).toBe(404);
    expect((await fetch(`${base}${root}/${restrictedId}`, { method: "HEAD", headers: { cookie: viewer } })).status).toBe(404);
    expect((await fetch(`${base}${root}/${restrictedId}`, { headers: { cookie: viewer, range: "bytes=0-5" } })).status).toBe(404);
    expect((await fetch(`${base}${root}/${restrictedId}`, { method: "HEAD", headers: { cookie: viewer, range: "bytes=0-5" } })).status).toBe(404);
    expect((await fetch(`${base}${root}/${restrictedId}`, { headers: { cookie: viewer, range: "bytes=99999-100000" } })).status).toBe(404);
  }
  // Control model-wide PDF works for viewer across metadata, GET, HEAD, Range.
  expect(await (await get(`${root}/${controlId}?metadata`, viewer)).json()).toMatchObject({ id: controlId, audience: "all" });
  expect((await fetch(`${base}${root}/${controlId}`, { method: "HEAD", headers: { cookie: viewer } })).status).toBe(200);
  expect((await fetch(`${base}${root}/${controlId}`, { headers: { cookie: viewer, range: "bytes=0-7" } })).status).toBe(206);
  expect(await (await get(`${root}/${controlId}?download`, viewer)).text()).toBe(new TextDecoder().decode(controlPdfBytes));

  // Unrelated user gets 404 on EVERYTHING (including control PDF).
  expect((await get(`${root}?page=0`, stranger)).status).toBe(404);
  expect((await get(`${root}/${controlId}?metadata`, stranger)).status).toBe(404);
  expect((await get(`${root}/${controlId}`, stranger)).status).toBe(404);
  expect((await get(`${root}/${briefId}`, stranger)).status).toBe(404);

  // 5. Scoped CLI file client (`modelFiles` with real `cli:files:<model>` bearer grants).
  const editorCli = modelFiles(base, modelId, await mintCliFileToken(editor, modelId));
  const viewerCli = modelFiles(base, modelId, await mintCliFileToken(viewer, modelId));
  expect(await viewerCli.tree()).toEqual(viewerTree);
  expect((await editorCli.list(0)).files.map(f => f.id)).toEqual([briefId, restrictedPdfId, controlId]);
  expect(await editorCli.metadata(briefId)).toMatchObject({ id: briefId, category: "brief", audience: "editors" });
  expect(await (await editorCli.download(briefId)).text()).toBe(briefText);
  // Editor can upload a restricted brief via scoped CLI too.
  const cliBriefText = "CLI uploaded brief for editors only.\n";
  const cliBrief = await editorCli.upload("cli-brief.txt", new Blob([cliBriefText]), undefined, { audience: "editors" });
  expect(await (await editorCli.download(cliBrief.id)).text()).toBe(cliBriefText);

  // Viewer CLI sees only the control model-wide PDF and gets 404 on restricted IDs.
  expect((await viewerCli.list(0)).files.map(f => f.id)).toEqual([controlId]);
  expect(await (await viewerCli.download(controlId)).text()).toBe(new TextDecoder().decode(controlPdfBytes));
  await expect(viewerCli.metadata(briefId)).rejects.toMatchObject({ status: 404 });
  await expect(viewerCli.download(briefId)).rejects.toMatchObject({ status: 404 });
  await expect(viewerCli.metadata(restrictedPdfId)).rejects.toMatchObject({ status: 404 });
  await expect(viewerCli.download(restrictedPdfId)).rejects.toMatchObject({ status: 404 });
  await expect(viewerCli.metadata(cliBrief.id)).rejects.toMatchObject({ status: 404 });

  // 6. Pre-pagination filtering: seed 105 restricted files newer than 2 additional model-wide files.
  for (let i = 0; i < 105; i++) {
    backend.rows.push({
      id: `00000000-0000-4000-8000-${String(100000000000 + i)}`,
      user_id: userId("owner@example.com"),
      model_id: modelId,
      storage_backend_id: "test",
      name: `restricted-${i}.pdf`,
      category: "drawing",
      size_bytes: 16,
      committed: true,
      cancelled: false,
      audience: "editors",
      created_at: new Date(Date.UTC(2026, 11, 30, 1, 0, i)).toISOString(),
    });
  }
  const viewerPage0 = await viewerCli.list(0);
  // Restricted files never leak into viewer page size, offset, or `more` flag.
  expect(viewerPage0.more).toBe(false);
  expect(viewerPage0.files.map(f => f.id)).toEqual([controlId]);
  const editorPage0 = await editorCli.list(0);
  expect(editorPage0.more).toBe(true);
  expect(editorPage0.files).toHaveLength(100);
  const editorPage1 = await editorCli.list(1);
  expect(editorPage1.more).toBe(false);
  expect(editorPage1.files).toHaveLength(9);

  // 7. Deliberate confirmation required before widening restricted file to all model readers.
  const noConfirm = await fetch(`${base}${root}/${cliBrief.id}/audience`, {
    method: "POST",
    headers: { cookie: editor, origin: base, "content-type": "application/json" },
    body: JSON.stringify({ audience: "all" }),
  });
  expect(noConfirm.status).toBe(409);
  await expect(viewerCli.metadata(cliBrief.id)).rejects.toMatchObject({ status: 404 });
  const viewerTryWiden = await fetch(`${base}${root}/${cliBrief.id}/audience`, {
    method: "POST",
    headers: { cookie: viewer, origin: base, "content-type": "application/json" },
    body: JSON.stringify({ audience: "all", confirm: true }),
  });
  expect(viewerTryWiden.status).toBe(403);
  const confirmed = await fetch(`${base}${root}/${cliBrief.id}/audience`, {
    method: "POST",
    headers: { cookie: editor, origin: base, "content-type": "application/json" },
    body: JSON.stringify({ audience: "all", confirm: true }),
  });
  expect(confirmed.status).toBe(200);
  expect(await (await viewerCli.download(cliBrief.id)).text()).toBe(cliBriefText);

  // 8. Demotion & revocation checks:
  // (a) Editor starts an upload, gets demoted to viewer BEFORE commit -> commit fails, file never published.
  const pendingRes = await fetch(`${base}${root}`, {
    method: "POST",
    headers: { cookie: editor, origin: base, "content-type": "application/json" },
    body: JSON.stringify({ name: "in-flight.txt", size: 12, audience: "editors" }),
  });
  expect(pendingRes.status).toBe(201);
  const pending = await pendingRes.json() as { id: string; url: string; headers: Record<string, string> };
  expect((await fetch(`${base}${pending.url}`, {
    method: "PUT",
    headers: { cookie: editor, origin: base, ...pending.headers },
    body: "in-flight!\n\n",
  })).status).toBe(201);

  // Demote editor -> viewer between PUT and commit.
  const editorUserId = userId("editor@example.com");
  const editorGrantId = (await running.db.sharesOf(modelId)).find(share => share.user_id === editorUserId)?.grant_id;
  if (!editorGrantId) throw new Error("Missing editor share grant_id");
  const demote = await post(`/models/${modelId}/share/${editorUserId}/role`, { role: "view", grant_id: editorGrantId }, owner);
  expect(demote.status).toBe(200);

  const commitAfterDemote = await fetch(`${base}${root}/${pending.id}/commit`, {
    method: "POST",
    headers: { cookie: editor, origin: base, "content-type": "application/json" },
    body: JSON.stringify({}),
  });
  expect(commitAfterDemote.status).toBe(403);
  expect(backend.rows.find(r => r.id === pending.id)?.committed).toBe(false);

  // (b) Demoted editor immediately loses access to restricted files (browser + existing scoped CLI token!),
  //     while keeping access to the model-wide control PDF.
  expect((await get(`${root}/${briefId}`, editor)).status).toBe(404);
  expect((await get(`${root}/${restrictedPdfId}?metadata`, editor)).status).toBe(404);
  expect((await fetch(`${base}${root}/${restrictedPdfId}`, { method: "HEAD", headers: { cookie: editor } })).status).toBe(404);
  expect((await get(`${root}/${controlId}?download`, editor)).status).toBe(200);
  await expect(editorCli.download(briefId)).rejects.toMatchObject({ status: 404 });
  await expect(editorCli.metadata(restrictedPdfId)).rejects.toMatchObject({ status: 404 });
  expect((await editorCli.list(0)).files.map(f => f.id)).toEqual([cliBrief.id, controlId]);

  // (c) Promote back to editor, then demote MID-READ during storage I/O -> withheld with 404!
  expect((await post(`/models/${modelId}/share/${editorUserId}/role`, { role: "edit", grant_id: editorGrantId }, owner)).status).toBe(200);
  backend.setOnObjectRead(async () => {
    const res = await post(`/models/${modelId}/share/${editorUserId}/role`, { role: "view", grant_id: editorGrantId }, owner);
    expect(res.status).toBe(200);
  });
  expect((await get(`${root}/${briefId}`, editor)).status).toBe(404);
  backend.setOnObjectRead(undefined);

  // (d) Revoke viewer completely -> even model-wide control PDF returns 404 via browser and CLI.
  const viewerUserId = userId("viewer@example.com");
  expect((await post(`/models/${modelId}/share/${viewerUserId}/delete`, {}, owner)).status).toBe(200);
  expect((await get(`${root}/${controlId}`, viewer)).status).toBe(404);
  await expect(viewerCli.download(controlId)).rejects.toMatchObject({ status: 404 });
  await expect(viewerCli.list(0)).rejects.toMatchObject({ status: 404 });
}, 120_000);

test("Files scopes folders by the current grant and refuses unauthorized or stale changes", async () => {
  const shared = { id: "06438a7c-92ce-402c-9104-7bd272a87d87", name: "Architecture", audience: "all" as const, parentId: null };
  const privateSet = { id: "03fcc17f-8dc4-4a4c-9ea8-922feb6649a9", name: "Internal review", audience: "editors" as const, parentId: null };
  const backend = createUploadBackend(async () => true);
  const change = jest.fn(async () => ({ id: shared.id }));
  const list = jest.spyOn(backend.uploads, "list");
  const folders: typeof backend.uploads.folders = {
    list: async (_, access) => access === "view" ? [shared] : [shared, privateSet],
    change,
  };
  await start(undefined, { uploads: { ...backend.uploads, folders } });
  const owner = await signUp("owner@example.com", "Owner");
  const viewer = await signUp("viewer@example.com", "Viewer");
  const modelId = await makeModel(owner, "Documents");
  await shareByInvitation(base, dataDir, { owner, recipient: viewer, modelId, email: "viewer@example.com", role: "view" });
  const tree = `/api/models/${modelId}/uploads?tree=1`;
  expect(await (await get(tree, viewer)).json()).toMatchObject({ folders: [shared], canEdit: false });
  expect(await (await get(tree, owner)).json()).toMatchObject({ folders: [shared, privateSet], canEdit: true });
  const cli = modelFiles(base, modelId, await mintCliFileToken(owner, modelId));
  expect(await cli.tree()).toMatchObject({ folders: [shared, privateSet], canEdit: false });
  const url = `/models/${modelId}/files`;
  const html = await (await get(url, viewer)).text();
  expect(html).toContain(shared.name);
  expect(html).not.toContain(privateSet.name);
  expect(html).not.toContain(privateSet.id);
  expect(html).not.toContain("data-organize");
  expect((await get(url + "?folder=" + privateSet.id, viewer)).status).toBe(404);
  expect((await get(url + "?folder=not-a-folder", owner)).status).toBe(404);
  expect((await get(url + "?folder=unfiled", viewer)).status).toBe(200);
  expect(list).toHaveBeenLastCalledWith(modelId, "view", 0, null);
  const scoped = await (await get(url + "?folder=" + privateSet.id + "&page=1", owner)).text();
  expect(list).toHaveBeenLastCalledWith(modelId, "owner", 1, privateSet.id);
  expect(scoped).toContain("page=0&amp;folder=" + privateSet.id);
  expect(scoped).toContain('data-access="editors"');
  expect(scoped).toContain('data-organize="rename"');
  const input = { action: "rename", id: shared.id, expectedName: shared.name, name: "Plans" };
  const send = async (cookie: string, origin = base, body: unknown = input, authorization?: string) =>
    (await fetch(base + "/api/models/" + modelId + "/uploads/folders", {
      method: "POST", body: JSON.stringify(body), headers: { cookie, origin, "content-type": "application/json", ...(authorization ? { authorization } : {}) },
    })).status;
  expect(await send(viewer)).toBe(403);
  expect(await send(owner, "https://elsewhere.example")).toBe(403);
  expect(await send(owner, base, { ...input, name: ".." })).toBe(400);
  expect(await send(owner, base, input, "Bearer " + await mintCliFileToken(owner, modelId))).toBe(403);
  expect(change).not.toHaveBeenCalled();
  expect(await send(owner)).toBe(200);
  expect(change).toHaveBeenCalledWith(userId("owner@example.com"), modelId, input);
  folders.change = async () => null;
  expect(await send(owner)).toBe(409);
  folders.list = async () => null;
  expect((await get(url, owner)).status).toBe(200);
  expect((await get(url + "?folder=unfiled", owner)).status).toBe(404);
});
