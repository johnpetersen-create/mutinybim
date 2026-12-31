// SPDX-License-Identifier: Apache-2.0
/**
 * Desktop computer-use grounding ladder runner, bounded UIA raw-view walker,
 * and pre-click point probe ("What is at this point?") (#3528).
 *
 * Implements the ordered 4-rung lookup ladder:
 *   1. `uia`              — default UI Automation control view
 *   2. `uia_raw`          — bounded raw-view walk (strict depth, node & duration limits)
 *   3. `ocr`              — targeted local-only OCR on a bounded window crop
 *   4. `screenshot_point` — visual fallback only when higher rungs fail, with mandatory
 *                           `fallback_from`, `fallback_reason`, and optional point probe
 *
 * Every transition is validated through `validateGroundingTransition` and
 * `groundingTraceEntrySchema` from `tools/ui/grounding-source.ts`.
 */

import { z } from "zod";
import {
  groundingTraceEntrySchema,
  probeElementAtPointSchema,
  validateGroundingTransition,
  type FallbackReason,
  type GroundingSource,
  type GroundingTraceEntry,
  type ProbeElementAtPoint,
  type RungAttempt,
  type UntrustedOcrObservation,
} from "./grounding-source";
import {
  DEFAULT_OCR_LANGUAGE_TAG,
  clampCropToBounds,
  findOcrLabelMatches,
  rectCenter,
  screenRectSchema,
  type LocalOcrEngine,
  type OcrCropRequest,
  type ScreenPoint,
  type ScreenRect,
} from "./local-ocr-adapter";

export const DEFAULT_RAW_VIEW_MAX_DEPTH = 8;
export const DEFAULT_RAW_VIEW_MAX_NODES = 500;
export const DEFAULT_RAW_VIEW_MAX_DURATION_MS = 250;

export const DEFAULT_PROBE_CROP_WIDTH = 160;
export const DEFAULT_PROBE_CROP_HEIGHT = 48;

const CONTAINER_ONLY_CONTROL_TYPES: ReadonlySet<string> = new Set([
  "window",
  "pane",
  "document",
  "group",
  "custom",
]);

const ACTIONABLE_CONTROL_TYPES: ReadonlySet<string> = new Set([
  "button",
  "checkbox",
  "combobox",
  "edit",
  "hyperlink",
  "listitem",
  "menuitem",
  "radiobutton",
  "slider",
  "splitbutton",
  "tabitem",
  "treeitem",
]);

export interface UiaNode {
  readonly id: string;
  readonly controlType: string;
  readonly name?: string | undefined;
  readonly automationId?: string | undefined;
  readonly isActionable?: boolean | undefined;
  readonly isEnabled?: boolean | undefined;
  readonly patterns?: readonly string[] | undefined;
  readonly boundingRect?: ScreenRect | undefined;
  readonly children?: readonly UiaNode[] | undefined;
}

export interface RawViewWalkLimits {
  readonly maxDepth: number;
  readonly maxNodes: number;
  readonly maxDurationMs: number;
}

export const rawViewWalkLimitsSchema: z.ZodType<RawViewWalkLimits> = z.looseObject({
  maxDepth: z.number().int().min(0).max(64),
  maxNodes: z.number().int().min(1).max(10_000),
  maxDurationMs: z.number().finite().positive().max(10_000),
});

export interface TargetMatchCriteria {
  readonly label?: string | undefined;
  readonly automationId?: string | undefined;
  readonly controlTypes?: readonly string[] | undefined;
  readonly requireActionable?: boolean | undefined;
}

export interface RawViewCandidate {
  readonly node: UiaNode;
  readonly depth: number;
  readonly path: readonly string[];
  readonly center?: ScreenPoint | undefined;
}

export interface RawViewWalkResult {
  readonly matches: readonly RawViewCandidate[];
  readonly nodesVisited: number;
  readonly maxDepthReached: number;
  readonly durationMs: number;
  readonly truncated: boolean;
  readonly depthLimited: boolean;
  readonly nodeLimited: boolean;
  readonly timeLimited: boolean;
  readonly fallbackReason?: FallbackReason | undefined;
}

