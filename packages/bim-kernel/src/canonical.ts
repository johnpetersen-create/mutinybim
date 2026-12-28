/** Deterministic JSON: object keys sorted, so equal values serialize identically. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortKeys(value));
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return Object.fromEntries(entries.map(([k, v]) => [k, sortKeys(v)]));
  }
  return value;
}

/**
 * `canonicalJson(a) === canonicalJson(b)`, read from the values themselves, so
 * nothing is sorted or written. For data only: `canonicalJson` throws on a
 * bigint and calls a `toJSON` function stored in the value; this does neither.
 */
export function sameCanonicalJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return writtenLeaf(a) === writtenLeaf(b);
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!sameCanonicalJson(listItem(a[i]), listItem(b[i]))) return false;
    return true;
  }
  const was = a as Record<string, unknown>;
  const now = b as Record<string, unknown>;
  const keys = writtenKeys(was);
  const others = writtenKeys(now);
  if (keys.length !== others.length) return false;
  // Two copies of one record nearly always list their keys in the same order.
  if (keys.some((key, i) => key !== others[i])) {
    keys.sort();
    others.sort();
    if (keys.some((key, i) => key !== others[i])) return false;
  }
  for (const key of keys) if (!sameCanonicalJson(was[key], now[key])) return false;
  return true;
}

/** JSON has no text for these: an object leaves the key out, and a list writes null. */
function isWritten(value: unknown): boolean {
  return value !== undefined && typeof value !== "function" && typeof value !== "symbol";
}

function writtenKeys(record: Record<string, unknown>): string[] {
  return Object.keys(record).filter((key) => isWritten(record[key]));
}

function listItem(value: unknown): unknown {
  return isWritten(value) ? value : null;
}

/** A value that isn't an object, as JSON reads it back: NaN and the infinities are written as null. */
function writtenLeaf(value: unknown): unknown {
  if (typeof value === "number" && !Number.isFinite(value)) return null;
  return isWritten(value) ? value : undefined;
}
