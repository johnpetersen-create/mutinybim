// SPDX-License-Identifier: Apache-2.0
import type { ModelState, ViewElement } from "@permitzip/bim-kernel";
import { ScriptRunError, type ScriptContext } from "./context";
import { sliceHoldsAll } from "./slice";
import { sliceOf } from "./working";

/** Use the exact id when present. A display name must identify one live view. */
export function planIn(model: Pick<ModelState, "elements">, ref: string, what: string): ViewElement {
  const direct = model.elements[ref];
  if (direct?.kind === "view" && !direct.deleted) return direct;
  const key = ref.trim().toLowerCase();
  let view: ViewElement | undefined;
  for (const el of Object.values(model.elements)) {
    if (el.kind !== "view" || el.deleted || el.name.trim().toLowerCase() !== key) continue;
    if (view) throw new ScriptRunError(`${what}: more than one view is named "${ref}". Give the view id.`);
    view = el;
  }
  if (!view) throw new ScriptRunError(`${what}: no view "${ref}" in what the script reads. Give its id, or add "view" to reads.kinds.`);
  return view;
}

/** Property edits replace the entire map. A partial read cannot prove that an absent owner was deleted. */
export function livePlacements<T>(ctx: ScriptContext, model: Pick<ModelState, "elements">, kind: "opening" | "run_segment", stored: Readonly<Record<string, T>> | undefined): Record<string, T> {
  const slice = sliceOf(ctx);
  const complete = !slice || sliceHoldsAll(slice, kind);
  return Object.fromEntries(Object.entries(stored ?? {}).filter(([id]) => {
    const owner = model.elements[id];
    return owner ? owner.kind === kind && !("deleted" in owner && owner.deleted) : !complete;
  }));
}
