import { z } from "zod";

/**
 * First slice of #3504: Action retry safety, host verdicts, loop & replay
 * guards, and truncation-surviving unconfirmed notices for computer use.
 *
 * Pure, read-only functions over action dispositions and step histories.
 * Designed to move into `packages/bim-computer-use` once that package lands.
 */

export const ACTION_DELIVERIES = [
  "not_delivered",
  "uncertain",
  "delivered_unverified",
  "delivered_verified",
  "unknown",
] as const;

export type ActionDelivery = (typeof ACTION_DELIVERIES)[number];

export const ACTION_RETRY_SAFETIES = ["safe", "look_first", "unsafe"] as const;

export type ActionRetrySafety = (typeof ACTION_RETRY_SAFETIES)[number];

export const INPUT_ACTION_VERBS = ["click", "type", "key", "scroll"] as const;
export const READ_ACTION_VERBS = ["look", "read", "wait"] as const;
export const ACTION_VERBS = [...INPUT_ACTION_VERBS, ...READ_ACTION_VERBS] as const;

export type InputActionVerb = (typeof INPUT_ACTION_VERBS)[number];
export type ReadActionVerb = (typeof READ_ACTION_VERBS)[number];
export type ActionVerb = (typeof ACTION_VERBS)[number];

export const ACTION_OUTCOMES = [
  "confirmed",
  "unverifiable",
  "timeout",
  "lost_reply",
  "zero_chars_typed",
  "partial_typing",
  "stale_target",
  "policy_refused",
  "driver_refused",
  "unsupported",
  "failed_after_send",
] as const;

export type ActionOutcome = (typeof ACTION_OUTCOMES)[number];

export const HOST_VERDICTS = ["done", "look_again", "stop"] as const;

export type HostVerdictKind = (typeof HOST_VERDICTS)[number];

export interface ActionDisposition {
  readonly delivery: ActionDelivery;
  readonly retry: ActionRetrySafety;
}

export interface ActionTarget {
  readonly id?: string;
  readonly label: string;
  readonly captureId?: string;
}

export interface ComputerUseAction {
  readonly verb: ActionVerb;
  readonly target?: ActionTarget;
  readonly mode?: string;
  readonly scope?: string;
  readonly deliveryMethod?: string;
  /** Number of characters requested for a `type` action. */
  readonly requestedChars?: number;
  /**
   * Optional raw text passed by callers before redaction; never echoed in
   * verdicts, trace reasons, or notices.
   */
  readonly text?: string;
}

export interface TypingResult {
  readonly requestedChars: number;
  readonly confirmedChars: number;
}

export interface TypingProgress {
  readonly requestedChars: number;
  readonly confirmedChars: number;
  readonly remainingChars: number;
  readonly complete: boolean;
}

export interface ActionResult {
  readonly action: ComputerUseAction;
  readonly disposition: ActionDisposition;
  readonly outcome: ActionOutcome;
  readonly detail?: string;
  readonly policyRefusalCode?: string;
  readonly typing?: TypingResult;
  /** Optional hint considered only when `disposition.retry === "safe"` and not a policy refusal. */
  readonly safeRecoveryHint?: string;
}

export interface HostVerdict {
  readonly verdict: HostVerdictKind;
  readonly reason: string;
  readonly recovery?: string;
  readonly typingProgress?: TypingProgress;
}

export type StepRefusalCode =
  | "look_first"
  | "duplicate_without_look"
  | "policy_refusal_locked"
  | "read_only_mode"
  | "replay_unconfirmed";

export type NextStepDecision =
  | { readonly allowed: true }
  | {
      readonly allowed: false;
      readonly code: StepRefusalCode;
      readonly reason: string;
      readonly recovery?: string;
    };

export interface BatchDispatchResult {
  readonly executed: readonly ActionResult[];
  readonly verdicts: readonly HostVerdict[];
  readonly planned: readonly ComputerUseAction[];
  readonly skipped: readonly ComputerUseAction[];
  readonly stopped: boolean;
  readonly stoppedAtIndex?: number;
  readonly stopVerdict?: HostVerdict;
  readonly guardRefusal?: Extract<NextStepDecision, { readonly allowed: false }>;
}

