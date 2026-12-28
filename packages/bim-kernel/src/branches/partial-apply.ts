/**
 * Keep some of a proposal's changes and drop the rest (#2267).
 *
 * A reviewer steps through a proposal's added, changed and removed elements
 * and keeps or drops each one. The kept changes land as one revision built
 * from the proposal's own records, the way a merged part lands
 * (`landMergePart`): every record goes through the kernel's validation, so
 * a reduced change is held to the same rules as the whole one.
 *
 * Before landing, the plan checks what the kept changes stand on. A kept
 * change that needs a dropped one (a new door in a new wall, a tag on a new
 * part, two pieces of run joined to each other) is named with what it needs,
 * and the plan refuses until both are kept or both are dropped. The
 * dependencies are the merge's own (`mergeDependencies`): hosts, types,
 * levels, systems, anchors, the drawing a paper record sits on, and joints.
 */
import { compareModels, compareModelSnapshots } from "../graph/model-diff";
import { isLiveElement } from "../store";
import { asElementId, type BimElement, type Connection, type ElementId, type ModelState } from "../types";
import { tryLanding } from "./try-landing";
import { mergeDependencies, topologyConnections } from "./merge-deps";
import type { MergeWrite } from "./merge-types";
import { withModelStatePacks } from "../packs/scope";

/** A malformed selection must never silently turn into a smaller set of changes. */
export function isPartialApplySelection(value: unknown): value is readonly string[] {
  if (!Array.isArray(value)) return false;
  for (const id of value) if (typeof id !== "string" || !id.trim()) return false;
  return true;
}

export interface PartialApplyInput {
  /** The model the kept changes land on: the head the proposal's diff was read against. */
  readonly before: ModelState;
  /** The same model with the whole proposal applied. */
  readonly after: ModelState;
  /** The ids of the changes to keep. Every other change is dropped. */
  readonly keep: readonly string[];
  /** The proposal's changed ids, when the caller already has them (defaults to comparing `before` with `after`). */
  readonly changedIds?: readonly string[];
}

/** A kept change that cannot land without a change that was dropped. */
export interface PartialApplyDependency {
  readonly kept: string;
  readonly needs: string;
}

export interface PartialApplyLanding {
  readonly writes: readonly MergeWrite[];
  readonly add: readonly Connection[];
  readonly remove: readonly Connection[];
}

export interface PartialApplyPlan {
  /** True when the kept changes can land on their own. */
  readonly ok: boolean;
  /** Every change is kept: the same as approving the whole proposal. */
  readonly same: boolean;
  /** The kept change ids, in the proposal's order. */
  readonly kept: readonly string[];
  /** The dropped change ids, in the proposal's order. */
  readonly dropped: readonly string[];
  /** Ids asked to keep that are not changes of this proposal. */
  readonly unknown: readonly string[];
  /** Each kept change that needs a dropped one. */
  readonly missingDependencies: readonly PartialApplyDependency[];
  /** Why the kept changes cannot land, in words, when `ok` is false. */
  readonly problem?: string;
  /** The records and connections that land, when `ok` is true. */
  readonly landing?: PartialApplyLanding;
  /** The model after the kept changes land, when `ok` is true. For preview only. */
  readonly result?: ModelState;
}

const endpoints = (c: Connection): readonly string[] => [c.a.elementId, c.b.elementId];

function refuse(base: Omit<PartialApplyPlan, "ok" | "problem">, problem: string): PartialApplyPlan {
  return { ...base, ok: false, problem };
}

/**
 * Plan landing only the kept changes of a proposal. Refuses (with `problem`)
 * when nothing is kept, an id is not one of the proposal's changes, a kept
 * change needs a dropped one, the proposal also changes the model's settings
 * or a connection between unchanged elements (neither can be split per
 * element), the kernel refuses the reduced change, or a dropped element
 * would still change after derivation.
 */
