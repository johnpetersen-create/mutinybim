// SPDX-License-Identifier: Apache-2.0
import type { ObjectStoreError } from "./errors";
import type { ListedObject, ObjectListing, ObjectStore } from "./object-store";
import { ok, type Result } from "./result";

/**
 * Everything directly under a folder, read page by page.
 *
 * @param store - The store to list.
 * @param folder - The folder (`""` for the store's top).
 * @returns Every object and folder name under it in key order, or the failure of the page that couldn't be read.
 */
export async function listFolder(store: ObjectStore, folder: string): Promise<Result<ObjectListing, ObjectStoreError>> {
  const objects: ListedObject[] = [];
  const folders: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await store.list(folder, cursor === undefined ? {} : { cursor });
    if (!page.ok) return page;
    objects.push(...page.value.objects);
    folders.push(...page.value.folders);
    cursor = page.value.nextCursor;
  } while (cursor !== undefined);
  return ok({ objects, folders });
}
