// SPDX-License-Identifier: Apache-2.0
/**
 * An object store on a disk folder: each key is a file under the folder, its
 * segments the folders on the way. Node only.
 *
 * A write goes to a temporary file beside its target (`.partial-<id>`) and is
 * then moved into place in one step, so a reader never sees part of a file
 * and a failed write leaves its key as it was. A write-once put moves it
 * with a hard link, which fails when the key is already there, so of two
 * writers racing for one key exactly one wins. On a filesystem without hard
 * links (some network and mounted volumes) it claims the key by creating an
 * empty file there exclusively, then renames the written file over it: still
 * exactly one winner, but there, and only there, a reader can see the empty
 * claim for the moment between the two steps (never part of the bytes). A
 * rename that fails removes the claim, unless another put has replaced it
 * since; the check and the removal are two steps, so a put landing between
 * them is lost. A process killed mid-write can leave a `.partial-` file behind
 * (listings never show one, and no key may name one) or, without hard links,
 * an empty claim that write-once puts then treat as stored.
 *
 * The store follows no symbolic link below its folder (the folder itself may
 * be one): an operation whose path passes through a link fails, and listings
 * leave links out. Each operation checks before it acts, so a link made in
 * between is not caught; the folder is the server's own.
 *
 * A folder exists while something is in it on a bucket, but a disk store
 * keeps an emptied folder, and lists it, until `deletePrefix` removes it.
 */
import { createHash, randomUUID } from "node:crypto";
import { constants, createWriteStream } from "node:fs";
import { link as hardLink, lstat, mkdir, open, readdir, rename, rm, unlink, writeFile, type FileHandle } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";
import { pipeline } from "node:stream/promises";
import { pathToFileURL } from "node:url";
import { InvalidObjectKey, ObjectStoreUnavailable, ObjectTooLarge, type ObjectStoreOperation } from "./errors";
import { isObjectKey, parseObjectKey, type ObjectKey } from "./object-key";
import type { ListedObject, ObjectInfo, ObjectStore, StoredObject } from "./object-store";
import { objectPage, pageOf, type FolderEntry } from "./paging";
import { err, ok, type Result } from "./result";
import { concat, discard } from "./streams";

/** How a write in progress is named, beside its target. No key segment may start with it. */
const PARTIAL = ".partial";
/** Reserved folder under the store root for valid keys whose literal path exceeds OS limits (e.g. macOS PATH_MAX = 1024). */
const OVERFLOW_DIR = `${PARTIAL}-overflow`;
const BACKEND = "disk";
/** Safe per-segment UTF-8 byte ceiling across POSIX/APFS/ext4/NTFS. */
const MAX_SEGMENT_BYTES = 255;
/** Safe full-path UTF-8 byte ceiling per platform (leaving margin below macOS PATH_MAX = 1024, Windows MAX_PATH = 260, Linux PATH_MAX = 4096). */
const DEFAULT_MAX_PATH_BYTES = process.platform === "darwin" ? 1000 : process.platform === "win32" ? 240 : 4000;
/** Length of a staged partial file name (`/.partial-<uuid>`). */
const STAGED_PROBE_NAME = `${PARTIAL}-${"0".repeat(36)}`;

function keyHash(key: string): string {
  return createHash("sha256").update(key, "utf8").digest("hex");
}

function usesOverflow(base: string, key: ObjectKey, maxPathBytes: number): boolean {
  const segments = key.split("/");
  if (segments.some((segment) => Buffer.byteLength(segment, "utf8") > MAX_SEGMENT_BYTES)) return true;
  const literal = path.join(base, ...segments);
  const stagedProbe = path.join(path.dirname(literal), STAGED_PROBE_NAME);
  return Buffer.byteLength(literal, "utf8") > maxPathBytes || Buffer.byteLength(stagedProbe, "utf8") > maxPathBytes;
}