export interface WalkRawViewOptions {
  readonly limits?: Partial<RawViewWalkLimits> | undefined;
  readonly getChildren?: ((node: UiaNode) => readonly UiaNode[]) | undefined;
  readonly now?: (() => number) | undefined;
  readonly stopOnFirstMatch?: boolean | undefined;
}

/** Determines whether a UIA node is actionable based on explicit metadata, patterns, or control type. */
export function isActionableUiaNode(node: UiaNode): boolean {
  if (node.isEnabled === false) {
    return false;
  }
  if (node.isActionable !== undefined) {
    return node.isActionable;
  }
  if (node.patterns !== undefined && node.patterns.length > 0) {
    return true;
  }
  return ACTIONABLE_CONTROL_TYPES.has(node.controlType.toLowerCase());
}

function normalizeLabel(value: string): string {
  return value.trim().replace(/\s+/g, " ").toLowerCase();
}

function matchesUiaNode(node: UiaNode, criteria: TargetMatchCriteria): boolean {
  const requireActionable = criteria.requireActionable ?? true;
  if (requireActionable && !isActionableUiaNode(node)) {
    return false;
  }
  if (criteria.controlTypes !== undefined && criteria.controlTypes.length > 0) {
    const ct = node.controlType.toLowerCase();
    const allowed = criteria.controlTypes.some((allowedType) => allowedType.toLowerCase() === ct);
    if (!allowed) {
      return false;
    }
  }
  if (criteria.automationId !== undefined) {
    if (node.automationId !== criteria.automationId) {
      return false;
    }
  }
  if (criteria.label !== undefined) {
    const nodeName = node.name ?? "";
    if (normalizeLabel(nodeName) !== normalizeLabel(criteria.label)) {
      return false;
    }
  }
  return criteria.automationId !== undefined || criteria.label !== undefined;
}

/**
 * Bounded breadth-first walk over a UI Automation raw-view tree.
 * Enforces strict `maxDepth`, `maxNodes`, and `maxDurationMs` limits plus cycle
 * protection, returning deterministic candidate matches and truncation flags.
 */
