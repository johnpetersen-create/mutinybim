import { compareSheetKeynotes, type KeynoteConsistencyOptions, type KeynoteConsistencyReport } from "@permitzip/bim-kernel";
import { ScriptRunError, type ScriptContext } from "./context";
import { onCompleteWorking } from "./working";

export type { KeynoteConsistencyOptions, KeynoteConsistencyReport, SheetKeynoteLocation } from "@permitzip/bim-kernel";

export function checkKeynoteConsistency(ctx: ScriptContext, input: KeynoteConsistencyOptions): KeynoteConsistencyReport {
  return onCompleteWorking(ctx, "documents.checkKeynoteConsistency", (model) => {
    const result = compareSheetKeynotes(model, input);
    if (typeof result === "string") throw new ScriptRunError(result);
    return result;
  });
}
