import { AsyncLocalStorage } from "node:async_hooks";
import { stringifyToolJson } from "../answers";
import type { ToolResult } from "../host";

/**
 * A long `bim_apply_output` answers "pending" instead of timing out.
 *
 * An MCP client gives up on a tool call after about 60 s (the SDK's default
 * request timeout); some after 120 s. A slow model server (reads of 25 s),
 * a large result or a person who has not approved yet can keep an apply
 * longer than that. The client then reports a timeout while the apply goes
 * on and may still save, so the agent cannot tell whether anything landed.
 *
 * Every apply runs once per conversation and exact `apply_with.args`. It
 * answers within `APPLY_ANSWER_MS`: with its result, or with `pending`
 * (what it waits for, the approval link when the host has one, an
 * `apply_id`). The apply carries on. The same call again (same
 * `apply_with.args`) joins it and never lands it twice: `pending` while it
 * runs, then the result it ended with. Nothing about approval changes: the
 * apply still lands only after the person approves it.
 */

/** How long an apply works before it answers pending: well under the 60 s an MCP client waits by default. */
export const APPLY_ANSWER_MS = 40_000;
/** Applies one tool server tracks at once (a running one may be waiting up to the host's approval window). */
export const MAX_RUNNING_APPLIES = 256;
const MAX_ENDED = 256;
/** How long an ended apply that answered pending can still be read. */
const ENDED_KEEP_MS = 24 * 60 * 60_000;

export type ApplyPhase = "checking" | "approval" | "saving";

/** Where the person approves, as a gate announces it while it waits. */
export interface ApprovalWaiting {
  readonly url?: string;
  readonly message: string;
}

/** Bind a replay to what the original call actually read, not a mutable branch name. */
export interface ApplyAccess {
  readonly modelId: string;
  readonly branch: string | null;
  readonly script: boolean;
  readonly privateNotes: boolean;
}

interface Running {
  access: ApplyAccess | undefined;
  readonly id: string;
  readonly callerId: string;
  readonly startedAt: number;
  phase: ApplyPhase;
  approval: ApprovalWaiting | undefined;
  answeredPending: boolean;
  done: Promise<ToolResult>;
}

const current = new AsyncLocalStorage<Running>();

export function pinApplyAccess(access: ApplyAccess): void {
  const running = current.getStore();
  if (running) running.access ??= access;
}

/** Inside an apply: what it waits for now (the gate and the edit say it). */
export function setApplyPhase(phase: ApplyPhase): void {
  const running = current.getStore();
  if (running) running.phase = phase;
}

/**
 * Inside an apply: how a gate names where the person approves while it waits,
 * and whether the call already answered pending. Absent outside an apply.
 */
export function applyApprovalHooks(): { waiting(where: ApprovalWaiting): void; answeredPending(): boolean } | undefined {
  const running = current.getStore();
  if (!running) return undefined;
  return {
    waiting(where) {
      running.approval = { message: where.message.slice(0, 600), ...(where.url ? { url: where.url.slice(0, 600) } : {}) };
    },
    answeredPending: () => running.answeredPending,
  };
}

export interface ApplyLedgerOptions {
  readonly answerMs?: number;
  readonly now?: () => number;
  /** An apply that answered pending ended: its result, for the host to settle what it tracks for that call. */
  readonly ended?: (extra: unknown, result: ToolResult) => void | Promise<void>;
}

export interface ApplyCall {
  /** The apply's identity: the conversation, the caller and the exact apply_with.args. */
  readonly key: string;
  readonly callerId: string;
  readonly extra: unknown;
  readonly modelId: string | undefined;
  /** The apply itself, run once. */
  readonly work: () => Promise<ToolResult>;
  /** Before an earlier apply's result is shown again: the caller may still read this model (refusal otherwise). */
  readonly stillAllowed: (access: ApplyAccess | undefined) => Promise<boolean>;
}

export interface ApplyLedger {
  answer(call: ApplyCall): Promise<ToolResult>;
}

const json = (value: unknown): ToolResult => ({ content: [{ type: "text", text: stringifyToolJson(value) }] });

function statusOf(result: ToolResult): string | undefined {
  const first = result.content[0];
  if (result.isError || !first || first.type !== "text") return undefined;
  try {
    const parsed = JSON.parse(first.text) as { status?: unknown };
    return typeof parsed.status === "string" ? parsed.status : undefined;
  } catch {
    return undefined;
  }
}

const READ_AGAIN = "Call bim_apply_output again with exactly the same apply_with.args to read this apply's result. It never lands twice: while it runs the answer is pending again; once it ends you get what it ended with (saved, refused or not approved). Do not preview it again or split the script.";

function waitingWords(running: Running): string {
  if (running.phase === "approval") {
    const waiting = running.approval?.url ? `Waiting for the person to approve it at ${running.approval.url}.` : running.approval?.message.replace(/\.?$/, ".") ?? "Waiting for the person to approve it.";
    return `${waiting} Nothing is saved until they approve.`;
  }
  if (running.phase === "saving") return "Approved and sent; waiting for the model server to confirm the save.";
  return "Still re-running and checking the script on the model (the model server is slow).";
}

function pendingBody(running: Running, modelId: string | undefined, now: number): ToolResult {
  return json({
    status: "pending",
    apply_id: running.id,
    waiting_for: running.phase,
    ...(running.phase === "approval" && running.approval?.url ? { approval_url: running.approval.url } : {}),
    running_s: Math.max(0, Math.round((now - running.startedAt) / 1000)),
    message: `Not finished yet: ${waitingWords(running)}`,
    next: READ_AGAIN,
    ...(modelId ? { model_id: modelId } : {}),
  });
}