export function walkRawViewTree(
  root: UiaNode | null | undefined,
  criteria: TargetMatchCriteria,
  options?: WalkRawViewOptions,
): RawViewWalkResult {
  const limits = rawViewWalkLimitsSchema.parse({
    maxDepth: options?.limits?.maxDepth ?? DEFAULT_RAW_VIEW_MAX_DEPTH,
    maxNodes: options?.limits?.maxNodes ?? DEFAULT_RAW_VIEW_MAX_NODES,
    maxDurationMs: options?.limits?.maxDurationMs ?? DEFAULT_RAW_VIEW_MAX_DURATION_MS,
  });

  const now = options?.now ?? (() => Date.now());
  const getChildren = options?.getChildren ?? ((node: UiaNode) => node.children ?? []);
  const stopOnFirstMatch = options?.stopOnFirstMatch ?? false;
  const startedAt = now();

  if (root === null || root === undefined) {
    return {
      matches: [],
      nodesVisited: 0,
      maxDepthReached: 0,
      durationMs: Math.max(0, now() - startedAt),
      truncated: false,
      depthLimited: false,
      nodeLimited: false,
      timeLimited: false,
      fallbackReason: "raw_view_no_match",
    };
  }

  interface QueueItem {
    readonly node: UiaNode;
    readonly depth: number;
    readonly path: readonly string[];
  }

  const queue: QueueItem[] = [{ node: root, depth: 0, path: [root.id] }];
  const visitedIds = new Set<string>([root.id]);
  const matches: RawViewCandidate[] = [];

  let head = 0;
  let nodesVisited = 0;
  let maxDepthReached = 0;
  let depthLimited = false;
  let nodeLimited = false;
  let timeLimited = false;

  while (head < queue.length) {
    const elapsed = now() - startedAt;
    if (elapsed >= limits.maxDurationMs) {
      timeLimited = true;
      break;
    }

    if (nodesVisited >= limits.maxNodes) {
      nodeLimited = true;
      break;
    }

    const current = queue[head];
    head += 1;
    if (current === undefined) {
      break;
    }

    nodesVisited += 1;
    if (current.depth > maxDepthReached) {
      maxDepthReached = current.depth;
    }

    if (matchesUiaNode(current.node, criteria)) {
      matches.push({
        node: current.node,
        depth: current.depth,
        path: current.path,
        ...(current.node.boundingRect !== undefined
          ? { center: rectCenter(current.node.boundingRect) }
          : {}),
      });
      if (stopOnFirstMatch) {
        break;
      }
    }

    const children = getChildren(current.node);
    if (children.length === 0) {
      continue;
    }

    if (current.depth >= limits.maxDepth) {
      depthLimited = true;
      continue;
    }

    for (const child of children) {
      if (visitedIds.has(child.id)) {
        continue;
      }
      visitedIds.add(child.id);
      queue.push({
        node: child,
        depth: current.depth + 1,
        path: [...current.path, child.id],
      });
    }
  }

  const durationMs = Math.max(0, now() - startedAt);
  const truncated = depthLimited || nodeLimited || timeLimited;

  let fallbackReason: FallbackReason | undefined;
  if (matches.length === 0) {
    if (timeLimited) {
      fallbackReason = "uia_timeout";
    } else if (depthLimited || nodeLimited) {
      fallbackReason = "uia_depth_limit";
    } else {
      fallbackReason = "raw_view_no_match";
    }
  }

  return {
    matches,
    nodesVisited,
    maxDepthReached,
    durationMs,
    truncated,
    depthLimited,
    nodeLimited,
    timeLimited,
    ...(fallbackReason !== undefined ? { fallbackReason } : {}),
  };
}

export interface PointElementInfo {
  readonly controlType?: string | undefined;
  readonly automationId?: string | undefined;
  readonly name?: string | undefined;
  readonly isActionable?: boolean | undefined;
  readonly boundingRect?: ScreenRect | undefined;
}

export const pointElementInfoSchema: z.ZodType<PointElementInfo> = z.looseObject({
  controlType: z.string().min(1).optional(),
  automationId: z.string().min(1).optional(),
  name: z.string().optional(),
  isActionable: z.boolean().optional(),
  boundingRect: screenRectSchema.optional(),
});

export type PointElementProvider = (
  x: number,
  y: number,
) => PointElementInfo | null | Promise<PointElementInfo | null>;

export interface ProbePointRequest {
  readonly x: number;
  readonly y: number;
  readonly imagePath?: string | undefined;
  readonly cropWidth?: number | undefined;
  readonly cropHeight?: number | undefined;
  readonly windowBounds?: ScreenRect | undefined;
  readonly languageTag?: string | undefined;
  readonly cropLabel?: string | undefined;
}

export interface ProbePointProviders {
  readonly elementFromPoint?: PointElementProvider | undefined;
  readonly ocrEngine?: LocalOcrEngine | undefined;
}

export interface ProbePointResult {
  readonly probe: ProbeElementAtPoint;
  readonly elementAtPoint: PointElementInfo | null;
  readonly crop: ScreenRect;
  readonly ocrStatus: "ok" | "unavailable" | "skipped";
  readonly ocrObservation?: UntrustedOcrObservation | undefined;
  readonly ocrFallbackReason?: FallbackReason | undefined;
  readonly localOnly: true;
  readonly isProofOfAction: false;
}

/**
 * Implements Proposal Item 4 ("What is at this point?"):
 * combines `AutomationElement.FromPoint` (via `elementFromPoint`) with targeted
 * local-only OCR of a small bounded crop centered at `(x, y)` before clicking
 * a raw `screenshot_point`.
 *
 * Always validates the resulting `ProbeElementAtPoint` against `probeElementAtPointSchema`
 * and guarantees `isProofOfAction: false`, `localOnly: true`, and wrapped untrusted OCR text.
 */