export type ReplayStepDecision =
  | {
      readonly allowed: true;
      readonly action: "proceed";
    }
  | {
      readonly allowed: false;
      readonly action: "stop_and_look";
      readonly code: "replay_unconfirmed" | "look_first" | "duplicate_without_look";
      readonly reason: string;
      readonly requiresFreshLook: true;
    }
  | {
      readonly allowed: false;
      readonly action: "stop_policy_refusal";
      readonly code: "policy_refusal_locked" | "read_only_mode";
      readonly reason: string;
      readonly recovery: "Ask the person.";
      readonly requiresFreshLook: false;
    };

export const POLICY_REFUSAL_RECOVERY = "Ask the person." as const;

const INPUT_VERB_SET: ReadonlySet<string> = new Set(INPUT_ACTION_VERBS);

export function isInputVerb(verb: ActionVerb): verb is InputActionVerb {
  return INPUT_VERB_SET.has(verb);
}

/**
 * Single source of truth deriving `retry` from `delivery`.
 * Never set `retry` by hand: ONLY `delivery === "not_delivered"` derives `"safe"`.
 */
export function deriveRetrySafety(delivery: ActionDelivery): ActionRetrySafety {
  switch (delivery) {
    case "not_delivered":
      return "safe";
    case "uncertain":
    case "delivered_unverified":
    case "unknown":
      return "look_first";
    case "delivered_verified":
      return "unsafe";
  }
}

/** Build a valid disposition whose `retry` is derived from `delivery`. */
export function makeDisposition(delivery: ActionDelivery): ActionDisposition {
  return {
    delivery,
    retry: deriveRetrySafety(delivery),
  };
}

/** Returns true when input may have landed without confirmed verification. */
export function isUnconfirmedDelivery(delivery: ActionDelivery): boolean {
  return delivery === "uncertain" || delivery === "delivered_unverified" || delivery === "unknown";
}

export const actionDeliverySchema = z.enum(ACTION_DELIVERIES);
export const actionRetrySafetySchema = z.enum(ACTION_RETRY_SAFETIES);

/**
 * Strict boundary schema for action dispositions.
 * Refuses `retry: "safe"` with any delivery other than `"not_delivered"`,
 * and refuses any hand-crafted `retry` that disagrees with `deriveRetrySafety`.
 */
export const actionDispositionSchema: z.ZodType<ActionDisposition> = z
  .looseObject({
    delivery: actionDeliverySchema,
    retry: actionRetrySafetySchema,
  })
  .superRefine((val, ctx) => {
    const expected = deriveRetrySafety(val.delivery);
    if (val.retry === "safe" && val.delivery !== "not_delivered") {
      ctx.addIssue({
        code: "custom",
        path: ["retry"],
        message: `retry "safe" is only allowed when delivery is "not_delivered" (got delivery "${val.delivery}")`,
      });
      return;
    }
    if (val.retry !== expected) {
      ctx.addIssue({
        code: "custom",
        path: ["retry"],
        message: `retry "${val.retry}" does not match derived retry "${expected}" for delivery "${val.delivery}"`,
      });
    }
  });

export const actionTargetSchema: z.ZodType<ActionTarget> = z.looseObject({
  id: z.string().min(1).optional(),
  label: z.string().min(1),
  captureId: z.string().min(1).optional(),
});

export const typingResultSchema: z.ZodType<TypingResult> = z
  .looseObject({
    requestedChars: z.number().int().nonnegative(),
    confirmedChars: z.number().int().nonnegative(),
  })
  .superRefine((val, ctx) => {
    if (val.confirmedChars > val.requestedChars) {
      ctx.addIssue({
        code: "custom",
        path: ["confirmedChars"],
        message: `confirmedChars (${val.confirmedChars}) cannot exceed requestedChars (${val.requestedChars})`,
      });
    }
  });

