// SPDX-License-Identifier: Apache-2.0
import fs, { type FileHandle } from "node:fs/promises";
import { timedWork } from "@permitzip/bim-kernel/work-clock";

/**
 * Reads a saved JSON file a piece at a time.
 *
 * A string holds at most about 512 million characters and `readFile` refuses
 * 2 GiB, so `JSON.parse(await readFile(file, "utf8"))` can't read back a file
 * that was written in parts. Here only one piece at a time is ever a string.
 */

/** The objects and lists read member by member. Everything else is one piece. `*` stands for every key. */
export interface JsonSplit {
  readonly [key: string]: JsonSplit;
}

/** Bytes read at once. Other work runs between two reads. */
const CHUNK = 1024 * 1024;

const QUOTE = 0x22, BACKSLASH = 0x5c, COMMA = 0x2c, COLON = 0x3a;
const OPEN_OBJECT = 0x7b, CLOSE_OBJECT = 0x7d, OPEN_LIST = 0x5b, CLOSE_LIST = 0x5d;
const isSpace = (byte: number | undefined) => byte === 0x20 || byte === 0x0a || byte === 0x0d || byte === 0x09;

/** Where a value that began in an earlier chunk stands. */
interface Inside {
  depth: number;
  quoted: boolean;
  escaped: boolean;
}

/** The end of a number, true, false or null: it goes on until something else begins. -1 when that is past this chunk. */
function endOfPlain(chunk: Buffer, from: number): number {
  for (let i = from; i < chunk.length; i += 1) {
    const byte = chunk[i];
    if (byte === COMMA || byte === CLOSE_OBJECT || byte === CLOSE_LIST || isSpace(byte)) return i;
  }
  return -1;
}

/** The end of a text, object or list; -1 when that is past this chunk. Every byte of a large file passes here, so nothing is called per byte. */
function endOfNested(chunk: Buffer, from: number, inside: Inside): number {
  const { length } = chunk;
  let { depth, quoted } = inside;
  let i = from;
  if (inside.escaped && i < length) {
    inside.escaped = false;
    i += 1;
  }
  while (i < length) {
    if (quoted) {
      let byte: number | undefined;
      while (i < length && (byte = chunk[i]) !== QUOTE && byte !== BACKSLASH) i += 1;
      if (i >= length) break;
      i += 1;
      if (byte === BACKSLASH) {
        if (i >= length) inside.escaped = true;
        i += 1;
        continue;
      }
      quoted = false;
      if (depth === 0) return i;
      continue;
    }
    const byte = chunk[i];
    i += 1;
    if (byte === QUOTE) quoted = true;
    else if (byte === OPEN_OBJECT || byte === OPEN_LIST) depth += 1;
    else if ((byte === CLOSE_OBJECT || byte === CLOSE_LIST) && (depth -= 1) === 0) return i;
  }
  inside.depth = depth;
  inside.quoted = quoted;
  return -1;
}

class JsonBytes {
  private chunk: Buffer = Buffer.alloc(0);
  private at = 0;
  /** Where in the file the chunk after this one starts. */
  private position = 0;

  /** `file` only names it in words. */
  constructor(private readonly handle: FileHandle, private readonly file: string, private readonly chunkBytes: number) {}

  /** The next chunk; false at the end of the file. */
  private async more(): Promise<boolean> {
    const chunk = Buffer.allocUnsafe(this.chunkBytes);
    const { bytesRead } = await this.handle.read(chunk, 0, chunk.length, this.position);
    this.chunk = chunk.subarray(0, bytesRead);
    this.at = 0;
    this.position += bytesRead;
    return bytesRead > 0;
  }

  damaged(): Error {
    return new SyntaxError(`${this.file} is not complete JSON: it stops making sense at byte ${this.position - this.chunk.length + this.at}.`);
  }

  /** The next byte that isn't a space, not taken; undefined at the end of the file. */
  async peek(): Promise<number | undefined> {
    for (;;) {
      while (this.at < this.chunk.length) {
        const byte = this.chunk[this.at];
        if (!isSpace(byte)) return byte;
        this.at += 1;
      }
      if (!await this.more()) return undefined;
    }
  }

  async take(byte: number): Promise<void> {
    if (await this.peek() !== byte) throw this.damaged();
    this.at += 1;
  }

  /** Passes over the next value, whatever it is, and gives its bytes to `keep`. */
  private async pass(keep?: (bytes: Buffer) => void): Promise<void> {
    const first = await this.peek();
    if (first === undefined) throw this.damaged();
    const plain = first !== QUOTE && first !== OPEN_OBJECT && first !== OPEN_LIST;
    const inside: Inside = { depth: 0, quoted: false, escaped: false };
    for (;;) {
      const { chunk, at } = this;
      const end = plain ? endOfPlain(chunk, at) : endOfNested(chunk, at, inside);
      this.at = end < 0 ? chunk.length : end;
      keep?.(chunk.subarray(at, this.at));
      if (end >= 0) return;
      if (await this.more()) continue;
      if (plain) return;
      throw this.damaged();
    }
  }

  skip(): Promise<void> {
    return this.pass();
  }

  /** Passes over the next value and says how many bytes it takes. */
  async size(): Promise<number> {
    let total = 0;
    await this.pass((bytes) => { total += bytes.length; });
    return total;
  }