export async function probePointBeforeClick(
  request: ProbePointRequest,
  providers: ProbePointProviders,
): Promise<ProbePointResult> {
  if (!Number.isFinite(request.x) || !Number.isFinite(request.y)) {
    throw new RangeError("probePointBeforeClick coordinates (x, y) must be finite numbers.");
  }

  const cropWidth = Math.min(640, Math.max(16, request.cropWidth ?? DEFAULT_PROBE_CROP_WIDTH));
  const cropHeight = Math.min(240, Math.max(16, request.cropHeight ?? DEFAULT_PROBE_CROP_HEIGHT));
  const rawCrop: ScreenRect = {
    x: request.x - cropWidth / 2,
    y: request.y - cropHeight / 2,
    width: cropWidth,
    height: cropHeight,
  };
  const crop =
    request.windowBounds !== undefined
      ? clampCropToBounds(rawCrop, request.windowBounds) ?? rawCrop
      : rawCrop;

  let elementAtPoint: PointElementInfo | null = null;
  if (providers.elementFromPoint !== undefined) {
    const rawElement = await providers.elementFromPoint(request.x, request.y);
    if (rawElement !== null) {
      const parsedElement = pointElementInfoSchema.safeParse(rawElement);
      if (!parsedElement.success) {
        const detail = parsedElement.error.issues
          .map((issue) => `${issue.path.join(".") || "<root>"}: ${issue.message}`)
          .join("; ");
        throw new Error(`Invalid elementFromPoint response: ${detail}`);
      }
      elementAtPoint = parsedElement.data;
    }
  }

  let ocrStatus: "ok" | "unavailable" | "skipped" = "skipped";
  let ocrObservation: UntrustedOcrObservation | undefined;
  let ocrFallbackReason: FallbackReason | undefined;

  if (providers.ocrEngine !== undefined && request.imagePath !== undefined) {
    const ocrResult = await providers.ocrEngine.recognizeCrop({
      imagePath: request.imagePath,
      crop,
      ...(request.windowBounds !== undefined ? { windowBounds: request.windowBounds } : {}),
      languageTag: request.languageTag ?? DEFAULT_OCR_LANGUAGE_TAG,
      cropLabel: request.cropLabel ?? `point-probe-${Math.round(request.x)}x${Math.round(request.y)}`,
    });
    if (ocrResult.ok) {
      ocrStatus = "ok";
      ocrObservation = ocrResult.observation;
    } else {
      ocrStatus = "unavailable";
      ocrFallbackReason = ocrResult.fallbackReason;
    }
  }

  const probe = probeElementAtPointSchema.parse({
    x: request.x,
    y: request.y,
    ...(elementAtPoint?.controlType !== undefined
      ? { controlType: elementAtPoint.controlType }
      : {}),
    ...(elementAtPoint?.automationId !== undefined
      ? { automationId: elementAtPoint.automationId }
      : {}),
    ...(ocrObservation !== undefined ? { ocrUntrustedTextDigest: ocrObservation.digest } : {}),
    isProofOfAction: false,
  });

  return {
    probe,
    elementAtPoint,
    crop,
    ocrStatus,
    ...(ocrObservation !== undefined ? { ocrObservation } : {}),
    ...(ocrFallbackReason !== undefined ? { ocrFallbackReason } : {}),
    localOnly: true,
    isProofOfAction: false,
  };
}

export interface DesktopTargetQuery {
  readonly step: number;
  readonly action: string;
  readonly label?: string | undefined;
  readonly automationId?: string | undefined;
  readonly controlTypes?: readonly string[] | undefined;
  readonly windowCrop?: OcrCropRequest | undefined;
  readonly screenshotFallbackPoint?: ScreenPoint | undefined;
  readonly rawViewLimits?: Partial<RawViewWalkLimits> | undefined;
  readonly timestamp?: string | undefined;
}

