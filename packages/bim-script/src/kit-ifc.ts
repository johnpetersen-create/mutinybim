import { keptProperty, keptSetsCurrent, keptSetsOf, roomBody, type IfcKeptSet, type IfcKeptValue } from "@permitzip/bim-kernel";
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

/** A room's body as `ifc.roomBody` reads it: what an IFC export sweeps its IfcSpace to. */
export interface IfcRoomBodyRead {
  readonly roomId: string;
  /** Its floor above (negative: below) its level, mm. 0 when it sits on its level. */
  readonly floorOffsetMm: number;
  /**
   * Floor to ceiling, mm, as the room states it (a room brought in from an IFC file keeps its body's). Null: not
   * stated; an IFC export then sweeps it to the next storey, or to a display height it names in its report.
   */
  readonly heightMm: number | null;
}

function elementOf(ctx: ScriptContext, helper: string, elementId: string) {
  if (typeof elementId !== "string" || !elementId) throw new ScriptRunError(`${helper} needs an element id.`);
  return onWorking(ctx, helper, (model) => {
    const el = model.elements[elementId];
    if (!el || ("deleted" in el && el.deleted)) throw new ScriptRunError(`${helper}: there is no element ${elementId} in what this script reads. Read it (reads: { ids: ["${elementId}"] }) or check the id.`);
    return el;
  });
}

export const ifc = {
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

  /** A room's floor offset from its level and its stated height: the body an IFC export writes for it. Reads the model only. */
  roomBody(ctx: ScriptContext, roomId: string): IfcRoomBodyRead {
    const el = elementOf(ctx, "ifc.roomBody", roomId);
    if (el.kind !== "room") throw new ScriptRunError(`ifc.roomBody reads a room; ${roomId} is a ${el.kind}.`);
    const body = roomBody(el);
    return { roomId, floorOffsetMm: body.floorOffsetMm, heightMm: body.heightMm };
  },
};
