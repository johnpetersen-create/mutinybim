// SPDX-License-Identifier: Apache-2.0
//
// First slice of permitzip/mutinybim#3499:
// Computer-use click hit-stack approval checks and human reachability checks.
//
// Pure Zod-validated evaluators plus read-only DOM probes (never click or mutate):
// 1. `approvalUnderPoint` / `evaluateHitStackApproval`:
//    Walks EVERY element in the hit stack at `(x, y)` plus its ancestor chain,
//    open shadow roots, and iframe hosts. Refuses fail-closed if ANY element
//    carries an approval marker (`"approval"`), has `"unknown"` marker evidence,
//    has incomplete/truncated/missing hit-stack evidence, or is a stale look /
//    moved target.
// 2. `reachable` / `checkElementReachability`:
//    Verifies a person could actually reach the target before any element or
//    pixel action: refuses controls behind open modals (including approval
//    dialogs and discard prompts), hidden / zero-area / collapsed / inactive-tab
//    controls, disabled / `aria-disabled="true"` / `inert` controls, offscreen /
//    scroll-clipped controls (except scrolls), occluded controls, and missing
//    evidence.
// 3. `evaluateClickReachability`:
//    Unified fail-closed gate combining hit-stack approval and reachability.
// 4. `collectHitStackProbe` & `collectElementReachabilityProbe`:
//    Read-only live DOM probes usable in JSDOM and real browser isolated worlds.
//
// Designed to move directly into `packages/bim-computer-use` once that package lands.

import { z } from "zod";
import type { Evidence } from "./fail-closed-evidence";

// ---------------------------------------------------------------------------
// 1. Canonical marker constants & three-state approval classification
// ---------------------------------------------------------------------------

/** Canonical HTML attribute marking approval cards, Apply buttons, and branch approval dialogs. */
export const DATA_MUTINY_APPROVAL_ATTR = "data-mutiny-approval" as const;

/** Default approval marker attributes checked by the DOM probe. */
export const DEFAULT_APPROVAL_MARKER_ATTRS = [
  DATA_MUTINY_APPROVAL_ATTR,
  "data-bim-approval",
] as const;

/** Host extensions add markers. Built-in approval labels always apply. */
export function approvalMarkerNames(extra?: readonly string[]): readonly string[] {
  return [...new Set([...DEFAULT_APPROVAL_MARKER_ATTRS, ...(extra ?? [])])];
}

/**
 * Three-state approval marker policy (fail-closed):
 * - `"approval"` -> positively carries an approval marker -> REFUSE.
 * - `"unknown"` -> could not be verified -> REFUSE fail-closed.
 * - `"non_approval"` -> positively verified NOT to carry an approval marker -> clear.
 */
export const APPROVAL_MARKER_STATES = [
  "approval",
  "non_approval",
  "unknown",
] as const;

export type ApprovalMarkerState = (typeof APPROVAL_MARKER_STATES)[number];

/** Converts three-state `Evidence<boolean>` from `fail-closed-evidence.ts` to `ApprovalMarkerState`. */
export function evidenceToApprovalMarkerState(
  evidence: Evidence<boolean>,
): ApprovalMarkerState {
  if (evidence.state === "known") {
    return evidence.value ? "approval" : "non_approval";
  }
  if (evidence.state === "absent") {
    return "non_approval";
  }
  return "unknown";
}

const FALSY_MARKER_VALUES = new Set<string>(["false", "0", "no", "off", "none"]);

function isTruthyMarkerAttributeValue(raw: string | null): boolean {
  if (raw === null) return false;
  const normalized = raw.trim().toLowerCase();
  if (normalized.length === 0) return true; // boolean attribute presence, e.g. `data-mutiny-approval`
  return !FALSY_MARKER_VALUES.has(normalized);
}

// ---------------------------------------------------------------------------
// 2. Geometry & shared schemas (`z.looseObject` for forward compatibility)
// ---------------------------------------------------------------------------

const finiteNumber = z
  .number()
  .refine((v) => Number.isFinite(v), "must be a finite number");

const nonNegativeFiniteNumber = finiteNumber.refine(
  (v) => v >= 0,
  "must be >= 0",
);

const positiveFiniteNumber = finiteNumber.refine(
  (v) => v > 0,
  "must be > 0",
);

export interface Point2D {
  readonly x: number;
  readonly y: number;
}