export const computerUseActionSchema: z.ZodType<ComputerUseAction> = z.looseObject({
  verb: z.enum(ACTION_VERBS),
  target: actionTargetSchema.optional(),
  mode: z.string().min(1).optional(),
  scope: z.string().min(1).optional(),
  deliveryMethod: z.string().min(1).optional(),
  requestedChars: z.number().int().nonnegative().optional(),
  text: z.string().optional(),
});

export const actionResultSchema: z.ZodType<ActionResult> = z.looseObject({
  action: computerUseActionSchema,
  disposition: actionDispositionSchema,
  outcome: z.enum(ACTION_OUTCOMES),
  detail: z.string().optional(),
  policyRefusalCode: z.string().min(1).optional(),
  typing: typingResultSchema.optional(),
  safeRecoveryHint: z.string().min(1).optional(),
});

/**
 * Computes exact confirmed vs remaining typing character counts without echoing
 * any typed text.
 */
export function computeTypingProgress(typing: TypingResult): TypingProgress {
  const requestedChars = Math.max(0, Math.floor(typing.requestedChars));
  const confirmedChars = Math.max(0, Math.min(requestedChars, Math.floor(typing.confirmedChars)));
  const remainingChars = requestedChars - confirmedChars;
  return {
    requestedChars,
    confirmedChars,
    remainingChars,
    complete: remainingChars === 0,
  };
}

/**
 * Plans only the missing suffix to type after a fresh read confirms `confirmedChars`.
 * Never retypes the already-confirmed prefix.
 */
export function planTypingSuffix(
  requestedText: string,
  confirmedChars: number,
): { readonly remainingText: string; readonly progress: TypingProgress } {
  const progress = computeTypingProgress({
    requestedChars: requestedText.length,
    confirmedChars,
  });
  return {
    remainingText: requestedText.slice(progress.confirmedChars),
    progress,
  };
}

/**
 * Compute the host verdict for a single action result.
 *
 * Rules:
 * - Tampered dispositions (where `retry !== deriveRetrySafety(delivery)`) fail closed with `stop`.
 * - Policy refusals always return `stop` with `recovery: "Ask the person."` and never suggest
 *   switching mode, scope, or delivery method.
 * - `look_again` covers timeout, lost reply, unverifiable effect, `delivered_unverified`,
 *   `uncertain`, `unknown`, zero characters typed, partial typing, and stale target.
 * - `recovery` is included ONLY when derived `retry === "safe"` (or `"Ask the person."` for
 *   policy refusals, which always have `delivery: "not_delivered"` -> `retry: "safe"`).
 * - Typed text is never echoed in `reason` or `recovery`.
 */
