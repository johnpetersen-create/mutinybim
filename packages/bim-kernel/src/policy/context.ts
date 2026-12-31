import { z } from "zod";
import { sha384Digest } from "../authorship/sha384";
import { canonicalJson } from "../canonical";
import { isReadonlyArray } from "../is-readonly-array";
import { elementsOfKind } from "../store";
import type { BimElement } from "../types";
import { designLimitSchema, designLimitsFor, type DesignLimitSelector, type DesignLimitSources, type ResolvedDesignLimit } from "./design-limits";
import { lookupTableProblems, lookupTableSchema, type LookupTable } from "./lookup-tables";

/**
 * Shared, discipline-neutral read-only policy context for model-driven
 * calculations, calculated fields, schedules, diagnostics, and script reads.
 *
 * Hosts construct one project/model-scoped snapshot from firm and project
 * library items (`lookup_table`, `design_limit`), active lifecycle stage, and
 * any projected code-of-record entries. Consumers read from the context and
 * declare policy dependencies on `DependencySignature.policy` so caches
 * invalidate deterministically without over-invalidating policy-independent
 * fields.
 *
 * Missing-data states are always explicit: an unavailable library, an absent
 * table, and an invalid table are distinct and never silently treated as a
 * passing result.
 */

export type PolicyAvailability = "ready" | "unavailable";

export interface PolicyInvalidLookupTable {
  readonly slot?: string;
  readonly id?: string;
  readonly layer?: "project" | "firm";
  readonly reason: string;
}

export interface PolicyCodeOfRecordEntry {
  readonly key: string;
  readonly instrument: string;
  readonly edition: string;
  readonly sourceReference?: string;
  readonly adoptedAs?: string;
}

export interface PolicyLookupTableSources {
  readonly project?: readonly LookupTable[];
  readonly firm?: readonly LookupTable[];
}

/**
 * Policy dependency declaration on `DependencySignature.policy` and
 * `RuleDef.policyDeps`.
 * - `true`: invalidate on any policy snapshot change.
 * - `readonly string[]`: invalidate only when one of the named policy topics
 *   (or policy scope/availability) changes.
 */
export type PolicyDependency = true | readonly string[];

export interface PolicyContext {
  /** Deterministic isolation key for this policy snapshot (e.g. `project:<id>`, `model:<id>`, `firm`). */
  readonly scopeKey: string;
  /** Optional bound project identifier for isolation checks. */
  readonly projectId?: string | null;
  /** Optional bound model identifier for isolation checks. */
  readonly modelId?: string | null;
  /** `"ready"` when the host library was loaded; `"unavailable"` when absent or unreachable. */
  readonly availability: PolicyAvailability;
  /** Plain-words explanation when `availability === "unavailable"`. */
  readonly unavailableReason?: string;
  /** Active project lifecycle stage identifier, when set. */
  readonly lifecycleStage?: string;
  /** Read-only firm and project lookup tables. */
  readonly lookupTables: PolicyLookupTableSources;
  /** Malformed lookup-table items reported by the host loader, so invalid tables stay distinct from missing ones. */
  readonly invalidLookupTables?: readonly PolicyInvalidLookupTable[];
  /** Read-only firm and project design limits. */
  readonly designLimits: DesignLimitSources;
  /** Optional host-projected code-of-record determinations, keyed by determination key. */
  readonly codeOfRecord?: Readonly<Record<string, PolicyCodeOfRecordEntry>>;
  /** Deterministic digest over the full policy snapshot. */
  readonly revision: string;
  /** Granular per-topic digests for targeted cache invalidation. */
  readonly topicDigests: Readonly<Record<string, string>>;
}

export interface PolicyContextInput {
  readonly scopeKey: string;
  readonly projectId?: string | null;
  readonly modelId?: string | null;
  readonly availability?: PolicyAvailability;
  readonly unavailableReason?: string;
  readonly lifecycleStage?: string;
  readonly lookupTables?: PolicyLookupTableSources;
  readonly invalidLookupTables?: readonly PolicyInvalidLookupTable[];
  readonly designLimits?: DesignLimitSources;
  readonly codeOfRecord?: Readonly<Record<string, PolicyCodeOfRecordEntry>>;
}

