/**
 * @jest-environment node
 *
 * Hosted & local 3D visual asset and PBR material library store tests:
 * content-addressed SHA-256 blob uploads, deduplication, binary header & size
 * validation, personal/firm/community scoping and filtering, download counters,
 * JSON-file repository restart persistence, and the shared Node HTTP handler.
 */
// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { materialRowProblems, visualAssetRowProblems } from "@permitzip/bim-kernel";
import { memoryObjectStore } from "@permitzip/bim-object-store/memory";
import {
  MAX_GLB_UPLOAD_BYTES,
  MAX_TEXTURE_UPLOAD_BYTES,
  LibraryValidationError,
  createInMemoryLibraryAssetRepository,
  createJsonFileLibraryAssetRepository,
  createLibraryAssetStore,
  toMaterialDef,
  toVisualAssetDef,
  validateLibraryBlobUpload,
  type StoredLibraryMaterial,
  type StoredLibraryVisualAsset,
} from "../src/library-asset-store";

function makeGlbBytes(payloadText = "mutiny-test-mesh"): Uint8Array {
  const payload = new TextEncoder().encode(payloadText);
  const out = new Uint8Array(12 + payload.byteLength);
  // ASCII "glTF" magic header + version 2 + total length
  out[0] = 0x67;
  out[1] = 0x6c;
  out[2] = 0x54;
  out[3] = 0x46;
  out[4] = 2;
  out[8] = out.byteLength & 0xff;
  out.set(payload, 12);
  return out;
}

function makePngBytes(extra = 16): Uint8Array {
  const out = new Uint8Array(8 + extra);
  out.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  return out;
}

function makeJpegBytes(extra = 16): Uint8Array {
  const out = new Uint8Array(4 + extra);
  out.set([0xff, 0xd8, 0xff, 0xe0], 0);
  return out;
}

function makeWebpBytes(extra = 16): Uint8Array {
  const out = new Uint8Array(12 + extra);
  // "RIFF" .... "WEBP"
  out.set([0x52, 0x49, 0x46, 0x46, 0x14, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50], 0);
  return out;
}

function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

describe("validateLibraryBlobUpload", () => {
  test("accepts valid GLB, PNG, JPEG (including image/jpg alias), and WebP magic headers", () => {
    expect(validateLibraryBlobUpload(makeGlbBytes(), "model/gltf-binary")).toEqual({
      ok: true,
      normalizedContentType: "model/gltf-binary",
    });
    expect(validateLibraryBlobUpload(makePngBytes(), "image/png; charset=binary")).toEqual({
      ok: true,
      normalizedContentType: "image/png",
    });
    expect(validateLibraryBlobUpload(makeJpegBytes(), "image/jpeg")).toEqual({
      ok: true,
      normalizedContentType: "image/jpeg",
    });
    expect(validateLibraryBlobUpload(makeJpegBytes(), "image/jpg")).toEqual({
      ok: true,
      normalizedContentType: "image/jpeg",
    });
    expect(validateLibraryBlobUpload(makeWebpBytes(), "image/webp")).toEqual({
      ok: true,
      normalizedContentType: "image/webp",
    });
  });

  test("rejects invalid GLB magic bytes, mismatched texture magic bytes, empty uploads, and unsupported MIME types", () => {
    const badGlb = validateLibraryBlobUpload(new TextEncoder().encode("NOT_A_GLB_FILE"), "model/gltf-binary");
    expect(badGlb.ok).toBe(false);

    const badPng = validateLibraryBlobUpload(makeJpegBytes(), "image/png");
    expect(badPng.ok).toBe(false);

    const badJpeg = validateLibraryBlobUpload(makePngBytes(), "image/jpeg");
    expect(badJpeg.ok).toBe(false);

    const badWebp = validateLibraryBlobUpload(
      new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x41, 0x56, 0x45]),
      "image/webp",
    );
    expect(badWebp.ok).toBe(false);

    expect(validateLibraryBlobUpload(new Uint8Array(0), "model/gltf-binary").ok).toBe(false);
    expect(validateLibraryBlobUpload(makeGlbBytes(), "application/javascript").ok).toBe(false);
  });

  test("rejects oversized GLB (> 16 MiB) and oversized texture (> 8 MiB) blobs", () => {
    const oversizedGlb = new Uint8Array(MAX_GLB_UPLOAD_BYTES + 1);
    oversizedGlb.set([0x67, 0x6c, 0x54, 0x46], 0);
    const glbRes = validateLibraryBlobUpload(oversizedGlb, "model/gltf-binary");
    expect(glbRes.ok).toBe(false);
    if (!glbRes.ok) {
      expect(glbRes.error).toContain("exceeds maximum size");
    }

    const oversizedPng = new Uint8Array(MAX_TEXTURE_UPLOAD_BYTES + 1);
    oversizedPng.set([0x89, 0x50, 0x4e, 0x47], 0);
    const pngRes = validateLibraryBlobUpload(oversizedPng, "image/png");
    expect(pngRes.ok).toBe(false);
    if (!pngRes.ok) {
      expect(pngRes.error).toContain("exceeds maximum size");
    }
  });
});

