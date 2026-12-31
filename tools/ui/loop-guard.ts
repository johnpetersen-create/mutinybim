// SPDX-License-Identifier: Apache-2.0
import {
  canonicalBytes,
  parseContentDigest,
  sha384Digest,
  type ContentDigest,
} from "@permitzip/bim-authorship";
import { z } from "zod";

const TIME_PLACEHOLDER = "<TIME>";

// Order matters: match full ISO timestamps before standalone clock times,
// and match 12h AM/PM & HH:MM:SS before bare 24h HH:MM.
const ISO_TIMESTAMP_RE =
  /\b\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])[T ](?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,9})?)?(?:Z|[+-](?:[01]\d|2[0-3])(?::?[0-5]\d)?|\s*(?:UTC|GMT))?(?![\w:])/gi;

const CLOCK_12H_RE =
  /(?<![\w:])(?:1[0-2]|0?[1-9]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?\s*(?:a\.?m\.?|p\.?m\.?)(?![\w])/gi;

const CLOCK_24H_WITH_SECONDS_RE =
  /(?<![\w:])(?:[01]?\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,6})?(?:\s*(?:UTC|GMT|[ECMP][DS]T))?(?![\w:])/gi;

// Require a two-digit 24h hour (00-23) and skip explicit drawing/slope ratios
// so AEC scales like "1:50", "1:20", "1:100", or "pitch 12:12" are preserved.
const CLOCK_24H_SHORT_RE =
  /(?<!\b(?:scale|ratio|slope|pitch)\s+)(?<![\w:])(?:[01]\d|2[0-3]):[0-5]\d(?:\s*(?:UTC|GMT|[ECMP][DS]T))?(?![\w:])/gi;

const RELATIVE_JUST_NOW_RE = /\bjust\s+now\b/gi;
const RELATIVE_AGO_RE =
  /\b(?:\d+|a|an)\s*(?:s|sec|secs|second|seconds|m|min|mins|minute|minutes|h|hr|hrs|hour|hours)\s+ago\b/gi;

/**
 * CNSA 2.0 content digest validator (`sha384:<96 hex>` or `sha512:<128 hex>`).
 * Refuses `md5`, `sha1`, `sha256`, and unprefixed bare hashes.
 */
export const Cnsa2ContentDigestSchema = z
  .string()
  .refine(
    (value): value is ContentDigest => {
      const parsed = parseContentDigest(value);
      return parsed !== null && (parsed.alg === "sha384" || parsed.alg === "sha512");
    },
    { message: "Expected a CNSA 2.0 content digest (sha384:<96 hex> or sha512:<128 hex>)." },
  );

export const ScreenSignatureInputSchema = z
  .object({
    accessibilitySummary: z.string(),
    screenshotDigest: Cnsa2ContentDigestSchema.nullable().optional(),
  })
  .strict();

export type ScreenSignatureInput = Readonly<z.input<typeof ScreenSignatureInputSchema>>;

/**
 * Masks ticking clock times and relative timestamps while preserving page
 * numbers, item counts, dimensions, drawing scales, and model numbers.
 */
export function normalizeAccessibilitySummary(summary: string): string {
  const masked = summary
    .replace(/\r\n?/g, "\n")
    .replace(ISO_TIMESTAMP_RE, TIME_PLACEHOLDER)
    .replace(CLOCK_12H_RE, TIME_PLACEHOLDER)
    .replace(CLOCK_24H_WITH_SECONDS_RE, TIME_PLACEHOLDER)
    .replace(CLOCK_24H_SHORT_RE, TIME_PLACEHOLDER)
    .replace(RELATIVE_JUST_NOW_RE, TIME_PLACEHOLDER)
    .replace(RELATIVE_AGO_RE, TIME_PLACEHOLDER);

  return masked
    .split("\n")
    .map((line) => line.replace(/[ \t]+/g, " ").trim())
    .filter((line) => line.length > 0)
    .join("\n");
}

/** Convenience CNSA 2.0 SHA-384 digest helper for raw screenshot bytes. */
export function computeScreenshotDigest(bytes: Uint8Array): ContentDigest {
  return sha384Digest(bytes);
}

