/**
 * @jest-environment node
 *
 * Linked IFC models on default disk storage (#2663 slice 1):
 * - Stores linked IFC files and derived fragments under `MUTINYBIM_WEB_DATA/linked-ifc`
 *   beside `models/` without requiring Supabase or `MUTINYBIM_WEB_UPLOAD_BACKEND`.
 * - Preserves the 150 MiB IFC file limit (independent of the 128 MiB per-account disk
 *   library cap), access checks, one-conversion-at-a-time rule, path traversal protection,
 *   linked plans, script reads of linked geometry, and model deletion cleanup.
 */
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { shareByInvitation } from "../__fixtures__/invitation";
import { base, dataDir, get, makeModel, post, signUp, start, useModelFilesHost, userId } from "../__fixtures__/model-files";
import { diskIfcReferences } from "../src/ifc-disk-store";
import { MAX_IFC_BYTES } from "../src/ifc-references";
import { prepareStarterTemplates } from "../src/models";

useModelFilesHost();
beforeAll(() => { prepareStarterTemplates(); });

const STUDIO_IFC_PATH = new URL("../../../scripts/bim/studio.ifc", import.meta.url);

async function uploadAndLinkIfc(
  modelId: string,
  cookie: string,
  bytes: Buffer,
  options: { name?: string; label?: string; discipline?: string; referenceId?: string } = {},
) {
  const root = `/api/models/${modelId}/uploads`;
  const name = options.name ?? "studio.ifc";
  const started = await fetch(`${base}${root}`, {
    method: "POST",
    headers: { cookie, origin: base, "content-type": "application/json" },
    body: JSON.stringify({ name, size: bytes.byteLength }),
  });
  expect(started.status).toBe(201);
  const target = (await started.json()) as { id: string; url: string; headers: Record<string, string> };
  expect(target.url).toBe(`${root}/${target.id}/content`);

  const put = await fetch(`${base}${target.url}`, {
    method: "PUT",
    headers: { cookie, origin: base, ...target.headers, "content-length": String(bytes.byteLength) },
    body: new Uint8Array(bytes),
  });
  expect(put.status).toBe(201);

  const commit = await fetch(`${base}${root}/${target.id}/commit`, {
    method: "POST",
    headers: { cookie, origin: base, "content-type": "application/json" },
    body: "{}",
  });
  expect(commit.status).toBe(200);

  const link = await fetch(`${base}${root}/ifc`, {
    method: "POST",
    headers: { cookie, origin: base, "content-type": "application/json" },
    body: JSON.stringify({
      action: "link",
      fileId: target.id,
      label: options.label ?? "Studio Architecture",
      discipline: options.discipline ?? "architecture",
      ...(options.referenceId ? { referenceId: options.referenceId } : {}),
    }),
  });
  return { fileId: target.id, link };
}

