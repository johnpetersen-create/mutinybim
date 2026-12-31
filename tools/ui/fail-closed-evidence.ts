import { z } from "zod";

/**
 * Fail-closed three-state evidence and look-completeness primitives for
 * computer-use policy and observation checks (permitzip/mutinybim#3498).
 *
 * Core invariants:
 * - Every screen property read is `known`, `absent` (the app positively
 *   answered "no such thing"), or `unknown` (the read failed, timed out,
 *   or cannot be trusted).
 * - Policy checks pass ONLY on positive evidence. There is intentionally NO
 *   boolean-flattening helper whose negation could turn `unknown` into `false`.
 * - Every `ScreenLook` carries `complete` and a closed `stopReason`; absence
 *   claims ("no unnamed controls", "element gone", diff removals) NEVER pass
 *   on an incomplete or truncated look.
 * - Observation results (`unavailable`, `empty`, `partial`, `hidden_for_privacy`)
 *   remain strictly distinct and are never coerced to `absent` or "gone".
 * - Failed reads are classified once; any unclassified error defaults to
 *   `terminal` and is never retried by guess.
 */

// ---------------------------------------------------------------------------
// 1. Three-state Evidence<T> & positive-only guards
// ---------------------------------------------------------------------------

export interface KnownEvidence<T> {
  readonly state: "known";
  readonly value: T;
}

export interface AbsentEvidence {
  readonly state: "absent";
}

export interface UnknownEvidence {
  readonly state: "unknown";
  readonly reason: string;
}

export type Evidence<T> = KnownEvidence<T> | AbsentEvidence | UnknownEvidence;

export function knownEvidence<T>(value: T): KnownEvidence<T> {
  return { state: "known", value };
}

export function absentEvidence(): AbsentEvidence {
  return { state: "absent" };
}

export function unknownEvidence(reason: string): UnknownEvidence {
  const trimmed = reason.trim();
  return {
    state: "unknown",
    reason: trimmed.length > 0 ? trimmed : "unclassified_unknown",
  };
}

export function evidenceSchema<T>(valueSchema: z.ZodType<T>): z.ZodType<Evidence<T>> {
  return z.union([
    z.looseObject({
      state: z.literal("known"),
      value: valueSchema,
    }),
    z.looseObject({
      state: z.literal("absent"),
    }),
    z.looseObject({
      state: z.literal("unknown"),
      reason: z.string().trim().min(1),
    }),
  ]);
}

export function isKnownEvidence<T>(evidence: Evidence<T>): evidence is KnownEvidence<T> {
  return evidence.state === "known";
}

export function isAbsentEvidence<T>(evidence: Evidence<T>): evidence is AbsentEvidence {
  return evidence.state === "absent";
}

export function isUnknownEvidence<T>(evidence: Evidence<T>): evidence is UnknownEvidence {
  return evidence.state === "unknown";
}

export type RequireKnownResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly state: "absent" | "unknown"; readonly reason: string };

/**
 * Positive-evidence extractor: succeeds ONLY when `evidence.state === "known"`.
 * Never collapses `unknown` or `absent` into a default value.
 */
export function requireKnownEvidence<T>(evidence: Evidence<T>): RequireKnownResult<T> {
  if (evidence.state === "known") {
    return { ok: true, value: evidence.value };
  }
  if (evidence.state === "absent") {
    return { ok: false, state: "absent", reason: "evidence_absent" };
  }
  return { ok: false, state: "unknown", reason: evidence.reason };
}

/**
 * Positive-evidence guard: returns `true` ONLY when evidence is `known(true)`.
 * Never negate `!isKnownTrue(ev)` to test for `false`; call `isKnownFalse(ev)`.
 */
export function isKnownTrue(evidence: Evidence<boolean>): boolean {
  return evidence.state === "known" && evidence.value === true;
}

/**
 * Positive-evidence guard: returns `true` ONLY when evidence is `known(false)`.
 * Fails closed (`false`) on `known(true)`, `absent`, and `unknown`.
 */
export function isKnownFalse(evidence: Evidence<boolean>): boolean {
  return evidence.state === "known" && evidence.value === false;
}

/**
 * Positive-evidence guard for optional attributes where the app can positively
 * answer either `known(false)` or `absent` (attribute not present).
 * Fails closed (`false`) on `known(true)` and `unknown`.
 */
export function isKnownFalseOrAbsent(evidence: Evidence<boolean>): boolean {
  return (
    evidence.state === "absent" ||
    (evidence.state === "known" && evidence.value === false)
  );
}

/**
 * Positive-evidence guard: returns `true` ONLY when `evidence.state === "known"`
 * AND its value does NOT match `disallowed`.
 * Fails closed (`false`) on `absent` and `unknown`.
 */