describe("createLibraryAssetStore", () => {
  test("stores content-addressed SHA-256 GLB blobs and deduplicates identical uploads", async () => {
    const objectStore = memoryObjectStore();
    const repo = createInMemoryLibraryAssetRepository();
    const library = createLibraryAssetStore({ store: objectStore, repo });

    const glb = makeGlbBytes("oak-chair-lod0");
    const expectedHash = sha256Hex(glb);

    const first = await library.uploadBlob({
      bytes: glb,
      contentType: "model/gltf-binary",
      filename: "oak-chair.glb",
      uploadedBy: "user-alice",
    });
    expect(first.deduplicated).toBe(false);
    expect(first.blob.sha256).toBe(expectedHash);
    expect(first.blob.storageKey).toBe(`library/blobs/${expectedHash}.glb`);
    expect(first.blob.contentType).toBe("model/gltf-binary");
    expect(first.blob.sizeBytes).toBe(glb.byteLength);
    expect(first.url).toBe(`/api/library/blobs/${expectedHash}.glb`);
    expect(objectStore.size).toBe(1);

    // Re-uploading the exact same bytes deduplicates without creating another stored object.
    const second = await library.uploadBlob({
      bytes: new Uint8Array(glb),
      contentType: "model/gltf-binary",
      filename: "oak-chair-copy.glb",
      uploadedBy: "user-bob",
    });
    expect(second.deduplicated).toBe(true);
    expect(second.blob.sha256).toBe(expectedHash);
    expect(second.blob.uploadedBy).toBe("user-alice");
    expect(objectStore.size).toBe(1);

    // Reads succeed by raw SHA-256, filename key, and full storage key.
    for (const lookup of [expectedHash, `${expectedHash}.glb`, `library/blobs/${expectedHash}.glb`]) {
      const read = await library.readBlob(lookup);
      expect(read).not.toBeNull();
      expect(read?.contentType).toBe("model/gltf-binary");
      expect(read?.sha256).toBe(expectedHash);
      expect(read?.bytes).toEqual(glb);
    }
    expect(await library.readBlob("../secret.glb")).toBeNull();
    expect(await library.readBlob("0".repeat(64))).toBeNull();
  });

  test("rejects invalid GLB uploads with LibraryValidationError", async () => {
    const library = createLibraryAssetStore({
      store: memoryObjectStore(),
      repo: createInMemoryLibraryAssetRepository(),
    });

    await expect(
      library.uploadBlob({
        bytes: new TextEncoder().encode("<html>nope</html>"),
        contentType: "model/gltf-binary",
      }),
    ).rejects.toThrow(LibraryValidationError);
  });

  test("saves, lists, and filters visual assets and custom PBR materials across personal, firm, and community scopes", async () => {
    const objectStore = memoryObjectStore();
    const repo = createInMemoryLibraryAssetRepository();
    const library = createLibraryAssetStore({ store: objectStore, repo });

    const glbUpload = await library.uploadBlob({
      bytes: makeGlbBytes("lounge-chair"),
      contentType: "model/gltf-binary",
      uploadedBy: "user-1",
    });
    const pngUpload = await library.uploadBlob({
      bytes: makePngBytes(32),
      contentType: "image/png",
      uploadedBy: "user-1",
    });

    const personalAsset = await library.saveVisualAsset({
      id: "asset-personal-chair",
      scope: "personal",
      ownerUserId: "user-1",
      name: "Studio Lounge Chair",
      domain: "architecture",
      category: "furniture",
      tags: ["seating", "interior"],
      blobSha256: glbUpload.blob.sha256,
      author: "Alice",
      metadata: {
        catalogKind: "item",
        boundsMm: { widthMm: 760, depthMm: 820, heightMm: 790 },
        previewColor: "#8b5a2b",
      },
    });
    expect(personalAsset.uri).toBe(glbUpload.url);
    expect(visualAssetRowProblems([toVisualAssetDef(personalAsset)])).toEqual([]);

    await library.saveVisualAsset({
      id: "asset-firm-rtu",
      scope: "firm",
      ownerUserId: "user-2",
      teamId: "team-acme",
      name: "Acme Packaged RTU 10T",
      domain: "mechanical",
      category: "hvac",
      tags: ["rooftop", "hvac"],
      uri: "https://cdn.example.com/assets/rtu-10t.glb",
      author: "Acme Engineering",
    });

    await library.saveVisualAsset({
      id: "asset-community-oak",
      scope: "community",
      name: "White Oak Tree",
      domain: "site",
      category: "trees",
      tags: ["vegetation", "exterior"],
      uri: "https://cdn.example.com/assets/white-oak.glb",
      license: "CC0-1.0",
      author: "OpenAEC",
    });

    expect((await library.listVisualAssets({ scope: "personal", ownerUserId: "user-1" })).map((a) => a.id)).toEqual([
      "asset-personal-chair",
    ]);
    expect((await library.listVisualAssets({ scope: "firm", teamId: "team-acme" })).map((a) => a.id)).toEqual([
      "asset-firm-rtu",
    ]);
    expect((await library.listVisualAssets({ scope: "community" })).map((a) => a.id)).toEqual(["asset-community-oak"]);
    expect((await library.listVisualAssets({ domain: "mechanical", tag: "HVAC" })).map((a) => a.id)).toEqual([
      "asset-firm-rtu",
    ]);
    expect((await library.listVisualAssets({ query: "oak" })).map((a) => a.id)).toEqual(["asset-community-oak"]);

    // Viewer scoping: user-1 in team-acme sees personal(user-1) + firm(team-acme) + community.
    const visibleToUser1 = (
      await library.listVisualAssets({ viewer: { userId: "user-1", teamId: "team-acme" } })
    ).map((a) => a.id);
    expect(visibleToUser1.sort()).toEqual(["asset-community-oak", "asset-firm-rtu", "asset-personal-chair"]);

    // Different user in another team sees only community.
    const visibleToOutsider = (
      await library.listVisualAssets({ viewer: { userId: "user-99", teamId: "team-other" } })
    ).map((a) => a.id);
    expect(visibleToOutsider).toEqual(["asset-community-oak"]);

    // Custom PBR materials across all 3 scopes.
    const personalMat = await library.saveMaterial({
      id: "mat-personal-walnut",
      scope: "personal",
      ownerUserId: "user-1",
      name: "Oiled American Walnut",
      category: "wood",
      baseColor: "#5c3a21",
      pattern: "wood",
      roughness: 0.42,
      metalness: 0.0,
      tags: ["interior", "millwork"],
      metadata: {
        clearcoat: 0.35,
        textures: { albedo: pngUpload.url, tileWidthMm: 600, tileHeightMm: 1200 },
      },
    });
    expect(materialRowProblems([toMaterialDef(personalMat)])).toEqual([]);

    await library.saveMaterial({
      id: "mat-firm-terrazzo",
      scope: "firm",
      ownerUserId: "user-2",
      teamId: "team-acme",
      name: "Acme Lobby Terrazzo",
      category: "flooring",
      baseColor: "#d6d1c4",
      pattern: "stone",
      roughness: 0.25,
      metalness: 0.05,
      tags: ["lobby", "stone"],
    });

    await library.saveMaterial({
      id: "mat-community-brick",
      scope: "community",
      name: "Running Bond Red Brick",
      category: "masonry",
      baseColor: "#8f3d2e",
      pattern: "brick",
      roughness: 0.85,
      metalness: 0.0,
      tags: ["exterior", "masonry"],
      license: "CC0-1.0",
    });

    expect((await library.listMaterials({ scope: "personal", ownerUserId: "user-1" })).map((m) => m.id)).toEqual([
      "mat-personal-walnut",
    ]);
    expect((await library.listMaterials({ scope: "firm", teamId: "team-acme" })).map((m) => m.id)).toEqual([
      "mat-firm-terrazzo",
    ]);
    expect((await library.listMaterials({ pattern: "brick" })).map((m) => m.id)).toEqual(["mat-community-brick"]);
    expect((await library.listMaterials({ viewer: { userId: "user-99", teamId: "team-other" } })).map((m) => m.id)).toEqual([
      "mat-community-brick",
    ]);

    // Invalid hex color fails validation.
    await expect(
      library.saveMaterial({
        name: "Broken Color",
        baseColor: "not-a-hex",
        pattern: "solid",
      }),
    ).rejects.toThrow(LibraryValidationError);
  });

  test("increments download counts and persists across JSON-file repository restarts", async () => {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), "mutinybim-library-test-"));
    const repoFile = path.join(tmpDir, "library-catalog.json");
    const objectStore = memoryObjectStore();

    try {
      const storeA = createLibraryAssetStore({
        store: objectStore,
        repo: createJsonFileLibraryAssetRepository(repoFile),
      });

      const uploaded = await storeA.uploadBlob({
        bytes: makeGlbBytes("persisted-bench"),
        contentType: "model/gltf-binary",
        uploadedBy: "user-1",
      });

      await storeA.saveVisualAsset({
        id: "asset-bench",
        scope: "community",
        name: "Park Bench",
        domain: "site",
        category: "furniture",
        tags: ["bench", "park"],
        blobSha256: uploaded.blob.sha256,
        author: "Community",
      });

      await storeA.saveMaterial({
        id: "mat-brass",
        scope: "firm",
        teamId: "team-1",
        name: "Brushed Brass",
        category: "metal",
        baseColor: "#b8964b",
        pattern: "metal",
        roughness: 0.32,
        metalness: 0.92,
        tags: ["hardware"],
      });

      expect(await storeA.recordVisualAssetDownload("asset-bench")).toBe(1);
      expect(await storeA.recordVisualAssetDownload("asset-bench")).toBe(2);
      expect(await storeA.recordVisualAssetDownload("missing-asset")).toBeNull();
      expect(await storeA.recordMaterialDownload("mat-brass")).toBe(1);
      expect(await storeA.recordMaterialDownload("missing-mat")).toBeNull();

      // Simulate server restart: fresh repository reading the same JSON file.
      const storeB = createLibraryAssetStore({
        store: objectStore,
        repo: createJsonFileLibraryAssetRepository(repoFile),
      });

      const assets = await storeB.listVisualAssets();
      expect(assets).toHaveLength(1);
      expect(assets[0]?.id).toBe("asset-bench");
      expect(assets[0]?.downloadCount).toBe(2);

      const materials = await storeB.listMaterials();
      expect(materials).toHaveLength(1);
      expect(materials[0]?.id).toBe("mat-brass");
      expect(materials[0]?.downloadCount).toBe(1);

      // Re-uploading the same blob after restart still deduplicates via persisted blob metadata.
      const reupload = await storeB.uploadBlob({
        bytes: makeGlbBytes("persisted-bench"),
        contentType: "model/gltf-binary",
      });
      expect(reupload.deduplicated).toBe(true);
      expect(reupload.blob.sha256).toBe(uploaded.blob.sha256);
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });

  test("handleNodeRequest serves blobs, assets, materials, downloads, and leaves unrelated routes unhandled", async () => {
    const library = createLibraryAssetStore({
      store: memoryObjectStore(),
      repo: createInMemoryLibraryAssetRepository(),
    });

    const server: Server = createServer(async (req, res) => {
      const handled = await library.handleNodeRequest(req, res, {
        actorUserId: "user-http",
        actorTeamId: "team-http",
        authorizeWrite: async (incoming) => {
          if (incoming.headers["x-deny-write"] === "1") {
            return { ok: false, status: 403, error: "Forbidden." };
          }
          return { ok: true };
        },
      });
      if (!handled) {
        res.writeHead(404, { "content-type": "application/json" });
        res.end(JSON.stringify({ fallback: true }));
      }
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const { port } = server.address() as AddressInfo;
    const base = `http://127.0.0.1:${port}`;

    try {
      // Unrelated path passes through cleanly (handleNodeRequest returns false).
      const unrelated = await fetch(`${base}/healthz`);
      expect(unrelated.status).toBe(404);
      expect(await unrelated.json()).toEqual({ fallback: true });

      // Upload GLB blob.
      const glb = makeGlbBytes("http-pendant-light");
      const uploadRes = await fetch(`${base}/api/library/blobs`, {
        method: "POST",
        headers: { "content-type": "model/gltf-binary", "x-filename": "pendant.glb" },
        body: Buffer.from(glb),
      });
      expect(uploadRes.status).toBe(201);
      const uploaded = (await uploadRes.json()) as {
        blob: { sha256: string; storageKey: string };
        url: string;
        deduplicated: boolean;
      };
      expect(uploaded.deduplicated).toBe(false);

      // Fetch stored blob back.
      const blobRes = await fetch(`${base}${uploaded.url}`);
      expect(blobRes.status).toBe(200);
      expect(blobRes.headers.get("content-type")).toBe("model/gltf-binary");
      expect(blobRes.headers.get("cache-control")).toContain("immutable");
      expect(new Uint8Array(await blobRes.arrayBuffer())).toEqual(glb);

      // Auth denial respected on writes.
      const denied = await fetch(`${base}/api/library/assets`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-deny-write": "1" },
        body: JSON.stringify({ name: "Denied", uri: uploaded.url }),
      });
      expect(denied.status).toBe(403);

      // Save + list + increment download for a visual asset.
      const saveAssetRes = await fetch(`${base}/api/library/assets`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          scope: "personal",
          name: "Glass Pendant Light",
          domain: "electrical",
          category: "lighting",
          tags: ["pendant", "led"],
          blobSha256: uploaded.blob.sha256,
        }),
      });
      expect(saveAssetRes.status).toBe(201);
      const { asset } = (await saveAssetRes.json()) as { asset: StoredLibraryVisualAsset };
      expect(asset.ownerUserId).toBe("user-http");
      expect(asset.uri).toBe(uploaded.url);

      const dlAssetRes = await fetch(`${base}/api/library/assets/${asset.id}/download`, {
        method: "POST",
      });
      expect(dlAssetRes.status).toBe(200);
      expect(await dlAssetRes.json()).toEqual({ id: asset.id, downloadCount: 1 });

      const listAssetsRes = await fetch(`${base}/api/library/assets?domain=electrical`);
      expect(listAssetsRes.status).toBe(200);
      const listedAssets = (await listAssetsRes.json()) as { assets: StoredLibraryVisualAsset[] };
      expect(listedAssets.assets).toHaveLength(1);
      expect(listedAssets.assets[0]?.downloadCount).toBe(1);

      // Save + list + increment download for a custom PBR material.
      const saveMatRes = await fetch(`${base}/api/library/materials`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          scope: "firm",
          name: "Board-Formed Concrete",
          category: "concrete",
          baseColor: "#a8a59e",
          pattern: "concrete",
          roughness: 0.78,
          metalness: 0.0,
          tags: ["architectural"],
        }),
      });
      expect(saveMatRes.status).toBe(201);
      const { material } = (await saveMatRes.json()) as { material: StoredLibraryMaterial };
      expect(material.teamId).toBe("team-http");

      const dlMatRes = await fetch(`${base}/api/library/materials/${material.id}/download`, {
        method: "POST",
      });
      expect(dlMatRes.status).toBe(200);
      expect(await dlMatRes.json()).toEqual({ id: material.id, downloadCount: 1 });

      const listMatRes = await fetch(`${base}/api/library/materials?pattern=concrete`);
      expect(listMatRes.status).toBe(200);
      const listedMats = (await listMatRes.json()) as { materials: StoredLibraryMaterial[] };
      expect(listedMats.materials).toHaveLength(1);
      expect(listedMats.materials[0]?.downloadCount).toBe(1);
    } finally {
      await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    }
  });
});

