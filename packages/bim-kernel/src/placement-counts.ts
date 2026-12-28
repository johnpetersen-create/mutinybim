// SPDX-License-Identifier: Apache-2.0
import { canonicalJson } from "./canonical";
import { distance } from "./geometry";
import { OutlineGrid } from "./outline-grid";
import type { ElementId, Vec2 } from "./types";

/** The caller supplies the item attributes that make two placements alike.
 * One placed symbol may represent several items in one location. */
export interface CountedPlacement<T> {
  readonly id: ElementId;
  readonly mark: string | null;
  readonly item: T;
  readonly quantity: number;
  readonly location: { readonly id: ElementId; readonly label: string | null } | null;
}

export interface PlacementRow<T> {
  readonly mark: string | null;
  readonly item: T;
  readonly quantity: number;
  readonly ids: readonly ElementId[];
  readonly locations: readonly { readonly id: ElementId | null; readonly label: string | null; readonly quantity: number }[];
}

interface MarkCount<T> {
  readonly rows: PlacementRow<T>[];
  readonly ids: ElementId[];
  quantity: number;
}

export interface CountDifference {
  readonly mark: string;
  readonly ids: readonly ElementId[];
  readonly placed: number;
  readonly expected: number | null;
  readonly kind: "not_placed" | "counts_differ" | "not_listed";
}

/** Count placed items and retain the records behind each result. Compare only
 * marked items. A supplied empty list means nothing was expected. Item
 * attributes must be plain JSON data, independent of the mark and location. */
export function reconcilePlacements<T>(
  placements: Iterable<CountedPlacement<T>>,
  expected?: ReadonlyMap<string, number>,
): {
  readonly rows: readonly PlacementRow<T>[];
  readonly quantity: number;
  readonly byMark: ReadonlyMap<string, MarkCount<T>>;
  readonly multipleMarks: readonly (readonly PlacementRow<T>[])[];
  readonly differences: readonly CountDifference[];
} | { readonly refused: string } {
  type Location = { readonly id: ElementId | null; readonly label: string | null; quantity: number };
  type Draft = { readonly item: T; readonly mark: string | null; readonly ids: ElementId[]; quantity: number; readonly locations: Map<ElementId | null, Location> };
  const groups = new Map<string, Draft>();
  let quantity = 0;
  for (const p of placements) {
    quantity += p.quantity;
    if (!Number.isSafeInteger(p.quantity) || p.quantity < 1 || !Number.isSafeInteger(quantity))
      return { refused: `Check the quantity of ${p.id}. Use positive whole numbers within the supported range.` };
    const key = canonicalJson([p.mark, p.item]);
    let group = groups.get(key);
    if (!group) {
      group = { item: p.item, mark: p.mark, ids: [], quantity: 0, locations: new Map() };
      groups.set(key, group);
    }
    group.ids.push(p.id);
    group.quantity += p.quantity;
    const id = p.location?.id ?? null;
    const at = group.locations.get(id);
    if (at) at.quantity += p.quantity;
    else group.locations.set(id, { id, label: p.location?.label ?? null, quantity: p.quantity });
  }
  const rows: PlacementRow<T>[] = [];
  const byMark = new Map<string, MarkCount<T>>();
  const byItem = new Map<string, PlacementRow<T>[]>();
  for (const { locations, ...group } of groups.values()) {
    const row = { ...group, locations: [...locations.values()] };
    rows.push(row);
    if (row.mark === null) continue;
    const total: MarkCount<T> = byMark.get(row.mark) ?? { rows: [], ids: [], quantity: 0 };
    total.rows.push(row);
    for (const id of row.ids) total.ids.push(id);
    total.quantity += row.quantity;
    byMark.set(row.mark, total);
    const key = canonicalJson(row.item);
    const same = byItem.get(key);
    if (same) same.push(row);
    else byItem.set(key, [row]);
  }
  const differences: CountDifference[] = [];
  if (expected) {
    for (const [mark, wanted] of expected) {
      if (!mark.trim() || !Number.isSafeInteger(wanted) || wanted < 0)
        return { refused: "Give each line a mark and a nonnegative whole quantity." };
      const total = byMark.get(mark);
      const placed = total?.quantity ?? 0;
      if (placed !== wanted) differences.push({ mark, ids: total?.ids ?? [], placed, expected: wanted, kind: total ? "counts_differ" : "not_placed" });
    }
    for (const [mark, total] of byMark) if (!expected.has(mark))
      differences.push({ mark, ids: total.ids, placed: total.quantity, expected: null, kind: "not_listed" });
  }
  const multipleMarks = [...byItem.values()].filter(group => group.length > 1);
  return { rows, quantity, byMark, multipleMarks, differences };
}

/** Unique pairs on one level within the inclusive plan distance, in x order.
 * The caller can further restrict pairs by type, height or other properties. */
export function* nearbyPlacements<T extends { readonly id: string; readonly position: Vec2; readonly levelId?: string | undefined }>(
  placements: readonly T[], toleranceMm: number,
): Generator<readonly [T, T]> {
  if (!Number.isFinite(toleranceMm) || toleranceMm < 0) return;
  type Entry = { readonly outline: readonly Vec2[]; readonly placement: T };
  const levels = new Map<string | undefined, OutlineGrid<Entry>>();
  const along = [...placements].sort((a, b) => a.position.x - b.position.x || a.id.localeCompare(b.id));
  for (const p of along) {
    const grid = levels.get(p.levelId) ?? new OutlineGrid<Entry>(Math.max(1, toleranceMm), () => false);
    const point = [p.position];
    for (const { placement: q } of grid.candidates(point, toleranceMm).reverse()) {
      if (distance(q.position, p.position) <= toleranceMm) yield [q, p];
    }
    grid.add({ outline: point, placement: p });
    levels.set(p.levelId, grid);
  }
}
