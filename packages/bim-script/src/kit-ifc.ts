import { keptProperty, keptSetsCurrent, keptSetsOf, type IfcKeptSet, type IfcKeptValue, type BimElement, type ImportDecision } from "@permitzip/bim-kernel";
import { ScriptRunError, type ScriptContext } from "./context";
import { onWorking } from "./working";

/**
 * Reads of the data an imported element kept from its IFC file: every property set and quantity set the file gave it
 * (its type's merged under its own), with lists, ranges, choices, tables and quantities as the file wrote them. An
 * element that came in from a file keeps them when it converts to a native element; one drawn here has none.
 */

/** What an element kept from the file it was imported from, as `ifc.keptSets` reads it. */
export interface IfcKeptSetsRead {
  readonly elementId: string;
  /** The GlobalId it had in the file; null for an element that didn't come from one. */
  readonly ifcGlobalId: string | null;
  /**
   * True while the element is as it landed with the same openings in it, so its kept quantity sets still describe
   * it; false once it was edited or had a door or window added or taken out (an IFC export then leaves out its
   * quantity sets and the lengths, areas and volumes in its property sets). Its sets stay on it either way.
   */
  readonly quantitiesCurrent: boolean;
  readonly sets: readonly IfcKeptSet[];
}

function elementOf(ctx: ScriptContext, helper: string, elementId: string) {
  if (typeof elementId !== "string" || !elementId) throw new ScriptRunError(`${helper} needs an element id.`);
  return onWorking(ctx, helper, (model) => {
    const el = model.elements[elementId];
    if (!el || ("deleted" in el && el.deleted)) throw new ScriptRunError(`${helper}: there is no element ${elementId} in what this script reads. Read it (reads: { ids: ["${elementId}"] }) or check the id.`);
    return el;
  });
}

/** What a person chose for an imported element where its IFC file was unclear, as `ifc.importChoices` reads it. */
export interface IfcImportChoicesRead {
  readonly elementId: string;
  /** The GlobalId it had in the file; null for an element that didn't come from one. */
  readonly ifcGlobalId: string | null;
  /**
   * Each choice: `pipe_material` (the product chosen for a material word the model didn't know, `fileMaterial`
   * null when the file named none) or `pipe_size` (a listed size reviewed for a pipe the file draws at its nominal
   * size: `drawnMm` across in the file, `outsideMm` now). Empty when it came in as the file says.
   */
  readonly choices: readonly ImportDecision[];
}

export const ifc = {
  /**
   * What the person chose at import for an element where its IFC file was unclear; or, with no id, every element
   * this script reads that came in by such a choice. Choosing happens in the app's import (Propose changes), never
   * in a script. Reads the model only.
   */
  importChoices(ctx: ScriptContext, elementId?: string): readonly IfcImportChoicesRead[] {
    const read = (el: BimElement): IfcImportChoicesRead => {
      const provenance = "provenance" in el ? el.provenance : undefined;
      const globalId = provenance?.ifcGlobalId;
      return { elementId: el.id, ifcGlobalId: typeof globalId === "string" ? globalId : null, choices: provenance?.importChoices ?? [] };
    };
    if (elementId !== undefined) return [read(elementOf(ctx, "ifc.importChoices", elementId))];
    return onWorking(ctx, "ifc.importChoices", (model) => Object.values(model.elements)
      .filter((el) => !("deleted" in el && el.deleted))
      .map(read)
      .filter((row) => row.choices.length > 0)
      .sort((a, b) => a.elementId.localeCompare(b.elementId)));
  },

  /** Every property and quantity set the element kept from its IFC file; none for an element drawn here. Reads the model only. */
  keptSets(ctx: ScriptContext, elementId: string): IfcKeptSetsRead {
    const el = elementOf(ctx, "ifc.keptSets", elementId);
    const sets = onWorking(ctx, "ifc.keptSets", (model) => keptSetsOf(el, model.elements));
    const globalId = "provenance" in el ? el.provenance?.ifcGlobalId : undefined;
    const current = sets.length > 0 && onWorking(ctx, "ifc.keptSets", (model) => keptSetsCurrent(el, model.elements));
    return { elementId, ifcGlobalId: typeof globalId === "string" ? globalId : null, quantitiesCurrent: current, sets };
  },

  /** One kept property or quantity by set and name, as the file wrote it, or null when the element kept none of that name. Reads the model only. */
  keptValue(ctx: ScriptContext, elementId: string, set: string, name: string): IfcKeptValue | null {
    if (typeof set !== "string" || typeof name !== "string") throw new ScriptRunError("ifc.keptValue needs a set name and a property name: ifc.keptValue(ctx, id, \"Pset_WallCommon\", \"FireRating\").");
    const el = elementOf(ctx, "ifc.keptValue", elementId);
    return keptProperty(onWorking(ctx, "ifc.keptValue", (model) => keptSetsOf(el, model.elements)), set, name)?.value ?? null;
  },
};
