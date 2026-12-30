// SPDX-License-Identifier: Apache-2.0
// Pure record handling shared by the hosted approval and the local agent.
import { isSecretProperty, redactSecrets } from "./problems";
import { isObject } from "./record";

const MAX_TEXT = 4_000;
export const MAX_SHORT = 240;
export const MAX_IDS_PER_CALL = 200;

// Absolute local paths: a drive letter, a file URL, or a home, temp or mount folder. Kept records never name them.
const LOCAL_PATH = /\bfile:\/\/[^\s"'`<>|,;()]+|\b[A-Za-z]:[\\/][^\s"'`<>|,;()]*|(?<![\w.:/-])\/(?:home|Users|tmp|var|private|mnt|opt|root|srv|Volumes)\/[^\s"'`<>|,;()]*/g;

/** Cut keys, tokens and local file paths out of text that goes into a record. */
export function cleanForRecord(text: string, max = MAX_TEXT): string {
  // A sentence's full stop after a path stays.
  const clean = redactSecrets(text.replace(LOCAL_PATH, (path) => `[path]${/[.:]+$/.exec(path)?.[0] ?? ""}`));
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

export function cleanJsonValue(value: unknown, depth = 0): unknown {
  if (depth > 8) return "[truncated]";
  if (typeof value === "string") return cleanForRecord(value, Number.MAX_SAFE_INTEGER);
  if (typeof value === "number" || typeof value === "boolean" || value === null) return value;
  if (Array.isArray(value)) return value.slice(0, MAX_IDS_PER_CALL).map((v) => cleanJsonValue(v, depth + 1));
  if (isObject(value)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      const ck = cleanForRecord(k, MAX_SHORT);
      out[ck] = isSecretProperty(k) ? "[redacted]" : cleanJsonValue(v, depth + 1);
    }
    return out;
  }
  return undefined;
}

/**
 * Extracts plain-value `reads: { ... }` from a script's source or explicit `reads` argument.
 * Pure data scan with bounded nesting; never evaluates code.
 */
export function extractDeclaredReads(source: string | null | undefined, explicit?: unknown): Record<string, unknown> | null {
  if (isObject(explicit)) return cleanJsonValue(explicit) as Record<string, unknown>;
  if (!source) return null;
  const opening = /\breads\s*:\s*\{/.exec(source);
  if (!opening) return null;
  const start = opening.index + opening[0].length - 1;
  let end = start + 1;
  let depth = 1;
  let quote = "";
  for (; depth && end < source.length; end++) {
    const c = source[end];
    if (quote) {
      if (c === "\\") end++;
      else if (c === quote) quote = "";
    } else if (c === '"' || c === "'") quote = c;
    else if (c === "{") {
      depth++;
      if (depth > 4) return null;
    } else if (c === "}") depth--;
  }
  if (depth !== 0) return null;
  const literal = source.slice(start, end);
  const asJson = literal
    .replace(/'/g, '"')
    .replace(/([{,]\s*)([A-Za-z_]\w*)\s*:/g, '$1"$2":')
    .replace(/,\s*([}\]])/g, "$1");
  try {
    const parsed: unknown = JSON.parse(asJson);
    return isObject(parsed) ? (cleanJsonValue(parsed) as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** Turns a script's declared `reads` object into concise human-readable phrases (e.g. `["levels", "wall", "door"]`). */
export function summarizeDeclaredReads(reads: Readonly<Record<string, unknown>> | null | undefined): string[] {
  if (!reads) return [];
  const out: string[] = [];
  for (const [key, val] of Object.entries(reads)) {
    if (val === true) out.push(cleanForRecord(key, 80));
    else if (typeof val === "string" && val.trim()) out.push(`${cleanForRecord(key, 40)}: ${cleanForRecord(val, 80)}`);
    else if (Array.isArray(val)) {
      const items = val.filter((v): v is string => typeof v === "string" && v.trim().length > 0).map((v) => cleanForRecord(v, 80));
      if (items.length) {
        if (key === "kinds" || key === "categories") out.push(...items);
        else out.push(`${cleanForRecord(key, 40)}: ${items.slice(0, 6).join(", ")}${items.length > 6 ? ` (+${items.length - 6})` : ""}`);
      }
    } else if (isObject(val)) {
      const keys = Object.keys(val);
      if (keys.length) out.push(`${cleanForRecord(key, 40)} (${keys.slice(0, 4).join(", ")})`);
    }
  }
  return [...new Set(out)].slice(0, 32);
}

/** `sha384:<hex>` of a text, through Web Crypto (no Node import, so the package stays within its layer). */
export async function sha384Of(text: string): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest("SHA-384", new TextEncoder().encode(text));
  return `sha384:${Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("")}`;
}
