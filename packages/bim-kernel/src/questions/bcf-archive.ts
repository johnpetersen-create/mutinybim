// SPDX-License-Identifier: Apache-2.0

/**
 * Reads a BCF file's ZIP container from untrusted bytes (#2273). Pure
 * TypeScript, no clock, no file system: the same bytes give the same entries
 * in a browser, a script runner and Node.
 *
 * Every limit is checked before the work it guards: the archive's size, the
 * number of entries, each entry's declared and actual unpacked size, and the
 * total unpacked. Entry names are checked as paths: an absolute name, a drive
 * letter, a backslash, a `..` or `.` segment, a control character or a name
 * given twice is refused for that entry and named, never followed. Stored
 * (method 0) and DEFLATE (method 8) entries are read; anything else, an
 * encrypted entry or a ZIP64 archive is named as unreadable.
 *
 * An entry that can't be read is listed in `problems` with why, and the rest
 * of the archive is still read. Only a container that isn't a ZIP at all
 * throws.
 */

/** Limits on what one BCF file may unpack to. */
export const BCF_ARCHIVE_LIMITS = {
  /** The file itself. */
  maxArchiveBytes: 8 * 1024 * 1024,
  /** Entries in the central directory, folders included. */
  maxEntries: 2000,
  /** One entry unpacked (markup, viewpoint or snapshot). */
  maxEntryBytes: 4 * 1024 * 1024,
  /** Every entry unpacked, together. */
  maxTotalBytes: 32 * 1024 * 1024,
  /** Characters in one entry name. */
  maxNameLength: 260,
} as const;

export interface BcfArchiveRead {
  /** Readable file entries by name (folders are not listed). */
  readonly entries: ReadonlyMap<string, Uint8Array>;
  /** Entries that couldn't be read, each with why. */
  readonly problems: readonly string[];
}

/** A ZIP that can't be read at all (not a ZIP, too big, cut short). */
export class BcfArchiveError extends Error {}

const SIG_LOCAL = 0x04034b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_END = 0x06054b50;

