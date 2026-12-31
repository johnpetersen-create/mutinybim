import { defineExtensionPoint } from "./packs/contract";
import { activePackSet } from "./packs/scope";
import type { PackSet } from "./packs/set";
import { localBounds, paramValue, partTypeDefinitionSchema, resolveGeometry, type ParamDef, type PartTypeDefinition, type PartVisualAsset } from "./parts";
import type { ParamValue, PartInstance } from "./types";

/**
 * Detailed 3D models drawn at a part's own size (`kernel.part_visual` v1).
 *
 * A `visualAsset` on a part type is one fixed mesh: change the part's length and the mesh stays as it was. A row here
 * draws the mesh from the placed part's values instead, so a longer joist gets a longer mesh and its nail holes keep
 * their size. A part type asks for one by naming the row in its `PART_VISUAL_PARAM` type value. Nothing else opts in.
 *
 * It is for looking at only. Clashes, quantities, schedules, sections, calculations and exports read the part's own
 * geometry and values. A mesh export asks for the detailed model only to say that it left it out. When a row can't
 * draw the part, the part's own geometry is drawn.
 */
export const PART_VISUAL_PARAM = { name: "detailed_model", label: "Detailed 3D model", kind: "text", maxLength: 120 } as const satisfies ParamDef;

/** What a row reads: the part type, and one placed part's effective value of any parameter. */
export interface PartVisualSource {
  readonly definition: PartTypeDefinition;
  readonly value: (name: string) => ParamValue | undefined;
}

export interface PartVisualDef {
  readonly id: string;
  readonly label: string;
  /** The parameters a part type must have for the row to draw it. */
  readonly reads: readonly string[];
  /** The mesh at this part's size, or null when the row can't draw it (a size it doesn't cover). */
  readonly draw: (part: PartVisualSource) => PartVisualAsset | null;
  /** The mesh's extent in the part's own frame, mm, so a part of another shape or origin is refused. Left out: not checked. */
  readonly bounds?: (part: PartVisualSource) => PartVisualBounds | null;
}

export interface PartVisualBounds {
  readonly min: readonly [number, number, number];
  readonly max: readonly [number, number, number];
}

/** How far a detailed model may stand out from the part's own geometry on any side: nail and bolt heads, a plate's lip. */
export const PART_VISUAL_FIT_MM = 25;

export const PART_VISUAL_POINT = defineExtensionPoint<PartVisualDef>({
  id: "kernel.part_visual",
  version: 1,
  label: "Detailed part models",
  idOf: (row) => row.id,
});

export function partVisualRowProblems(items: readonly PartVisualDef[]): string[] {
  return items.flatMap((item) => [
    ...(typeof item.label === "string" && item.label.trim() ? [] : [`detailed part model ${item.id} has no label`]),
    ...(typeof item.draw === "function" ? [] : [`detailed part model ${item.id} has no draw function`]),
    ...(Array.isArray(item.reads) && item.reads.every((name) => typeof name === "string") ? [] : [`detailed part model ${item.id} must list the parameters it reads`]),
  ]);
}

const row = (id: unknown, packs: PackSet): PartVisualDef | undefined =>
  typeof id === "string" && id !== "" ? packs.items(PART_VISUAL_POINT).find((r) => r.id === id) : undefined;

const hasParam = (def: PartTypeDefinition, name: string): boolean => [...def.typeParams, ...def.instanceParams].some((p) => p.name === name);

/**
 * The mesh a placed part is shown with in 3D: the one attached to its type, else the one its type's
 * `PART_VISUAL_PARAM` names, drawn at this part's size. Undefined: draw the part's own geometry.
 */
export function partVisual(definition: PartTypeDefinition, part: Pick<PartInstance, "values"> & Partial<Pick<PartInstance, "mount">>, packs: PackSet = activePackSet()): PartVisualAsset | undefined {
  if (definition.visualAsset) return definition.visualAsset;
  const named = definition.typeValues[PART_VISUAL_PARAM.name];
  // A part laid on its side turns its own solids; these meshes are drawn upright.
  if (named === undefined || part.mount === "on_side") return undefined;
  const found = row(named, packs);
  if (!found?.reads.every((name) => hasParam(definition, name))) return undefined;
  try {
    return found.draw({ definition, value: (name) => paramValue(definition, part.values, name) }) ?? undefined;
  } catch {
    // An add-on's drawing must not take the 3D view down, and a part always has its own geometry to show.
    return undefined;
  }
}

function fits(definition: PartTypeDefinition, drawn: PartVisualBounds): boolean {
  const own = localBounds(resolveGeometry(definition));
  return ([0, 1, 2] as const).every((k) => Math.abs(drawn.min[k] - own.min[k]) <= PART_VISUAL_FIT_MM && Math.abs(drawn.max[k] - own.max[k]) <= PART_VISUAL_FIT_MM);
}

export type PartVisualChange = { readonly ok: true; readonly definition: PartTypeDefinition } | { readonly ok: false; readonly problem: string };

/**
 * A part type set to show a detailed model at its own size, or why it can't in plain words. Its geometry, values and
 * connectors stay as they are, and a fixed mesh attached before is taken off so the new one shows.
 */
export function withPartVisual(definition: PartTypeDefinition, visualId: string, packs: PackSet = activePackSet()): PartVisualChange {
  const found = row(visualId, packs);
  if (!found) return { ok: false, problem: `There is no detailed model "${visualId}" here. Its add-on may be off.` };
  const missing = found.reads.filter((name) => !hasParam(definition, name));
  if (missing.length > 0) {
    return { ok: false, problem: `${definition.typeName} can't show "${found.label}": it has no ${missing.join(", ")} value to draw it from. Place the library part instead.` };
  }
  const { visualAsset: _, ...rest } = definition;
  const next = {
    ...rest,
    typeParams: [...rest.typeParams.filter((p) => p.name !== PART_VISUAL_PARAM.name), { ...PART_VISUAL_PARAM }],
    typeValues: { ...rest.typeValues, [PART_VISUAL_PARAM.name]: visualId },
  };
  if (!partVisual(next, { values: {} }, packs)) return { ok: false, problem: `"${found.label}" can't be drawn at the size of ${definition.typeName}. Its own shape is still shown.` };
  const drawn = found.bounds?.({ definition: next, value: (name) => paramValue(next, {}, name) });
  if (drawn && !fits(next, drawn)) return { ok: false, problem: `"${found.label}" is another shape than ${definition.typeName}, or starts from another point, so it would be drawn in the wrong place. Place the library part instead.` };
  const read = partTypeDefinitionSchema.safeParse(next);
  return read.success ? { ok: true, definition: read.data } : { ok: false, problem: `${definition.typeName} can't show "${found.label}": ${read.error.issues[0]?.message ?? "its definition can't be saved"}.` };
}