/**
 * Computes a deterministic CNSA 2.0 `sha384:<hex>` screen signature combining
 * clock-masked accessibility summary text and an optional screenshot digest.
 */
export function computeScreenSignature(input: ScreenSignatureInput): ContentDigest {
  const parsed = ScreenSignatureInputSchema.parse(input);
  const normalizedSummary = normalizeAccessibilitySummary(parsed.accessibilitySummary);
  const screenshotDigest = parsed.screenshotDigest ?? null;
  return sha384Digest(
    canonicalBytes({
      v: 1,
      accessibilitySummary: normalizedSummary,
      screenshotDigest,
    }),
  );
}

export const ScrollDirectionSchema = z.enum(["up", "down", "left", "right"]);
export type ScrollDirection = z.infer<typeof ScrollDirectionSchema>;

export const LoopGuardActionSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("click"),
      target: z.string().trim().min(1),
    })
    .strict(),
  z
    .object({
      kind: z.literal("scroll"),
      direction: ScrollDirectionSchema,
      target: z.string().trim().min(1).optional(),
    })
    .strict(),
  z
    .object({
      kind: z.enum(["type", "key", "navigate", "other"]),
      target: z.string().trim().min(1),
    })
    .strict(),
]);

export type LoopGuardAction = Readonly<z.infer<typeof LoopGuardActionSchema>>;

export function formatActionKey(action: LoopGuardAction): string {
  const parsed = LoopGuardActionSchema.parse(action);
  if (parsed.kind === "scroll") {
    return parsed.target !== undefined
      ? `scroll:${parsed.direction}@${parsed.target}`
      : `scroll:${parsed.direction}`;
  }
  return `${parsed.kind}:${parsed.target}`;
}

export function oppositeScrollDirection(direction: ScrollDirection): ScrollDirection {
  switch (direction) {
    case "down":
      return "up";
    case "up":
      return "down";
    case "left":
      return "right";
    case "right":
      return "left";
  }
}

function scrollAxis(direction: ScrollDirection): "vertical" | "horizontal" {
  return direction === "up" || direction === "down" ? "vertical" : "horizontal";
}

export const LoopGuardThresholdsSchema = z
  .object({
    stuckRepeatLimit: z.number().int().min(1).max(20).default(2),
    clickRepeatLimit: z.number().int().min(1).max(20).default(2),
    circlingReturnLimit: z.number().int().min(1).max(50).default(3),
  })
  .strict();

export type LoopGuardThresholds = Readonly<z.infer<typeof LoopGuardThresholdsSchema>>;
export type LoopGuardThresholdsInput = Readonly<z.input<typeof LoopGuardThresholdsSchema>>;

export interface LoopGuardClock {
  /** Current timestamp in milliseconds since Unix epoch (or monotonic fake clock ms). */
  now(): number;
  /** Waits for `ms` milliseconds on this clock. */
  sleep(ms: number): Promise<void>;
}

