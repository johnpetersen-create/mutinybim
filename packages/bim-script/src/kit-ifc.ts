import { keptProperty, keptSetsCurrent, keptSetsOf, meshFileBodies, meshFileBodyOf, meshFileInfoOf, type IfcKeptSet, type IfcKeptValue, type MeshFileBounds } from "@permitzip/bim-kernel";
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

/** A part whose shape is a mesh kept from its IFC file, as `ifc.mesh` reads it. */
export interface IfcMeshRead {
  readonly elementId: string;
  /** The part type that names the mesh file (the part's type, or the type itself when read by its id). */
  readonly typeId: string;
  /** The `mesh_file` record's id, and the file's content digest (`sha384:<hex>`): the file is kept beside the model under it. */
  readonly fileId: string;
  readonly digest: string;
  readonly format: "mbmesh";
  readonly bytes: number;
  readonly vertices: number;
  readonly triangles: number;
  /** In the part's own frame, millimetres. */
  readonly unit: "mm";
  readonly bounds: MeshFileBounds;
  /** Measured from the mesh: what it encloses (mm³) and its surface (mm²). */
  readonly volumeMm3: number;
  readonly areaMm2: number;
  /** Whether this host has the file loaded, so the part draws; a part whose file isn't loaded draws nothing. */
  readonly loaded: boolean;
  /** Always false: the part can be moved, copied, deleted and scheduled, but its shape can't be edited. */
  readonly shapeEditable: false;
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

  /**
   * The mesh file a part (or part type) takes its shape from, when it came in from an IFC file as a free-form mesh:
   * its digest, counts, box, volume and area, and whether it is loaded here. Null for any other element. Reads the
   * model only.
   */
  mesh(ctx: ScriptContext, elementId: string): IfcMeshRead | null {
    const el = elementOf(ctx, "ifc.mesh", elementId);
    return onWorking(ctx, "ifc.mesh", (model) => {
      const type = el.kind === "part_type" ? el : el.kind === "part" ? model.elements[el.typeId] : undefined;
      if (!type || type.kind !== "part_type") return null;
      const body = meshFileBodyOf(type.definition);
      if (!body) return null;
      const info = meshFileInfoOf(model.elements[body.fileId]);
      if (!info || info.digest !== body.contentHash) return null;
      return {
        elementId, typeId: type.id, fileId: body.fileId, digest: info.digest, format: info.format, bytes: info.bytes,
        vertices: info.vertices, triangles: info.triangles, unit: info.unit, bounds: info.bounds,
        volumeMm3: info.volumeMm3, areaMm2: info.areaMm2, loaded: meshFileBodies.has(info.digest), shapeEditable: false,
      };
    });
  },
};
