// SPDX-License-Identifier: Apache-2.0
import type { BimElement } from "../types";

/**
 * Fields an edit, a landing or a record upgrade changes without changing what the element is: its edit bookkeeping,
 * its schema version, and a class the upgrade fills in from recognition (`classSource: "recognised"`; such a class
 * follows the fields, so a change of class shows in them).
 */
const NOT_FINGERPRINTED: ReadonlySet<string> = new Set(["reconciliation", "version", "authoredRev", "schemaVersion", "classSource"]);

/**
 * Fields the model works out from others whenever it lands or edits a record, by kind: a door's or window's place
 * on its wall follows its host and its offset, a tag's follows its target, a dimension measures what it points at.
 * Landing an import works them out again (a hosted opening's place to the wall's own rounding), so they are not part
 * of what the element is; the fields they follow are.
 */
const DERIVED: Readonly<Record<string, readonly string[]>> = { opening: ["position"], tag: ["position"], dimension: ["valueMm"] };

/**
 * The element's own fields, without edit bookkeeping and what the model works out from the rest. A run's
 * `flow` is the sum of the loads beyond it, so it changes when something else is edited. It counts as `runFlow`: 0, which
 * is what an import gives every run, so a stamp is the same text as before flows were left out, for older versions too.
 */
export function designFields(el: BimElement, runFlow = 0): Record<string, unknown> {
  const rest: Record<string, unknown> = {};
  const recognised = Reflect.get(el, "classSource") === "recognised";
  const derived = DERIVED[el.kind];
  for (const [key, v] of Object.entries(el)) {
    if (NOT_FINGERPRINTED.has(key) || (recognised && key === "classId") || derived?.includes(key)) continue;
    rest[key] = key === "flow" && el.kind === "run_segment" ? runFlow : v;
  }
  return rest;
}
