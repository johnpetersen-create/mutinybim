// SPDX-License-Identifier: Apache-2.0
import { activePackSet } from "../../packs/scope";
import { packSetReadsRecorded, type PackSet } from "../../packs/set";
import { systemRunLength } from "../../qto/run-bill-of-materials";
import { isFrozenElements } from "../../store";
import type { BimElement } from "../../types";

type Elements = Readonly<Record<string, BimElement>>;

// The system's runs, measured: re-read when any run changes.
// The filter, quantity and size columns share the same measurement. Keep
// only scalar values here so a schedule does not retain a second list of ids.
type RunFields = { readonly length: number; readonly sizes: string } | null;
type RunScope = "all" | "new";
const runFieldsByModel = new WeakMap<Elements, { set: PackSet; values: Map<string, RunFields> }>();
export function systemRunFields(elements: Elements, id: string, scope: RunScope = "all"): RunFields {
  const key = `${scope}|${id}`;
  let index;
  if (isFrozenElements(elements) && !packSetReadsRecorded()) {
    const set = activePackSet();
    index = runFieldsByModel.get(elements);
    if (!index || index.set !== set) {
      index = { set, values: new Map<string, RunFields>() };
      runFieldsByModel.set(elements, index);
    }
    const cached = index.values.get(key);
    if (cached !== undefined) return cached;
  }
  const runs = systemRunLength(elements, id, { newOnly: scope === "new" });
  const result = runs ? { length: runs.quantity, sizes: runs.sizes.map((s) => s.size).join(", ") } : null;
  index?.values.set(key, result);
  return result;
}
