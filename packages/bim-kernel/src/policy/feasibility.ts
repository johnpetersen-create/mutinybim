// SPDX-License-Identifier: Apache-2.0
import type { AuthorRef } from "../authorship/types";
import { MAIN_LINEAGE } from "../findings/disposition";
import { dispositionIndex, UNVERSIONED } from "../findings/record";
import { findingRefId, findingSubjects } from "../findings/ref";
import { dispositionStanding, MAIN_VIEW, type LineageView } from "../findings/standing";
import type { ElementId, ModelState } from "../types";
import {
  inheritEditLockPolicy,
  resolveEditLockPolicy,
  validateEditLockPolicy,
  type EditLockEvaluation,
  type EditLockPolicy,
  type ResolvedEditLockPolicy,
} from "./edit-locks";

/**
 * Trade-neutral checkpoint policy, stable baseline finding identity,
 * authorized exception tracing, and pass/fail/unknown feasibility verdict.
 *
 * Separating edit-time lock checks from checkpoint outcome checks lets a
 * coordinated edit sequence transiently disconnect and reroute an element,
 * then prove connectivity, clearance and coordination at the checkpoint.
 *
 * Missing linked references, incomplete model slices, unread solids or failed
 * evaluators always produce explicit `unknown` evidence and never collapse to
 * a passing verdict.
 */

export type PolicyFindingSeverity = "error" | "warning" | "info";
export type BlockingSeverity = "error" | "warning";
export type BaselinePolicyMode = "preserve_traceable" | "require_clean";
export type FeasibilityVerdict = "pass" | "fail" | "unknown";

export interface PolicyFindingLinkedRef {
  readonly modelId: string;
  readonly globalId: string;
  readonly name?: string;
  readonly ifcClass?: string;
}

/** Producer-agnostic finding input evaluated against checkpoint policy. */
export interface PolicyFindingInput {
  /** Producer's finding id (e.g. `clearance-intrusion:a|b`). */
  readonly id: string;
  readonly rule: string;
  readonly ruleVersion?: string;
  /** Finding ledger source kind (default `"lint_rule"`). */
  readonly sourceKind?: string;
  readonly severity: PolicyFindingSeverity;
  readonly elementIds: readonly string[];
  readonly linked?: readonly PolicyFindingLinkedRef[];
  readonly subject?: string;
  readonly message: string;
}

/**
 * Stable finding identity across revisions, unit switches and wording changes:
 * rule + sorted unique element ids + sorted linked (modelId:globalId) + subject.
 */
export function stableFindingKey(
  finding: Pick<PolicyFindingInput, "rule" | "elementIds" | "linked" | "subject">,
): string {
  const local = findingSubjects(finding.elementIds);
  const linked = (finding.linked ?? [])
    .map((l) => `linked:${l.modelId}:${l.globalId}`)
    .sort();
  const subjects = [...local, ...linked];
  const subjectPart = finding.subject ? `|subject:${finding.subject}` : "";
  return `${finding.rule}:${subjects.join("|")}${subjectPart}`;
}

/** Ledger finding id joining with `finding_disposition` records (`<sourceKind>:<id>`). */
export function ledgerFindingIdFor(
  finding: Pick<PolicyFindingInput, "id" | "sourceKind">,
): string {
  const kind = finding.sourceKind ?? "lint_rule";
  if (finding.id.startsWith(`${kind}:`)) return finding.id;
  return findingRefId(kind, finding.id);
}

export interface RequiredCheckRule {
  /** Rule id (or `"*"` for all active rules at or above `blockingSeverity`). */
  readonly id: string;
  readonly blockingSeverity?: BlockingSeverity;
}

export interface ResolvedRequiredCheckRule {
  readonly id: string;
  readonly blockingSeverity: BlockingSeverity;
  readonly originScopeId: string;
  readonly inherited: boolean;
}

/**
 * Explicitly authorized exception for a finding at a checkpoint.
 * Only a person (`by.kind === "person"`) with a reason may grant one; the
 * original finding and reason stay attached to the feasibility report.
 */