export function verdictFor(result: ActionResult): HostVerdict {
  const parsedDisposition = actionDispositionSchema.safeParse(result.disposition);
  if (!parsedDisposition.success) {
    return {
      verdict: "stop",
      reason: "Invalid action disposition: retry does not match derived delivery safety.",
    };
  }

  const { delivery, retry } = parsedDisposition.data;
  const typingProgress = result.typing ? computeTypingProgress(result.typing) : undefined;

  if (result.outcome === "policy_refused") {
    const codeSuffix = result.policyRefusalCode ? ` (${result.policyRefusalCode})` : "";
    return {
      verdict: "stop",
      reason: `Action refused by policy${codeSuffix}.`,
      recovery: POLICY_REFUSAL_RECOVERY,
      ...(typingProgress ? { typingProgress } : {}),
    };
  }

  // Zero characters typed or partial typing always require a fresh look/read.
  if (
    result.outcome === "zero_chars_typed" ||
    (typingProgress !== undefined && typingProgress.requestedChars > 0 && typingProgress.confirmedChars === 0)
  ) {
    const requested = typingProgress?.requestedChars ?? result.action.requestedChars ?? 0;
    return {
      verdict: "look_again",
      reason:
        requested > 0
          ? `Zero characters typed (0 of ${requested} characters confirmed). Look before retrying.`
          : "Zero characters typed. Look before retrying.",
      ...(retry === "safe"
        ? { recovery: "Take a fresh look at the target field before trying again." }
        : {}),
      ...(typingProgress ? { typingProgress } : {}),
    };
  }

  if (
    result.outcome === "partial_typing" ||
    (typingProgress !== undefined && !typingProgress.complete)
  ) {
    const confirmed = typingProgress?.confirmedChars ?? 0;
    const requested = typingProgress?.requestedChars ?? 0;
    const remaining = typingProgress?.remainingChars ?? 0;
    return {
      verdict: "look_again",
      reason: `Partial typing confirmed: ${confirmed} of ${requested} characters confirmed (${remaining} remaining). Take a fresh read and type only the missing suffix.`,
      ...(retry === "safe"
        ? { recovery: "Take a fresh read and send only the remaining characters." }
        : {}),
      ...(typingProgress ? { typingProgress } : {}),
    };
  }

  if (result.outcome === "stale_target") {
    return {
      verdict: "look_again",
      reason: "Target was stale before the action could be confirmed. Take a fresh look.",
      ...(retry === "safe"
        ? { recovery: "Take a fresh look to refresh the target before trying again." }
        : {}),
      ...(typingProgress ? { typingProgress } : {}),
    };
  }

  if (result.outcome === "timeout") {
    return {
      verdict: "look_again",
      reason: "Action timed out; input may still have taken effect. Look before retrying.",
      ...(retry === "safe"
        ? { recovery: "Take a fresh look before retrying." }
        : {}),
      ...(typingProgress ? { typingProgress } : {}),
    };
  }

  if (result.outcome === "lost_reply") {
    return {
      verdict: "look_again",
      reason: "Action reply was lost; input may have landed. Look before retrying.",
      ...(retry === "safe"
        ? { recovery: "Take a fresh look before retrying." }
        : {}),
      ...(typingProgress ? { typingProgress } : {}),
    };
  }

  if (result.outcome === "unverifiable") {
    return {
      verdict: "look_again",
      reason: "Action was sent but its effect could not be verified. Look before retrying.",
      ...(typingProgress ? { typingProgress } : {}),
    };
  }

  if (result.outcome === "failed_after_send" || isUnconfirmedDelivery(delivery)) {
    return {
      verdict: "look_again",
      reason: `Action delivery is ${delivery}; outcome is unconfirmed. Look before retrying.`,
      ...(typingProgress ? { typingProgress } : {}),
    };
  }

  if (result.outcome === "driver_refused" || result.outcome === "unsupported") {
    return {
      verdict: "stop",
      reason:
        result.outcome === "unsupported"
          ? "Action is not supported on this driver."
          : "Driver refused the action before delivery.",
      ...(retry === "safe"
        ? { recovery: result.safeRecoveryHint ?? "Adjust the action or ask the person." }
        : {}),
      ...(typingProgress ? { typingProgress } : {}),
    };
  }

  // `outcome === "confirmed"` with `delivery === "delivered_verified"` (or read-only verified).
  if (delivery === "delivered_verified") {
    return {
      verdict: "done",
      reason: "Action delivered and verified.",
      ...(typingProgress ? { typingProgress } : {}),
    };
  }

  // Defensive fallback for `outcome === "confirmed"` paired with `delivery === "not_delivered"`.
  return {
    verdict: "look_again",
    reason: "Action was marked confirmed despite not_delivered disposition. Look before retrying.",
    recovery: "Take a fresh look to verify current state.",
    ...(typingProgress ? { typingProgress } : {}),
  };
}

function isFreshConfirmedLook(step: ActionResult): boolean {
  return step.action.verb === "look" && verdictFor(step).verdict === "done";
}

function normalizeTargetKey(target: ActionTarget | undefined): string | null {
  if (!target) return null;
  if (target.id !== undefined && target.id.trim().length > 0) {
    return `id:${target.id.trim()}`;
  }
  const label = target.label.trim().toLowerCase().replace(/\s+/g, " ");
  return label.length > 0 ? `label:${label}` : null;
}

