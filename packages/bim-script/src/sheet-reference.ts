import { documentIndex, type ModelState, type Sheet } from "@permitzip/bim-kernel";
import { ScriptRunError, type ScriptContext } from "./context";
import { ScriptReadError, sliceHoldsAll } from "./slice";
import { sliceOf } from "./working";

/** Match a live id first, then a number or title in model order within the working slice. */
export function resolveSheetElement(ctx: ScriptContext, model: ModelState, ref: string, hint = ""): Sheet {
  const trimmed = ref.trim();
  const direct = model.elements[trimmed];
  if (direct && direct.kind === "sheet" && !direct.deleted) return direct;
  const lower = trimmed.toLowerCase();
  for (const sheet of documentIndex(model).sheets) {
    if (sheet.number.toLowerCase() === lower || sheet.title.toLowerCase() === lower) return sheet;
  }
  // A miss is conclusive only if the script read every sheet.
  const slice = sliceOf(ctx);
  if (slice && !sliceHoldsAll(slice, "sheet")) {
    throw new ScriptReadError(`Sheet "${ref}" isn't in what this script reads, so this run can't see it, though the model may have it. Add "sheet" to reads.kinds or include the sheet ID in reads.ids, then run the script again.`);
  }
  throw new ScriptRunError(`Sheet "${ref}" was not found.${hint}`);
}
