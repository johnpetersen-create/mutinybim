// SPDX-License-Identifier: Apache-2.0
import { elementClass } from "../categories/element";
import { hasElementTypeFields } from "../elements/feature";
import { ELEMENT_ID_MAX_LENGTH } from "../ids";
import { withModelStatePacks } from "../packs/scope";
import { activeClassRegistry, type ClassId } from "../registry";
import { isLiveElement } from "../store";
import type { BimElement, ElementId, ModelState } from "../types";
import { isOrganized } from "./model";

/** One exact class or type scope to narrow a selection to; keys are ids, never display labels. */
export type OrganizationScopeTarget =
  | { readonly kind: "class"; readonly id: ClassId }
  | { readonly kind: "type"; readonly id: ElementId };

/** One class or type bucket present in a selection, keyed by its exact id. */
export type OrganizationScopeOption = OrganizationScopeTarget & {
  /** Stable compound key (`class:<id>` or `type:<id>`) for selectors. */
  readonly key: string;
  /** Display label for presentation only. */
  readonly label: string;
  /** Number of distinct live organized records in the selection matching this exact id. */
  readonly count: number;
  /** Distinct live organized record ids matching this exact id, in selection order. */
  readonly ids: readonly ElementId[];
};

/** Exact class and type buckets for a mixed selection. */
export interface OrganizationSelectionScopes {
  /** Distinct requested nonblank ids. */
  readonly total: number;
  /** Distinct live organized records in the selection. */
  readonly organized: number;
  /** Exact class buckets, sorted by count descending, then label, then id. */
  readonly classes: readonly OrganizationScopeOption[];
  /** Exact type buckets, sorted by count descending, then label, then id. */
  readonly types: readonly OrganizationScopeOption[];
}

/** Compound selector key for an exact class or type scope. */
export function organizationScopeKey(target: OrganizationScopeTarget): string {
  return `${target.kind}:${target.id}`;
}

/** Parse a compound selector key (`class:<id>` or `type:<id>`) back into an exact target. */
export function parseOrganizationScopeKey(key: string): OrganizationScopeTarget | null {
  if (key.startsWith("class:") && key.length > 6) return { kind: "class", id: key.slice(6) };
  if (key.startsWith("type:") && key.length > 5) return { kind: "type", id: key.slice(5) as ElementId };
  return null;
}

function exactTypeIdOf(el: BimElement): ElementId | null {
  if (el.kind === "part") return el.typeId;
  if (hasElementTypeFields(el) && typeof el.typeId === "string" && el.typeId.length > 0) return el.typeId as ElementId;
  return null;
}

function typeLabelOf(elements: ModelState["elements"], typeId: string): string {
  const typeEl = Object.hasOwn(elements, typeId) ? elements[typeId] : undefined;
  if (typeEl?.kind === "element_type" && typeEl.name.trim()) return typeEl.name.trim();
  if (typeEl?.kind === "part_type" && typeEl.definition.typeName.trim()) return typeEl.definition.typeName.trim();
  return typeId;
}

function distinctSelectionIds(selectedIds: readonly string[]): string[] {
  if (!Array.isArray(selectedIds)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (let i = 0; i < selectedIds.length; i++) {
    const raw: unknown = selectedIds[i];
    if (typeof raw !== "string" || !raw.trim() || raw.length > ELEMENT_ID_MAX_LENGTH || seen.has(raw)) continue;
    seen.add(raw);
    out.push(raw);
  }
  return out;
}

function compareOptions(a: OrganizationScopeOption, b: OrganizationScopeOption): number {
  return b.count - a.count || a.label.localeCompare(b.label) || a.id.localeCompare(b.id);
}

/**
 * Group a selection's live organized records into exact class and type buckets.
 * Buckets are keyed strictly by exact class id or type element id; labels are display only.
 */
export function organizationSelectionScopes(model: ModelState, selectedIds: readonly string[]): OrganizationSelectionScopes {
  return withModelStatePacks(model, () => {
    const distinct = distinctSelectionIds(selectedIds);
    const registry = activeClassRegistry();
    const classIds = new Map<string, ElementId[]>();
    const typeIds = new Map<ElementId, ElementId[]>();
    let organized = 0;

    for (const id of distinct) {
      const el = Object.hasOwn(model.elements, id) ? model.elements[id] : undefined;
      if (!isLiveElement(el) || !isOrganized(el)) continue;
      organized++;
      const cls = elementClass(model.elements, el);
      if (cls) {
        let bucket = classIds.get(cls);
        if (!bucket) classIds.set(cls, (bucket = []));
        bucket.push(el.id);
      }
      const typeId = exactTypeIdOf(el);
      if (typeId) {
        let bucket = typeIds.get(typeId);
        if (!bucket) typeIds.set(typeId, (bucket = []));
        bucket.push(el.id);
      }
    }

    const classes: OrganizationScopeOption[] = [...classIds.entries()]
      .map(([id, ids]) => ({
        kind: "class" as const,
        id,
        key: `class:${id}`,
        label: registry.getClass(id)?.label ?? id,
        count: ids.length,
        ids,
      }))
      .sort(compareOptions);

    const types: OrganizationScopeOption[] = [...typeIds.entries()]
      .map(([id, ids]) => ({
        kind: "type" as const,
        id,
        key: `type:${id}`,
        label: typeLabelOf(model.elements, id),
        count: ids.length,
        ids,
      }))
      .sort(compareOptions);

    return { total: distinct.length, organized, classes, types };
  });
}

/**
 * Narrow an explicit selection to records matching one exact class id or exact type id.
 * Labels are never matched; only exact ids are compared. Preserves selection order.
 */
export function narrowOrganizationSelection(model: ModelState, selectedIds: readonly string[], target: OrganizationScopeTarget): readonly ElementId[] {
  return withModelStatePacks(model, () => {
    const distinct = distinctSelectionIds(selectedIds);
    const out: ElementId[] = [];
    for (const id of distinct) {
      const el = Object.hasOwn(model.elements, id) ? model.elements[id] : undefined;
      if (!isLiveElement(el) || !isOrganized(el)) continue;
      if (target.kind === "class") {
        if (elementClass(model.elements, el) === target.id) out.push(el.id);
      } else if (exactTypeIdOf(el) === target.id) {
        out.push(el.id);
      }
    }
    return out;
  });
}
