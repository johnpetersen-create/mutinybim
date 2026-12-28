import { access, constants, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { LibraryFileSystem } from "./file-provider";
import { figureFileName, readFigureList, type FigureList } from "./items/figure-list";

const DENIED = new Set(["ENOENT", "EACCES", "EPERM", "EROFS"]);

/** null when writable; the denial's code otherwise. Other errors throw. */
async function accessCode(path: string): Promise<string | null> {
  try {
    await access(path, constants.W_OK);
    return null;
  } catch (err) {
    if (err instanceof Error && "code" in err && typeof err.code === "string" && DENIED.has(err.code)) return err.code;
    throw err;
  }
}

/** `LibraryFileSystem` over Node's file system, for the standalone server and desktop hosts. */
export function nodeLibraryFileSystem(): LibraryFileSystem {
  return {
    readText: (path) => readFile(path, "utf8"),
    listDir: (path) => readdir(path),
    writeText: (path, text) => writeFile(path, text, "utf8"),
    /** An existing file or folder: whether it is writable. A file not created yet: whether its folder is. */
    async canWrite(path) {
      const code = await accessCode(path);
      if (code === "ENOENT") return (await accessCode(dirname(path))) === null;
      return code === null;
    },
  };
}

const unlessMissing = <T>(read: Promise<T>): Promise<T | null> => read.catch((err: unknown) => {
  if (typeof err === "object" && err !== null && "code" in err && err.code === "ENOENT") return null;
  throw err;
});

/** A folder of figures to offer: their files, each named by its digest, and maybe a list of its own, `figures.json`. */
export function figureFolder(dir: string): { list(): Promise<FigureList | null>; get(digest: string): Promise<Uint8Array | null>; has(digest: string): Promise<boolean> } {
  const listFile = join(dir, "figures.json");
  const fileOf = (digest: string) => (/^sha384:[0-9a-f]{96}$/.test(digest) ? join(dir, figureFileName(digest)) : null);
  return {
    async list() {
      const text = await unlessMissing(readFile(listFile, "utf8"));
      return text === null ? null : readFigureList(text, listFile);
    },
    async get(digest) {
      const file = fileOf(digest);
      const bytes = file === null ? null : await unlessMissing(readFile(file));
      return bytes && new Uint8Array(bytes);
    },
    async has(digest) {
      const file = fileOf(digest);
      return file !== null && (await unlessMissing(stat(file)))?.isFile() === true;
    },
  };
}

/**
 * The files of the people MutinyBIM offers (`PEOPLE`), which come with it, and
 * then those of `more`. A file is named by what is in it, so it never matters
 * which of the two has it. Ours are asked first: they are on this disk.
 */
export function withPeople(more?: { get(digest: string): Promise<Uint8Array | null>; has?(digest: string): Promise<boolean> }): { get(digest: string): Promise<Uint8Array | null>; has(digest: string): Promise<boolean> } {
  const ours = figureFolder(fileURLToPath(new URL("../figures", import.meta.url)));
  return {
    get: async (digest) => await ours.get(digest) ?? await more?.get(digest) ?? null,
    has: async (digest) => await ours.has(digest) || (more?.has ? await more.has(digest) : Boolean(await more?.get(digest))),
  };
}
