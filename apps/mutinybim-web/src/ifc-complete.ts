// SPDX-License-Identifier: Apache-2.0
import { open } from "node:fs/promises";

/** Enough of the end for the last few objects, whatever follows them. */
const TAIL = 64 * 1024;
const BLANK = new Set([0, 9, 10, 11, 12, 13, 26, 32]);
const NEVER_ENDS = -1;

/** Where the quoted text or comment starting at `at` ends, `at` itself when neither starts there. */
function past(text: string, at: number): number {
  const close = text[at] === "'" ? "'" : text.startsWith("/*", at) ? "*/" : "";
  if (!close) return at;
  const end = text.indexOf(close, at + (close === "'" ? 1 : 2));
  return end < 0 ? NEVER_ENDS : end + close.length;
}

/** Whether `text`, read from the start of a statement, closes a section that isn't the header, with nothing but the file's end line after it. */
function closes(text: string): boolean {
  let statement = "";
  let last = "";
  let header = false;
  for (let at = 0; at < text.length;) {
    const next = past(text, at);
    if (next === NEVER_ENDS) return false;
    if (next > at) {
      if (text[at] === "'") statement += "'";
      at = next;
      continue;
    }
    const char = text[at++] ?? "";
    if (char !== ";") {
      // Only the short words that open and close a section matter.
      if (statement.length < 32 && !BLANK.has(char.charCodeAt(0))) statement += char.toUpperCase();
      continue;
    }
    if (statement === "END-ISO-10303-21") return last === "ENDSEC" && !header;
    if (statement === "HEADER") header = true;
    else if (/^DATA(\(|$)/.test(statement)) header = false;
    last = statement;
    statement = "";
  }
  return last === "ENDSEC" && !header && (statement === "" || statement === "END-ISO-10303-21");
}

/**
 * Whether an IFC file has all its objects: its last section is closed. A file
 * that lacks only the end line after that is whole. `tail` is the end of the
 * file, `whole` when it is all of it.
 */
function dataIsClosed(tail: string, whole: boolean): boolean {
  // An old code writes the letter "§" as \S\', whose apostrophe doesn't end the text. A path such as 'D:\S\' looks the same but does end there.
  return isClosed(tail, whole) || isClosed(tail.replaceAll("\\S\\'", ""), whole);
}

function isClosed(tail: string, whole: boolean): boolean {
  if (whole) return closes(tail);
  // The tail starts anywhere, perhaps inside quoted text. Start from an object: the first on a line of its own, or the last,
  // since quoted text can hold something that looks like one.
  const objects = [...tail.matchAll(/[\r\n][ \t]*(?=#\d+\s*=)/g)];
  let starts = objects.length > 0 ? objects : [...tail.matchAll(/;\s*(?=#\d+\s*=)/g)];
  // The last object is longer than the tail, so only the closing words are left to go by.
  if (starts.length === 0) starts = [...tail.matchAll(/(?=\bENDSEC\s*;)/gi)].slice(-1);
  return [starts[0], starts.at(-1)].some((m) => m !== undefined && closes(tail.slice(m.index + m[0].length)));
}

/** Whether the file was cut off before its data ended. Reads its two ends only. A file that isn't IFC text is not judged. */
export async function isCutOff(path: string): Promise<boolean> {
  const file = await open(path, "r");
  try {
    const read = async (from: number, length: number) => {
      const { buffer, bytesRead } = await file.read(Buffer.alloc(length), 0, length, from);
      return buffer.subarray(0, bytesRead);
    };
    const { size } = await file.stat();
    if (!/^\uFEFF?\s*(?:\/\*(?:[^*]|\*(?!\/))*\*\/\s*)*ISO-10303-21\s*;/i.test((await read(0, 4096)).toString("utf8"))) return false;
    let end = size;
    // Blank space at the end can be any length.
    for (let kept = 0; end > 0 && kept === 0;) {
      const from = Math.max(0, end - TAIL);
      const piece = await read(from, end - from);
      kept = piece.length;
      while (kept > 0 && BLANK.has(piece[kept - 1] ?? 0)) kept--;
      end = from + kept;
    }
    const from = Math.max(0, end - TAIL);
    return !dataIsClosed((await read(from, end - from)).toString("latin1"), from === 0);
  } finally {
    await file.close();
  }
}
