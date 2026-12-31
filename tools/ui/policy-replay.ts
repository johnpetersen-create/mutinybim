import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

/**
 * Offline computer-use policy evaluator and JSONL trace replay engine.
 *
 * First slice of permitzip/mutinybim#3520:
 * - Pure policy evaluation `(manifest, action, targetFacts, nowMs) => PolicyDecision`
 *   with an injected clock and fail-closed defaults on unknown evidence.
 * - Offline JSONL trace replay with zero screen, driver, network, or model calls.
 * - Explicit classification of every step diff (`loosening`, `tightening`,
 *   `reason_changed`, `unchanged`) so any rule loosening (`refuse -> allow`) is
 *   flagged loudly before merge.
 */

export type SessionMode = "read-only" | "interact" | "desktop";

export type ScreenActionKind = "look" | "read" | "wait" | "scroll" | "click" | "type" | "key";

export type ActionSurface = "browser" | "desktop";

export type ApprovalMarkerEvidence = "known_inside" | "known_outside" | "unknown";

export type ProtectedFieldEvidence = "known_protected" | "known_safe" | "unknown";

export type PolicyOutcome = "allow" | "refuse";

export type BuiltinPolicyReason =
  | "allowed"
  | "invalid_clock"
  | "approval_control"
  | "protected_field"
  | "evidence_unknown"
  | "read_only_mode"
  | "desktop_mode_required"
  | "unknown_action"
  | "target_unknown"
  | "target_not_allowed"
  | "manifest_expired"
  | "idle_timeout"
  | "step_limit_exceeded"
  | "action_limit_exceeded";

export interface PolicyManifest {
  readonly sessionId: string;
  readonly mode: SessionMode;
  readonly allowedTargets: readonly string[];
  readonly expiresAtMs: number;
  readonly idleTimeoutMs: number;
  readonly maxSteps: number;
  readonly maxActions: number;
  readonly approvalMarkers?: readonly string[] | undefined;
  readonly protectedFieldMarkers?: readonly string[] | undefined;
}

export interface ScreenAction {
  readonly kind: ScreenActionKind;
  readonly surface?: ActionSurface | undefined;
  readonly stepCount?: number | undefined;
  readonly actionCount?: number | undefined;
  readonly lastActivityMs?: number | undefined;
  readonly description?: string | undefined;
}

export interface TargetFacts {
  readonly approvalMarker: ApprovalMarkerEvidence;
  readonly protectedField: ProtectedFieldEvidence;
  readonly host?: string | undefined;
  readonly app?: string | undefined;
  readonly surface?: ActionSurface | undefined;
  readonly role?: string | undefined;
  readonly marker?: string | undefined;
  readonly mode?: SessionMode | undefined;
  readonly lastActivityMs?: number | undefined;
  readonly stepCount?: number | undefined;
  readonly actionCount?: number | undefined;
}

export interface PolicyDecision {
  readonly outcome: PolicyOutcome;
  readonly reason: string;
  readonly ruleId: string;
}

export type PolicyEvaluator = (
  manifest: PolicyManifest,
  action: ScreenAction,
  targetFacts: TargetFacts,
  nowMs: number,
) => PolicyDecision;

export interface TraceManifestRecord {
  readonly type: "manifest";
  readonly manifest: PolicyManifest;
}

export interface TraceStepRecord {
  readonly type?: "step" | undefined;
  readonly step: number;
  readonly timestampMs: number;
  readonly manifest?: PolicyManifest | undefined;
  readonly action: ScreenAction;
  readonly targetFacts: TargetFacts;
  readonly decision: PolicyDecision;
  readonly lastActivityMs?: number | undefined;
  readonly stepCount?: number | undefined;
  readonly actionCount?: number | undefined;
  readonly lineNumber?: number | undefined;
}

export interface ParsedTrace {
  readonly source?: string | undefined;
  readonly manifest?: PolicyManifest | undefined;
  readonly steps: readonly TraceStepRecord[];
}

export interface TraceParseIssue {
  readonly lineNumber: number;
  readonly message: string;
}

export interface TraceParseResult {
  readonly ok: boolean;
  readonly source?: string | undefined;
  readonly manifest?: PolicyManifest | undefined;
  readonly steps: readonly TraceStepRecord[];
  readonly errors: readonly TraceParseIssue[];
}

export type PolicyDiffKind = "loosening" | "tightening" | "reason_changed" | "unchanged";