describe("diskIfcReferences unit boundaries", () => {
  let root = "";
  beforeEach(async () => { root = await mkdtemp(path.join(os.tmpdir(), "mutiny-disk-ifc-")); });
  afterEach(async () => { await rm(root, { recursive: true, force: true }); });

  test("enforces 150 MiB limit separately from 128 MiB disk library cap and respects hasSpace", async () => {
    let spaceOk = true;
    const store = diskIfcReferences(root, { hasSpace: async () => spaceOk });
    const uploads = store.ifcUploads!;
    // Over 128 MiB library cap but within 150 MiB IFC limit is accepted.
    const atLimit = await uploads.start("user-1", "m-12345678", { name: "large.ifc", size: MAX_IFC_BYTES, category: "ifc" });
    expect(atLimit).toMatchObject({ id: expect.any(String) });
    if (atLimit && atLimit !== "full") await uploads.cancel("user-1", "m-12345678", atLimit.id);

    // Over 150 MiB is refused.
    expect(await uploads.start("user-1", "m-12345678", { name: "huge.ifc", size: MAX_IFC_BYTES + 1, category: "ifc" })).toBeNull();

    // Insufficient disk space returns "full".
    spaceOk = false;
    expect(await uploads.start("user-1", "m-12345678", { name: "small.ifc", size: 1024, category: "ifc" })).toBe("full");
  });

  test("simultaneous starts in different models reserve the same disk and release it on cancel", async () => {
    const uploads = diskIfcReferences(root, { hasSpace: async bytes => bytes <= 10 }).ifcUploads!;
    const start = (model: string) => uploads.start("user", model, { name: "small.ifc", size: 8, category: "ifc" });
    const models = ["model-a", "model-b"];
    const results = await Promise.all(models.map(start));
    expect(results.filter(result => result === "full")).toHaveLength(1);
    for (const [i, result] of results.entries()) {
      if (result && result !== "full") await uploads.cancel("user", models[i]!, result.id);
    }
    expect(await start(models[results.indexOf("full")]!)).toMatchObject({ id: expect.any(String) });
    expect(await uploads.start("user", "model-x", { name: "x.ifc", category: "ifc", size: NaN })).toBeNull();
  });

  test("persists restricted IFC source visibility and checks confirmation while holding the model lock", async () => {
    const user = "u-1", model = "m-12345678", yes = async () => true;
    const uploads = diskIfcReferences(root).ifcUploads!;
    const started = await uploads.start(user, model, { name: "private.ifc", size: 4, category: "ifc", audience: "editors" });
    if (!started || started === "full") throw new Error("expected upload target");
    const { id } = started;
    expect(await uploads.receive(user, model, id, 4, (async function* () { yield new Uint8Array(4); })(), yes)).toBe(true);
    expect(await uploads.find(model, id, "view", user)).toBeNull();
    const item = await uploads.find(model, id, "edit", user);
    expect(item?.audience).toBe("editors");
    expect(await uploads.finish(user, item!, yes)).toBe("ok");
    const reopened = diskIfcReferences(root).ifcUploads!;
    expect(await reopened.find(model, id, "view")).toBeNull();
    expect(await reopened.setAudience(user, model, id, { audience: "all" }, yes)).toBe("confirm");
    expect(await reopened.setAudience(user, model, id, { audience: "all", confirm: true }, async () => false)).toBe("denied");
    expect(await reopened.find(model, id, "view")).toBeNull();
    expect(await reopened.setAudience(user, model, id, { audience: "all", confirm: true }, yes)).toBe("updated");
    expect(await reopened.find(model, id, "view")).toMatchObject({ audience: "all" });
  });

  test("rejects path traversal model IDs and non-UUID file/reference IDs", async () => {
    const store = diskIfcReferences(root);
    const uploads = store.ifcUploads!;
    for (const badModel of ["../escape", "..", ".", "a/b", "m_bad", "UPPER"]) {
      expect(await uploads.start("user-1", badModel, { name: "a.ifc", size: 10, category: "ifc" })).toBeNull();
      expect(await uploads.find(badModel, "00000000-0000-4000-8000-000000000001", "edit")).toBeNull();
      expect(await store.panel(badModel, true)).toMatchObject({ references: [] });
    }
    for (const badId of ["../secret", "not-a-uuid", "../../etc/passwd"]) {
      expect(await uploads.find("m-12345678", badId, "edit")).toBeNull();
      expect(await store.open("m-12345678", badId)).toBeNull();
      expect(await store.proposalSource("m-12345678", badId)).toBeNull();
    }
  });

  test("aborts receive on size mismatch or revoked authorization, deletes partial file, and throws on corrupt references.json", async () => {
    const store = diskIfcReferences(root);
    const uploads = store.ifcUploads!;
    const started = await uploads.start("u-1", "m-12345678", { name: "bad.ifc", size: 10, category: "ifc" });
    expect(started && started !== "full").toBe(true);
    if (!started || started === "full") throw new Error("expected upload target");

    // Wrong byte count is rejected and leaves no partial file behind.
    const wrongSize = await uploads.receive("u-1", "m-12345678", started.id, 10, (async function* () {
      yield new Uint8Array(12);
    })(), async () => true);
    expect(wrongSize).toBe(false);
    expect(existsSync(path.join(root, "m-12345678", "pending", `${started.id}.part`))).toBe(false);

    // Revoked authorization during receive is rejected and commit fails.
    const revoked = await uploads.receive("u-1", "m-12345678", started.id, 10, (async function* () {
      yield new Uint8Array(10);
    })(), async () => false);
    expect(revoked).toBe(false);
    const pendingItem = await uploads.find("m-12345678", started.id, "edit", "u-1");
    expect(pendingItem).not.toBeNull();
    expect(await uploads.finish("u-1", pendingItem!, async () => true)).toBe("refused");

    // Corrupt manifest never claims empty registration.
    expect(await store.registrationEmpty("m-12345678")).toBe(true);
    await writeFile(path.join(root, "m-12345678", "references.json"), "{corrupt", "utf8");
    await expect(store.registrationEmpty("m-12345678")).rejects.toThrow();
  });
});

