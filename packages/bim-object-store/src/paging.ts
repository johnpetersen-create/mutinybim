// SPDX-License-Identifier: Apache-2.0
/**
 * Paging for stores that hold a whole folder's names at once (disk, memory):
 * the same key-ordered pages, cursors and limits a bucket gives.
 */
import type { ListedObject, ListOptions, ObjectPage } from "./object-store";

/** The most objects and folders on one page, as S3 gives. */
export const MAX_PAGE = 1000;

/** One name directly under a folder. */
export interface FolderEntry {
  /** An object's last key segment, or a folder's name. */
  readonly name: string;
  /** Whether the name is an object or a folder. */
  readonly kind: "object" | "folder";
}

/** One page of a folder's entries. */
export interface EntryPage {
  /** The entries on this page, in key order. */
  readonly entries: readonly FolderEntry[];
  /** Where the next page starts; absent on the last page. */
  readonly nextCursor?: string;
}

/**
 * Where an entry sorts. A folder sorts as its prefix `name/`, as a bucket
 * sorts a common prefix among keys: `d.txt` comes before the folder `d`, and
 * an object `a` before the folder `a`.
 */
const sortKeyOf = (entry: FolderEntry) => (entry.kind === "folder" ? `${entry.name}/` : entry.name);

const utf8 = new TextEncoder();
/** S3's key order: UTF-8 bytes, compared one by one. */
function compareKeys(a: string, b: string): number {
  const left = utf8.encode(a);
  const right = utf8.encode(b);
  for (let i = 0; i < left.length && i < right.length; i++) {
    const step = (left[i] ?? 0) - (right[i] ?? 0);
    if (step !== 0) return step;
  }
  return left.length - right.length;
}

/**
 * One page of a folder's entries.
 *
 * @param entries - Every entry directly under the folder, in any order.
 * @param options - The page to return.
 * @returns The entries after the cursor, in key order, at most `limit` of them.
 */
export function pageOf(entries: readonly FolderEntry[], options: ListOptions = {}): EntryPage {
  const asked = options.limit;
  const limit = asked !== undefined && Number.isFinite(asked) ? Math.max(1, Math.min(MAX_PAGE, Math.floor(asked))) : MAX_PAGE;
  const after = options.cursor;
  const sorted = entries.map((entry) => ({ entry, key: sortKeyOf(entry) })).sort((a, b) => compareKeys(a.key, b.key));
  const remaining = after === undefined ? sorted : sorted.filter(({ key }) => compareKeys(key, after) > 0);
  const page = remaining.slice(0, limit);
  const last = page[page.length - 1];
  return { entries: page.map(({ entry }) => entry), ...(remaining.length > limit && last ? { nextCursor: last.key } : {}) };
}

/**
 * A page of entries as a store answers it.
 *
 * @param page - The page.
 * @param objects - What the store says of the page's objects, in page order (an object gone since it was listed is left out).
 * @returns The listing page.
 */
export function objectPage(page: EntryPage, objects: readonly ListedObject[]): ObjectPage {
  return {
    objects,
    folders: page.entries.flatMap((entry) => (entry.kind === "folder" ? [entry.name] : [])),
    ...(page.nextCursor === undefined ? {} : { nextCursor: page.nextCursor }),
  };
}