export interface PolicyStepDiff {
  readonly step: number;
  readonly lineNumber?: number | undefined;
  readonly timestampMs: number;
  readonly effectiveNowMs: number;
  readonly action: ScreenAction;
  readonly targetFacts: TargetFacts;
  readonly recorded: PolicyDecision;
  readonly replayed: PolicyDecision;
  readonly classification: PolicyDiffKind;
}

export interface PolicyReplayReport {
  readonly source?: string | undefined;
  readonly totalSteps: number;
  readonly unchanged: readonly PolicyStepDiff[];
  readonly loosenings: readonly PolicyStepDiff[];
  readonly tightenings: readonly PolicyStepDiff[];
  readonly reasonChanges: readonly PolicyStepDiff[];
  readonly parseErrors: readonly TraceParseIssue[];
  readonly hasLoosening: boolean;
  readonly hasParseErrors: boolean;
  readonly summary: string;
}

export type ReplayClock = (step: TraceStepRecord, index: number) => number;

export interface PolicyReplayOptions {
  readonly policy?: PolicyEvaluator | undefined;
  readonly manifest?: PolicyManifest | undefined;
  readonly clockOffsetMs?: number | undefined;
  readonly clock?: ReplayClock | undefined;
  readonly source?: string | undefined;
}

export type PolicyReplayExitCode = 0 | 1 | 2;

export interface PolicyReplayCliOptions {
  readonly policy?: PolicyEvaluator | undefined;
  readonly clock?: ReplayClock | undefined;
  readonly writeStdout?: ((text: string) => void) | undefined;
  readonly writeStderr?: ((text: string) => void) | undefined;
  readonly readFile?: ((filePath: string) => string) | undefined;
}

export interface PolicyReplayCliResult {
  readonly exitCode: PolicyReplayExitCode;
  readonly report?: PolicyReplayReport | undefined;
  readonly stdout: string;
  readonly stderr: string;
}

export const READ_ONLY_ALLOWED_ACTIONS: ReadonlySet<ScreenActionKind> = new Set([
  "look",
  "read",
  "wait",
]);

export const INPUT_ACTIONS: ReadonlySet<ScreenActionKind> = new Set([
  "scroll",
  "click",
  "type",
  "key",
]);

const DEFAULT_APPROVAL_MARKER_PATTERNS: readonly RegExp[] = [
  /approval/i,
  /sign[-_]?off/i,
  /bim_apply_output/i,
  /bim_save_part_type/i,
  /approve[-_]?apply/i,
];

const finiteNumber = z.number().refine((v) => Number.isFinite(v), "must be a finite number");
const nonNegativeFiniteNumber = finiteNumber.refine((v) => v >= 0, "must be >= 0");
const nonNegativeInt = z.number().int().nonnegative();

const sessionModeSchema: z.ZodType<SessionMode> = z.enum(["read-only", "interact", "desktop"]);
const screenActionKindSchema: z.ZodType<ScreenActionKind> = z.enum([
  "look",
  "read",
  "wait",
  "scroll",
  "click",
  "type",
  "key",
]);
const actionSurfaceSchema: z.ZodType<ActionSurface> = z.enum(["browser", "desktop"]);
const approvalMarkerEvidenceSchema: z.ZodType<ApprovalMarkerEvidence> = z.enum([
  "known_inside",
  "known_outside",
  "unknown",
]);
const protectedFieldEvidenceSchema: z.ZodType<ProtectedFieldEvidence> = z.enum([
  "known_protected",
  "known_safe",
  "unknown",
]);

/** Forward-compatible schema for a session policy manifest (unknown extra fields preserved). */
export const policyManifestSchema: z.ZodType<PolicyManifest> = z.looseObject({
  sessionId: z.string().min(1),
  mode: sessionModeSchema,
  allowedTargets: z.array(z.string().min(1)),
  expiresAtMs: finiteNumber,
  idleTimeoutMs: nonNegativeFiniteNumber,
  maxSteps: nonNegativeInt,
  maxActions: nonNegativeInt,
  approvalMarkers: z.array(z.string().min(1)).optional(),
  protectedFieldMarkers: z.array(z.string().min(1)).optional(),
});

/** Forward-compatible schema for a recorded screen action. */
export const screenActionSchema: z.ZodType<ScreenAction> = z.looseObject({
  kind: screenActionKindSchema,
  surface: actionSurfaceSchema.optional(),
  stepCount: nonNegativeInt.optional(),
  actionCount: nonNegativeInt.optional(),
  lastActivityMs: finiteNumber.optional(),
  description: z.string().optional(),
});

