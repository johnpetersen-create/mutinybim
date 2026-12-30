import { projectMaterialRecordId, resolveElementMaterial } from "../materials";
import { elementsOfKind, readonlyElementValues } from "../store";
import type { BimElement, Wall } from "../types";
import { hasElementTypeFields } from "./feature";
import { studSpaceRecordIds, wallMaterialKey } from "./material-layers";

type Elements = Readonly<Record<string, BimElement>>;

/**
 * The walls that a project material or layer set among `ids` can make solid or open to something, though the walls' own
 * records stay the same. A glazed material leaves a wall's recesses uncut, and a layer set says where its studs are. Ask
 * both sides of an edit.
 */
export function wallsOfMaterials(elements: Elements, ids: Iterable<string>): readonly Wall[] {
  const records = new Set<string>();
  for (const id of ids) if (wallMaterialKey(elements[id])) records.add(id);
  if (records.size === 0) return [];
  return elementsOfKind(elements, "wall").filter((wall) => {
    const material = wall.cuts && resolveElementMaterial({ elements }, wall);
    return (material && records.has(projectMaterialRecordId(material.id))) || studSpaceRecordIds(elements, wall).some((id) => records.has(id));
  });
}

/** At most this many placed elements count as reached by the types in one set of ids (`withTypeInstances`). */
export const TYPE_INSTANCE_REACH_LIMIT = 5_000;

/** What `withTypeInstances` gives: the ids with the instances added, and how many it added and left out. */
export interface TypeInstanceReach {
  /** The ids given, then the instances added (sorted by id). */
  readonly ids: readonly string[];
  /** Instances added: live elements that name a type among the ids and are not among them. */
  readonly added: number;
  /** Instances past the limit, left out (0 when every one fits). */
  readonly omitted: number;
}

/**
 * `ids` plus every live element that names a `part_type` or `element_type`
 * among them. A type has no body of its own: an edit to it reshapes its
 * placed parts (or its walls, beams, columns...), so a check scoped to what
 * changed reads those. A recessed wall whose project material is among them
 * counts too, and one whose studs they decide (`wallsOfMaterials`). One pass
 * over the model, only when a type is among `ids`. Bounded: at most `limit`
 * instances are added, lowest ids first; the rest are counted in `omitted` so
 * a caller can say the scope was cut short.
 */
export function withTypeInstances(elements: Elements, ids: readonly string[], limit = TYPE_INSTANCE_REACH_LIMIT): TypeInstanceReach {
  const types = new Set<string>();
  for (const id of ids) {
    const kind = elements[id]?.kind;
    if (kind === "part_type" || kind === "element_type") types.add(id);
  }
  const given = new Set(ids);
  const found: string[] = [];
  for (const wall of wallsOfMaterials(elements, ids)) if (!given.has(wall.id) && !(wall.typeId && types.has(wall.typeId))) found.push(wall.id);
  if (types.size > 0) for (const el of readonlyElementValues(elements)) {
    const typeId = el.kind === "part" ? el.typeId : hasElementTypeFields(el) ? el.typeId : undefined;
    if (typeId === undefined || !types.has(typeId) || given.has(el.id)) continue;
    if ("deleted" in el && el.deleted === true) continue;
    found.push(el.id);
  }
  if (found.length === 0) return { ids, added: 0, omitted: 0 };
  found.sort();
  const kept = found.slice(0, Math.max(0, limit));
  return { ids: [...ids, ...kept], added: kept.length, omitted: found.length - kept.length };
}
