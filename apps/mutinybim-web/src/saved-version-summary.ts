// SPDX-License-Identifier: Apache-2.0
/**
 * #2390: a read-only summary of one saved version, for a person the model is
 * already shared with. The page link names one personal share; it is a label,
 * not a key. Opening it still needs that person's account and that same share.
 */
import { createHash } from "node:crypto";
import { elementCount, forkState, ForkHistoryError, type Changeset, type ModelState, type SavedVersion } from "@permitzip/bim-kernel";
import { summarize, type ModelSummary } from "./model-summary";

/** How far back the page reads, and how big a model it reads. Past these it says why instead. */
export const SAVED_SUMMARY_LIMITS = {
  /** Saved versions more than this many revisions behind the current model. */
  revisionsBack: 200,
  /** Elements in the current model or in the saved version. */
  elements: 50_000,
  /** Connections in the current model or in the saved version. */
  connections: 100_000,
  /** Records changed between the saved version and now. */
  changedRecords: 50_000,
} as const;

/** The saved version can't be read for this page; the message says why, in words a person can act on. */
export class SavedSummaryUnavailable extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SavedSummaryUnavailable";
  }
}

export interface SavedVersionSummary {
  readonly version: SavedVersion;
  readonly summary: ModelSummary;
}

/** The part after `/saved-versions/<version>/<revision>/` that names one personal share. */
export const SHARE_MARKER = /^[A-Za-z0-9_-]{64}$/;

/**
 * The page path for one person's share of one saved version. A different
 * share (removed and given again) gets a different path, so removing a share
 * ends the old link for good.
 */
export function savedVersionPath(version: Pick<SavedVersion, "modelId" | "versionId" | "revision">, grantId: string): string {
  const marker = createHash("sha384")
    .update(JSON.stringify(["saved-version-summary", version.modelId, version.versionId, version.revision, grantId]))
    .digest("base64url");
  return `/models/${version.modelId}/saved-versions/${encodeURIComponent(version.versionId)}/${version.revision}/${marker}`;
}

/** The owner's page that lists one link per person the model is shared with. */
export function savedVersionSharePath(version: Pick<SavedVersion, "modelId" | "versionId" | "revision">): string {
  return `/models/${version.modelId}/saved-versions/${encodeURIComponent(version.versionId)}/${version.revision}/share`;
}

/** The saved version with this exact id and revision on Main, or null. */
export function findSavedVersion(versions: readonly SavedVersion[], modelId: string, versionId: string, revision: number): SavedVersion | null {
  if (!Number.isSafeInteger(revision) || revision < 0) return null;
  return versions.find((v) => v.modelId === modelId && v.versionId === versionId && v.revision === revision) ?? null;
}

function withinSize(model: Pick<ModelState, "elements" | "connections">): boolean {
  return elementCount(model.elements) <= SAVED_SUMMARY_LIMITS.elements && model.connections.length <= SAVED_SUMMARY_LIMITS.connections;
}

/**
 * Rebuild the saved version from the current model and the changes after it,
 * and summarize it. Reads nothing past the limits, and never answers with the
 * current model in place of the saved one.
 */
export async function readSavedVersionSummary(
  head: ModelState,
  version: SavedVersion,
  changesSince: (revision: number) => Promise<readonly Changeset[]>,
): Promise<ModelSummary> {
  const limits = SAVED_SUMMARY_LIMITS;
  if (head.modelId !== version.modelId || version.revision > head.revision) {
    throw new SavedSummaryUnavailable("The model server doesn't have that saved version.");
  }
  if (head.revision - version.revision > limits.revisionsBack) {
    throw new SavedSummaryUnavailable(`This saved version is ${head.revision - version.revision} revisions behind the current model. This page reads saved versions up to ${limits.revisionsBack} revisions back.`);
  }
  if (!withinSize(head)) {
    throw new SavedSummaryUnavailable(`This model is too large for a saved version summary. The page reads models up to ${limits.elements.toLocaleString("en-US")} elements and ${limits.connections.toLocaleString("en-US")} connections.`);
  }
  if (version.revision === head.revision) return summarize(head);
  const changes = (await changesSince(version.revision)).filter((change) => change.revision > version.revision && change.revision <= head.revision);
  let records = 0;
  for (const change of changes) {
    records += change.elements.length + (change.removedIds?.length ?? 0) + (change.addedConnections?.length ?? 0) + (change.removedConnections?.length ?? 0);
    if (records > limits.changedRecords) {
      throw new SavedSummaryUnavailable(`Too many records changed since this saved version to read it here. The page reads up to ${limits.changedRecords.toLocaleString("en-US")} changed records.`);
    }
  }
  let past: ModelState;
  try {
    past = forkState(head, version.revision, changes);
  } catch (error) {
    if (error instanceof ForkHistoryError) throw new SavedSummaryUnavailable("The history needed to rebuild this saved version is no longer kept.");
    throw error;
  }
  if (past.revision !== version.revision) throw new SavedSummaryUnavailable("The history needed to rebuild this saved version is no longer kept.");
  if (!withinSize(past)) throw new SavedSummaryUnavailable("This saved version is too large for a summary.");
  return summarize(past);
}
