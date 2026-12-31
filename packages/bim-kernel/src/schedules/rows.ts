import type { SchedulePhase } from "./phase";
import { fieldProviderRegistry } from "../fields/providers";
import { activePackSet } from "../packs/scope";
import { modelPolicyFor, policyDependencyChanged, policyForModel, type PolicyContext } from "../policy/context";
import type { ScheduleDefinitionV2 } from "./definition";
import { openScheduleWithFallback, type ScheduleModel, type ScheduleReads } from "./engine/session";
import { ScheduleDefinitionError, type RowSet } from "./engine/types";

/** A list schedule's rows and what they were read from. */
export interface ScheduleRows {
  readonly rows: RowSet;
  /** Absent: nothing but the definition (a typed table). */
  readonly reads?: ScheduleReads;
}

interface Entry extends ScheduleRows {
  /** Everything besides the elements and policy the rows can follow. */
  readonly on: readonly unknown[];
  /** The policy snapshot used when these rows were built. */
  readonly policy: PolicyContext | undefined;
}

const byElements = new WeakMap<ScheduleModel["elements"], WeakMap<ScheduleDefinitionV2, Entry>>();

/**
 * `def`'s rows on this state of the model, worked out once however many
 * drawings read them: the schedule on its sheet and every chart of it. Throws
 * `ScheduleDefinitionError` when the schedule can't be built, as the engine does.
 */
export function scheduleRowsOf(model: ScheduleModel, def: ScheduleDefinitionV2, phase: SchedulePhase = {}, policy?: PolicyContext): ScheduleRows {
  const effectivePolicy = policyForModel(policy ?? modelPolicyFor(model.modelId), model.modelId);
  const on: readonly unknown[] = [model.modelId, model.connections, model.settings, activePackSet(), fieldProviderRegistry(), phase.phaseId, phase.phaseFilterId];
  let table = byElements.get(model.elements);
  if (!table) byElements.set(model.elements, (table = new WeakMap()));
  const hit = table.get(def);
  if (hit && hit.on.every((v, i) => v === on[i]) && !policyDependencyChanged(hit.reads?.policy, hit.policy, effectivePolicy)) return hit;
  const session = openScheduleWithFallback(model, def, { viewId: "paper", revision: 0, phase, ...(effectivePolicy !== undefined ? { policy: effectivePolicy } : {}) });
  const reads = session.reads?.();
  const entry: Entry = { rows: session.rows(), ...(reads ? { reads } : {}), on, policy: effectivePolicy };
  table.set(def, entry);
  return entry;
}

/** The kinds of record `def`'s rows and columns read. None for a typed table, and for a definition the engine refuses: that prints its problems. */
export function scheduleReadKinds(model: ScheduleModel, def: ScheduleDefinitionV2, phase?: SchedulePhase, policy?: PolicyContext): readonly string[] {
  try {
    return scheduleRowsOf(model, def, phase, policy).reads?.kinds ?? [];
  } catch (err) {
    if (err instanceof ScheduleDefinitionError) return [];
    throw err;
  }
}