export function isPositivelyNot<T>(
  evidence: Evidence<T>,
  disallowed: T | ((value: T) => boolean),
): boolean {
  if (evidence.state !== "known") {
    return false;
  }
  if (typeof disallowed === "function") {
    const predicate = disallowed as (value: T) => boolean;
    return !predicate(evidence.value);
  }
  return !Object.is(evidence.value, disallowed);
}

// ---------------------------------------------------------------------------
// 2. Look completeness, stop reasons & four distinct observation statuses
// ---------------------------------------------------------------------------

export const LOOK_STOP_REASONS = [
  "complete",
  "node_limit",
  "depth_limit",
  "timeout",
  "read_error",
] as const;

export type LookStopReason = (typeof LOOK_STOP_REASONS)[number];

export const TRUNCATION_STOP_REASONS = [
  "node_limit",
  "depth_limit",
  "timeout",
  "read_error",
] as const;

export type TruncationStopReason = (typeof TRUNCATION_STOP_REASONS)[number];

export const OBSERVATION_STATUSES = [
  "unavailable",
  "empty",
  "partial",
  "hidden_for_privacy",
] as const;

export type ObservationStatus = (typeof OBSERVATION_STATUSES)[number];

export type ObservationResult =
  | { readonly status: "unavailable"; readonly reason: string }
  | { readonly status: "empty"; readonly reason?: string }
  | { readonly status: "partial"; readonly stopReason: TruncationStopReason; readonly reason?: string }
  | { readonly status: "hidden_for_privacy"; readonly reason: string };

export const lookStopReasonSchema: z.ZodType<LookStopReason> = z.enum(LOOK_STOP_REASONS);
export const truncationStopReasonSchema: z.ZodType<TruncationStopReason> = z.enum(TRUNCATION_STOP_REASONS);
export const observationStatusSchema: z.ZodType<ObservationStatus> = z.enum(OBSERVATION_STATUSES);

export const observationResultSchema: z.ZodType<ObservationResult> = z.union([
  z.looseObject({
    status: z.literal("unavailable"),
    reason: z.string().trim().min(1),
  }),
  z.looseObject({
    status: z.literal("empty"),
    reason: z.string().trim().min(1).optional(),
  }),
  z.looseObject({
    status: z.literal("partial"),
    stopReason: truncationStopReasonSchema,
    reason: z.string().trim().min(1).optional(),
  }),
  z.looseObject({
    status: z.literal("hidden_for_privacy"),
    reason: z.string().trim().min(1),
  }),
]);

/**
 * None of the four observation statuses (`unavailable`, `empty`, `partial`,
 * `hidden_for_privacy`) ever proves a control is absent or gone.
 */
export function observationToUnknownEvidence(observation: ObservationResult): UnknownEvidence {
  switch (observation.status) {
    case "unavailable":
      return unknownEvidence(`observation_unavailable: ${observation.reason}`);
    case "empty":
      return unknownEvidence(
        observation.reason
          ? `observation_empty: ${observation.reason}`
          : "observation_empty: empty observation does not prove absence",
      );
    case "partial":
      return unknownEvidence(
        observation.reason
          ? `observation_partial (${observation.stopReason}): ${observation.reason}`
          : `observation_partial (${observation.stopReason}): look was cut short`,
      );
    case "hidden_for_privacy":
      return unknownEvidence(`observation_hidden_for_privacy: ${observation.reason}`);
  }
}

export interface NodeTruncation {
  readonly stopReason: TruncationStopReason;
  readonly knownChildCount?: number;
}

export const nodeTruncationSchema: z.ZodType<NodeTruncation> = z.looseObject({
  stopReason: truncationStopReasonSchema,
  knownChildCount: z.number().int().nonnegative().optional(),
});

export interface ScreenNode {
  readonly id: string;
  readonly parentId: Evidence<string | null>;
  readonly role: Evidence<string>;
  readonly name: Evidence<string>;
  readonly actionable: Evidence<boolean>;
  readonly approvalMarker: Evidence<boolean>;
  readonly truncated?: NodeTruncation;
}

export const screenNodeSchema: z.ZodType<ScreenNode> = z.looseObject({
  id: z.string().trim().min(1),
  parentId: evidenceSchema(z.string().trim().min(1).nullable()),
  role: evidenceSchema(z.string()),
  name: evidenceSchema(z.string()),
  actionable: evidenceSchema(z.boolean()),
  approvalMarker: evidenceSchema(z.boolean()),
  truncated: nodeTruncationSchema.optional(),
});

export interface ScreenLook {
  readonly lookId: string;
  readonly complete: boolean;
  readonly stopReason: LookStopReason;
  readonly observationStatus?: ObservationStatus;
  readonly nodes: readonly ScreenNode[];
}