function physicalFileOf(base: string, key: ObjectKey, maxPathBytes = DEFAULT_MAX_PATH_BYTES): string {
  return usesOverflow(base, key, maxPathBytes)
    ? path.join(base, OVERFLOW_DIR, `${keyHash(key)}.bin`)
    : path.join(base, ...key.split("/"));
}
/**
 * Opens for reading without following a link at the last step, and without
 * waiting on a named pipe (where the platform has the flags; a regular file
 * reads the same either way).
 */
const READ_NO_FOLLOW = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

function errorCode(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "code" in error && typeof error.code === "string" ? error.code : undefined;
}
const isMissing = (error: unknown) => errorCode(error) === "ENOENT" || errorCode(error) === "ENOTDIR";
/** A filesystem that can't hard-link. (EXDEV is not one: a rename across devices fails too.) */
const noHardLinks = (error: unknown) => ["EPERM", "ENOTSUP", "EOPNOTSUPP", "ENOSYS"].includes(errorCode(error) ?? "");

function failed(operation: ObjectStoreOperation, key: string, cause: unknown) {
  const code = errorCode(cause);
  return err(new ObjectStoreUnavailable(operation, key, BACKEND, code ? `the disk answered ${code}` : "the disk refused", cause));
}
const throughLink = (operation: ObjectStoreOperation, key: string) => err(new ObjectStoreUnavailable(operation, key, BACKEND, "the path passes through a symbolic link, which the store doesn't follow"));
const folderInTheWay = (key: string) => err(new ObjectStoreUnavailable("put", key, BACKEND, "a folder is stored under that name"));
const notAFile = (key: string) => err(new ObjectStoreUnavailable("put", key, BACKEND, "something other than a file is stored under that name"));

/** A key this store can keep: a parsed key with no segment named like a write in progress. */
function diskKey(key: string): Result<ObjectKey, InvalidObjectKey> {
  const parsed = parseObjectKey(key);
  if (parsed.ok && parsed.value.split("/").some((segment) => segment.startsWith(PARTIAL))) {
    return err(new InvalidObjectKey(key, `names starting "${PARTIAL}" are kept for writes in progress`));
  }
  return parsed;
}

/**
 * The file:// link to where `key` is, or would be, kept by
 * `diskObjectStore(root)`: for a local server's download links.
 *
 * @param root - The store's folder.
 * @param key - The key.
 * @returns The file's URL, or `InvalidObjectKey` for a key no disk store accepts.
 */
export function diskFileUrl(root: string, key: string): Result<string, InvalidObjectKey> {
  const parsed = diskKey(key);
  return parsed.ok ? ok(pathToFileURL(physicalFileOf(path.resolve(root), parsed.value)).href) : parsed;
}

/** How a disk store reaches the filesystem, where a caller needs to choose. */
export interface DiskObjectStoreOptions {
  /** For readers that fall back to a different file on absence, report non-files and blocked paths as errors. */
  readonly rejectNonFileReads?: boolean;
  /** Makes the hard link a write-once put moves its file into place with (default: `fs.promises.link`). Tests pass one that fails, to take the path for filesystems without hard links. */
  readonly link?: (existingPath: string, newPath: string) => Promise<void>;
  /** Full physical path byte threshold above which valid keys spill into the internal overflow folder (defaults to platform limit). */
  readonly maxPathBytes?: number;
}

/** What is at a path, without following a link. */
type PathKind = "file" | "folder" | "none" | "other";

async function kindAt(full: string): Promise<PathKind> {
  try {
    const info = await lstat(full);
    return info.isFile() ? "file" : info.isDirectory() ? "folder" : "other";
  } catch (error) {
    if (isMissing(error)) return "none";
    throw error;
  }
}

/** What an exclusive create found at `target` when it failed EEXIST; any other failure is rethrown. */
async function taken(error: unknown, target: string): Promise<Exclude<PathKind, "none">> {
  if (errorCode(error) !== "EEXIST") throw error;
  const there = await kindAt(target);
  // Gone again between the attempt and the look: report it rather than guess.
  if (there === "none") throw error;
  return there;
}

