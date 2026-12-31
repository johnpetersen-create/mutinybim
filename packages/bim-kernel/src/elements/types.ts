import { canonicalJson } from "../canonical";
import { livePartType } from "../parts";
import { readonlyElementValues, elementsOfKind, isLiveElement, recordSlots } from "../store";
import type { BimElement, ElementTypeElement, ParamValue, PartInstance } from "../types";
import { hasElementTypeFields, isValuedElement } from "./feature";

/**
 * Type values under instance values (KERNEL-FOUNDATION §3.1 TypeDef): an
 * element reads a value from itself first, then from the type it names —
 * an `element_type` (a section, a wall type) for the building and structure
 * kinds, a `part_type`'s type values for parts.
 */
type Elements = Readonly<Record<string, BimElement>>;

/** The `element_type` an element names, or null (no type, a part type, a deleted one). */
export function elementTypeOf(elements: Elements, el: BimElement): ElementTypeElement | null {
  if (!hasElementTypeFields(el) || el.typeId === undefined) return null;
  const type = elements[el.typeId];
  return type?.kind === "element_type" ? type : null;
}

/** A value by parameter key: the element's own, else its type's. */
export function elementTypeValue(elements: Elements, el: BimElement, key: string): ParamValue | undefined {
  if (el.kind === "part") {
    const own = el.values[key];
    if (own !== undefined) return own;
    return livePartType(elements, el)?.definition.typeValues[key];
  }
  if (isValuedElement(el)) return el.values?.[key];
  if (!hasElementTypeFields(el)) return undefined;
  const own = el.values?.[key];
  if (own !== undefined) return own;
  if (el.typeId === undefined) return undefined;
  const type = elements[el.typeId];
  if (type?.kind === "element_type") return type.values?.[key];
  return type?.kind === "part_type" && isLiveElement(type) ? type.definition.typeValues[key] : undefined;
}

/** Where one parameter's value comes from: the element's own (an override of its type), its type, or nowhere. */
export interface ElementValueSource {
  /** The value in force (`elementTypeValue`). */
  readonly value: ParamValue | undefined;
  readonly from: "instance" | "type" | null;
  /** The type's value under it, whether or not the element overrides it. */
  readonly typeValue: ParamValue | undefined;
  /** The element's own value is set and is not the type's: it differs from its type. */
  readonly overridesType: boolean;
}

/** The type's own value for a key (an `element_type`'s values, a part type's type values). */
function typeValueOf(elements: Elements, el: BimElement): (key: string) => ParamValue | undefined {
  const typeId = el.kind === "part" ? el.typeId : hasElementTypeFields(el) ? el.typeId : undefined;
  const type = typeId === undefined ? undefined : elements[typeId];
  if (type?.kind === "element_type") return (key) => type.values?.[key];
  if (type?.kind === "part_type" && isLiveElement(type)) return (key) => type.definition.typeValues[key];
  return () => undefined;
}

/** Any parameter, any kind: the element's own value overrides its type's; clearing the own value puts the type's back. */
export function elementValueSource(elements: Elements, el: BimElement, key: string): ElementValueSource {
  const own = el.kind === "part" ? el.values[key] : isValuedElement(el) || hasElementTypeFields(el) ? el.values?.[key] : undefined;
  // A zone, space or system has no type: its own value is all there is.
  const typeValue = isValuedElement(el) ? undefined : typeValueOf(elements, el)(key);
  if (own !== undefined) return { value: own, from: "instance", typeValue, overridesType: typeValue === undefined || JSON.stringify(own) !== JSON.stringify(typeValue) };
  return { value: typeValue, from: typeValue === undefined ? null : "type", typeValue, overridesType: false };
}

// Share the reverse lookup across schedules, takeoffs and coverage reads.
// Editing follows element type fields. Coverage also counts live parts and
// add-on records that name the type, but never a soft-deleted placement.
interface TypeMembers {
  readonly editable: BimElement[];
  readonly liveIds: string[];
}
const byType = new WeakMap<Elements, Map<string, TypeMembers>>();

function typeMembers(elements: Elements): Map<string, TypeMembers> {
  const cached = byType.get(elements);
  if (cached) return cached;
  const index = new Map<string, TypeMembers>();
  const committed = recordSlots(elements);
  for (const el of readonlyElementValues(elements)) {
    const typeId = "typeId" in el ? el.typeId : undefined;
    if (typeof typeId !== "string") continue;
    let members = index.get(typeId);
    if (!members) index.set(typeId, (members = { editable: [], liveIds: [] }));
    if (hasElementTypeFields(el)) members.editable.push(el);
    if (isLiveElement(el)) members.liveIds.push(el.id);
  }
  if (committed) byType.set(elements, index);
  return index;
}

/** The elements that name a type (what editing it reaches), in model order. */
export function instancesOfType(elements: Elements, typeId: string): BimElement[] {
  return typeMembers(elements).get(typeId)?.editable.slice() ?? [];
}

/** Live placements for the requested types, preserving model order and private results.
 * Resolve a draft's entire request in one pass, without retaining it across edits. */
export function liveTypeMemberIds(elements: Elements, ids: ReadonlySet<string>): Map<string, string[]> {
  const result = new Map<string, string[]>();
  if (!ids.size) return result;
  const index = typeMembers(elements);
  for (const id of ids) {
    const members = index.get(id);
    if (members) result.set(id, members.liveIds.slice());
  }
  return result;
}

/** Existing parts reached through an edited or removed shared type. Scan the
 * part index once per batch, and only if an existing definition changed. */
export function instancesOfChangedPartTypes(before: Elements, after: Elements, ids: readonly string[]): PartInstance[] {
  const changed = new Set<string>();
  for (const id of ids) {
    const was = before[id];
    if (was?.kind !== "part_type") continue;
    const now = after[id];
    if (now?.kind === "part_type" && isLiveElement(now) === isLiveElement(was) && (now.definition === was.definition || canonicalJson(now.definition) === canonicalJson(was.definition))) continue;
    changed.add(id);
  }
  return changed.size === 0 ? [] : elementsOfKind(before, "part").filter((part) => changed.has(part.typeId));
}
