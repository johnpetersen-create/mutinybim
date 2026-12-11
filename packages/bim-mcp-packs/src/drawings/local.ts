import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { ObjectStore } from "@permitzip/bim-object-store";
import { diskFileUrl, diskObjectStore } from "@permitzip/bim-object-store/disk";
import { listFolder } from "@permitzip/bim-object-store/list-folder";
import { valueOrThrow } from "@permitzip/bim-object-store/result";
import type { LinkedModelStoreys } from "@permitzip/bim-editor/contracts/building-model/linked-levels-contract";
import { localFirmClasses, localSheetImages, localSheetPdfStore, localSheetTitle } from "../views/local";
import { memoryBlockSnapshotStore, type BlockSnapshotStore } from "./block-snapshots";
import {
  NO_LINKED_BACKGROUNDS,
  type BlockSnapshotsFor,
  type DrawingSetFiles,
  type DrawingSetFilesFor,
  type DrawingSetToolsHost,
  type IssueApprovalCheck,
  type LinkedBackgroundsFor,
  type LinkedStoreysFor,
  type QuestionNotices,
  type RenderToolsHost,
  type StoreProjectFile,
} from "./capabilities";

export { memoryDrawingSetFiles } from "./memory";

/** A local file link does not expire; the tools still say how long it lasts, so a day is what they report. */
const LOCAL_LINK_SECONDS = 24 * 60 * 60;

/** Within `root`, or null when `relative` would leave it. */
function inside(root: string, relative: string): string | null {
  const base = path.resolve(root);
  const full = path.resolve(base, relative);
  return full.startsWith(base + path.sep) ? full : null;
}

function within(root: string, relative: string): string {
  const full = inside(root, relative);
  if (!full) throw new Error(`"${relative}" is outside the output folder.`);
  return full;
}

const isExisting = (err: unknown) => typeof err === "object" && err !== null && "code" in err && err.code === "EEXIST";

/** Write once under `root`: true when the file was already there (a retry). */
async function writeOnce(root: string, relative: string, bytes: Uint8Array): Promise<{ full: string; existed: boolean }> {
  const full = within(root, relative);
  await mkdir(path.dirname(full), { recursive: true });
  try {
    await writeFile(full, bytes, { flag: "wx" });
    return { full, existed: false };
  } catch (err) {
    if (isExisting(err)) return { full, existed: true };
    throw err;
  }
}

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

/** Printed and issued sets as files under `dir` (the tools' own project/model paths below it), linked as file URLs. */
export function localDrawingSetFiles(dir: string): DrawingSetFilesFor {
  const files = storeDrawingSetFiles(diskObjectStore(dir), (key) => ({ downloadUrl: valueOrThrow(diskFileUrl(dir, key)), expiresInSeconds: LOCAL_LINK_SECONDS }));
  return () => files;
}

/** Write-once project files under `dir`, linked as file URLs. */
export function localStoreProjectFile(dir: string): StoreProjectFile {
  return async (_extra, _projectId, relative, bytes) => {
    const { full, existed } = await writeOnce(dir, relative, bytes);
    return { existed, downloadUrl: pathToFileURL(full).href, expiresInSeconds: LOCAL_LINK_SECONDS };
  };
}

/** No linked-model backgrounds: drawings show only this model's work. */
export const noLinkedBackgrounds: LinkedBackgroundsFor = async () => NO_LINKED_BACKGROUNDS;

/** Issue snapshots of live blocks kept in memory for as long as the server runs (one store for every project). */
export function localBlockSnapshots(store: BlockSnapshotStore = memoryBlockSnapshotStore()): BlockSnapshotsFor {
  return async () => store;
}

/** No approvals check before an issue: nothing here records sign-offs against code rules. */
export const noIssueApprovalChecks: IssueApprovalCheck = async () => null;

/** No question notices: nobody here has a bell to tell. */
export const noQuestionNotices: QuestionNotices = async () => ({ written: 0 });

/** The linked models' storeys a local server knows (none unless given). */
export function localLinkedStoreys(models: readonly LinkedModelStoreys[] = []): LinkedStoreysFor {
  return async () => models;
}

/** The drawing-set host for a local server: sets on disk under `dir`, no backgrounds, no Verify codes, no notices. */
export function localDrawingSetToolsHost(dir: string, overrides: Partial<DrawingSetToolsHost> = {}): DrawingSetToolsHost {
  return {
    setFiles: localDrawingSetFiles(path.join(dir, "sets")),
    sheetTitle: localSheetTitle(),
    backgrounds: noLinkedBackgrounds,
    sheetImages: localSheetImages(path.join(dir, "images")),
    blockSnapshots: localBlockSnapshots(),
    issueCheck: noIssueApprovalChecks,
    questionNotices: noQuestionNotices,
    ...overrides,
  };
}

/** The pictures and view-PDF host for a local server: PDFs and kept pictures on disk under `dir`. */
export function localRenderToolsHost(dir: string, overrides: Partial<RenderToolsHost> = {}): RenderToolsHost {
  return {
    storeSheetPdf: localSheetPdfStore(path.join(dir, "printed")),
    storeProjectFile: localStoreProjectFile(path.join(dir, "files")),
    backgrounds: noLinkedBackgrounds,
    sheetTitle: localSheetTitle(),
    firmClasses: localFirmClasses(),
    ...overrides,
  };
}