describe("default disk storage linked IFC integration", () => {
  test("links IFC on default disk storage, enforces access & limits, cuts linked plans, reads linked surfaces, and cleans up on delete", async () => {
    const app = await start();
    const owner = await signUp("owner@example.com", "Owner");
    const viewer = await signUp("viewer@example.com", "Viewer");
    const stranger = await signUp("stranger@example.com", "Stranger");
    const modelId = await makeModel(owner, "Disk IFC Model");
    await shareByInvitation(base, dataDir, { owner, recipient: viewer, modelId, email: "viewer@example.com", role: "view" });

    const bytes = await readFile(STUDIO_IFC_PATH);
    const root = `/api/models/${modelId}/uploads`;

    // Default disk storage does NOT expose the full Files upload service (non-IFC or listing).
    const pdfAttempt = await fetch(`${base}${root}`, {
      method: "POST",
      headers: { cookie: owner, origin: base, "content-type": "application/json" },
      body: JSON.stringify({ name: "sheet.pdf", size: 1024 }),
    });
    expect(pdfAttempt.status).toBe(400);
    expect((await get(root, owner)).status).toBe(404);

    // Over 150 MiB IFC is refused with 400.
    const tooBig = await fetch(`${base}${root}`, {
      method: "POST",
      headers: { cookie: owner, origin: base, "content-type": "application/json" },
      body: JSON.stringify({ name: "giant.ifc", size: MAX_IFC_BYTES + 1 }),
    });
    expect(tooBig.status).toBe(400);

    // Viewer and stranger cannot start an upload.
    const viewerUpload = await fetch(`${base}${root}`, {
      method: "POST",
      headers: { cookie: viewer, origin: base, "content-type": "application/json" },
      body: JSON.stringify({ name: "studio.ifc", size: bytes.byteLength }),
    });
    expect(viewerUpload.status).toBe(403);
    const strangerUpload = await fetch(`${base}${root}`, {
      method: "POST",
      headers: { cookie: stranger, origin: base, "content-type": "application/json" },
      body: JSON.stringify({ name: "studio.ifc", size: bytes.byteLength }),
    });
    expect(strangerUpload.status).toBe(404);

    // Owner uploads and links studio.ifc on default disk storage.
    const { fileId, link } = await uploadAndLinkIfc(modelId, owner, bytes, { label: "Studio Arch", discipline: "architecture" });
    expect(link.status).toBe(200);
    const linked = (await link.json()) as { ok: boolean; referenceId: string; versionId: string };
    expect(linked.ok).toBe(true);

    // Files live under MUTINYBIM_WEB_DATA/linked-ifc/<modelId>/ beside models/.
    const modelIfcDir = path.join(dataDir, "linked-ifc", modelId);
    expect(existsSync(path.join(modelIfcDir, "references.json"))).toBe(true);
    expect(existsSync(path.join(modelIfcDir, "sources", `${fileId}.ifc`))).toBe(true);
    expect(existsSync(path.join(modelIfcDir, "fragments", `${linked.versionId}.frag`))).toBe(true);

    // Panel and session reflect the link; viewer has canEdit=false; stranger gets 404.
    const ownerPanel = await (await get(`${root}/ifc`, owner)).json();
    expect(ownerPanel.canEdit).toBe(true);
    expect(ownerPanel.references).toHaveLength(1);
    expect(ownerPanel.references[0]).toMatchObject({
      id: linked.referenceId,
      label: "Studio Arch",
      currentVersionId: linked.versionId,
      sourceIfcDownloadPath: `${root}/${fileId}?download&referenceId=${linked.referenceId}&versionId=${linked.versionId}`,
    });

    const viewerPanel = await (await get(`${root}/ifc`, viewer)).json();
    expect(viewerPanel.canEdit).toBe(false);
    expect(viewerPanel.references).toHaveLength(1);
    expect((await get(`${root}/ifc`, stranger)).status).toBe(404);
    expect((await get(`${root}/ifc`)).status).toBe(401);

    // 3D session and fragment bytes are readable by owner and viewer, not stranger.
    const session = await (await get(`${root}/ifc?session`, viewer)).json();
    expect(session).toHaveLength(1);
    expect(session[0].url).toBe(`${root}/ifc/${linked.versionId}`);
    const fragResp = await get(session[0].url, viewer);
    expect(fragResp.status).toBe(200);
    expect((await fragResp.arrayBuffer()).byteLength).toBe(session[0].bytes);
    expect((await get(session[0].url, stranger)).status).toBe(404);

    // Pinned source IFC download works (including Range), unpinned download is refused (404).
    expect((await get(`${root}/${fileId}?download`, viewer)).status).toBe(404);
    const sourceUrl = ownerPanel.references[0].sourceIfcDownloadPath as string;
    const sourceResp = await get(sourceUrl, viewer);
    expect(sourceResp.status).toBe(200);
    expect(sourceResp.headers.get("cache-control")).toContain("no-store");
    const downloaded = Buffer.from(await sourceResp.arrayBuffer());
    expect(createHash("sha256").update(downloaded).digest("hex")).toBe(createHash("sha256").update(bytes).digest("hex"));
    const ranged = await fetch(`${base}${sourceUrl}`, { headers: { cookie: viewer, range: "bytes=0-15" } });
    expect(ranged.status).toBe(206);
    expect(Buffer.from(await ranged.arrayBuffer())).toEqual(bytes.subarray(0, 16));
    expect((await get(sourceUrl, stranger)).status).toBe(404);

    // A confirmed model link shares the cut, while its source honors the current audience.
    const audience = (next: "all" | "editors", confirm = false) => fetch(`${base}${root}/${fileId}/audience`, {
      method: "POST", headers: { cookie: owner, origin: base, "content-type": "application/json" },
      body: JSON.stringify({ audience: next, confirm }),
    });
    expect((await audience("editors")).status).toBe(200);
    expect((await get(sourceUrl, viewer)).status).toBe(404);
    expect((await (await get(`${root}/ifc`, viewer)).json()).references[0].sourceIfcDownloadPath).toBeUndefined();
    expect((await get(sourceUrl, owner)).status).toBe(200);
    expect((await audience("all")).status).toBe(409);
    expect((await get(sourceUrl, viewer)).status).toBe(404);
    expect((await audience("all", true)).status).toBe(200);
    expect((await get(sourceUrl, viewer)).status).toBe(200);

    // Update placement (owner allowed, viewer refused) and verify linked plan cut uses updated placement.
    const viewerPatch = await fetch(`${base}${root}/ifc`, {
      method: "POST",
      headers: { cookie: viewer, origin: base, "content-type": "application/json" },
      body: JSON.stringify({ action: "update", referenceId: linked.referenceId, patch: { adjustment: { x: 2, y: 0, z: 0, rotationDeg: 90 } } }),
    });
    expect(viewerPatch.status).toBe(403);

    const ownerPatch = await fetch(`${base}${root}/ifc`, {
      method: "POST",
      headers: { cookie: owner, origin: base, "content-type": "application/json" },
      body: JSON.stringify({ action: "update", referenceId: linked.referenceId, patch: { adjustment: { x: 2, y: 0, z: 0, rotationDeg: 90 } } }),
    });
    expect(ownerPatch.status).toBe(200);

    const planResp = await fetch(`${base}${root}/ifc?plan`, {
      method: "POST",
      headers: { cookie: viewer, origin: base, "content-type": "application/json" },
      body: JSON.stringify({ kind: "plan", level: "Level 1", cutHeightMm: 1200 }),
    });
    expect(planResp.status).toBe(200);
    const planJson = await planResp.json();
    expect(planJson.backgrounds).toHaveLength(1);
    expect(planJson.backgrounds[0].plan.id).toBe(linked.referenceId);
    // Studio IFC wall rotated 90 deg and translated +2 m along X.
    expect(planJson.backgrounds[0].plan.bounds).toEqual({ min: { x: -5315, y: -2134 }, max: { x: -3182, y: -2007 } });
    expect(planJson.backgrounds[0].plan.layers[0].segments.length).toBeGreaterThan(0);

    // Script reads of linked geometry (`surfaces`) read the disk-stored fragment cleanly.
    const diskStore = diskIfcReferences(path.join(dataDir, "linked-ifc"));
    const readSurfaces = await diskStore.surfaces(modelId, async () => true);
    expect(readSurfaces.sources).toHaveLength(1);
    expect(readSurfaces.sources[0]!.elements.length).toBeGreaterThan(0);

    // Revoking viewer share immediately revokes source download and plan cut.
    const unshared = await post(`/models/${modelId}/share/${userId("viewer@example.com")}/delete`, {}, owner);
    expect(unshared.status).toBe(200);
    expect((await get(sourceUrl, viewer)).status).toBe(404);
    expect((await get(`${root}/ifc`, viewer)).status).toBe(404);

    // Unlink removes reference, expires pinned source download, and cleans up disk files.
    const unlinkResp = await fetch(`${base}${root}/ifc`, {
      method: "POST",
      headers: { cookie: owner, origin: base, "content-type": "application/json" },
      body: JSON.stringify({ action: "unlink", referenceId: linked.referenceId }),
    });
    expect(unlinkResp.status).toBe(200);
    expect((await get(sourceUrl, owner)).status).toBe(404);
    expect(existsSync(path.join(modelIfcDir, "fragments", `${linked.versionId}.frag`))).toBe(false);
    expect(existsSync(path.join(modelIfcDir, "sources", `${fileId}.ifc`))).toBe(false);

    // Link again and delete the model: entire `<dataDir>/linked-ifc/<modelId>` directory is removed.
    const second = await uploadAndLinkIfc(modelId, owner, bytes, { label: "Temp Arch" });
    expect(second.link.status).toBe(200);
    expect(existsSync(modelIfcDir)).toBe(true);
    const deleted = await post(`/models/${modelId}/delete`, {}, owner);
    expect(deleted.status).toBe(303);
    expect(existsSync(modelIfcDir)).toBe(false);
    expect(app).toBeDefined();
  }, 120_000);

  test("enforces one conversion at a time on default disk storage", async () => {
    await start();
    const owner = await signUp("busy@example.com", "Busy");
    const modelId = await makeModel(owner, "Concurrency Model");
    const bytes = await readFile(STUDIO_IFC_PATH);
    const root = `/api/models/${modelId}/uploads`;

    // Upload two IFC files first so only conversion runs concurrently.
    async function uploadOnly(name: string) {
      const started = await (await fetch(`${base}${root}`, {
        method: "POST",
        headers: { cookie: owner, origin: base, "content-type": "application/json" },
        body: JSON.stringify({ name, size: bytes.byteLength }),
      })).json() as { id: string; url: string; headers: Record<string, string> };
      await fetch(`${base}${started.url}`, {
        method: "PUT",
        headers: { cookie: owner, origin: base, ...started.headers, "content-length": String(bytes.byteLength) },
        body: new Uint8Array(bytes),
      });
      await fetch(`${base}${root}/${started.id}/commit`, {
        method: "POST",
        headers: { cookie: owner, origin: base, "content-type": "application/json" },
        body: "{}",
      });
      return started.id;
    }

    const [idA, idB] = await Promise.all([uploadOnly("a.ifc"), uploadOnly("b.ifc")]);
    const [resA, resB] = await Promise.all([
      fetch(`${base}${root}/ifc`, {
        method: "POST",
        headers: { cookie: owner, origin: base, "content-type": "application/json" },
        body: JSON.stringify({ action: "link", fileId: idA, label: "A", discipline: "architecture" }),
      }),
      fetch(`${base}${root}/ifc`, {
        method: "POST",
        headers: { cookie: owner, origin: base, "content-type": "application/json" },
        body: JSON.stringify({ action: "link", fileId: idB, label: "B", discipline: "architecture" }),
      }),
    ]);
    const statuses = [resA.status, resB.status].sort((a, b) => a - b);
    expect(statuses).toEqual([200, 409]);
  }, 120_000);
});
