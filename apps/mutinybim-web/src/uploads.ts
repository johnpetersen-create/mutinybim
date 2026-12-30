// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { managedUploadTarget } from "./upload-target";
import type { ObjectRange, ObjectStore } from "@permitzip/bim-object-store";
import { valueOrThrow } from "@permitzip/bim-object-store/result";
import type { ModelAccess } from "./db";
import { canReadUpload, missingFolderSchema, uploadAudience, uploadFolders, type UploadAudience } from "./upload-folders";
import type { PersonalBuckets } from "./personal-buckets";
import type { ManagedFiles } from "./managed-files";
import { RestError, type WebRest } from "./db-supabase";
import { bytesOf, eachOnce, isContentDigest, matching, type ContentFile, type ContentKept, type ModelContent } from "./model-content";
import type { StoredLibraryBlob } from "./library-asset-store";

export const MAX_UPLOAD_BYTES = 512 * 1024 ** 2;
export const MAX_IFC_BYTES = 150 * 1024 ** 2;
export const MAX_BRIEF_BYTES = 1 * 1024 ** 2;

export const categories = {
  ifc: "IFC files",
  drawing: "CAD & PDF drawings",
  brief: "Plain-text briefs",
  media: "Flythroughs & audio",
  asset: "3D assets & images",
};
const formats = {
  ifc: "ifc", dwg: "drawing", dxf: "drawing", pdf: "drawing",
  txt: "brief",
  webm: "media", mp4: "media", ogg: "media", mp3: "media",
  exr: "asset", png: "asset", jpg: "asset", jpeg: "asset", webp: "asset", glb: "asset",
} as const;
const playable = new Map([["webm", "video/webm"], ["mp4", "video/mp4"], ["ogg", "audio/ogg"], ["mp3", "audio/mpeg"]]);
const extension = (name: string) => name.split(".").at(-1)?.toLowerCase() ?? "";
export const mediaType = (name: string) => playable.get(extension(name));
export const acceptUploads = Object.keys(formats).map(ext => "." + ext).join(",");
const bytes = z.number().int().nonnegative();
const categoryNames = ["ifc", "drawing", "brief", "media", "asset"] as const;
export { canReadUpload, uploadAudience, type UploadAudience };
export const uploadAudienceChange = z.object({ audience: uploadAudience, confirm: z.boolean().optional() });
/** Plain-text briefs must be non-empty UTF-8 within the brief limit and free of NUL or binary control bytes. */
export function isValidPlainText(data: Uint8Array): boolean {
  if (data.byteLength === 0 || data.byteLength > MAX_BRIEF_BYTES) return false;
  for (const byte of data) {
    if (byte === 0x00 || (byte < 0x20 && byte !== 0x09 && byte !== 0x0a && byte !== 0x0c && byte !== 0x0d) || byte === 0x7f) {
      return false;
    }
  }
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(data);
    return true;
  } catch {
    return false;
  }
}
const usage = z.object({ quota: bytes.positive(), used: bytes, reserved: bytes, categories: z.partialRecord(z.enum(categoryNames), bytes) });
export type Usage = z.infer<typeof usage> & { destination?: string | null };
const row = z.object({
  id: z.uuid(), model_id: z.string(), size_bytes: bytes.positive(), name: z.string(),
  category: z.enum(categoryNames), storage_backend_id: z.string(), committed: z.boolean(),
  audience: uploadAudience.default("all"), folder_id: z.uuid().nullable().optional(),
});
export type Upload = z.infer<typeof row>;
export const uploadInput = z.object({
  name: z.string().trim().min(1).max(200).regex(/^[^/\\\x00-\x1f\x7f]+\.[a-z0-9]+$/i),
  size: bytes.positive().max(MAX_UPLOAD_BYTES),
  audience: uploadAudience.default("all"),
}).transform(({ name, size, audience }) => {
  const ext = extension(name);
  const category = Object.entries(formats).find(([key]) => key === ext)?.[1];
  return { name, size, category, audience };
}).refine(({ category, size }) =>
  category
  && (category !== "ifc" || size <= MAX_IFC_BYTES)
  && (category !== "brief" || size <= MAX_BRIEF_BYTES),
);