export interface AuthorizedFindingException {
  readonly id: string;
  /** Matches `stableFindingKey(f)`, `f.id`, or `ledgerFindingIdFor(f)`. */
  readonly findingId?: string;
  /** Optional rule + elementIds match when `findingId` is omitted. */
  readonly rule?: string;
  readonly elementIds?: readonly string[];
  /** Optional rule version pin; if set and different from finding's ruleVersion, the exception does not apply. */
  readonly sourceVersion?: string;
  readonly reason: string;
  readonly by: AuthorRef;
  readonly at: string;
  readonly inheritToChildren?: boolean;
}

export interface CheckpointPolicy {
  readonly checkpointId?: string;
  readonly scopeId: string;
  readonly parent?: CheckpointPolicy;
  readonly editLocks?: EditLockPolicy;
  /** Rules that must hold at the checkpoint (default: all active error-level checks via `"*"`). */
  readonly requiredChecks?: readonly (string | RequiredCheckRule)[];
  /** Whether pre-existing baseline findings stay traceable without failing (`"preserve_traceable"`, default) or must also be resolved (`"require_clean"`). */
  readonly baselinePolicy?: BaselinePolicyMode;
  /** Missing or unread linked models yield `unknown` evidence and block `"pass"`. Default true. */
  readonly requireLinksReadable?: boolean;
  /** Incomplete/partial model slices yield `unknown` evidence and block `"pass"`. Default true. */
  readonly requireCompleteSlice?: boolean;
  readonly exceptions?: readonly AuthorizedFindingException[];
  readonly lineageId?: string;
  readonly lineageView?: LineageView;
}

export interface ResolvedCheckpointPolicy {
  readonly checkpointId: string;
  readonly scopeId: string;
  readonly inheritedFrom: readonly string[];
  readonly editLocks: ResolvedEditLockPolicy;
  readonly requiredChecks: readonly ResolvedRequiredCheckRule[];
  readonly baselinePolicy: BaselinePolicyMode;
  readonly requireLinksReadable: boolean;
  readonly requireCompleteSlice: boolean;
  readonly exceptions: readonly AuthorizedFindingException[];
  readonly lineageId: string;
  readonly lineageView: LineageView;
}

export type UnknownEvidenceKind =
  | "missing_link"
  | "incomplete_slice"
  | "unverified_geometry"
  | "evaluator_failed"
  | "evaluator_unavailable";

export interface UnknownEvidence {
  readonly kind: UnknownEvidenceKind;
  readonly subject: string;
  readonly reason: string;
  readonly elementIds: readonly string[];
  readonly rule?: string;
}

export interface TracedFindingException {
  readonly source: "finding_disposition" | "policy_exception";
  readonly action: string;
  readonly reason: string;
  readonly by: AuthorRef;
  readonly at: string;
  readonly sourceVersion: string;
  readonly recordId?: string | null;
  readonly exceptionId?: string;
  readonly inherited?: boolean;
}

export type FindingClassification = "introduced" | "baseline" | "resolved" | "excepted";

export interface TraceableFinding extends PolicyFindingInput {
  readonly key: string;
  readonly classification: FindingClassification;
  /** True when this finding was also present in the baseline snapshot. */
  readonly presentInBaseline: boolean;
  /** True when this finding blocks a `"pass"` verdict under the active checkpoint policy. */
  readonly blocking: boolean;
  readonly exception?: TracedFindingException;
}

export interface RejectedFindingException {
  readonly source: "finding_disposition" | "policy_exception";
  readonly id: string;
  readonly findingKey: string;
  readonly reason: string;
  readonly by?: AuthorRef;
  readonly refusal: string;
}

export interface CheckpointPolicyEvaluationInput {
  readonly baselineModel: ModelState;
  readonly candidateModel: ModelState;
  readonly policy: CheckpointPolicy | ResolvedCheckpointPolicy;
  readonly baselineFindings: readonly PolicyFindingInput[];
  readonly candidateFindings: readonly PolicyFindingInput[];
  readonly unknowns?: readonly UnknownEvidence[];
  readonly touchedIds?: readonly ElementId[];
  readonly lockCheck?: EditLockEvaluation;
}