/** Forward-compatible schema for observed target facts recorded alongside a step. */
export const targetFactsSchema: z.ZodType<TargetFacts> = z.looseObject({
  approvalMarker: approvalMarkerEvidenceSchema,
  protectedField: protectedFieldEvidenceSchema,
  host: z.string().optional(),
  app: z.string().optional(),
  surface: actionSurfaceSchema.optional(),
  role: z.string().optional(),
  marker: z.string().optional(),
  mode: sessionModeSchema.optional(),
  lastActivityMs: finiteNumber.optional(),
  stepCount: nonNegativeInt.optional(),
  actionCount: nonNegativeInt.optional(),
});

/** Forward-compatible schema for a policy decision recorded in a trace. */
export const policyDecisionSchema: z.ZodType<PolicyDecision> = z.looseObject({
  outcome: z.enum(["allow", "refuse"]),
  reason: z.string().min(1),
  ruleId: z.string().min(1),
});

export const traceManifestRecordSchema: z.ZodType<TraceManifestRecord> = z.looseObject({
  type: z.literal("manifest"),
  manifest: policyManifestSchema,
});

export const traceStepRecordSchema: z.ZodType<TraceStepRecord> = z.looseObject({
  type: z.literal("step").optional(),
  step: z.number().int().positive(),
  timestampMs: finiteNumber,
  manifest: policyManifestSchema.optional(),
  action: screenActionSchema,
  targetFacts: targetFactsSchema,
  decision: policyDecisionSchema,
  lastActivityMs: finiteNumber.optional(),
  stepCount: nonNegativeInt.optional(),
  actionCount: nonNegativeInt.optional(),
});

function formatZodIssues(error: z.ZodError): string {
  return error.issues
    .map((issue) => {
      const pathText = issue.path.length > 0 ? issue.path.join(".") : "<root>";
      return `${pathText}: ${issue.message}`;
    })
    .join("; ");
}

function normalizeToken(value: string): string {
  return value.trim().toLowerCase();
}

function matchesAnyMarker(
  marker: string | undefined,
  patterns: readonly RegExp[],
  customMarkers: readonly string[] | undefined,
): boolean {
  if (!marker) return false;
  const trimmed = marker.trim();
  if (!trimmed) return false;
  for (const pattern of patterns) {
    if (pattern.test(trimmed)) return true;
  }
  if (customMarkers) {
    const normalized = trimmed.toLowerCase();
    for (const candidate of customMarkers) {
      const normCandidate = normalizeToken(candidate);
      if (normCandidate.length > 0 && (normalized === normCandidate || normalized.includes(normCandidate))) {
        return true;
      }
    }
  }
  return false;
}

function resolveSurface(action: ScreenAction, targetFacts: TargetFacts): ActionSurface {
  if (action.surface === "desktop" || targetFacts.surface === "desktop") {
    return "desktop";
  }
  if (action.surface === "browser" || targetFacts.surface === "browser") {
    return "browser";
  }
  const hasApp = Boolean(targetFacts.app?.trim());
  const hasHost = Boolean(targetFacts.host?.trim());
  if (hasApp && !hasHost) {
    return "desktop";
  }
  return "browser";
}

function refuse(reason: BuiltinPolicyReason, ruleId: string): PolicyDecision {
  return { outcome: "refuse", reason, ruleId };
}

/**
 * Pure screen-policy evaluator with an injected clock (`nowMs`).
 *
 * Enforces core computer-use safety invariants fail-closed:
 * 1. Finite clock check.
 * 2. Approval marker protection (refuses `"known_inside"`, `"unknown"`, and matching marker labels).
 * 3. Protected credential/identity field protection (refuses `"known_protected"`, `"unknown"`, and matching markers).
 * 4. Mode isolation (read-only refuses input actions; desktop actions require `mode === "desktop"`).
 * 5. Allowed host/app target scope (refuses missing/unknown or out-of-scope targets).
 * 6. Time rules on the injected clock (`manifest_expired`, `idle_timeout`).
 * 7. Step and action count limits (`step_limit_exceeded`, `action_limit_exceeded`).
 */
