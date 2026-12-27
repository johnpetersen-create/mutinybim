/**
 * Stored records, before or beside their TypeScript shape: a field read by
 * name, a body checked before it is used, a record rebuilt field by field.
 * Imports nothing, so any layer can use it.
 */

/** Any stored object, read by field name without assuming its shape. */
export type StoredFields = Readonly<Record<string, unknown>>;

/** The reason in words when a stored value isn't what a reader needs. */
export type ReadResult<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly reason: string };

/** A stored `T` whose `K` fields may be missing; its reader fills them in. */
export type MayLack<T, K extends keyof T> = Omit<T, K> & Partial<Pick<T, K>>;

/** A plain object: not null, not a list. */
export function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** A stored list's readable entries: the objects in it, and none when it isn't a list. */
export function storedList<L extends readonly object[]>(list: L | undefined): readonly L[number][] {
  return Array.isArray(list) ? list.filter((entry: L[number]) => isRecord(entry)) : [];
}

/** The same object, its fields read by name. Each value is unknown until checked. */
export function storedFields(record: object): StoredFields {
  return record as StoredFields;
}

/**
 * One field as stored, unknown until checked. A plain read (a hot path): records are plain parsed objects, so only a
 * name every object has ("constructor") finds something the record didn't store.
 */
export function storedField(record: object, name: string): unknown {
  return storedFields(record)[name];
}

/**
 * `raw` itself as a `T` when it is a record and `problemOf` finds nothing wrong with it; unknown fields stay on it.
 * Otherwise the problem. The type is only as sure as `problemOf` is thorough: a tolerant reader's `T` may still lack a
 * field it doesn't check.
 */
export function readStored<T extends object>(raw: unknown, problemOf: (raw: unknown) => string | null): ReadResult<T> {
  const reason = problemOf(raw);
  if (reason !== null) return { ok: false, reason };
  return isRecord(raw) ? { ok: true, value: raw as T } : { ok: false, reason: "a stored record must be an object" };
}

/**
 * `fields` as the new version of `original`, when the field names are only known at run time (a merge, a note edit).
 * Checks nothing, so a damaged record passes through as it is and can still be resolved. The caller answers for what it
 * changed; build a record from typed fields wherever the names are known.
 */
export function rebuilt<T extends object>(_original: T, fields: StoredFields): T {
  return fields as T;
}
