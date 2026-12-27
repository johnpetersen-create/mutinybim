import {
  commandSchema,
  compareModels,
  executeCommand,
  isPartialApplySelection,
  partialApplyPlan as kernelPartialApplyPlan,
  type Command,
  type ModelState,
  type PartialApplyDependency,
} from "@permitzip/bim-kernel";
import type { ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { onCompleteWorking } from "./working";

/** `checks.partialApplyPlan`: keep some of a proposal's changes (#2267). */
export interface PartialApplyPlanSpec {
  /** The proposal: commands in order, as an agent would stage them on this model. Each is checked like a sent edit. */
  readonly commands: readonly ({ readonly type: string } & Readonly<Record<string, unknown>>)[];
  /** Ids of the changes to keep. Every other change the commands make is dropped. */
  readonly keep: readonly string[];
}

export interface PartialApplyChange {
  readonly id: string;
  readonly kind: string;
  readonly label: string;
  readonly status: "added" | "modified" | "removed";
  readonly kept: boolean;
}

export interface PartialApplyPlanReport {
  /** True when the kept changes can be applied on their own. */
  readonly ok: boolean;
  /** Every change is kept: the same as applying the whole proposal. */
  readonly same: boolean;
  /** Each change the proposal makes, in added, changed, removed order, and whether it is kept. */
  readonly changes: readonly PartialApplyChange[];
  readonly kept: readonly string[];
  readonly dropped: readonly string[];
  /** Ids in `keep` that are not changes of this proposal. */
  readonly unknown: readonly string[];
  /** Each kept change that needs a dropped one: keep both or drop both. */
  readonly missingDependencies: readonly PartialApplyDependency[];
  /** Why not, in words, when `ok` is false. */
  readonly problem?: string;
  /** What would land when `ok` is true: each kept element's id, and whether it is removed. For preview only; nothing is saved. */
  readonly writes: readonly { readonly elementId: string; readonly removed: boolean }[];
}

const SPEC_KEYS = knownOptionKeys<PartialApplyPlanSpec>({ commands: true, keep: true });

/**
 * Plan keeping only some of a proposal's changes, on the script's working
 * model. Runs the commands in memory, then checks the kept changes alone the
 * way the review queue does: what each kept change stands on (a door's new
 * wall, a tag's new part, joined pieces of run) and the kernel's validation
 * of the reduced change. Reads only; nothing is saved.
 */
export function partialApplyPlan(ctx: ScriptContext, spec: PartialApplyPlanSpec): PartialApplyPlanReport {
  if (!spec || typeof spec !== "object") throw new Error("checks.partialApplyPlan: give { commands, keep }.");
  assertKnownOptions(spec, SPEC_KEYS, "checks.partialApplyPlan");
  if (!Array.isArray(spec.commands) || spec.commands.length === 0) throw new Error("checks.partialApplyPlan: commands must list at least one command.");
  if (!isPartialApplySelection(spec.keep)) throw new Error("checks.partialApplyPlan: keep must be a list of element ids.");
  return onCompleteWorking(
    ctx,
    "checks.partialApplyPlan",
    (model) => {
      let after: ModelState = model;
      for (const [i, raw] of spec.commands.entries()) {
        const parsed = commandSchema.safeParse(raw);
        const res = parsed.success
          ? executeCommand(after, parsed.data as Command)
          : { ok: false as const, error: { message: parsed.error.issues[0]?.message ?? "not a command" } };
        const command = { type: typeof raw?.type === "string" ? raw.type : "unknown" };
        if (!res.ok) {
          return {
            ok: false, same: false, changes: [], kept: [], dropped: [], unknown: [], missingDependencies: [], writes: [],
            problem: `Step ${i + 1} (${command.type}) was refused, so the proposal can't be split: ${res.error.message}`,
          };
        }
        after = res.model;
      }
      const diff = compareModels(model, after);
      const plan = kernelPartialApplyPlan({ before: model, after, keep: spec.keep, changedIds: diff.changedIds });
      const keep = new Set(plan.kept);
      const changes = [...diff.added, ...diff.modified, ...diff.removed].map((r) => ({ id: r.id, kind: r.kind, label: r.label, status: r.status, kept: keep.has(r.id) }));
      return {
        ok: plan.ok,
        same: plan.same,
        changes,
        kept: plan.kept,
        dropped: plan.dropped,
        unknown: plan.unknown,
        missingDependencies: plan.missingDependencies,
        ...(plan.problem ? { problem: plan.problem } : {}),
        writes: (plan.landing?.writes ?? []).map((w) => ({ elementId: w.elementId, removed: w.record === null })),
      };
    },
    "checks.partialApplyPlan needs a complete working model. Set reads: { all: true } and run the script again.",
  );
}