export const screenLookSchema: z.ZodType<ScreenLook> = z
  .looseObject({
    lookId: z.string().trim().min(1),
    complete: z.boolean(),
    stopReason: lookStopReasonSchema,
    observationStatus: observationStatusSchema.optional(),
    nodes: z.array(screenNodeSchema),
  })
  .superRefine((look, ctx) => {
    const truncatedIndices: number[] = [];
    const seenIds = new Set<string>();

    for (let i = 0; i < look.nodes.length; i += 1) {
      const node = look.nodes[i];
      if (!node) continue;
      if (seenIds.has(node.id)) {
        ctx.addIssue({
          code: "custom",
          path: ["nodes", i, "id"],
          message: `Duplicate screen node id "${node.id}" in look "${look.lookId}".`,
        });
      }
      seenIds.add(node.id);
      if (node.truncated !== undefined) {
        truncatedIndices.push(i);
      }
    }

    if (look.complete) {
      if (look.stopReason !== "complete") {
        ctx.addIssue({
          code: "custom",
          path: ["stopReason"],
          message: `A complete look must have stopReason "complete", got "${look.stopReason}".`,
        });
      }
      if (truncatedIndices.length > 0) {
        ctx.addIssue({
          code: "custom",
          path: ["complete"],
          message: `A complete look cannot contain truncated nodes (found ${truncatedIndices.length}).`,
        });
      }
      if (
        look.observationStatus === "unavailable" ||
        look.observationStatus === "partial" ||
        look.observationStatus === "hidden_for_privacy"
      ) {
        ctx.addIssue({
          code: "custom",
          path: ["observationStatus"],
          message: `A complete look cannot have observationStatus "${look.observationStatus}".`,
        });
      }
    } else if (look.stopReason === "complete") {
      ctx.addIssue({
        code: "custom",
        path: ["stopReason"],
        message: 'An incomplete look cannot have stopReason "complete".',
      });
    }
  });

export function parseScreenLook(input: unknown): z.ZodSafeParseResult<ScreenLook> {
  return screenLookSchema.safeParse(input);
}

export function isLookTrulyComplete(look: ScreenLook): boolean {
  if (!look.complete || look.stopReason !== "complete") {
    return false;
  }
  if (look.observationStatus !== undefined) {
    return false;
  }
  return look.nodes.every((node) => node.truncated === undefined);
}

// ---------------------------------------------------------------------------
// 3. Read-error classifier (single-pass, unclassified defaults to terminal)
// ---------------------------------------------------------------------------

export const READ_ERROR_CLASSES = [
  "settled_absence",
  "retryable",
  "element_gone",
  "terminal",
] as const;

export type ReadErrorClass = (typeof READ_ERROR_CLASSES)[number];

export interface ClassifiedReadError {
  readonly classification: ReadErrorClass;
  readonly retryable: boolean;
  readonly evidenceState: "absent" | "unknown";
  readonly reason: string;
}

const SETTLED_ABSENCE_CODES = new Set<string>([
  "ATTRIBUTE_ABSENT",
  "PROPERTY_ABSENT",
  "PROPERTY_NOT_PRESENT",
  "NO_SUCH_ATTRIBUTE",
  "SETTLED_ABSENCE",
]);

const ELEMENT_GONE_CODES = new Set<string>([
  "ELEMENT_GONE",
  "STALE_ELEMENT",
  "STALE_NODE",
  "NODE_DETACHED",
  "NODE_NOT_FOUND",
  "CONTEXT_DESTROYED",
  "TARGET_DETACHED",
]);

const RETRYABLE_CODES = new Set<string>([
  "TIMEOUT",
  "ETIMEDOUT",
  "READ_TIMEOUT",
  "BUSY",
  "IPC_BUSY",
  "TRANSIENT_READ_ERROR",
  "LAYOUT_IN_PROGRESS",
  "FRAME_NAVIGATING",
  "RETRYABLE",
]);

const TERMINAL_CODES = new Set<string>([
  "PERMISSION_DENIED",
  "ACCESS_DENIED",
  "DRIVER_DISCONNECTED",
  "SESSION_CLOSED",
  "TARGET_CLOSED",
  "UNSUPPORTED_PLATFORM",
  "PRIVACY_BLOCKED",
  "PROTOCOL_ERROR",
  "TERMINAL",
]);

function extractErrorFields(error: unknown): {
  readonly code: string;
  readonly name: string;
  readonly message: string;
} {
  if (error instanceof Error) {
    const withCode = error as Error & { readonly code?: unknown };
    return {
      code: typeof withCode.code === "string" ? withCode.code.trim() : "",
      name: error.name.trim(),
      message: error.message.trim(),
    };
  }
  if (typeof error === "string") {
    return { code: "", name: "", message: error.trim() };
  }
  if (typeof error === "object" && error !== null) {
    const rec = error as Record<string, unknown>;
    return {
      code: typeof rec["code"] === "string" ? rec["code"].trim() : "",
      name: typeof rec["name"] === "string" ? rec["name"].trim() : "",
      message: typeof rec["message"] === "string" ? rec["message"].trim() : "",
    };
  }
  return { code: "", name: "", message: String(error) };
}