export interface DesktopGroundingProviders {
  readonly controlViewRoot?: UiaNode | null | undefined;
  readonly rawViewRoot?: UiaNode | null | undefined;
  readonly getControlViewChildren?: ((node: UiaNode) => readonly UiaNode[]) | undefined;
  readonly getRawViewChildren?: ((node: UiaNode) => readonly UiaNode[]) | undefined;
  readonly ocrEngine?: LocalOcrEngine | undefined;
  readonly elementFromPoint?: PointElementProvider | undefined;
  readonly now?: (() => number) | undefined;
}

export interface DesktopGroundingSuccess {
  readonly resolved: true;
  readonly source: GroundingSource;
  readonly traceEntry: GroundingTraceEntry;
  readonly matchedNode?: UiaNode | undefined;
  readonly screenBox?: ScreenRect | undefined;
  readonly targetPoint?: ScreenPoint | undefined;
  readonly rawViewWalk?: RawViewWalkResult | undefined;
  readonly ocrObservation?: UntrustedOcrObservation | undefined;
  readonly pointProbe?: ProbePointResult | undefined;
}

export interface DesktopGroundingFailure {
  readonly resolved: false;
  readonly rungAttempts: readonly RungAttempt[];
  readonly lastFallbackFrom: GroundingSource;
  readonly lastFallbackReason: FallbackReason;
  readonly rawViewWalk?: RawViewWalkResult | undefined;
  readonly message: string;
}

export type DesktopGroundingResolution = DesktopGroundingSuccess | DesktopGroundingFailure;

interface ControlViewInspection {
  readonly match: RawViewCandidate | null;
  readonly nodesVisited: number;
  readonly maxDepthReached: number;
  readonly durationMs: number;
  readonly missReason?: FallbackReason | undefined;
}

function inspectControlView(
  root: UiaNode | null | undefined,
  criteria: TargetMatchCriteria,
  options?: {
    getChildren?: ((node: UiaNode) => readonly UiaNode[]) | undefined;
    now?: (() => number) | undefined;
  },
): ControlViewInspection {
  const now = options?.now ?? (() => Date.now());
  const getChildren = options?.getChildren ?? ((node: UiaNode) => node.children ?? []);
  const startedAt = now();

  if (root === null || root === undefined) {
    return {
      match: null,
      nodesVisited: 0,
      maxDepthReached: 0,
      durationMs: Math.max(0, now() - startedAt),
      missReason: "control_view_empty",
    };
  }

  const queue: Array<{ node: UiaNode; depth: number; path: readonly string[] }> = [
    { node: root, depth: 0, path: [root.id] },
  ];
  const visited = new Set<string>([root.id]);
  let head = 0;
  let nodesVisited = 0;
  let maxDepthReached = 0;
  let actionableCount = 0;
  let nonContainerCount = 0;
  let sawCustomControl = false;

  while (head < queue.length) {
    const current = queue[head];
    head += 1;
    if (current === undefined) break;

    nodesVisited += 1;
    if (current.depth > maxDepthReached) {
      maxDepthReached = current.depth;
    }

    const ctLower = current.node.controlType.toLowerCase();
    if (ctLower === "custom") {
      sawCustomControl = true;
    }
    if (!CONTAINER_ONLY_CONTROL_TYPES.has(ctLower)) {
      nonContainerCount += 1;
    }
    if (isActionableUiaNode(current.node)) {
      actionableCount += 1;
    }

    if (matchesUiaNode(current.node, criteria)) {
      return {
        match: {
          node: current.node,
          depth: current.depth,
          path: current.path,
          ...(current.node.boundingRect !== undefined
            ? { center: rectCenter(current.node.boundingRect) }
            : {}),
        },
        nodesVisited,
        maxDepthReached,
        durationMs: Math.max(0, now() - startedAt),
      };
    }

    for (const child of getChildren(current.node)) {
      if (visited.has(child.id)) continue;
      visited.add(child.id);
      queue.push({
        node: child,
        depth: current.depth + 1,
        path: [...current.path, child.id],
      });
    }
  }

  const durationMs = Math.max(0, now() - startedAt);
  let missReason: FallbackReason;
  if (nodesVisited <= 1 && getChildren(root).length === 0) {
    missReason = "control_view_empty";
  } else if (actionableCount === 0 && nonContainerCount === 0) {
    missReason = sawCustomControl ? "custom_drawn_control" : "pane_only_host";
  } else {
    missReason = "no_actionable_children";
  }

  return {
    match: null,
    nodesVisited,
    maxDepthReached,
    durationMs,
    missReason,
  };
}

