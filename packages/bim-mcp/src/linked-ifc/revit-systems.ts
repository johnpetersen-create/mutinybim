// SPDX-License-Identifier: Apache-2.0
import { revitSystemOf } from "@permitzip/bim-ifc/revit-mep";
import type { LinkedSystem } from "@permitzip/bim-kernel";

/** One property Revit writes of the system a piece is in, with the set it is in. */
export interface RevitWord {
  readonly set: string;
  readonly name: string;
  readonly value: string;
}

const TYPE_PREFIX = /^(?:piping|duct)\s+system\s*:\s*/i;

/** The one value a property has, on the object or else on its type; null when its sets disagree. */
function oneOf(key: string, own: readonly RevitWord[], type: readonly RevitWord[]): string | null | undefined {
  for (const words of [own, type]) {
    const values = new Set(words.filter((word) => word.name === key).map((word) => word.value.replace(key === "System Type" ? TYPE_PREFIX : "", "").trim()).filter(Boolean));
    if (values.size > 0) return values.size === 1 ? [...values][0] : null;
  }
  return undefined;
}

/**
 * The systems Revit's own properties put an object in, by the importer's
 * reading of them (`revitSystemOf`), which takes no list. A list is no quarrel
 * here: equipment on two systems is both disciplines' work, so each kind it
 * names is given. Sets that disagree, or a name with no kind, give none.
 */
export function revitSystems(own: readonly RevitWord[], type: readonly RevitWord[]): readonly LinkedSystem[] {
  const one = revitSystemOf(own, type);
  if (one !== "conflict") return one && one.classification !== null ? [{ name: one.name, objectType: one.classification }] : [];
  const stated = oneOf("System Classification", own, type), kinds = stated === undefined ? oneOf("System Type", own, type) : stated;
  if (!kinds || oneOf("System Name", own, type) === null) return [];
  return [...new Set(kinds.split(",").map((kind) => kind.trim()).filter(Boolean))].map((objectType) => ({ objectType }));
}
