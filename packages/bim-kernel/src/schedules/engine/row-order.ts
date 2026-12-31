import type { ScheduleSort } from "../definition";

const COLLATOR = new Intl.Collator("en", { numeric: true, sensitivity: "base" });

type SortKey = number | string | null;

interface OrderedRow {
  readonly sortKeys: readonly SortKey[];
  readonly groupKeys: readonly string[];
}

/** A group must occupy one run of rows to print one header and subtotal.
 * Take its direction from the sort list, but its precedence from the group hierarchy. */
export function scheduleSortKeys(groupPaths: readonly string[], sort: readonly ScheduleSort[]): readonly ScheduleSort[] {
  return [
    ...groupPaths.map((path) => sort.find((s) => s.path === path) ?? { path, direction: "asc" as const }),
    ...sort.filter((s) => !groupPaths.includes(s.path)),
  ];
}

function compareValues(a: SortKey, b: SortKey): number {
  if (typeof a === "number" && typeof b === "number") return a - b;
  return COLLATOR.compare(String(a ?? ""), String(b ?? ""));
}

export function compareScheduleRows(a: OrderedRow, b: OrderedRow, desc: readonly boolean[]): number {
  for (let i = 0; i < a.sortKeys.length; i++) {
    const left = a.groupKeys[i];
    const right = b.groupKeys[i];
    // Members of the same printed group tie even if their stored lengths differ by rounding.
    if (left !== undefined && left === right) continue;
    let cmp = compareValues(a.sortKeys[i] ?? null, b.sortKeys[i] ?? null);
    // Natural collation can tie distinct group names (A1 and A01).
    if (cmp === 0 && left !== undefined && right !== undefined) cmp = left < right ? -1 : 1;
    if (cmp !== 0) return desc[i] ? -cmp : cmp;
  }
  return 0;
}

/** Reinsert an edited row if its group changes or its underlying sort position changes
 * (e.g. a sheet discipline can move in the drawing set without changing its label). */
export function sameScheduleOrder(a: OrderedRow, b: OrderedRow): boolean {
  return a.groupKeys.every((key, i) => key === b.groupKeys[i])
    && a.sortKeys.every((key, i) => compareValues(key, b.sortKeys[i] ?? null) === 0);
}

/** Compare the printed hierarchy without allocating two slices and strings at every row. */
export function sameGroupThrough(a: readonly string[], b: readonly string[], depth: number): boolean {
  for (let i = 0; i <= depth; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** Keep existing row keys, escaping imported record and unit separators inside a label. */
export function modelGroupKey(labels: readonly string[], depth = labels.length - 1): string {
  let key = "";
  for (let i = 0; i <= depth; i++) {
    const value = labels[i] ?? "";
    if (i) key += "\u001f";
    key += value.includes("\u001f") || value.includes("\u001e")
      ? value.replaceAll("\u001e", "\u001eE").replaceAll("\u001f", "\u001eS")
      : value;
  }
  return key;
}
