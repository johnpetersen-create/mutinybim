// SPDX-License-Identifier: Apache-2.0
import { revitSystemOf } from "../import/revit-mep";
import type { LinkedSystem } from "@permitzip/bim-kernel";
import { boundedSystems, type OwnerFacts } from "./owner-facts";

/** One property Revit writes of the system a piece is in, with the set it is in. */
export interface RevitWord {
  readonly set: string;
  readonly name: string;
  readonly value: string;
  /** The value is longer in the file. */
  readonly cut?: true;
}

const TYPE_PREFIX = /^(?:piping|duct)\s+system\s*:\s*/i;

/** Every value a property has, on the object or else on its type. */
function valuesOf(key: string, own: readonly RevitWord[], type: readonly RevitWord[]): readonly string[] {
  for (const words of [own, type]) {
    const values = new Set(words.filter((word) => word.name === key).map((word) => word.value.replace(key === "System Type" ? TYPE_PREFIX : "", "").trim()).filter(Boolean));
    if (values.size > 0) return [...values];
  }
  return [];
}

/**
 * The systems Revit's own properties put an object in, by the importer's
 * reading of them (`revitSystemOf`), which takes no list. A list is no quarrel
 * here: equipment on two systems is both disciplines' work, so each kind it
 * names is given. So are the kinds of sets that disagree, with a system the
 * file doesn't tell: which of them is right isn't known. A name with no kind
 * gives none.
 */
export function revitSystems(own: readonly RevitWord[], type: readonly RevitWord[]): readonly LinkedSystem[] {
  const cut = [...own, ...type].some((word) => word.cut), one = revitSystemOf(own, type);
  if (one !== "conflict") return one && one.classification !== null ? boundedSystems([{ name: one.name, objectType: one.classification }], cut) : [];
  const classified = valuesOf("System Classification", own, type), kinds = classified.length > 0 ? classified : valuesOf("System Type", own, type);
  const systems = [...new Set(kinds.flatMap((kind) => kind.split(",")).map((kind) => kind.trim()).filter(Boolean))].map((objectType) => ({ objectType }));
  return systems.length > 0 ? boundedSystems(systems, cut || kinds.length > 1 || valuesOf("System Name", own, type).length > 1) : [];
}

/** An object's facts as the index gives them: Revit's words as the systems they name. */
export function withRevitSystems({ revit, ...said }: OwnerFacts): Omit<OwnerFacts, "revit"> & { readonly revitSystems?: readonly LinkedSystem[] } {
  const named = revit ? revitSystems(revit.own, revit.type) : [];
  return { ...said, ...(named.length > 0 ? { revitSystems: named } : {}) };
}
