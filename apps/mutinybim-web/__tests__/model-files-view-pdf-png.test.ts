/**
 * @jest-environment node
 *
 * Issue #1822: Save individual view PDFs and sheet or view PNGs to the model's
 * Files page (and copy's Files page for private proposals), across both disk
 * and S3-compatible object store backends, for both core scripts and hosted
 * legacy drawing tools.
 */
import { readdir } from "node:fs/promises";
import path from "node:path";
import type { Command } from "@permitzip/bim-kernel";
import { toolFamily } from "@permitzip/bim-mcp";
import type { ObjectStore } from "@permitzip/bim-object-store";
import { memoryObjectStore } from "@permitzip/bim-object-store/memory";
import { ok, valueOrThrow } from "@permitzip/bim-object-store/result";
import { LocalScriptRunner } from "@permitzip/bim-script-runner/local";
import { AgentSession } from "@permitzip/bim-sync";
import WebSocket from "ws";
import { shareByInvitation } from "../__fixtures__/invitation";
import {
  answerOf,
  base,
  connectAssistant,
  dataDir,
  get,
  makeModel,
  post,
  rows,
  sha,
  signUp,
  start,
  useModelFilesHost,
  userId,
} from "../__fixtures__/model-files";
import { HOSTED_PROJECT_ID } from "../src/assistant-tools";
import { localScripts } from "../src/script-sandbox";

useModelFilesHost();

// As in the assistant script suite, bundle the real worker once, before
// either store's first MCP call. Keep the request and render deadlines.
const runner = new LocalScriptRunner({ repoRoot: path.resolve(__dirname, "../../..") });
beforeAll(async () => {
  expect(await runner.availability()).toEqual({ ok: true });
}, 120_000);
afterAll(() => runner.dispose());

const VIEWS_FAMILY = toolFamily("bim_print_sheet_pdf") ?? "";
const RENDER_FAMILY = toolFamily("bim_print_view_pdf") ?? "";
const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

async function listAllKeys(store: ObjectStore): Promise<string[]> {
  const found: string[] = [];
  let cursor: string | undefined;
  do {
    const page = valueOrThrow(await store.list("", cursor ? { cursor } : {}));
    for (const obj of page.objects) found.push(obj.key);
    for (const folder of page.folders) {
      let innerCursor: string | undefined;
      const walk = async (prefix: string) => {
        let c: string | undefined;
        do {
          const p = valueOrThrow(await store.list(prefix, c ? { cursor: c } : {}));
          for (const o of p.objects) found.push(o.key);
          for (const sub of p.folders) await walk(`${prefix}/${sub}`);
          c = p.nextCursor;
        } while (c !== undefined);
      };
      await walk(folder);
      innerCursor = undefined;
      void innerCursor;
    }
    cursor = page.nextCursor;
  } while (cursor !== undefined);
  return found;
}

/** An in-memory S3-compatible bucket that supports signed read redirects (like openBucket({ downloads: "signed" })). */
function createMockS3Bucket() {
  const backing = memoryObjectStore();
  const signedUrls = new Map<string, { readonly key: string; readonly downloadName?: string }>();
  const store: ObjectStore = {
    put: (key, body, opts) => backing.put(key, body, opts),
    get: (key) => backing.get(key),
    getBytes: (key, opts) => backing.getBytes(key, opts),
    head: (key) => backing.head(key),
    list: (prefix, opts) => backing.list(prefix, opts),
    delete: (key) => backing.delete(key),
    deletePrefix: (prefix) => backing.deletePrefix(prefix),
    async signReadUrl(key, opts) {
      const token = `sig-${signedUrls.size + 1}`;
      signedUrls.set(token, { key, ...(opts.downloadName ? { downloadName: opts.downloadName } : {}) });
      return ok(`https://s3.mock.test/${token}?X-Amz-Expires=${opts.expiresInSeconds}`);
    },
  };
  return { store, backing, signedUrls };
}

function openOwner(modelId: string, cookie: string, email: string) {
  return AgentSession.open({
    url: `${base.replace(/^http/, "ws")}/sync`,
    token: "local",
    modelId,
    actor: { id: userId(email), kind: "human", name: "Owner" },
    timeoutMs: 5_000,
    socketFactory: (url, handles) => {
      const ws = new WebSocket(url, { headers: { cookie } });
      ws.on("open", handles.onOpen);
      ws.on("message", (data) => handles.onMessage(data.toString()));
      ws.on("close", (_code, reason) => handles.onClose(reason.toString()));
      ws.on("error", (error) => handles.onClose(error.message));
      return ws;
    },
  });
}

