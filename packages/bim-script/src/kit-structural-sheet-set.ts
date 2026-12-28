// SPDX-License-Identifier: Apache-2.0
/** Lay out a structural drawing set in its reading order. */
import { availableViewName, compareSheetNumbers, documentIndex, elementsOfKind, isLiveElement, isReadonlyArray, resolveLevelRef, sheetLayoutCommand, sheetReferenceKey } from "@permitzip/bim-kernel";
import { planStructuralSheetSet, structureOnlyCategoryOverrides, type StructuralSheetMaterial, type StructuralSheetPlanEntry } from "@permitzip/bim-pack-structural";
import { measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { documents } from "./kit-documents";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { ScriptReadError, sliceHoldsAll } from "./slice";
import { onWorking, sliceOf, withWorkingEdits } from "./working";

export type { StructuralSheetMaterial };

export interface StructuralSheetSetSpec {
  /** Detail series to include: "concrete", "cmu", "cfs", "steel", "wood". Steel, CMU and CFS when left out. */
  readonly materials?: readonly StructuralSheetMaterial[];
  /** Plan segments, such as ["Area A", "Area B"]: each plan sheet is repeated per segment. */
  readonly areas?: readonly string[];
  readonly generalNotesSheets?: number;
  /** The levels that get plans, by id or name; the lowest is the foundation. Every level when left out: name them to skip reference levels such as a top of parapet. */
  readonly levels?: readonly string[];
}

export interface StructuralSheetSetResult {
  /** The whole set in reading order. `created` is false where a sheet already had that number: its saved number and title are returned. The kind and level describe the planned position. */
  readonly sheets: readonly (StructuralSheetPlanEntry & { readonly sheetId: string; readonly created: boolean })[];
  /** The structure-only 3D view placed on the new overall 3D sheet; null when that sheet already existed. */
  readonly view3dId: string | null;
}

const VIEW_NAME = "3D Structural View";
const READ_KINDS = ["level", "sheet", "view", "viewport"] as const;
const OPTIONS = knownOptionKeys<StructuralSheetSetSpec>({ materials: true, areas: true, generalNotesSheets: true, levels: true });

function sheetSet(ctx: ScriptContext, spec: StructuralSheetSetSpec = {}): StructuralSheetSetResult {
  const helper = "structural.sheetSet";
  if (!spec || typeof spec !== "object" || isReadonlyArray(spec)) throw new ScriptRunError(`${helper}: give the options as an object.`);
  assertKnownOptions(spec, OPTIONS, helper);
  const slice = sliceOf(ctx);
  const unread = slice ? READ_KINDS.filter((kind) => !sliceHoldsAll(slice, kind)) : [];
  if (unread.length) throw new ScriptReadError(`${helper} needs every ${unread.join(", ")} in the model. Set reads: { levels: true, kinds: ["sheet", "view", "viewport"] }, run without a level or zone filter, and try again.`);
  const materials = spec.materials === undefined ? ["cmu", "cfs", "steel"] as const : spec.materials;
  const { levels, existing, views } = onWorking(ctx, helper, (model) => {
    const live = elementsOfKind(model.elements, "level").filter(isLiveElement);
    const levels = spec.levels === undefined ? live : [];
    if (spec.levels !== undefined) {
      if (!isReadonlyArray(spec.levels)) throw new ScriptRunError(`${helper}: give levels as a list of ids or names.`);
      const seen = new Set<string>();
      for (const ref of spec.levels) {
        if (typeof ref !== "string" || !ref.trim()) throw new ScriptRunError(`${helper}: give every level an id or a name.`);
        const resolved = resolveLevelRef(live, ref);
        if (!resolved.ok) throw new ScriptRunError(`${helper}: ${resolved.message}`);
        if (seen.has(resolved.level.id)) throw new ScriptRunError(`${helper}: level "${resolved.level.name}" is listed twice.`);
        seen.add(resolved.level.id);
        levels.push(resolved.level);
      }
    }
    const docs = documentIndex(model);
    return {
      levels,
      views: new Set(docs.views.map((v) => sheetReferenceKey(v.name))),
      existing: new Map(docs.sheets.map((s) => [sheetReferenceKey(s.number), s])),
    };
  });
  let plan: readonly StructuralSheetPlanEntry[];
  try {
    plan = planStructuralSheetSet({ levels, materials, areas: spec.areas, generalNotesSheets: spec.generalNotesSheets });
  } catch (error) {
    throw new ScriptRunError(`structural.sheetSet: ${error instanceof Error ? error.message : String(error)}`);
  }

  // All or nothing: a title refused halfway leaves no sheets behind for a script that catches the error.
  return withWorkingEdits(ctx, helper, () => {
    let view3dId: string | null = null;
    const sheets = [...plan].sort(compareSheetNumbers).map((entry) => {
      const taken = existing.get(sheetReferenceKey(entry.number));
      if (taken) return { ...entry, number: taken.number, name: taken.title, sheetId: taken.id, created: false };
      const sheetId = documents.sheet(ctx, { number: entry.number, name: entry.name, discipline: "structure" });
      if (entry.kind === "overall_3d") {
        const base = views.has(sheetReferenceKey(VIEW_NAME)) ? `${VIEW_NAME} (${entry.number})` : VIEW_NAME;
        const name = availableViewName(base, views);
        if (!name) throw new ScriptRunError(`${helper}: the generated names for "${base}" are taken. Rename a view and try again.`);
        view3dId = documents.view3d(ctx, { name, projection: "orthographic", lookFrom: "south_west" });
        documents.setView(ctx, view3dId, { discipline: "structure", categoryOverrides: structureOnlyCategoryOverrides() });
        documents.place(ctx, sheetId, view3dId, { x: measure("length", 407, "mm"), y: measure("length", 297, "mm") });
        const { layout, command } = onWorking(ctx, helper, (model) => sheetLayoutCommand(model, sheetId, { mode: "pack", fitScales: true }));
        const [unplaced] = layout.unplaced;
        if (unplaced) throw new ScriptRunError(`${helper}: cannot place "${name}" on ${entry.number}. ${unplaced.reason}`);
        if (command) ctx.editSteps(command);
      }
      return { ...entry, sheetId, created: true };
    });
    return { sheets, view3dId };
  });
}

export const structuralSheetSet = Object.freeze({ sheetSet });