export interface CheckpointPolicyReport {
  readonly verdict: FeasibilityVerdict;
  readonly checkpointId: string;
  readonly scopeId: string;
  readonly inheritedFrom: readonly string[];
  readonly baselineRevision: number;
  readonly candidateRevision: number;
  readonly baselinePolicy: BaselinePolicyMode;
  readonly lockCheck: EditLockEvaluation;
  readonly findings: {
    readonly introduced: readonly TraceableFinding[];
    readonly baseline: readonly TraceableFinding[];
    readonly resolved: readonly TraceableFinding[];
    readonly excepted: readonly TraceableFinding[];
  };
  readonly unknowns: readonly UnknownEvidence[];
  readonly rejectedExceptions: readonly RejectedFindingException[];
  readonly counts: {
    readonly lockViolations: number;
    readonly blockingIntroduced: number;
    readonly blockingBaseline: number;
    readonly introduced: number;
    readonly baseline: number;
    readonly resolved: number;
    readonly excepted: number;
    readonly unknowns: number;
  };
  readonly summary: string;
}

function stricterSeverity(a: BlockingSeverity, b: BlockingSeverity): BlockingSeverity {
  return a === "warning" || b === "warning" ? "warning" : "error";
}

function normalizeRequiredChecks(
  scopeId: string,
  checks: readonly (string | RequiredCheckRule)[] | undefined,
): ResolvedRequiredCheckRule[] {
  if (!checks) return [];
  return checks.map((c) => {
    const id = typeof c === "string" ? c : c.id;
    const blockingSeverity: BlockingSeverity = typeof c === "string" ? "error" : (c.blockingSeverity ?? "error");
    return { id, blockingSeverity, originScopeId: scopeId, inherited: false };
  });
}

function mergeRequiredChecks(
  inherited: readonly ResolvedRequiredCheckRule[],
  own: readonly ResolvedRequiredCheckRule[],
): readonly ResolvedRequiredCheckRule[] {
  const byId = new Map<string, ResolvedRequiredCheckRule>();
  for (const r of inherited) {
    const prev = byId.get(r.id);
    if (!prev) byId.set(r.id, { ...r, inherited: true });
    else byId.set(r.id, { ...prev, blockingSeverity: stricterSeverity(prev.blockingSeverity, r.blockingSeverity), inherited: true });
  }
  for (const r of own) {
    const prev = byId.get(r.id);
    if (!prev) byId.set(r.id, r);
    else byId.set(r.id, { ...prev, blockingSeverity: stricterSeverity(prev.blockingSeverity, r.blockingSeverity) });
  }
  return [...byId.values()];
}

function isResolvedCheckpointPolicy(policy: CheckpointPolicy | ResolvedCheckpointPolicy): policy is ResolvedCheckpointPolicy {
  return "inheritedFrom" in policy && Array.isArray(policy.inheritedFrom) && "checkpointId" in policy && typeof policy.checkpointId === "string";
}