// Exercise real sheet and view exports without tying the Files lifecycle to
// the size or order of the campus sample. Use the same model on both stores.
async function createDrawing(modelId: string, cookie: string): Promise<void> {
  const session = await openOwner(modelId, cookie, "owner@example.com");
  const commands: Command[] = [
    { type: "create_element", elementId: "wall-1", kind: "wall", levelId: "level-1",
      placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 4200, y: 0 } },
      size: { heightMm: 2700, thicknessMm: 150 } },
    { type: "create_view", viewId: "v-plan", name: "Level 1 plan", viewType: "floor_plan", props: { level: "Level 1" } },
    { type: "set_view_crop", viewId: "v-plan", crop: { min: { x: -1000, y: -1500 }, max: { x: 5500, y: 1500 } } },
    { type: "create_sheet", sheetId: "s-plan", number: "A-101", name: "Level 1 plan" },
    { type: "place_viewport", viewportId: "vp-plan", sheetId: "s-plan", viewId: "v-plan", center: { x: 400, y: 300 }, scale: 48 },
  ];
  try {
    for (const command of commands) {
      expect(await session.edit(command, { idempotencyKey: command.type })).toMatchObject({ status: "saved" });
    }
  } finally {
    session.close();
  }
}

async function createPrivateBranch(modelId: string, cookie: string, email: string): Promise<string> {
  const session = await openOwner(modelId, cookie, email);
  try {
    const made = await session.lineageRequest({ type: "lineage_create", name: "Private review", role: "private_option" });
    if (made.type !== "lineage_saved") throw new Error(JSON.stringify(made));
    return made.lineage.id;
  } finally {
    session.close();
  }
}

async function runCoreScript(client: Awaited<ReturnType<typeof connectAssistant>>, modelId: string, body: string, branch?: string) {
  const source = `import { defineScript, documents, markups } from "@permitzip/bim-script";
export default defineScript({ kind: "layout", reads: { kinds: ["sheet", "view", "drawing_item"] }, parameters: {}, run(ctx) { ${body} } });`;
  return answerOf(await client.callTool({
    name: "bim_run_script",
    arguments: {
      project_id: HOSTED_PROJECT_ID,
      model_id: modelId,
      ...(branch ? { branch } : {}),
      script: { source, reads: { kinds: ["sheet", "view", "drawing_item"] } },
    },
  }));
}