export interface RectBox {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface ViewportRect {
  readonly x?: number | undefined;
  readonly y?: number | undefined;
  readonly width: number;
  readonly height: number;
}

export const point2DSchema: z.ZodType<Point2D> = z.looseObject({
  x: finiteNumber,
  y: finiteNumber,
});

export const rectBoxSchema: z.ZodType<RectBox> = z.looseObject({
  x: finiteNumber,
  y: finiteNumber,
  width: nonNegativeFiniteNumber,
  height: nonNegativeFiniteNumber,
});

export const viewportRectSchema: z.ZodType<ViewportRect> = z.looseObject({
  x: finiteNumber.optional(),
  y: finiteNumber.optional(),
  width: positiveFiniteNumber,
  height: positiveFiniteNumber,
});

export const approvalMarkerStateSchema: z.ZodType<ApprovalMarkerState> = z.enum(
  APPROVAL_MARKER_STATES,
);

/** Returns true when `point` lies inside `rect` expanded by `marginPx` (>= 0). */
export function rectContainsPoint(
  rect: RectBox,
  point: Point2D,
  marginPx = 0,
): boolean {
  const margin = Number.isFinite(marginPx) && marginPx > 0 ? marginPx : 0;
  if (rect.width <= 0 && rect.height <= 0 && margin <= 0) {
    return false;
  }
  return (
    point.x >= rect.x - margin &&
    point.x <= rect.x + rect.width + margin &&
    point.y >= rect.y - margin &&
    point.y <= rect.y + rect.height + margin
  );
}

/** Computes the intersection of two rectangles, or `null` when disjoint/zero-area. */
export function intersectRects(a: RectBox, b: RectBox): RectBox | null {
  const left = Math.max(a.x, b.x);
  const top = Math.max(a.y, b.y);
  const right = Math.min(a.x + a.width, b.x + b.width);
  const bottom = Math.min(a.y + a.height, b.y + b.height);
  const width = right - left;
  const height = bottom - top;
  if (width <= 0 || height <= 0) {
    return null;
  }
  return { x: left, y: top, width, height };
}

// ---------------------------------------------------------------------------
// 3. Hit-stack approval schemas & types
// ---------------------------------------------------------------------------

export const HIT_STACK_RELATIONS = [
  "self",
  "ancestor",
  "shadow_host",
  "iframe_host",
  "shadow_descendant",
  "nearby_margin",
] as const;

export type HitStackRelation = (typeof HIT_STACK_RELATIONS)[number];

export const CHAIN_NODE_RELATIONS = [
  "self",
  "ancestor",
  "shadow_host",
  "iframe_host",
] as const;

export type ChainNodeRelation = (typeof CHAIN_NODE_RELATIONS)[number];

export interface HitStackChainNode {
  readonly id: string;
  readonly tagName?: string | undefined;
  readonly role?: string | undefined;
  readonly label?: string | undefined;
  readonly testId?: string | undefined;
  readonly approvalMarker: ApprovalMarkerState;
  readonly approvalMarkerAttribute?: string | undefined;
  readonly approvalMarkerValue?: string | undefined;
  readonly approvalMarkerReason?: string | undefined;
  readonly relation?: ChainNodeRelation | undefined;
  readonly shadowRootMode?: "open" | "closed" | "none" | undefined;
  readonly rect?: RectBox | undefined;
}

export interface HitStackEntry {
  readonly id: string;
  readonly tagName?: string | undefined;
  readonly role?: string | undefined;
  readonly label?: string | undefined;
  readonly testId?: string | undefined;
  readonly approvalMarker: ApprovalMarkerState;
  readonly approvalMarkerAttribute?: string | undefined;
  readonly approvalMarkerValue?: string | undefined;
  readonly approvalMarkerReason?: string | undefined;
  readonly rect?: RectBox | undefined;
  /** Ordered from immediate parent upward (including shadow hosts and iframe hosts). */
  readonly ancestors?: readonly HitStackChainNode[] | undefined;
  /** Must not be `false`; `false` indicates ancestry walk was truncated or errored -> fail closed. */
  readonly ancestryComplete?: boolean | undefined;
  /** Open shadow-root elements also hit at `(x, y)` inside this element, topmost first. */
  readonly shadowHits?: readonly HitStackEntry[] | undefined;
  readonly pointerEvents?: string | undefined;
  readonly opacity?: number | undefined;
  readonly occludes?: boolean | undefined;
}

export interface HitStackSnapshot {
  readonly point: Point2D;
  readonly captureId?: string | undefined;
  /** Elements containing `point`, ordered topmost (index 0) to bottommost. */
  readonly stack: readonly HitStackEntry[];
  /** Must be `true` to allow; `false` refuses fail-closed (`missing_hit_stack`). */
  readonly complete: boolean;
  readonly truncationReason?: string | undefined;
  readonly readError?: string | undefined;
  /** Optional target element ID expected from the fresh look (detects moved target). */
  readonly expectedTargetId?: string | undefined;
  /** Optional capture ID expected from the fresh look (detects stale look). */
  readonly expectedCaptureId?: string | undefined;
  /** Optional approval-marked elements near the point for margin-expanded checks. */
  readonly nearbyApprovalElements?: readonly HitStackChainNode[] | undefined;
  /** Optional safety margin in pixels around approval elements (>= 0). */
  readonly safetyMarginPx?: number | undefined;
}

export const hitStackChainNodeSchema: z.ZodType<HitStackChainNode> = z.looseObject({
  id: z.string().trim().min(1),
  tagName: z.string().optional(),
  role: z.string().optional(),
  label: z.string().optional(),
  testId: z.string().optional(),
  approvalMarker: approvalMarkerStateSchema,
  approvalMarkerAttribute: z.string().optional(),
  approvalMarkerValue: z.string().optional(),
  approvalMarkerReason: z.string().optional(),
  relation: z.enum(CHAIN_NODE_RELATIONS).optional(),
  shadowRootMode: z.enum(["open", "closed", "none"]).optional(),
  rect: rectBoxSchema.optional(),
});

export const hitStackEntrySchema: z.ZodType<HitStackEntry> = z.lazy(() =>
  z.looseObject({
    id: z.string().trim().min(1),
    tagName: z.string().optional(),
    role: z.string().optional(),
    label: z.string().optional(),
    testId: z.string().optional(),
    approvalMarker: approvalMarkerStateSchema,
    approvalMarkerAttribute: z.string().optional(),
    approvalMarkerValue: z.string().optional(),
    approvalMarkerReason: z.string().optional(),
    rect: rectBoxSchema.optional(),
    ancestors: z.array(hitStackChainNodeSchema).optional(),
    ancestryComplete: z.boolean().optional(),
    shadowHits: z.array(hitStackEntrySchema).optional(),
    pointerEvents: z.string().optional(),
    opacity: finiteNumber.optional(),
    occludes: z.boolean().optional(),
  }),
);

export const hitStackSnapshotSchema: z.ZodType<HitStackSnapshot> = z.looseObject({
  point: point2DSchema,
  captureId: z.string().trim().min(1).optional(),
  stack: z.array(hitStackEntrySchema),
  complete: z.boolean(),
  truncationReason: z.string().trim().min(1).optional(),
  readError: z.string().trim().min(1).optional(),
  expectedTargetId: z.string().trim().min(1).optional(),
  expectedCaptureId: z.string().trim().min(1).optional(),
  nearbyApprovalElements: z.array(hitStackChainNodeSchema).optional(),
  safetyMarginPx: nonNegativeFiniteNumber.optional(),
});

export const HIT_STACK_DECISION_CODES = [
  "allowed",
  "approval_under_point",
  "approval_marker_unknown",
  "missing_hit_stack",
  "stale_look",
  "target_moved",
] as const;

export type HitStackDecisionCode = (typeof HIT_STACK_DECISION_CODES)[number];

export type HitStackPolicyReason =
  | "allowed"
  | "approval_control"
  | "evidence_unknown"
  | "stale_target";

export interface HitStackApprovalMatch {
  /** Zero-based index in the top-level hit stack (`0` = topmost, `> 0` = covered by another element). */
  readonly stackIndex: number;
  readonly hitElementId: string;
  readonly matchedNodeId: string;
  readonly relation: HitStackRelation;
  readonly ancestorDepth: number;
  readonly tagName?: string | undefined;
  readonly role?: string | undefined;
  readonly label?: string | undefined;
  readonly testId?: string | undefined;
  readonly attribute?: string | undefined;
  readonly value?: string | undefined;
  /** Topmost element ID when `stackIndex > 0` (e.g. fading toast, transparent overlay, tooltip). */
  readonly coveredByTopElementId?: string | undefined;
}

export interface HitStackApprovalResult {
  readonly allowed: boolean;
  readonly decision: "allow" | "refuse";
  readonly code: HitStackDecisionCode;
  /** Coarse policy reason aligning with `policy-replay.ts` and issue #3499. */
  readonly policyReason: HitStackPolicyReason;
  readonly detail: string;
  readonly inspectedCount: number;
  readonly matched?: HitStackApprovalMatch | undefined;
  readonly unknownNodeId?: string | undefined;
}

interface InternalScanState {
  inspectedCount: number;
  approvalMatch?: HitStackApprovalMatch;
  unknown?: {
    readonly nodeId: string;
    readonly detail: string;
  };
}

function scanHitStackEntry(
  entry: HitStackEntry,
  stackIndex: number,
  topElementId: string | undefined,
  state: InternalScanState,
  insideShadow: boolean,
): void {
  state.inspectedCount += 1;

  if (entry.approvalMarker === "approval" && state.approvalMatch === undefined) {
    state.approvalMatch = {
      stackIndex,
      hitElementId: entry.id,
      matchedNodeId: entry.id,
      relation: insideShadow ? "shadow_descendant" : "self",
      ancestorDepth: 0,
      tagName: entry.tagName,
      role: entry.role,
      label: entry.label,
      testId: entry.testId,
      attribute: entry.approvalMarkerAttribute,
      value: entry.approvalMarkerValue,
      ...(stackIndex > 0 && topElementId !== undefined
        ? { coveredByTopElementId: topElementId }
        : {}),
    };
  } else if (entry.approvalMarker === "unknown" && state.unknown === undefined) {
    state.unknown = {
      nodeId: entry.id,
      detail:
        `Approval marker state is unknown on hit-stack element "${entry.id}" at index ${stackIndex}` +
        (entry.approvalMarkerReason ? `: ${entry.approvalMarkerReason}` : "."),
    };
  }

  // Walk every ancestor (including shadow hosts and iframe hosts).
  if (entry.ancestors !== undefined) {
    for (let aIdx = 0; aIdx < entry.ancestors.length; aIdx += 1) {
      const anc = entry.ancestors[aIdx];
      if (!anc) continue;
      state.inspectedCount += 1;

      if (anc.approvalMarker === "approval" && state.approvalMatch === undefined) {
        const relation: HitStackRelation =
          anc.relation === "shadow_host"
            ? "shadow_host"
            : anc.relation === "iframe_host"
              ? "iframe_host"
              : "ancestor";
        state.approvalMatch = {
          stackIndex,
          hitElementId: entry.id,
          matchedNodeId: anc.id,
          relation,
          ancestorDepth: aIdx + 1,
          tagName: anc.tagName,
          role: anc.role,
          label: anc.label,
          testId: anc.testId,
          attribute: anc.approvalMarkerAttribute,
          value: anc.approvalMarkerValue,
          ...(stackIndex > 0 && topElementId !== undefined
            ? { coveredByTopElementId: topElementId }
            : {}),
        };
      } else if (anc.approvalMarker === "unknown" && state.unknown === undefined) {
        state.unknown = {
          nodeId: anc.id,
          detail:
            `Approval marker state is unknown on ancestor "${anc.id}" (depth ${aIdx + 1}) of "${entry.id}"` +
            (anc.approvalMarkerReason ? `: ${anc.approvalMarkerReason}` : "."),
        };
      }
    }
  }

  if (entry.ancestryComplete === false && state.unknown === undefined) {
    state.unknown = {
      nodeId: entry.id,
      detail: `Ancestry chain for hit-stack element "${entry.id}" did not reach document root cleanly.`,
    };
  }

  // Recursively inspect open shadow-root hit elements at the same point.
  if (entry.shadowHits !== undefined) {
    for (const shadowHit of entry.shadowHits) {
      scanHitStackEntry(shadowHit, stackIndex, topElementId, state, true);
    }
  }
}

function topEntryMatchesExpectedTarget(
  topEntry: HitStackEntry,
  expectedTargetId: string,
): boolean {
  if (topEntry.id === expectedTargetId) {
    return true;
  }
  if (topEntry.ancestors !== undefined) {
    for (const anc of topEntry.ancestors) {
      if (anc.id === expectedTargetId) {
        return true;
      }
    }
  }
  if (topEntry.shadowHits !== undefined) {
    for (const shadowHit of topEntry.shadowHits) {
      if (topEntryMatchesExpectedTarget(shadowHit, expectedTargetId)) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Pure fail-closed evaluator for pixel clicks (`approvalUnderPoint`).
 *
 * Validates `input` once at the boundary via `hitStackSnapshotSchema`.
 * Walks EVERY element in the hit stack at `(x, y)` (topmost to bottommost),
 * its full ancestor chain (including shadow hosts & iframe hosts), and any open
 * shadow-root hits at the same point.
 *
 * Refusal priority (highest safety first):
 * 1. Positive `"approval"` marker anywhere in the stack, ancestry, shadow hits,
 *    or configured `safetyMarginPx` -> `approval_under_point` (`policyReason: "approval_control"`).
 * 2. Invalid/missing/truncated/errored/empty hit stack -> `missing_hit_stack` (`policyReason: "evidence_unknown"`).
 * 3. Any `"unknown"` approval marker or incomplete ancestry -> `approval_marker_unknown` (`policyReason: "evidence_unknown"`).
 * 4. Stale `captureId` mismatch -> `stale_look` (`policyReason: "stale_target"`).
 * 5. `expectedTargetId` no longer hit at the point -> `target_moved` (`policyReason: "stale_target"`).
 * 6. Otherwise -> `allowed`.
 */
export function approvalUnderPoint(input: unknown): HitStackApprovalResult {
  const parsed = hitStackSnapshotSchema.safeParse(input);
  if (!parsed.success) {
    const issueSummary = parsed.error.issues
      .slice(0, 3)
      .map((i) => `${i.path.join(".") || "root"}: ${i.message}`)
      .join("; ");
    return {
      allowed: false,
      decision: "refuse",
      code: "missing_hit_stack",
      policyReason: "evidence_unknown",
      detail: `Missing or invalid hit-stack evidence (${issueSummary || "schema validation failed"}).`,
      inspectedCount: 0,
    };
  }

  const snapshot = parsed.data;
  const topElementId = snapshot.stack[0]?.id;
  const state: InternalScanState = { inspectedCount: 0 };

  for (let i = 0; i < snapshot.stack.length; i += 1) {
    const entry = snapshot.stack[i];
    if (!entry) continue;
    scanHitStackEntry(entry, i, topElementId, state, false);
  }

  // Optional proximity margin check around nearby approval controls.
  const marginPx = snapshot.safetyMarginPx ?? 0;
  if (
    state.approvalMatch === undefined &&
    marginPx > 0 &&
    snapshot.nearbyApprovalElements !== undefined
  ) {
    for (const nearby of snapshot.nearbyApprovalElements) {
      state.inspectedCount += 1;
      if (
        nearby.approvalMarker === "approval" &&
        nearby.rect !== undefined &&
        rectContainsPoint(nearby.rect, snapshot.point, marginPx)
      ) {
        state.approvalMatch = {
          stackIndex: -1,
          hitElementId: nearby.id,
          matchedNodeId: nearby.id,
          relation: "nearby_margin",
          ancestorDepth: 0,
          tagName: nearby.tagName,
          role: nearby.role,
          label: nearby.label,
          testId: nearby.testId,
          attribute: nearby.approvalMarkerAttribute,
          value: nearby.approvalMarkerValue,
          ...(topElementId !== undefined ? { coveredByTopElementId: topElementId } : {}),
        };
        break;
      }
      if (nearby.approvalMarker === "unknown" && state.unknown === undefined) {
        state.unknown = {
          nodeId: nearby.id,
          detail: `Approval marker state is unknown on nearby element "${nearby.id}".`,
        };
      }
    }
  }

  // 1. Positive approval marker match ALWAYS wins (even if the stack was also truncated).
  if (state.approvalMatch !== undefined) {
    const m = state.approvalMatch;
    let detail: string;
    if (m.relation === "nearby_margin") {
      detail =
        `Refused pixel click at (${snapshot.point.x}, ${snapshot.point.y}): ` +
        `within ${marginPx}px safety margin of approval control "${m.matchedNodeId}".`;
    } else if (m.stackIndex > 0 && m.coveredByTopElementId !== undefined) {
      detail =
        `Refused pixel click at (${snapshot.point.x}, ${snapshot.point.y}): ` +
        `approval control "${m.matchedNodeId}" (${m.relation}, stack index ${m.stackIndex}) ` +
        `is underneath topmost element "${m.coveredByTopElementId}".`;
    } else if (
      snapshot.expectedTargetId !== undefined &&
      snapshot.expectedTargetId !== m.matchedNodeId &&
      snapshot.expectedTargetId !== m.hitElementId
    ) {
      detail =
        `Refused pixel click at (${snapshot.point.x}, ${snapshot.point.y}): ` +
        `approval control "${m.matchedNodeId}" (${m.relation}) now sits over expected target "${snapshot.expectedTargetId}".`;
    } else if (m.relation === "self") {
      detail =
        `Refused pixel click at (${snapshot.point.x}, ${snapshot.point.y}): ` +
        `hit element "${m.matchedNodeId}" carries an approval marker.`;
    } else {
      detail =
        `Refused pixel click at (${snapshot.point.x}, ${snapshot.point.y}): ` +
        `hit element "${m.hitElementId}" matched approval marker on "${m.matchedNodeId}" ` +
        `(${m.relation}, depth ${m.ancestorDepth}).`;
    }

    return {
      allowed: false,
      decision: "refuse",
      code: "approval_under_point",
      policyReason: "approval_control",
      detail,
      inspectedCount: state.inspectedCount,
      matched: m,
    };
  }

  // 2. Missing, errored, incomplete, or empty hit-stack fails closed.
  if (
    snapshot.readError !== undefined ||
    !snapshot.complete ||
    snapshot.truncationReason !== undefined ||
    snapshot.stack.length === 0
  ) {
    const reasons: string[] = [];
    if (snapshot.readError !== undefined) {
      reasons.push(`read_error=${snapshot.readError}`);
    }
    if (!snapshot.complete) {
      reasons.push("complete=false");
    }
    if (snapshot.truncationReason !== undefined) {
      reasons.push(`truncated=${snapshot.truncationReason}`);
    }
    if (snapshot.stack.length === 0) {
      reasons.push("empty_hit_stack");
    }
    return {
      allowed: false,
      decision: "refuse",
      code: "missing_hit_stack",
      policyReason: "evidence_unknown",
      detail:
        `Refused pixel click at (${snapshot.point.x}, ${snapshot.point.y}): ` +
        `hit-stack evidence is missing or incomplete (${reasons.join(", ")}).`,
      inspectedCount: state.inspectedCount,
    };
  }

  // 3. Any unknown approval marker or incomplete ancestry chain fails closed.
  if (state.unknown !== undefined) {
    return {
      allowed: false,
      decision: "refuse",
      code: "approval_marker_unknown",
      policyReason: "evidence_unknown",
      detail: `Refused pixel click at (${snapshot.point.x}, ${snapshot.point.y}): ${state.unknown.detail}`,
      inspectedCount: state.inspectedCount,
      unknownNodeId: state.unknown.nodeId,
    };
  }

  // 4. Stale look capture check.
  if (
    snapshot.expectedCaptureId !== undefined &&
    snapshot.captureId !== snapshot.expectedCaptureId
  ) {
    return {
      allowed: false,
      decision: "refuse",
      code: "stale_look",
      policyReason: "stale_target",
      detail:
        `Refused pixel click at (${snapshot.point.x}, ${snapshot.point.y}): ` +
        `live capture "${snapshot.captureId ?? "<none>"}" does not match expected look capture "${snapshot.expectedCaptureId}".`,
      inspectedCount: state.inspectedCount,
    };
  }

  // 5. Moved / displaced expected target check.
  const topEntry = snapshot.stack[0];
  if (
    snapshot.expectedTargetId !== undefined &&
    topEntry !== undefined &&
    !topEntryMatchesExpectedTarget(topEntry, snapshot.expectedTargetId)
  ) {
    return {
      allowed: false,
      decision: "refuse",
      code: "target_moved",
      policyReason: "stale_target",
      detail:
        `Refused pixel click at (${snapshot.point.x}, ${snapshot.point.y}): ` +
        `expected target "${snapshot.expectedTargetId}" is no longer the topmost hit target (topmost is "${topEntry.id}").`,
      inspectedCount: state.inspectedCount,
    };
  }

  return {
    allowed: true,
    decision: "allow",
    code: "allowed",
    policyReason: "allowed",
    detail:
      `Hit stack clear at (${snapshot.point.x}, ${snapshot.point.y}): ` +
      `inspected ${state.inspectedCount} node(s) across ${snapshot.stack.length} stack layer(s), all positively non-approval.`,
    inspectedCount: state.inspectedCount,
  };
}

/** Alias for `approvalUnderPoint` for explicit call sites. */
export const evaluateHitStackApproval = approvalUnderPoint;

// ---------------------------------------------------------------------------
// 4. Human reachability schemas & pure evaluator (`reachable`)
// ---------------------------------------------------------------------------

export const MODAL_LAYER_KINDS = [
  "aria_modal",
  "html_dialog_modal",
  "bim_dialog_layer",
  "inert_backdrop",
] as const;

export type ModalLayerKind = (typeof MODAL_LAYER_KINDS)[number];

export interface ModalLayer {
  readonly id: string;
  readonly kind: ModalLayerKind;
  readonly open: boolean;
  readonly isApprovalModal?: boolean | undefined;
  readonly label?: string | undefined;
  readonly zIndex?: number | undefined;
}

export const modalLayerSchema: z.ZodType<ModalLayer> = z.looseObject({
  id: z.string().trim().min(1),
  kind: z.enum(MODAL_LAYER_KINDS),
  open: z.boolean(),
  isApprovalModal: z.boolean().optional(),
  label: z.string().optional(),
  zIndex: finiteNumber.optional(),
});

export interface ReachabilityHitTest {
  readonly point: Point2D;
  readonly complete: boolean;
  readonly readError?: string | undefined;
  readonly topElementId?: string | undefined;
  readonly hitsTargetOrDescendant: boolean;
  readonly occludingElementIds?: readonly string[] | undefined;
}

export const reachabilityHitTestSchema: z.ZodType<ReachabilityHitTest> = z.looseObject({
  point: point2DSchema,
  complete: z.boolean(),
  readError: z.string().trim().min(1).optional(),
  topElementId: z.string().trim().min(1).optional(),
  hitsTargetOrDescendant: z.boolean(),
  occludingElementIds: z.array(z.string().trim().min(1)).optional(),
});

export interface ReachabilityTarget {
  readonly id: string;
  readonly tagName?: string | undefined;
  readonly role?: string | undefined;
  readonly label?: string | undefined;
  readonly connected: boolean;
  /** Must be `true` (or omitted only when all required properties are present); `false` fails closed. */
  readonly evidenceComplete?: boolean | undefined;
  readonly readError?: string | undefined;
  readonly approvalMarker?: ApprovalMarkerState | undefined;
  readonly rect: RectBox;
  readonly display: string;
  readonly visibility: string;
  readonly opacity: number;
  readonly disabled: boolean;
  readonly ariaDisabled: boolean;
  readonly inert: boolean;
  readonly inDisabledFieldset?: boolean | undefined;
  readonly hiddenAttr?: boolean | undefined;
  readonly ariaHidden?: boolean | undefined;
  readonly ancestorHidden?: boolean | undefined;
  readonly inClosedDetails?: boolean | undefined;
  readonly inHiddenTabPanel?: boolean | undefined;
  readonly inCollapsedPanel?: boolean | undefined;
  /** IDs of ancestors up to document root (including shadow/iframe hosts); used for modal containment. */
  readonly ancestorIds?: readonly string[] | undefined;
  /** Direct ID of the modal containing this target, if precomputed by the probe. */
  readonly containingModalId?: string | null | undefined;
  /** Ancestor overflow-clipping boxes (`overflow: hidden | clip | scroll | auto`). */
  readonly scrollClips?: readonly RectBox[] | undefined;
  /** Optional live hit-test at the target's visible center point for occlusion checks. */
  readonly hitTest?: ReachabilityHitTest | undefined;
}

export const reachabilityTargetSchema: z.ZodType<ReachabilityTarget> = z.looseObject({
  id: z.string().trim().min(1),
  tagName: z.string().optional(),
  role: z.string().optional(),
  label: z.string().optional(),
  connected: z.boolean(),
  evidenceComplete: z.boolean().optional(),
  readError: z.string().trim().min(1).optional(),
  approvalMarker: approvalMarkerStateSchema.optional(),
  rect: rectBoxSchema,
  display: z.string(),
  visibility: z.string(),
  opacity: finiteNumber,
  disabled: z.boolean(),
  ariaDisabled: z.boolean(),
  inert: z.boolean(),
  inDisabledFieldset: z.boolean().optional(),
  hiddenAttr: z.boolean().optional(),
  ariaHidden: z.boolean().optional(),
  ancestorHidden: z.boolean().optional(),
  inClosedDetails: z.boolean().optional(),
  inHiddenTabPanel: z.boolean().optional(),
  inCollapsedPanel: z.boolean().optional(),
  ancestorIds: z.array(z.string().trim().min(1)).optional(),
  containingModalId: z.string().trim().min(1).nullable().optional(),
  scrollClips: z.array(rectBoxSchema).optional(),
  hitTest: reachabilityHitTestSchema.optional(),
});

export const modalStackSchema: z.ZodType<readonly ModalLayer[]> =
  z.array(modalLayerSchema);

export const REACHABILITY_ACTION_KINDS = [
  "click",
  "type",
  "key",
  "scroll",
  "read",
  "look",
  "wait",
] as const;

export type ReachabilityActionKind = (typeof REACHABILITY_ACTION_KINDS)[number];

export interface ReachabilityOptions {
  readonly actionKind?: ReachabilityActionKind | undefined;
  /** When `true`, missing `target.hitTest` fails closed with `missing_reachability_evidence`. */
  readonly requireHitTest?: boolean | undefined;
}

export const reachabilityOptionsSchema: z.ZodType<ReachabilityOptions> = z.looseObject({
  actionKind: z.enum(REACHABILITY_ACTION_KINDS).optional(),
  requireHitTest: z.boolean().optional(),
});

export const REACHABILITY_DECISION_CODES = [
  "reachable",
  "approval_under_point",
  "approval_marker_unknown",
  "obscured_by_modal",
  "target_not_visible",
  "target_disabled",
  "target_outside_viewport",
  "target_occluded",
  "missing_reachability_evidence",
] as const;

export type ReachabilityDecisionCode =
  (typeof REACHABILITY_DECISION_CODES)[number];

/** Issue #3499 canonical code mapping for reachability refusals. */
export type Issue3499ReachabilityCode =
  | "reachable"
  | "approval_control"
  | "blocked_by_modal"
  | "element_not_shown"
  | "element_disabled"
  | "element_offscreen"
  | "element_occluded"
  | "evidence_unknown";

export interface ReachabilityResult {
  readonly allowed: boolean;
  readonly decision: "allow" | "refuse";
  readonly code: ReachabilityDecisionCode;
  /** Issue #3499 canonical reason code (`blocked_by_modal`, `element_not_shown`, `element_disabled`, `element_offscreen`, etc.). */
  readonly issueCode: Issue3499ReachabilityCode;
  readonly subReason?: string | undefined;
  readonly detail: string;
  readonly targetId?: string | undefined;
  readonly blockingModalId?: string | undefined;
  readonly occludingElementIds?: readonly string[] | undefined;
  readonly visibleRect?: RectBox | null | undefined;
}

function findTopmostOpenModal(
  modalStack: readonly ModalLayer[],
): ModalLayer | undefined {
  for (let i = modalStack.length - 1; i >= 0; i -= 1) {
    const layer = modalStack[i];
    if (layer?.open) {
      return layer;
    }
  }
  return undefined;
}

function isTargetInsideModal(
  target: ReachabilityTarget,
  modalId: string,
): "inside" | "outside" | "unknown" {
  if (target.id === modalId) {
    return "inside";
  }
  if (target.containingModalId === modalId) {
    return "inside";
  }
  if (target.ancestorIds !== undefined) {
    return target.ancestorIds.includes(modalId) ? "inside" : "outside";
  }
  if (target.containingModalId !== undefined) {
    // `containingModalId` was explicitly set to null or another modal's ID.
    return "outside";
  }
  return "unknown";
}

function clipRectToContainers(
  rect: RectBox,
  clips: readonly RectBox[] | undefined,
): RectBox | null {
  if (rect.width <= 0 || rect.height <= 0) {
    return null;
  }
  let current: RectBox = rect;
  if (clips !== undefined) {
    for (const clip of clips) {
      const next = intersectRects(current, clip);
      if (next === null) {
        return null;
      }
      current = next;
    }
  }
  return current;
}

/**
 * Pure fail-closed human reachability check (`reachable(target, modalStack, viewport, options)`).
 *
 * Refuses when a real person could not reach the target:
 * 1. Missing or invalid reachability evidence -> `missing_reachability_evidence`.
 * 2. Target itself carries `"approval"` or `"unknown"` approval marker -> `approval_under_point` / `approval_marker_unknown`.
 * 3. Behind the topmost open modal (`aria-modal="true"`, `<dialog open>`, `bim-ui` dialog layer,
 *    inert backdrop, approval dialog, or discard prompt) -> `obscured_by_modal` (`issueCode: "blocked_by_modal"`).
 * 4. Not visible (disconnected, `display: none`, `visibility: hidden|collapse`, `opacity <= 0`,
 *    zero area, `hidden` attr, `aria-hidden`, closed `<details>`, hidden tab panel,
 *    collapsed panel, hidden ancestor) -> `target_not_visible` (`issueCode: "element_not_shown"`).
 * 5. Disabled / `aria-disabled="true"` / disabled `<fieldset>` / `inert` -> `target_disabled` (`issueCode: "element_disabled"`).
 * 6. Clipped completely outside scroll container or viewport (when action is not `scroll`) -> `target_outside_viewport` (`issueCode: "element_offscreen"`).
 * 7. Occluded at its hit point by another blocking element -> `target_occluded` (`issueCode: "element_occluded"`).
 */
export function reachable(
  targetInput: unknown,
  modalStackInput: unknown,
  viewportInput: unknown,
  optionsInput?: unknown,
): ReachabilityResult {
  const targetParsed = reachabilityTargetSchema.safeParse(targetInput);
  if (!targetParsed.success) {
    const msg = targetParsed.error.issues
      .slice(0, 3)
      .map((i) => `${i.path.join(".") || "target"}: ${i.message}`)
      .join("; ");
    return {
      allowed: false,
      decision: "refuse",
      code: "missing_reachability_evidence",
      issueCode: "evidence_unknown",
      subReason: "invalid_target",
      detail: `Missing or invalid target reachability evidence (${msg || "validation failed"}).`,
    };
  }

  const target = targetParsed.data;

  const modalParsed = modalStackSchema.safeParse(modalStackInput);
  if (!modalParsed.success) {
    return {
      allowed: false,
      decision: "refuse",
      code: "missing_reachability_evidence",
      issueCode: "evidence_unknown",
      subReason: "invalid_modal_stack",
      detail: `Missing or invalid modal stack evidence for target "${target.id}".`,
      targetId: target.id,
    };
  }

  const viewportParsed = viewportRectSchema.safeParse(viewportInput);
  if (!viewportParsed.success) {
    return {
      allowed: false,
      decision: "refuse",
      code: "missing_reachability_evidence",
      issueCode: "evidence_unknown",
      subReason: "invalid_viewport",
      detail: `Missing or invalid viewport evidence for target "${target.id}".`,
      targetId: target.id,
    };
  }

  let options: ReachabilityOptions = {};
  if (optionsInput !== undefined) {
    const optParsed = reachabilityOptionsSchema.safeParse(optionsInput);
    if (!optParsed.success) {
      return {
        allowed: false,
        decision: "refuse",
        code: "missing_reachability_evidence",
        issueCode: "evidence_unknown",
        subReason: "invalid_options",
        detail: `Invalid reachability options for target "${target.id}".`,
        targetId: target.id,
      };
    }
    options = optParsed.data;
  }

  // Defense-in-depth approval check first (positive approval marker always wins).
  if (target.approvalMarker === "approval") {
    return {
      allowed: false,
      decision: "refuse",
      code: "approval_under_point",
      issueCode: "approval_control",
      subReason: "target_approval_marker",
      detail: `Refused action on "${target.id}": target carries an approval marker.`,
      targetId: target.id,
    };
  }

  // Fail closed on explicit read error or incomplete reachability probe.
  if (target.readError !== undefined || target.evidenceComplete === false) {
    return {
      allowed: false,
      decision: "refuse",
      code: "missing_reachability_evidence",
      issueCode: "evidence_unknown",
      subReason: target.readError ? "read_error" : "evidence_incomplete",
      detail:
        `Refused action on "${target.id}": reachability evidence is incomplete` +
        (target.readError ? ` (${target.readError}).` : "."),
      targetId: target.id,
    };
  }

  if (target.approvalMarker === "unknown") {
    return {
      allowed: false,
      decision: "refuse",
      code: "approval_marker_unknown",
      issueCode: "evidence_unknown",
      subReason: "approval_marker_unknown",
      detail: `Refused action on "${target.id}": approval marker evidence is unknown.`,
      targetId: target.id,
    };
  }

  const modalStack = modalParsed.data;
  const viewport = viewportParsed.data;
  const actionKind: ReachabilityActionKind = options.actionKind ?? "click";

  // 1. Modal containment check (only the topmost open modal is reachable).
  const topmostModal = findTopmostOpenModal(modalStack);
  if (topmostModal !== undefined) {
    const containment = isTargetInsideModal(target, topmostModal.id);
    if (containment === "unknown") {
      return {
        allowed: false,
        decision: "refuse",
        code: "missing_reachability_evidence",
        issueCode: "evidence_unknown",
        subReason: "missing_modal_ancestry",
        detail:
          `Refused action on "${target.id}": open modal "${topmostModal.id}" is present ` +
          `but target ancestry/containment evidence was not provided.`,
        targetId: target.id,
        blockingModalId: topmostModal.id,
      };
    }
    if (containment === "outside") {
      const modalDesc = topmostModal.isApprovalModal
        ? `open approval modal "${topmostModal.id}"`
        : topmostModal.label
          ? `open modal "${topmostModal.id}" (${topmostModal.label})`
          : `open modal "${topmostModal.id}"`;
      return {
        allowed: false,
        decision: "refuse",
        code: "obscured_by_modal",
        issueCode: "blocked_by_modal",
        subReason: topmostModal.isApprovalModal ? "approval_modal" : topmostModal.kind,
        detail: `Refused action on "${target.id}": target is behind ${modalDesc}.`,
        targetId: target.id,
        blockingModalId: topmostModal.id,
      };
    }
  }

  // 2. Visibility / shown check.
  const display = target.display.trim().toLowerCase();
  const visibility = target.visibility.trim().toLowerCase();

  let notVisibleSubReason: string | undefined;
  let notVisibleDetail: string | undefined;

  if (!target.connected) {
    notVisibleSubReason = "disconnected";
    notVisibleDetail = `target "${target.id}" is not connected to the document.`;
  } else if (target.inHiddenTabPanel) {
    notVisibleSubReason = "hidden_tab_panel";
    notVisibleDetail = `target "${target.id}" is inside an inactive/hidden tab panel.`;
  } else if (target.inCollapsedPanel) {
    notVisibleSubReason = "collapsed_panel";
    notVisibleDetail = `target "${target.id}" is inside a collapsed panel.`;
  } else if (target.inClosedDetails) {
    notVisibleSubReason = "closed_details";
    notVisibleDetail = `target "${target.id}" is inside a closed <details> disclosure.`;
  } else if (target.hiddenAttr) {
    notVisibleSubReason = "hidden_attribute";
    notVisibleDetail = `target "${target.id}" (or an ancestor) has the HTML hidden attribute.`;
  } else if (display === "none") {
    notVisibleSubReason = "display_none";
    notVisibleDetail = `target "${target.id}" has display: none.`;
  } else if (visibility === "hidden" || visibility === "collapse") {
    notVisibleSubReason = `visibility_${visibility}`;
    notVisibleDetail = `target "${target.id}" has visibility: ${visibility}.`;
  } else if (target.opacity <= 0) {
    notVisibleSubReason = "opacity_zero";
    notVisibleDetail = `target "${target.id}" has opacity ${target.opacity}.`;
  } else if (target.ancestorHidden) {
    notVisibleSubReason = "ancestor_hidden";
    notVisibleDetail = `an ancestor of target "${target.id}" is hidden.`;
  } else if (target.ariaHidden) {
    notVisibleSubReason = "aria_hidden";
    notVisibleDetail = `target "${target.id}" (or an ancestor) is marked aria-hidden="true".`;
  } else if (target.rect.width <= 0 || target.rect.height <= 0) {
    notVisibleSubReason = "zero_size";
    notVisibleDetail = `target "${target.id}" has zero rendered size (${target.rect.width}x${target.rect.height}).`;
  }

  if (notVisibleSubReason !== undefined && notVisibleDetail !== undefined) {
    return {
      allowed: false,
      decision: "refuse",
      code: "target_not_visible",
      issueCode: "element_not_shown",
      subReason: notVisibleSubReason,
      detail: `Refused action on "${target.id}": ${notVisibleDetail}`,
      targetId: target.id,
      visibleRect: null,
    };
  }

  // 3. Disabled / inert check.
  if (
    target.disabled ||
    target.ariaDisabled ||
    target.inDisabledFieldset ||
    target.inert
  ) {
    const disabledReason = target.inert
      ? "inert"
      : target.inDisabledFieldset
        ? "disabled_fieldset"
        : target.disabled
          ? "disabled"
          : "aria_disabled";
    return {
      allowed: false,
      decision: "refuse",
      code: "target_disabled",
      issueCode: "element_disabled",
      subReason: disabledReason,
      detail: `Refused action on "${target.id}": target is disabled or inert (${disabledReason}).`,
      targetId: target.id,
    };
  }

  // 4. Scroll-container clip & viewport intersection check.
  const clippedByScroll = clipRectToContainers(target.rect, target.scrollClips);
  if (clippedByScroll === null) {
    return {
      allowed: false,
      decision: "refuse",
      code: "target_outside_viewport",
      issueCode: "element_offscreen",
      subReason: "clipped_by_scroll_container",
      detail: `Refused action on "${target.id}": target is clipped completely outside its scroll container.`,
      targetId: target.id,
      visibleRect: null,
    };
  }

  const viewportBox: RectBox = {
    x: viewport.x ?? 0,
    y: viewport.y ?? 0,
    width: viewport.width,
    height: viewport.height,
  };
  const visibleRect = intersectRects(clippedByScroll, viewportBox);
  if (visibleRect === null && actionKind !== "scroll") {
    return {
      allowed: false,
      decision: "refuse",
      code: "target_outside_viewport",
      issueCode: "element_offscreen",
      subReason: "outside_viewport",
      detail:
        `Refused ${actionKind} on "${target.id}": target rect ` +
        `(${target.rect.x}, ${target.rect.y}, ${target.rect.width}x${target.rect.height}) ` +
        `is outside viewport (${viewportBox.x}, ${viewportBox.y}, ${viewportBox.width}x${viewportBox.height}).`,
      targetId: target.id,
      visibleRect: null,
    };
  }

  // 5. Occlusion check at the target's hit point.
  if (options.requireHitTest && target.hitTest === undefined) {
    return {
      allowed: false,
      decision: "refuse",
      code: "missing_reachability_evidence",
      issueCode: "evidence_unknown",
      subReason: "missing_hit_test",
      detail: `Refused action on "${target.id}": hit-point occlusion evidence is required but missing.`,
      targetId: target.id,
      visibleRect,
    };
  }

  if (target.hitTest !== undefined) {
    if (!target.hitTest.complete || target.hitTest.readError !== undefined) {
      return {
        allowed: false,
        decision: "refuse",
        code: "missing_reachability_evidence",
        issueCode: "evidence_unknown",
        subReason: target.hitTest.readError ? "hit_test_read_error" : "hit_test_incomplete",
        detail:
          `Refused action on "${target.id}": hit-point occlusion probe is incomplete` +
          (target.hitTest.readError ? ` (${target.hitTest.readError}).` : "."),
        targetId: target.id,
        visibleRect,
      };
    }

    const occluders = target.hitTest.occludingElementIds ?? [];
    if (!target.hitTest.hitsTargetOrDescendant || occluders.length > 0) {
      const occluderSummary =
        occluders.length > 0
          ? occluders.join(", ")
          : target.hitTest.topElementId ?? "unknown_occluder";
      return {
        allowed: false,
        decision: "refuse",
        code: "target_occluded",
        issueCode: "element_occluded",
        subReason: "occluded_at_hit_point",
        detail:
          `Refused action on "${target.id}": target is occluded at ` +
          `(${target.hitTest.point.x}, ${target.hitTest.point.y}) by ${occluderSummary}.`,
        targetId: target.id,
        occludingElementIds:
          occluders.length > 0
            ? occluders
            : target.hitTest.topElementId !== undefined
              ? [target.hitTest.topElementId]
              : [],
        visibleRect,
      };
    }
  }

  return {
    allowed: true,
    decision: "allow",
    code: "reachable",
    issueCode: "reachable",
    detail: `Target "${target.id}" is visible, enabled, unobstructed, and reachable.`,
    targetId: target.id,
    visibleRect,
  };
}

export interface ElementReachabilitySnapshot {
  readonly target: ReachabilityTarget;
  readonly modalStack: readonly ModalLayer[];
  readonly viewport: ViewportRect;
  readonly options?: ReachabilityOptions | undefined;
}

export const elementReachabilitySnapshotSchema: z.ZodType<ElementReachabilitySnapshot> =
  z.looseObject({
    target: reachabilityTargetSchema,
    modalStack: modalStackSchema,
    viewport: viewportRectSchema,
    options: reachabilityOptionsSchema.optional(),
  });

/** Single-object Zod-validated wrapper around `reachable(target, modalStack, viewport, options)`. */
export function checkElementReachability(input: unknown): ReachabilityResult {
  const parsed = elementReachabilitySnapshotSchema.safeParse(input);
  if (!parsed.success) {
    const msg = parsed.error.issues
      .slice(0, 3)
      .map((i) => `${i.path.join(".") || "snapshot"}: ${i.message}`)
      .join("; ");
    return {
      allowed: false,
      decision: "refuse",
      code: "missing_reachability_evidence",
      issueCode: "evidence_unknown",
      subReason: "invalid_snapshot",
      detail: `Missing or invalid reachability snapshot (${msg || "validation failed"}).`,
    };
  }
  return reachable(
    parsed.data.target,
    parsed.data.modalStack,
    parsed.data.viewport,
    parsed.data.options,
  );
}

// ---------------------------------------------------------------------------
// 5. Unified interact-mode gate (`evaluateClickReachability`)
// ---------------------------------------------------------------------------

export interface ClickReachabilityRequest {
  readonly mode: "pixel" | "element";
  readonly actionKind?: ReachabilityActionKind | undefined;
  readonly hitStack?: unknown;
  readonly reachability?: unknown;
  readonly requireHitTest?: boolean | undefined;
}

export type CombinedDecisionCode =
  | "allowed"
  | Exclude<HitStackDecisionCode, "allowed">
  | Exclude<ReachabilityDecisionCode, "reachable">;

export interface ClickReachabilityDecision {
  readonly allowed: boolean;
  readonly decision: "allow" | "refuse";
  readonly code: CombinedDecisionCode;
  readonly detail: string;
  readonly hitStackResult?: HitStackApprovalResult | undefined;
  readonly reachabilityResult?: ReachabilityResult | undefined;
}

const clickReachabilityRequestSchema: z.ZodType<ClickReachabilityRequest> =
  z.looseObject({
    mode: z.enum(["pixel", "element"]),
    actionKind: z.enum(REACHABILITY_ACTION_KINDS).optional(),
    hitStack: z.unknown().optional(),
    reachability: z.unknown().optional(),
    requireHitTest: z.boolean().optional(),
  });

/**
 * Combined fail-closed gate for interact-mode actions.
 *
 * - `mode: "pixel"`: REQUIRES `hitStack` (always checked via `approvalUnderPoint`).
 *   If `reachability` is also provided, checks reachability as well.
 * - `mode: "element"`: REQUIRES `reachability` (checked via `checkElementReachability`).
 *   If `hitStack` is provided, checks `approvalUnderPoint` FIRST so approval
 *   refusals always take priority.
 */
export function evaluateClickReachability(
  requestInput: unknown,
): ClickReachabilityDecision {
  const parsed = clickReachabilityRequestSchema.safeParse(requestInput);
  if (!parsed.success) {
    return {
      allowed: false,
      decision: "refuse",
      code: "missing_reachability_evidence",
      detail: "Refused action: invalid click-reachability request.",
    };
  }

  const req = parsed.data;
  let hitStackResult: HitStackApprovalResult | undefined;
  let reachabilityResult: ReachabilityResult | undefined;

  if (req.mode === "pixel" || req.hitStack !== undefined) {
    hitStackResult = approvalUnderPoint(req.hitStack);
    if (!hitStackResult.allowed) {
      return {
        allowed: false,
        decision: "refuse",
        code: hitStackResult.code === "allowed" ? "missing_hit_stack" : hitStackResult.code,
        detail: hitStackResult.detail,
        hitStackResult,
      };
    }
  }

  if (req.mode === "element" || req.reachability !== undefined) {
    if (req.reachability === undefined) {
      return {
        allowed: false,
        decision: "refuse",
        code: "missing_reachability_evidence",
        detail: "Refused element action: reachability snapshot is required but missing.",
        hitStackResult,
      };
    }
    const snapParsed = elementReachabilitySnapshotSchema.safeParse(req.reachability);
    if (!snapParsed.success) {
      reachabilityResult = checkElementReachability(req.reachability);
    } else {
      const mergedOptions: ReachabilityOptions = {
        ...snapParsed.data.options,
        ...(req.actionKind !== undefined ? { actionKind: req.actionKind } : {}),
        ...(req.requireHitTest !== undefined
          ? { requireHitTest: req.requireHitTest }
          : {}),
      };
      reachabilityResult = reachable(
        snapParsed.data.target,
        snapParsed.data.modalStack,
        snapParsed.data.viewport,
        mergedOptions,
      );
    }

    if (!reachabilityResult.allowed) {
      return {
        allowed: false,
        decision: "refuse",
        code:
          reachabilityResult.code === "reachable"
            ? "missing_reachability_evidence"
            : reachabilityResult.code,
        detail: reachabilityResult.detail,
        hitStackResult,
        reachabilityResult,
      };
    }
  }

  return {
    allowed: true,
    decision: "allow",
    code: "allowed",
    detail: "Action cleared hit-stack approval and human reachability checks.",
    hitStackResult,
    reachabilityResult,
  };
}

// ---------------------------------------------------------------------------
// 6. Read-only in-page DOM probes (JSDOM & live browser isolated world)
// ---------------------------------------------------------------------------

export interface DomHitStackProbeOptions {
  readonly approvalMarkerAttrs?: readonly string[] | undefined;
  readonly captureId?: string | undefined;
  readonly expectedTargetId?: string | undefined;
  readonly expectedCaptureId?: string | undefined;
  readonly safetyMarginPx?: number | undefined;
  readonly maxAncestryDepth?: number | undefined;
  readonly maxShadowDepth?: number | undefined;
  /** Optional custom `elementsFromPoint` provider (useful in JSDOM or custom shadow roots). */
  readonly elementsFromPoint?: ((x: number, y: number) => readonly Element[]) | undefined;
  /** Optional custom `elementsFromPoint` for open shadow roots. */
  readonly shadowElementsFromPoint?:
    | ((root: ShadowRoot, x: number, y: number) => readonly Element[])
    | undefined;
}

export interface DomReachabilityProbeOptions {
  readonly approvalMarkerAttrs?: readonly string[] | undefined;
  readonly actionKind?: ReachabilityActionKind | undefined;
  readonly requireHitTest?: boolean | undefined;
  readonly viewport?: ViewportRect | undefined;
  readonly maxAncestryDepth?: number | undefined;
  /** Optional custom `elementsFromPoint` provider for live occlusion probing. */
  readonly elementsFromPoint?: ((x: number, y: number) => readonly Element[]) | undefined;
}

const DEFAULT_MAX_ANCESTRY_DEPTH = 128;
const DEFAULT_MAX_SHADOW_DEPTH = 16;

interface ElementIdRegistry {
  getId(el: Element): string;
}

function createElementIdRegistry(): ElementIdRegistry {
  const map = new WeakMap<Element, string>();
  let nextSeq = 1;

  return {
    getId(el: Element): string {
      const existing = map.get(el);
      if (existing !== undefined) {
        return existing;
      }
      const domId = el.getAttribute("id")?.trim();
      const testId = el.getAttribute("data-testid")?.trim();
      const assigned =
        domId && domId.length > 0
          ? domId
          : testId && testId.length > 0
            ? `testid:${testId}`
            : `node_${el.tagName.toLowerCase()}_${nextSeq++}`;
      map.set(el, assigned);
      return assigned;
    },
  };
}

function readElementRect(el: Element): RectBox {
  try {
    const r = el.getBoundingClientRect();
    const x = Number.isFinite(r.left) ? r.left : 0;
    const y = Number.isFinite(r.top) ? r.top : 0;
    const width = Number.isFinite(r.width) && r.width > 0 ? r.width : 0;
    const height = Number.isFinite(r.height) && r.height > 0 ? r.height : 0;
    return { x, y, width, height };
  } catch {
    return { x: 0, y: 0, width: 0, height: 0 };
  }
}

function readElementLabel(el: Element): string | undefined {
  const ariaLabel = el.getAttribute("aria-label")?.trim();
  if (ariaLabel) return ariaLabel;
  const title = el.getAttribute("title")?.trim();
  if (title) return title;
  const text = el.textContent?.trim();
  if (text) return text.slice(0, 80);
  return undefined;
}

function readApprovalMarkerOnElement(
  el: Element,
  attrs: readonly string[],
): {
  readonly state: ApprovalMarkerState;
  readonly attribute?: string;
  readonly value?: string;
  readonly reason?: string;
} {
  try {
    for (const attr of attrs) {
      if (el.hasAttribute(attr)) {
        const raw = el.getAttribute(attr);
        if (isTruthyMarkerAttributeValue(raw)) {
          return {
            state: "approval",
            attribute: attr,
            value: raw ?? "",
          };
        }
      }
    }
    return { state: "non_approval" };
  } catch (err) {
    return {
      state: "unknown",
      reason: err instanceof Error ? err.message : String(err),
    };
  }
}

function readComputedStyleSafe(
  el: Element,
): CSSStyleDeclaration | null {
  try {
    const view = el.ownerDocument?.defaultView;
    if (view && typeof view.getComputedStyle === "function") {
      return view.getComputedStyle(el);
    }
    if (typeof globalThis.getComputedStyle === "function") {
      return globalThis.getComputedStyle(el);
    }
    return null;
  } catch {
    return null;
  }
}

function parseOpacity(raw: string | undefined): number {
  if (!raw || raw.trim().length === 0) return 1;
  const parsed = Number.parseFloat(raw);
  return Number.isFinite(parsed) ? parsed : 1;
}

function nextParentWithRelation(
  el: Element,
): { readonly parent: Element; readonly relation: ChainNodeRelation } | null {
  if (el.parentElement !== null) {
    return { parent: el.parentElement, relation: "ancestor" };
  }

  const parentNode = el.parentNode;
  if (parentNode && "host" in parentNode) {
    const host = (parentNode as ShadowRoot).host;
    if (host instanceof Element) {
      return { parent: host, relation: "shadow_host" };
    }
  }

  const rootNode = typeof el.getRootNode === "function" ? el.getRootNode() : null;
  if (rootNode && rootNode !== el.ownerDocument && "host" in rootNode) {
    const host = (rootNode as ShadowRoot).host;
    if (host instanceof Element && host !== el) {
      return { parent: host, relation: "shadow_host" };
    }
  }

  try {
    const frameEl = el.ownerDocument?.defaultView?.frameElement;
    if (frameEl instanceof Element && frameEl !== el) {
      return { parent: frameEl, relation: "iframe_host" };
    }
  } catch {
    // Cross-origin frameElement access throws SecurityError; caller handles unknown ancestry.
  }

  return null;
}

function walkAncestryChain(
  el: Element,
  attrs: readonly string[],
  registry: ElementIdRegistry,
  maxDepth: number,
): {
  readonly ancestors: HitStackChainNode[];
  readonly complete: boolean;
  readonly ancestorElements: Element[];
} {
  const ancestors: HitStackChainNode[] = [];
  const ancestorElements: Element[] = [];
  const visited = new Set<Element>([el]);

  let current: Element = el;
  for (let depth = 0; depth < maxDepth; depth += 1) {
    let next: { readonly parent: Element; readonly relation: ChainNodeRelation } | null;
    try {
      next = nextParentWithRelation(current);
    } catch {
      return { ancestors, complete: false, ancestorElements };
    }

    if (next === null) {
      return { ancestors, complete: true, ancestorElements };
    }
    if (visited.has(next.parent)) {
      return { ancestors, complete: false, ancestorElements };
    }
    visited.add(next.parent);
    ancestorElements.push(next.parent);

    const marker = readApprovalMarkerOnElement(next.parent, attrs);
    ancestors.push({
      id: registry.getId(next.parent),
      tagName: next.parent.tagName.toLowerCase(),
      role: next.parent.getAttribute("role") ?? undefined,
      label: readElementLabel(next.parent),
      testId: next.parent.getAttribute("data-testid") ?? undefined,
      approvalMarker: marker.state,
      approvalMarkerAttribute: marker.attribute,
      approvalMarkerValue: marker.value,
      approvalMarkerReason: marker.reason,
      relation: next.relation,
      shadowRootMode: next.parent.shadowRoot ? "open" : "none",
      rect: readElementRect(next.parent),
    });

    current = next.parent;
  }

  // Exceeded maxDepth without reaching document root -> fail closed.
  return { ancestors, complete: false, ancestorElements };
}

function buildHitStackEntryFromElement(
  el: Element,
  point: Point2D,
  attrs: readonly string[],
  registry: ElementIdRegistry,
  maxAncestryDepth: number,
  maxShadowDepth: number,
  shadowDepth: number,
  options: DomHitStackProbeOptions,
): HitStackEntry {
  const marker = readApprovalMarkerOnElement(el, attrs);
  const { ancestors, complete: ancestryComplete } = walkAncestryChain(
    el,
    attrs,
    registry,
    maxAncestryDepth,
  );
  const style = readComputedStyleSafe(el);
  const pointerEvents = style?.pointerEvents || undefined;
  const opacity = parseOpacity(style?.opacity);

  let shadowHits: HitStackEntry[] | undefined;
  let effectiveMarker: ApprovalMarkerState = marker.state;
  let effectiveMarkerReason = marker.reason;

  // Inspect open shadow roots at the same point.
  if (el.shadowRoot !== null) {
    if (shadowDepth >= maxShadowDepth) {
      if (effectiveMarker !== "approval") {
        effectiveMarker = "unknown";
        effectiveMarkerReason = "max_shadow_depth_exceeded";
      }
    } else {
      const shadowEfp =
        options.shadowElementsFromPoint !== undefined
          ? () => options.shadowElementsFromPoint!(el.shadowRoot!, point.x, point.y)
          : typeof el.shadowRoot.elementsFromPoint === "function"
            ? () => el.shadowRoot!.elementsFromPoint(point.x, point.y)
            : undefined;

      if (shadowEfp !== undefined) {
        try {
          const hits = shadowEfp();
          const nested: HitStackEntry[] = [];
          for (const hit of hits) {
            if (hit === el) continue;
            nested.push(
              buildHitStackEntryFromElement(
                hit,
                point,
                attrs,
                registry,
                maxAncestryDepth,
                maxShadowDepth,
                shadowDepth + 1,
                options,
              ),
            );
          }
          if (nested.length > 0) {
            shadowHits = nested;
          }
        } catch (err) {
          if (effectiveMarker !== "approval") {
            effectiveMarker = "unknown";
            effectiveMarkerReason =
              err instanceof Error ? `shadow_probe_error:${err.message}` : "shadow_probe_error";
          }
        }
      }
    }
  }

  // Inspect same-origin iframes under the point; fail closed on unreadable cross-origin iframes.
  if (el.tagName.toLowerCase() === "iframe") {
    try {
      const iframe = el as HTMLIFrameElement;
      const childDoc = iframe.contentDocument;
      if (childDoc === null) {
        if (effectiveMarker !== "approval") {
          effectiveMarker = "unknown";
          effectiveMarkerReason = "cross_origin_iframe_unreadable";
        }
      } else if (typeof childDoc.elementsFromPoint === "function") {
        const frameRect = readElementRect(el);
        const childPoint: Point2D = {
          x: point.x - frameRect.x,
          y: point.y - frameRect.y,
        };
        const childHits = childDoc.elementsFromPoint(childPoint.x, childPoint.y);
        const nested = childHits.map((childEl) =>
          buildHitStackEntryFromElement(
            childEl,
            childPoint,
            attrs,
            registry,
            maxAncestryDepth,
            maxShadowDepth,
            shadowDepth + 1,
            options,
          ),
        );
        if (nested.length > 0) {
          shadowHits = shadowHits ? [...shadowHits, ...nested] : nested;
        }
      }
    } catch {
      if (effectiveMarker !== "approval") {
        effectiveMarker = "unknown";
        effectiveMarkerReason = "cross_origin_iframe_unreadable";
      }
    }
  }

  return {
    id: registry.getId(el),
    tagName: el.tagName.toLowerCase(),
    role: el.getAttribute("role") ?? undefined,
    label: readElementLabel(el),
    testId: el.getAttribute("data-testid") ?? undefined,
    approvalMarker: effectiveMarker,
    approvalMarkerAttribute: marker.attribute,
    approvalMarkerValue: marker.value,
    approvalMarkerReason: effectiveMarkerReason,
    rect: readElementRect(el),
    ancestors,
    ancestryComplete,
    ...(shadowHits !== undefined ? { shadowHits } : {}),
    pointerEvents,
    opacity,
    occludes: pointerEvents !== "none" && opacity > 0,
  };
}

/**
 * Read-only in-page DOM probe returning a structured `HitStackSnapshot` at `(x, y)`.
 *
 * Uses `doc.elementsFromPoint(x, y)` (or `options.elementsFromPoint` in environments
 * like JSDOM). Fails closed (`complete: false`, `readError`) if `elementsFromPoint`
 * is unavailable or throws. Never clicks or mutates the DOM.
 */
export function collectHitStackProbe(
  doc: Document,
  point: Point2D,
  options: DomHitStackProbeOptions = {},
): HitStackSnapshot {
  const attrs = approvalMarkerNames(options.approvalMarkerAttrs);
  const maxAncestryDepth = options.maxAncestryDepth ?? DEFAULT_MAX_ANCESTRY_DEPTH;
  const maxShadowDepth = options.maxShadowDepth ?? DEFAULT_MAX_SHADOW_DEPTH;
  const registry = createElementIdRegistry();

  if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) {
    return {
      point: { x: 0, y: 0 },
      stack: [],
      complete: false,
      readError: "invalid_point_coordinates",
      ...(options.captureId !== undefined ? { captureId: options.captureId } : {}),
      ...(options.expectedTargetId !== undefined
        ? { expectedTargetId: options.expectedTargetId }
        : {}),
      ...(options.expectedCaptureId !== undefined
        ? { expectedCaptureId: options.expectedCaptureId }
        : {}),
    };
  }

  let rawElements: readonly Element[];
  try {
    if (options.elementsFromPoint !== undefined) {
      rawElements = options.elementsFromPoint(point.x, point.y);
    } else if (typeof doc.elementsFromPoint === "function") {
      rawElements = doc.elementsFromPoint(point.x, point.y);
    } else {
      return {
        point,
        stack: [],
        complete: false,
        readError: "elementsFromPoint_unavailable",
        ...(options.captureId !== undefined ? { captureId: options.captureId } : {}),
        ...(options.expectedTargetId !== undefined
          ? { expectedTargetId: options.expectedTargetId }
          : {}),
        ...(options.expectedCaptureId !== undefined
          ? { expectedCaptureId: options.expectedCaptureId }
          : {}),
      };
    }
  } catch (err) {
    return {
      point,
      stack: [],
      complete: false,
      readError:
        err instanceof Error ? `elementsFromPoint_error:${err.message}` : "elementsFromPoint_error",
      ...(options.captureId !== undefined ? { captureId: options.captureId } : {}),
      ...(options.expectedTargetId !== undefined
        ? { expectedTargetId: options.expectedTargetId }
        : {}),
      ...(options.expectedCaptureId !== undefined
        ? { expectedCaptureId: options.expectedCaptureId }
        : {}),
    };
  }

  const stack = rawElements.map((el) =>
    buildHitStackEntryFromElement(
      el,
      point,
      attrs,
      registry,
      maxAncestryDepth,
      maxShadowDepth,
      0,
      options,
    ),
  );

  // Optional nearby approval elements scan when `safetyMarginPx > 0`.
  let nearbyApprovalElements: HitStackChainNode[] | undefined;
  const safetyMarginPx = options.safetyMarginPx;
  if (safetyMarginPx !== undefined && safetyMarginPx > 0) {
    const selector = attrs.map((a) => `[${a}]`).join(", ");
    if (selector.length > 0) {
      try {
        const candidates = doc.querySelectorAll(selector);
        const nearby: HitStackChainNode[] = [];
        for (const el of candidates) {
          const marker = readApprovalMarkerOnElement(el, attrs);
          if (marker.state === "non_approval") continue;
          const rect = readElementRect(el);
          if (rect.width <= 0 && rect.height <= 0) continue;
          nearby.push({
            id: registry.getId(el),
            tagName: el.tagName.toLowerCase(),
            role: el.getAttribute("role") ?? undefined,
            label: readElementLabel(el),
            testId: el.getAttribute("data-testid") ?? undefined,
            approvalMarker: marker.state,
            approvalMarkerAttribute: marker.attribute,
            approvalMarkerValue: marker.value,
            approvalMarkerReason: marker.reason,
            relation: "self",
            rect,
          });
        }
        nearbyApprovalElements = nearby;
      } catch {
        // Ignore query error only when margin scan fails? No — fail closed!
        return {
          point,
          stack,
          complete: false,
          readError: "nearby_approval_scan_failed",
          ...(options.captureId !== undefined ? { captureId: options.captureId } : {}),
          ...(options.expectedTargetId !== undefined
            ? { expectedTargetId: options.expectedTargetId }
            : {}),
          ...(options.expectedCaptureId !== undefined
            ? { expectedCaptureId: options.expectedCaptureId }
            : {}),
          safetyMarginPx,
        };
      }
    }
  }

  return {
    point,
    stack,
    complete: true,
    ...(options.captureId !== undefined ? { captureId: options.captureId } : {}),
    ...(options.expectedTargetId !== undefined
      ? { expectedTargetId: options.expectedTargetId }
      : {}),
    ...(options.expectedCaptureId !== undefined
      ? { expectedCaptureId: options.expectedCaptureId }
      : {}),
    ...(nearbyApprovalElements !== undefined ? { nearbyApprovalElements } : {}),
    ...(safetyMarginPx !== undefined ? { safetyMarginPx } : {}),
  };
}

function isElementVisuallyShown(el: Element): boolean {
  let current: Element | null = el;
  let depth = 0;
  while (current !== null && depth < DEFAULT_MAX_ANCESTRY_DEPTH) {
    depth += 1;
    if (current.hasAttribute("hidden")) return false;
    const style = readComputedStyleSafe(current);
    if (style !== null) {
      const display = style.display.trim().toLowerCase();
      const visibility = style.visibility.trim().toLowerCase();
      if (display === "none" || visibility === "hidden" || visibility === "collapse") {
        return false;
      }
      if (parseOpacity(style.opacity) <= 0) {
        return false;
      }
    }
    const next = nextParentWithRelation(current);
    current = next?.parent ?? null;
  }
  return true;
}

function parseZIndex(el: Element): number {
  const style = readComputedStyleSafe(el);
  const raw = style?.zIndex;
  if (!raw || raw === "auto") return 0;
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) ? n : 0;
}

function collectOpenModalLayers(
  doc: Document,
  attrs: readonly string[],
  registry: ElementIdRegistry,
): ModalLayer[] {
  const selector = [
    '[aria-modal="true"]',
    "dialog[open]",
    '[data-slot="dialog-content"][data-state="open"]',
    '[data-slot="alert-dialog-content"][data-state="open"]',
    '[data-bim-dialog-layer][data-state="open"]',
    '[data-mutiny-dialog-layer][data-state="open"]',
  ].join(", ");

  const seen = new Set<Element>();
  const collected: Array<{ readonly layer: ModalLayer; readonly order: number }> = [];
  let order = 0;

  const candidates = doc.querySelectorAll(selector);
  for (const el of candidates) {
    if (seen.has(el)) continue;
    seen.add(el);

    if (!isElementVisuallyShown(el)) continue;

    // Closed Radix dialog check: skip if `data-state="closed"`, or explicit non-modal `<dialog aria-modal="false">`.
    if (el.getAttribute("data-state")?.trim().toLowerCase() === "closed") {
      continue;
    }
    if (
      el.tagName.toLowerCase() === "dialog" &&
      el.getAttribute("aria-modal")?.trim().toLowerCase() === "false"
    ) {
      continue;
    }

    let kind: ModalLayerKind;
    if (el.tagName.toLowerCase() === "dialog") {
      kind = "html_dialog_modal";
    } else if (
      el.getAttribute("data-slot") === "dialog-content" ||
      el.hasAttribute("data-bim-dialog-layer") ||
      el.hasAttribute("data-mutiny-dialog-layer")
    ) {
      kind = "bim_dialog_layer";
    } else {
      kind = "aria_modal";
    }

    const marker = readApprovalMarkerOnElement(el, attrs);
    const zIndex = parseZIndex(el);

    collected.push({
      order: order++,
      layer: {
        id: registry.getId(el),
        kind,
        open: true,
        isApprovalModal: marker.state === "approval",
        label: readElementLabel(el),
        zIndex,
      },
    });
  }

  // Sort by z-index ascending, preserving DOM order for ties so topmost modal is last.
  collected.sort((a, b) => {
    const za = a.layer.zIndex ?? 0;
    const zb = b.layer.zIndex ?? 0;
    if (za !== zb) return za - zb;
    return a.order - b.order;
  });

  return collected.map((c) => c.layer);
}

function isInsideFirstLegend(el: Element, fieldset: Element): boolean {
  let firstLegend: Element | null = null;
  for (const child of fieldset.children) {
    if (child.tagName.toLowerCase() === "legend") {
      firstLegend = child;
      break;
    }
  }
  if (firstLegend === null) return false;
  return firstLegend === el || firstLegend.contains(el);
}

function isInsideDirectSummary(el: Element, details: Element): boolean {
  for (const child of details.children) {
    if (child.tagName.toLowerCase() === "summary") {
      if (child === el || child.contains(el)) {
        return true;
      }
      break;
    }
  }
  return false;
}

function isAssociatedLabelForTarget(candidate: Element, target: Element): boolean {
  if (candidate.tagName.toLowerCase() !== "label") return false;
  const htmlFor = candidate.getAttribute("for");
  const targetId = target.getAttribute("id");
  if (htmlFor && targetId && htmlFor === targetId) {
    return true;
  }
  return candidate.contains(target);
}

function elementIsTargetOrDescendant(
  candidate: Element,
  target: Element,
): boolean {
  if (candidate === target) return true;
  if (target.contains(candidate)) return true;
  if (isAssociatedLabelForTarget(candidate, target)) return true;

  // Walk shadow hosts upward from candidate to see if candidate lives inside target's shadow tree.
  let current: Element | null = candidate;
  let guard = 0;
  while (current !== null && guard < DEFAULT_MAX_ANCESTRY_DEPTH) {
    guard += 1;
    if (current === target) return true;
    const next = nextParentWithRelation(current);
    current = next?.parent ?? null;
  }
  return false;
}

function isOverflowClipping(value: string | undefined): boolean {
  if (!value) return false;
  const normalized = value.trim().toLowerCase();
  return (
    normalized === "hidden" ||
    normalized === "clip" ||
    normalized === "scroll" ||
    normalized === "auto"
  );
}

/**
 * Read-only in-page DOM probe returning an `ElementReachabilitySnapshot` for `targetEl`.
 *
 * Inspects modal stack, visibility/tab/details/collapsed-panel state, disabled &
 * inert state, scroll-container clips, viewport, and optional hit-point occlusion
 * without clicking or mutating the page.
 */
export function collectElementReachabilityProbe(
  doc: Document,
  targetEl: Element,
  options: DomReachabilityProbeOptions = {},
): ElementReachabilitySnapshot {
  const attrs = approvalMarkerNames(options.approvalMarkerAttrs);
  const maxAncestryDepth = options.maxAncestryDepth ?? DEFAULT_MAX_ANCESTRY_DEPTH;
  const registry = createElementIdRegistry();

  const win = doc.defaultView;
  const viewport: ViewportRect = options.viewport ?? {
    x: 0,
    y: 0,
    width: win && win.innerWidth > 0 ? win.innerWidth : 1024,
    height: win && win.innerHeight > 0 ? win.innerHeight : 768,
  };

  const targetId = registry.getId(targetEl);
  const modalStack = collectOpenModalLayers(doc, attrs, registry);

  const selfMarker = readApprovalMarkerOnElement(targetEl, attrs);
  const { ancestors, complete: ancestryComplete, ancestorElements } =
    walkAncestryChain(targetEl, attrs, registry, maxAncestryDepth);

  // Determine aggregate approval marker across target + ancestors.
  let aggregateApprovalMarker: ApprovalMarkerState = selfMarker.state;
  if (aggregateApprovalMarker !== "approval") {
    for (const anc of ancestors) {
      if (anc.approvalMarker === "approval") {
        aggregateApprovalMarker = "approval";
        break;
      }
      if (anc.approvalMarker === "unknown") {
        aggregateApprovalMarker = "unknown";
      }
    }
  }
  if (!ancestryComplete && aggregateApprovalMarker !== "approval") {
    aggregateApprovalMarker = "unknown";
  }

  const style = readComputedStyleSafe(targetEl);
  const display = style?.display || "block";
  const visibility = style?.visibility || "visible";
  const opacity = parseOpacity(style?.opacity);
  const rect = readElementRect(targetEl);

  let hiddenAttr = targetEl.hasAttribute("hidden");
  let ariaHidden =
    targetEl.getAttribute("aria-hidden")?.trim().toLowerCase() === "true";
  let ancestorHidden = false;
  let inClosedDetails = false;
  let inHiddenTabPanel = false;
  let inCollapsedPanel = false;
  let inDisabledFieldset = false;
  let inert =
    targetEl.hasAttribute("inert") ||
    Boolean((targetEl as HTMLElement).inert === true);
  let ariaDisabled =
    targetEl.getAttribute("aria-disabled")?.trim().toLowerCase() === "true";
  const scrollClips: RectBox[] = [];

  const checkHiddenTabOrCollapsed = (el: Element): void => {
    const role = el.getAttribute("role")?.trim().toLowerCase();
    const dataState = el.getAttribute("data-state")?.trim().toLowerCase();
    if (role === "tabpanel") {
      if (
        el.hasAttribute("hidden") ||
        el.getAttribute("aria-hidden")?.trim().toLowerCase() === "true" ||
        dataState === "inactive" ||
        readComputedStyleSafe(el)?.display.trim().toLowerCase() === "none"
      ) {
        inHiddenTabPanel = true;
      }
    }
    if (
      dataState === "collapsed" ||
      el.getAttribute("data-collapsed")?.trim().toLowerCase() === "true"
    ) {
      inCollapsedPanel = true;
    }
  };

  checkHiddenTabOrCollapsed(targetEl);

  for (const anc of ancestorElements) {
    if (anc.hasAttribute("hidden")) {
      hiddenAttr = true;
    }
    if (anc.getAttribute("aria-hidden")?.trim().toLowerCase() === "true") {
      ariaHidden = true;
    }
    if (anc.hasAttribute("inert") || Boolean((anc as HTMLElement).inert === true)) {
      inert = true;
    }
    if (anc.getAttribute("aria-disabled")?.trim().toLowerCase() === "true") {
      ariaDisabled = true;
    }

    const ancTag = anc.tagName.toLowerCase();
    if (ancTag === "details" && !anc.hasAttribute("open")) {
      if (!isInsideDirectSummary(targetEl, anc)) {
        inClosedDetails = true;
      }
    }
    if (ancTag === "fieldset" && anc.hasAttribute("disabled")) {
      if (!isInsideFirstLegend(targetEl, anc)) {
        inDisabledFieldset = true;
      }
    }

    checkHiddenTabOrCollapsed(anc);

    const ancStyle = readComputedStyleSafe(anc);
    if (ancStyle !== null) {
      const ancDisplay = ancStyle.display.trim().toLowerCase();
      const ancVis = ancStyle.visibility.trim().toLowerCase();
      if (
        ancDisplay === "none" ||
        ancVis === "hidden" ||
        ancVis === "collapse" ||
        parseOpacity(ancStyle.opacity) <= 0
      ) {
        ancestorHidden = true;
      }
      if (
        isOverflowClipping(ancStyle.overflow) ||
        isOverflowClipping(ancStyle.overflowX) ||
        isOverflowClipping(ancStyle.overflowY)
      ) {
        const clipRect = readElementRect(anc);
        if (clipRect.width > 0 || clipRect.height > 0) {
          scrollClips.push(clipRect);
        }
      }
    }
  }

  const disabled =
    targetEl.hasAttribute("disabled") ||
    Boolean((targetEl as HTMLButtonElement).disabled === true);

  const ancestorIds = ancestors.map((a) => a.id);

  // Optional live hit-test at the target's visible center when `elementsFromPoint` is available.
  let hitTest: ReachabilityHitTest | undefined;
  const efp =
    options.elementsFromPoint !== undefined
      ? options.elementsFromPoint
      : typeof doc.elementsFromPoint === "function"
        ? (x: number, y: number) => doc.elementsFromPoint(x, y)
        : undefined;

  const clipped = clipRectToContainers(rect, scrollClips);
  const viewportBox: RectBox = {
    x: viewport.x ?? 0,
    y: viewport.y ?? 0,
    width: viewport.width,
    height: viewport.height,
  };
  const visible = clipped ? intersectRects(clipped, viewportBox) : null;

  if (efp !== undefined && visible !== null) {
    const cx = visible.x + visible.width / 2;
    const cy = visible.y + visible.height / 2;
    try {
      const hits = efp(cx, cy);
      const blockingOccluders: string[] = [];
      let topBlocking: Element | undefined;

      for (const hit of hits) {
        const hitStyle = readComputedStyleSafe(hit);
        const pe = hitStyle?.pointerEvents?.trim().toLowerCase();
        if (pe === "none") {
          // Click passes through pointer-events: none (approval checks still inspect it separately).
          continue;
        }
        topBlocking ??= hit;
        if (elementIsTargetOrDescendant(hit, targetEl)) {
          break;
        }
        blockingOccluders.push(registry.getId(hit));
      }

      const hitsTarget =
        topBlocking !== undefined &&
        elementIsTargetOrDescendant(topBlocking, targetEl);

      hitTest = {
        point: { x: cx, y: cy },
        complete: true,
        topElementId: topBlocking ? registry.getId(topBlocking) : undefined,
        hitsTargetOrDescendant: hitsTarget,
        occludingElementIds: hitsTarget ? [] : blockingOccluders,
      };
    } catch (err) {
      hitTest = {
        point: { x: cx, y: cy },
        complete: false,
        readError: err instanceof Error ? err.message : String(err),
        hitsTargetOrDescendant: false,
      };
    }
  } else if (options.requireHitTest && visible !== null) {
    hitTest = {
      point: {
        x: visible.x + visible.width / 2,
        y: visible.y + visible.height / 2,
      },
      complete: false,
      readError: "elementsFromPoint_unavailable",
      hitsTargetOrDescendant: false,
    };
  }

  return {
    target: {
      id: targetId,
      tagName: targetEl.tagName.toLowerCase(),
      role: targetEl.getAttribute("role") ?? undefined,
      label: readElementLabel(targetEl),
      connected: targetEl.isConnected,
      evidenceComplete: ancestryComplete,
      approvalMarker: aggregateApprovalMarker,
      rect,
      display,
      visibility,
      opacity,
      disabled,
      ariaDisabled,
      inert,
      inDisabledFieldset,
      hiddenAttr,
      ariaHidden,
      ancestorHidden,
      inClosedDetails,
      inHiddenTabPanel,
      inCollapsedPanel,
      ancestorIds,
      scrollClips,
      ...(hitTest !== undefined ? { hitTest } : {}),
    },
    modalStack,
    viewport,
    options: {
      ...(options.actionKind !== undefined ? { actionKind: options.actionKind } : {}),
      ...(options.requireHitTest !== undefined
        ? { requireHitTest: options.requireHitTest }
        : {}),
    },
  };
}