/** The regular file at `full`, opened for reading without following a link, with its size; null when what is there isn't one. */
async function openFile(full: string): Promise<{ readonly handle: FileHandle; readonly info: { size: number; mtime: Date } } | null> {
  const handle = await open(full, READ_NO_FOLLOW);
  try {
    const info = await handle.stat();
    if (info.isFile()) return { handle, info };
  } catch (error) {
    await handle.close();
    throw error;
  }
  await handle.close();
  return null;
}

/** A whole open file, refusing one past `maxBytes` (checked again while reading, in case it grew). */
async function readUpTo(rawKey: string, handle: FileHandle, sizeBytes: number, maxBytes = Infinity): Promise<Result<Uint8Array, ObjectTooLarge>> {
  if (sizeBytes > maxBytes) return err(new ObjectTooLarge(rawKey, sizeBytes, maxBytes));
  const chunks: Uint8Array[] = [];
  let length = 0;
  for await (const chunk of handle.createReadStream({ autoClose: false })) {
    // SAFETY: a file read stream with no encoding yields Buffers.
    const bytes = chunk as Uint8Array;
    length += bytes.byteLength;
    if (length > maxBytes) return err(new ObjectTooLarge(rawKey, length, maxBytes));
    chunks.push(bytes);
  }
  return ok(concat(chunks, length));
}

/**
 * An object store on the folder `root` (made when first written to).
 *
 * @param root - The folder the store keeps its files in.
 * @param options - How it reaches the filesystem.
 * @returns The store.
 */