function isSameVerbAndTarget(a: ComputerUseAction, b: ComputerUseAction): boolean {
  if (a.verb !== b.verb) return false;
  const keyA = normalizeTargetKey(a.target);
  const keyB = normalizeTargetKey(b.target);
  if (keyA === null || keyB === null) return false;
  return keyA === keyB;
}

function checkPolicyBypassAttempt(
  history: readonly ActionResult[],
  nextAction: ComputerUseAction,
): Extract<NextStepDecision, { readonly allowed: false }> | null {
  for (let i = history.length - 1; i >= 0; i -= 1) {
    const step = history[i];
    if (!step || step.outcome !== "policy_refused") continue;

    if (nextAction.mode !== undefined && nextAction.mode !== step.action.mode) {
      return {
        allowed: false,
        code: "policy_refusal_locked",
        reason: `Cannot change mode from "${step.action.mode ?? "default"}" to "${nextAction.mode}" after a policy refusal.`,
        recovery: POLICY_REFUSAL_RECOVERY,
      };
    }

    if (nextAction.scope !== undefined && nextAction.scope !== step.action.scope) {
      return {
        allowed: false,
        code: "policy_refusal_locked",
        reason: `Cannot change scope from "${step.action.scope ?? "default"}" to "${nextAction.scope}" after a policy refusal.`,
        recovery: POLICY_REFUSAL_RECOVERY,
      };
    }

    if (
      nextAction.deliveryMethod !== undefined &&
      nextAction.deliveryMethod !== step.action.deliveryMethod
    ) {
      return {
        allowed: false,
        code: "policy_refusal_locked",
        reason: `Cannot change delivery method from "${step.action.deliveryMethod ?? "default"}" to "${nextAction.deliveryMethod}" after a policy refusal.`,
        recovery: POLICY_REFUSAL_RECOVERY,
      };
    }
  }
  return null;
}

/**
 * Pure loop guard: decides whether `nextAction` may be dispatched given `history`.
 *
 * Enforces:
 * 1. No bypass after policy refusal: refuses changing `mode`, `scope`, or `deliveryMethod`
 *    after any prior policy refusal in the history (`code: "policy_refusal_locked"`).
 * 2. Look-first rule: after `look_again`, or any unconfirmed/non-safe result without a
 *    subsequent fresh confirmed `look`, refuses EVERY input action with `code: "look_first"`.
 * 3. No unlooked repeat: refuses repeating the same `(verb, target)` with no fresh `look`
 *    between them (`code: "duplicate_without_look"`).
 */
export function evaluateNextStep(
  history: readonly ActionResult[],
  nextAction: ComputerUseAction,
): NextStepDecision {
  // 1. Policy refusal lock applies regardless of subsequent looks.
  const bypassRefusal = checkPolicyBypassAttempt(history, nextAction);
  if (bypassRefusal) return bypassRefusal;

  // Non-input actions (`look`, `read`, `wait`) are allowed unless attempting a policy bypass.
  if (!isInputVerb(nextAction.verb)) {
    return { allowed: true };
  }

  // Locate the most recent confirmed fresh look.
  let lastFreshLookIndex = -1;
  for (let i = history.length - 1; i >= 0; i -= 1) {
    const step = history[i];
    if (step && isFreshConfirmedLook(step)) {
      lastFreshLookIndex = i;
      break;
    }
  }

  const stepsSinceLook = history.slice(lastFreshLookIndex + 1);

  // 2. Look-first rule: any `look_again` or unconfirmed (`retry !== "safe"` and not verified done)
  //    step since the last fresh look blocks every input action until a fresh look occurs.
  for (let i = stepsSinceLook.length - 1; i >= 0; i -= 1) {
    const step = stepsSinceLook[i];
    if (!step) continue;

    const verdict = verdictFor(step);
    const parsed = actionDispositionSchema.safeParse(step.disposition);
    const retry = parsed.success ? parsed.data.retry : "look_first";
    const delivery = parsed.success ? parsed.data.delivery : "unknown";

    if (
      verdict.verdict === "look_again" ||
      (retry !== "safe" && !(delivery === "delivered_verified" && verdict.verdict === "done"))
    ) {
      return {
        allowed: false,
        code: "look_first",
        reason: `Input action (${describeActionForNotice(nextAction)}) refused: previous step (${describeActionForNotice(step.action)}) requires a fresh look before sending input again.`,
      };
    }
  }

  // 3. No unlooked repeat: refuse repeating the same `(verb, target)` with no fresh look between.
  for (let i = stepsSinceLook.length - 1; i >= 0; i -= 1) {
    const step = stepsSinceLook[i];
    if (!step) continue;
    if (isSameVerbAndTarget(step.action, nextAction)) {
      return {
        allowed: false,
        code: "duplicate_without_look",
        reason: `Refused repeat of (${describeActionForNotice(nextAction)}) with no fresh look since the previous step.`,
      };
    }
  }

  return { allowed: true };
}

