// SPDX-License-Identifier: Apache-2.0
/**
 * Small disk store for linked IFC models on default storage (under
 * `MUTINYBIM_WEB_DATA/linked-ifc`, beside `models/`). Keeps each model's
 * uploaded IFC files, derived Fragments and reference metadata in its own
 * folder without requiring Supabase or the full Files upload service.
 *
 * The 150 MiB IFC file limit is enforced here independently of the 128 MiB
 * per-account disk library cap. Every path component is checked against strict
 * ID patterns and resolved inside `rootDir` before touching the filesystem.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, open, readdir, readFile, rename, rm, stat } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import type { ObjectRange, StoredObject } from "@permitzip/bim-object-store";
import { ifcReference } from "@permitzip/bim-script/model-files";
import { createIfcReferences, MAX_IFC_BYTES, type IfcReferenceRow, type IfcUploadStore } from "./ifc-references";
import { keyedQueue } from "./keyed-queue";
import { managedUploadTarget } from "./upload-target";
import { canReadUpload, uploadAudience, type Upload, type UploadAudience } from "./uploads";

const MODEL_ID_RE = /^[a-z0-9-]{1,64}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DISK_BACKEND_ID = "disk-ifc";
const MAX_REFERENCES_PER_MODEL = 50;
const PENDING_TTL_MS = 15 * 60_000;
const STALE_PENDING_DISK_MS = 60 * 60_000;
const AUTH_CHECK_EVERY_BYTES = 6 * 1024 ** 2;

const storedRefRow = z.object({ revision: z.int().positive(), data: ifcReference });
const refManifestSchema = z.object({ version: z.literal(1), references: z.array(storedRefRow) });

const storedSourceRow = z.object({
  id: z.uuid(),
  name: z.string().min(1).max(200),
  size_bytes: z.number().int().positive().max(MAX_IFC_BYTES),
  committed: z.literal(true),
  audience: uploadAudience.default("all"),
});
const sourceManifestSchema = z.object({ version: z.literal(1), sources: z.array(storedSourceRow) });

interface PendingUpload {
  readonly id: string;
  readonly model_id: string;
  readonly user_id: string;
  readonly audience: UploadAudience;
  readonly name: string;
  readonly size_bytes: number;
  readonly expiresAt: number;
  uploaded: boolean;
  cancelled: boolean;
  committed: boolean;
}

function isErrno(err: unknown, code: string): boolean {
  return typeof err === "object" && err !== null && "code" in err && (err as { code?: unknown }).code === code;
}

async function writeJsonAtomic(target: string, value: unknown): Promise<void> {
  await mkdir(path.dirname(target), { recursive: true });
  const temp = `${target}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  const handle = await open(temp, "wx", 0o600);
  let installed = false;
  try {
    try {
      await handle.writeFile(JSON.stringify(value, null, 2), "utf8");
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temp, target);
    installed = true;
  } finally {
    if (!installed) await rm(temp, { force: true }).catch(() => {});
  }
}

async function streamToFile(
  target: string,
  expectedSize: number,
  body: AsyncIterable<Uint8Array>,
  allowed: () => Promise<boolean>,
): Promise<boolean> {
  await mkdir(path.dirname(target), { recursive: true });
  const handle = await open(target, "wx", 0o600);
  let written = 0;
  let sinceCheck = 0;
  let ok = false;
  try {
    try {
      for await (const chunk of body) {
        if (!chunk.byteLength) continue;
        written += chunk.byteLength;
        if (written > expectedSize) return false;
        await handle.writeFile(chunk);
        sinceCheck += chunk.byteLength;
        if (sinceCheck >= AUTH_CHECK_EVERY_BYTES) {
          sinceCheck = 0;
          if (!await allowed()) return false;
        }
      }
      if (written !== expectedSize || !await allowed()) return false;
      await handle.sync();
      ok = true;
      return true;
    } finally {
      await handle.close();
    }
  } finally {
    if (!ok) await rm(target, { force: true }).catch(() => {});
  }
}

async function openDiskObject(filePath: string, key: string, expectedSize: number, range?: ObjectRange): Promise<StoredObject | null> {
  let info;
  try {
    info = await stat(filePath);
  } catch (err) {
    if (isErrno(err, "ENOENT")) return null;
    throw err;
  }
  if (!info.isFile() || info.size !== expectedSize) return null;
  const start = range?.start ?? 0;
  const end = range?.end ?? expectedSize - 1;
  if (start < 0 || end >= expectedSize || start > end) return null;
  const stream = createReadStream(filePath, { start, end });
  const iterator = stream[Symbol.asyncIterator]();
  return {
    info: { key, sizeBytes: end - start + 1, modifiedAt: info.mtime.toISOString() },
    body: new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          const next = await iterator.next();
          if (next.done) controller.close();
          else controller.enqueue(next.value instanceof Uint8Array ? next.value : Buffer.from(next.value));
        } catch (err) {
          controller.error(err);
        }
      },
      async cancel() {
        stream.destroy();
        await iterator.return?.().catch(() => {});
      },
    }),
  };
}

export interface DiskIfcOptions {
  /** Whether this many more bytes may be written without filling the host disk. */
  readonly hasSpace?: (bytes: number) => Promise<boolean>;
}