/**
 * Classifies a failed screen/property read once into one of four buckets:
 * `settled_absence`, `retryable`, `element_gone`, or `terminal`.
 *
 * Any unclassified error defaults to `terminal` (`retryable: false`,
 * `evidenceState: "unknown"`) and is never retried by guess.
 */
export function classifyReadError(error: unknown): ClassifiedReadError {
  const { code, name, message } = extractErrorFields(error);
  const normalizedCode = code.toUpperCase();
  const normalizedText = `${name} ${message}`.toLowerCase();
  const label = code || name || message || "unclassified_error";

  if (SETTLED_ABSENCE_CODES.has(normalizedCode)) {
    return {
      classification: "settled_absence",
      retryable: false,
      evidenceState: "absent",
      reason: `settled_absence:${label}`,
    };
  }

  if (
    ELEMENT_GONE_CODES.has(normalizedCode) ||
    normalizedText.includes("stale element") ||
    normalizedText.includes("detached from document") ||
    normalizedText.includes("does not belong to the document") ||
    normalizedText.includes("cannot find context with specified id") ||
    normalizedText.includes("no longer attached")
  ) {
    return {
      classification: "element_gone",
      retryable: false,
      evidenceState: "unknown",
      reason: `element_gone:${label}`,
    };
  }

  if (
    RETRYABLE_CODES.has(normalizedCode) ||
    normalizedText.includes("timed out") ||
    normalizedText.includes("timeout") ||
    normalizedText.includes("temporarily unavailable") ||
    normalizedText.includes("layout in progress")
  ) {
    return {
      classification: "retryable",
      retryable: true,
      evidenceState: "unknown",
      reason: `retryable:${label}`,
    };
  }

  if (
    TERMINAL_CODES.has(normalizedCode) ||
    normalizedText.includes("permission denied") ||
    normalizedText.includes("access denied") ||
    normalizedText.includes("session closed") ||
    normalizedText.includes("target closed")
  ) {
    return {
      classification: "terminal",
      retryable: false,
      evidenceState: "unknown",
      reason: `terminal:${label}`,
    };
  }

  // Unclassified errors are always terminal and never retried by guess.
  return {
    classification: "terminal",
    retryable: false,
    evidenceState: "unknown",
    reason: `terminal_unclassified:${label}`,
  };
}

// ---------------------------------------------------------------------------
// 4. Agent-readable look-completeness notice
// ---------------------------------------------------------------------------

const STOP_REASON_DESCRIPTIONS: Record<LookStopReason, string> = {
  complete: "full tree walked without truncation",
  node_limit: "stopped at maximum node limit",
  depth_limit: "stopped at maximum tree depth",
  timeout: "stopped when observation deadline expired",
  read_error: "stopped after a driver or accessibility read error",
};

const MAX_LISTED_TRUNCATED_NODES = 10;

export function formatLookCompletenessNotice(look: ScreenLook): string {
  const truncatedNodes = look.nodes.filter((node) => node.truncated !== undefined);
  const observationTag =
    look.observationStatus !== undefined
      ? `, observation_status=${look.observationStatus}`
      : "";

  if (isLookTrulyComplete(look)) {
    return (
      `Look "${look.lookId}" is COMPLETE (stop_reason=complete, ` +
      `nodes=${look.nodes.length}, truncated_nodes=0).`
    );
  }

  const parts: string[] = [
    `WARNING: Look "${look.lookId}" was CUT SHORT / INCOMPLETE ` +
      `(stop_reason=${look.stopReason}: ${STOP_REASON_DESCRIPTIONS[look.stopReason]}${observationTag}, ` +
      `nodes=${look.nodes.length}, truncated_nodes=${truncatedNodes.length}). ` +
      `Absence cannot be concluded from this look.`,
  ];

  if (truncatedNodes.length > 0) {
    const listed = truncatedNodes
      .slice(0, MAX_LISTED_TRUNCATED_NODES)
      .map((node) => {
        const trunc = node.truncated;
        if (!trunc) return node.id;
        const countSuffix =
          trunc.knownChildCount !== undefined
            ? `, known_children=${trunc.knownChildCount}`
            : "";
        return `${node.id}(stop_reason=${trunc.stopReason}${countSuffix})`;
      });
    const remainder =
      truncatedNodes.length > MAX_LISTED_TRUNCATED_NODES
        ? ` (+${truncatedNodes.length - MAX_LISTED_TRUNCATED_NODES} more)`
        : "";
    parts.push(`Truncated nodes: ${listed.join(", ")}${remainder}.`);
  }

  return parts.join(" ");
}

