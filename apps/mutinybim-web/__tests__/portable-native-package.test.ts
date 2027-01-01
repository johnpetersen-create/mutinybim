/**
 * @jest-environment node
 *
 * End-to-end verification of GitHub Issue #1000:
 * Exporting a versioned portable native model package for a selected saved Main
 * or branch revision from a source MutinyBIM instance and restoring it on a
 * separate destination MutinyBIM instance as a new, private, editable model.
 */
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { sha384Digest, utf8Bytes } from "@permitzip/bim-authorship";
import {
  asElementId,
  canonicalJson,
  createPortableNativePackage,
  landImport,
  meshFileOf,
  meshFileRecord,
  PORTABLE_NATIVE_PACKAGE_FORMAT,
  type BimElement,
  type Command,
  type ModelState,
} from "@permitzip/bim-kernel";
import { createApp, type App } from "../src/app";
import type { WebConfig } from "../src/config";
import { keepMeshFile } from "../src/model-mesh-files";
import type { ModelStore } from "../src/models";
import { createLocalWebStorage, type WebStorage } from "../src/web-storage";

interface Instance {
  readonly dataDir: string;
  readonly base: string;
  readonly app: App<ModelStore>;
  readonly storage: WebStorage<ModelStore>;
  close(): Promise<void>;
}

async function startInstance(modelLimit = 5, unlimitedModelOwners = new Set<string>()): Promise<Instance> {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "mutinybim-portable-1000-"));
  let storage!: WebStorage<ModelStore>;
  const makeConfig = (port: number): WebConfig => ({
    port,
    host: "127.0.0.1",
    origin: `http://127.0.0.1:${port}`,
    dataDir,
    modelLimit,
    unlimitedModelOwners,
    signupOpen: true,
    providers: [],
    quote: null,
    secure: false,
  });
  const probe = createApp(makeConfig(0), { editor: false });
  await probe.listen();
  const { port } = probe.server.address() as AddressInfo;
  await probe.close();

  const app = createApp(makeConfig(port), {
    editor: false,
    storage: (context) => {
      storage = createLocalWebStorage(context);
      return storage;
    },
  });
  await app.listen();
  return {
    dataDir,
    base: `http://127.0.0.1:${port}`,
    app,
    storage,
    async close() {
      await app.close();
      await rm(dataDir, { recursive: true, force: true });
    },
  };
}