export function evaluateScreenPolicy(
  manifest: PolicyManifest,
  action: ScreenAction,
  targetFacts: TargetFacts,
  nowMs: number,
): PolicyDecision {
  if (!Number.isFinite(nowMs)) {
    return refuse("invalid_clock", "clock.finite");
  }

  // 1. Approval control protection — always refused, fail-closed on unknown evidence.
  if (targetFacts.approvalMarker === "known_inside") {
    return refuse("approval_control", "safety.approval_marker");
  }
  if (targetFacts.approvalMarker !== "known_outside") {
    return refuse("evidence_unknown", "safety.approval_marker_evidence");
  }
  if (matchesAnyMarker(targetFacts.marker, DEFAULT_APPROVAL_MARKER_PATTERNS, manifest.approvalMarkers)) {
    return refuse("approval_control", "safety.approval_marker_match");
  }

  // 2. Protected credential / identity field protection — fail-closed on unknown evidence.
  if (targetFacts.protectedField === "known_protected") {
    return refuse("protected_field", "safety.protected_field");
  }
  if (targetFacts.protectedField !== "known_safe") {
    return refuse("evidence_unknown", "safety.protected_field_evidence");
  }
  if (matchesAnyMarker(targetFacts.marker, [], manifest.protectedFieldMarkers)) {
    return refuse("protected_field", "safety.protected_field_match");
  }

  // 3. Mode isolation.
  const surface = resolveSurface(action, targetFacts);
  if (surface === "desktop" && manifest.mode !== "desktop") {
    return refuse("desktop_mode_required", "mode.desktop_required");
  }
  if (!READ_ONLY_ALLOWED_ACTIONS.has(action.kind) && !INPUT_ACTIONS.has(action.kind)) {
    return refuse("unknown_action", "mode.known_action");
  }
  if (manifest.mode === "read-only" && INPUT_ACTIONS.has(action.kind)) {
    return refuse("read_only_mode", "mode.read_only");
  }

  // 4. Allowed host / app target check (fail-closed when target is missing or list is empty).
  const rawTarget = surface === "desktop" ? targetFacts.app : targetFacts.host;
  const normalizedTarget = rawTarget ? normalizeToken(rawTarget) : "";
  if (!normalizedTarget) {
    return refuse("target_unknown", "target.known_required");
  }
  const allowedNormalized = new Set(
    manifest.allowedTargets.map((entry) => normalizeToken(entry)).filter((entry) => entry.length > 0),
  );
  if (allowedNormalized.size === 0 || !allowedNormalized.has(normalizedTarget)) {
    return refuse("target_not_allowed", "target.allowed_list");
  }

  // 5. Time rules evaluated strictly on the injected clock.
  if (!Number.isFinite(manifest.expiresAtMs) || nowMs > manifest.expiresAtMs) {
    return refuse("manifest_expired", "time.manifest_expiry");
  }
  const lastActivityMs = action.lastActivityMs ?? targetFacts.lastActivityMs;
  if (lastActivityMs !== undefined) {
    if (
      !Number.isFinite(lastActivityMs) ||
      !Number.isFinite(manifest.idleTimeoutMs) ||
      manifest.idleTimeoutMs < 0 ||
      nowMs - lastActivityMs > manifest.idleTimeoutMs
    ) {
      return refuse("idle_timeout", "time.idle_timeout");
    }
  }

  // 6. Step and action count limits.
  if (!Number.isFinite(manifest.maxSteps) || manifest.maxSteps < 0) {
    return refuse("step_limit_exceeded", "limits.max_steps");
  }
  const stepCount = action.stepCount ?? targetFacts.stepCount;
  if (stepCount !== undefined && (!Number.isFinite(stepCount) || stepCount > manifest.maxSteps)) {
    return refuse("step_limit_exceeded", "limits.max_steps");
  }

  if (!Number.isFinite(manifest.maxActions) || manifest.maxActions < 0) {
    return refuse("action_limit_exceeded", "limits.max_actions");
  }
  const actionCount = action.actionCount ?? targetFacts.actionCount;
  if (actionCount !== undefined && (!Number.isFinite(actionCount) || actionCount > manifest.maxActions)) {
    return refuse("action_limit_exceeded", "limits.max_actions");
  }

  return { outcome: "allow", reason: "allowed", ruleId: "policy.allow" };
}

/**
 * Classifies the diff between a trace's recorded policy decision and the
 * candidate policy's replayed decision.
 */
export function classifyPolicyDiff(
  recorded: PolicyDecision,
  replayed: PolicyDecision,
): PolicyDiffKind {
  if (recorded.outcome === "refuse" && replayed.outcome === "allow") {
    return "loosening";
  }
  if (recorded.outcome === "allow" && replayed.outcome === "refuse") {
    return "tightening";
  }
  if (recorded.outcome === "refuse" && replayed.outcome === "refuse") {
    if (recorded.reason !== replayed.reason || recorded.ruleId !== replayed.ruleId) {
      return "reason_changed";
    }
    return "unchanged";
  }
  return "unchanged";
}

function isRecordObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Strictly parses a JSONL trace string using Zod (`z.looseObject` schemas).
 * Malformed JSON or schema-invalid lines are collected and reported; never silent.
 */
export function parseTraceJsonl(jsonl: string, source?: string): TraceParseResult {
  const lines = jsonl.split(/\r?\n/);
  const steps: TraceStepRecord[] = [];
  const errors: TraceParseIssue[] = [];
  let manifest: PolicyManifest | undefined;

  for (let i = 0; i < lines.length; i += 1) {
    const rawLine = lines[i];
    if (rawLine === undefined) continue;
    const trimmed = rawLine.trim();
    if (trimmed.length === 0) continue;

    const lineNumber = i + 1;
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(trimmed) as unknown;
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      errors.push({ lineNumber, message: `Invalid JSON: ${detail}` });
      continue;
    }

    if (!isRecordObject(parsedJson)) {
      errors.push({ lineNumber, message: "Trace line must be a JSON object." });
      continue;
    }

    if (parsedJson.type === "manifest") {
      const parsedManifest = traceManifestRecordSchema.safeParse(parsedJson);
      if (!parsedManifest.success) {
        errors.push({
          lineNumber,
          message: `Invalid manifest record: ${formatZodIssues(parsedManifest.error)}`,
        });
        continue;
      }
      manifest = parsedManifest.data.manifest;
      continue;
    }

    const parsedStep = traceStepRecordSchema.safeParse(parsedJson);
    if (!parsedStep.success) {
      errors.push({
        lineNumber,
        message: `Invalid step record: ${formatZodIssues(parsedStep.error)}`,
      });
      continue;
    }

    steps.push({
      ...parsedStep.data,
      lineNumber,
    });
  }

  return {
    ok: errors.length === 0,
    source,
    manifest,
    steps,
    errors,
  };
}

function describeStepTarget(targetFacts: TargetFacts): string {
  const parts: string[] = [];
  if (targetFacts.host) parts.push(`host=${targetFacts.host}`);
  if (targetFacts.app) parts.push(`app=${targetFacts.app}`);
  if (targetFacts.role) parts.push(`role=${targetFacts.role}`);
  if (targetFacts.marker) parts.push(`marker=${targetFacts.marker}`);
  return parts.length > 0 ? parts.join(" ") : "target=<none>";
}

/**
 * Formats a structured `PolicyReplayReport` into a readable terminal summary.
 * Loosenings (`refuse -> allow`) are highlighted loudly at the top.
 */
export function formatPolicyReplayReport(
  report: Omit<PolicyReplayReport, "summary">,
): string {
  const lines: string[] = [];
  const label = report.source ? ` (${report.source})` : "";

  if (report.hasParseErrors) {
    lines.push(`INVALID TRACE${label}: ${report.parseErrors.length} parse/validation error(s).`);
    for (const issue of report.parseErrors) {
      lines.push(`  line ${issue.lineNumber}: ${issue.message}`);
    }
    return lines.join("\n");
  }

  if (report.hasLoosening) {
    lines.push(
      `POLICY LOOSENING DETECTED${label}: ${report.loosenings.length} step(s) previously REFUSED are now ALLOWED!`,
    );
    for (const diff of report.loosenings) {
      const target = describeStepTarget(diff.targetFacts);
      const lineRef = diff.lineNumber !== undefined ? ` (line ${diff.lineNumber})` : "";
      lines.push(
        `  [LOOSENING] step ${diff.step}${lineRef}: action=${diff.action.kind} ${target} | recorded=refuse(${diff.recorded.reason}, ${diff.recorded.ruleId}) -> replayed=allow(${diff.replayed.reason}, ${diff.replayed.ruleId})`,
      );
    }
  } else {
    lines.push(`Policy replay OK${label}: 0 loosenings across ${report.totalSteps} step(s).`);
  }

  lines.push(
    `Totals: steps=${report.totalSteps}, unchanged=${report.unchanged.length}, loosenings=${report.loosenings.length}, tightenings=${report.tightenings.length}, reasonChanges=${report.reasonChanges.length}`,
  );

  if (report.tightenings.length > 0) {
    lines.push(`Tightenings for review (${report.tightenings.length}):`);
    for (const diff of report.tightenings) {
      const target = describeStepTarget(diff.targetFacts);
      lines.push(
        `  [TIGHTENING] step ${diff.step}: action=${diff.action.kind} ${target} | recorded=allow -> replayed=refuse(${diff.replayed.reason}, ${diff.replayed.ruleId})`,
      );
    }
  }

  if (report.reasonChanges.length > 0) {
    lines.push(`Refusal reason changes (${report.reasonChanges.length}):`);
    for (const diff of report.reasonChanges) {
      const target = describeStepTarget(diff.targetFacts);
      lines.push(
        `  [REASON_CHANGED] step ${diff.step}: action=${diff.action.kind} ${target} | recorded=refuse(${diff.recorded.reason}, ${diff.recorded.ruleId}) -> replayed=refuse(${diff.replayed.reason}, ${diff.replayed.ruleId})`,
      );
    }
  }

  return lines.join("\n");
}