/** Resolve a checkpoint policy and all ancestor scopes into a flat, deterministic policy. */
export function resolveCheckpointPolicy(
  policy: CheckpointPolicy | ResolvedCheckpointPolicy,
  seen: ReadonlySet<string> = new Set(),
): ResolvedCheckpointPolicy {
  if (isResolvedCheckpointPolicy(policy)) return policy;
  if (seen.has(policy.scopeId)) {
    throw new Error(`Circular checkpoint policy inheritance detected at scope "${policy.scopeId}".`);
  }
  const nextSeen = new Set(seen);
  nextSeen.add(policy.scopeId);
  const parentResolved = policy.parent ? resolveCheckpointPolicy(policy.parent, nextSeen) : null;

  const baseLocks: EditLockPolicy = policy.editLocks ?? { scopeId: policy.scopeId };
  const editLocks = parentResolved
    ? inheritEditLockPolicy(parentResolved.editLocks, { ...baseLocks, scopeId: policy.scopeId })
    : resolveEditLockPolicy({ ...baseLocks, scopeId: policy.scopeId });

  const ownRequired = normalizeRequiredChecks(policy.scopeId, policy.requiredChecks);
  const mergedRequired = parentResolved
    ? mergeRequiredChecks(parentResolved.requiredChecks, ownRequired)
    : (ownRequired.length > 0 ? ownRequired : [{ id: "*", blockingSeverity: "error" as const, originScopeId: policy.scopeId, inherited: false }]);

  const baselinePolicy: BaselinePolicyMode =
    parentResolved?.baselinePolicy === "require_clean" || policy.baselinePolicy === "require_clean"
      ? "require_clean"
      : "preserve_traceable";

  const inheritedExceptions = parentResolved
    ? parentResolved.exceptions.filter((e) => e.inheritToChildren === true)
    : [];

  const lineageId = policy.lineageId ?? parentResolved?.lineageId ?? MAIN_LINEAGE;
  const lineageView = policy.lineageView ?? parentResolved?.lineageView ?? (lineageId === MAIN_LINEAGE ? MAIN_VIEW : { lineageId });

  return {
    checkpointId: policy.checkpointId ?? `${policy.scopeId}:checkpoint`,
    scopeId: policy.scopeId,
    inheritedFrom: parentResolved ? [...parentResolved.inheritedFrom, parentResolved.scopeId] : [],
    editLocks,
    requiredChecks: mergedRequired,
    baselinePolicy,
    requireLinksReadable: parentResolved
      ? (parentResolved.requireLinksReadable || (policy.requireLinksReadable ?? true))
      : (policy.requireLinksReadable ?? true),
    requireCompleteSlice: parentResolved
      ? (parentResolved.requireCompleteSlice || (policy.requireCompleteSlice ?? true))
      : (policy.requireCompleteSlice ?? true),
    exceptions: [...inheritedExceptions, ...(policy.exceptions ?? [])],
    lineageId,
    lineageView,
  };
}

/**
 * Derive a child checkpoint policy from a parent policy.
 * Child inherits all edit locks, required checks, link/slice requirements,
 * and strict baseline mode. It may only add constraints or narrow scope.
 */
export function inheritCheckpointPolicy(
  parent: CheckpointPolicy | ResolvedCheckpointPolicy,
  child: Omit<CheckpointPolicy, "parent">,
): ResolvedCheckpointPolicy {
  const parentResolved = resolveCheckpointPolicy(parent);
  if (parentResolved.scopeId === child.scopeId || parentResolved.inheritedFrom.includes(child.scopeId)) {
    throw new Error(`Child checkpoint scope "${child.scopeId}" collides with ancestor scope.`);
  }
  const baseLocks: EditLockPolicy = child.editLocks ?? { scopeId: child.scopeId };
  const editLocks = inheritEditLockPolicy(parentResolved.editLocks, { ...baseLocks, scopeId: child.scopeId });
  const ownRequired = normalizeRequiredChecks(child.scopeId, child.requiredChecks);
  const requiredChecks = mergeRequiredChecks(parentResolved.requiredChecks, ownRequired);
  const baselinePolicy: BaselinePolicyMode =
    parentResolved.baselinePolicy === "require_clean" || child.baselinePolicy === "require_clean"
      ? "require_clean"
      : "preserve_traceable";
  const inheritedExceptions = parentResolved.exceptions.filter((e) => e.inheritToChildren === true);
  const lineageId = child.lineageId ?? parentResolved.lineageId;
  const lineageView = child.lineageView ?? parentResolved.lineageView;
  return {
    checkpointId: child.checkpointId ?? `${child.scopeId}:checkpoint`,
    scopeId: child.scopeId,
    inheritedFrom: [...parentResolved.inheritedFrom, parentResolved.scopeId],
    editLocks,
    requiredChecks,
    baselinePolicy,
    requireLinksReadable: parentResolved.requireLinksReadable || (child.requireLinksReadable ?? true),
    requireCompleteSlice: parentResolved.requireCompleteSlice || (child.requireCompleteSlice ?? true),
    exceptions: [...inheritedExceptions, ...(child.exceptions ?? [])],
    lineageId,
    lineageView,
  };
}

function severityMeets(severity: PolicyFindingSeverity, threshold: BlockingSeverity): boolean {
  if (severity === "error") return true;
  if (severity === "warning") return threshold === "warning";
  return false;
}

function findingIsRequiredBlocking(finding: PolicyFindingInput, requiredChecks: readonly ResolvedRequiredCheckRule[]): boolean {
  for (const rule of requiredChecks) {
    if (rule.id === "*" || rule.id === finding.rule) {
      if (severityMeets(finding.severity, rule.blockingSeverity)) return true;
    }
  }
  return false;
}

