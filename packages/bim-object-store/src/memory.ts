// SPDX-License-Identifier: Apache-2.0
import { ObjectStoreUnavailable, ObjectTooLarge } from "./errors";
import { parseObjectKey } from "./object-key";
import type { ObjectInfo, ObjectStore } from "./object-store";
import { objectPage, pageOf, type FolderEntry } from "./paging";
import { err, ok } from "./result";
import { discard, readAll, streamOf } from "./streams";

/** A store held in memory, and how many objects it holds. */
export interface MemoryObjectStore extends ObjectStore {
  /** How many objects are stored. */
  readonly size: number;
}

/**
 * A store that keeps its objects in memory for as long as it is referenced
 * (tests, demos, one-off runs).
 *
 * @param now - The clock objects are stamped with.
 * @returns An empty store.
 */
export function memoryObjectStore(now: () => Date = () => new Date()): MemoryObjectStore {
  const objects = new Map<string, { readonly bytes: Uint8Array; readonly modifiedAt: string; readonly contentType: string | undefined }>();
  const infoOf = (key: string): ObjectInfo | null => {
    const stored = objects.get(key);
    if (!stored) return null;
    const info: ObjectInfo = { key, sizeBytes: stored.bytes.byteLength, modifiedAt: stored.modifiedAt };
    return stored.contentType === undefined ? info : { ...info, contentType: stored.contentType };
  };
  return {
    get size() {
      return objects.size;
    },
    async put(rawKey, body, options) {
      const key = parseObjectKey(rawKey);
      if (!key.ok) {
        await discard(body);
        return key;
      }
      if (options?.ifAbsent && objects.has(key.value)) {
        await discard(body);
        return ok({ existed: true });
      }
      let bytes: Uint8Array;
      try {
        // A copy the caller can't change afterwards (a Buffer's slice() would share its memory).
        bytes = new Uint8Array(body instanceof Uint8Array ? body : await readAll(body));
      } catch (cause) {
        return err(new ObjectStoreUnavailable("put", rawKey, "memory", "the bytes to store couldn't be read", cause));
      }
      // Checked again: another put may have stored the key while this one read its body.
      if (options?.ifAbsent && objects.has(key.value)) return ok({ existed: true });
      objects.set(key.value, { bytes, modifiedAt: now().toISOString(), contentType: options?.contentType });
      return ok({ existed: false });
    },
    async head(rawKey) {
      const key = parseObjectKey(rawKey);
      return !key.ok ? key : ok(infoOf(key.value));
    },
    async get(rawKey) {
      const key = parseObjectKey(rawKey);
      if (!key.ok) return key;
      const info = infoOf(key.value);
      const stored = objects.get(key.value);
      return ok(info && stored ? { info, body: streamOf(stored.bytes.slice()) } : null);
    },
    async getBytes(rawKey, options) {
      const key = parseObjectKey(rawKey);
      if (!key.ok) return key;
      const stored = objects.get(key.value);
      if (!stored) return ok(null);
      const max = options?.maxBytes;
      if (max !== undefined && stored.bytes.byteLength > max) return err(new ObjectTooLarge(rawKey, stored.bytes.byteLength, max));
      return ok(stored.bytes.slice());
    },
    async list(rawFolder, options) {
      const folder = rawFolder === "" ? ok("") : parseObjectKey(rawFolder);
      if (!folder.ok) return folder;
      const prefix = folder.value === "" ? "" : `${folder.value}/`;
      const names = new Map<string, FolderEntry>();
      for (const key of objects.keys()) {
        if (!key.startsWith(prefix)) continue;
        const rest = key.slice(prefix.length);
        const slash = rest.indexOf("/");
        const entry: FolderEntry = slash < 0 ? { kind: "object", name: rest } : { kind: "folder", name: rest.slice(0, slash) };
        names.set(`${entry.kind}:${entry.name}`, entry);
      }
      const page = pageOf([...names.values()], options);
      const listed = page.entries.flatMap((entry) => {
        const info = entry.kind === "object" ? infoOf(`${prefix}${entry.name}`) : null;
        return info ? [{ ...info, name: entry.name }] : [];
      });
      return ok(objectPage(page, listed));
    },
    async delete(rawKey) {
      const key = parseObjectKey(rawKey);
      if (!key.ok) return key;
      objects.delete(key.value);
      return ok(undefined);
    },
    async deletePrefix(rawFolder) {
      const folder = parseObjectKey(rawFolder);
      if (!folder.ok) return folder;
      const prefix = `${folder.value}/`;
      for (const key of [...objects.keys()]) if (key.startsWith(prefix)) objects.delete(key);
      return ok(undefined);
    },
  };
}
