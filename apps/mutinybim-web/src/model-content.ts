// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";
import { matchesContentDigest } from "@permitzip/bim-kernel";
import type { ObjectStore } from "@permitzip/bim-object-store";
import { isObjectKey } from "@permitzip/bim-object-store/object-key";
import { valueOrThrow } from "@permitzip/bim-object-store/result";
import type { WebStore } from "./db";
import { keyedQueue } from "./keyed-queue";

/**
 * "busy": the same file is being stored for this model right now. "full": there is no room for it.
 * "denied": this person can't edit the model, or it is gone. "off": this host can't store these files yet.
 */
export type ContentKept = "kept" | "busy" | "full" | "denied" | "off";

/** A file to keep. Its room is asked for by its size, and it is read only when it is written, so many don't fill the memory. */
export interface ContentFile {
  readonly digest: string;
  readonly size: number;
  read(): Promise<Uint8Array>;
}

/**
 * Files a model's own records name by content digest (mesh files today). A host may supply its own; the two here are
 * the hosted one (`uploads.ts`) and `storedContent` below, and both pass `__tests__/model-content.test.ts`.
 *
 * Files belong to the model, not to whoever brought them. They aren't in its list of uploads. `modelId` is always
 * the base model: a branch uses its model's files.
 */
export interface ModelContent {
  /**
   * Stores files, for somebody who may edit the model: all of them or none. "kept" only once the stored bytes of each
   * were read back and match, so records may then name them. Room for all is taken before the first is written. Any
   * other answer, or an error, gives back what this call stored and leaves what the model had. The caller checks what
   * is in a file, and its size.
   */
  keep(actor: string, modelId: string, files: readonly ContentFile[]): Promise<ContentKept>;
  /**
   * The file this model keeps under this digest; null when there is none, or what is stored isn't that file. Checks
   * nobody's access: whoever calls first checks that the asker's copy of the model names the digest.
   */
  read(modelId: string, digest: string): Promise<Uint8Array | null>;
  /** Whether files of this size, together, would fit in a model of this person's now. */
  hasRoom(ownerId: string, bytes: number): Promise<boolean>;
  /** Frees what a deleted model kept. Its records are gone already. */
  remove(modelId: string): Promise<void>;
}

const DIGEST = /^sha384:[a-f0-9]{96}$/;
export const isContentDigest = (digest: string): boolean => DIGEST.test(digest);
export const contentDigest = (bytes: Uint8Array): string => "sha384:" + createHash("sha384").update(bytes).digest("hex");
export function mustMatch(digest: string, bytes: Uint8Array): void {
  if (!isContentDigest(digest) || contentDigest(bytes) !== digest) throw new Error("A stored file must be the one its digest names.");
}
/** Each file once. */
export function eachOnce(files: readonly ContentFile[]): readonly ContentFile[] {
  if (files.some(({ digest }) => !isContentDigest(digest))) throw new Error("A stored file must be the one its digest names.");
  return [...new Map(files.map((file) => [file.digest, file])).values()];
}
/** A file's bytes, once they are those its digest and size say. */
export async function bytesOf(file: ContentFile): Promise<Uint8Array> {
  const bytes = await file.read();
  mustMatch(file.digest, bytes);
  if (bytes.byteLength !== file.size) throw new Error("A stored file must have the size its room was asked for.");
  return bytes;
}
/** The stored bytes when they are the file the digest names, and otherwise null, with a line in the log. */
export async function matching(bytes: Uint8Array | null, modelId: string, digest: string): Promise<Uint8Array | null> {
  // Worked out away from the thread that answers everybody: a big file takes it a twentieth of a second.
  if (bytes && await matchesContentDigest(bytes, digest)) return bytes;
  console.error("[mutinybim-web] a stored file is missing or isn't the one its digest names", { modelId, digest });
  return null;
}

/**
 * Model files in an object store, for a host that keeps no account of storage: a folder per model, on the server's own
 * disk or in the bucket its operator chose. One process owns the store, as it owns the models.
 */
export function storedContent({ store, db, hasSpace }: {
  readonly store: ObjectStore;
  readonly db: Pick<WebStore, "accessTo">;
  /** Whether this many more bytes may be written. A bucket has no such limit. */
  readonly hasSpace?: (bytes: number) => Promise<boolean>;
}): ModelContent {
  const hasFolder = (modelId: string) => isObjectKey(modelId) && !modelId.includes("/");
  const keyOf = (modelId: string, digest: string) => `${modelId}/${digest.replace(":", "-")}`;
  const mayEdit = async (actor: string, modelId: string) => {
    const access = (await db.accessTo(actor, modelId))?.access;
    return access === "owner" || access === "edit";
  };
  async function read(modelId: string, digest: string) {
    if (!isContentDigest(digest) || !hasFolder(modelId)) return null;
    const bytes = valueOrThrow(await store.getBytes(keyOf(modelId, digest)));
    return bytes && matching(bytes, modelId, digest);
  }
  // One at a time for each model, so what one request takes away again is never what another was just told is kept.
  const inOrder = keyedQueue();
  let writing = 0;
  return {
    read,
    keep: (actor, modelId, files) => inOrder(modelId, async () => {
      const each = eachOnce(files);
      if (!hasFolder(modelId) || !await mayEdit(actor, modelId)) return "denied";
      const missing: ContentFile[] = [];
      for (const file of each) if (!await read(modelId, file.digest)) missing.push(file);
      if (missing.length === 0) return "kept";
      const size = missing.reduce((sum, file) => sum + file.size, 0);
      const written: string[] = [];
      let kept = false;
      writing += size;
      try {
        if (hasSpace && !await hasSpace(writing)) return "full";
        for (const file of missing) {
          const bytes = await bytesOf(file), key = keyOf(modelId, file.digest);
          // Replaces a damaged one. A failed write leaves nothing under the key.
          written.push(key);
          valueOrThrow(await store.put(key, bytes, { contentType: "application/octet-stream" }));
          if (!await read(modelId, file.digest)) throw new Error("The file wasn't stored whole.");
        }
        // Access is checked again here: it may have ended while the files were written.
        kept = await mayEdit(actor, modelId);
        return kept ? "kept" : "denied";
      } finally {
        writing -= size;
        if (!kept) for (const key of written) await store.delete(key).then(valueOrThrow)
          .catch((error: unknown) => console.error("[mutinybim-web] a file that wasn't kept is still in storage", { modelId, key, error }));
      }
    }),
    hasRoom: async (_ownerId, bytes) => !hasSpace || hasSpace(writing + bytes),
    remove: (modelId) => inOrder(modelId, async () => { if (hasFolder(modelId)) valueOrThrow(await store.deletePrefix(modelId)); }),
  };
}
