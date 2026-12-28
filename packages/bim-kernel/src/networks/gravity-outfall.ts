import { defineExtensionPoint } from "../packs/contract";
import { activePackSet } from "../packs/scope";
import type { PackSet } from "../packs/set";
import type { BimElement, ElementId } from "../types";

/**
 * Gravity outfalls (contract 1.11.0, `kernel.gravity_outfall` v1).
 *
 * A node a gravity walk ends at: a manhole on the public main, a storm
 * structure, a civil catchment's outfall. A row reads one record's invert, rim and
 * whether it can back up. The walk never guesses a missing invert; it says
 * what to add.
 */

type Elements = Readonly<Record<string, BimElement>>;

export interface GravityOutfall {
  readonly elementId: ElementId;
  readonly label: string;
  /** mm above project zero; null when not set (the walk says so). */
  readonly invertMm: number | null;
  readonly rimMm: number | null;
  /** The outfall can back up into the building (a backwater valve is asked for below the rim). */
  readonly backwater: boolean;
}

export interface GravityOutfallRow {
  /** `<pack>.<name>`; a first-party row keeps its bare id. */
  readonly id: string;
  readonly label: string;
  /** The stored kinds whose records it reads (`part`, `zz.structure`). */
  readonly kinds: readonly string[];
  /** One record as an outfall, or null when it isn't one. */
  read(el: BimElement, elements: Elements): GravityOutfall | null;
}

export const GRAVITY_OUTFALL_POINT = defineExtensionPoint<GravityOutfallRow>({
  id: "kernel.gravity_outfall",
  version: 1,
  label: "Gravity outfalls",
  idOf: (row) => row.id,
});

/** Problems with gravity outfall rows (pack conformance), in words. */
export function gravityOutfallRowProblems(rows: readonly GravityOutfallRow[]): string[] {
  const out: string[] = [];
  for (const row of rows) {
    if (row.label.trim().length === 0) out.push(`gravity outfall ${row.id} has no label`);
    if (row.kinds.length === 0) out.push(`gravity outfall ${row.id} names no kind`);
    if (typeof row.read !== "function") out.push(`gravity outfall ${row.id}: read must be a function`);
  }
  return out;
}

const byKindOf = (set: PackSet): ReadonlyMap<string, readonly GravityOutfallRow[]> => {
  const map = new Map<string, GravityOutfallRow[]>();
  for (const row of set.items(GRAVITY_OUTFALL_POINT)) for (const k of row.kinds) map.set(k, [...(map.get(k) ?? []), row]);
  return map;
};

/** One record as an outfall in the set in force (first row that reads it), or null. */
export function outfallOf(el: BimElement, elements: Elements): GravityOutfall | null {
  for (const row of activePackSet().memo("kernel.gravity_outfall#byKind", byKindOf).get(el.kind) ?? []) {
    const o = row.read(el, elements);
    if (o) return o;
  }
  return null;
}