// ---------------------------------------------------------------------------
// 5. Safe diff (never claims removals after an incomplete look)
// ---------------------------------------------------------------------------

export interface ScreenLookDiff {
  readonly beforeLookId: string;
  readonly afterLookId: string;
  readonly beforeComplete: boolean;
  readonly afterComplete: boolean;
  readonly additions: Evidence<readonly string[]>;
  readonly removals: Evidence<readonly string[]>;
  readonly observedInAfterOnly: readonly string[];
  readonly observedChangedIds: readonly string[];
  readonly notice: string;
}

function evidenceEqual<T>(a: Evidence<T>, b: Evidence<T>): boolean {
  if (a.state !== b.state) return false;
  if (a.state === "known" && b.state === "known") {
    return Object.is(a.value, b.value);
  }
  if (a.state === "unknown" && b.state === "unknown") {
    return a.reason === b.reason;
  }
  return true;
}

function nodeTruncationEqual(
  a: NodeTruncation | undefined,
  b: NodeTruncation | undefined,
): boolean {
  if (a === undefined && b === undefined) return true;
  if (a === undefined || b === undefined) return false;
  return a.stopReason === b.stopReason && a.knownChildCount === b.knownChildCount;
}

function screenNodesEqual(a: ScreenNode, b: ScreenNode): boolean {
  return (
    evidenceEqual(a.parentId, b.parentId) &&
    evidenceEqual(a.role, b.role) &&
    evidenceEqual(a.name, b.name) &&
    evidenceEqual(a.actionable, b.actionable) &&
    evidenceEqual(a.approvalMarker, b.approvalMarker) &&
    nodeTruncationEqual(a.truncated, b.truncated)
  );
}

/**
 * Diffs two `ScreenLook` captures without ever inventing removals (or complete
 * additions) when either look was incomplete or truncated.
 */
export function diffScreenLooks(before: ScreenLook, after: ScreenLook): ScreenLookDiff {
  const beforeComplete = isLookTrulyComplete(before);
  const afterComplete = isLookTrulyComplete(after);

  const beforeMap = new Map<string, ScreenNode>();
  for (const node of before.nodes) {
    beforeMap.set(node.id, node);
  }
  const afterMap = new Map<string, ScreenNode>();
  for (const node of after.nodes) {
    afterMap.set(node.id, node);
  }

  const observedInAfterOnly: string[] = [];
  const observedChangedIds: string[] = [];
  for (const [id, afterNode] of afterMap) {
    const beforeNode = beforeMap.get(id);
    if (!beforeNode) {
      observedInAfterOnly.push(id);
    } else if (!screenNodesEqual(beforeNode, afterNode)) {
      observedChangedIds.push(id);
    }
  }
  observedInAfterOnly.sort();
  observedChangedIds.sort();

  if (!beforeComplete || !afterComplete) {
    const incompleteParts: string[] = [];
    if (!beforeComplete) {
      incompleteParts.push(`before("${before.lookId}", stop_reason=${before.stopReason})`);
    }
    if (!afterComplete) {
      incompleteParts.push(`after("${after.lookId}", stop_reason=${after.stopReason})`);
    }
    const reason = `incomplete_look_diff: ${incompleteParts.join(" and ")}`;
    return {
      beforeLookId: before.lookId,
      afterLookId: after.lookId,
      beforeComplete,
      afterComplete,
      additions: unknownEvidence(reason),
      removals: unknownEvidence(reason),
      observedInAfterOnly,
      observedChangedIds,
      notice:
        `Diff between "${before.lookId}" and "${after.lookId}" cannot report element removals ` +
        `because ${incompleteParts.join(" and ")} was incomplete.`,
    };
  }

  const removedIds: string[] = [];
  for (const id of beforeMap.keys()) {
    if (!afterMap.has(id)) {
      removedIds.push(id);
    }
  }
  removedIds.sort();

  return {
    beforeLookId: before.lookId,
    afterLookId: after.lookId,
    beforeComplete: true,
    afterComplete: true,
    additions: knownEvidence(observedInAfterOnly),
    removals: knownEvidence(removedIds),
    observedInAfterOnly,
    observedChangedIds,
    notice:
      `Complete diff between "${before.lookId}" and "${after.lookId}": ` +
      `+${observedInAfterOnly.length} added, -${removedIds.length} removed, ` +
      `${observedChangedIds.length} changed.`,
  };
}

// ---------------------------------------------------------------------------
// 6. Three-state approval-marker policy check
// ---------------------------------------------------------------------------

export type ApprovalMarkerDecisionReason =
  | "known_outside_approval_marker"
  | "inside_approval_marker"
  | "evidence_unknown";

