/** Files a local server or command keeps on disk. It needs only the object store, so `mutiny source apply` doesn't load the tool server. */
import type { ObjectStore } from "@permitzip/bim-object-store";
import { diskObjectStore } from "@permitzip/bim-object-store/disk";
import { listFolder } from "@permitzip/bim-object-store/list-folder";
import { valueOrThrow } from "@permitzip/bim-object-store/result";
import { localFileLink } from "../support/local-file-link";
import type { DrawingSetFiles, DrawingSetFilesFor, StoreProjectFile } from "./capabilities";

/** Where a stored set file is downloaded from, and for how long the link works. */
export type DrawingSetLink = (key: string) => { readonly downloadUrl: string; readonly expiresInSeconds: number };

const NOT_FILED = "This server keeps issued sets in its output folder; there is no project Workspace to file them in. The download link still works.";

/**
 * Printed and issued sets kept in an object store, under the tools' own
 * project/model paths. There is no project Workspace to file an issue in.
 * DrawingSetFiles reports failures by rejecting, so a store's error is thrown
 * here as it is: the tool shows its message.
 *
 * @param store - Where the sets are kept.
 * @param link - Where each stored file is downloaded from.
 * @returns The set files the drawing-set tools write through.
 */
export function storeDrawingSetFiles(store: ObjectStore, link: DrawingSetLink): DrawingSetFiles {
  return {
    keepIssuedSheets: true,
    async put(key, bytes, contentType) {
      const { existed } = valueOrThrow(await store.put(key, bytes, { contentType, ifAbsent: true }));
      return { existed, ...link(key) };
    },
    async list(folder, limit) {
      const { objects } = valueOrThrow(await listFolder(store, folder.replace(/\/$/, "")));
      return [...objects]
        .sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt) || b.name.localeCompare(a.name))
        .slice(0, limit)
        .map(({ name, modifiedAt }) => ({ name, createdAt: modifiedAt }));
    },
    read: async (key) => valueOrThrow(await store.getBytes(key)),
    link: async (key) => link(key),
    async fileInProject() {
      return { status: "not_filed", reason: NOT_FILED };
    },
  };
}

/** Printed and issued sets as files under `dir` (the tools' own project/model paths below it), linked as file URLs by default. */
export function localDrawingSetFiles(dir: string, link: DrawingSetLink = localFileLink(dir)): DrawingSetFilesFor {
  const files = storeDrawingSetFiles(diskObjectStore(dir), link);
  return () => files;
}

/** Project files and drawing sets share the same write-once retry behavior. */
export function localStoreProjectFile(dir: string): StoreProjectFile {
  const files = localDrawingSetFiles(dir);
  return (extra, projectId, key, bytes, contentType) => files(extra, projectId).put(key, bytes, contentType);
}