export const POLICY_LIFECYCLE_STAGE_TOPIC = "lifecycle_stage";
export const POLICY_LOOKUP_TABLE_TOPIC = "lookup_table";
export const POLICY_DESIGN_LIMIT_TOPIC = "design_limit";
export const POLICY_CODE_OF_RECORD_TOPIC = "code_of_record";

export const policyLookupTableTopic = (slot: string): string => `${POLICY_LOOKUP_TABLE_TOPIC}:${slot}`;
export const policyDesignLimitTopic = (quantity?: string): string => (quantity ? `${POLICY_DESIGN_LIMIT_TOPIC}:${quantity}` : POLICY_DESIGN_LIMIT_TOPIC);
export const policyCodeOfRecordTopic = (key?: string): string => (key ? `${POLICY_CODE_OF_RECORD_TOPIC}:${key}` : POLICY_CODE_OF_RECORD_TOPIC);

const ABSENT_TOPIC_DIGEST = "none";

const invalidLookupTableSchema = z
  .object({
    slot: z.string().min(1).optional(),
    id: z.string().min(1).optional(),
    layer: z.enum(["project", "firm"]).optional(),
    reason: z.string().min(1),
  })
  .strict();

const codeOfRecordEntrySchema = z
  .object({
    key: z.string().min(1),
    instrument: z.string().min(1),
    edition: z.string().min(1),
    sourceReference: z.string().optional(),
    adoptedAs: z.string().optional(),
  })
  .strict();

export const policyContextSchema: z.ZodType<PolicyContext> = z
  .object({
    scopeKey: z.string().min(1),
    projectId: z.string().nullable().optional(),
    modelId: z.string().nullable().optional(),
    availability: z.enum(["ready", "unavailable"]),
    unavailableReason: z.string().optional(),
    lifecycleStage: z.string().optional(),
    lookupTables: z
      .object({
        project: z.array(lookupTableSchema).optional(),
        firm: z.array(lookupTableSchema).optional(),
      })
      .strict(),
    invalidLookupTables: z.array(invalidLookupTableSchema).optional(),
    designLimits: z
      .object({
        project: z.array(designLimitSchema).optional(),
        firm: z.array(designLimitSchema).optional(),
      })
      .strict(),
    codeOfRecord: z.record(z.string(), codeOfRecordEntrySchema).optional(),
    revision: z.string().min(1),
    topicDigests: z.record(z.string(), z.string()),
  })
  .strict();

function digestOf(value: unknown): string {
  const bytes = new TextEncoder().encode(canonicalJson(value));
  return sha384Digest(bytes).slice("sha384:".length, "sha384:".length + 32);
}