/**
 * Evaluates and optionally dispatches a batch of actions sequentially.
 *
 * - Before each action, checks `evaluateNextStep(currentHistory, action)`.
 * - If a `dispatch` callback is provided, stops immediately at the first `look_again`
 *   or `stop` verdict (never sends subsequent actions).
 * - If `dispatch` is omitted, statically validates the batch prefix against `history`
 *   (including intra-batch duplicates without a `look` between them).
 */
export function planBatchDispatch(
  history: readonly ActionResult[],
  actions: readonly ComputerUseAction[],
  dispatch?: (action: ComputerUseAction) => ActionResult,
): BatchDispatchResult {
  const executed: ActionResult[] = [];
  const verdicts: HostVerdict[] = [];
  const planned: ComputerUseAction[] = [];

  if (dispatch) {
    const currentHistory: ActionResult[] = [...history];

    for (let i = 0; i < actions.length; i += 1) {
      const action = actions[i];
      if (!action) continue;

      const decision = evaluateNextStep(currentHistory, action);
      if (!decision.allowed) {
        return {
          executed,
          verdicts,
          planned,
          skipped: actions.slice(i),
          stopped: true,
          stoppedAtIndex: i,
          guardRefusal: decision,
        };
      }

      planned.push(action);
      const result = dispatch(action);
      const verdict = verdictFor(result);
      executed.push(result);
      verdicts.push(verdict);
      currentHistory.push(result);

      if (verdict.verdict === "look_again" || verdict.verdict === "stop") {
        return {
          executed,
          verdicts,
          planned,
          skipped: actions.slice(i + 1),
          stopped: true,
          stoppedAtIndex: i,
          stopVerdict: verdict,
        };
      }
    }

    return {
      executed,
      verdicts,
      planned,
      skipped: [],
      stopped: false,
    };
  }

  // Static planning mode (no live dispatch): simulate confirmed progress for prior
  // actions in the batch so duplicate `(verb, target)` without `look` and existing
  // history guards are caught before dispatch.
  const simulatedHistory: ActionResult[] = [...history];
  for (let i = 0; i < actions.length; i += 1) {
    const action = actions[i];
    if (!action) continue;

    const decision = evaluateNextStep(simulatedHistory, action);
    if (!decision.allowed) {
      return {
        executed,
        verdicts,
        planned,
        skipped: actions.slice(i),
        stopped: true,
        stoppedAtIndex: i,
        guardRefusal: decision,
      };
    }

    planned.push(action);
    simulatedHistory.push({
      action,
      disposition: makeDisposition("delivered_verified"),
      outcome: "confirmed",
    });
  }

  return {
    executed,
    verdicts,
    planned,
    skipped: [],
    stopped: false,
  };
}

/**
 * Slice 1 read-only default: refuses any input action with `delivery: "not_delivered"`
 * and derived `retry: "safe"`, proving the trace disposition field before any input exists.
 * Never retains raw typed text.
 */