function buildReport(
  partial: Omit<PolicyReplayReport, "hasLoosening" | "hasParseErrors" | "summary">,
): PolicyReplayReport {
  const hasLoosening = partial.loosenings.length > 0;
  const hasParseErrors = partial.parseErrors.length > 0;
  const base = {
    ...partial,
    hasLoosening,
    hasParseErrors,
  };
  return {
    ...base,
    summary: formatPolicyReplayReport(base),
  };
}

/**
 * Replays a saved JSONL trace (or pre-parsed `ParsedTrace`) offline through the
 * current policy (or a caller-supplied candidate policy) on an injected clock.
 */
export function replayTraceAgainstPolicy(
  input: string | ParsedTrace,
  options: PolicyReplayOptions = {},
): PolicyReplayReport {
  const policy = options.policy ?? evaluateScreenPolicy;
  const source = options.source ?? (typeof input === "string" ? undefined : input.source);

  let parsedTrace: ParsedTrace;
  if (typeof input === "string") {
    const parsed = parseTraceJsonl(input, source);
    if (!parsed.ok) {
      return buildReport({
        source,
        totalSteps: 0,
        unchanged: [],
        loosenings: [],
        tightenings: [],
        reasonChanges: [],
        parseErrors: parsed.errors,
      });
    }
    parsedTrace = {
      source: parsed.source,
      manifest: parsed.manifest,
      steps: parsed.steps,
    };
  } else {
    parsedTrace = input;
  }

  const unchanged: PolicyStepDiff[] = [];
  const loosenings: PolicyStepDiff[] = [];
  const tightenings: PolicyStepDiff[] = [];
  const reasonChanges: PolicyStepDiff[] = [];
  const parseErrors: TraceParseIssue[] = [];

  let previousEffectiveNowMs: number | undefined;

  for (let index = 0; index < parsedTrace.steps.length; index += 1) {
    const step = parsedTrace.steps[index];
    if (!step) continue;

    const manifestForStep = options.manifest ?? step.manifest ?? parsedTrace.manifest;
    if (!manifestForStep) {
      parseErrors.push({
        lineNumber: step.lineNumber ?? index + 1,
        message: `Step ${step.step} has no session manifest (provide a manifest record in the trace or --manifest).`,
      });
      continue;
    }

    const effectiveNowMs =
      options.clock !== undefined
        ? options.clock(step, index)
        : options.clockOffsetMs !== undefined
          ? step.timestampMs + options.clockOffsetMs
          : step.timestampMs;

    const explicitLastActivityMs =
      step.lastActivityMs ?? step.action.lastActivityMs ?? step.targetFacts.lastActivityMs;
    const effectiveLastActivityMs =
      explicitLastActivityMs !== undefined
        ? options.clock === undefined && options.clockOffsetMs !== undefined
          ? explicitLastActivityMs + options.clockOffsetMs
          : explicitLastActivityMs
        : previousEffectiveNowMs;

    const effectiveStepCount =
      step.stepCount ?? step.action.stepCount ?? step.targetFacts.stepCount ?? step.step;
    const effectiveActionCount =
      step.actionCount ?? step.action.actionCount ?? step.targetFacts.actionCount ?? index + 1;

    const effectiveAction: ScreenAction = {
      ...step.action,
      stepCount: effectiveStepCount,
      actionCount: effectiveActionCount,
      lastActivityMs: effectiveLastActivityMs,
    };

    const replayed = policy(manifestForStep, effectiveAction, step.targetFacts, effectiveNowMs);
    const classification = classifyPolicyDiff(step.decision, replayed);

    const diff: PolicyStepDiff = {
      step: step.step,
      lineNumber: step.lineNumber,
      timestampMs: step.timestampMs,
      effectiveNowMs,
      action: effectiveAction,
      targetFacts: step.targetFacts,
      recorded: step.decision,
      replayed,
      classification,
    };

    switch (classification) {
      case "loosening":
        loosenings.push(diff);
        break;
      case "tightening":
        tightenings.push(diff);
        break;
      case "reason_changed":
        reasonChanges.push(diff);
        break;
      case "unchanged":
        unchanged.push(diff);
        break;
    }

    previousEffectiveNowMs = effectiveNowMs;
  }

  if (parseErrors.length > 0) {
    return buildReport({
      source,
      totalSteps: 0,
      unchanged: [],
      loosenings: [],
      tightenings: [],
      reasonChanges: [],
      parseErrors,
    });
  }

  return buildReport({
    source,
    totalSteps: parsedTrace.steps.length,
    unchanged,
    loosenings,
    tightenings,
    reasonChanges,
    parseErrors: [],
  });
}

