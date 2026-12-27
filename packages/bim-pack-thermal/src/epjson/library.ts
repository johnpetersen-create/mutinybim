// SPDX-License-Identifier: Apache-2.0

type Library<T> = ReadonlyMap<string, T> | Readonly<Record<string, T>>;

// A map from another realm has a different constructor. Record keys can be
// named "get" or "entries", but library values are data, never methods.
export function isLibraryMap<T>(source: Library<T>): source is ReadonlyMap<string, T> {
  return typeof source.get === "function" && typeof source.entries === "function";
}

export function lookupInLibrary<T>(source: Library<T> | undefined, key: string): T | undefined {
  if (!source) return undefined;
  if (isLibraryMap(source)) return source.get(key);
  return Object.hasOwn(source, key) ? source[key] : undefined;
}
