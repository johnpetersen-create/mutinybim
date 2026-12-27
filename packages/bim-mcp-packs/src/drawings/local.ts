import path from "node:path";
import { savedDrawingsApart } from "@permitzip/bim-mcp";
import type { LinkedModelStoreys } from "@permitzip/bim-editor/contracts/building-model/linked-levels-contract";
import { localFirmClasses, localSheetTitle, localSheetImages, localSheetPdfStore } from "../views/local";
import { memoryBlockSnapshotStore, type BlockSnapshotStore } from "./block-snapshots";
import {
  NO_LINKED_BACKGROUNDS,
  type BlockSnapshotsFor,
  type DrawingSetToolsHost,
  type IssueApprovalCheck,
  type LinkedBackgroundsFor,
  type LinkedStoreysFor,
  type QuestionNotices,
  type RenderToolsHost,
} from "./capabilities";
import { localDrawingSetFiles, localStoreProjectFile, storeDrawingSetFiles, type DrawingSetLink } from "./local-files";

export { memoryDrawingSetFiles } from "./memory";

export { localDrawingSetFiles, localStoreProjectFile, storeDrawingSetFiles, type DrawingSetLink };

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

/** Sets drawn in a process apart. Keep sets and images as separate disk roots: either directory may point to another volume. */
export function localDrawingSetToolsHost(
  dir: string,
  { link, ...overrides }: Partial<DrawingSetToolsHost> & { readonly link?: DrawingSetLink } = {},
): DrawingSetToolsHost {
  return {
    setFiles: localDrawingSetFiles(path.join(dir, "sets"), link),
    sheetTitle: localSheetTitle(),
    backgrounds: noLinkedBackgrounds,
    sheetImages: localSheetImages(path.join(dir, "images")),
    blockSnapshots: localBlockSnapshots(),
    issueCheck: noIssueApprovalChecks,
    questionNotices: noQuestionNotices,
    drawings: savedDrawingsApart,
    ...overrides,
  };
}

/** The pictures and view-PDF host for a local server: drawn in a process apart, PDFs and kept pictures on disk under `dir`. */
export function localRenderToolsHost(dir: string, overrides: Partial<RenderToolsHost> = {}): RenderToolsHost {
  return {
    storeSheetPdf: localSheetPdfStore(path.join(dir, "printed")),
    storeProjectFile: localStoreProjectFile(path.join(dir, "files")),
    backgrounds: noLinkedBackgrounds,
    sheetTitle: localSheetTitle(),
    firmClasses: localFirmClasses(),
    drawings: savedDrawingsApart,
    ...overrides,
  };
}
