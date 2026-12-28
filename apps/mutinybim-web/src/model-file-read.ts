// SPDX-License-Identifier: Apache-2.0
import type { ModelState } from "@permitzip/bim-kernel";
import type { InMemoryHostSnapshot } from "@permitzip/bim-sync";
import type { MergeRecords } from "./hosted-merges";
import type { FileHandle } from "node:fs/promises";
import { readSavedJson, type ReadSavedJsonOptions, type JsonSplit } from "@permitzip/bim-mcp/saved-json";

/** The file's shape. A bare model (the first files this app wrote) still opens, with no branches or history. */
export const FILE_FORMAT = "mutinybim-web/model@2";
export interface ModelFile {
  readonly format: typeof FILE_FORMAT;
  readonly host: InMemoryHostSnapshot;
  readonly privateCopyShares?: unknown;
  readonly mergeRecords?: MergeRecords;
}

export function isModelFile(value: unknown): value is ModelFile {
  if (typeof value !== "object" || value === null || !("format" in value) || value.format !== FILE_FORMAT || !("host" in value)) return false;
  const host = value.host;
  return typeof host === "object" && host !== null && "main" in host && "registry" in host && "copies" in host && typeof host.main === "object" && host.main !== null && "head" in host.main && isModelState(host.main.head);
}

export function isModelState(value: unknown): value is ModelState {
  return typeof value === "object" && value !== null && "modelId" in value && typeof value.modelId === "string" && "elements" in value && typeof value.elements === "object" && "revision" in value && typeof value.revision === "number";
}

/** The records `ModelFileBytes.encode` writes one by one: Main's head, and each changeset of Main and of every copy. */
export const RECORDS: JsonSplit = { host: { main: { history: {} }, copies: { "*": {} } } };

/**
 * Reads a saved model file of any size, with the same result as parsing it whole.
 *
 * A changeset holds every element it touched in full, before and after. In a
 * served model those records share what didn't change. JSON writes it out each
 * time, so a file that opened as it was written would need many times the
 * memory it had before the restart. Each record shares with the last one of
 * the same element instead.
 */
export function readModelFile(file: string | FileHandle, options: Pick<ReadSavedJsonOptions, "between" | "chunkBytes"> = {}): Promise<unknown> {
  const last = new Map<string, unknown>();
  const shared = (id: string, record: unknown): unknown => {
    // Null: the change made this element, so there was nothing before it.
    if (!isObject(record)) return record;
    const kept = shareUnchanged(record, last.get(id));
    last.set(id, kept);
    return kept;
  };
  const shareIn = (records: unknown) => {
    if (Array.isArray(records)) {
      for (const [i, record] of records.entries()) if (isObject(record) && typeof record.id === "string") records[i] = shared(record.id, record);
    } else if (isObject(records)) {
      for (const id of Object.keys(records)) if (id !== "__proto__") records[id] = shared(id, records[id]);
    }
  };
  return readSavedJson(file, RECORDS, {
    ...options,
    piece: (value) => {
      if (isObject(value)) {
        // `before` first: it is the state the last change left.
        shareIn(value.before);
        shareIn(value.elements);
      }
      return value;
    },
  });
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

/** `next`, with every part that equals the same part of `last`, key order included, replaced by that part. */
function shareUnchanged(next: unknown, last: unknown): unknown {
  if (!isObject(next) || !isObject(last)) return Object.is(next, last) ? last : next;
  if (Array.isArray(next) !== Array.isArray(last)) return next;
  const keys = Object.keys(next), lastKeys = Object.keys(last);
  let same = keys.length === lastKeys.length;
  for (const [i, key] of keys.entries()) {
    if (key !== lastKeys[i]) same = false;
    // Assigning this key would change the object's prototype.
    if (key === "__proto__" || !Object.hasOwn(last, key)) {
      same = false;
      continue;
    }
    const part = shareUnchanged(next[key], last[key]);
    if (!Object.is(part, last[key])) same = false;
    next[key] = part;
  }
  return same ? last : next;
}
