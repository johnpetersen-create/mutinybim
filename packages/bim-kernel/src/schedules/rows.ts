import { fieldProviderRegistry } from "../fields/providers";
import { activePackSet } from "../packs/scope";
import type { ScheduleDefinitionV2 } from "./definition";
import { openScheduleWithFallback, type ScheduleModel, type ScheduleReads } from "./engine/session";
import type { RowSet } from "./engine/types";

/** A list schedule's rows and what they were read from. */
export interface ScheduleRows {
  readonly rows: RowSet;
  /** Absent: nothing but the definition (a typed table). */
  readonly reads?: ScheduleReads;
}

interface Entry extends ScheduleRows {
  /** Everything besides the elements the rows can follow. */
  readonly on: readonly unknown[];
}

const byElements = new WeakMap<ScheduleModel["elements"], WeakMap<ScheduleDefinitionV2, Entry>>();

/**
 * `def`'s rows on this state of the model, worked out once however many
 * drawings read them: the schedule on its sheet and every chart of it. Throws
 * `ScheduleDefinitionError` when the schedule can't be built, as the engine does.
 */
export function scheduleRowsOf(model: ScheduleModel, def: ScheduleDefinitionV2): ScheduleRows {
  const on: readonly unknown[] = [model.connections, model.settings, activePackSet(), fieldProviderRegistry()];
  let table = byElements.get(model.elements);
  if (!table) byElements.set(model.elements, (table = new WeakMap()));
  const hit = table.get(def);
  if (hit?.on.every((v, i) => v === on[i])) return hit;
  const session = openScheduleWithFallback(model, def, { viewId: "paper", revision: 0 });
  const reads = session.reads?.();
  const entry: Entry = { rows: session.rows(), ...(reads ? { reads } : {}), on };
  table.set(def, entry);
  return entry;
}