export interface ApprovalMarkerPolicyResult {
  readonly allowed: boolean;
  readonly decision: "allow" | "refuse";
  readonly reason: ApprovalMarkerDecisionReason;
  readonly detail: string;
  readonly targetNodeId: string;
  readonly inspectedAncestryIds: readonly string[];
  readonly matchedMarkerNodeId?: string;
  readonly unknownNodeId?: string;
  readonly stopReason?: LookStopReason;
}

/**
 * Fail-closed approval-marker policy check (`data-mutiny-approval`).
 *
 * - Target or any ancestor with `approvalMarker: known(true)` -> REFUSED (`inside_approval_marker`).
 * - Any `unknown` approvalMarker, unreadable/missing parent, ancestry cycle,
 *   truncated ancestor above target, or unreadable/timed-out look -> REFUSED (`evidence_unknown`).
 * - Target and EVERY ancestor up to root have `known(false)` or `absent` on an
 *   untruncated ancestry chain reaching root cleanly -> ALLOWED (`known_outside_approval_marker`).
 */
export function checkApprovalMarkerPolicy(
  look: ScreenLook,
  targetNodeId: string,
): ApprovalMarkerPolicyResult {
  const nodeMap = new Map<string, ScreenNode>();
  for (const node of look.nodes) {
    nodeMap.set(node.id, node);
  }

  const target = nodeMap.get(targetNodeId);
  if (!target) {
    return {
      allowed: false,
      decision: "refuse",
      reason: "evidence_unknown",
      detail:
        `Target node "${targetNodeId}" was not found in look "${look.lookId}"` +
        (look.complete ? "." : ` (stop_reason=${look.stopReason}).`),
      targetNodeId,
      inspectedAncestryIds: [],
      unknownNodeId: targetNodeId,
      ...(look.complete ? {} : { stopReason: look.stopReason }),
    };
  }

  const visited = new Set<string>();
  const inspectedAncestryIds: string[] = [];
  let reachedRoot = false;
  let firstUnknown:
    | {
        readonly nodeId: string;
        readonly detail: string;
        readonly stopReason?: LookStopReason;
      }
    | undefined;

  let current: ScreenNode | undefined = target;
  while (current !== undefined) {
    if (visited.has(current.id)) {
      firstUnknown ??= {
        nodeId: current.id,
        detail: `Cycle detected in ancestry chain at node "${current.id}".`,
      };
      break;
    }
    visited.add(current.id);
    inspectedAncestryIds.push(current.id);

    // Positive match for approval marker takes highest priority.
    if (isKnownTrue(current.approvalMarker)) {
      return {
        allowed: false,
        decision: "refuse",
        reason: "inside_approval_marker",
        detail:
          current.id === targetNodeId
            ? `Target node "${current.id}" carries a positive approval marker.`
            : `Target node "${targetNodeId}" is inside approval-marked ancestor "${current.id}".`,
        targetNodeId,
        inspectedAncestryIds,
        matchedMarkerNodeId: current.id,
      };
    }

    if (isUnknownEvidence(current.approvalMarker)) {
      firstUnknown ??= {
        nodeId: current.id,
        detail: `Approval marker evidence is unknown on node "${current.id}": ${current.approvalMarker.reason}.`,
      };
    } else if (!isKnownFalseOrAbsent(current.approvalMarker)) {
      firstUnknown ??= {
        nodeId: current.id,
        detail: `Approval marker evidence on node "${current.id}" is not positively outside an approval marker.`,
      };
    }

    // If an ancestor above the target was truncated, the tree was cut short above the target.
    if (current.id !== targetNodeId && current.truncated !== undefined) {
      firstUnknown ??= {
        nodeId: current.id,
        detail: `Tree was cut short above target "${targetNodeId}" at ancestor "${current.id}" (stop_reason=${current.truncated.stopReason}).`,
        stopReason: current.truncated.stopReason,
      };
    }

    if (current.parentId.state === "unknown") {
      firstUnknown ??= {
        nodeId: current.id,
        detail: `Parent link is unknown on node "${current.id}": ${current.parentId.reason}.`,
      };
      break;
    }

    if (
      current.parentId.state === "absent" ||
      current.parentId.value === null
    ) {
      reachedRoot = true;
      break;
    }

    const parentId = current.parentId.value;
    const parentNode = nodeMap.get(parentId);
    if (!parentNode) {
      firstUnknown ??= {
        nodeId: current.id,
        detail:
          `Parent node "${parentId}" of "${current.id}" is missing from look "${look.lookId}" ` +
          `(ancestry unreadable or tree cut short above target).`,
        ...(look.complete ? {} : { stopReason: look.stopReason }),
      };
      break;
    }

    current = parentNode;
  }

  if (look.stopReason === "timeout" || look.stopReason === "read_error") {
    firstUnknown ??= {
      nodeId: targetNodeId,
      detail: `Look "${look.lookId}" failed with stop_reason="${look.stopReason}"; approval-marker evidence cannot be trusted.`,
      stopReason: look.stopReason,
    };
  }

  if (
    look.observationStatus === "unavailable" ||
    look.observationStatus === "hidden_for_privacy"
  ) {
    firstUnknown ??= {
      nodeId: targetNodeId,
      detail: `Look "${look.lookId}" observation status is "${look.observationStatus}"; approval-marker evidence cannot be trusted.`,
      stopReason: look.stopReason,
    };
  }

  if (!reachedRoot) {
    firstUnknown ??= {
      nodeId: targetNodeId,
      detail: `Ancestry chain for "${targetNodeId}" did not reach a root node cleanly.`,
      ...(look.complete ? {} : { stopReason: look.stopReason }),
    };
  }

  if (firstUnknown) {
    return {
      allowed: false,
      decision: "refuse",
      reason: "evidence_unknown",
      detail: firstUnknown.detail,
      targetNodeId,
      inspectedAncestryIds,
      unknownNodeId: firstUnknown.nodeId,
      ...(firstUnknown.stopReason !== undefined
        ? { stopReason: firstUnknown.stopReason }
        : {}),
    };
  }

  return {
    allowed: true,
    decision: "allow",
    reason: "known_outside_approval_marker",
    detail: `Target "${targetNodeId}" and every ancestor up to the root are positively outside approval markers.`,
    targetNodeId,
    inspectedAncestryIds,
  };
}