/** Build a frozen, deterministic `PolicyContext` snapshot with full and per-topic digests. */
export function createPolicyContext(input: PolicyContextInput): PolicyContext {
  const availability: PolicyAvailability = input.availability ?? "ready";
  const projectTables = input.lookupTables?.project ? [...input.lookupTables.project] : [];
  const firmTables = input.lookupTables?.firm ? [...input.lookupTables.firm] : [];
  const invalidLookupTables = input.invalidLookupTables ? [...input.invalidLookupTables] : [];
  const projectLimits = input.designLimits?.project ? [...input.designLimits.project] : [];
  const firmLimits = input.designLimits?.firm ? [...input.designLimits.firm] : [];
  const codeOfRecordEntries = input.codeOfRecord ? Object.entries(input.codeOfRecord).sort(([a], [b]) => a.localeCompare(b)) : [];
  const codeOfRecord = codeOfRecordEntries.length > 0 ? Object.freeze(Object.fromEntries(codeOfRecordEntries)) : undefined;

  const topicDigests: Record<string, string> = {};
  topicDigests.availability = digestOf({ availability, unavailableReason: input.unavailableReason ?? null });
  if (input.lifecycleStage !== undefined) {
    topicDigests[POLICY_LIFECYCLE_STAGE_TOPIC] = digestOf(input.lifecycleStage);
  }

  // Lookup tables: whole-topic and per-slot digests.
  if (projectTables.length > 0 || firmTables.length > 0 || invalidLookupTables.length > 0) {
    topicDigests[POLICY_LOOKUP_TABLE_TOPIC] = digestOf({ project: projectTables, firm: firmTables, invalid: invalidLookupTables });
    const slots = new Set<string>();
    for (const t of projectTables) slots.add(t.slot);
    for (const t of firmTables) slots.add(t.slot);
    for (const inv of invalidLookupTables) if (inv.slot) slots.add(inv.slot);
    for (const slot of [...slots].sort()) {
      topicDigests[policyLookupTableTopic(slot)] = digestOf({
        project: projectTables.filter((t) => t.slot === slot),
        firm: firmTables.filter((t) => t.slot === slot),
        invalid: invalidLookupTables.filter((inv) => inv.slot === slot),
      });
    }
  }

  // Design limits: whole-topic and per-quantity digests.
  if (projectLimits.length > 0 || firmLimits.length > 0) {
    topicDigests[POLICY_DESIGN_LIMIT_TOPIC] = digestOf({ project: projectLimits, firm: firmLimits });
    const quantities = new Set<string>();
    for (const l of projectLimits) quantities.add(l.quantity);
    for (const l of firmLimits) quantities.add(l.quantity);
    for (const quantity of [...quantities].sort()) {
      topicDigests[policyDesignLimitTopic(quantity)] = digestOf({
        project: projectLimits.filter((l) => l.quantity === quantity),
        firm: firmLimits.filter((l) => l.quantity === quantity),
      });
    }
  }

  // Code-of-record entries projected into policy.
  if (codeOfRecordEntries.length > 0) {
    topicDigests[POLICY_CODE_OF_RECORD_TOPIC] = digestOf(codeOfRecordEntries);
    for (const [key, entry] of codeOfRecordEntries) {
      topicDigests[policyCodeOfRecordTopic(key)] = digestOf(entry);
    }
  }

  const lookupTables: PolicyLookupTableSources = Object.freeze({
    ...(projectTables.length > 0 ? { project: Object.freeze(projectTables) } : {}),
    ...(firmTables.length > 0 ? { firm: Object.freeze(firmTables) } : {}),
  });
  const designLimits: DesignLimitSources = Object.freeze({
    ...(projectLimits.length > 0 ? { project: Object.freeze(projectLimits) } : {}),
    ...(firmLimits.length > 0 ? { firm: Object.freeze(firmLimits) } : {}),
  });

  const revision = `pol:${digestOf({
    scopeKey: input.scopeKey,
    projectId: input.projectId ?? null,
    modelId: input.modelId ?? null,
    availability,
    unavailableReason: input.unavailableReason ?? null,
    lifecycleStage: input.lifecycleStage ?? null,
    lookupTables,
    invalidLookupTables,
    designLimits,
    codeOfRecord: codeOfRecord ?? null,
  })}`;

  return Object.freeze({
    scopeKey: input.scopeKey,
    ...(input.projectId !== undefined ? { projectId: input.projectId } : {}),
    ...(input.modelId !== undefined ? { modelId: input.modelId } : {}),
    availability,
    ...(input.unavailableReason !== undefined ? { unavailableReason: input.unavailableReason } : {}),
    ...(input.lifecycleStage !== undefined ? { lifecycleStage: input.lifecycleStage } : {}),
    lookupTables,
    ...(invalidLookupTables.length > 0 ? { invalidLookupTables: Object.freeze(invalidLookupTables) } : {}),
    designLimits,
    ...(codeOfRecord ? { codeOfRecord } : {}),
    revision,
    topicDigests: Object.freeze(topicDigests),
  });
}

/** Construct an explicit unavailable-library policy snapshot (never silently passing). */
export function createUnavailablePolicyContext(input: {
  readonly scopeKey: string;
  readonly projectId?: string | null;
  readonly modelId?: string | null;
  readonly reason?: string;
}): PolicyContext {
  return createPolicyContext({
    scopeKey: input.scopeKey,
    ...(input.projectId !== undefined ? { projectId: input.projectId } : {}),
    ...(input.modelId !== undefined ? { modelId: input.modelId } : {}),
    availability: "unavailable",
    unavailableReason: input.reason ?? "The host library is unavailable for this evaluation context.",
  });
}