export function refuseReadOnlyInput(action: ComputerUseAction): ActionResult {
  const { text, ...rest } = action;
  const requestedChars = rest.requestedChars ?? (text !== undefined ? text.length : undefined);
  const sanitizedAction: ComputerUseAction = {
    ...rest,
    mode: rest.mode ?? "read_only",
    ...(requestedChars !== undefined ? { requestedChars } : {}),
  };

  return {
    action: sanitizedAction,
    disposition: makeDisposition("not_delivered"),
    outcome: "policy_refused",
    policyRefusalCode: "read_only_mode",
    detail: `Input verb "${action.verb}" is refused in read-only mode (slice 1).`,
  };
}

/**
 * Replay seam: checks a recorded trace step through the same disposition, verdict,
 * and loop-guard rules as a live session.
 *
 * A replayed step whose original result was unconfirmed
 * (`delivery !== "delivered_verified"` and `delivery !== "not_delivered"`, or whose
 * verdict was `look_again`) STOPS replay and asks for a fresh look.
 * Policy-refused recorded steps also stop replay and cannot bypass policy or approval markers.
 */
export function checkReplayStep(
  recordedResult: ActionResult,
  replayHistory: readonly ActionResult[] = [],
): ReplayStepDecision {
  const parsed = actionDispositionSchema.safeParse(recordedResult.disposition);
  if (!parsed.success) {
    return {
      allowed: false,
      action: "stop_and_look",
      code: "replay_unconfirmed",
      reason: `Recorded step (${describeActionForNotice(recordedResult.action)}) has an invalid disposition; stopping replay for a fresh look.`,
      requiresFreshLook: true,
    };
  }

  const { delivery } = parsed.data;
  const recordedVerdict = verdictFor(recordedResult);

  if (recordedResult.outcome === "policy_refused") {
    return {
      allowed: false,
      action: "stop_policy_refusal",
      code: "policy_refusal_locked",
      reason: `Recorded step (${describeActionForNotice(recordedResult.action)}) was refused by policy; replay cannot bypass policy or approval controls.`,
      recovery: POLICY_REFUSAL_RECOVERY,
      requiresFreshLook: false,
    };
  }

  if (
    (delivery !== "delivered_verified" && delivery !== "not_delivered") ||
    recordedVerdict.verdict === "look_again"
  ) {
    return {
      allowed: false,
      action: "stop_and_look",
      code: "replay_unconfirmed",
      reason: `Recorded step (${describeActionForNotice(recordedResult.action)}) was unconfirmed (delivery: ${delivery}); stopping replay — take a fresh look before retrying.`,
      requiresFreshLook: true,
    };
  }

  // Enforce the exact same live loop guards against replay history.
  const loopDecision = evaluateNextStep(replayHistory, recordedResult.action);
  if (!loopDecision.allowed) {
    if (loopDecision.code === "policy_refusal_locked" || loopDecision.code === "read_only_mode") {
      return {
        allowed: false,
        action: "stop_policy_refusal",
        code: loopDecision.code,
        reason: loopDecision.reason,
        recovery: POLICY_REFUSAL_RECOVERY,
        requiresFreshLook: false,
      };
    }
    return {
      allowed: false,
      action: "stop_and_look",
      code: loopDecision.code === "duplicate_without_look" ? "duplicate_without_look" : "look_first",
      reason: loopDecision.reason,
      requiresFreshLook: true,
    };
  }

  return {
    allowed: true,
    action: "proceed",
  };
}

const MAX_NOTICE_EXAMPLES = 5;
const MAX_TARGET_LABEL_CHARS = 40;
const TRUNCATION_MARKER = "\n...[truncated]";

function sanitizeLabelForNotice(raw: string): string {
  // Strip ASCII control characters and collapse whitespace so the notice stays plain single-line text.
  let cleaned = "";
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    cleaned += code < 0x20 || code === 0x7f ? " " : raw[i];
  }
  cleaned = cleaned.replace(/\s+/g, " ").trim();
  if (cleaned.length <= MAX_TARGET_LABEL_CHARS) return cleaned;
  return `${cleaned.slice(0, MAX_TARGET_LABEL_CHARS - 1).trimEnd()}…`;
}