function policyExceptionMatches(ex: AuthorizedFindingException, finding: PolicyFindingInput, key: string, ledgerId: string): boolean {
  if (ex.findingId !== undefined) {
    return ex.findingId === key || ex.findingId === finding.id || ex.findingId === ledgerId;
  }
  if (ex.rule !== undefined) {
    if (ex.rule !== finding.rule) return false;
    if (ex.elementIds !== undefined) {
      const target = findingSubjects(ex.elementIds);
      const actual = findingSubjects(finding.elementIds);
      return target.length === actual.length && target.every((id, i) => id === actual[i]);
    }
    return true;
  }
  return false;
}

function resolveFindingException(
  finding: PolicyFindingInput,
  key: string,
  candidateModel: ModelState,
  policy: ResolvedCheckpointPolicy,
  rejected: RejectedFindingException[],
): TracedFindingException | null {
  const version = finding.ruleVersion ?? "1";
  const ledgerId = ledgerFindingIdFor(finding);
  const index = dispositionIndex(candidateModel.elements);

  // 1. Check model-recorded finding dispositions (`finding_disposition` ledger)
  for (const candidateId of [ledgerId, finding.id, key]) {
    const standing = dispositionStanding(
      { id: candidateId, source: { kind: finding.sourceKind ?? "lint_rule", id: finding.rule, version } },
      index,
      policy.lineageView,
    );
    if (standing.state === "disposed") {
      return {
        source: "finding_disposition",
        action: standing.disposition.action,
        reason: standing.disposition.reason,
        by: standing.disposition.by,
        at: standing.disposition.at,
        sourceVersion: standing.disposition.sourceVersion,
        inherited: standing.inherited,
      };
    }
    if (standing.state === "earlier_version" || standing.state === "lapsed") {
      rejected.push({
        source: "finding_disposition",
        id: candidateId,
        findingKey: key,
        reason: standing.disposition.reason,
        by: standing.disposition.by,
        refusal: standing.words,
      });
    }
  }

  // 2. Check explicit policy exceptions (person-only, version-checked, traceable)
  for (const ex of policy.exceptions) {
    if (!policyExceptionMatches(ex, finding, key, ledgerId)) continue;
    if (ex.by.kind !== "person") {
      rejected.push({
        source: "policy_exception",
        id: ex.id,
        findingKey: key,
        reason: ex.reason,
        by: ex.by,
        refusal: "Only a person may authorize a finding exception; agent exceptions are refused.",
      });
      continue;
    }
    if (ex.reason.trim().length < 5) {
      rejected.push({
        source: "policy_exception",
        id: ex.id,
        findingKey: key,
        reason: ex.reason,
        by: ex.by,
        refusal: "An authorized exception requires a non-empty reason.",
      });
      continue;
    }
    if (ex.sourceVersion !== undefined && ex.sourceVersion !== UNVERSIONED && ex.sourceVersion !== version) {
      rejected.push({
        source: "policy_exception",
        id: ex.id,
        findingKey: key,
        reason: ex.reason,
        by: ex.by,
        refusal: `Exception applies to rule version "${ex.sourceVersion}", not "${version}".`,
      });
      continue;
    }
    return {
      source: "policy_exception",
      action: "authorized_exception",
      reason: ex.reason,
      by: ex.by,
      at: ex.at,
      sourceVersion: ex.sourceVersion ?? version,
      exceptionId: ex.id,
    };
  }

  return null;
}

/**
 * Evaluate a checkpoint against baseline and candidate findings, edit locks,
 * authorized exceptions and unknown evidence.
 */
