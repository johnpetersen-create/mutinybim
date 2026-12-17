import { withConnectionStandIns } from "../catalog/connection-field-point";
import { catalogKey, connectionTypeOf, loadTemplateOf } from "../catalog/model";
import type { LoadTemplateEntry } from "../catalog/types";
import { addTotals, bagFromTotals, isQuantityKey, largestConnectionSizes, mergeBags, QUANTITIES, QUANTITY_KEYS, totalsOf, ZERO_TOTALS, type QuantityBag, type QuantityKey, type QuantityTotals } from "../quantities";
import { activeServiceRegistry, serviceById } from "../services/registry";
import { elementsOfKind } from "../store";
import type { BimElement, ElementId } from "../types";
import type { LoadPointElement } from "./types";

type Elements = Readonly<Record<string, BimElement>>;

/**
 * Live load-template resolution (trade-neutral kernel primitive).
 *
 * A `load_template` catalog entry defines a reusable unit/assembly load profile
 * from explicit connection-type / quantity items and/or a detailed `sourceGroupId`
 * group. Any `load_point` carrying `templateKey` resolves its base quantities
 * live from that template, optionally projected onto its target service via
 * `activeServiceRegistry()`, so multi-service unit templates never double-count
 * across separate distribution networks while keeping one source of truth.
 */

/** Quantity keys carried by a service or system kind according to the active service registry. */
export function serviceQuantityKeys(serviceId: string): ReadonlySet<QuantityKey> | null {
  const registry = activeServiceRegistry();
  const keys = new Set<QuantityKey>();
  const collect = (rawList: readonly string[]) => {
    for (const raw of rawList) {
      const k = raw.startsWith("load.") ? raw.slice(5) : raw;
      if (isQuantityKey(k)) keys.add(k);
    }
  };
  const direct = serviceById(serviceId, registry);
  if (direct) collect(direct.quantities);
  for (const row of registry.rows) {
    if (row.carriedBy === serviceId) collect(row.quantities);
  }
  return keys.size > 0 ? keys : null;
}

function scaleBagTotals(totals: QuantityTotals, count: number): QuantityTotals {
  if (count === 1) return totals;
  const out = {} as Record<QuantityKey, number>;
  for (const k of QUANTITY_KEYS) out[k] = QUANTITIES[k].add === "sum" ? totals[k] * count : totals[k];
  return out;
}

function filterTotals(totals: QuantityTotals, allowed: ReadonlySet<QuantityKey>): QuantityTotals {
  const out = { ...ZERO_TOTALS } as Record<QuantityKey, number>;
  for (const k of QUANTITY_KEYS) if (allowed.has(k)) out[k] = totals[k];
  return out;
}

/** Whether `serviceFilter` matches an item's declared service (direct id match or shared `carriedBy` carrier). */
function serviceMatches(itemService: string, filterService: string): boolean {
  if (itemService === filterService) return true;
  const registry = activeServiceRegistry();
  const a = serviceById(itemService, registry);
  const b = serviceById(filterService, registry);
  if (a?.carriedBy && a.carriedBy === filterService) return true;
  if (b?.carriedBy && b.carriedBy === itemService) return true;
  if (a?.carriedBy && b?.carriedBy && a.carriedBy === b.carriedBy) return true;
  return false;
}

function rawNonTemplateLoadTotals(elements: Elements, lp: LoadPointElement): QuantityTotals {
  const ct = lp.connectionType ? connectionTypeOf(elements, lp.connectionType) : null;
  const bag = mergeBags(ct?.quantities, lp.values);
  const base = ct ? withConnectionStandIns(ct, totalsOf(bag)) : totalsOf(bag);
  return lp.basis === "count" ? scaleBagTotals(base, lp.count ?? 1) : base;
}