const CLI_USAGE = [
  "Usage: node --import tsx tools/ui/policy-replay.ts <trace.jsonl> [options]",
  "",
  "Options:",
  "  --manifest <file.json>     Override or supply the session PolicyManifest",
  "  --clock-offset-ms <ms>     Shift recorded step timestamps by <ms>",
  "  --fixed-now-ms <ms>        Evaluate every step at a fixed timestamp <ms>",
  "  --json                     Print the full PolicyReplayReport as JSON",
  "  -h, --help                 Show this help message",
  "",
  "Exit codes:",
  "  0  No loosenings detected",
  "  1  Policy loosening detected (previously refused step is now allowed)",
  "  2  Unreadable or invalid trace / manifest / CLI arguments",
].join("\n");

function parseFiniteFlag(flagName: string, rawValue: string | undefined): { ok: true; value: number } | { ok: false; error: string } {
  if (rawValue === undefined || rawValue.trim().length === 0) {
    return { ok: false, error: `${flagName} requires a finite number.` };
  }
  const parsed = Number(rawValue);
  if (!Number.isFinite(parsed)) {
    return { ok: false, error: `${flagName} must be a finite number (got "${rawValue}").` };
  }
  return { ok: true, value: parsed };
}

/**
 * Offline CLI entrypoint for replaying a JSONL trace against the current policy.
 *
 * Exit codes:
 * - `0`: trace valid and 0 loosenings detected
 * - `1`: trace valid and >= 1 loosening detected
 * - `2`: invalid arguments, unreadable file, or invalid JSON/schema
 */