export function evaluateCheckpointPolicy(input: CheckpointPolicyEvaluationInput): CheckpointPolicyReport {
  const policy = resolveCheckpointPolicy(input.policy);
  const lockCheck =
    input.lockCheck ?? validateEditLockPolicy(input.baselineModel, input.candidateModel, policy.editLocks, input.touchedIds);
  const unknowns = [...(input.unknowns ?? [])];
  const rejectedExceptions: RejectedFindingException[] = [];

  // Count baseline findings by stable key (preserving multiplicity).
  const baselineRemaining = new Map<string, number>();
  for (const f of input.baselineFindings) {
    const k = stableFindingKey(f);
    baselineRemaining.set(k, (baselineRemaining.get(k) ?? 0) + 1);
  }

  const introduced: TraceableFinding[] = [];
  const baseline: TraceableFinding[] = [];
  const excepted: TraceableFinding[] = [];

  for (const f of input.candidateFindings) {
    const key = stableFindingKey(f);
    const remaining = baselineRemaining.get(key) ?? 0;
    const presentInBaseline = remaining > 0;
    if (presentInBaseline) baselineRemaining.set(key, remaining - 1);

    const exception = resolveFindingException(f, key, input.candidateModel, policy, rejectedExceptions);
    if (exception) {
      excepted.push({
        ...f,
        key,
        classification: "excepted",
        presentInBaseline,
        blocking: false,
        exception,
      });
      continue;
    }

    const requiredBlocking = findingIsRequiredBlocking(f, policy.requiredChecks);
    if (presentInBaseline) {
      baseline.push({
        ...f,
        key,
        classification: "baseline",
        presentInBaseline: true,
        blocking: policy.baselinePolicy === "require_clean" && requiredBlocking,
      });
    } else {
      introduced.push({
        ...f,
        key,
        classification: "introduced",
        presentInBaseline: false,
        blocking: requiredBlocking,
      });
    }
  }

  // Remaining unmatched baseline findings were resolved by the edit sequence.
  const resolved: TraceableFinding[] = [];
  for (const f of input.baselineFindings) {
    const key = stableFindingKey(f);
    const remaining = baselineRemaining.get(key) ?? 0;
    if (remaining <= 0) continue;
    baselineRemaining.set(key, remaining - 1);
    resolved.push({
      ...f,
      key,
      classification: "resolved",
      presentInBaseline: true,
      blocking: false,
    });
  }

  const blockingIntroduced = introduced.filter((f) => f.blocking).length;
  const blockingBaseline = baseline.filter((f) => f.blocking).length;
  const lockViolations = lockCheck.violations.length;

  let verdict: FeasibilityVerdict;
  if (lockViolations > 0 || blockingIntroduced > 0 || blockingBaseline > 0) {
    verdict = "fail";
  } else if (unknowns.length > 0) {
    verdict = "unknown";
  } else {
    verdict = "pass";
  }

  const parts: string[] = [];
  if (verdict === "pass") {
    parts.push("Feasibility passed");
  } else if (verdict === "fail") {
    const reasons: string[] = [];
    if (lockViolations > 0) reasons.push(`${lockViolations} edit lock violation${lockViolations === 1 ? "" : "s"}`);
    if (blockingIntroduced > 0) reasons.push(`${blockingIntroduced} blocking finding${blockingIntroduced === 1 ? "" : "s"}`);
    if (blockingBaseline > 0) reasons.push(`${blockingBaseline} blocking baseline finding${blockingBaseline === 1 ? "" : "s"}`);
    parts.push(`Feasibility failed: ${reasons.join(", ")}`);
  } else {
    parts.push(`Feasibility unknown: ${unknowns.length} unverified or missing dependency item${unknowns.length === 1 ? "" : "s"}`);
  }
  if (baseline.length > 0) parts.push(`${baseline.length} baseline traceable`);
  if (excepted.length > 0) parts.push(`${excepted.length} excepted`);
  if (resolved.length > 0) parts.push(`${resolved.length} resolved`);

  return {
    verdict,
    checkpointId: policy.checkpointId,
    scopeId: policy.scopeId,
    inheritedFrom: policy.inheritedFrom,
    baselineRevision: input.baselineModel.revision,
    candidateRevision: input.candidateModel.revision,
    baselinePolicy: policy.baselinePolicy,
    lockCheck,
    findings: { introduced, baseline, resolved, excepted },
    unknowns,
    rejectedExceptions,
    counts: {
      lockViolations,
      blockingIntroduced,
      blockingBaseline,
      introduced: introduced.length,
      baseline: baseline.length,
      resolved: resolved.length,
      excepted: excepted.length,
      unknowns: unknowns.length,
    },
    summary: `${parts.join("; ")}.`,
  };
}
