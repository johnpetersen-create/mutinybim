// SPDX-License-Identifier: Apache-2.0

/** The flat option limit is shared by the command schema and templates storing longer JSON values. */
export const CALC_OPTION_LENGTH = 400;

/** Keep each piece valid Unicode even if the boundary falls inside a surrogate pair. */
export function optionPieces(prefix: string, text: string): Record<string, string> {
  const out: Record<string, string> = {};
  let i = 0;
  for (let start = 0; start < text.length; ) {
    let end = Math.min(start + CALC_OPTION_LENGTH, text.length);
    const last = text.charCodeAt(end - 1);
    if (end < text.length && last >= 0xd800 && last <= 0xdbff) end--;
    out[prefix + i++] = text.slice(start, end);
    start = end;
  }
  return out;
}

/** Missing and malformed lists are distinct. Never silently truncate a template or filter. */
export function readOptionPieces(options: Readonly<Record<string, unknown>>, prefix: string): string | null | { refused: string } {
  const count = Object.keys(options).filter(k => k.startsWith(prefix) && /^\d+$/.test(k.slice(prefix.length))).length;
  if (!count) return null;
  const parts: string[] = [];
  for (let i = 0; i < count; i++) {
    const value = options[prefix + i];
    if (typeof value !== "string" || !value || value.length > CALC_OPTION_LENGTH) return { refused: `option ${prefix}${i} is missing or invalid` };
    parts.push(value);
  }
  return parts.join("");
}

/**
 * Read a flat block's JSON list, either as one array or as one complete
 * object per numbered option. Unlike text chunks, records start at 1.
 * Reject holes rather than silently dropping or renumbering missing rows.
 * The caller validates the record fields with its usual domain schema.
 */
export function readOptionRecords(
  options: Readonly<Record<string, unknown>>,
  listKey: string,
  prefix: string,
  limit: number,
): { readonly records: readonly unknown[] } | { readonly refused: string } {
  const keys = Object.keys(options).filter((key) => key.startsWith(prefix));
  const single = options[listKey];
  if (keys.length === 0) {
    try {
      const data: unknown = typeof single === "string" ? JSON.parse(single) : single;
      if (Array.isArray(data)) {
        if (data.length > limit) return { refused: `Give at most ${limit} records in ${listKey}` };
        return { records: data };
      }
    } catch {
      // Give malformed and non-array options the same actionable refusal.
    }
    return { refused: `Option ${listKey} must be a valid JSON array or use ${prefix}1 through ${prefix}${limit}` };
  }
  if (single !== undefined) return { refused: `Give either ${listKey} or numbered ${prefix} options, not both` };
  if (keys.length > limit) return { refused: `Give at most ${limit} numbered ${prefix} options` };
  const records: unknown[] = [];
  for (let index = 1; index <= keys.length; index++) {
    const key = prefix + index;
    if (!Object.hasOwn(options, key)) return { refused: `Missing ${key}. Number the ${prefix} options consecutively starting at 1` };
    const raw = options[key];
    try {
      const row: unknown = typeof raw === "string" ? JSON.parse(raw) : raw;
      if (row !== null && typeof row === "object" && !Array.isArray(row)) {
        records.push(row);
        continue;
      }
    } catch {
      // Keep parser details out of the user-facing message.
    }
    return { refused: `Option ${key} must be a valid JSON object` };
  }
  return { records };
}