let crcTable: Uint32Array | undefined;
function crc32(bytes: Uint8Array): number {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (const byte of bytes) crc = (crcTable[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/** Why an entry name isn't a safe relative path inside the archive, or null when it is. */
export function bcfEntryNameProblem(name: string): string | null {
  if (name.length === 0) return "it has no name";
  if (name.length > BCF_ARCHIVE_LIMITS.maxNameLength) return `its name is longer than ${BCF_ARCHIVE_LIMITS.maxNameLength} characters`;
  if (/[\u0000-\u001f\u007f]/.test(name)) return "its name has a control character";
  if (name.includes("\\")) return "its name has a backslash";
  if (name.startsWith("/")) return "its name is an absolute path";
  if (/^[A-Za-z]:/.test(name)) return "its name starts with a drive letter";
  const segments = name.replace(/\/$/, "").split("/");
  if (segments.some((s) => s === ".." || s === ".")) return "its name has a \"..\" or \".\" segment";
  if (segments.some((s) => s === "")) return "its name has an empty segment";
  return null;
}

const quoted = (name: string): string => JSON.stringify(name.length > 80 ? `${name.slice(0, 79)}…` : name);

/** The entries of a BCF ZIP, read from its central directory. Throws only when the bytes aren't a readable ZIP container. */
export function readBcfArchive(bytes: Uint8Array): BcfArchiveRead {
  if (!(bytes instanceof Uint8Array)) throw new BcfArchiveError("A BCF file is bytes (a Uint8Array).");
  if (bytes.length > BCF_ARCHIVE_LIMITS.maxArchiveBytes) throw new BcfArchiveError(`The file is ${bytes.length} bytes; a BCF file read here is at most ${BCF_ARCHIVE_LIMITS.maxArchiveBytes} bytes.`);
  if (bytes.length < 22) throw new BcfArchiveError("The file is too short to be a ZIP, so it isn't a BCF file.");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // The end record is the last 22 bytes plus a comment of at most 65535.
  let end = -1;
  for (let at = bytes.length - 22; at >= Math.max(0, bytes.length - 22 - 0xffff); at--) {
    if (view.getUint32(at, true) === SIG_END && at + 22 + view.getUint16(at + 20, true) === bytes.length) {
      end = at;
      break;
    }
  }
  if (end < 0) throw new BcfArchiveError("The file has no ZIP directory, so it isn't a BCF file (or it was cut short).");
  const count = view.getUint16(end + 10, true);
  const dirSize = view.getUint32(end + 12, true);
  const dirAt = view.getUint32(end + 16, true);
  if (count === 0xffff || dirSize === 0xffffffff || dirAt === 0xffffffff) throw new BcfArchiveError("The file is a ZIP64 archive, which isn't read here. Save the BCF file again as an ordinary ZIP.");
  if (view.getUint16(end + 4, true) !== 0 || view.getUint16(end + 6, true) !== 0 || view.getUint16(end + 8, true) !== count) throw new BcfArchiveError("The file is a ZIP split across several parts, which isn't read here.");
  if (count > BCF_ARCHIVE_LIMITS.maxEntries) throw new BcfArchiveError(`The file has ${count} entries; a BCF file read here has at most ${BCF_ARCHIVE_LIMITS.maxEntries}.`);
  if (dirAt + dirSize > end) throw new BcfArchiveError("The ZIP directory points outside the file, so the file is damaged.");

  const decoder = new TextDecoder("utf-8", { fatal: false });
  const entries = new Map<string, Uint8Array>();
  const seen = new Set<string>();
  const problems: string[] = [];
  let total = 0;
  let at = dirAt;
  for (let i = 0; i < count; i++) {
    if (at + 46 > end || view.getUint32(at, true) !== SIG_CENTRAL) throw new BcfArchiveError(`The ZIP directory is damaged at entry ${i + 1} of ${count}.`);
    const flags = view.getUint16(at + 8, true);
    const method = view.getUint16(at + 10, true);
    const crc = view.getUint32(at + 16, true);
    const packed = view.getUint32(at + 20, true);
    const size = view.getUint32(at + 24, true);
    const nameLength = view.getUint16(at + 28, true);
    const extraLength = view.getUint16(at + 30, true);
    const commentLength = view.getUint16(at + 32, true);
    const localAt = view.getUint32(at + 42, true);
    if (at + 46 + nameLength + extraLength + commentLength > end) throw new BcfArchiveError(`The ZIP directory is damaged at entry ${i + 1} of ${count}.`);
    const name = decoder.decode(bytes.subarray(at + 46, at + 46 + nameLength));
    at += 46 + nameLength + extraLength + commentLength;

    const nameProblem = bcfEntryNameProblem(name);
    if (nameProblem) {
      problems.push(`Entry ${quoted(name)} was not read: ${nameProblem}.`);
      continue;
    }
    const key = name.toLowerCase();
    if (seen.has(key)) {
      problems.push(`Entry ${quoted(name)} was not read: the archive names it twice (letter case aside).`);
      continue;
    }
    seen.add(key);
    if (name.endsWith("/")) continue;
    if (flags & 0x1) {
      problems.push(`Entry ${quoted(name)} was not read: it is encrypted.`);
      continue;
    }
    if (method !== 0 && method !== 8) {
      problems.push(`Entry ${quoted(name)} was not read: it is packed with ZIP method ${method}; only stored and DEFLATE entries are read.`);
      continue;
    }
    if (size > BCF_ARCHIVE_LIMITS.maxEntryBytes) {
      problems.push(`Entry ${quoted(name)} was not read: it unpacks to ${size} bytes, over the ${BCF_ARCHIVE_LIMITS.maxEntryBytes}-byte limit for one entry.`);
      continue;
    }
    if (total + size > BCF_ARCHIVE_LIMITS.maxTotalBytes) {
      problems.push(`Entry ${quoted(name)} was not read: the archive would unpack to more than ${BCF_ARCHIVE_LIMITS.maxTotalBytes} bytes.`);
      continue;
    }
    if (localAt + 30 > bytes.length || view.getUint32(localAt, true) !== SIG_LOCAL) {
      problems.push(`Entry ${quoted(name)} was not read: its data isn't where the ZIP directory says.`);
      continue;
    }
    const dataAt = localAt + 30 + view.getUint16(localAt + 26, true) + view.getUint16(localAt + 28, true);
    if (dataAt + packed > bytes.length) {
      problems.push(`Entry ${quoted(name)} was not read: its data runs past the end of the file.`);
      continue;
    }
    // Charge the bounded work before decoding. Neither a damaged DEFLATE
    // stream nor a failed checksum gives that budget back.
    total += size;
    const raw = bytes.subarray(dataAt, dataAt + packed);
    let data: Uint8Array;
    try {
      data = method === 0 ? raw : inflateRaw(raw, size);
    } catch (err) {
      problems.push(`Entry ${quoted(name)} was not read: ${err instanceof Error ? err.message : String(err)}.`);
      continue;
    }
    if (data.length !== size) {
      problems.push(`Entry ${quoted(name)} was not read: it unpacked to ${data.length} bytes, not the ${size} the ZIP directory says.`);
      continue;
    }
    if (crc32(data) !== crc) {
      problems.push(`Entry ${quoted(name)} was not read: its checksum doesn't match, so it is damaged.`);
      continue;
    }
    entries.set(name, data);
  }
  return { entries, problems };
}

// ---------------------------------------------------------------------------
// DEFLATE (RFC 1951) decoder. Writes at most `limit` bytes: an entry that
// would unpack to more is refused before the extra bytes are made.

const LENGTH_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const LENGTH_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const DIST_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
const DIST_EXTRA = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
const CODE_LENGTH_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

interface Huffman {
  /** Codes per bit length (1..15). */
  readonly counts: Uint16Array;
  /** Symbols in canonical order. */
  readonly symbols: Uint16Array;
}

function huffman(lengths: ArrayLike<number>, n: number): Huffman {
  const counts = new Uint16Array(16);
  for (let i = 0; i < n; i++) {
    const len = lengths[i] ?? 0;
    counts[len] = (counts[len] ?? 0) + 1;
  }
  counts[0] = 0;
  let left = 1;
  for (let len = 1; len < 16; len++) {
    left = left * 2 - (counts[len] ?? 0);
    if (left < 0) throw new Error("its DEFLATE data has an over-full code table, so it is damaged");
  }
  const offsets = new Uint16Array(16);
  for (let len = 1; len < 15; len++) offsets[len + 1] = (offsets[len] ?? 0) + (counts[len] ?? 0);
  const symbols = new Uint16Array(n);
  for (let i = 0; i < n; i++) {
    const len = lengths[i] ?? 0;
    if (len === 0) continue;
    const slot = offsets[len] ?? 0;
    symbols[slot] = i;
    offsets[len] = slot + 1;
  }
  return { counts, symbols };
}

function inflateRaw(input: Uint8Array, limit: number): Uint8Array {
  const out = new Uint8Array(limit);
  let outAt = 0;
  let pos = 0;
  let bitBuf = 0;
  let bitCount = 0;
  const cut = (): never => {
    throw new Error("its DEFLATE data ends early, so it is damaged");
  };
  const bits = (need: number): number => {
    while (bitCount < need) {
      if (pos >= input.length) cut();
      bitBuf |= (input[pos++] ?? 0) << bitCount;
      bitCount += 8;
    }
    const v = bitBuf & ((1 << need) - 1);
    bitBuf >>>= need;
    bitCount -= need;
    return v;
  };
  const decode = (h: Huffman): number => {
    let code = 0;
    let first = 0;
    let index = 0;
    for (let len = 1; len < 16; len++) {
      code |= bits(1);
      const count = h.counts[len] ?? 0;
      if (code - count < first) return h.symbols[index + (code - first)] ?? 0;
      index += count;
      first = (first + count) << 1;
      code <<= 1;
    }
    throw new Error("its DEFLATE data has a code that isn't in its table, so it is damaged");
  };
  const tooBig = (): never => {
    throw new Error(`it unpacks to more than the ${limit} bytes the ZIP directory says`);
  };
  let fixedLit: Huffman | undefined;
  let fixedDist: Huffman | undefined;
  let last = 0;
  while (!last) {
    last = bits(1);
    const type = bits(2);
    if (type === 0) {
      bitBuf = 0;
      bitCount = 0;
      if (pos + 4 > input.length) cut();
      const len = (input[pos] ?? 0) | ((input[pos + 1] ?? 0) << 8);
      const nlen = (input[pos + 2] ?? 0) | ((input[pos + 3] ?? 0) << 8);
      pos += 4;
      if ((len ^ 0xffff) !== nlen) throw new Error("its DEFLATE data has a stored block of the wrong length, so it is damaged");
      if (pos + len > input.length) cut();
      if (outAt + len > limit) tooBig();
      out.set(input.subarray(pos, pos + len), outAt);
      outAt += len;
      pos += len;
      continue;
    }
    let lit: Huffman;
    let dist: Huffman;
    if (type === 1) {
      if (!fixedLit || !fixedDist) {
        const l = new Uint8Array(288);
        l.fill(8, 0, 144);
        l.fill(9, 144, 256);
        l.fill(7, 256, 280);
        l.fill(8, 280, 288);
        fixedLit = huffman(l, 288);
        fixedDist = huffman(new Uint8Array(30).fill(5), 30);
      }
      lit = fixedLit;
      dist = fixedDist;
    } else if (type === 2) {
      const nlen = bits(5) + 257;
      const ndist = bits(5) + 1;
      const ncode = bits(4) + 4;
      if (nlen > 286 || ndist > 30) throw new Error("its DEFLATE data has too many codes, so it is damaged");
      const codeLengths = new Uint8Array(19);
      for (let i = 0; i < ncode; i++) codeLengths[CODE_LENGTH_ORDER[i] ?? 0] = bits(3);
      const lencode = huffman(codeLengths, 19);
      const lengths = new Uint8Array(nlen + ndist);
      for (let i = 0; i < nlen + ndist; ) {
        const sym = decode(lencode);
        if (sym < 16) lengths[i++] = sym;
        else {
          let repeat: number;
          let value = 0;
          if (sym === 16) {
            if (i === 0) throw new Error("its DEFLATE data repeats a code length before the first, so it is damaged");
            value = lengths[i - 1] ?? 0;
            repeat = 3 + bits(2);
          } else if (sym === 17) repeat = 3 + bits(3);
          else repeat = 11 + bits(7);
          if (i + repeat > nlen + ndist) throw new Error("its DEFLATE data has too many code lengths, so it is damaged");
          lengths.fill(value, i, i + repeat);
          i += repeat;
        }
      }
      if ((lengths[256] ?? 0) === 0) throw new Error("its DEFLATE data has no end-of-block code, so it is damaged");
      lit = huffman(lengths.subarray(0, nlen), nlen);
      dist = huffman(lengths.subarray(nlen), ndist);
    } else {
      throw new Error("its DEFLATE data has a block of an unknown type, so it is damaged");
    }
    for (;;) {
      const sym = decode(lit);
      if (sym < 256) {
        if (outAt >= limit) tooBig();
        out[outAt++] = sym;
      } else if (sym === 256) break;
      else {
        const li = sym - 257;
        if (li >= 29) throw new Error("its DEFLATE data has a length code out of range, so it is damaged");
        const length = (LENGTH_BASE[li] ?? 0) + bits(LENGTH_EXTRA[li] ?? 0);
        const di = decode(dist);
        if (di >= 30) throw new Error("its DEFLATE data has a distance code out of range, so it is damaged");
        const distance = (DIST_BASE[di] ?? 0) + bits(DIST_EXTRA[di] ?? 0);
        if (distance > outAt) throw new Error("its DEFLATE data refers back before its start, so it is damaged");
        if (outAt + length > limit) tooBig();
        for (let k = 0; k < length; k++, outAt++) out[outAt] = out[outAt - distance] ?? 0;
      }
    }
  }
  return outAt === limit ? out : out.subarray(0, outAt);
}