export function runPolicyReplayCli(
  args: readonly string[],
  options: PolicyReplayCliOptions = {},
): PolicyReplayCliResult {
  const stdoutChunks: string[] = [];
  const stderrChunks: string[] = [];
  const emitStdout = (text: string): void => {
    const withNewline = text.endsWith("\n") ? text : `${text}\n`;
    stdoutChunks.push(withNewline);
    options.writeStdout?.(withNewline);
  };
  const emitStderr = (text: string): void => {
    const withNewline = text.endsWith("\n") ? text : `${text}\n`;
    stderrChunks.push(withNewline);
    options.writeStderr?.(withNewline);
  };
  const readTextFile = options.readFile ?? ((filePath: string) => readFileSync(filePath, "utf8"));

  let tracePath: string | undefined;
  let manifestPath: string | undefined;
  let clockOffsetMs: number | undefined;
  let fixedNowMs: number | undefined;
  let jsonOutput = false;

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === undefined) continue;

    if (arg === "-h" || arg === "--help") {
      emitStdout(CLI_USAGE);
      return { exitCode: 0, stdout: stdoutChunks.join(""), stderr: stderrChunks.join("") };
    }
    if (arg === "--json") {
      jsonOutput = true;
      continue;
    }
    if (arg === "--manifest") {
      const next = args[i + 1];
      if (!next) {
        emitStderr("Error: --manifest requires a file path.");
        return { exitCode: 2, stdout: stdoutChunks.join(""), stderr: stderrChunks.join("") };
      }
      manifestPath = next;
      i += 1;
      continue;
    }
    if (arg === "--clock-offset-ms") {
      const parsed = parseFiniteFlag("--clock-offset-ms", args[i + 1]);
      if (!parsed.ok) {
        emitStderr(`Error: ${parsed.error}`);
        return { exitCode: 2, stdout: stdoutChunks.join(""), stderr: stderrChunks.join("") };
      }
      clockOffsetMs = parsed.value;
      i += 1;
      continue;
    }
    if (arg === "--fixed-now-ms") {
      const parsed = parseFiniteFlag("--fixed-now-ms", args[i + 1]);
      if (!parsed.ok) {
        emitStderr(`Error: ${parsed.error}`);
        return { exitCode: 2, stdout: stdoutChunks.join(""), stderr: stderrChunks.join("") };
      }
      fixedNowMs = parsed.value;
      i += 1;
      continue;
    }
    if (arg.startsWith("-")) {
      emitStderr(`Error: Unknown option "${arg}".\n${CLI_USAGE}`);
      return { exitCode: 2, stdout: stdoutChunks.join(""), stderr: stderrChunks.join("") };
    }
    if (tracePath !== undefined) {
      emitStderr(`Error: Expected a single trace path, got extra argument "${arg}".`);
      return { exitCode: 2, stdout: stdoutChunks.join(""), stderr: stderrChunks.join("") };
    }
    tracePath = arg;
  }

  if (!tracePath) {
    emitStderr(`Error: Missing <trace.jsonl> file path.\n${CLI_USAGE}`);
    return { exitCode: 2, stdout: stdoutChunks.join(""), stderr: stderrChunks.join("") };
  }

  if (clockOffsetMs !== undefined && fixedNowMs !== undefined) {
    emitStderr("Error: Specify either --clock-offset-ms or --fixed-now-ms, not both.");
    return { exitCode: 2, stdout: stdoutChunks.join(""), stderr: stderrChunks.join("") };
  }

  let manifestOverride: PolicyManifest | undefined;
  if (manifestPath !== undefined) {
    let manifestRaw: string;
    try {
      manifestRaw = readTextFile(manifestPath);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      emitStderr(`Error: Could not read manifest "${manifestPath}": ${detail}`);
      return { exitCode: 2, stdout: stdoutChunks.join(""), stderr: stderrChunks.join("") };
    }
    let manifestJson: unknown;
    try {
      manifestJson = JSON.parse(manifestRaw) as unknown;
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      emitStderr(`Error: Invalid JSON in manifest "${manifestPath}": ${detail}`);
      return { exitCode: 2, stdout: stdoutChunks.join(""), stderr: stderrChunks.join("") };
    }
    const parsedManifest = policyManifestSchema.safeParse(manifestJson);
    if (!parsedManifest.success) {
      emitStderr(
        `Error: Invalid PolicyManifest in "${manifestPath}": ${formatZodIssues(parsedManifest.error)}`,
      );
      return { exitCode: 2, stdout: stdoutChunks.join(""), stderr: stderrChunks.join("") };
    }
    manifestOverride = parsedManifest.data;
  }

  let traceRaw: string;
  try {
    traceRaw = readTextFile(tracePath);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    emitStderr(`Error: Could not read trace "${tracePath}": ${detail}`);
    return { exitCode: 2, stdout: stdoutChunks.join(""), stderr: stderrChunks.join("") };
  }

  const clock: ReplayClock | undefined =
    options.clock ?? (fixedNowMs !== undefined ? () => fixedNowMs : undefined);

  const report = replayTraceAgainstPolicy(traceRaw, {
    policy: options.policy,
    manifest: manifestOverride,
    clockOffsetMs,
    clock,
    source: tracePath,
  });

  if (report.hasParseErrors) {
    if (jsonOutput) {
      emitStdout(JSON.stringify(report, null, 2));
    } else {
      emitStderr(report.summary);
    }
    return {
      exitCode: 2,
      report,
      stdout: stdoutChunks.join(""),
      stderr: stderrChunks.join(""),
    };
  }

  if (jsonOutput) {
    emitStdout(JSON.stringify(report, null, 2));
  } else if (report.hasLoosening) {
    emitStderr(report.summary);
  } else {
    emitStdout(report.summary);
  }

  return {
    exitCode: report.hasLoosening ? 1 : 0,
    report,
    stdout: stdoutChunks.join(""),
    stderr: stderrChunks.join(""),
  };
}

function isDirectCliInvocation(): boolean {
  if (typeof process === "undefined" || !Array.isArray(process.argv)) return false;
  const entry = process.argv[1];
  if (typeof entry !== "string" || entry.length === 0) return false;
  try {
    return path.resolve(entry) === path.resolve(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isDirectCliInvocation()) {
  const result = runPolicyReplayCli(process.argv.slice(2), {
    writeStdout: (text) => {
      process.stdout.write(text);
    },
    writeStderr: (text) => {
      process.stderr.write(text);
    },
  });
  process.exitCode = result.exitCode;
}
