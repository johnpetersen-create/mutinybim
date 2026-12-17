import { builtinPartType, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { ScriptRunError, type ScriptContext } from "./context";
import { onWorkingIfAny } from "./working";

/**
 * A part type as an edit names it: the id, plus the starter or firm library
 * definition when the model doesn't have that type yet (the kernel pins it
 * into the model with the edit). Shared by `equipment.changeType` and
 * `routes.resize({ retypeEnd })`, so both resolve a type the same way.
 */
export function partTypeRef(ctx: ScriptContext, typeId: string, helper: string): { readonly typeId: string; readonly partType?: PartTypeDefinition } {
  // The working model when the script has one (it sees types outside the script's reads), else the slice.
  const known = onWorkingIfAny(ctx, (model) => model.elements[typeId] !== undefined) ?? ctx.model.find(typeId) !== undefined;
  if (known) return { typeId };
  const partType = builtinPartType(typeId)?.definition ?? ctx.model.libraryPart(typeId);
  if (!partType) throw new ScriptRunError(`${helper}: part type "${typeId}" isn't in this model or the starter library.`);
  return { typeId, partType };
}