export interface ResolvedLoadTemplate {
  readonly entry: LoadTemplateEntry;
  /** Rolled-up quantities for one unit instance (filtered to `service` when requested). */
  readonly totals: QuantityTotals;
  /**
   * Non-zero quantities as a `QuantityBag` for one unit instance, with the
   * largest written connection size of each kind among the items counted
   * (`sizes`): sizes never add, so a unit with a 3 in. waste connection in it
   * still has a 3 in. waste connection.
   */
  readonly bag: QuantityBag;
  /** Rolled-up totals grouped by each declared load service present in the template. */
  readonly byService: Readonly<Record<string, QuantityBag>>;
  /** Number of live `load_point` instances currently referencing this template. */
  readonly linkedLoadCount: number;
  /** Ids of live `load_point` instances referencing this template. */
  readonly linkedLoadIds: readonly ElementId[];
}

/** Every live `load_point` referencing a `load_template` by key. */
export function loadPointsOfTemplate(elements: Elements, templateKey: string): readonly LoadPointElement[] {
  const key = catalogKey(templateKey);
  if (!key) return [];
  const out: LoadPointElement[] = [];
  for (const lp of elementsOfKind(elements, "load_point")) {
    if (lp.templateKey && catalogKey(lp.templateKey) === key) out.push(lp);
  }
  return out;
}

/**
 * Resolves a `load_template`'s live per-instance quantities from its `items` and
 * optional `sourceGroupId`. Pass `service` (a load service or system kind id) to
 * project only the quantities relevant to that service.
 */