function buildValidatedTraceEntry(input: {
  readonly step: number;
  readonly action: string;
  readonly source: GroundingSource;
  readonly fallback_from?: GroundingSource | undefined;
  readonly fallback_reason?: FallbackReason | undefined;
  readonly rungAttempts: readonly RungAttempt[];
  readonly probeElementAtPoint?: ProbeElementAtPoint | undefined;
  readonly ocrUntrustedTextDigest?: string | undefined;
  readonly targetLabel?: string | undefined;
  readonly timestamp?: string | undefined;
}): GroundingTraceEntry {
  const transition = validateGroundingTransition({
    source: input.source,
    fallback_from: input.fallback_from,
    fallback_reason: input.fallback_reason,
  });
  if (!transition.ok) {
    const detail = transition.issues.map((issue) => `${issue.field}: ${issue.message}`).join("; ");
    throw new Error(`Grounding ladder transition invariant violated: ${detail}`);
  }

  return groundingTraceEntrySchema.parse({
    step: input.step,
    action: input.action,
    source: input.source,
    ...(input.fallback_from !== undefined ? { fallback_from: input.fallback_from } : {}),
    ...(input.fallback_reason !== undefined ? { fallback_reason: input.fallback_reason } : {}),
    rungAttempts: input.rungAttempts,
    ...(input.probeElementAtPoint !== undefined
      ? { probeElementAtPoint: input.probeElementAtPoint }
      : {}),
    ...(input.ocrUntrustedTextDigest !== undefined
      ? { ocrUntrustedTextDigest: input.ocrUntrustedTextDigest }
      : {}),
    ...(input.targetLabel !== undefined ? { targetLabel: input.targetLabel } : {}),
    ...(input.timestamp !== undefined ? { timestamp: input.timestamp } : {}),
  });
}

/**
 * Executes the strict 4-rung desktop grounding ladder:
 *   1. `uia` (control view)
 *   2. `uia_raw` (bounded raw-view walk)
 *   3. `ocr` (targeted local-only OCR on a bounded window crop)
 *   4. `screenshot_point` (visual fallback with mandatory reason and optional point probe)
 *
 * Never silently skips a rung: every drop records a `RungAttempt` and validates the
 * resulting `GroundingTraceEntry` through `validateGroundingTransition` and
 * `groundingTraceEntrySchema`.
 */
