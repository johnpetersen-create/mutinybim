// SPDX-License-Identifier: Apache-2.0
import { existsSync } from "node:fs";
import { mkdir, statfs } from "node:fs/promises";
import path from "node:path";
import { parseBranchModelId } from "@permitzip/bim-kernel";
import { PEOPLE } from "@permitzip/bim-library";
import { OfferedFigures } from "@permitzip/bim-script/offered-figures";
import type { ObjectStore } from "@permitzip/bim-object-store";
import { diskFileUrl, diskObjectStore } from "@permitzip/bim-object-store/disk";
import { parseObjectKey } from "@permitzip/bim-object-store/object-key";
import { scopedObjectStore } from "@permitzip/bim-object-store/scoped";
import { valueOrThrow } from "@permitzip/bim-object-store/result";
import { eachInTurn, type SyncHub } from "@permitzip/bim-sync";
import type { WebConfig } from "./config";
import { diskIfcReferences } from "./ifc-disk-store";
import type { WebIfcReferences } from "./ifc-references";
import { storedContent, type ModelContent } from "./model-content";
import { importMeshFiles } from "./model-mesh-files";
import { figureBringer, storedFigures, withOurPeople } from "./offered-figures";
import type { WebUploads } from "./uploads";
import type { Db } from "./db";
import { createJsonFileLibraryAssetRepository, createLibraryAssetStore, type LibraryAssetStore, type LibraryCatalog, type LibraryBlobStore } from "./library-asset-store";
import { lookBringer } from "./library-looks";
import { ModelCreator } from "./model-creation";
import { createModelFileStore, type ModelFileStore } from "./model-file-store";
import { hostedChecks } from "./hosted-checks";
import { ModelPictures, type DrawModelPicture } from "./model-pictures";
import { ModelStore } from "./models";
import type { NotePublicationModels } from "./note-publication";

/**
 * The model operations used by the web routes, without requiring a disk store.
 * A replicated host must route hubFor to its shared model owner; independent
 * per-process authorities would allow conflicting writes to the same model.
 */
export type WebModelHub = Pick<SyncHub, "join" | "handle" | "leave"> & Partial<Pick<SyncHub, "setPrincipal" | "meetingPeople" | "openToGuests" | "leftOutForGuests" | "closeToGuests" | "guestsKept" | "membersHere" | "putOut" | "inMeeting" | "namedForGuests" | "wornForGuests">>;

export interface WebModels extends Pick<ModelStore,
  "head" | "headFor" | "copyAdmission" | "copySharing" | "changeCopyShare" |
  "filesCanPublishFrom" | "keepExactCopyRevision" | "confirmSavedRevision" | "remove"
>, NotePublicationModels {
  /** A custom model authority may omit hosted branch review. */
  mergesFor?: ModelStore["mergesFor"];
  /** Branch landing hooks for proposing changes from a linked IFC model. */
  importLandDeps?: ModelStore["importLandDeps"];
  /** Facts about a model without handing over all of it. Absent: they are read from its head. */
  summaryOf?: ModelStore["summaryOf"];
  revisionOf?: ModelStore["revisionOf"];
  /** Saved versions on Main or a branch/copy. Absent: a person can't keep a private review marker on this host. */
  savedVersions?: ModelStore["savedVersions"];
  /** #2390: a read-only summary of one saved version. Absent: this host can't show saved versions to people it is shared with. */
  savedVersionSummary?: ModelStore["savedVersionSummary"];
  /** #1000: selectable Main/branch targets and exact saved-revision reads for portable native export. */
  exportTargets?: ModelStore["exportTargets"];
  readRevision?: ModelStore["readRevision"];
  hubFor(baseModelId: string, requested: string | null): Promise<WebModelHub | null>;
  /** Set when a model is kept in one file and that file has grown large. Absent: this host keeps models another way. */
  largeFile?: ModelStore["largeFile"];
  /** The hub people may be on now, without opening one. Absent, or null: a meeting there isn't told how an approval ended. */
  openHub?(modelId: string): Promise<Pick<SyncHub, "approvalAnswered"> | null>;
  /**
   * #1401: the changes on Main or one branch since `revision` (ids only are
   * read), so a waiting approval can tell later work that touches none of
   * its records from a conflict. Absent, or null: any later change reads as
   * stale, as before.
   */
  changesSinceOn?(baseModelId: string, modelId: string, revision: number): Promise<readonly { readonly revision: number; readonly elements: readonly { readonly id: string }[]; readonly removedIds?: readonly string[] }[] | null>;
}

/** Hosts that support templates or portable imports supply the corresponding creator hooks. */
export type WebModelCreator = Pick<ModelCreator, "create" | "fork" | "forkReceipt" | "recover" | "cancel"> &
  Partial<Pick<ModelCreator, "forkShared" | "fromTemplate" | "template" | "importPackage" | "importReceipt">>;

/** One cohesive backend. A host must supply every member; no local fallback is mixed in. */
export interface WebStorage<Models extends WebModels = WebModels> {
  readonly models: Models;
  readonly creator: WebModelCreator;
  readonly files: ModelFileStore;
  readonly library: LibraryAssetStore;
  readonly uploads?: WebUploads;
  /** Files a model's own records name, such as imported 3D shapes. Absent: only the sample's are there. */
  readonly content?: ModelContent;
  readonly ifc?: WebIfcReferences;
  /** One small picture of each model. Absent: models have none. */
  readonly pictures?: Pick<ModelPictures, "read" | "remove">;
  /** People and other figures scripts may place by name. The storage brings their files into a model itself. */
  readonly figures?: OfferedFigures;
  /** Signal pending operations to stop retrying. Keep all resources usable until close. */
  beginShutdown?(): void | Promise<void>;
  /** Drain writes and release only resources owned by this bundle. The app closes db afterwards. */
  close(): Promise<void>;
}