/** Read one topic's digest from a policy snapshot (`"none"` when absent). */
export function policyTopicDigest(policy: PolicyContext | undefined, topic: string): string {
  if (!policy) return ABSENT_TOPIC_DIGEST;
  return policy.topicDigests[topic] ?? ABSENT_TOPIC_DIGEST;
}

/** Merge several `PolicyDependency` declarations into one minimal union. */
export function mergePolicyDependencies(deps: Iterable<PolicyDependency | undefined>): PolicyDependency | undefined {
  let all = false;
  const topics = new Set<string>();
  for (const dep of deps) {
    if (dep === true) {
      all = true;
      break;
    }
    if (dep && isReadonlyArray(dep)) {
      for (const topic of dep) topics.add(topic);
    }
  }
  if (all) return true;
  return topics.size > 0 ? [...topics].sort() : undefined;
}

/**
 * Whether changing policy from `prev` to `next` invalidates a consumer with
 * dependency `dep`.
 *
 * - Policy-independent consumers (`dep === undefined` or empty) NEVER
 *   invalidate on policy changes.
 * - Topic-scoped consumers (`readonly string[]`) invalidate only when scope,
 *   availability, or at least one watched topic digest changed.
 */
export function policyDependencyChanged(
  dep: PolicyDependency | undefined,
  prev: PolicyContext | undefined,
  next: PolicyContext | undefined,
): boolean {
  if (!dep || (isReadonlyArray(dep) && dep.length === 0)) return false;
  if (prev === next) return false;
  if (prev?.revision === next?.revision && prev?.scopeKey === next?.scopeKey) return false;
  if (dep === true) return true;
  if (prev?.scopeKey !== next?.scopeKey || prev?.availability !== next?.availability) return true;
  if (policyTopicDigest(prev, "availability") !== policyTopicDigest(next, "availability")) return true;
  for (const topic of dep) {
    if (policyTopicDigest(prev, topic) !== policyTopicDigest(next, topic)) return true;
  }
  return false;
}

// ---------------------------------------------------------------- project / model isolation

const boundPolicies = new Map<string, PolicyContext>();
let scopedPolicy: { readonly modelId: string; readonly policy: PolicyContext | undefined } | null = null;

function isThenable(value: unknown): boolean {
  return typeof value === "object" && value !== null && "then" in value && typeof (value as { then: unknown }).then === "function";
}

/**
 * Verify that `policy` is authorized for `modelId` (when bound to a model).
 * A policy snapshot explicitly bound to a different model never leaks across
 * models: an unavailable isolation snapshot is returned instead.
 */
export function policyForModel(policy: PolicyContext | undefined, modelId: string | undefined): PolicyContext | undefined {
  if (!policy) return undefined;
  if (modelId && policy.modelId && policy.modelId !== modelId) {
    return createUnavailablePolicyContext({
      scopeKey: `model:${modelId}`,
      modelId,
      reason: `Policy snapshot "${policy.scopeKey}" is bound to model "${policy.modelId}" and cannot be reused for model "${modelId}".`,
    });
  }
  return policy;
}

/** Bind a project/model-scoped policy snapshot to one open model id. */
export function bindModelPolicy(modelId: string, policy: PolicyContext): void {
  if (!modelId) throw new Error("bindModelPolicy requires a non-empty modelId.");
  if (policy.modelId && policy.modelId !== modelId) {
    throw new Error(`Refused to bind policy for model "${policy.modelId}" onto unrelated model "${modelId}".`);
  }
  boundPolicies.set(modelId, policy);
}

/** Remove the policy binding for a model when closed or switched. */
export function unbindModelPolicy(modelId: string): void {
  boundPolicies.delete(modelId);
}

/**
 * Read the policy bound to `modelId` (or active inside `withModelPolicy` for
 * the exact same `modelId`). Never returns another model's policy.
 */