async function signUp(base: string, email: string, name = email): Promise<string> {
  const res = await fetch(`${base}/signup`, {
    method: "POST",
    redirect: "manual",
    headers: { origin: base, "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ name, email, password: "correct-horse-battery" }).toString(),
  });
  const cookie = (res.headers.get("set-cookie") ?? "").match(/mutinybim_session=[^;]+/)?.[0];
  if (!cookie) throw new Error(`signup failed for ${email}: status ${res.status}`);
  return cookie;
}

async function createBlankModel(base: string, cookie: string, name: string): Promise<string> {
  const page = await (await fetch(`${base}/models`, { headers: { cookie } })).text();
  const key = page.match(/name="creation_key" value="([^"]+)"/)?.[1];
  if (!key) throw new Error("missing creation_key on /models");
  const res = await fetch(`${base}/models`, {
    method: "POST",
    redirect: "manual",
    headers: { origin: base, cookie, "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ creation_key: key, start: "blank", name }).toString(),
  });
  const id = res.headers.get("location")?.match(/\/m\/([a-z0-9-]+)/)?.[1];
  if (!id) throw new Error(`model creation failed: status ${res.status}`);
  return id;
}

function buildMultipart(fields: Record<string, string>, file?: { readonly field: string; readonly filename: string; readonly bytes: Buffer }): { readonly contentType: string; readonly body: Buffer } {
  const boundary = `----MutinyTestBoundary${randomUUID().replace(/-/g, "")}`;
  const chunks: Buffer[] = [];
  for (const [k, v] of Object.entries(fields)) {
    chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
  }
  if (file) {
    chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${file.field}"; filename="${file.filename}"\r\nContent-Type: application/json\r\n\r\n`));
    chunks.push(file.bytes);
    chunks.push(Buffer.from("\r\n"));
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  return { contentType: `multipart/form-data; boundary=${boundary}`, body: Buffer.concat(chunks) };
}

async function commitCommand(
  inst: Instance,
  baseModelId: string,
  userId: string,
  command: Command,
  branchModelId?: string,
  importRecords?: readonly BimElement[],
): Promise<number> {
  const host = await inst.app.models.host(baseModelId);
  const target = branchModelId ? await host.open(branchModelId) : host.main;
  if (!target) throw new Error(`target not open: ${branchModelId ?? baseModelId}`);
  target.sequencer.setUpgradePolicy(() => true);
  const head = await target.sequencer.head();
  const res = await target.sequencer.submit(
    {
      idempotencyKey: `cmd-${randomUUID()}`,
      baseRevision: head.revision,
      actor: { kind: "human", id: userId, name: "Tester" },
      command,
    },
    importRecords ? { importLanding: { records: importRecords } } : undefined,
  );
  if (res.status !== "committed") throw new Error(`command ${command.type} failed: ${res.status} ${"error" in res ? res.error.message : ""}`);
  return res.revision;
}

const solidMesh = meshFileOf({
  positions: Float64Array.from([0, 0, 0, 800, 0, 0, 0, 800, 0, 0, 0, 800]),
  indices: Uint32Array.from([0, 2, 1, 0, 1, 3, 1, 2, 3, 0, 3, 2]),
});

test("the native import form and reservation use the signed-in owner's slot limit", async () => {
  const owners = new Set<string>();
  const { app, base, close } = await startInstance(25, owners);
  try {
    const owner = await signUp(base, "studio@example.test");
    const other = await signUp(base, "peer@example.test");
    const studio = (await app.db.userByEmail("studio@example.test"))!.id;
    const peer = (await app.db.userByEmail("peer@example.test"))!.id;
    owners.add(studio);
    const seed = await createBlankModel(base, owner, "Original");
    for (const ownerId of [studio, peer]) {
      for (let i = 1; i <= 25; i++) await app.db.createModel({ id: randomUUID(), ownerId, name: `Plan ${i}` });
    }
    const page = async (cookie: string, route: string) => (await fetch(base + route, { headers: { cookie } })).text();
    expect(await page(owner, "/models")).toContain('data-testid="import-package-link"');
    const form = await page(owner, "/models/import");
    expect(form).toContain('data-testid="import-package-form"');
    const full = await page(other, "/models/import");
    expect(full).toContain("All 25 of your model slots are in use.");
    expect(full).not.toContain('data-testid="import-package-form"');

    const pkg = createPortableNativePackage({
      model: await app.models.head(seed), source: { label: "Restored", scope: "main", revision: 0 },
    });
    const upload = buildMultipart(
      { creation_key: form.match(/name="creation_key" value="([^"]+)"/)![1]! },
      { field: "package", filename: "plan.mutinybim.json", bytes: Buffer.from(JSON.stringify(pkg)) },
    );
    const submit = (cookie: string) => fetch(base + "/models/import", {
      method: "POST", redirect: "manual", headers: { origin: base, cookie, "content-type": upload.contentType },
      body: new Uint8Array(upload.body),
    });
    expect((await submit(other)).status).toBe(409);
    expect((await submit(owner)).status).toBe(303);
    expect(await app.db.countModelsOf(peer)).toBe(25);
    expect(await app.db.countModelsOf(studio)).toBe(27);
  } finally {
    await close();
  }
});

describe("portable native model export and restore across instances (#1000)", () => {
  let source: Instance;
  let dest: Instance;

  beforeEach(async () => {
    source = await startInstance(5);
    dest = await startInstance(5);
  });

  afterEach(async () => {
    await Promise.all([source.close(), dest.close()]);
  });

  it("exports a selected saved branch revision from source and imports it on destination as a private editable model with rooms, hosted openings, embedded assets, and unchanged source", async () => {
    const ownerCookie = await signUp(source.base, "owner@source.example", "Source Owner");
    const editorCookie = await signUp(source.base, "editor@source.example", "Source Editor");
    const viewerCookie = await signUp(source.base, "viewer@source.example", "Source Viewer");
    const ownerUser = (await source.app.db.userByEmail("owner@source.example"))!;
    const editorUser = (await source.app.db.userByEmail("editor@source.example"))!;
    const viewerUser = (await source.app.db.userByEmail("viewer@source.example"))!;

    // Create a synthetic model on Source Instance A with a room + hosted door on Main.
    const sourceModelId = await createBlankModel(source.base, ownerCookie, "Synthetic Studio");
    await source.app.db.share({ modelId: sourceModelId, userId: editorUser.id, role: "edit", invitedBy: ownerUser.id });
    await source.app.db.share({ modelId: sourceModelId, userId: viewerUser.id, role: "view", invitedBy: ownerUser.id });

    // Store a custom mesh asset on Source Instance A and reference it in the model.
    expect(await keepMeshFile(source.storage.content!, ownerUser.id, sourceModelId, solidMesh.info.digest, solidMesh.bytes)).toBe("kept");

    const mainRev = await commitCommand(source, sourceModelId, ownerUser.id, {
      type: "add_architecture",
      levelId: "level-1",
      walls: [
        { wallId: "w-south", start: { x: 0, y: 0 }, end: { x: 6000, y: 0 }, thicknessMm: 200, heightMm: 3000 },
        { wallId: "w-east", start: { x: 6000, y: 0 }, end: { x: 6000, y: 4000 }, thicknessMm: 200, heightMm: 3000 },
        { wallId: "w-north", start: { x: 6000, y: 4000 }, end: { x: 0, y: 4000 }, thicknessMm: 200, heightMm: 3000 },
        { wallId: "w-west", start: { x: 0, y: 4000 }, end: { x: 0, y: 0 }, thicknessMm: 200, heightMm: 3000 },
      ],
      openings: [
        { openingId: "door-main", wallId: "w-south", kind: "door", offsetMm: 1500, widthMm: 915, heightMm: 2134, mark: "101" },
      ],
      rooms: [
        { roomId: "room-main", number: "101", name: "Main Studio", outline: [{ x: 0, y: 0 }, { x: 6000, y: 0 }, { x: 6000, y: 4000 }, { x: 0, y: 4000 }], heightMm: 3000 },
      ],
      casework: [],
    });

    // Attach the custom mesh record on Main.
    const mainRevWithMesh = await commitCommand(
      source,
      sourceModelId,
      ownerUser.id,
      { type: "import_elements", sourceId: "custom-mesh-src", label: "Import custom mesh", chunk: 1, of: 1 } as unknown as Command,
      undefined,
      [meshFileRecord(solidMesh.info)],
    );

    // Create a branch from Main and make a change ONLY on that branch.
    const host = await source.app.models.host(sourceModelId);
    const branch = await host.registry.create({
      baseModelId: sourceModelId,
      baseRevision: mainRevWithMesh,
      createdBy: ownerUser.id,
      name: "Entry Annex",
    });

    const branchRev1 = await commitCommand(source, sourceModelId, ownerUser.id, {
      type: "add_architecture",
      levelId: "level-1",
      walls: [
        { wallId: "w-annex-s", start: { x: 6000, y: 0 }, end: { x: 10000, y: 0 }, thicknessMm: 200, heightMm: 3000 },
        { wallId: "w-annex-e", start: { x: 10000, y: 0 }, end: { x: 10000, y: 4000 }, thicknessMm: 200, heightMm: 3000 },
        { wallId: "w-annex-n", start: { x: 10000, y: 4000 }, end: { x: 6000, y: 4000 }, thicknessMm: 200, heightMm: 3000 },
      ],
      openings: [
        { openingId: "window-branch", wallId: "w-annex-s", kind: "window", offsetMm: 2000, widthMm: 1200, heightMm: 1500, mark: "W-201" },
      ],
      rooms: [
        { roomId: "room-branch", number: "102", name: "Branch Annex", outline: [{ x: 6000, y: 0 }, { x: 10000, y: 0 }, { x: 10000, y: 4000 }, { x: 6000, y: 4000 }], heightMm: 3000 },
      ],
      casework: [],
    }, branch.modelId);

    // Record a second commit on the branch so we can also test exact earlier saved revision export later.
    const branchRev2 = await commitCommand(source, sourceModelId, ownerUser.id, {
      type: "create_level",
      levelId: "level-branch-2",
      name: "Branch Mezzanine",
      elevationMm: 3500,
    }, branch.modelId);
    expect(branchRev2).toBeGreaterThan(branchRev1);

    // Snapshot source state before export to verify immutability.
    const sourceMainBefore = canonicalJson(await source.app.models.head(sourceModelId));
    const sourceBranchBefore = canonicalJson(await source.app.models.headFor(sourceModelId, branch.modelId));

    // Verify My models shows Export package ONLY for owner, NOT for editor/viewer.
    const ownerMyModelsHtml = await (await fetch(`${source.base}/models`, { headers: { cookie: ownerCookie } })).text();
    expect(ownerMyModelsHtml).toContain(`/models/${sourceModelId}/export`);
    expect(ownerMyModelsHtml).toContain(`/models/import`);

    const editorMyModelsHtml = await (await fetch(`${source.base}/models`, { headers: { cookie: editorCookie } })).text();
    expect(editorMyModelsHtml).not.toContain(`/models/${sourceModelId}/export`);

    const outsiderCookie = await signUp(source.base, "outsider@source.example", "Outsider");
    // Verify non-owners are refused export (both GET and POST): collaborators get 403, unrelated users get 404.
    expect((await fetch(`${source.base}/models/${sourceModelId}/export`, { headers: { cookie: editorCookie } })).status).toBe(403);
    expect((await fetch(`${source.base}/models/${sourceModelId}/export`, { headers: { cookie: viewerCookie } })).status).toBe(403);
    expect((await fetch(`${source.base}/models/${sourceModelId}/export`, { headers: { cookie: outsiderCookie } })).status).toBe(404);
    expect((await fetch(`${source.base}/models/${sourceModelId}/export`, {
      method: "POST",
      headers: { origin: source.base, cookie: editorCookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ target: `branch:${branch.branchId}` }).toString(),
    })).status).toBe(403);
    expect((await fetch(`${source.base}/models/${sourceModelId}/export`, {
      method: "POST",
      headers: { origin: source.base, cookie: outsiderCookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ target: `branch:${branch.branchId}` }).toString(),
    })).status).toBe(404);

    // Verify the owner cannot see or export another user's unshared private working copy.
    const privateRow = await host.registry.createCopy({
      baseModelId: sourceModelId,
      lineage: {
        name: "Editor Private Study",
        parent: { lineageId: "main", revision: mainRevWithMesh },
        role: "private_option",
        returnPolicy: "never",
        state: "open",
        createdBy: { kind: "person", provider: "local", subject: editorUser.id },
        createdAt: new Date().toISOString(),
      },
      editScope: "named",
    });
    const exportPageCheck = await (await fetch(`${source.base}/models/${sourceModelId}/export`, { headers: { cookie: ownerCookie } })).text();
    expect(exportPageCheck).not.toContain(privateRow.lineage.id);
    expect(exportPageCheck).not.toContain("Editor Private Study");
    expect((await fetch(`${source.base}/models/${sourceModelId}/export`, {
      method: "POST",
      headers: { origin: source.base, cookie: ownerCookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ target: `branch:${privateRow.lineage.id}` }).toString(),
    })).status).toBe(404);

    // Owner opens Export page and sees the branch listed.
    const exportPageHtml = await (await fetch(`${source.base}/models/${sourceModelId}/export`, { headers: { cookie: ownerCookie } })).text();
    expect(exportPageHtml).toContain(`value="branch:${branch.branchId}"`);
    expect(exportPageHtml).toContain("Entry Annex");

    // Owner downloads the portable package for the Entry Annex branch at branchRev1 (before Mezzanine).
    const exportRes = await fetch(`${source.base}/models/${sourceModelId}/export`, {
      method: "POST",
      headers: { origin: source.base, cookie: ownerCookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ target: `branch:${branch.branchId}`, revision: String(branchRev1) }).toString(),
    });
    expect(exportRes.status).toBe(200);
    expect(exportRes.headers.get("x-mutinybim-package-format")).toBe(PORTABLE_NATIVE_PACKAGE_FORMAT);
    expect(exportRes.headers.get("x-mutinybim-package-digest")).toMatch(/^sha384:[a-f0-9]{96}$/);
    expect(exportRes.headers.get("content-disposition")).toContain(".mutinybim.json");
    const packageBytes = Buffer.from(await exportRes.arrayBuffer());
    const packageText = packageBytes.toString("utf8");

    // Source accounts, emails, credentials, and sharing grants must NEVER appear in the package.
    expect(packageText).not.toContain("owner@source.example");
    expect(packageText).not.toContain("editor@source.example");
    expect(packageText).not.toContain("viewer@source.example");
    expect(packageText).not.toContain(ownerUser.id);
    expect(packageText).not.toContain(editorUser.id);

    // Now switch to Destination Instance B with a completely different user!
    const destCookie = await signUp(dest.base, "dest@selfhosted.example", "Self-Hosted User");
    const bystanderCookie = await signUp(dest.base, "bystander@selfhosted.example", "Bystander");
    const destUser = (await dest.app.db.userByEmail("dest@selfhosted.example"))!;

    const importPageHtml = await (await fetch(`${dest.base}/models/import`, { headers: { cookie: destCookie } })).text();
    const importKey = importPageHtml.match(/name="creation_key" value="([^"]+)"/)?.[1];
    expect(importKey).toBeTruthy();

    // Upload the package via browser-style multipart/form-data.
    const multipart = buildMultipart(
      { creation_key: importKey!, name: "Restored Annex Model" },
      { field: "package", filename: "synthetic-studio-branch-entry-annex.mutinybim.json", bytes: packageBytes },
    );
    const importRes = await fetch(`${dest.base}/models/import`, {
      method: "POST",
      redirect: "manual",
      headers: { origin: dest.base, cookie: destCookie, "content-type": multipart.contentType },
      body: new Uint8Array(multipart.body),
    });
    expect(importRes.status).toBe(303);
    const importedModelId = importRes.headers.get("location")?.match(/\/m\/([a-z0-9-]+)/)?.[1];
    expect(importedModelId).toBeTruthy();
    expect(importedModelId).not.toBe(sourceModelId);

    // Verify ownership & privacy on Destination Instance B.
    const importedRow = await dest.app.db.modelById(importedModelId!);
    expect(importedRow?.owner_id).toBe(destUser.id);
    expect(importedRow?.name).toBe("Restored Annex Model");
    expect(await dest.app.db.sharesOf(importedModelId!)).toEqual([]);
    expect((await fetch(`${dest.base}/m/${importedModelId}?view=plan`, { headers: { cookie: bystanderCookie } })).status).toBe(404);
    const destMyModelsHtml = await (await fetch(`${dest.base}/models`, { headers: { cookie: destCookie } })).text();
    expect(destMyModelsHtml).toContain("Restored Annex Model");
    expect(destMyModelsHtml).toContain(`/m/${importedModelId}?view=plan`);

    // Verify the branch-only change at branchRev1 IS present, while the later branchRev2 Mezzanine is NOT!
    const importedHead = await dest.app.models.head(importedModelId!);
    expect(importedHead.revision).toBe(0);
    expect(importedHead.elements["room-main"]).toMatchObject({ kind: "room", name: "Main Studio", number: "101" });
    expect(importedHead.elements["door-main"]).toMatchObject({ kind: "opening", openingType: "door", hostId: "w-south", mark: "101" });
    expect(importedHead.elements["room-branch"]).toMatchObject({ kind: "room", name: "Branch Annex", number: "102" });
    expect(importedHead.elements["window-branch"]).toMatchObject({ kind: "opening", openingType: "window", hostId: "w-annex-s", mark: "W-201" });
    expect(importedHead.elements["level-branch-2"]).toBeUndefined();

    // Verify the embedded custom mesh asset was restored and is served to the destination owner.
    const meshRes = await fetch(`${dest.base}/api/models/${importedModelId}/mesh-files/${encodeURIComponent(solidMesh.info.digest)}`, {
      headers: { cookie: destCookie },
    });
    expect(meshRes.status).toBe(200);
    expect(Buffer.from(await meshRes.arrayBuffer())).toEqual(Buffer.from(solidMesh.bytes));

    // Verify rooms & hosted openings in the restored model remain fully editable on Destination Instance B!
    const editRev = await commitCommand(dest, importedModelId!, destUser.id, {
      type: "create_hosted",
      elementId: "door-post-import",
      kind: "opening",
      openingType: "door",
      mark: "102",
      hostId: "w-annex-e",
      s: 1500,
      side: 1,
      size: { widthMm: 900 },
    });
    expect(editRev).toBe(1);
    const editRoomRev = await commitCommand(dest, importedModelId!, destUser.id, {
      type: "add_architecture",
      levelId: "level-1",
      walls: [],
      openings: [],
      rooms: [
        { roomId: "room-post-import", number: "103", name: "Edited Office", outline: [{ x: 0, y: 4000 }, { x: 4000, y: 4000 }, { x: 4000, y: 7000 }, { x: 0, y: 7000 }], heightMm: 3000 },
      ],
      casework: [],
    });
    expect(editRoomRev).toBe(2);
    const afterEdits = await dest.app.models.head(importedModelId!);
    expect(afterEdits.elements["door-post-import"]).toMatchObject({ kind: "opening", hostId: "w-annex-e" });
    expect(afterEdits.elements["room-post-import"]).toMatchObject({ kind: "room", name: "Edited Office" });

    // Verify Source Instance A is completely unchanged!
    expect(canonicalJson(await source.app.models.head(sourceModelId))).toBe(sourceMainBefore);
    expect(canonicalJson(await source.app.models.headFor(sourceModelId, branch.modelId))).toBe(sourceBranchBefore);
    expect((await source.app.models.head(sourceModelId)).elements["room-branch"]).toBeUndefined();
    expect((await source.app.db.sharesOf(sourceModelId)).length).toBe(2);
    expect(mainRev).toBeGreaterThan(0);
  });

  it("reports unsupported and missing assets cleanly on import and strips injected accounts/grants", async () => {
    const destCookie = await signUp(dest.base, "importer@selfhosted.example", "Importer");
    const destUser = (await dest.app.db.userByEmail("importer@selfhosted.example"))!;

    const baseModel = await dest.app.models.head(await createBlankModel(dest.base, destCookie, "Seed"));
    const withUnbundled: ModelState = {
      ...landImport(baseModel, [meshFileRecord(solidMesh.info)]).model,
      settings: { ...baseModel.settings, packs: [{ id: "thirdparty.missing-pack", version: "2.0.0" }] },
      elements: {
        ...landImport(baseModel, [meshFileRecord(solidMesh.info)]).model.elements,
        "underlay-pdf": {
          id: asElementId("underlay-pdf"),
          kind: "drawing_underlay",
          version: 0,
          authoredRev: {},
          levelId: asElementId("level-1"),
          source: { format: "pdf", provider: "workspace", ref: "up-1", page: 1, name: "Plan-A101.pdf" },
        } as unknown as BimElement,
      },
    };

    // Build a portable package WITHOUT embedding solidMesh, plus an unsupported embedded asset format and injected foreign fields.
    const pkg = createPortableNativePackage({
      model: withUnbundled,
      source: { label: "Asset Audit Building", scope: "main", revision: 3 },
    });
    const extendedPayload = {
      format: pkg.format,
      schemaVersion: pkg.schemaVersion,
      exportedAt: pkg.exportedAt,
      source: pkg.source,
      model: pkg.model,
      assets: {
        embedded: [{
          kind: "mesh_file",
          digest: `sha384:${"c".repeat(96)}`,
          format: "unsupported_v99",
          bytes: 4,
          encoding: "base64" as const,
          data: "AAAA",
        }],
        unbundled: pkg.assets.unbundled,
      },
    };
    const adversarialPkg = {
      ...extendedPayload,
      digest: sha384Digest(utf8Bytes(canonicalJson(extendedPayload))),
      accounts: [{ email: "rogue@attacker.example" }],
      grants: [{ userId: "rogue", role: "owner" }],
      credentials: { secret: "leaked" },
    };

    // 1) JSON API import reports issues + strippedForeignFields.
    const jsonRes = await fetch(`${dest.base}/models/import?name=${encodeURIComponent("JSON Imported")}`, {
      method: "POST",
      headers: {
        origin: dest.base,
        cookie: destCookie,
        accept: "application/json",
        "content-type": "application/json",
      },
      body: JSON.stringify(adversarialPkg),
    });
    expect(jsonRes.status).toBe(201);
    const jsonBody = await jsonRes.json() as {
      modelId: string;
      issues: readonly { kind: string; reason: string }[];
      strippedForeignFields: readonly string[];
    };
    expect(jsonBody.strippedForeignFields).toEqual(["accounts", "credentials", "grants"]);
    const kinds = new Set(jsonBody.issues.map((i) => i.kind));
    expect(kinds.has("missing_mesh_file")).toBe(true);
    expect(kinds.has("unsupported_asset_format")).toBe(true);
    expect(kinds.has("unbundled_underlay")).toBe(true);
    expect(kinds.has("missing_addon_pack")).toBe(true);
    expect((await dest.app.db.modelById(jsonBody.modelId))?.owner_id).toBe(destUser.id);
    expect(await dest.app.db.sharesOf(jsonBody.modelId)).toEqual([]);

    // 2) Browser multipart upload renders the Import Result page listing every asset issue clearly.
    const mp = buildMultipart(
      { creation_key: randomUUID(), name: "HTML Asset Notices" },
      { field: "package", filename: "assets.mutinybim.json", bytes: Buffer.from(JSON.stringify(adversarialPkg)) },
    );
    const htmlRes = await fetch(`${dest.base}/models/import`, {
      method: "POST",
      headers: { origin: dest.base, cookie: destCookie, "content-type": mp.contentType },
      body: new Uint8Array(mp.body),
    });
    expect(htmlRes.status).toBe(200);
    const htmlBody = await htmlRes.text();
    expect(htmlBody).toContain('data-testid="import-asset-issues"');
    expect(htmlBody).toContain("missing_mesh_file");
    expect(htmlBody).toContain("unsupported_asset_format");
    expect(htmlBody).toContain("Plan-A101.pdf");
    expect(htmlBody).toContain("thirdparty.missing-pack");
    expect(htmlBody).toContain('data-testid="open-imported-model"');
  });

  it("refuses tampered packages, weak digests, quota exhaustion, and unauthenticated requests without creating models", async () => {
    const destCookie = await signUp(dest.base, "guard@selfhosted.example", "Guard User");
    const destUser = (await dest.app.db.userByEmail("guard@selfhosted.example"))!;

    const seedId = await createBlankModel(dest.base, destCookie, "Existing Model");
    const pkg = createPortableNativePackage({
      model: await dest.app.models.head(seedId),
      source: { label: "Clean", scope: "main", revision: 0 },
    });

    // Unauthenticated import & export refused.
    expect((await fetch(`${dest.base}/models/import`, { redirect: "manual" })).status).toBe(303);
    expect((await fetch(`${dest.base}/models/${seedId}/export`, { redirect: "manual" })).status).toBe(303);

    // Tampered package refused.
    const tampered = { ...pkg, source: { ...pkg.source, label: "Tampered" } };
    const rTampered = await fetch(`${dest.base}/models/import`, {
      method: "POST",
      headers: { origin: dest.base, cookie: destCookie, accept: "application/json", "content-type": "application/json" },
      body: JSON.stringify(tampered),
    });
    expect(rTampered.status).toBe(400);
    expect(((await rTampered.json()) as { code: string }).code).toBe("digest_mismatch");

    // Weak SHA-256 digest refused.
    const weak = { ...pkg, digest: `sha256:${"a".repeat(64)}` };
    const rWeak = await fetch(`${dest.base}/models/import`, {
      method: "POST",
      headers: { origin: dest.base, cookie: destCookie, accept: "application/json", "content-type": "application/json" },
      body: JSON.stringify(weak),
    });
    expect(rWeak.status).toBe(400);
    expect(((await rWeak.json()) as { code: string }).code).toBe("unsupported_digest");

    // Still only the 1 original model exists!
    expect((await dest.app.db.modelsOf(destUser.id)).length).toBe(1);

    // Quota exhaustion on a 1-slot instance refuses cleanly.
    const tight = await startInstance(1);
    try {
      const tightCookie = await signUp(tight.base, "tight@selfhosted.example", "Tight User");
      await createBlankModel(tight.base, tightCookie, "Slot 1");
      const rQuota = await fetch(`${tight.base}/models/import`, {
        method: "POST",
        headers: { origin: tight.base, cookie: tightCookie, accept: "application/json", "content-type": "application/json" },
        body: JSON.stringify(pkg),
      });
      expect(rQuota.status).toBe(409);
      expect(((await rQuota.json()) as { code: string }).code).toBe("quota");
    } finally {
      await tight.close();
    }
  });
});