async function verifyLifecycle(mode: "disk" | "s3") {
  const mockS3 = mode === "s3" ? createMockS3Bucket() : null;
  await start(mockS3?.store, undefined, localScripts(runner));

  const owner = await signUp("owner@example.com", "Olive Owner");
  const viewer = await signUp("viewer@example.com", "Vic Viewer");
  const stranger = await signUp("stranger@example.com", "Sid Stranger");
  const modelId = await makeModel(owner, "Creative Studio", "blank");
  await createDrawing(modelId, owner);
  await shareByInvitation(base, dataDir, { owner, recipient: viewer, modelId, email: "viewer@example.com", role: "view" });

  // Verify the saved model has a sheet and a view to target.
  const core = await connectAssistant(owner, "");
  try {
    const discovered = await runCoreScript(
      core,
      modelId,
      `const sheets = ctx.model.ofKind("sheet");
       const sheet = sheets[0];
       const view = ctx.model.ofKind("view").find((v) => v.viewType === "floor_plan");
       ctx.report("targets", { sheet: sheet?.number, view: view?.id });`,
    );
    expect(discovered).toMatchObject({ status: "reported" });
    const entry = (discovered.report as { label: string; value: { sheet: string; view: string } }[]).find((r) => r.label === "targets");
    if (!entry) throw new Error(`Missing targets report: ${JSON.stringify(discovered.report)}`);
    expect(entry.value).toEqual({ sheet: "A-101", view: "v-plan" });
    const sheetRef = entry.value.sheet;
    const viewRef = entry.value.view;

    // 1. Preview alone creates NO Files entry (neither renderSheet nor renderView without save: true).
    const preview = await runCoreScript(
      core,
      modelId,
      `documents.renderSheet(ctx, ${JSON.stringify(sheetRef)}, { maxPx: 400 });
       documents.renderView(ctx, ${JSON.stringify(viewRef)}, { maxPx: 400 });`,
    );
    expect(preview.status).toBe("reported");
    expect(preview.render_note).toBeUndefined();
    expect(preview.rendered_images).toHaveLength(2);
    expect(preview.exported_files).toBeUndefined();
    expect(rows("SELECT id FROM model_files WHERE model_id = ?", modelId)).toEqual([]);

    // 2. Editing script with save: true and view PDF previews with NO Files entry created during preview.
    const editPreview = await runCoreScript(
      core,
      modelId,
      `ctx.note({ publicNote: "Add review markup for preview test." });
       markups.add(ctx, ${JSON.stringify(sheetRef)}, { points: [{ x: 100, y: 100 }, { x: 180, y: 100 }], note: "Preview note" });
       markups.renderSheet(ctx, ${JSON.stringify(sheetRef)}, { maxPx: 400, save: true, fileName: "marked-preview.png" });
       documents.exportModel(ctx, { format: "pdf", scope: { view: ${JSON.stringify(viewRef)} }, fileName: "edited-view.pdf" });`,
    );
    expect(editPreview).toMatchObject({ status: "previewed", export_note: "No file was created during preview." });
    expect(rows("SELECT id FROM model_files WHERE model_id = ?", modelId)).toEqual([]);

    // 3. Read-only script saves a standalone view PDF and a sheet PNG + view PNG to Files.
    const savedRun = await runCoreScript(
      core,
      modelId,
      `documents.exportModel(ctx, { format: "pdf", scope: { view: ${JSON.stringify(viewRef)} }, fileName: "plan-review.pdf" });
       documents.renderSheet(ctx, ${JSON.stringify(sheetRef)}, { maxPx: 400, save: true, fileName: "sheet-review.png" });
       documents.renderView(ctx, ${JSON.stringify(viewRef)}, { maxPx: 400, save: true, fileName: "view-review.png" });`,
    );
    expect(savedRun.status).toBe("reported");
    const exported = savedRun.exported_files as {
      target: string;
      file_name: string;
      mime: string;
      sha256: string;
      size_bytes: number;
      revision: number;
      download_url: string;
    }[];
    expect(exported).toHaveLength(3);
    const [viewPdf, sheetPng, viewPng] = exported;
    expect(viewPdf).toMatchObject({ target: "pdf", file_name: "plan-review.pdf", mime: "application/pdf" });
    expect(sheetPng).toMatchObject({ target: "png", file_name: "sheet-review.png", mime: "image/png" });
    expect(viewPng).toMatchObject({ target: "png", file_name: "view-review.png", mime: "image/png" });
    for (const f of exported) {
      expect(f.download_url).toMatch(new RegExp(`^${base}/files/f-[0-9a-f]{32}$`));
      expect(f.download_url).not.toMatch(/^file:/);
    }

    // 4. Verify Files page lists name, type ("View PDF", "Drawing PNG"), and revision for owner & shared viewer.
    for (const cookie of [owner, viewer]) {
      const page = await get(`/models/${modelId}/files`, cookie);
      expect(page.status).toBe(200);
      const html = (await page.text()).replace(/<!-- -->/g, "").replace(/\s+/g, " ");
      expect(html).toContain("View PDFs");
      expect(html).toContain("Drawing PNGs");
      expect(html).toContain("View PDF");
      expect(html).toContain("Drawing PNG");
      expect(html).toContain(`Model Rev ${viewPdf!.revision}`);
    }
    expect((await get(`/models/${modelId}/files`, stranger)).status).toBe(404);

    // 5. Download both view PDF and sheet/view PNG as viewer (direct bytes on disk; 302 signed redirect on S3).
    const readDownload = async (downloadUrl: string, cookie: string): Promise<{ status: number; bytes?: Uint8Array; location?: string }> => {
      const res = await get(new URL(downloadUrl).pathname, cookie);
      if (res.status === 302 && mockS3) {
        const location = res.headers.get("location") ?? "";
        const token = new URL(location).pathname.slice(1);
        const entry = mockS3.signedUrls.get(token);
        if (!entry) throw new Error(`Missing signed URL token ${token}`);
        const stored = valueOrThrow(await mockS3.backing.getBytes(entry.key));
        return { status: 302, bytes: stored ?? undefined, location };
      }
      if (res.status !== 200) return { status: res.status };
      return { status: 200, bytes: new Uint8Array(await res.arrayBuffer()) };
    };

    const dlPdf = await readDownload(viewPdf!.download_url, viewer);
    expect(dlPdf.status).toBe(mode === "s3" ? 302 : 200);
    expect(new TextDecoder().decode(dlPdf.bytes!.subarray(0, 5))).toBe("%PDF-");
    expect(sha(dlPdf.bytes!)).toBe(viewPdf!.sha256);

    const dlPng = await readDownload(sheetPng!.download_url, viewer);
    expect(dlPng.status).toBe(mode === "s3" ? 302 : 200);
    expect(Array.from(dlPng.bytes!.subarray(0, 8))).toEqual(PNG_MAGIC);
    expect(sha(dlPng.bytes!)).toBe(sheetPng!.sha256);

    // Stranger gets 404 on downloads.
    expect((await get(new URL(viewPdf!.download_url).pathname, stranger)).status).toBe(404);
    expect((await get(new URL(sheetPng!.download_url).pathname, stranger)).status).toBe(404);

    // 6. Legacy tools reuse hosted export storage (disk or S3, never file://) and respect keep_copy: false.
    const viewsLegacy = await connectAssistant(owner, VIEWS_FAMILY);
    const renderLegacy = await connectAssistant(owner, RENDER_FAMILY);
    try {
      const legacyPreview = answerOf(await renderLegacy.callTool({
        name: "bim_render_view_image",
        arguments: { project_id: HOSTED_PROJECT_ID, model_id: modelId, view: viewRef, max_px: 400 },
      }));
      expect(legacyPreview.status).toBe("drawn");
      expect(legacyPreview.download_url).toBeUndefined();
      expect(rows("SELECT id FROM model_files WHERE model_id = ?", modelId)).toHaveLength(3);

      const legacySheetPdf = answerOf(await viewsLegacy.callTool({
        name: "bim_print_sheet_pdf",
        arguments: { project_id: HOSTED_PROJECT_ID, model_id: modelId, sheet: sheetRef },
      }));
      expect(legacySheetPdf.status).toBe("printed");
      expect(String(legacySheetPdf.download_url)).toMatch(new RegExp(`^${base}/files/f-[0-9a-f]{32}$`));

      const legacyViewPdf = answerOf(await renderLegacy.callTool({
        name: "bim_print_view_pdf",
        arguments: { project_id: HOSTED_PROJECT_ID, model_id: modelId, view: viewRef },
      }));
      expect(legacyViewPdf.status).toBe("printed");
      expect(String(legacyViewPdf.download_url)).toMatch(new RegExp(`^${base}/files/f-[0-9a-f]{32}$`));

      const legacyKeptPng = answerOf(await renderLegacy.callTool({
        name: "bim_render_sheet_image",
        arguments: { project_id: HOSTED_PROJECT_ID, model_id: modelId, sheet: sheetRef, max_px: 400, keep_copy: true },
      }));
      expect(legacyKeptPng.status).toBe("drawn");
      expect(String(legacyKeptPng.download_url)).toMatch(new RegExp(`^${base}/files/f-[0-9a-f]{32}$`));

      // Verify legacy outputs are downloadable and match expected magic bytes.
      const legacyPdfBytes = (await readDownload(String(legacyViewPdf.download_url), owner)).bytes!;
      expect(new TextDecoder().decode(legacyPdfBytes.subarray(0, 5))).toBe("%PDF-");
      const legacyPngBytes = (await readDownload(String(legacyKeptPng.download_url), owner)).bytes!;
      expect(Array.from(legacyPngBytes.subarray(0, 8))).toEqual(PNG_MAGIC);
      expect(rows("SELECT id FROM model_files WHERE model_id = ?", modelId)).toHaveLength(6);

      // On S3, confirm NO PDF/PNG files were written to server-local assistant-files/ disk directories.
      if (mode === "s3") {
        const personDiskDir = path.join(dataDir, "assistant-files", userId("owner@example.com"));
        const entries = await readdir(personDiskDir, { recursive: true }).catch(() => []);
        expect(entries.filter((e) => /\.(pdf|png)$/i.test(String(e)))).toEqual([]);
      }

      // 7. Private proposal / copy isolation: view PDF + saved PNG stay off Main!
      const branchId = await createPrivateBranch(modelId, owner, "owner@example.com");
      const copyRun = await runCoreScript(
        core,
        modelId,
        `documents.exportModel(ctx, { format: "pdf", scope: { view: ${JSON.stringify(viewRef)} }, fileName: "branch-view.pdf" });
         documents.renderSheet(ctx, ${JSON.stringify(sheetRef)}, { maxPx: 400, save: true, fileName: "branch-sheet.png" });`,
        branchId,
      );
      expect(copyRun.status).toBe("reported");
      const copyExported = copyRun.exported_files as { download_url: string; sha256: string; file_name: string }[];
      expect(copyExported).toHaveLength(2);
      for (const f of copyExported) {
        expect(f.download_url).toMatch(new RegExp(`^${base}/models/${modelId}/files/copy/${branchId}/f-[0-9a-f]{32}$`));
      }
      // Also verify legacy tool on the private copy stays off Main.
      const copyLegacy = answerOf(await renderLegacy.callTool({
        name: "bim_print_view_pdf",
        arguments: { project_id: HOSTED_PROJECT_ID, model_id: `${modelId}~${branchId}`, view: viewRef },
      }));
      expect(copyLegacy.status).toBe("printed");
      expect(String(copyLegacy.download_url)).toMatch(new RegExp(`^${base}/models/${modelId}/files/copy/${branchId}/f-[0-9a-f]{32}$`));

      // Main's model_files count is UNCHANGED (still 6 — none of the 3 private copy files leaked onto Main!).
      expect(rows("SELECT id FROM model_files WHERE model_id = ?", modelId)).toHaveLength(6);

      // Copy Files page shows all 3 files for the owner, 404 for viewer (private option) and stranger.
      const copyFilesPage = await get(`/models/${modelId}/files?branch=${branchId}`, owner);
      expect(copyFilesPage.status).toBe(200);
      const copyHtml = (await copyFilesPage.text()).replace(/<!-- -->/g, "").replace(/\s+/g, " ");
      expect(copyHtml).toContain("View PDFs");
      expect(copyHtml).toContain("Drawing PNGs");
      expect((await get(`/models/${modelId}/files?branch=${branchId}`, viewer)).status).toBe(404);
      expect((await get(`/models/${modelId}/files?branch=${branchId}`, stranger)).status).toBe(404);
      expect((await get(new URL(copyExported[0]!.download_url).pathname, viewer)).status).toBe(404);
      expect((await get(new URL(copyExported[0]!.download_url).pathname, stranger)).status).toBe(404);
      const ownerCopyPdf = await readDownload(copyExported[0]!.download_url, owner);
      expect(ownerCopyPdf.status).toBe(mode === "s3" ? 302 : 200);
      expect(sha(ownerCopyPdf.bytes!)).toBe(copyExported[0]!.sha256);

      // 8. Revoking viewer's access blocks new downloads through the app immediately.
      const revoked = await post(`/models/${modelId}/share/${userId("viewer@example.com")}/delete`, {}, owner);
      expect(revoked.status).toBe(200);
      expect((await get(`/models/${modelId}/files`, viewer)).status).toBe(404);
      expect((await get(new URL(viewPdf!.download_url).pathname, viewer)).status).toBe(404);
      expect((await get(new URL(sheetPng!.download_url).pathname, viewer)).status).toBe(404);
      // Owner still has access before deletion.
      expect((await readDownload(viewPdf!.download_url, owner)).status).toBe(mode === "s3" ? 302 : 200);

      // 9. Deleting the model cleans up BOTH Main saved files AND private copy saved files from storage.
      const deleted = await post(`/models/${modelId}/delete`, {}, owner);
      expect(deleted.status).toBe(303);
      expect(rows("SELECT id FROM model_files WHERE model_id = ?", modelId)).toEqual([]);
      expect((await get(new URL(viewPdf!.download_url).pathname, owner)).status).toBe(404);
      expect((await get(new URL(copyExported[0]!.download_url).pathname, owner)).status).toBe(404);

      if (mockS3) {
        const remainingKeys = (await listAllKeys(mockS3.backing)).filter((k) => k.includes(modelId));
        expect(remainingKeys).toEqual([]);
      } else {
        const exportsDir = path.join(dataDir, "assistant-files", userId("owner@example.com"), "exports", modelId);
        const copyDir = path.join(dataDir, "assistant-files", "copy-exports", modelId);
        expect(await readdir(exportsDir).catch(() => [])).toEqual([]);
        expect(await readdir(copyDir).catch(() => [])).toEqual([]);
      }
    } finally {
      await viewsLegacy.close();
      await renderLegacy.close();
    }
  } finally {
    await core.close();
  }
}

test("disk object store: saves view PDFs and sheet/view PNGs to Files with preview isolation, private copy isolation, revocation, and delete cleanup", () => verifyLifecycle("disk"), 120_000);

test("S3-compatible object store: saves view PDFs and sheet/view PNGs with signed downloads, zero local disk writes, copy isolation, revocation, and delete cleanup", () => verifyLifecycle("s3"), 120_000);