export function partialApplyPlan(input: PartialApplyInput): PartialApplyPlan {
  const { before, after } = input;
  const changed = [...(input.changedIds ?? compareModels(before, after).changedIds)];
  const changedSet = new Set(changed);
  const keepSet = new Set(input.keep);
  const unknown = [...keepSet].filter((id) => !changedSet.has(id));
  const kept = changed.filter((id) => keepSet.has(id));
  const dropped = changed.filter((id) => !keepSet.has(id));
  const same = dropped.length === 0 && kept.length > 0;
  const base = { same, kept, dropped, unknown, missingDependencies: [] as PartialApplyDependency[] };

  if (unknown.length > 0) {
    return refuse(base, `${unknown.length === 1 ? `"${unknown[0]}" is` : `${unknown.map((id) => `"${id}"`).join(", ")} are`} not among this proposal's changes.`);
  }
  if (kept.length === 0) return refuse(base, "Keep at least one change, or decline the proposal.");

  const records = new Map<ElementId, BimElement | null>();
  for (const id of changed) {
    const el = after.elements[id];
    records.set(asElementId(id), el && isLiveElement(el) ? el : null);
  }
  const deps = withModelStatePacks(after, () => mergeDependencies(records, {
    targetSettings: before.settings,
    connectionsOf: topologyConnections(after),
    targetOf: (id) => {
      const el = before.elements[id];
      return el && isLiveElement(el) ? el : null;
    },
  }));
  const missing: PartialApplyDependency[] = [];
  for (const id of kept) {
    for (const need of deps.get(asElementId(id)) ?? []) {
      if (!keepSet.has(need)) missing.push({ kept: id, needs: need });
    }
  }
  const [first] = missing;
  if (first) {
    return refuse(
      { ...base, missingDependencies: missing },
      `"${first.kept}" needs "${first.needs}", which is dropped. Keep both or drop both${missing.length > 1 ? ` (${missing.length - 1} more like this)` : ""}.`,
    );
  }

  const beforeIds = new Set(before.connections.map((c) => c.id));
  const afterIds = new Set(after.connections.map((c) => c.id));
  const added = after.connections.filter((c) => !beforeIds.has(c.id));
  const removed = before.connections.filter((c) => !afterIds.has(c.id));
  if (!same) {
    if (JSON.stringify(before.settings) !== JSON.stringify(after.settings)) {
      return refuse(base, "This proposal also changes the model's settings, which can't be kept in part. Keep every change, or return the proposal.");
    }
    if ([...added, ...removed].some((c) => !endpoints(c).some((id) => changedSet.has(id)))) {
      return refuse(base, "This proposal also changes a connection between elements it doesn't change, which can't be kept in part. Keep every change, or return the proposal.");
    }
  }
  const keepsConnection = (c: Connection) => same || endpoints(c).some((id) => keepSet.has(id));
  const landing: PartialApplyLanding = {
    writes: kept.map((id) => ({ elementId: asElementId(id), record: records.get(asElementId(id)) ?? null })),
    add: added.filter(keepsConnection),
    remove: removed.filter(keepsConnection),
  };
  const landed = tryLanding(before, landing.writes, { add: landing.add, remove: landing.remove }, same ? after.settings : undefined);
  if (!landed.ok) return refuse(base, `The kept changes can't be applied on their own: ${landed.error.message}`);
  // A kept host can move an existing opening during derivation even though
  // the landing never wrote the opening. Check only the rows marked dropped.
  if (dropped.length) {
    const changedDrops = compareModelSnapshots(before.elements, landed.model.elements, { ids: dropped, maxFieldsPerElement: 1 }).changedIds;
    const [affected] = changedDrops;
    if (affected !== undefined) {
      const more = changedDrops.length > 1 ? ` and ${changedDrops.length - 1} more` : "";
      return refuse(base, `The kept changes would still change dropped element "${affected}"${more}. Keep the affected changes together or drop them together.`);
    }
  }
  return { ...base, ok: true, landing, result: landed.model };
}