export function modelPolicyFor(modelId: string | undefined): PolicyContext | undefined {
  if (!modelId) return undefined;
  if (scopedPolicy && scopedPolicy.modelId === modelId) {
    return policyForModel(scopedPolicy.policy, modelId);
  }
  return policyForModel(boundPolicies.get(modelId), modelId);
}

/** Run `fn` synchronously with `policy` active for `modelId` (isolated to that exact `modelId`). */
export function withModelPolicy<R>(modelId: string, policy: PolicyContext | undefined, fn: () => R): R {
  if (!modelId) return fn();
  const previous = scopedPolicy;
  scopedPolicy = { modelId, policy: policyForModel(policy, modelId) };
  try {
    const result = fn();
    if (isThenable(result)) {
      throw new Error("[bim-kernel/policy] withModelPolicy callback returned a promise; policy scope is synchronous.");
    }
    return result;
  } finally {
    scopedPolicy = previous;
  }
}

// ---------------------------------------------------------------- explicit missing-data resolution

export type PolicyLookupTableResult =
  | { readonly status: "ok"; readonly table: LookupTable; readonly layer: "project" | "firm" }
  | { readonly status: "unavailable_library"; readonly slot: string; readonly reason: string }
  | { readonly status: "missing_table"; readonly slot: string; readonly reason: string }
  | {
      readonly status: "invalid_table";
      readonly slot: string;
      readonly table?: LookupTable;
      readonly layer?: "project" | "firm";
      readonly problems: readonly string[];
      readonly reason: string;
    };

/**
 * Resolve one lookup table slot from `policy` with explicit missing-data
 * states:
 * - `unavailable_library`: no policy context or library failed/not connected.
 * - `invalid_table`: a table exists in the slot (or the loader flagged one)
 *   but fails kernel structural checks or caller validation. A broken project
 *   override is reported as `invalid_table`, never silently masked by a firm
 *   fallback.
 * - `missing_table`: the library is ready, and no table applies to this slot
 *   at the active lifecycle stage.
 * - `ok`: valid table found (project layer overrides firm layer).
 */
export function resolvePolicyLookupTable(
  policy: PolicyContext | undefined,
  slot: string,
  options: { readonly validate?: (table: LookupTable) => readonly string[] } = {},
): PolicyLookupTableResult {
  if (!policy) {
    return {
      status: "unavailable_library",
      slot,
      reason: `No policy library context is attached to this evaluation, so lookup table slot "${slot}" could not be read.`,
    };
  }
  if (policy.availability !== "ready") {
    return {
      status: "unavailable_library",
      slot,
      reason: policy.unavailableReason ?? `The policy library is unavailable, so lookup table slot "${slot}" could not be read.`,
    };
  }

  const stage = policy.lifecycleStage;
  const applies = (t: LookupTable): boolean =>
    t.slot === slot && (stage === undefined || t.stages === undefined || t.stages.length === 0 || t.stages.includes(stage));

  const layers: ReadonlyArray<readonly ["project" | "firm", readonly LookupTable[]]> = [
    ["project", policy.lookupTables.project ?? []],
    ["firm", policy.lookupTables.firm ?? []],
  ];

  for (const [layer, tables] of layers) {
    const loaderInvalid = (policy.invalidLookupTables ?? []).filter(
      (inv) => inv.slot === slot && (inv.layer === undefined || inv.layer === layer),
    );
    if (loaderInvalid.length > 0) {
      const problems = loaderInvalid.map((inv) => inv.reason);
      return {
        status: "invalid_table",
        slot,
        layer,
        problems,
        reason: `The ${layer} lookup table for slot "${slot}" is invalid: ${problems.join("; ")}`,
      };
    }

    const match = tables.find(applies);
    if (!match) continue;

    const problems = [...lookupTableProblems(match), ...(options.validate ? options.validate(match) : [])];
    if (problems.length > 0) {
      return {
        status: "invalid_table",
        slot,
        table: match,
        layer,
        problems,
        reason: `Lookup table "${match.name}" (${layer}, slot "${slot}") is invalid: ${problems.join("; ")}`,
      };
    }
    return { status: "ok", table: match, layer };
  }

  // Catch any untyped/unscoped loader error for this slot that didn't declare a layer.
  const anyInvalid = (policy.invalidLookupTables ?? []).filter((inv) => inv.slot === slot);
  if (anyInvalid.length > 0) {
    const problems = anyInvalid.map((inv) => inv.reason);
    return {
      status: "invalid_table",
      slot,
      problems,
      reason: `A lookup table for slot "${slot}" could not be read: ${problems.join("; ")}`,
    };
  }

  return {
    status: "missing_table",
    slot,
    reason: stage
      ? `No lookup table is configured in slot "${slot}" for lifecycle stage "${stage}".`
      : `No lookup table is configured in slot "${slot}".`,
  };
}