export function resolveLoadTemplate(
  elements: Elements,
  templateKey: string,
  options: { readonly service?: string | null } = {},
): ResolvedLoadTemplate | null {
  const entry = loadTemplateOf(elements, templateKey);
  if (!entry) return null;

  const serviceFilter = options.service ?? null;
  const allowedKeys = serviceFilter ? serviceQuantityKeys(serviceFilter) : null;
  let totals: QuantityTotals = ZERO_TOTALS;
  let sizes: QuantityBag["sizes"];
  const perService = new Map<string, QuantityTotals>();

  const addServiceTotals = (svc: string | undefined, contribution: QuantityTotals) => {
    if (!svc) return;
    perService.set(svc, addTotals(perService.get(svc) ?? ZERO_TOTALS, contribution));
  };

  for (const item of entry.items) {
    const ct = item.connectionType ? connectionTypeOf(elements, item.connectionType) : null;
    const bag = mergeBags(ct?.quantities, item.values);
    const single = ct ? withConnectionStandIns(ct, totalsOf(bag)) : totalsOf(bag);
    const scaled = scaleBagTotals(single, item.count ?? 1);
    addServiceTotals(item.service, scaled);

    // An item that names another service's connection isn't on this pipe; one that names none belongs to every service.
    const counted = !serviceFilter || !item.service || serviceMatches(item.service, serviceFilter);
    if (counted) sizes = largestConnectionSizes(sizes, bag.sizes);
    if (serviceFilter) {
      if (item.service) {
        if (serviceMatches(item.service, serviceFilter)) {
          totals = addTotals(totals, allowedKeys ? filterTotals(scaled, allowedKeys) : scaled);
        }
      } else if (allowedKeys) {
        totals = addTotals(totals, filterTotals(scaled, allowedKeys));
      } else {
        totals = addTotals(totals, scaled);
      }
    } else {
      totals = addTotals(totals, scaled);
    }
  }

  if (entry.sourceGroupId) {
    for (const lp of elementsOfKind(elements, "load_point")) {
      // Never recurse through template-linked loads (cycle guard).
      if (lp.templateKey) continue;
      const part = lp.attachedPartId ? elements[lp.attachedPartId] : undefined;
      if (lp.groupId !== entry.sourceGroupId && part?.groupId !== entry.sourceGroupId) continue;
      const lpTotals = rawNonTemplateLoadTotals(elements, lp);
      addServiceTotals(lp.service, lpTotals);
      if (!serviceFilter || !lp.service || serviceMatches(lp.service, serviceFilter)) {
        const ct = lp.connectionType ? connectionTypeOf(elements, lp.connectionType) : null;
        sizes = largestConnectionSizes(sizes, mergeBags(ct?.quantities, lp.values).sizes);
      }
      if (serviceFilter) {
        if (lp.service) {
          if (serviceMatches(lp.service, serviceFilter)) {
            totals = addTotals(totals, allowedKeys ? filterTotals(lpTotals, allowedKeys) : lpTotals);
          }
        } else if (allowedKeys) {
          totals = addTotals(totals, filterTotals(lpTotals, allowedKeys));
        } else {
          totals = addTotals(totals, lpTotals);
        }
      } else {
        totals = addTotals(totals, lpTotals);
      }
    }
  }

  const linked = loadPointsOfTemplate(elements, entry.key);
  const byService: Record<string, QuantityBag> = {};
  for (const [svc, t] of [...perService.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const b = bagFromTotals(t);
    if (Object.keys(b).length > 0) byService[svc] = b;
  }

  const summed = bagFromTotals(totals);
  return {
    entry,
    totals,
    bag: sizes && Object.keys(sizes).length > 0 ? { ...summed, sizes } : summed,
    byService,
    linkedLoadCount: linked.length,
    linkedLoadIds: linked.map((l) => l.id),
  };
}

/**
 * What a template stands for on `service` (every service when none is given),
 * by name: each counted item's label and its connection type's description,
 * and the connection types of its source group's load points. A reader that
 * treats a kind of connection specially (a code minimum for one device) asks
 * here, so a typical unit is read the same as the devices it is made of.
 * A reader that needs to check individual sizes can inspect the effective
 * values of each counted connection before the largest sizes are selected.
 * The quantities are for one instance, before applying the item count.
 */
export function loadTemplateNames(elements: Elements, templateKey: string | undefined, service?: string | null, visitSizes?: (sizes: QuantityBag["sizes"], quantities: QuantityTotals) => void): readonly string[] {
  const entry = templateKey ? loadTemplateOf(elements, templateKey) : null;
  if (!entry) return [];
  const on = (svc: string | undefined) => !service || !svc || serviceMatches(svc, service);
  const out: string[] = [];
  const add = (name: string | undefined) => {
    const t = (name ?? "").trim();
    if (t !== "" && !out.includes(t)) out.push(t);
  };
  const visit = (ct: ReturnType<typeof connectionTypeOf>, values: QuantityBag | undefined) => {
    if (!visitSizes) return;
    const bag = mergeBags(ct?.quantities, values);
    const totals = totalsOf(bag);
    visitSizes(bag.sizes, ct ? withConnectionStandIns(ct, totals) : totals);
  };
  for (const item of entry.items) {
    if (!on(item.service)) continue;
    add(item.label);
    const ct = item.connectionType ? connectionTypeOf(elements, item.connectionType) : null;
    add(ct?.description);
    visit(ct, item.values);
  }
  if (entry.sourceGroupId) {
    for (const lp of elementsOfKind(elements, "load_point")) {
      if (lp.templateKey || !on(lp.service)) continue;
      const part = lp.attachedPartId ? elements[lp.attachedPartId] : undefined;
      if (lp.groupId !== entry.sourceGroupId && part?.groupId !== entry.sourceGroupId) continue;
      const ct = lp.connectionType ? connectionTypeOf(elements, lp.connectionType) : null;
      add(ct?.description);
      visit(ct, lp.values);
    }
  }
  return out;
}

/** Resolves just the `QuantityBag` a template contributes to a load point for an optional service. */
export function templateBagFor(elements: Elements, templateKey: string | undefined, service?: string | null): QuantityBag | undefined {
  if (!templateKey) return undefined;
  const resolved = resolveLoadTemplate(elements, templateKey, { service });
  return resolved ? resolved.bag : undefined;
}
