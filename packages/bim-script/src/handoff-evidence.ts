import { handoffSourceReceipt, type HandoffSnapshot, type ModelState } from "@permitzip/bim-kernel";
import { ScriptRunError, type ScriptContext } from "./context";
import { onWorkingWithTouched, sliceOf } from "./working";

export type { HandoffSnapshot, HandoffSourcePin, HandoffSourceReceipt, HandoffValue } from "@permitzip/bim-kernel";
export { handoffValue } from "@permitzip/bim-kernel";

/** Check the saved source pointer, not the physical file or interpretation of its contents. */
export const handoffSource = handoffSourceReceipt;

/** Handoffs attest to read data, not a model that the same script has just proposed. */
export function savedHandoff<T>(
  ctx: ScriptContext,
  name: string,
  expected: HandoffSnapshot | undefined,
  read: (model: ModelState) => T,
): T {
  const slice = sliceOf(ctx);
  return onWorkingWithTouched(ctx, name, (model, touched) => {
    if (!slice || touched.length > 0 || slice.revision !== model.revision || slice.modelId !== model.modelId) {
      throw new ScriptRunError(`Run ${name} on a saved model without proposing edits in the same script.`);
    }
    if (expected !== undefined && (expected.modelId !== model.modelId || expected.revision !== model.revision)) {
      throw new ScriptRunError(`The saved model or revision changed. Review the current revision before preparing ${name}.`);
    }
    return read(model);
  });
}