export const SYSTEM_LOOP_GUARD_CLOCK: LoopGuardClock = Object.freeze({
  now: () => Date.now(),
  sleep: (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
});

export type LoopGuardDecisionKind = "allow" | "stop_step" | "refuse" | "end_run";
export type LoopGuardReason = "ok" | "stuck" | "repeat_limit" | "circling";

export interface LoopGuardTraceEntry {
  readonly step: number;
  readonly decision: LoopGuardDecisionKind;
  readonly reason: LoopGuardReason;
  readonly screenSignature: ContentDigest;
  readonly actionKey: string;
  readonly timestamp: string;
}

export interface ScrollSuggestion {
  readonly kind: "scroll";
  readonly direction: ScrollDirection;
  readonly target?: string;
  readonly message: string;
}

export interface LoopGuardAllowResult {
  readonly decision: "allow";
  readonly reason: "ok";
  readonly traceEntry: LoopGuardTraceEntry;
}

export interface LoopGuardStuckResult {
  readonly decision: "stop_step";
  readonly reason: "stuck";
  readonly message: string;
  readonly suggestion?: ScrollSuggestion;
  readonly traceEntry: LoopGuardTraceEntry;
}

export interface LoopGuardRefuseResult {
  readonly decision: "refuse";
  readonly reason: "repeat_limit";
  readonly message: string;
  readonly traceEntry: LoopGuardTraceEntry;
}

export interface LoopGuardEndRunResult {
  readonly decision: "end_run";
  readonly reason: "circling";
  readonly message: string;
  readonly summary: string;
  readonly handoffToPerson: true;
  readonly traceEntry: LoopGuardTraceEntry;
}

export type LoopGuardResult =
  | LoopGuardAllowResult
  | LoopGuardStuckResult
  | LoopGuardRefuseResult
  | LoopGuardEndRunResult;

export interface CreateLoopGuardOptions {
  readonly thresholds?: LoopGuardThresholdsInput;
  readonly clock?: Pick<LoopGuardClock, "now">;
}

export const CheckBeforeActionInputSchema = z
  .object({
    screenSignature: Cnsa2ContentDigestSchema,
    action: LoopGuardActionSchema,
  })
  .strict();

export type CheckBeforeActionInput = Readonly<z.input<typeof CheckBeforeActionInputSchema>>;

export const RecordStepInputSchema = z
  .object({
    beforeSignature: Cnsa2ContentDigestSchema,
    action: LoopGuardActionSchema,
    afterSignature: Cnsa2ContentDigestSchema,
  })
  .strict();

export type RecordStepInput = Readonly<z.input<typeof RecordStepInputSchema>>;

export interface LoopGuard {
  /** Immutable session thresholds frozen at creation time. */
  readonly thresholds: LoopGuardThresholds;
  /** True once `circling` has ended the run. */
  isRunEnded(): boolean;
  /**
   * Optional pre-action gate checked before dispatching a click or other action.
   * Refuses clicks that would exceed `clickRepeatLimit` on the same screen signature.
   */
  checkBeforeAction(input: CheckBeforeActionInput): LoopGuardAllowResult | LoopGuardRefuseResult | LoopGuardEndRunResult;
  /**
   * Evaluates a completed step outside the model. Never retries on the model's behalf.
   */
  recordStep(input: RecordStepInput): LoopGuardResult;
  /** Returns a frozen snapshot of all recorded JSONL-ready trace entries. */
  getTrace(): readonly LoopGuardTraceEntry[];
}

function shortDigest(digest: ContentDigest): string {
  const colon = digest.indexOf(":");
  return colon >= 0 ? `${digest.slice(0, colon + 1)}${digest.slice(colon + 1, colon + 13)}` : digest.slice(0, 12);
}

function formatIsoTimestamp(clock: Pick<LoopGuardClock, "now">): string {
  const ms = clock.now();
  if (!Number.isFinite(ms)) {
    throw new RangeError("LoopGuardClock.now() must return a finite millisecond timestamp.");
  }
  return new Date(ms).toISOString();
}

/**
 * Creates a deterministic, session-scoped loop guard with immutable thresholds.
 * Thresholds are validated once at session start and cannot be mutated afterwards.
 */
export function createLoopGuard(options: CreateLoopGuardOptions = {}): LoopGuard {
  const parsedThresholds = LoopGuardThresholdsSchema.parse(options.thresholds ?? {});
  const frozenThresholds: LoopGuardThresholds = Object.freeze({
    stuckRepeatLimit: parsedThresholds.stuckRepeatLimit,
    clickRepeatLimit: parsedThresholds.clickRepeatLimit,
    circlingReturnLimit: parsedThresholds.circlingReturnLimit,
  });
  const clock: Pick<LoopGuardClock, "now"> = options.clock ?? SYSTEM_LOOP_GUARD_CLOCK;

  let stepCount = 0;
  let runEnded = false;
  let runEndedSummary = "";

  // Consecutive identical action with no screen change.
  let lastNoChangeScreen: ContentDigest | null = null;
  let lastNoChangeActionKey: string | null = null;
  let consecutiveNoChangeCount = 0;

  // Per-(screenSignature, axis, target) one-shot scroll reversal tracking.
  const suggestedOppositeScrollKeys = new Set<string>();

  // Per-(screenSignature, actionKey) click count tracking.
  const clickCountsByScreenAndAction = new Map<string, number>();

  // Seen screens and consecutive returns to already-seen screens.
  const seenScreens = new Set<ContentDigest>();
  const screenTrail: ContentDigest[] = [];
  let consecutiveReturns = 0;

  // Append-only JSONL-ready trace log.
  const trace: LoopGuardTraceEntry[] = [];

  function makeTraceEntry(
    step: number,
    decision: LoopGuardDecisionKind,
    reason: LoopGuardReason,
    screenSignature: ContentDigest,
    actionKey: string,
  ): LoopGuardTraceEntry {
    return Object.freeze({
      step,
      decision,
      reason,
      screenSignature,
      actionKey,
      timestamp: formatIsoTimestamp(clock),
    });
  }

  function appendTrace(
    decision: LoopGuardDecisionKind,
    reason: LoopGuardReason,
    screenSignature: ContentDigest,
    actionKey: string,
  ): LoopGuardTraceEntry {
    stepCount += 1;
    const entry = makeTraceEntry(stepCount, decision, reason, screenSignature, actionKey);
    trace.push(entry);
    return entry;
  }

  function buildCirclingSummary(): string {
    const recent = screenTrail.slice(-6).map(shortDigest).join(" -> ");
    return (
      `Ended run after ${stepCount} steps: returned to already-seen screens ` +
      `${consecutiveReturns} consecutive times across ${seenScreens.size} distinct screen(s) ` +
      `(recent trail: ${recent}). Handing control back to the person.`
    );
  }

  function checkBeforeAction(
    input: CheckBeforeActionInput,
  ): LoopGuardAllowResult | LoopGuardRefuseResult | LoopGuardEndRunResult {
    const parsed = CheckBeforeActionInputSchema.parse(input);
    const actionKey = formatActionKey(parsed.action);

    if (runEnded) {
      const traceEntry = appendTrace("end_run", "circling", parsed.screenSignature, actionKey);
      return Object.freeze({
        decision: "end_run" as const,
        reason: "circling" as const,
        message: "Run already ended due to circling; hand control back to the person.",
        summary: runEndedSummary,
        handoffToPerson: true as const,
        traceEntry,
      });
    }

    if (parsed.action.kind === "click") {
      const pairKey = `${parsed.screenSignature}\0${actionKey}`;
      const priorClicks = clickCountsByScreenAndAction.get(pairKey) ?? 0;
      if (priorClicks >= frozenThresholds.clickRepeatLimit) {
        const traceEntry = appendTrace("refuse", "repeat_limit", parsed.screenSignature, actionKey);
        return Object.freeze({
          decision: "refuse" as const,
          reason: "repeat_limit" as const,
          message:
            `Refused repeated click on "${parsed.action.target}": already clicked ` +
            `${priorClicks} times on this screen (limit ${frozenThresholds.clickRepeatLimit}).`,
          traceEntry,
        });
      }
    }

    const traceEntry = makeTraceEntry(stepCount + 1, "allow", "ok", parsed.screenSignature, actionKey);
    return Object.freeze({
      decision: "allow" as const,
      reason: "ok" as const,
      traceEntry,
    });
  }

  function recordStep(input: RecordStepInput): LoopGuardResult {
    const parsed = RecordStepInputSchema.parse(input);
    const actionKey = formatActionKey(parsed.action);

    if (runEnded) {
      const traceEntry = appendTrace("end_run", "circling", parsed.afterSignature, actionKey);
      return Object.freeze({
        decision: "end_run" as const,
        reason: "circling" as const,
        message: "Run already ended due to circling; hand control back to the person.",
        summary: runEndedSummary,
        handoffToPerson: true as const,
        traceEntry,
      });
    }

    if (!seenScreens.has(parsed.beforeSignature)) {
      seenScreens.add(parsed.beforeSignature);
      if (screenTrail.length === 0) {
        screenTrail.push(parsed.beforeSignature);
      }
    }

    // 1. Per-screen click repeat limit (> clickRepeatLimit on the same screen).
    if (parsed.action.kind === "click") {
      const pairKey = `${parsed.beforeSignature}\0${actionKey}`;
      const nextClicks = (clickCountsByScreenAndAction.get(pairKey) ?? 0) + 1;
      clickCountsByScreenAndAction.set(pairKey, nextClicks);
      if (nextClicks > frozenThresholds.clickRepeatLimit) {
        const traceEntry = appendTrace("refuse", "repeat_limit", parsed.afterSignature, actionKey);
        return Object.freeze({
          decision: "refuse" as const,
          reason: "repeat_limit" as const,
          message:
            `Refused repeated click on "${parsed.action.target}": clicked ${nextClicks} times ` +
            `on this screen (limit ${frozenThresholds.clickRepeatLimit}).`,
          traceEntry,
        });
      }
    }

    const screenChanged = parsed.afterSignature !== parsed.beforeSignature;

    // 2. Stuck detection: same action in a row with no screen change.
    if (!screenChanged) {
      if (lastNoChangeScreen === parsed.beforeSignature && lastNoChangeActionKey === actionKey) {
        consecutiveNoChangeCount += 1;
      } else {
        lastNoChangeScreen = parsed.beforeSignature;
        lastNoChangeActionKey = actionKey;
        consecutiveNoChangeCount = 1;
      }

      if (consecutiveNoChangeCount >= frozenThresholds.stuckRepeatLimit) {
        let suggestion: ScrollSuggestion | undefined;
        if (parsed.action.kind === "scroll") {
          const axisKey = `${parsed.beforeSignature}\0${scrollAxis(parsed.action.direction)}\0${parsed.action.target ?? ""}`;
          if (!suggestedOppositeScrollKeys.has(axisKey)) {
            suggestedOppositeScrollKeys.add(axisKey);
            const opposite = oppositeScrollDirection(parsed.action.direction);
            suggestion = Object.freeze({
              kind: "scroll" as const,
              direction: opposite,
              ...(parsed.action.target !== undefined ? { target: parsed.action.target } : {}),
              message: `Scrolling ${parsed.action.direction} produced no screen change; try scrolling ${opposite} once.`,
            });
          }
        }

        const traceEntry = appendTrace("stop_step", "stuck", parsed.afterSignature, actionKey);
        const message =
          `Stopped step: action "${actionKey}" ran ${consecutiveNoChangeCount} times in a row ` +
          `with no screen change (limit ${frozenThresholds.stuckRepeatLimit}).`;
        return Object.freeze(
          suggestion !== undefined
            ? {
                decision: "stop_step" as const,
                reason: "stuck" as const,
                message,
                suggestion,
                traceEntry,
              }
            : {
                decision: "stop_step" as const,
                reason: "stuck" as const,
                message,
                traceEntry,
              },
        );
      }

      const traceEntry = appendTrace("allow", "ok", parsed.afterSignature, actionKey);
      return Object.freeze({
        decision: "allow" as const,
        reason: "ok" as const,
        traceEntry,
      });
    }

    // Screen changed: reset consecutive no-change tracker.
    lastNoChangeScreen = null;
    lastNoChangeActionKey = null;
    consecutiveNoChangeCount = 0;
    screenTrail.push(parsed.afterSignature);

    // 3. Circling detection: returning to already-seen screens consecutively.
    if (seenScreens.has(parsed.afterSignature)) {
      consecutiveReturns += 1;
      if (consecutiveReturns >= frozenThresholds.circlingReturnLimit) {
        runEnded = true;
        const traceEntry = appendTrace("end_run", "circling", parsed.afterSignature, actionKey);
        runEndedSummary = buildCirclingSummary();
        return Object.freeze({
          decision: "end_run" as const,
          reason: "circling" as const,
          message:
            `Ended run: agent returned to an already-seen screen ${consecutiveReturns} times ` +
            `(limit ${frozenThresholds.circlingReturnLimit}).`,
          summary: runEndedSummary,
          handoffToPerson: true as const,
          traceEntry,
        });
      }
    } else {
      seenScreens.add(parsed.afterSignature);
      consecutiveReturns = 0;
    }

    const traceEntry = appendTrace("allow", "ok", parsed.afterSignature, actionKey);
    return Object.freeze({
      decision: "allow" as const,
      reason: "ok" as const,
      traceEntry,
    });
  }

  return Object.freeze({
    thresholds: frozenThresholds,
    isRunEnded: () => runEnded,
    checkBeforeAction,
    recordStep,
    getTrace: () => Object.freeze([...trace]),
  });
}

export const SettleWaitTimingSchema = z
  .object({
    baselineSignature: Cnsa2ContentDigestSchema,
    pollIntervalMs: z.number().int().min(1),
    holdDurationMs: z.number().int().min(0),
    timeoutMs: z.number().int().min(1),
  })
  .strict();

export interface WaitForScreenSettleOptions {
  readonly baselineSignature: ContentDigest;
  readonly sample: () => ContentDigest | Promise<ContentDigest>;
  readonly clock: LoopGuardClock;
  readonly pollIntervalMs: number;
  readonly holdDurationMs: number;
  readonly timeoutMs: number;
}

export type ScreenSettleStatus = "changed_and_settled" | "still_changing" | "no_change";

export interface ScreenSettleResult {
  readonly status: ScreenSettleStatus;
  readonly signature: ContentDigest;
  readonly polls: number;
  readonly elapsedMs: number;
}

/**
 * Polls `sample()` using an injected clock until the screen signature changes
 * from `baselineSignature` and stays steady for `holdDurationMs`, or `timeoutMs`
 * elapses. Explicitly distinguishes `no_change` and `still_changing` — never
 * reports `no_change` as success.
 */
export async function waitForScreenSettle(
  options: WaitForScreenSettleOptions,
): Promise<ScreenSettleResult> {
  const validated = SettleWaitTimingSchema.parse({
    baselineSignature: options.baselineSignature,
    pollIntervalMs: options.pollIntervalMs,
    holdDurationMs: options.holdDurationMs,
    timeoutMs: options.timeoutMs,
  });

  const { baselineSignature, pollIntervalMs, holdDurationMs, timeoutMs } = validated;
  const { sample, clock } = options;

  const startMs = clock.now();
  if (!Number.isFinite(startMs)) {
    throw new RangeError("LoopGuardClock.now() must return a finite millisecond timestamp.");
  }

  let polls = 0;
  let sawChange = false;
  let lastSignature: ContentDigest = baselineSignature;
  let stableSignature: ContentDigest | null = null;
  let stableSinceMs: number | null = null;

  for (;;) {
    const rawSample = await sample();
    const current = Cnsa2ContentDigestSchema.parse(rawSample);
    polls += 1;

    const nowMs = clock.now();
    if (!Number.isFinite(nowMs)) {
      throw new RangeError("LoopGuardClock.now() must return a finite millisecond timestamp.");
    }
    const elapsedMs = Math.max(0, nowMs - startMs);

    if (current !== baselineSignature) {
      sawChange = true;
      lastSignature = current;

      if (stableSignature === current && stableSinceMs !== null) {
        if (nowMs - stableSinceMs >= holdDurationMs) {
          return Object.freeze({
            status: "changed_and_settled" as const,
            signature: current,
            polls,
            elapsedMs,
          });
        }
      } else {
        stableSignature = current;
        stableSinceMs = nowMs;
        if (holdDurationMs === 0) {
          return Object.freeze({
            status: "changed_and_settled" as const,
            signature: current,
            polls,
            elapsedMs,
          });
        }
      }
    } else {
      lastSignature = current;
      stableSignature = null;
      stableSinceMs = null;
    }

    const remainingMs = timeoutMs - elapsedMs;
    if (remainingMs <= 0) {
      if (sawChange) {
        return Object.freeze({
          status: "still_changing" as const,
          signature: lastSignature,
          polls,
          elapsedMs,
        });
      }
      return Object.freeze({
        status: "no_change" as const,
        signature: baselineSignature,
        polls,
        elapsedMs,
      });
    }

    const stepMs = Math.min(pollIntervalMs, remainingMs);
    await clock.sleep(stepMs);
    if (clock.now() <= nowMs) {
      throw new Error("LoopGuardClock.sleep() did not advance clock.now().");
    }
  }
}
