// SPDX-License-Identifier: Apache-2.0

/** Why a CSV text can't be read, and the row the quoted cell at fault starts on. */
export interface CsvProblem { readonly row: number; readonly why: string }

/** Cells of a CSV text, quotes and doubled quotes as RFC 4180 has them. Nothing but spaces may follow a closing quote: `"640"0` is refused, never read as 6400. */
export function csvCells(text: string, delimiter: "," | "\t" = ","): string[][] | CsvProblem {
  const rows: string[][] = [[]];
  let cell = "";
  let quoted = false;
  let closed = false;
  let from = 1;
  const src = text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const endCell = () => { rows[rows.length - 1]?.push(cell); cell = ""; closed = false; };
  for (let i = 0; i < src.length; i++) {
    const ch = src.charAt(i);
    if (quoted) {
      if (ch !== '"') cell += ch;
      else if (src.charAt(i + 1) === '"') { cell += ch; i++; } else { quoted = false; closed = true; }
    } else if (closed && ch !== delimiter && ch !== "\n") {
      if (ch.trim()) return { row: from, why: "has text after a closing quote" };
    } else if (ch === '"' && !cell.trim()) { quoted = true; cell = ""; from = rows.length; } else if (ch === delimiter) endCell();
    else if (ch === "\n") { endCell(); rows.push([]); } else cell += ch;
  }
  if (quoted) return { row: from, why: "opens a quote that is never closed" };
  if (cell || closed || rows[rows.length - 1]?.length) endCell(); else rows.pop();
  return rows;
}

// Some spreadsheets skip leading whitespace before interpreting formulas.
// Preserve a literal apostrophe before such text when writing a round trip.
const guarded = /^(?:[\t\r\n]|'*\s*[=+@-])/;

export function csvLine(cells: readonly string[], opts?: { readonly quoteAll?: boolean }): string {
  return cells.map((text) => {
    const cell = guarded.test(text) ? "'" + text : text;
    return opts?.quoteAll || /[",\n\r]|^\s|\s$/.test(cell) ? '"' + cell.replace(/"/g, '""') + '"' : cell;
  }).join(",");
}

/** Read a trimmed table value, removing one spreadsheet guard if present. */
export function csvPlain(cell: string): string {
  const trimmed = cell.trim();
  return trimmed.startsWith("'") && guarded.test(trimmed.slice(1)) ? trimmed.slice(1).trim() : trimmed;
}

/** A table's columns that hold anything, in `columns` order, as CSV text. */
export function csvTable(columns: readonly string[], rows: readonly Readonly<Record<string, string | undefined>>[]): string {
  const used = columns.filter((c) => rows.some((r) => r[c]));
  return `${[used, ...rows.map((r) => used.map((c) => r[c] ?? ""))].map((row) => csvLine(row)).join("\n")}\n`;
}

/** Tables use semicolons for lists and handover memberships use commas. When delimiters occur inside a value,
 * keep the items intact in a tagged JSON array in the same CSV cell. */
const LIST_PREFIX = "json-list:";
type ListSeparator = ";" | ",";
export function csvList(items: readonly string[], separator?: ListSeparator): string;
export function csvList(items: readonly string[] | undefined, separator?: ListSeparator): string | undefined;
export function csvList(items: readonly string[] | undefined, separator: ListSeparator = ";"): string | undefined {
  if (!items) return undefined;
  // A blank cell means no field was supplied. An explicit empty allow-list
  // permits nothing, so it must survive as a nonblank cell, even in a one-row file.
  if (items.length === 0) return LIST_PREFIX + "[]";
  const plain = items.join(separator + " ");
  return plain.startsWith(LIST_PREFIX) || items.some((v) => !v || v.includes(separator) || v !== v.trim())
    ? LIST_PREFIX + JSON.stringify(items)
    : plain;
}

/** Malformed structured input must never be interpreted as separate permissions. */
export function csvListItems(text: string, separator: ListSeparator = ";"): string[] | null {
  if (!text.startsWith(LIST_PREFIX)) return text.split(separator).map((v) => v.trim()).filter(Boolean);
  try {
    const values: unknown = JSON.parse(text.slice(LIST_PREFIX.length));
    return Array.isArray(values) && values.every((v) => typeof v === "string") ? values : null;
  } catch {
    return null;
  }
}