/**
 * Formats an action into short plain text for notices.
 * Never reads or echoes `action.text` (typed text is never included).
 */
export function describeActionForNotice(action: ComputerUseAction): string {
  const label = action.target ? sanitizeLabelForNotice(action.target.label) : "";
  return label.length > 0 ? `${action.verb} on ${label}` : action.verb;
}

function isActionResult(item: ActionResult | ComputerUseAction): item is ActionResult {
  return "disposition" in item && "action" in item;
}

/**
 * Merges unconfirmed actions in one turn into one short plain-text notice:
 * `"Sent but not confirmed: click on Save. Look before retrying."`
 *
 * - Lists up to 5 examples plus `(+N more)` when there are more than 5.
 * - Accepts either `ActionResult[]` (automatically filtering to unconfirmed deliveries)
 *   or bare `ComputerUseAction[]`.
 * - Plain text from our code only; typed text is NEVER echoed.
 */
export function formatUnconfirmedNotice(
  unconfirmedActions: readonly (ActionResult | ComputerUseAction)[],
): string {
  const actions: ComputerUseAction[] = [];
  for (const item of unconfirmedActions) {
    if (isActionResult(item)) {
      const parsed = actionDispositionSchema.safeParse(item.disposition);
      const delivery = parsed.success ? parsed.data.delivery : "unknown";
      if (isUnconfirmedDelivery(delivery)) {
        actions.push(item.action);
      }
    } else {
      actions.push(item);
    }
  }

  if (actions.length === 0) return "";

  const examples = actions.slice(0, MAX_NOTICE_EXAMPLES).map(describeActionForNotice);
  const overflowCount = actions.length - examples.length;
  const overflowSuffix = overflowCount > 0 ? ` (+${overflowCount} more)` : "";

  return `Sent but not confirmed: ${examples.join(", ")}${overflowSuffix}. Look before retrying.`;
}

/**
 * Truncates turn output to `maxChars` while GUARANTEEING the full unconfirmed
 * `notice` is always preserved verbatim (never cut or dropped).
 */
export function truncateTurnOutputWithNotice(
  text: string,
  notice: string,
  maxChars: number,
): string {
  const budget = Number.isFinite(maxChars) ? Math.max(0, Math.floor(maxChars)) : 0;

  if (notice.length === 0) {
    if (text.length <= budget) return text;
    if (budget === 0) return "";
    if (budget > TRUNCATION_MARKER.length) {
      return `${text.slice(0, budget - TRUNCATION_MARKER.length).trimEnd()}${TRUNCATION_MARKER}`;
    }
    return budget === 1 ? "…" : `${text.slice(0, budget - 1)}…`;
  }

  if (text.length === 0) {
    return notice;
  }

  const separator = "\n\n";
  const bodyWithoutDuplicateNotice = text.endsWith(notice)
    ? text.slice(0, text.length - notice.length).trimEnd()
    : text;

  if (bodyWithoutDuplicateNotice.length === 0) {
    return notice;
  }

  const combined = `${bodyWithoutDuplicateNotice}${separator}${notice}`;
  if (combined.length <= budget) {
    return combined;
  }

  const availableForBody = budget - separator.length - notice.length;
  if (availableForBody <= 0) {
    // Tight budget: preserve the full notice intact rather than cutting it.
    return notice;
  }

  let truncatedBody: string;
  if (availableForBody > TRUNCATION_MARKER.length) {
    truncatedBody = `${bodyWithoutDuplicateNotice
      .slice(0, availableForBody - TRUNCATION_MARKER.length)
      .trimEnd()}${TRUNCATION_MARKER}`;
  } else if (availableForBody === 1) {
    truncatedBody = "…";
  } else {
    truncatedBody = `${bodyWithoutDuplicateNotice.slice(0, availableForBody - 1).trimEnd()}…`;
  }

  return `${truncatedBody}${separator}${notice}`;
}
