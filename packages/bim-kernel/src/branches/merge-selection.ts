import { asElementId, type BimElement, type Connection, type ElementId } from "../types";
import { treeNetwork } from "../tree-network";
import type { BranchMergeIntoInput, BranchMergeIntoPlan } from "./merge-into";
import { mergeDependencies } from "./merge-deps";
import { sameMergeContent } from "./merge";
import { tryLanding } from "./try-landing";
import { mergeIncludeIdsSchema } from "./merge-types";

export class MergeSelectionError extends Error {}

/** Project the incoming delta only. Keep the complete target side for locks and retained dependents. */
export function selectedMergeInput(input: BranchMergeIntoInput, ids: readonly ElementId[]): BranchMergeIntoInput {
  if (!mergeIncludeIdsSchema.safeParse(ids).success) throw new MergeSelectionError("Supply 1 to 5,000 distinct element ids in includeIds.");
  const selected = new Set(ids);
  const changedOnSource = input.changedOnSource.filter(id => selected.has(id));
  const changed = new Set(changedOnSource);
  for (const choice of input.resolutions ?? []) {
    if ("elementIds" in choice) throw new MergeSelectionError("Use individual resolutions with includeIds. Omit grouped choices.");
    if (!selected.has(asElementId(choice.elementId))) throw new MergeSelectionError(`The resolution for ${choice.elementId} is outside includeIds.`);
  }
  const together = (c: Connection) => {
    const a = selected.has(c.a.elementId);
    const b = selected.has(c.b.elementId);
    if (a !== b) throw new MergeSelectionError(`Select both ends of the changed connection between ${c.a.elementId} and ${c.b.elementId}.`);
    // Connection deltas can exist without a write to either endpoint record.
    if (a) changed.add(c.a.elementId).add(c.b.elementId);
    return a;
  };
  const { includeIds: _ids, settings: _settings, connections, ...rest } = input;
  const source = connections && { added: connections.source.added.filter(together), removed: connections.source.removed.filter(together) };
  for (const id of selected) {
    if (!changed.has(id)) throw new MergeSelectionError(`The source has no change for ${id} since the merge base. Check includeIds.`);
  }
  return {
    ...rest,
    changedOnSource,
    ...(connections && source ? { connections: { target: connections.target, source } } : {}),
  };
}

/** A leaf edit must still update the network's calculated totals. Compare
 * every other field, including derived geometry and sibling parameters. */
function sameExceptTotals(before: BimElement | null, after: BimElement | null): boolean {
  if (!before || !after || before.kind !== after.kind) return before === after;
  let record = after;
  for (const total of treeNetwork().totals) {
    const prior = total.stored(before);
    const next = total.stored(record);
    if (prior !== undefined && next !== undefined && prior !== next) record = total.withTotal(record, prior);
  }
  return sameMergeContent(before, record);
}

/** Use the same host, joint, document and removal dependencies as reviewed merges.
 * Check final writes, since a resolution can also leave a needed record out. */
export function verifySelectedWrites(input: BranchMergeIntoInput, plan: BranchMergeIntoPlan): void {
  const records = new Map<ElementId, BimElement | null>();
  const written = new Set(plan.writes.map(w => w.elementId));
  for (const id of input.changedOnSource) {
    if (!written.has(id) && !sameMergeContent(input.source(id), input.target(id))) records.set(id, input.source(id));
  }
  for (const w of plan.writes) records.set(w.elementId, w.record);
  const needs = mergeDependencies(records, { targetOf: input.target, targetSettings: input.settings?.target, connectionsOf: () => [] });
  for (const id of written) {
    const missing = needs.get(id)?.filter(ref => !written.has(ref));
    if (missing?.length) throw new MergeSelectionError(`${id} needs changes to ${missing.slice(0, 5).join(", ")}. Include the required records and preview again.`);
  }
  // A selected host can move an omitted or explicitly kept element during
  // derivation. Check only records the kernel reports changing on the target.
  const target = input.targetModel;
  if (!target || (!written.size && !plan.addConnections.length && !plan.removeConnections.length)) return;
  const landed = tryLanding(target, plan.writes, { add: plan.addConnections, remove: plan.removeConnections });
  if (!landed.ok) throw new MergeSelectionError(`The selected changes cannot land together. ${landed.error.message}`);
  for (const id of [...landed.changedIds, ...landed.removedIds]) {
    if (written.has(id) || sameExceptTotals(target.elements[id] ?? null, landed.model.elements[id] ?? null)) continue;
    throw new MergeSelectionError(`The selection would also change "${id}". Include the affected changes together or omit the change that affects it.`);
  }
}