export function createApplyLedger(options: ApplyLedgerOptions = {}): ApplyLedger {
  const answerMs = options.answerMs ?? APPLY_ANSWER_MS;
  // Reserve time inside the 40 s deadline to check access before revealing a link.
  const initialWaitMs = Math.min(answerMs, APPLY_ANSWER_MS - 5_000);
  const now = options.now ?? Date.now;
  const running = new Map<string, Running>();
  /** Results of applies that answered pending, for the call that reads them. */
  const ended = new Map<string, { readonly access: ApplyAccess | undefined; readonly callerId: string; readonly result: ToolResult; readonly at: number; readonly applyId: string }>();

  const forget = () => {
    const cutoff = now() - ENDED_KEEP_MS;
    for (const [key, item] of ended) if (item.at < cutoff) ended.delete(key);
    while (ended.size > MAX_ENDED) {
      const oldest = ended.keys().next().value;
      if (oldest === undefined) break;
      ended.delete(oldest);
    }
  };

  const refused = (pending = false) => json({
    status: "refused",
    message: "Cannot verify access to the original result. Check the model and your permissions.",
    // Refusing to disclose the link does not cancel the original apply.
    ...(pending ? { apply_pending: true } : {}),
  });

  async function shown(call: ApplyCall, access: ApplyAccess | undefined, result: ToolResult, applyId?: string, budgetMs = APPLY_ANSWER_MS): Promise<ToolResult> {
    let allowed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      // A slow authorization read must not turn a status poll into a client timeout.
      const timeout = new Promise<false>((resolve) => {
        timer = setTimeout(() => resolve(false), budgetMs);
        timer.unref?.();
      });
      allowed = await Promise.race([call.stillAllowed(access), timeout]);
    } catch {
      allowed = false;
    } finally {
      if (timer) clearTimeout(timer);
    }
    if (!allowed) return refused(statusOf(result) === "pending");
    return applyId ? withApplyId(result, applyId) : result;
  }

  async function await_(call: ApplyCall, entry: Running, budgetMs: number, initial = false): Promise<ToolResult> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<"late">((resolve) => {
      timer = setTimeout(() => resolve("late"), budgetMs);
      timer.unref?.();
    });
    try {
      const first = await Promise.race([entry.done, late]);
      if (first !== "late") {
        // This call read the ending itself: only a saved result stays to be read again.
        const kept = ended.get(call.key);
        if (kept?.applyId === entry.id && statusOf(first) !== "saved") ended.delete(call.key);
        return first;
      }
      entry.answeredPending = true;
      const result = pendingBody(entry, call.modelId, now());
      // Check the same snapshot that produced the link, before a later
      // transition to "saving" can change the phase. Polls check below.
      if (initial && entry.phase === "approval" && entry.approval) {
        return shown(call, entry.access, result, undefined, APPLY_ANSWER_MS - budgetMs);
      }
      return result;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  return {
    async answer(call) {
      forget();
      const before = ended.get(call.key);
      if (before && before.callerId === call.callerId) {
        // A saved result stays readable; any other ending is read once, so the same call can then try again.
        if (statusOf(before.result) !== "saved") ended.delete(call.key);
        return shown(call, before.access, before.result, before.applyId);
      }
      const joined = running.get(call.key);
      if (joined) {
        if (joined.callerId !== call.callerId) return refused();
        // Concurrent callers share the initial wait. Only shorten polls once
        // a pending answer has actually been sent, or an ordinary concurrent
        // save would enter the pending cache after just one second.
        const waitMs = joined.answeredPending ? Math.min(1_000, initialWaitMs) : initialWaitMs;
        const result = await await_(call, joined, waitMs);
        return shown(call, joined.access, result, joined.answeredPending ? joined.id : undefined, APPLY_ANSWER_MS - waitMs);
      }
      if (running.size >= MAX_RUNNING_APPLIES) {
        return json({ status: "refused", message: "Too many applies are still running on this connection. Wait for one to end, then send this again.", nothing_changed: true });
      }
      const entry: Running = {
        access: undefined,
        id: `apply_${call.key.slice(0, 24)}`,
        callerId: call.callerId,
        startedAt: now(),
        phase: "checking",
        approval: undefined,
        answeredPending: false,
        done: Promise.resolve(json({})),
      };
      entry.done = current.run(entry, async () => {
        try {
          return await call.work();
        } catch (err) {
          return { content: [{ type: "text" as const, text: `Not applied: ${err instanceof Error ? err.message : String(err)}. Nothing changed.` }], isError: true };
        }
      });
      running.set(call.key, entry);
      void entry.done.then(async (result) => {
        running.delete(call.key);
        if (!entry.answeredPending) return;
        ended.set(call.key, { access: entry.access, callerId: entry.callerId, result, at: now(), applyId: entry.id });
        forget();
        try {
          await options.ended?.(call.extra, result);
        } catch (err) {
          console.error("[mcp:bim_apply_output] settling an apply that answered pending failed", err);
        }
      });
      return await_(call, entry, initialWaitMs, true);
    },
  };
}

/** The apply's id beside an earlier result read again, so the agent can match it to the pending answer. */
function withApplyId(result: ToolResult, applyId: string): ToolResult {
  const [first, ...rest] = result.content;
  if (result.isError || !first || first.type !== "text") return result;
  try {
    const parsed = JSON.parse(first.text) as unknown;
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return result;
    return { ...result, content: [{ ...first, text: stringifyToolJson({ ...parsed, apply_id: applyId }) }, ...rest] };
  } catch {
    return result;
  }
}