export interface WebStorageContext {
  readonly config: WebConfig;
  /** The app owns this records store and its lifetime. */
  readonly db: Db;
}

/** Called once during app construction. The host prepares any async connections beforehand. */
export type WebStorageFactory<Models extends WebModels = WebModels> = (context: WebStorageContext) => WebStorage<Models>;

/** The existing personal/self-hosted storage layout and durability behavior. */
export function createLocalWebStorage({ config, db }: WebStorageContext, bucket?: ObjectStore,
  hosted?: { uploads: WebUploads & { content?: ModelContent }; ifc?: WebIfcReferences; library?: ObjectStore | { blobs: LibraryBlobStore }; catalog?: LibraryCatalog },
  checks = hostedChecks(), drawPicture?: DrawModelPicture, offered?: OfferedFigures): WebStorage<ModelStore> & { readonly creator: Required<WebModelCreator> } {
  const touches = new Set<Promise<void>>();
  const models: ModelStore = new ModelStore(path.join(config.dataDir, "models"), (modelId) => {
    pictures.changed(modelId);
    const touch: Promise<void> = db.touchModel(modelId)
      .catch((err: unknown) => console.error("[mutinybim-web] touching model updated_at failed", { modelId, err }))
      .finally(() => touches.delete(touch));
    touches.add(touch);
  }, undefined, db, config.meetingVoice, checks);
  const pictures = new ModelPictures(path.join(config.dataDir, "model-pictures"), (modelId) => models.savedFile(modelId), drawPicture);
  const creator = new ModelCreator(db, path.join(config.dataDir, "models"), (modelId) => pictures.changed(modelId));
  const filesRoot = path.join(config.dataDir, "assistant-files");
  const fileStore = bucket ?? diskObjectStore(filesRoot);
  const hasSpace = async (bytes: number) => {
    await mkdir(config.dataDir, { recursive: true });
    const { bavail, bsize } = await statfs(config.dataDir);
    // Keep at least 1 GiB available for accounts, models and exports.
    return bavail * bsize >= bytes + 1024 ** 3;
  };
  const own = storedContent({ store: scopedObjectStore(fileStore, valueOrThrow(parseObjectKey("model-content"))), db, ...(!bucket && { hasSpace }) });
  const uploaded = hosted?.uploads.content;
  // What was stored before uploads were turned on stays readable, and goes with its model.
  const content: ModelContent = uploaded ? {
    ...uploaded,
    read: async (modelId, digest) => await uploaded.read(modelId, digest) ?? own.read(modelId, digest),
    async remove(modelId) { await uploaded.remove(modelId); await own.remove(modelId); },
  } : own;
  const figures = offered ?? new OfferedFigures([PEOPLE], withOurPeople(storedFigures(fileStore)));
  const files = createModelFileStore({
    store: fileStore, files: db.files, origin: config.origin,
    localFileUrl: bucket ? undefined : (key) => valueOrThrow(diskFileUrl(filesRoot, key)),
    canPublishFrom: (modelId, legacy) => models.filesCanPublishFrom(modelId, legacy),
    canExportCopy: async ({ personId, modelId, approvedWrite, revision }) => {
      const baseId = parseBranchModelId(modelId)?.baseModelId;
      if (!baseId) return false;
      const found = await db.accessTo(personId, baseId);
      const copy = found ? await models.copyAdmission(baseId, modelId, personId, found.access !== "view") : null;
      if (!copy || (approvedWrite && !copy.canWrite)) return false;
      return (await models.headFor(baseId, modelId))?.revision === revision;
    },
  });
  // Do not hide a pre-existing disk catalog when enabling managed uploads.
  const index = path.join(config.dataDir, "library-index.json");
  const legacy = hosted?.library && "blobs" in hosted.library && existsSync(index);
  if (legacy) console.warn("Keeping the existing disk library until its catalog is migrated.");
  const library = createLibraryAssetStore(!legacy && hosted?.library && hosted.catalog ? {
    store: hosted.library, repo: hosted.catalog, claims: hosted.uploads,
  } : {
    store: diskObjectStore(path.join(config.dataDir, "library-blobs")),
    hasSpace,
    repo: createJsonFileLibraryAssetRepository(index),
  });
  const mayWrite = async (modelId: string, person: string) => {
    const baseId = parseBranchModelId(modelId)?.baseModelId ?? modelId;
    const found = await db.accessTo(person, baseId);
    return found ? (await models.copyAdmission(baseId, modelId, person, found.access !== "view"))?.canWrite ?? false : false;
  };
  models.setFileBringer(eachInTurn(figureBringer(figures, content, db), lookBringer({ library, content, db, mayWrite })));
  models.setImportMeshFiles(importMeshFiles({ content, db, accountQuota: Boolean(hosted?.uploads) }));
  const ifc = hosted ? hosted.ifc : diskIfcReferences(path.join(config.dataDir, "linked-ifc"), { hasSpace });
  return {
    models, creator, files, library, content, pictures, figures, ...(hosted && { uploads: hosted.uploads }), ...(ifc && { ifc }),
    beginShutdown() {
      checks.stop();
      models.beginShutdown();
      void pictures.close();
    },
    async close() {
      try { await models.flush(); }
      finally { await Promise.all([pictures.close(), ...touches]); }
    },
  };
}
