// SPDX-License-Identifier: Apache-2.0
import {
  asElementId,
  type CheckpointPolicy,
  type EditLockPolicy,
  type EditLockSelector,
} from "@permitzip/bim-kernel";
import {
  evaluateCheckpointFeasibility,
  linkedIndexesFromSources,
  type CrossTradeFeasibilityReport,
  type LinkedGap,
  type Ruleset,
} from "@permitzip/bim-lint";
import type { ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { ScriptBuildError, onBaselineAndWorking, sliceOf } from "./working";

export interface FeasibilitySpec {
  readonly policy: CheckpointPolicy;
  /** Lint ruleset to run at the checkpoint (default `"issue"`). */
  readonly ruleset?: Ruleset;
  /** `"impacted"` (default: changed, indirect, network & clearance-impacted elements) or `"all"`. */
  readonly scope?: "impacted" | "all";
  /** Include attached linked reference models (default `true`). Setting `false` when links exist emits `unknown`. */
  readonly includeLinked?: boolean;
  /** Include open-end connectivity checks at the checkpoint (default `true`). */
  readonly includeConnectivity?: boolean;
  /** Include kernel model validation and routing-zone rules (default `true`). */
  readonly includeValidation?: boolean;
  /** Optional missing/unread linked model labels to surface as explicit `unknown` evidence. */
  readonly missingLinks?: readonly string[];
}

const FEASIBILITY_OPTIONS = knownOptionKeys<FeasibilitySpec>({
  policy: true,
  ruleset: true,
  scope: true,
  includeLinked: true,
  includeConnectivity: true,
  includeValidation: true,
  missingLinks: true,
});

const POLICY_OPTIONS = knownOptionKeys<CheckpointPolicy>({
  checkpointId: true,
  scopeId: true,
  parent: true,
  editLocks: true,
  requiredChecks: true,
  baselinePolicy: true,
  requireLinksReadable: true,
  requireCompleteSlice: true,
  exceptions: true,
  lineageId: true,
  lineageView: true,
});

const EDIT_LOCK_POLICY_OPTIONS = knownOptionKeys<EditLockPolicy>({
  scopeId: true,
  parent: true,
  locks: true,
  editableScope: true,
  exceptions: true,
  enforceModelLocks: true,
});

const SELECTOR_OPTIONS = knownOptionKeys<EditLockSelector>({
  elementIds: true,
  groupIds: true,
  categories: true,
  disciplines: true,
  kinds: true,
  levelIds: true,
  systemIds: true,
});

function assertSelectorOptions(selector: unknown, path: string): void {
  if (typeof selector !== "object" || selector === null || Array.isArray(selector)) {
    throw new ScriptBuildError(`${path} must be a selector object.`);
  }
  assertKnownOptions(selector as Record<string, unknown>, SELECTOR_OPTIONS, path);
}

function assertEditLockPolicyOptions(policy: unknown, path: string, depth = 0): void {
  if (depth > 16) throw new ScriptBuildError(`${path}: edit-lock inheritance depth exceeds 16.`);
  if (typeof policy !== "object" || policy === null || Array.isArray(policy)) {
    throw new ScriptBuildError(`${path} must be an edit-lock policy object.`);
  }
  assertKnownOptions(policy as Record<string, unknown>, EDIT_LOCK_POLICY_OPTIONS, path);
  const p = policy as EditLockPolicy;
  if (typeof p.scopeId !== "string" || p.scopeId.trim() === "") {
    throw new ScriptBuildError(`${path}.scopeId must be a non-empty string.`);
  }
  if (p.parent !== undefined) assertEditLockPolicyOptions(p.parent, `${path}.parent`, depth + 1);
  if (p.editableScope !== undefined) assertSelectorOptions(p.editableScope, `${path}.editableScope`);
  if (p.locks !== undefined) {
    if (!Array.isArray(p.locks as unknown)) throw new ScriptBuildError(`${path}.locks must be an array.`);
    for (const [i, lock] of p.locks.entries()) {
      if (typeof lock !== "object" || lock === null || Array.isArray(lock)) {
        throw new ScriptBuildError(`${path}.locks[${i}] must be a lock entry object.`);
      }
      assertSelectorOptions(lock.selector, `${path}.locks[${i}].selector`);
    }
  }
}

function assertCheckpointPolicyOptions(policy: unknown, path: string, depth = 0): void {
  if (depth > 16) throw new ScriptBuildError(`${path}: checkpoint policy inheritance depth exceeds 16.`);
  if (typeof policy !== "object" || policy === null || Array.isArray(policy)) {
    throw new ScriptBuildError(`${path} must be a checkpoint policy object with { scopeId }.`);
  }
  assertKnownOptions(policy as Record<string, unknown>, POLICY_OPTIONS, path);
  const p = policy as CheckpointPolicy;
  if (typeof p.scopeId !== "string" || p.scopeId.trim() === "") {
    throw new ScriptBuildError(`${path}.scopeId must be a non-empty string.`);
  }
  if (p.parent !== undefined) assertCheckpointPolicyOptions(p.parent, `${path}.parent`, depth + 1);
  if (p.editLocks !== undefined) assertEditLockPolicyOptions(p.editLocks, `${path}.editLocks`);
}

/**
 * Evaluate inherited edit locks and cross-trade checkpoint feasibility for the
 * running script's working edits against its unedited input snapshot.
 */
export function evaluateScriptFeasibility(ctx: ScriptContext, spec: FeasibilitySpec): CrossTradeFeasibilityReport {
  if (typeof spec !== "object" || spec === null || Array.isArray(spec)) {
    throw new ScriptBuildError("checks.feasibility takes an options object with { policy }.");
  }
  assertKnownOptions(spec, FEASIBILITY_OPTIONS, "checks.feasibility");
  assertCheckpointPolicyOptions(spec.policy, "checks.feasibility.policy");
  if (spec.scope !== undefined && spec.scope !== "impacted" && spec.scope !== "all") {
    throw new ScriptBuildError(`checks.feasibility: scope must be "impacted" or "all".`);
  }
  if (spec.missingLinks !== undefined && !Array.isArray(spec.missingLinks as unknown)) {
    throw new ScriptBuildError("checks.feasibility: missingLinks must be an array of link labels.");
  }

  const slice = sliceOf(ctx);
  const includeLinked = spec.includeLinked ?? true;
  const linked = linkedIndexesFromSources(slice?.linkedSources ?? []);

  const unreadSet = new Set<string>([...(slice?.linkedUnread ?? []), ...(spec.missingLinks ?? [])]);
  const modelLinked = typeof ctx.model?.linkedModels === "function" ? ctx.model.linkedModels() : [];
  for (const l of modelLinked) {
    if (l.source !== "host" || !l.elementCount) unreadSet.add(l.name);
  }
  const linkedUnread = [...unreadSet].sort();
  const linkedGap: LinkedGap =
    !includeLinked && (linked.length > 0 || modelLinked.length > 0)
      ? "left_out"
      : linkedUnread.length > 0 || slice?.linkedIncomplete
        ? "not_read"
        : null;
  const partialSlice = slice !== undefined && (slice.complete !== true || slice.areaOnly === true);

  return onBaselineAndWorking(ctx, "checks.feasibility", (baseline, candidate, touchedIds) =>
    evaluateCheckpointFeasibility({
      baseline,
      candidate,
      policy: spec.policy,
      touchedIds: touchedIds.map(asElementId),
      linked,
      linkedGap,
      linkedUnread,
      partialSlice,
      config: {
        ruleset: spec.ruleset ?? "issue",
        include_linked: includeLinked,
      },
      scope: spec.scope ?? "impacted",
      includeConnectivity: spec.includeConnectivity ?? true,
      includeValidation: spec.includeValidation ?? true,
    }),
  );
}
