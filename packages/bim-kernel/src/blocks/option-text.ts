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
