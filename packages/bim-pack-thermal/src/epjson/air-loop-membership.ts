// SPDX-License-Identifier: Apache-2.0

/** A room can be on several loops. Index either direction once, keeping source order for ties. */
export function byMembership<T>(items: Iterable<T>, names: (item: T) => readonly string[]): ReadonlyMap<string, readonly T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    for (const name of new Set(names(item))) {
      const group = groups.get(name);
      if (group) group.push(item);
      else groups.set(name, [item]);
    }
  }
  return groups;
}