/** A malformed, multiple or unsatisfiable range gets a 416, never the whole object. */
export function byteRange(header: string, total: number): ObjectRange | null {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header);
  if (!match || (!match[1] && !match[2])) return null;
  const a = Number(match[1]), b = Number(match[2]);
  if (![a, b, total].every(Number.isSafeInteger)) return null;
  const start = match[1] ? a : Math.max(0, total - b);
  const end = match[1] && match[2] ? Math.min(b, total - 1) : total - 1;
  return start <= end ? { start, end, total } : null;
}

export type UploadBackend = {
  readonly id: string;
  readonly origin?: string;
} & ({ store: ObjectStore; managed?: never } | { managed: ManagedFiles; store?: never });
export type HostedUploads = ReturnType<typeof createUploads>;
/** What the web routes use. A host's own uploads needn't keep the files a model's records name. */
export type WebUploads = Omit<HostedUploads, "content" | "contentReady" | "savePdf" | "folders"> & Partial<Pick<HostedUploads, "savePdf" | "folders">>;
/** What `web_reserve_model_content` names every file a model's records name, so it is never taken for an upload. No upload can have it: theirs have a dot. */
const NOT_CONTENT = "neq.model-content";
/** PostgREST's answers for a function, and a column, that the database doesn't have. */
const MISSING = new Set(["PGRST202", "42703"]);