export async function resolveDesktopTarget(
  query: DesktopTargetQuery,
  providers: DesktopGroundingProviders,
): Promise<DesktopGroundingResolution> {
  const now = providers.now ?? (() => Date.now());
  const rungAttempts: RungAttempt[] = [];
  const criteria: TargetMatchCriteria = {
    label: query.label,
    automationId: query.automationId,
    controlTypes: query.controlTypes,
    requireActionable: true,
  };

  // --- Rung 1: Default UI Automation Control View (`uia`) ---
  const uiaResult = inspectControlView(providers.controlViewRoot, criteria, {
    getChildren: providers.getControlViewChildren,
    now,
  });

  if (uiaResult.match !== null) {
    rungAttempts.push({
      source: "uia",
      outcome: "matched",
      durationMs: uiaResult.durationMs,
      nodesVisited: uiaResult.nodesVisited,
      maxDepthReached: uiaResult.maxDepthReached,
    });
    const traceEntry = buildValidatedTraceEntry({
      step: query.step,
      action: query.action,
      source: "uia",
      rungAttempts,
      targetLabel: query.label,
      timestamp: query.timestamp,
    });
    return {
      resolved: true,
      source: "uia",
      traceEntry,
      matchedNode: uiaResult.match.node,
      ...(uiaResult.match.node.boundingRect !== undefined
        ? { screenBox: uiaResult.match.node.boundingRect }
        : {}),
      ...(uiaResult.match.center !== undefined ? { targetPoint: uiaResult.match.center } : {}),
    };
  }

  const uiaMissReason: FallbackReason = uiaResult.missReason ?? "no_actionable_children";
  rungAttempts.push({
    source: "uia",
    outcome: "missed",
    reason: uiaMissReason,
    durationMs: uiaResult.durationMs,
    nodesVisited: uiaResult.nodesVisited,
    maxDepthReached: uiaResult.maxDepthReached,
  });

  // --- Rung 2: Bounded UI Automation Raw View Walk (`uia_raw`) ---
  const rawWalk = walkRawViewTree(providers.rawViewRoot, criteria, {
    limits: query.rawViewLimits,
    getChildren: providers.getRawViewChildren,
    now,
    stopOnFirstMatch: true,
  });

  const firstRawMatch = rawWalk.matches[0];
  if (firstRawMatch !== undefined) {
    rungAttempts.push({
      source: "uia_raw",
      outcome: "matched",
      durationMs: rawWalk.durationMs,
      nodesVisited: rawWalk.nodesVisited,
      maxDepthReached: rawWalk.maxDepthReached,
    });
    const traceEntry = buildValidatedTraceEntry({
      step: query.step,
      action: query.action,
      source: "uia_raw",
      fallback_from: "uia",
      fallback_reason: uiaMissReason,
      rungAttempts,
      targetLabel: query.label,
      timestamp: query.timestamp,
    });
    return {
      resolved: true,
      source: "uia_raw",
      traceEntry,
      matchedNode: firstRawMatch.node,
      ...(firstRawMatch.node.boundingRect !== undefined
        ? { screenBox: firstRawMatch.node.boundingRect }
        : {}),
      ...(firstRawMatch.center !== undefined ? { targetPoint: firstRawMatch.center } : {}),
      rawViewWalk: rawWalk,
    };
  }

  const rawMissReason: FallbackReason = rawWalk.fallbackReason ?? "raw_view_no_match";
  rungAttempts.push({
    source: "uia_raw",
    outcome: rawWalk.timeLimited ? "timeout" : "missed",
    reason: rawMissReason,
    durationMs: rawWalk.durationMs,
    nodesVisited: rawWalk.nodesVisited,
    maxDepthReached: rawWalk.maxDepthReached,
  });

  // --- Rung 3: Targeted Local-Only OCR (`ocr`) ---
  let screenshotFallbackFrom: GroundingSource = "uia_raw";
  let screenshotFallbackReason: FallbackReason = "ocr_pack_unavailable";

  if (
    providers.ocrEngine !== undefined &&
    query.windowCrop !== undefined &&
    query.label !== undefined &&
    query.label.trim().length > 0
  ) {
    const ocrResult = await providers.ocrEngine.recognizeCrop(query.windowCrop);
    if (!ocrResult.ok) {
      rungAttempts.push({
        source: "ocr",
        outcome: ocrResult.fallbackReason === "ocr_pack_unavailable" ? "unavailable" : "missed",
        reason: ocrResult.fallbackReason,
        durationMs: ocrResult.durationMs,
      });
      screenshotFallbackFrom =
        ocrResult.fallbackReason === "ocr_pack_unavailable" ? "uia_raw" : "ocr";
      screenshotFallbackReason = ocrResult.fallbackReason;
    } else {
      const labelMatches = findOcrLabelMatches(ocrResult, query.label);
      if (labelMatches.length === 1) {
        const hit = labelMatches[0];
        if (hit !== undefined) {
          rungAttempts.push({
            source: "ocr",
            outcome: "matched",
            durationMs: ocrResult.durationMs,
          });
          const traceEntry = buildValidatedTraceEntry({
            step: query.step,
            action: query.action,
            source: "ocr",
            fallback_from: "uia_raw",
            fallback_reason: rawMissReason,
            rungAttempts,
            ocrUntrustedTextDigest: ocrResult.observation.digest,
            targetLabel: query.label,
            timestamp: query.timestamp,
          });
          return {
            resolved: true,
            source: "ocr",
            traceEntry,
            screenBox: hit.screenBox,
            targetPoint: hit.center,
            rawViewWalk: rawWalk,
            ocrObservation: ocrResult.observation,
          };
        }
      }

      const ocrMissReason: FallbackReason =
        labelMatches.length > 1 ? "ocr_ambiguous" : "ocr_no_match";
      rungAttempts.push({
        source: "ocr",
        outcome: "missed",
        reason: ocrMissReason,
        durationMs: ocrResult.durationMs,
      });
      screenshotFallbackFrom = "ocr";
      screenshotFallbackReason = ocrMissReason;
    }
  } else {
    rungAttempts.push({
      source: "ocr",
      outcome: "unavailable",
      reason: "ocr_pack_unavailable",
      durationMs: 0,
    });
    screenshotFallbackFrom = "uia_raw";
    screenshotFallbackReason = "ocr_pack_unavailable";
  }

  // --- Rung 4: Visual Fallback (`screenshot_point`) ---
  if (query.screenshotFallbackPoint === undefined) {
    return {
      resolved: false,
      rungAttempts,
      lastFallbackFrom: screenshotFallbackFrom,
      lastFallbackReason: screenshotFallbackReason,
      rawViewWalk: rawWalk,
      message: `Unable to ground target "${query.label ?? query.automationId ?? "<unnamed>"}" via uia, uia_raw, or ocr, and no screenshot_point candidate was supplied.`,
    };
  }

  let pointProbe: ProbePointResult | undefined;
  if (providers.elementFromPoint !== undefined || providers.ocrEngine !== undefined) {
    pointProbe = await probePointBeforeClick(
      {
        x: query.screenshotFallbackPoint.x,
        y: query.screenshotFallbackPoint.y,
        ...(query.windowCrop?.imagePath !== undefined
          ? { imagePath: query.windowCrop.imagePath }
          : {}),
        ...(query.windowCrop?.windowBounds !== undefined
          ? { windowBounds: query.windowCrop.windowBounds }
          : {}),
        ...(query.windowCrop?.languageTag !== undefined
          ? { languageTag: query.windowCrop.languageTag }
          : {}),
      },
      {
        elementFromPoint: providers.elementFromPoint,
        ocrEngine: providers.ocrEngine,
      },
    );
  }

  rungAttempts.push({
    source: "screenshot_point",
    outcome: "matched",
    durationMs: 0,
  });

  const traceEntry = buildValidatedTraceEntry({
    step: query.step,
    action: query.action,
    source: "screenshot_point",
    fallback_from: screenshotFallbackFrom,
    fallback_reason: screenshotFallbackReason,
    rungAttempts,
    ...(pointProbe !== undefined ? { probeElementAtPoint: pointProbe.probe } : {}),
    ...(pointProbe?.ocrObservation !== undefined
      ? { ocrUntrustedTextDigest: pointProbe.ocrObservation.digest }
      : {}),
    targetLabel: query.label,
    timestamp: query.timestamp,
  });

  return {
    resolved: true,
    source: "screenshot_point",
    traceEntry,
    targetPoint: query.screenshotFallbackPoint,
    rawViewWalk: rawWalk,
    ...(pointProbe?.ocrObservation !== undefined
      ? { ocrObservation: pointProbe.ocrObservation }
      : {}),
    ...(pointProbe !== undefined ? { pointProbe } : {}),
  };
}
