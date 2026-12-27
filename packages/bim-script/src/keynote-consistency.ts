import { compareSheetKeynotes, type KeynoteConsistencyOptions, type KeynoteConsistencyReport } from "@permitzip/bim-kernel";
import { ScriptRunError, type ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { onCompleteWorking } from "./working";

export type { KeynoteConsistencyOptions, KeynoteConsistencyReport, SheetKeynoteLocation } from "@permitzip/bim-kernel";

const KEYNOTE_OPTIONS = knownOptionKeys<KeynoteConsistencyOptions>({ sheetIds: true, tableId: true });

export function checkKeynoteConsistency(ctx: ScriptContext, input: KeynoteConsistencyOptions): KeynoteConsistencyReport {
  assertKnownOptions(input, KEYNOTE_OPTIONS, "documents.checkKeynoteConsistency");
  return onCompleteWorking(ctx, "documents.checkKeynoteConsistency", (model) => {
    const result = compareSheetKeynotes(model, input);
    if (typeof result === "string") throw new ScriptRunError(result);
    return result;
  });
}