test("HTTP authorization is mandatory, and a firm grant is checked on every request", async () => {
  const library = createLibraryAssetStore({ store: memoryObjectStore(), repo: createInMemoryLibraryAssetRepository() });
  let team: string | null = "firm-a";
  let configured = false;
  const server = createServer(async (req, res) => {
    const context = { actorUserId: "member", actorTeamId: team };
    const opts = configured ? { ...context, authorizeWrite: async () => ({ ok: true as const }) } : context;
    // Simulate a JavaScript host or a stale caller omitting the required policy.
    await library.handleNodeRequest(req, res, opts as Parameters<typeof library.handleNodeRequest>[2]);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/library/`;
  const post = (route: string, body: object) => fetch(base + route, { method: "POST", body: JSON.stringify(body) });
  const row = { name: "Stone", color: "#123456", scope: "firm" };
  try {
    for (const route of ["assets", "materials", "blobs", "assets/a/download", "materials/m/download"]) {
      expect((await post(route, {})).status).toBe(403);
    }
    configured = true;
    expect((await post("materials", { ...row, teamId: "firm-b" })).status).toBe(403);
    const created = await post("materials", row);
    expect(created.status).toBe(201);
    const { material } = await created.json() as { material: StoredLibraryMaterial };
    expect(material.teamId).toBe("firm-a");
    expect(await (await fetch(base + "materials")).json()).toEqual({ materials: [material] });
    team = "firm-b";
    expect((await post("materials", { ...row, id: material.id })).status).toBe(404);
    team = null;
    expect((await post("materials", { ...row, teamId: "firm-a" })).status).toBe(403);
    expect((await post("materials", { ...row, id: material.id })).status).toBe(403);
    expect((await post("materials/" + material.id + "/download", {})).status).toBe(404);
    expect(await (await fetch(base + "materials?teamId=firm-a")).json()).toEqual({ materials: [] });
    expect(await library.listMaterials()).toEqual([material]);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("a stale save cannot replace a newer entry or claim an occupied ID", async () => {
  const repo = createInMemoryLibraryAssetRepository();
  const library = createLibraryAssetStore({ store: memoryObjectStore(), repo });
  const first = await library.saveMaterial({ name: "Stone", ownerUserId: "owner", color: "#123456" });
  await expect(repo.saveMaterial({ ...first, ownerUserId: "other" }, null)).rejects.toMatchObject({ statusCode: 409 });
  await expect(library.saveMaterial({ ...first, ownerUserId: "other" })).rejects.toMatchObject({ statusCode: 403 });
  await expect(library.saveMaterial({ ...first, scope: "community" })).rejects.toMatchObject({ statusCode: 403 });
  await library.recordMaterialDownload(first.id);
  await expect(repo.saveMaterial(first, first)).rejects.toMatchObject({ statusCode: 409 });
  expect(await repo.getMaterial(first.id)).toMatchObject({ ownerUserId: "owner", downloadCount: 1 });
});

test("blob admission enforces account and global quotas before storage, including concurrent saves and restart", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "library-limits-"));
  const store = memoryObjectStore();
  const open = () => createLibraryAssetStore({
    store, repo: createJsonFileLibraryAssetRepository(path.join(dir, "index.json")),
    blobLimits: { account: 65536, total: 131072 },
  });
  const input = (uploadedBy: string, data: string) => ({
    uploadedBy, bytes: makeGlbBytes(data), contentType: "model/gltf-binary",
  });
  try {
    const first = open();
    const small = input("owner", "one");
    const next = input("owner", "two");
    const outcomes = await Promise.allSettled([first.uploadBlob(small), first.uploadBlob(next)]);
    expect(outcomes[0]?.status).toBe("fulfilled");
    expect(outcomes[1]).toMatchObject({ status: "rejected", reason: { statusCode: 413 } });
    expect(store.size).toBe(1);
    const second = open();
    await expect(second.uploadBlob(next)).rejects.toMatchObject({ statusCode: 413 });
    expect((await second.uploadBlob(small)).deduplicated).toBe(true);
    await second.uploadBlob(input("other", "two"));
    await expect(second.uploadBlob(input("third", "three"))).rejects.toMatchObject({ statusCode: 507 });
    const full = createLibraryAssetStore({ store, repo: createInMemoryLibraryAssetRepository(), hasSpace: async () => false });
    await expect(full.uploadBlob(input("owner", "three"))).rejects.toMatchObject({ statusCode: 507 });
    expect(store.size).toBe(2);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