// ---------------------------------------------------------------------------
// 7. Fail-closed absence checks (#3447 unnamed controls & element-gone check)
// ---------------------------------------------------------------------------

export interface UnnamedControlFinding {
  readonly nodeId: string;
  readonly role: Evidence<string>;
  readonly nameState: "absent" | "empty_string";
  readonly detail: string;
}

export type UnnamedControlsCheckResult =
  | {
      readonly outcome: "pass";
      readonly checkedNodeCount: number;
      readonly actionableNodeCount: number;
      readonly notice: string;
    }
  | {
      readonly outcome: "fail";
      readonly findings: readonly UnnamedControlFinding[];
      readonly incompleteCaveat: boolean;
      readonly stopReason?: LookStopReason;
      readonly notice: string;
    }
  | {
      readonly outcome: "unknown";
      readonly stopReason: LookStopReason;
      readonly reason:
        | "look_incomplete"
        | "evidence_unknown"
        | "observation_cannot_prove_absence";
      readonly detail: string;
      readonly unknownNodeIds?: readonly string[];
      readonly observationStatus?: ObservationStatus;
      readonly notice: string;
    };

/**
 * Fail-closed #3447 accessible-name absence check:
 * - If any actionable control is positively observed with an absent or blank
 *   name -> `outcome: "fail"` (with `incompleteCaveat: true` if look was cut).
 * - If the look is incomplete, has truncated nodes, has a non-complete
 *   observation status, or has any node with unknown actionability/name ->
 *   `outcome: "unknown"` (NEVER `"pass"`).
 * - Only on a complete look where every observed actionable control has a
 *   known non-empty accessible name -> `outcome: "pass"`.
 */
export function checkNoUnnamedActionableControls(
  look: ScreenLook,
): UnnamedControlsCheckResult {
  const notice = formatLookCompletenessNotice(look);
  const findings: UnnamedControlFinding[] = [];
  const unknownNodeIds: string[] = [];
  let actionableNodeCount = 0;

  for (const node of look.nodes) {
    if (isUnknownEvidence(node.actionable)) {
      unknownNodeIds.push(node.id);
      continue;
    }
    if (!isKnownTrue(node.actionable)) {
      continue;
    }

    actionableNodeCount += 1;
    if (isUnknownEvidence(node.name)) {
      unknownNodeIds.push(node.id);
      continue;
    }
    if (isAbsentEvidence(node.name)) {
      findings.push({
        nodeId: node.id,
        role: node.role,
        nameState: "absent",
        detail: `Actionable control "${node.id}" has no accessible name (absent).`,
      });
      continue;
    }
    if (node.name.value.trim().length === 0) {
      findings.push({
        nodeId: node.id,
        role: node.role,
        nameState: "empty_string",
        detail: `Actionable control "${node.id}" has a blank accessible name.`,
      });
    }
  }

  const lookComplete = isLookTrulyComplete(look);

  if (findings.length > 0) {
    const incompleteCaveat = !lookComplete || unknownNodeIds.length > 0;
    return {
      outcome: "fail",
      findings,
      incompleteCaveat,
      ...(lookComplete ? {} : { stopReason: look.stopReason }),
      notice,
    };
  }

  if (!look.complete || look.stopReason !== "complete" || look.nodes.some((n) => n.truncated !== undefined)) {
    return {
      outcome: "unknown",
      stopReason: look.stopReason,
      reason: "look_incomplete",
      detail: `Cannot claim zero unnamed actionable controls because look "${look.lookId}" was cut short (stop_reason=${look.stopReason}).`,
      notice,
    };
  }

  if (look.observationStatus !== undefined) {
    return {
      outcome: "unknown",
      stopReason: look.stopReason,
      reason: "observation_cannot_prove_absence",
      observationStatus: look.observationStatus,
      detail: `Cannot claim zero unnamed actionable controls from observation status "${look.observationStatus}".`,
      notice,
    };
  }

  if (unknownNodeIds.length > 0) {
    return {
      outcome: "unknown",
      stopReason: look.stopReason,
      reason: "evidence_unknown",
      unknownNodeIds,
      detail: `Cannot claim zero unnamed actionable controls because ${unknownNodeIds.length} node(s) had unknown actionability or name evidence.`,
      notice,
    };
  }

  return {
    outcome: "pass",
    checkedNodeCount: look.nodes.length,
    actionableNodeCount,
    notice,
  };
}

