/**
 * Local disk-backed `/api/library/*` handler for `bim-devserver`.
 * Stores content-addressed `.glb` and PBR texture blobs (SHA-256) and custom
 * material / visual-asset definitions on disk so localhost authoring survives
 * page reloads with the same REST wire contract as `apps/mutinybim-web`.
 */
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";

const MAX_GLB_BYTES = 16 * 1024 * 1024;
const MAX_TEX_BYTES = 8 * 1024 * 1024;

interface LocalLibraryIndex {
  assets: Record<string, unknown>[];
  materials: Record<string, unknown>[];
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  res.end(payload);
}

async function readBodyBytes(req: IncomingMessage, maxBytes: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = typeof chunk === "string" ? Buffer.from(chunk) : Buffer.from(chunk as Uint8Array);
    total += buf.byteLength;
    if (total > maxBytes) {
      throw new Error(`Upload exceeds ${Math.round(maxBytes / (1024 * 1024))} MB limit.`);
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}

function isGlbHeader(buf: Buffer): boolean {
  return buf.byteLength >= 4 && buf[0] === 0x67 && buf[1] === 0x6c && buf[2] === 0x54 && buf[3] === 0x46;
}

function isImageHeader(buf: Buffer, mime: string): boolean {
  if (mime === "image/png") {
    return buf.byteLength >= 4 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
  }
  if (mime === "image/jpeg" || mime === "image/jpg") {
    return buf.byteLength >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  }
  if (mime === "image/webp") {
    return (
      buf.byteLength >= 12 &&
      buf.subarray(0, 4).toString("ascii") === "RIFF" &&
      buf.subarray(8, 12).toString("ascii") === "WEBP"
    );
  }
  return false;
}

function extForMime(mime: string): string | null {
  if (mime === "model/gltf-binary") return "glb";
  if (mime === "image/png") return "png";
  if (mime === "image/jpeg" || mime === "image/jpg") return "jpg";
  if (mime === "image/webp") return "webp";
  return null;
}

function mimeForExt(ext: string): string {
  switch (ext.toLowerCase()) {
    case ".glb":
      return "model/gltf-binary";
    case ".png":
      return "image/png";
    case ".jpg":
    case ".jpeg":
      return "image/jpeg";
    case ".webp":
      return "image/webp";
    default:
      return "application/octet-stream";
  }
}

export function createLocalLibraryHandler(rootDir: string) {
  const blobsDir = path.join(rootDir, "blobs");
  const indexPath = path.join(rootDir, "index.json");

  async function loadIndex(): Promise<LocalLibraryIndex> {
    try {
      const raw = await readFile(indexPath, "utf8");
      const parsed = JSON.parse(raw) as Partial<LocalLibraryIndex>;
      return {
        assets: Array.isArray(parsed.assets) ? parsed.assets : [],
        materials: Array.isArray(parsed.materials) ? parsed.materials : [],
      };
    } catch {
      return { assets: [], materials: [] };
    }
  }

  async function saveIndex(index: LocalLibraryIndex): Promise<void> {
    await mkdir(rootDir, { recursive: true });
    await writeFile(indexPath, JSON.stringify(index, null, 2), "utf8");
  }

  return async function handleLocalLibrary(
    req: IncomingMessage,
    res: ServerResponse,
    url: URL,
  ): Promise<boolean> {
    if (!url.pathname.startsWith("/api/library/")) return false;
    const method = req.method ?? "GET";

    if (method === "GET" && url.pathname === "/api/library/assets") {
      const idx = await loadIndex();
      sendJson(res, 200, { assets: idx.assets });
      return true;
    }

    if (method === "POST" && url.pathname === "/api/library/assets") {
      try {
        const raw = await readBodyBytes(req, 2 * 1024 * 1024);
        const body = JSON.parse(raw.toString("utf8")) as { asset?: Record<string, unknown>; scope?: string };
        const asset = body.asset ?? (body as Record<string, unknown>);
        if (!asset || typeof asset.id !== "string" || typeof asset.name !== "string") {
          sendJson(res, 400, { error: "Visual asset requires string id and name." });
          return true;
        }
        const idx = await loadIndex();
        idx.assets = [asset, ...idx.assets.filter((a) => a.id !== asset.id)];
        await saveIndex(idx);
        sendJson(res, 201, { asset, scope: body.scope ?? "personal" });
        return true;
      } catch (err) {
        sendJson(res, 400, { error: err instanceof Error ? err.message : "Invalid asset payload." });
        return true;
      }
    }

    if (method === "GET" && url.pathname === "/api/library/materials") {
      const idx = await loadIndex();
      sendJson(res, 200, { materials: idx.materials });
      return true;
    }

    if (method === "POST" && url.pathname === "/api/library/materials") {
      try {
        const raw = await readBodyBytes(req, 4 * 1024 * 1024);
        const body = JSON.parse(raw.toString("utf8")) as { material?: Record<string, unknown>; scope?: string };
        const material = body.material ?? (body as Record<string, unknown>);
        if (!material || typeof material.id !== "string" || typeof material.name !== "string") {
          sendJson(res, 400, { error: "Material requires string id and name." });
          return true;
        }
        const idx = await loadIndex();
        idx.materials = [material, ...idx.materials.filter((m) => m.id !== material.id)];
        await saveIndex(idx);
        sendJson(res, 201, { material, scope: body.scope ?? "personal" });
        return true;
      } catch (err) {
        sendJson(res, 400, { error: err instanceof Error ? err.message : "Invalid material payload." });
        return true;
      }
    }

    if (method === "POST" && url.pathname === "/api/library/blobs") {
      try {
        const rawMime = String(req.headers["content-type"] ?? "model/gltf-binary").split(";")[0]!.trim().toLowerCase();
        const ext = extForMime(rawMime);
        if (!ext) {
          sendJson(res, 415, { error: `Unsupported content type: ${rawMime}` });
          return true;
        }
        const maxBytes = ext === "glb" ? MAX_GLB_BYTES : MAX_TEX_BYTES;
        const bytes = await readBodyBytes(req, maxBytes);
        const valid = ext === "glb" ? isGlbHeader(bytes) : isImageHeader(bytes, rawMime);
        if (!valid) {
          sendJson(res, 400, { error: `Invalid ${ext.toUpperCase()} binary header.` });
          return true;
        }
        const sha256 = createHash("sha256").update(bytes).digest("hex");
        const filename = `${sha256}.${ext}`;
        await mkdir(blobsDir, { recursive: true });
        await writeFile(path.join(blobsDir, filename), bytes);
        sendJson(res, 201, {
          key: filename,
          sha256,
          byteSize: bytes.byteLength,
          contentType: rawMime === "image/jpg" ? "image/jpeg" : rawMime,
          url: `/api/library/blobs/${filename}`,
        });
        return true;
      } catch (err) {
        sendJson(res, 400, { error: err instanceof Error ? err.message : "Blob upload failed." });
        return true;
      }
    }

    if (method === "GET" && url.pathname.startsWith("/api/library/blobs/")) {
      const name = path.basename(url.pathname.slice("/api/library/blobs/".length));
      if (!/^[0-9a-f]{64}\.(glb|png|jpg|webp)$/i.test(name)) {
        sendJson(res, 404, { error: "Blob not found." });
        return true;
      }
      try {
        const bytes = await readFile(path.join(blobsDir, name));
        res.writeHead(200, {
          "content-type": mimeForExt(path.extname(name)),
          "cache-control": "public, max-age=31536000, immutable",
        });
        res.end(bytes);
        return true;
      } catch {
        sendJson(res, 404, { error: "Blob not found." });
        return true;
      }
    }

    sendJson(res, 404, { error: "Library endpoint not found." });
    return true;
  };
}