/** Locations are resolved from trusted records. A change of default affects new files only. */
export function createUploads(db: WebRest, current: UploadBackend, previous: readonly UploadBackend[] = [], personal?: PersonalBuckets) {
  const stores = new Map([current, ...previous].map(b => [b.id, b]));
  if (current.id.startsWith("personal-") || (current.store && (!current.store.signPutUrl || !current.store.getRange)) || stores.size !== previous.length + 1) {
    throw new Error("Uploads require distinct backends, direct PUT and byte ranges.");
  }
  async function backend(id: string): Promise<UploadBackend> {
    if (personal && id.startsWith("personal-")) return { id, store: await personal.store(id.slice(9)) };
    const store = stores.get(id);
    if (!store) throw new Error("The original upload backend is unavailable.");
    return store;
  }
  async function reserve(user: string, model: string | null, name: string, size: number, category: string, blob?: string, backendId = current.id, audience: UploadAudience = "all") {
    const id = randomUUID();
    const result = await db.rpc("web_reserve_upload", {
      p_id: id, p_user: user, p_model: model, p_backend: backendId,
      p_name: name, p_size: size, p_category: category, p_blob: blob ?? null,
      p_audience: audience,
    });
    return { id, result };
  }
  async function commit(user: string, id: string, backendId: string, size: number, blob?: StoredLibraryBlob) {
    return (await db.rpc("web_commit_upload", {
      p_id: id, p_user: user, p_backend: backendId, p_size: size, p_blob: blob ?? null,
    })) === true;
  }
  async function open(item: Pick<Upload, "id" | "size_bytes" | "storage_backend_id">, range?: ObjectRange) {
    const { store, managed } = await backend(item.storage_backend_id);
    if (managed) return managed.open(item.id, item.size_bytes, range);
    const read = range ? await store.getRange?.(item.id, range) : await store.get(item.id);
    const object = read && valueOrThrow(read);
    if (!object) return null;
    if (object.info.sizeBytes === (range ? range.end - range.start + 1 : item.size_bytes)) return object;
    await object.body.cancel();
    return null;
  }
  let toldOff = false;
  /** Runs `work`, or gives `off` while the database lacks what these files need. Uploads don't need it. */
  async function orOff<T, O>(off: O, work: () => Promise<T>): Promise<T | O> {
    try { return await work(); }
    catch (error) {
      if (!(error instanceof RestError && MISSING.has(error.code))) throw error;
      if (!toldOff) console.error("[mutinybim-web] imported 3D shapes can't be stored: the database is missing db/migrations/20261227000000_model_mesh_files.sql or 20261227000001_model_files_together.sql. Apply what is missing; no restart is needed. Everything else works.");
      toldOff = true;
      return off;
    }
  }
  const contentRow = async (model: string, digest: string) => {
    const found = await db.selectOne("storage_uploads", { model_id: "eq." + model, content_digest: "eq." + digest, committed: "is.true" });
    return found ? row.parse(found) : null;
  };
  async function contentBytes(item: Pick<Upload, "id" | "size_bytes" | "storage_backend_id">) {
    const object = await open(item);
    return object && new Uint8Array(await new Response(object.body).arrayBuffer());
  }
  /** Where a model's files go now: the bucket its owner connected, or else the included store. */
  async function contentBackend(model: string): Promise<string> {
    const found = personal ? await db.selectOne("models", { id: "eq." + model, select: "owner_id" }) : null;
    const bucket = found ? await personal?.active(z.object({ owner_id: z.string() }).parse(found).owner_id) : null;
    return bucket ? "personal-" + bucket.id : current.id;
  }
  type Reserved = { readonly id: string; readonly backendId: string };
  /** Takes a file's room, unless the model has it. The answer when neither can be. */
  async function reserveContent(actor: string, model: string, { digest, size }: ContentFile): Promise<Reserved | ContentKept> {
    // A second time only when the owner changed buckets just now, or what was stored is damaged and is replaced.
    for (let attempt = 0; attempt < 2; attempt++) {
      const id = randomUUID(), backendId = await contentBackend(model);
      const reserved = z.enum(["reserved", "owned", "moved", "busy", "full", "denied"]).parse(await db.rpc("web_reserve_model_content", {
        p_id: id, p_actor: actor, p_model: model, p_backend: backendId, p_digest: digest, p_size: size,
      }));
      if (reserved === "reserved") return { id, backendId };
      if (reserved === "owned") {
        const item = await contentRow(model, digest);
        if (item && await matching(await contentBytes(item), model, digest)) return "kept";
        if (item) await db.request("/rest/v1/storage_uploads?id=eq." + item.id, { method: "DELETE" });
      } else if (reserved !== "moved") return reserved;
    }
    return "busy";
  }
  /** Writes a reserved file and reads it back. */
  async function writeContent({ id, backendId }: Reserved, model: string, file: ContentFile): Promise<void> {
    const bytes = await bytesOf(file);
    const { store, managed } = await backend(backendId);
    const written = managed ? await managed.put(id, bytes.byteLength, (async function* () { yield bytes; })(), async () => true)
      : !valueOrThrow(await store.put(id, bytes, { ifAbsent: true, contentType: "application/octet-stream" })).existed;
    if (!written || !await matching(await contentBytes({ id, size_bytes: bytes.byteLength, storage_backend_id: backendId }), model, file.digest)) throw new Error("The file wasn't stored whole.");
  }
  /**
   * Gives the room back now and has the bytes cleaned up, so the next try isn't told "busy". If this fails too, it expires.
   * Only one that isn't committed: when the answer to a commit was lost, the file stays.
   */
  const releaseContent = ({ id }: Reserved, model: string) => db.request("/rest/v1/storage_uploads?" + new URLSearchParams({ id: "eq." + id, committed: "is.false" }), { method: "DELETE" })
    .catch((error: unknown) => console.error("[mutinybim-web] a file that wasn't stored still holds its room until it expires", { model, id, error }));
  /** Kept as uploads: the same stores, quota and cleanup. The model's owner is charged, once per model and digest. */
  const content: ModelContent = {
    async keep(actor, model, files) {
      const each = eachOnce(files);
      return orOff("off", async () => {
        const pending = new Map<ContentFile, Reserved>();
        try {
          for (const file of each) {
            const reserved = await reserveContent(actor, model, file);
            if (typeof reserved !== "string") pending.set(file, reserved);
            else if (reserved !== "kept") return reserved;
          }
          for (const [file, reserved] of pending) await writeContent(reserved, model, file);
          // One transaction rechecks access and every reservation before publishing or charging for any file.
          if (pending.size) {
            const batch = Array.from(pending, ([file, { id }]) => ({ id, digest: file.digest }));
            if (await db.rpc("web_commit_model_content", { p_actor: actor, p_model: model, p_files: batch }) !== true) return "denied";
            pending.clear();
          }
          return "kept";
        } finally {
          for (const reserved of pending.values()) await releaseContent(reserved, model);
        }
      });
    },
    async read(model, digest) {
      if (!isContentDigest(digest)) return null;
      return orOff(null, async () => {
        const item = await contentRow(model, digest);
        return item && matching(await contentBytes(item), model, digest);
      });
    },
    async hasRoom(owner, bytes) {
      if (await personal?.active(owner)) return true;
      const { quota, used, reserved } = usage.parse(await db.rpc("web_upload_usage", { p_user: owner }));
      return bytes <= quota - used - reserved;
    },
    // Its rows went with the model, and `reap` clears the bytes.
    async remove() {},
  };
  return {
    content,
    folders: uploadFolders(db),
    /** Whether the database can hold files a model's records name. When it can't, the log says what to do. */
    contentReady: () => orOff(false, async () => { await db.selectRows("storage_uploads", { select: "content_digest", limit: "1" }); return true; }),
    open,
    origin: current.origin,
    personal,
    async usage(user: string): Promise<Usage> {
      const [stats, bucket] = await Promise.all([db.rpc("web_upload_usage", { p_user: user }), personal?.active(user)]);
      return { ...usage.parse(stats), destination: personal ? bucket?.label ?? null : undefined };
    },
    // Undefined keeps the existing flat catalogue used by file pickers. Null is the root.
    async list(model: string, access: ModelAccess, page = 0, folderId?: string | null) {
      const scope = folderId == null ? folderId : z.uuid().parse(folderId);
      const query = {
        model_id: "eq." + model,
        committed: "is.true",
        name: NOT_CONTENT,
        ...(access === "view" ? { audience: "eq.all" } : {}),
        order: "created_at.desc,id",
        limit: "101",
        offset: String(page * 100),
      };
      let rows: readonly unknown[];
      try {
        rows = await db.selectRows("storage_uploads", scope === undefined ? query : {
          ...query, folder_id: scope === null ? "is.null" : "eq." + scope,
        });
      } catch (error) {
        if (scope === undefined || !missingFolderSchema(error)) throw error;
        if (scope !== null) return [];
        rows = await db.selectRows("storage_uploads", query);
      }
      return row.array().parse(rows).filter(item => canReadUpload(item.audience, access)
        && (scope === undefined || (item.folder_id ?? null) === scope));
    },
    async find(model: string, id: string, access: ModelAccess, uploader?: string) {
      if (uploader && access === "view") return null;
      const item = await db.selectOne("storage_uploads", {
        id: "eq." + id,
        model_id: "eq." + model,
        name: NOT_CONTENT,
        ...(uploader ? { user_id: "eq." + uploader } : { committed: "is.true" }),
        ...(access === "view" ? { audience: "eq.all" } : {}),
      });
      if (!item) return null;
      const parsed = row.parse(item);
      return canReadUpload(parsed.audience, access) ? parsed : null;
    },
    /** Publish already approved PDF bytes without ever handing the assistant a signed storage URL. */
    async savePdf(user: string, model: string, name: string, bytes: Uint8Array, authorized: () => Promise<boolean>, audience: UploadAudience = "all") {
      const input = uploadInput.parse({ name, size: bytes.byteLength, audience });
      if (!/\.pdf$/i.test(input.name) || input.category !== "drawing" || !await authorized()) return null;
      const bucket = await personal?.active(user);
      const selected = bucket ? await backend("personal-" + bucket.id) : current;
      const { id, result } = await reserve(user, model, input.name, input.size, input.category, undefined, selected.id, input.audience);
      if (result !== "reserved") return result === "full" ? "full" as const : null;
      let saved = false;
      try {
        if (!await authorized()) return null;
        const written = selected.managed
          ? await selected.managed.put(id, input.size, (async function* () { yield bytes; })(), authorized)
          : !valueOrThrow(await selected.store.put(id, bytes, { ifAbsent: true, contentType: "application/octet-stream" })).existed;
        if (!written || !await authorized()) return null;
        const read = await contentBytes({ id, size_bytes: input.size, storage_backend_id: selected.id });
        if (!read || !Buffer.from(bytes).equals(read) || !await authorized()) return null;
        saved = await commit(user, id, selected.id, input.size);
        return saved ? { id } : null;
      } finally {
        // The same cleanup as a content save. No signed PUT was issued. Never delete a committed row.
        if (!saved) await releaseContent({ id, backendId: selected.id }, model);
      }
    },
    async start(user: string, model: string, input: z.infer<typeof uploadInput>) {
      if (!input.category) return null;
      const bucket = await personal?.active(user);
      const selected = bucket ? await backend("personal-" + bucket.id) : current;
      const { id, result } = await reserve(user, model, input.name, input.size, input.category, undefined, selected.id, input.audience);
      if (result !== "reserved") return result === "full" ? "full" : null;
      if (selected.managed) return managedUploadTarget(model, id);
      if (!selected.store.signPutUrl) throw new Error("This file storage can't make upload links. Connect storage that can sign uploads.");
      const target = valueOrThrow(await selected.store.signPutUrl(id, input.size, 900));
      return { id, ...target };
    },
    async receive(user: string, model: string, id: string, size: number, body: AsyncIterable<Uint8Array>, authorized: () => Promise<boolean>) {
      const lookup = () => db.selectOne("storage_uploads", {
        id: "eq." + id, model_id: "eq." + model, user_id: "eq." + user, name: NOT_CONTENT,
        committed: "is.false", cancelled: "is.false", expires_at: "gt.now",
      });
      const pending = await lookup();
      if (!pending) return false;
      const item = row.parse(pending);
      const { managed } = await backend(item.storage_backend_id);
      if (!managed || size !== item.size_bytes) return false;
      return managed.put(id, size, body, async () => !!await lookup() && await authorized());
    },
    async finish(user: string, item: Upload, authorized: () => Promise<boolean>): Promise<"ok" | "invalid_text" | "refused"> {
      const { store, managed } = await backend(item.storage_backend_id);
      const complete = managed ? await managed.complete(item.id, item.size_bytes)
        : valueOrThrow(await store.head(item.id))?.sizeBytes === item.size_bytes;
      if (!complete || !await authorized()) return "refused";
      if (item.category === "brief") {
        const bytes = await contentBytes(item);
        if (!bytes || bytes.byteLength !== item.size_bytes || !isValidPlainText(bytes)) return "invalid_text";
        if (!await authorized()) return "refused";
      }
      return (await commit(user, item.id, item.storage_backend_id, item.size_bytes)) ? "ok" : "refused";
    },
    async setAudience(user: string, model: string, id: string, audience: UploadAudience, authorized: () => Promise<boolean>) {
      if (!await authorized()) return "denied" as const;
      const found = await db.selectOne("storage_uploads", {
        id: "eq." + id, model_id: "eq." + model, name: NOT_CONTENT, committed: "is.true",
      });
      if (!found) return "missing" as const;
      if (!await authorized()) return "denied" as const;
      return z.enum(["updated", "missing", "denied"]).parse(await db.rpc("web_set_upload_audience", {
        p_id: id, p_user: user, p_model: model, p_audience: audience,
      }));
    },
    async cancel(user: string, model: string, id: string) {
      // A cancelled browser PUT can still complete. Hold its charge until the
      // signed URL has expired and disallow publication immediately.
      await db.request("/rest/v1/storage_uploads?" + new URLSearchParams({
        id: "eq." + id, model_id: "eq." + model, user_id: "eq." + user, committed: "is.false", name: NOT_CONTENT,
      }), { method: "PATCH", body: { cancelled: true } });
    },
    async claimBlob(user: string, blob: StoredLibraryBlob, put: () => Promise<void>) {
      const { result, id } = await reserve(user, null, blob.sha256, blob.sizeBytes, "asset", blob.sha256);
      if (result === "owned") return true;
      if (result !== "reserved") return false;
      await put();
      return commit(user, id, current.id, blob.sizeBytes, blob);
    },
    async ownsBlob(user: string, hash: string) {
      return !!await db.selectOne("storage_uploads", { user_id: "eq." + user, blob_sha256: "eq." + hash, committed: "is.true" });
    },
    async reap() {
      for (const [backendId, { store, managed }] of stores) {
        const ids = z.uuid().array().parse(await db.rpc("web_reap_uploads", { p_backend: backendId }));
        for (const id of ids) {
          if (managed) await managed.remove(id);
          else valueOrThrow(await store.delete(id));
          await db.request("/rest/v1/storage_cleanup?id=eq." + id, { method: "DELETE" });
        }
      }
      if (!personal) return;
      await personal.rotate();
      const pending = z.object({ id: z.uuid(), storage_backend_id: z.string() }).array().parse(
        await db.selectRows("storage_cleanup", { storage_backend_id: "like.personal-*", after_time: "lte.now", limit: "20" }));
      for (const item of pending) {
        try {
          const { store } = await backend(item.storage_backend_id);
          if (store) valueOrThrow(await store.delete(item.id));
          await db.request("/rest/v1/storage_cleanup?id=eq." + item.id, { method: "DELETE" });
        } catch {
          await db.request("/rest/v1/storage_cleanup?id=eq." + item.id, {
            method: "PATCH", body: { after_time: new Date(Date.now() + 3600000).toISOString() },
          });
        }
      }
    },
  };
}