  /** The next value, read as one string. */
  async value(): Promise<unknown> {
    const parts: Buffer[] = [];
    await this.pass((bytes) => { parts.push(bytes); });
    // Most pieces lie within one chunk, and need no copy.
    const only = parts.length === 1 ? parts[0] : undefined;
    return timedWork("parse a saved model", undefined, (): unknown => JSON.parse((only ?? Buffer.concat(parts)).toString("utf8")));
  }

  /** Every member of the object that comes next. `read` takes the member's value, or answers "stop" to leave it as the next value. */
  async members(read: (key: string) => Promise<void | "stop">): Promise<void> {
    await this.take(OPEN_OBJECT);
    if (await this.peek() === CLOSE_OBJECT) return this.take(CLOSE_OBJECT);
    for (;;) {
      if (await this.peek() !== QUOTE) throw this.damaged();
      const key = String(await this.value());
      await this.take(COLON);
      if (await read(key) === "stop") return;
      if (await this.peek() === CLOSE_OBJECT) return this.take(CLOSE_OBJECT);
      await this.take(COMMA);
    }
  }

  /** Every item of the list that comes next. `read` takes the item. */
  async items(read: () => Promise<void>): Promise<void> {
    await this.take(OPEN_LIST);
    if (await this.peek() === CLOSE_LIST) return this.take(CLOSE_LIST);
    for (;;) {
      await read();
      if (await this.peek() === CLOSE_LIST) return this.take(CLOSE_LIST);
      await this.take(COMMA);
    }
  }

  async end(): Promise<void> {
    if (await this.peek() !== undefined) throw this.damaged();
  }
}

export interface ReadSavedJsonOptions {
  /** Sees each piece as it is read; what it returns takes the piece's place. */
  readonly piece?: (value: unknown) => unknown;
  /** Validate these members but retain only the presence of the key. The root object has depth zero. */
  readonly discard?: (key: string, depth: number) => boolean;
  /** Waited for after each piece, including the last. Reading ends if it throws. */
  readonly between?: () => Promise<void>;
  /** Bytes read at once, for tests. */
  readonly chunkBytes?: number;
}

/** What `JSON.parse` makes of the whole file, read piece by piece where `split` says. A file already open is left open. */
export async function readSavedJson(file: string | FileHandle, split: JsonSplit, { piece = (value) => value, discard, between, chunkBytes = CHUNK }: ReadSavedJsonOptions = {}): Promise<unknown> {
  const named = typeof file === "string";
  const handle = named ? await fs.open(file, "r") : file;
  try {
    const bytes = new JsonBytes(handle, named ? file : "The saved file", chunkBytes);
    const readPiece = async (): Promise<unknown> => {
      const value = piece(await bytes.value());
      if (between) await between();
      return value;
    };
    const read = async (parts: JsonSplit | undefined, depth = 0, keep = true): Promise<unknown> => {
      const first = parts && await bytes.peek();
      if (first === OPEN_LIST) {
        const list: unknown[] = [];
        await bytes.items(async () => {
          const item = await readPiece();
          if (keep) list.push(item);
        });
        return list;
      }
      if (!parts || first !== OPEN_OBJECT) return readPiece();
      const members: [string, unknown][] = [];
      await bytes.members(async (key) => {
        const retain = keep && !discard?.(key, depth);
        const value = await read(Object.hasOwn(parts, key) ? parts[key] : parts["*"], depth + 1, retain);
        if (keep) members.push([key, retain ? value : undefined]);
      });
      return Object.fromEntries(members);
    };
    const whole = await read(split);
    await bytes.end();
    return whole;
  } finally { if (named) await handle.close(); }
}

/**
 * The one value the keys of `inside` lead to; nothing after it is read. A
 * file without the first key is the value itself. Undefined when a later key is missing.
 */
export async function readInsideSavedJson(file: string, inside: readonly string[], chunkBytes = CHUNK): Promise<unknown> {
  const handle = await fs.open(file, "r");
  try {
    const bytes = new JsonBytes(handle, file, chunkBytes);
    for (const [i, wanted] of inside.entries()) {
      // A save may have replaced the path since we opened it. Rewind the same file for a bare model.
      if (!await goTo(bytes, wanted)) return i === 0 ? await readSavedJson(handle, {}, { chunkBytes }) : undefined;
    }
    return await bytes.value();
  } finally { await handle.close(); }
}

/** Bytes the value the keys of `inside` lead to takes in the file; nothing is parsed. Null when there is no such value. */
export async function savedJsonSize(file: string, inside: readonly string[]): Promise<number | null> {
  const handle = await fs.open(file, "r");
  try {
    const bytes = new JsonBytes(handle, file, CHUNK);
    for (const wanted of inside) if (!await goTo(bytes, wanted)) return null;
    return await bytes.size();
  } finally { await handle.close(); }
}

/** Stops before the value of `wanted` in the object that comes next. */
async function goTo(bytes: JsonBytes, wanted: string): Promise<boolean> {
  if (await bytes.peek() !== OPEN_OBJECT) return false;
  let found = false;
  await bytes.members(async (key) => {
    found = key === wanted;
    return found ? "stop" : bytes.skip();
  });
  return found;
}