export type PolicyDesignLimitsResult =
  | { readonly status: "ok"; readonly limits: readonly ResolvedDesignLimit[] }
  | { readonly status: "unavailable_library"; readonly reason: string };

/** Resolve applicable design limits from `policy`, distinguishing an unavailable library from an empty list. */
export function resolvePolicyDesignLimits(
  policy: PolicyContext | undefined,
  selector: DesignLimitSelector,
): PolicyDesignLimitsResult {
  if (!policy) {
    return { status: "unavailable_library", reason: "No policy library context is attached to this evaluation." };
  }
  if (policy.availability !== "ready") {
    return { status: "unavailable_library", reason: policy.unavailableReason ?? "The policy library is unavailable." };
  }
  return { status: "ok", limits: designLimitsFor(selector, policy.lifecycleStage, policy.designLimits) };
}

export type PolicyCodeOfRecordResult =
  | { readonly status: "recorded"; readonly entry: PolicyCodeOfRecordEntry; readonly source: "model" | "policy" }
  | { readonly status: "missing"; readonly reason: string }
  | { readonly status: "ambiguous"; readonly reason: string };

/**
 * Resolve one model-wide code-of-record determination key (e.g.
 * `code_of_record.<domain>`), checking recorded model determinations first and
 * falling back to `policy.codeOfRecord[key]` when present.
 */
export function resolvePolicyCodeOfRecord(
  policy: PolicyContext | undefined,
  elements: Readonly<Record<string, BimElement>>,
  key: string,
): PolicyCodeOfRecordResult {
  const recorded: PolicyCodeOfRecordEntry[] = [];
  for (const el of elementsOfKind(elements, "determination")) {
    const det = el.determination;
    if (det.key !== key || det.subject.kind !== "model" || det.status !== "recorded") continue;
    const rawValue = typeof det.value === "string" ? det.value.trim() : "";
    const instrumentInput = det.inputs.find((i) => i.key === "instrument")?.value;
    const editionInput = det.inputs.find((i) => i.key === "edition")?.value;
    const sourceInput = det.inputs.find((i) => i.key === "source_reference")?.value;
    const adoptedInput = det.inputs.find((i) => i.key === "adopted_as")?.value;
    const instrument = typeof instrumentInput === "string" && instrumentInput.trim() ? instrumentInput.trim() : rawValue.split(/\s+/)[0] ?? "";
    const edition = typeof editionInput === "string" && editionInput.trim() ? editionInput.trim() : rawValue.slice(instrument.length).trim();
    if (!instrument && !edition) continue;
    recorded.push({
      key,
      instrument: instrument || rawValue,
      edition: edition || rawValue,
      ...(typeof sourceInput === "string" && sourceInput.trim() ? { sourceReference: sourceInput.trim() } : {}),
      ...(typeof adoptedInput === "string" && adoptedInput.trim() ? { adoptedAs: adoptedInput.trim() } : {}),
    });
  }
  if (recorded.length > 1) {
    return { status: "ambiguous", reason: `Multiple confirmed determinations exist for "${key}". Supersede all but one.` };
  }
  if (recorded.length === 1 && recorded[0]) {
    return { status: "recorded", entry: recorded[0], source: "model" };
  }
  const projected = policy?.codeOfRecord?.[key];
  if (projected) {
    return { status: "recorded", entry: projected, source: "policy" };
  }
  return { status: "missing", reason: `No confirmed determination is recorded for "${key}".` };
}