export type ElementGoneCheckResult =
  | {
      readonly outcome: "gone";
      readonly checkedNodeCount: number;
      readonly notice: string;
    }
  | {
      readonly outcome: "still_present";
      readonly matchedNodeIds: readonly string[];
      readonly incompleteCaveat: boolean;
      readonly notice: string;
    }
  | {
      readonly outcome: "unknown";
      readonly stopReason: LookStopReason;
      readonly reason:
        | "look_incomplete"
        | "evidence_unknown"
        | "observation_cannot_prove_gone";
      readonly detail: string;
      readonly observationStatus?: ObservationStatus;
      readonly unknownNodeIds?: readonly string[];
      readonly notice: string;
    };

/**
 * Fail-closed "element is gone" / "dialog closed" / "banner dismissed" check.
 *
 * - If any node positively matches `target` -> `outcome: "still_present"`.
 * - If `observation` is supplied (any of `unavailable`, `empty`, `partial`,
 *   `hidden_for_privacy`) or `look.observationStatus` is set -> `outcome: "unknown"`
 *   (none of the four observation results is ever read as "the control is gone").
 * - If the look is incomplete or has any truncated node -> `outcome: "unknown"`.
 * - If the predicate returned `unknown` on any node -> `outcome: "unknown"`.
 * - Only on a complete look with zero matches and zero unknowns -> `outcome: "gone"`.
 */
export function checkElementGone(
  look: ScreenLook,
  target: string | ((node: ScreenNode) => Evidence<boolean>),
  observation?: ObservationResult,
): ElementGoneCheckResult {
  const notice = formatLookCompletenessNotice(look);
  const matchedNodeIds: string[] = [];
  const unknownNodeIds: string[] = [];

  for (const node of look.nodes) {
    const match: Evidence<boolean> =
      typeof target === "string"
        ? knownEvidence(node.id === target)
        : target(node);
    if (isKnownTrue(match)) {
      matchedNodeIds.push(node.id);
    } else if (isUnknownEvidence(match)) {
      unknownNodeIds.push(node.id);
    }
  }

  const lookComplete = isLookTrulyComplete(look);

  if (matchedNodeIds.length > 0) {
    return {
      outcome: "still_present",
      matchedNodeIds,
      incompleteCaveat: !lookComplete || observation !== undefined,
      notice,
    };
  }

  if (observation !== undefined) {
    const ev = observationToUnknownEvidence(observation);
    return {
      outcome: "unknown",
      stopReason: look.stopReason,
      reason: "observation_cannot_prove_gone",
      observationStatus: observation.status,
      detail: `Observation "${observation.status}" cannot prove the element is gone (${ev.reason}).`,
      notice,
    };
  }

  if (look.observationStatus !== undefined) {
    return {
      outcome: "unknown",
      stopReason: look.stopReason,
      reason: "observation_cannot_prove_gone",
      observationStatus: look.observationStatus,
      detail: `Look observation status "${look.observationStatus}" cannot prove the element is gone.`,
      notice,
    };
  }

  if (!look.complete || look.stopReason !== "complete" || look.nodes.some((n) => n.truncated !== undefined)) {
    return {
      outcome: "unknown",
      stopReason: look.stopReason,
      reason: "look_incomplete",
      detail: `Cannot claim element is gone because look "${look.lookId}" was cut short (stop_reason=${look.stopReason}).`,
      notice,
    };
  }

  if (unknownNodeIds.length > 0) {
    return {
      outcome: "unknown",
      stopReason: look.stopReason,
      reason: "evidence_unknown",
      unknownNodeIds,
      detail: `Cannot claim element is gone because matching evidence was unknown on ${unknownNodeIds.length} node(s).`,
      notice,
    };
  }

  return {
    outcome: "gone",
    checkedNodeCount: look.nodes.length,
    notice,
  };
}
