// SPDX-License-Identifier: Apache-2.0
import { decodeMeshFile, isSkinFile, isVisualFile, matchesContentDigest, MESH_FILE_MAX_BYTES, meshFileNamed, parseBranchModelId, readSkinFile, readVisualFile, skinPictureDigests, storedFileInfoOf, type ModelState, type StoredFileInfo } from "@permitzip/bim-kernel";
import { ImportRefusal, type ImportLandDeps } from "@permitzip/bim-sync/import-land";
import type { Db } from "./db";
import type { ContentFile, ContentKept, ModelContent } from "./model-content";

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

class MeshValidationError extends Error {}

async function validateMeshFile(digest: string, bytes: Uint8Array): Promise<void> {
  if (bytes.byteLength > MESH_FILE_MAX_BYTES) throw new MeshValidationError(`a mesh file is at most ${MESH_FILE_MAX_BYTES} bytes`);
  const read = isSkinFile(bytes) ? readSkinFile(digest, bytes, await skinPictureDigests(bytes)) : isVisualFile(bytes) ? readVisualFile(digest, bytes) : decodeMeshFile(bytes);
  if (typeof read === "string") throw new MeshValidationError(`the mesh file can't be stored: ${read}`);
  if (!await matchesContentDigest(bytes, digest)) throw new MeshValidationError("A stored file must be the one its digest names.");
}

/** Stores a mesh file for a model, for whoever is about to add the record naming it. Never adds the record itself. */
export async function keepMeshFile(content: ModelContent, actor: string, modelId: string, digest: string, bytes: Uint8Array): Promise<ContentKept> {
  await validateMeshFile(digest, bytes);
  return content.keep(actor, modelId, [{ digest, size: bytes.byteLength, read: async () => bytes }]);
}

/** Stores a batch of validated mesh files for a model together (all or none). Never adds any model record. */
export async function keepMeshFiles(
  content: ModelContent,
  actor: string,
  modelId: string,
  files: ReadonlyMap<string, Uint8Array>,
): Promise<ContentKept> {
  if (files.size === 0) return "kept";
  const batch: ContentFile[] = [];
  for (const [digest, bytes] of files) {
    await validateMeshFile(digest, bytes);
    batch.push({ digest, size: bytes.byteLength, read: async () => bytes });
  }
  return content.keep(actor, modelId, batch);
}

const IMPORT_MESH_NOT_KEPT = (accountQuota: boolean): Record<Exclude<ContentKept, "kept">, string> => ({
  busy: "An imported 3D shape is being stored for this project right now. Try again in a moment. Nothing was imported.",
  full: accountQuota
    ? "There isn't enough storage left for the imported 3D shapes. The project's owner can free some, then try again. Nothing was imported."
    : "This server doesn't have enough space left for the imported 3D shapes, so nothing was imported.",
  denied: "Your edit access to this model ended, so nothing was imported.",
  off: "This server can't store imported 3D shapes yet, so nothing was imported.",
});

/**
 * Hosted mesh-file storage hook for `landImportOnBranch`: validates every planned mesh file, reserves storage quota
 * for the whole batch before writing, and fails closed with a plain `ImportRefusal` if validation, quota, access, or
 * storage fails.
 */
export function importMeshFiles({ content, db, accountQuota }: {
  readonly content: ModelContent;
  readonly db: Pick<Db, "modelById">;
  readonly accountQuota: boolean;
}): NonNullable<ImportLandDeps["meshFiles"]> {
  const messages = IMPORT_MESH_NOT_KEPT(accountQuota);
  async function storeBatch(actorId: string, modelId: string, files: ReadonlyMap<string, Uint8Array>): Promise<void> {
    if (files.size === 0) return;
    const baseId = parseBranchModelId(modelId)?.baseModelId ?? modelId;
    let kept: ContentKept;
    try {
      kept = await keepMeshFiles(content, actorId, baseId, files);
    } catch (err) {
      if (err instanceof MeshValidationError) {
        throw new ImportRefusal(`An imported 3D shape couldn't be stored (${err.message}), so nothing was imported.`);
      }
      console.error("[mutinybim-web] storing imported mesh files failed", { modelId: baseId, count: files.size, err });
      throw new ImportRefusal("An imported 3D shape couldn't be stored right now, so nothing was imported. Try again; the server's log says why.");
    }
    if (kept !== "kept") throw new ImportRefusal(messages[kept]);
  }
  return {
    async put(digest, bytes, modelId) {
      const baseId = parseBranchModelId(modelId)?.baseModelId ?? modelId;
      const model = await db.modelById(baseId);
      if (!model) throw new ImportRefusal(messages.denied);
      await storeBatch(model.owner_id, baseId, new Map([[digest, bytes]]));
    },
    async putAll(files, modelId, actor) {
      await storeBatch(actor.id, modelId, files);
    },
  };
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
