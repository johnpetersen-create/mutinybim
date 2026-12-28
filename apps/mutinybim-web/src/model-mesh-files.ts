// SPDX-License-Identifier: Apache-2.0
import { decodeMeshFile, isSkinFile, isVisualFile, matchesContentDigest, MESH_FILE_MAX_BYTES, meshFileNamed, readSkinFile, readVisualFile, skinPictureDigests, storedFileInfoOf, type ModelState, type StoredFileInfo } from "@permitzip/bim-kernel";
import type { ContentKept, ModelContent } from "./model-content";

/**
 * The mesh files a hosted model names (`part-model/mesh-file.ts` in the kernel): an imported object's exact shape, or a
 * character's surface with its pictures (`skin-file.ts`), or a part's detailed look (`visual-file.ts`). All are kept,
 * given out, copied and freed by the same rules.
 *
 * A digest is not a permission. A file is given out only when the copy of the model the person may open has a
 * `mesh_file` record for it, and only from what is kept for that same model. The route (app.ts) checks who is asking,
 * before and after the read, and answers every other request alike.
 */

/** Where one model's files are kept. Null: nothing is kept for this model under this digest. */
export type ModelMeshFiles = (modelId: string, digest: string) => Promise<Uint8Array | null>;

const coming = new WeakMap<ModelMeshFiles, Map<string, Promise<Uint8Array | null>>>();

/**
 * One kept file, once it is known to be the one its digest names. Everybody who asks while it is being read gets the
 * same bytes: guests who come in together ask for the same files at the same moment. Whoever asks is checked by the caller.
 */
function readTogether(kept: ModelMeshFiles, modelId: string, digest: string): Promise<Uint8Array | null> {
  const reads = coming.get(kept) ?? new Map<string, Promise<Uint8Array | null>>(), key = `${modelId} ${digest}`;
  coming.set(kept, reads);
  let read = reads.get(key);
  if (!read) {
    reads.set(key, (read = (async () => {
      const bytes = await kept(modelId, digest);
      if (!bytes || (bytes.byteLength <= MESH_FILE_MAX_BYTES && await matchesContentDigest(bytes, digest))) return bytes;
      console.error("[mutinybim-web] a kept mesh file isn't the one its model names, so it wasn't given out", { modelId, digest, bytes: bytes.byteLength });
      return null;
    })().finally(() => reads.delete(key))));
  }
  return read;
}

/** The file with this digest, when `head` names it and what is kept matches it; null for every other reason. */
export async function namedMeshFile(modelId: string, head: ModelState | null, digest: string, kept: ModelMeshFiles): Promise<Uint8Array | null> {
  if (!head || !meshFileNamed(head.elements, digest)) return null;
  return readTogether(kept, modelId, digest);
}

/** Stores a mesh file for a model, for whoever is about to add the record naming it. Never adds the record itself. */
export async function keepMeshFile(content: ModelContent, actor: string, modelId: string, digest: string, bytes: Uint8Array): Promise<ContentKept> {
  if (bytes.byteLength > MESH_FILE_MAX_BYTES) throw new Error(`a mesh file is at most ${MESH_FILE_MAX_BYTES} bytes`);
  const read = isSkinFile(bytes) ? readSkinFile(digest, bytes, await skinPictureDigests(bytes)) : isVisualFile(bytes) ? readVisualFile(digest, bytes) : decodeMeshFile(bytes);
  if (typeof read === "string") throw new Error(`the mesh file can't be stored: ${read}`);
  return content.keep(actor, modelId, [{ digest, size: bytes.byteLength, read: async () => bytes }]);
}

/** The files a copy of this model has to be given: those its records name, but the sample's, which every host has. */
export function meshFilesToCopy(head: ModelState, everyHostHas: (digest: string) => boolean): readonly StoredFileInfo[] {
  return Object.values(head.elements).flatMap((element) => {
    const info = storedFileInfoOf(element);
    return info && !everyHostHas(info.digest) ? [info] : [];
  });
}

/**
 * Gives an independent copy its own files, one at a time, and counts them again. Asking twice stores nothing twice, so
 * a copy that was interrupted can be finished. A file the original has lost is skipped: the copy says so, as it does.
 * What is in a file was checked when it was first stored, so here only its digest is, whatever format it is.
 */
export async function copyMeshFiles(content: ModelContent, actor: string, from: string, to: string, files: readonly StoredFileInfo[]): Promise<ContentKept> {
  for (const { digest } of files) {
    const bytes = await content.read(from, digest);
    if (!bytes) continue;
    const kept = await content.keep(actor, to, [{ digest, size: bytes.byteLength, read: async () => bytes }]);
    if (kept !== "kept") return kept;
  }
  return "kept";
}

/** How often, and how many at once, one person may ask. A page asks for one file at a time, so only a program meets these. */
export const MESH_FILE_READS = { perMinute: 6000, atOnce: 8 } as const;

/** The same for guests, who have no account: for each one, and for everybody on one link together. Their page asks for one at a time too. */
export const GUEST_FILE_READS = { guest: { perMinute: 1200, atOnce: 2 }, link: { perMinute: 12_000, atOnce: 8 } } as const;

/** Counts the files being sent to each person: every one is held in memory until it is sent. */
export class MeshFileReads {
  private readonly open = new Map<string, number>();
  constructor(private readonly atOnce: number = MESH_FILE_READS.atOnce) {}
  /** What ends this read, or null when the person has too many going. */
  start(personId: string): (() => void) | null {
    const now = this.open.get(personId) ?? 0;
    if (now >= this.atOnce) return null;
    this.open.set(personId, now + 1);
    let ended = false;
    return () => {
      if (ended) return;
      ended = true;
      const left = (this.open.get(personId) ?? 1) - 1;
      if (left > 0) this.open.set(personId, left);
      else this.open.delete(personId);
    };
  }
}

/** Whether the browser already has this file (`If-None-Match`). */
export function hasMeshFile(header: string | undefined, digest: string): boolean {
  return (header ?? "").split(",").some((tag) => tag.trim().replace(/^W\//, "") === `"${digest}"`);
}
