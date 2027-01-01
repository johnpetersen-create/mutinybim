// SPDX-License-Identifier: Apache-2.0
import type { ModelState } from "../types";
import { planReconciliation, type ReconcileChoice, type ReconciliationOrigin, type ReconciliationForkBase } from "./reconciliation";

interface Row {
  id: string;
  dependencies: readonly string[];
  blocked: boolean;
  state: string;
  caution?: string;
  target?: string;
}

/** Close only unambiguous dependencies. Never turn an explicit defer into an
 * adoption or silently acknowledge a changed mapping as reviewed. */
export function reconciliationDependencies(rows: readonly Row[], choices: readonly ReconcileChoice[]) {
  const byId = new Map<string, Row>(rows.map(r => [r.id, r]));
  const next = new Map(choices.map(c => [c.id, c]));
  if (next.size !== choices.length) throw Error("Choose once per object.");
  const queue = new Set(choices.filter(c => c.action === "adopt").map(c => c.id));
  for (const id of queue) for (const dep of byId.get(id)?.dependencies ?? []) {
    const r = byId.get(dep);
    if (!r || r.blocked || r.caution || next.has(dep) || (r.state !== "new" && r.state !== "match")) continue;
    if (next.size >= 2000) throw Error("Select fewer objects before including dependencies.");
    next.set(dep, { id: dep, action: r.target ? "keep" : "adopt" });
    if (!r.target) queue.add(dep);
  }
  return [...next.values()];
}

/** Resolve the optional closure from exactly the same pinned models as the final plan. */
export function planReconciliationSelection(local: ModelState, incoming: ModelState,
  request: { choices: readonly ReconcileChoice[]; includeDependencies?: boolean }, origin?: ReconciliationOrigin, forkBase?: ReconciliationForkBase) {
  if (!request.includeDependencies || !request.choices.some(c => c.action === "adopt"))
    return planReconciliation(local, incoming, request.choices, origin, forkBase);
  const { rows } = planReconciliation(local, incoming, [], origin, forkBase);
  return planReconciliation(local, incoming, reconciliationDependencies(rows, request.choices), origin, forkBase);
}
