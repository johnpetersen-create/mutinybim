import { parseConductorSize } from "@permitzip/bim-calc";
import { catalogKey, elementValues, type BimElement, type ElementId, type ConductorSet } from "@permitzip/bim-kernel";
import { defineExtensionPoint, activePackSet, type PackSet } from "@permitzip/bim-kernel/packs";
import { electricalLinkDesign } from "../catalog/feeder-types";

/**
 * Feeder types (F225, F100T…) as schedules and tags read them.
 *
 * The catalog itself belongs to the circuiting workstream (WS-C): what a mark
 * means (conductors, ground, conduit below and above grade) is model data it
 * owns, and this file reads it. A mark the catalog lacks is known from the
 * feeders that use it: the mark written on the feeder and the conductors
 * chosen for it. Either way, a mark given to any feeder appears in the feeder
 * schedule with no separate entry.
 */

type Elements = Readonly<Record<string, BimElement>>;

export interface FeederTypeRecord {
  readonly poles?: 1 | 2 | 3;
  readonly mark: string;
  readonly description?: string;
  readonly conductors?: ConductorSet;
  /** Raceway as written ("2-1/2\" PVC"). */
  readonly conduitBelowGrade?: string;
  readonly conduitAboveGrade?: string;
}

/** What WS-C's catalog registers: every feeder type the model defines. */
export type FeederTypeCatalogReader = (elements: Elements) => readonly FeederTypeRecord[];

/** A link-type catalog a pack reads for a model (v1). */
export interface LinkTypeCatalogRow {
  readonly id: string;
  readonly read: FeederTypeCatalogReader;
}

/**
 * Link-type catalogs (v1): what a mark means, read from model data by the
 * pack that owns the catalog. The last row in set order is in force (a
 * model's own pack overrides the first-party catalog); with
 * none, types are read from the links that use them only.
 */
export const LINK_TYPE_CATALOG_POINT = defineExtensionPoint<LinkTypeCatalogRow>({ id: "kernel.link_type_catalog", version: 1, label: "Link-type catalogs", idOf: (r) => r.id });

function catalogReader(set: PackSet): FeederTypeCatalogReader | null {
  return set.items(LINK_TYPE_CATALOG_POINT).at(-1)?.read ?? null;
}

export interface FeederTypeRow extends FeederTypeRecord {
  /** The feeders that use the mark, by id. */
  readonly feederIds: readonly ElementId[];
  /** Where the row's details come from. */
  readonly from: "catalog" | "feeders";
  /** Uncatalogued links share a mark but disagree on the conductor inventory. */
  readonly conflictingConductors?: boolean;
  /** A draft only: all specified sets agree, but some links have none. Never use as a scheduled value. */
  readonly suggestedConductors?: ConductorSet;
}

function sameConductors(a: ConductorSet, b: ConductorSet): boolean {
  const size = (s: string | undefined) => s && (parseConductorSize(s) ?? s);
  return a.sets === b.sets && a.material === b.material && a.groundRole === b.groundRole
    && size(a.phaseSize) === size(b.phaseSize) && size(a.neutralSize) === size(b.neutralSize)
    && size(a.groundSize) === size(b.groundSize);
}

const COLLATOR = new Intl.Collator("en", { numeric: true, sensitivity: "base" });
function rowCache(set: PackSet): WeakMap<object, readonly FeederTypeRow[]> {
  return set.memo("kernel.link_type_catalog#rows", () => new WeakMap<object, readonly FeederTypeRow[]>());
}

/**
 * Every feeder type the model uses or defines, by mark: catalog entries first
 * in detail, any mark used on a feeder that the catalog lacks taken from that
 * feeder's own conductors.
 */
export function feederTypeRows(elements: Elements): readonly FeederTypeRow[] {
  const set = activePackSet();
  const cache = rowCache(set);
  const known = cache.get(elements);
  if (known) return known;
  // Catalog lookup and rename treat case and repeated whitespace as equivalent.
  // Keep the catalog spelling for display, or the first linked mark if no record exists.
  const used = new Map<string, { mark: string; ids: ElementId[]; conductors?: ConductorSet; missing?: boolean; conflict?: boolean }>();
  for (const el of elementValues(elements)) {
    if (el.kind !== "service_link" || el.role !== "feeder") continue;
    const electrical = electricalLinkDesign(el);
    const mark = typeof electrical?.feederType === "string" ? electrical.feederType.trim() : "";
    if (!mark) continue;
    const key = catalogKey(mark);
    const row = used.get(key) ?? { mark, ids: [] };
    row.ids.push(el.id);
    // Missing on one link is not evidence that another link's inventory
    // applies to both. All missing is still an ordinary unspecified row.
    const inventory = electrical?.conductors ?? undefined;
    if (!inventory) row.missing = true;
    else if (!row.conductors) row.conductors = inventory;
    else if (!row.conflict && !sameConductors(row.conductors, inventory)) row.conflict = true;
    used.set(key, row);
  }
  const rows: FeederTypeRow[] = [];
  const seen = new Set<string>();
  for (const rec of catalogReader(set)?.(elements) ?? []) {
    const key = catalogKey(rec.mark);
    if (seen.has(key)) continue;
    seen.add(key);
    rows.push({ ...rec, feederIds: used.get(key)?.ids ?? [], from: "catalog" });
  }
  for (const [key, u] of used) {
    if (seen.has(key)) continue;
    const inventory = u.conflict ? { conflictingConductors: true }
      : !u.conductors ? {}
      : u.missing ? { conflictingConductors: true, suggestedConductors: u.conductors }
      : { conductors: u.conductors };
    rows.push({ mark: u.mark, ...inventory, feederIds: u.ids, from: "feeders" });
  }
  rows.sort((a, b) => COLLATOR.compare(a.mark, b.mark));
  cache.set(elements, rows);
  return rows;
}

export function feederTypeByMark(elements: Elements, mark: string): FeederTypeRow | null {
  const rows = feederTypeRows(elements);
  const exact = rows.find((r) => r.mark === mark);
  if (exact) return exact;
  const key = catalogKey(mark);
  return rows.find((r) => catalogKey(r.mark) === key) ?? null;
}