/**
 * Linked IFC references backed by `<rootDir>/<modelId>/` on disk, sharing the
 * same conversion, linked-plan, linked-geometry and proposal contract as
 * managed storage.
 */
export function diskIfcReferences(rootDir: string, options: DiskIfcOptions = {}) {
  const root = path.resolve(rootDir);
  const inOrder = keyedQueue();
  const pending = new Map<string, PendingUpload>();
  // Source uploads and generated fragments share one disk across models. Count
  // the new bytes before awaiting free space, just as storedContent does.
  let writingFragments = 0;
  function reservedBytes(): number {
    let bytes = writingFragments;
    for (const entry of pending.values()) bytes += entry.size_bytes;
    return bytes;
  }
  /** Populated when listing a model's references or storing a fragment so `fragmentReader` resolves per-model folders. */
  const versionModel = new Map<string, string>();
  let lastDiskReap = 0;

  function inside(model: string, ...segments: readonly string[]): string | null {
    if (!MODEL_ID_RE.test(model)) return null;
    const resolved = path.resolve(root, model, ...segments);
    const modelPrefix = path.resolve(root, model) + path.sep;
    if (!resolved.startsWith(modelPrefix) && resolved !== path.resolve(root, model)) return null;
    return resolved;
  }

  function modelDir(model: string): string {
    const dir = inside(model);
    if (!dir) throw new Error("Invalid model identifier.");
    return dir;
  }

  function sourceFile(model: string, id: string): string | null {
    return UUID_RE.test(id) ? inside(model, "sources", `${id}.ifc`) : null;
  }

  function pendingFile(model: string, id: string): string | null {
    return UUID_RE.test(id) ? inside(model, "pending", `${id}.part`) : null;
  }

  function fragmentFile(model: string, id: string): string | null {
    return UUID_RE.test(id) ? inside(model, "fragments", `${id}.frag`) : null;
  }

  function refsManifestPath(model: string): string {
    const p = inside(model, "references.json");
    if (!p) throw new Error("Invalid model identifier.");
    return p;
  }

  function sourcesManifestPath(model: string): string {
    const p = inside(model, "sources.json");
    if (!p) throw new Error("Invalid model identifier.");
    return p;
  }

  async function readRefs(model: string): Promise<IfcReferenceRow[]> {
    if (!MODEL_ID_RE.test(model)) return [];
    let raw: string;
    try {
      raw = await readFile(refsManifestPath(model), "utf8");
    } catch (err) {
      if (isErrno(err, "ENOENT")) return [];
      throw err;
    }
    const parsed = refManifestSchema.parse(JSON.parse(raw));
    for (const r of parsed.references) {
      for (const v of r.data.versions) versionModel.set(v.id, model);
    }
    return parsed.references;
  }

  async function readSources(model: string): Promise<z.infer<typeof storedSourceRow>[]> {
    if (!MODEL_ID_RE.test(model)) return [];
    let raw: string;
    try {
      raw = await readFile(sourcesManifestPath(model), "utf8");
    } catch (err) {
      if (isErrno(err, "ENOENT")) return [];
      throw err;
    }
    return sourceManifestSchema.parse(JSON.parse(raw)).sources;
  }

  function asUpload(model: string, row: z.infer<typeof storedSourceRow>): Upload {
    return {
      id: row.id,
      model_id: model,
      size_bytes: row.size_bytes,
      name: row.name,
      audience: row.audience,
      category: "ifc",
      storage_backend_id: DISK_BACKEND_ID,
      committed: true,
    };
  }

  async function pruneExpiredPending(): Promise<void> {
    const now = Date.now();
    for (const [id, entry] of pending) {
      if (entry.expiresAt > now && !entry.cancelled) continue;
      pending.delete(id);
      const part = pendingFile(entry.model_id, id);
      if (part) await rm(part, { force: true }).catch(() => {});
    }
  }

  async function reap(): Promise<void> {
    await pruneExpiredPending();
    let models: string[];
    try {
      models = await readdir(root);
    } catch (err) {
      if (isErrno(err, "ENOENT")) return;
      throw err;
    }
    const cutoff = Date.now() - STALE_PENDING_DISK_MS;
    for (const model of models) {
      const dir = inside(model, "pending");
      if (!dir) continue;
      let entries: string[];
      try {
        entries = await readdir(dir);
      } catch {
        continue;
      }
      for (const name of entries) {
        const id = name.endsWith(".part") ? name.slice(0, -5) : "";
        if (!UUID_RE.test(id) || pending.has(id)) continue;
        const file = inside(model, "pending", name);
        if (!file) continue;
        const info = await stat(file).catch(() => null);
        if (info && info.mtimeMs <= cutoff) await rm(file, { force: true }).catch(() => {});
      }
    }
  }

  const ifcUploads: IfcUploadStore = {
    async start(user, model, input) {
      if (!MODEL_ID_RE.test(model) || input.category !== "ifc" || !Number.isSafeInteger(input.size) || input.size <= 0 || input.size > MAX_IFC_BYTES) return null;
      await pruneExpiredPending();
      if (Date.now() - lastDiskReap > 10 * 60_000) {
        lastDiskReap = Date.now();
        void reap().catch(() => {});
      }
      const id = randomUUID();
      pending.set(id, {
        id,
        model_id: model,
        user_id: user,
        name: input.name,
        audience: input.audience ?? "all",
        size_bytes: input.size,
        expiresAt: Date.now() + PENDING_TTL_MS,
        uploaded: false,
        cancelled: false,
        committed: false,
      });
      let accepted = false;
      try {
        if (options.hasSpace && !await options.hasSpace(reservedBytes())) return "full";
        if (!pending.has(id)) return null;
        accepted = true;
        return managedUploadTarget(model, id);
      } finally {
        if (!accepted) pending.delete(id);
      }
    },

    async receive(user, model, id, size, body, authorized) {
      const entry = pending.get(id);
      if (!entry || entry.model_id !== model || entry.user_id !== user || entry.cancelled || entry.committed || entry.expiresAt <= Date.now()) return false;
      if (!Number.isSafeInteger(size) || size !== entry.size_bytes) return false;
      const part = pendingFile(model, id);
      if (!part) return false;
      const stillValid = async () => {
        const current = pending.get(id);
        return !!current && !current.cancelled && !current.committed && current.expiresAt > Date.now() && await authorized();
      };
      if (!await stillValid()) return false;
      let ok = false;
      try {
        ok = await streamToFile(part, entry.size_bytes, body, stillValid);
      } catch {
        return false;
      }
      if (!ok) return false;
      entry.uploaded = true;
      return true;
    },

    async find(model, id, access, uploader) {
      if (uploader && access === "view") return null;
      if (!MODEL_ID_RE.test(model) || !UUID_RE.test(id)) return null;
      if (uploader) {
        const entry = pending.get(id);
        if (entry && entry.model_id === model && entry.user_id === uploader && !entry.cancelled && entry.expiresAt > Date.now()) {
          return {
            id: entry.id,
            model_id: entry.model_id,
            size_bytes: entry.size_bytes,
            name: entry.name,
            audience: entry.audience,
            category: "ifc",
            storage_backend_id: DISK_BACKEND_ID,
            committed: entry.committed,
          };
        }
        return null;
      }
      const found = (await readSources(model)).find(s => s.id === id);
      return found && canReadUpload(found.audience, access) ? asUpload(model, found) : null;
    },

    async finish(user, item, authorized) {
      const entry = pending.get(item.id);
      if (!entry || entry.model_id !== item.model_id || entry.user_id !== user || entry.cancelled || entry.committed || !entry.uploaded || entry.expiresAt <= Date.now()) return "refused";
      const part = pendingFile(item.model_id, item.id);
      const dest = sourceFile(item.model_id, item.id);
      if (!part || !dest) return "refused";
      return inOrder<"ok" | "refused">(item.model_id, async () => {
        if (entry.cancelled || entry.committed || entry.expiresAt <= Date.now() || !await authorized()) return "refused";
        const info = await stat(part).catch(() => null);
        if (!info?.isFile() || info.size !== entry.size_bytes) return "refused";
        await mkdir(path.dirname(dest), { recursive: true });
        await rename(part, dest);
        try {
          const sources = await readSources(item.model_id);
          if (!sources.some(s => s.id === entry.id)) {
            sources.push({ id: entry.id, name: entry.name, size_bytes: entry.size_bytes, audience: entry.audience, committed: true });
            await writeJsonAtomic(sourcesManifestPath(item.model_id), { version: 1, sources });
          }
          entry.committed = true;
          pending.delete(entry.id);
          return "ok";
        } catch (err) {
          await rm(dest, { force: true }).catch(() => {});
          throw err;
        }
      });
    },

    async setAudience(_user, model, id, change, authorized) {
      if (!MODEL_ID_RE.test(model) || !UUID_RE.test(id)) return "missing";
      return inOrder<"updated" | "missing" | "denied" | "confirm">(model, async () => {
        const sources = await readSources(model);
        const row = sources.find(item => item.id === id);
        if (!await authorized()) return "denied";
        if (!row) return "missing";
        if (row.audience === "editors" && change.audience === "all" && change.confirm !== true) return "confirm";
        row.audience = change.audience;
        await writeJsonAtomic(sourcesManifestPath(model), { version: 1, sources });
        return "updated";
      });
    },

    async cancel(user, model, id) {
      const entry = pending.get(id);
      if (!entry || entry.model_id !== model || entry.user_id !== user || entry.committed) return;
      entry.cancelled = true;
      pending.delete(id);
      const part = pendingFile(model, id);
      if (part) await rm(part, { force: true }).catch(() => {});
    },

    async open(item, range) {
      if (item.storage_backend_id !== DISK_BACKEND_ID) return null;
      const file = sourceFile(item.model_id, item.id);
      if (!file) return null;
      return openDiskObject(file, item.id, item.size_bytes, range);
    },
  };

  return createIfcReferences({
    sources: ifcUploads,
    ifcUploads,
    async listRows(model) {
      const rows = await readRefs(model);
      return [...rows].sort((a, b) => a.data.id.localeCompare(b.data.id));
    },
    async findRow(model, id) {
      if (!UUID_RE.test(id)) return null;
      return (await readRefs(model)).find(r => r.data.id === id) ?? null;
    },
    async registrationEmpty(model) {
      return (await readRefs(model)).length === 0;
    },
    async putFragment(model, id, size, stream, allowed) {
      const dest = fragmentFile(model, id);
      if (!dest) return false;
      const temp = `${dest}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
      writingFragments += size;
      try {
        if (options.hasSpace && !await options.hasSpace(reservedBytes())) return false;
        const written = await streamToFile(temp, size, stream, allowed);
        if (!written) return false;
        try {
          await rename(temp, dest);
          versionModel.set(id, model);
          return true;
        } catch {
          await rm(temp, { force: true }).catch(() => {});
          return false;
        }
      } finally {
        writingFragments -= size;
      }
    },
    async openFragment(id, bytes, model) {
      const resolvedModel = model ?? versionModel.get(id);
      if (!resolvedModel) return null;
      const file = fragmentFile(resolvedModel, id);
      if (!file) return null;
      return openDiskObject(file, id, bytes);
    },
    async removeFragment(model, id) {
      versionModel.delete(id);
      const file = fragmentFile(model, id);
      if (file) await rm(file, { force: true }).catch(() => {});
    },
    async saveRow({ model, id, revision, data, version, confirmSharedModel }) {
      if (!MODEL_ID_RE.test(model) || !UUID_RE.test(id)) return false;
      return inOrder(model, async () => {
        if (version) {
          const link = data?.versions.find(v => v.id === version);
          if (!link || !await ifcUploads.find(model, link.fileId, confirmSharedModel ? "edit" : "view")) return false;
        }
        const rows = await readRefs(model);
        const index = rows.findIndex(r => r.data.id === id);
        let removedVersions: readonly string[] = [];
        let removedFiles: readonly string[] = [];
        let next: IfcReferenceRow[];
        if (data === null) {
          const existing = rows[index];
          if (!existing || existing.revision !== revision) return false;
          removedVersions = existing.data.versions.map(v => v.id);
          removedFiles = existing.data.versions.map(v => v.fileId);
          next = rows.filter((_, i) => i !== index);
        } else if (revision === 0) {
          if (index >= 0 || rows.length >= MAX_REFERENCES_PER_MODEL) return false;
          next = [...rows, { revision: 1, data }];
        } else {
          const existing = rows[index];
          if (!existing || existing.revision !== revision) return false;
          next = rows.map((r, i) => i === index ? { revision: existing.revision + 1, data } : r);
        }
        await writeJsonAtomic(refsManifestPath(model), { version: 1, references: next });
        if (version) versionModel.set(version, model);
        if (removedVersions.length) {
          const stillUsedVersions = new Set(next.flatMap(r => r.data.versions.map(v => v.id)));
          const stillUsedFiles = new Set(next.flatMap(r => r.data.versions.map(v => v.fileId)));
          for (const vId of removedVersions) {
            if (stillUsedVersions.has(vId)) continue;
            versionModel.delete(vId);
            const frag = fragmentFile(model, vId);
            if (frag) await rm(frag, { force: true }).catch(() => {});
          }
          const unusedFiles = new Set(removedFiles.filter(fId => !stillUsedFiles.has(fId)));
          if (unusedFiles.size) {
            const sources = await readSources(model);
            const keptSources = sources.filter(s => !unusedFiles.has(s.id));
            if (keptSources.length !== sources.length) {
              await writeJsonAtomic(sourcesManifestPath(model), { version: 1, sources: keptSources });
            }
            for (const fId of unusedFiles) {
              const src = sourceFile(model, fId);
              if (src) await rm(src, { force: true }).catch(() => {});
            }
          }
        }
        return true;
      });
    },
    reap,
    async removeModel(model) {
      if (!MODEL_ID_RE.test(model)) return;
      for (const [id, entry] of pending) {
        if (entry.model_id === model) {
          entry.cancelled = true;
          pending.delete(id);
        }
      }
      for (const [vId, m] of versionModel) {
        if (m === model) versionModel.delete(vId);
      }
      await inOrder(model, async () => {
        await rm(modelDir(model), { recursive: true, force: true });
      });
    },
  });
}