export function diskObjectStore(root: string, options: DiskObjectStoreOptions = {}): ObjectStore {
  const base = path.resolve(root);
  const link = options.link ?? hardLink;
  const maxPathBytes = options.maxPathBytes ?? DEFAULT_MAX_PATH_BYTES;
  const overflowDir = path.join(base, OVERFLOW_DIR);
  const literalOf = (key: ObjectKey) => path.join(base, ...key.split("/"));
  const isOverflow = (key: ObjectKey) => usesOverflow(base, key, maxPathBytes);
  const overflowBinOf = (key: ObjectKey) => path.join(overflowDir, `${keyHash(key)}.bin`);
  const overflowKeyOf = (key: ObjectKey) => path.join(overflowDir, `${keyHash(key)}.key`);
  const fileOf = (key: ObjectKey) => (isOverflow(key) ? overflowBinOf(key) : literalOf(key));
  const infoOf = (key: string, info: { size: number; mtime: Date }): ObjectInfo => ({ key, sizeBytes: info.size, modifiedAt: info.mtime.toISOString() });

  // Keep normal object-store semantics by default. A fallback reader needs to distinguish an
  // absent key from an existing directory, a special file or a non-directory parent.
  function nonFileRead(operation: "head" | "get", key: string) {
    return options.rejectNonFileReads ? nonFileError(operation, key) : ok(null);
  }
  function nonFileError(operation: "head" | "get", key: string) {
    return err(new ObjectStoreUnavailable(operation, key, BACKEND, "the path does not name a regular file"));
  }
  function readFailure(operation: "head" | "get", key: string, error: unknown) {
    const code = errorCode(error);
    if (code === "ENOENT") return ok(null);
    if (code === "ENOTDIR" || (operation === "get" && code === "EISDIR")) return nonFileRead(operation, key);
    return failed(operation, key, error);
  }

  /** Refuse links inside the root. On Windows a file used as a parent can
   * look like a missing child (ENOENT), so inspect the parent itself. */
  async function pathError(operation: ObjectStoreOperation, key: ObjectKey | "") {
    let at = base;
    const segments = key === "" ? [] : key.split("/");
    for (const [i, segment] of segments.entries()) {
      if (Buffer.byteLength(segment, "utf8") > MAX_SEGMENT_BYTES) break;
      at = path.join(at, segment);
      if (Buffer.byteLength(at, "utf8") > maxPathBytes) break;
      try {
        const info = await lstat(at);
        if (info.isSymbolicLink()) return throughLink(operation, key);
        if (i < segments.length - 1 && !info.isDirectory()) {
          if (operation === "put") return failed("put", key, Object.assign(new Error("file in the way"), { code: "EEXIST" }));
          if (options.rejectNonFileReads && (operation === "head" || operation === "get")) return nonFileError(operation, key);
        }
      } catch (error) {
        if (isMissing(error) || errorCode(error) === "ENAMETOOLONG") break;
        throw error;
      }
    }
    try {
      const ovInfo = await lstat(overflowDir);
      if (ovInfo.isSymbolicLink()) return throughLink(operation, key);
    } catch (error) {
      if (!isMissing(error)) throw error;
    }
    return null;
  }

  /** Read live overflow entries (`*.key` whose matching `*.bin` is a regular file). Returns empty when overflowDir doesn't exist. */
  async function readOverflowEntries(): Promise<Array<{ readonly key: string; readonly hash: string; readonly binPath: string; readonly keyPath: string }>> {
    let dirEntries;
    try {
      dirEntries = await readdir(overflowDir, { withFileTypes: true });
    } catch (error) {
      if (isMissing(error)) return [];
      throw error;
    }
    const out: Array<{ readonly key: string; readonly hash: string; readonly binPath: string; readonly keyPath: string }> = [];
    for (const entry of dirEntries) {
      if (!entry.isFile() || !entry.name.endsWith(".key")) continue;
      const hash = entry.name.slice(0, -4);
      const keyPath = path.join(overflowDir, entry.name);
      const binPath = path.join(overflowDir, `${hash}.bin`);
      try {
        const binInfo = await lstat(binPath);
        if (!binInfo.isFile()) continue;
        const metadata = await openFile(keyPath);
        if (!metadata) continue;
        try {
          const storedKey = await metadata.handle.readFile("utf8");
          // A misplaced sidecar must never relabel an object for listing or prefix deletion.
          const parsed = diskKey(storedKey);
          if (!parsed.ok || keyHash(parsed.value) !== hash || !isOverflow(parsed.value)) continue;
          out.push({ key: storedKey, hash, binPath, keyPath });
        } finally {
          await metadata.handle.close();
        }
      } catch (error) {
        if (!isMissing(error)) throw error;
      }
    }
    return out;
  }

  async function overflowConflict(folder: ObjectKey) {
    const prefix = `${folder}/`;
    for (const entry of await readOverflowEntries()) {
      if (entry.key.startsWith(prefix)) return folderInTheWay(folder);
      if (folder.startsWith(`${entry.key}/`)) return failed("put", folder, Object.assign(new Error("file in the way"), { code: "EEXIST" }));
    }
    return null;
  }

  async function writeOverflowKey(key: ObjectKey): Promise<void> {
    const keyPath = overflowKeyOf(key);
    if ((await kindAt(keyPath)) === "file") return;
    const stagedKey = path.join(overflowDir, `${PARTIAL}-k-${randomUUID()}`);
    try {
      await writeFile(stagedKey, key, { encoding: "utf8", flag: "wx" });
      await rename(stagedKey, keyPath);
    } finally {
      await rm(stagedKey, { force: true }).catch(() => undefined);
    }
  }

  /** Publish `staged` at `target` unless something is there: "placed", or what was found there. */
  async function placeOnce(staged: string, target: string): Promise<"placed" | Exclude<PathKind, "none">> {
    try {
      await link(staged, target);
      return "placed";
    } catch (error) {
      if (!noHardLinks(error)) return taken(error, target);
    }
    // No hard links here: claim the key exclusively, then rename over the claim (see the note at the top).
    let claim;
    try {
      const handle = await open(target, "wx");
      try {
        claim = await handle.stat();
      } finally {
        await handle.close();
      }
    } catch (error) {
      return taken(error, target);
    }
    try {
      await rename(staged, target);
      return "placed";
    } catch (error) {
      const there = await lstat(target).catch(() => null);
      if (there && there.dev === claim.dev && there.ino === claim.ino) await unlink(target).catch(() => undefined);
      throw error;
    }
  }

  /** What a put answers when `kind` is already stored under its key. */
  const answerFor = (rawKey: string, kind: Exclude<PathKind, "none">) =>
    kind === "file" ? ok({ existed: true }) : kind === "folder" ? folderInTheWay(rawKey) : notAFile(rawKey);

  return {
    async head(rawKey) {
      const key = diskKey(rawKey);
      if (!key.ok) return key;
      try {
        const error = await pathError("head", key.value);
        if (error) return error;
        const info = await lstat(fileOf(key.value));
        return info.isFile() ? ok(infoOf(key.value, info)) : nonFileRead("head", rawKey);
      } catch (error) {
        return readFailure("head", rawKey, error);
      }
    },

    async put(rawKey, body, putOptions) {
      const key = diskKey(rawKey);
      if (!key.ok) {
        await discard(body);
        return key;
      }
      const overflow = isOverflow(key.value);
      const target = overflow ? overflowBinOf(key.value) : literalOf(key.value);
      let staged: string | undefined;
      try {
        const error = await pathError("put", key.value);
        if (error) {
          await discard(body);
          return error;
        }
        const there = await kindAt(target);
        if (there !== "none" && (putOptions?.ifAbsent || there !== "file")) {
          await discard(body);
          return answerFor(rawKey, there);
        }
        const conflict = await overflowConflict(key.value);
        if (conflict) {
          await discard(body);
          return conflict;
        }
        await mkdir(path.dirname(target), { recursive: true });
        staged = path.join(path.dirname(target), `${PARTIAL}-${randomUUID()}`);
        if (body instanceof Uint8Array) await writeFile(staged, body, { flag: "wx" });
        // SAFETY: Node's web ReadableStream and the DOM lib's are the same runtime class; TypeScript sees two declarations.
        else await pipeline(Readable.fromWeb(body as NodeReadableStream<Uint8Array>), createWriteStream(staged, { flags: "wx" }));
        if (overflow) await writeOverflowKey(key.value);
        if (!putOptions?.ifAbsent) {
          await rename(staged, target);
          return ok({ existed: false });
        }
        const placed = await placeOnce(staged, target);
        return placed === "placed" ? ok({ existed: false }) : answerFor(rawKey, placed);
      } catch (error) {
        await discard(body);
        return failed("put", rawKey, error);
      } finally {
        // Only a file this put made. Already published or already failed: a leftover changes neither.
        if (staged !== undefined) await rm(staged, { force: true }).catch(() => undefined);
      }
    },

    async get(rawKey) {
      const key = diskKey(rawKey);
      if (!key.ok) return key;
      try {
        const error = await pathError("get", key.value);
        if (error) return error;
        const opened = await openFile(fileOf(key.value));
        if (!opened) return nonFileRead("get", rawKey);
        // SAFETY: Node's web ReadableStream and the DOM lib's are the same runtime class; TypeScript sees two declarations.
        const body = Readable.toWeb(opened.handle.createReadStream()) as ReadableStream<Uint8Array>;
        const stored: StoredObject = { info: infoOf(key.value, opened.info), body };
        return ok(stored);
      } catch (error) {
        return readFailure("get", rawKey, error);
      }
    },

    async getBytes(rawKey, getOptions) {
      const key = diskKey(rawKey);
      if (!key.ok) return key;
      try {
        const error = await pathError("get", key.value);
        if (error) return error;
        const opened = await openFile(fileOf(key.value));
        if (!opened) return nonFileRead("get", rawKey);
        try {
          return await readUpTo(rawKey, opened.handle, opened.info.size, getOptions?.maxBytes);
        } finally {
          await opened.handle.close();
        }
      } catch (error) {
        return readFailure("get", rawKey, error);
      }
    },

    async list(rawFolder, listOptions) {
      let folder: ObjectKey | null = null;
      if (rawFolder !== "") {
        const parsed = diskKey(rawFolder);
        if (!parsed.ok) return parsed;
        folder = parsed.value;
      }
      const dir = folder === null ? base : literalOf(folder);
      const prefix = folder === null ? "" : `${folder}/`;
      const canReadLiteralDir =
        folder === null ||
        (!folder.split("/").some((segment) => Buffer.byteLength(segment, "utf8") > MAX_SEGMENT_BYTES) &&
          Buffer.byteLength(dir, "utf8") <= maxPathBytes);
      try {
        const error = await pathError("list", folder ?? "");
        if (error) return error;
        const entries: FolderEntry[] = [];
        const seenObjects = new Set<string>();
        const seenFolders = new Set<string>();
        const overflowObjectPaths = new Map<string, string>();
        // Links and anything else that is neither a file nor a folder are left out.
        if (canReadLiteralDir) {
          try {
            for (const entry of await readdir(dir, { withFileTypes: true })) {
              // The whole key, not just the name: a file the store couldn't open again isn't listed.
              if (entry.name.startsWith(PARTIAL) || !isObjectKey(`${prefix}${entry.name}`)) continue;
              if (entry.isFile()) {
                entries.push({ kind: "object", name: entry.name });
                seenObjects.add(entry.name);
              } else if (entry.isDirectory()) {
                entries.push({ kind: "folder", name: entry.name });
                seenFolders.add(entry.name);
              }
            }
          } catch (error) {
            if (!isMissing(error) && errorCode(error) !== "ENAMETOOLONG") throw error;
          }
        }
        for (const item of await readOverflowEntries()) {
          if (!isObjectKey(item.key)) continue;
          if (prefix !== "" && !item.key.startsWith(prefix)) continue;
          const rest = item.key.slice(prefix.length);
          if (rest.length === 0) continue;
          const slash = rest.indexOf("/");
          if (slash === -1) {
            if (!seenObjects.has(rest)) {
              entries.push({ kind: "object", name: rest });
              seenObjects.add(rest);
              overflowObjectPaths.set(rest, item.binPath);
            }
          } else {
            const sub = rest.slice(0, slash);
            if (!seenFolders.has(sub)) {
              entries.push({ kind: "folder", name: sub });
              seenFolders.add(sub);
            }
          }
        }
        const page = pageOf(entries, listOptions);
        const objects: ListedObject[] = [];
        for (const entry of page.entries) {
          if (entry.kind !== "object") continue;
          try {
            const full = overflowObjectPaths.get(entry.name) ?? path.join(dir, entry.name);
            const info = await lstat(full);
            if (info.isFile()) objects.push({ ...infoOf(`${prefix}${entry.name}`, info), name: entry.name });
          } catch (error) {
            if (!isMissing(error)) throw error;
          }
        }
        return ok(objectPage(page, objects));
      } catch (error) {
        return isMissing(error) ? ok({ objects: [], folders: [] }) : failed("list", rawFolder, error);
      }
    },

    async delete(rawKey) {
      const key = diskKey(rawKey);
      if (!key.ok) return key;
      const overflow = isOverflow(key.value);
      const file = overflow ? overflowBinOf(key.value) : literalOf(key.value);
      try {
        const error = await pathError("delete", key.value);
        if (error) return error;
        if ((await kindAt(file)) === "file") await unlink(file);
        if (overflow) await rm(overflowKeyOf(key.value), { force: true });
        return ok(undefined);
      } catch (error) {
        return isMissing(error) ? ok(undefined) : failed("delete", rawKey, error);
      }
    },

    async deletePrefix(rawFolder) {
      const folder = diskKey(rawFolder);
      if (!folder.ok) return folder;
      const dir = literalOf(folder.value);
      const canTouchLiteralDir =
        !folder.value.split("/").some((segment) => Buffer.byteLength(segment, "utf8") > MAX_SEGMENT_BYTES) &&
        Buffer.byteLength(dir, "utf8") <= maxPathBytes;
      try {
        const error = await pathError("deletePrefix", folder.value);
        if (error) return error;
        // Only what is under the folder: a file named like it is a different key.
        if (canTouchLiteralDir && (await kindAt(dir)) === "folder") await rm(dir, { recursive: true, force: true });
        const prefix = `${folder.value}/`;
        for (const item of await readOverflowEntries()) {
          if (!item.key.startsWith(prefix)) continue;
          await rm(item.binPath, { force: true });
          await rm(item.keyPath, { force: true });
        }
        return ok(undefined);
      } catch (error) {
        return failed("deletePrefix", rawFolder, error);
      }
    },
  };
}
