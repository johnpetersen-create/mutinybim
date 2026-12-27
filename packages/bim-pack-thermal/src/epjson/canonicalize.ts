// SPDX-License-Identifier: Apache-2.0

function byLex(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Recursively canonicalize an epJSON object tree with lexicographically sorted
 * keys and normalized numbers (`-0` -> `0`, `undefined` keys omitted), ensuring
 * byte-for-byte deterministic output across runs and runtimes.
 */
export function canonicalizeEpJson<T>(value: T): T {
  if (value === null || value === undefined) return value;
  if (typeof value === "number") {
    return (Object.is(value, -0) ? 0 : value) as T;
  }
  if (typeof value !== "object") return value;
  if (Array.isArray(value)) {
    return value.map((item: unknown) => canonicalizeEpJson(item)) as T;
  }
  const src = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(src).sort(byLex)) {
    const v = src[key];
    if (v === undefined) continue;
    out[key] = canonicalizeEpJson(v);
  }
  return out as T;
}
