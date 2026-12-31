import { AsyncLocalStorage } from "node:async_hooks";
import type { ShowcaseRequest } from "@permitzip/bim-script";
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
 * Each key binds the exact `apply_with.args` to the caller and conversation
 * or a host-supplied reconnect scope. The ledger answers within `APPLY_ANSWER_MS`: with its result, or with `pending`
 * (what it waits for, the approval link when the host has one, an
 * `apply_id`). The apply carries on. The same call again (same
 * `apply_with.args`) joins a retained apply: `pending` while it
 * runs, then the result it ended with. Nothing about approval changes: the
 * apply still lands only after the person approves it.
 *
 * A server render (`rendering.renderStill` / `renderFlythrough`) can run for
 * minutes, and a long sheet set can take most of one to print, in an apply or
 * in a read-only `bim_run_script`. A run uses the same
 * ledger (`tool: "bim_run_script"`), but answers pending only once a render
 * or a print has started (or a wait below): any other run answers when it ends, as before. The same
 * arguments again join the render and then read the run's answer, once. While
 * a call waits, render progress goes to the client as MCP progress
 * notifications when it sent a progressToken.
 *
 * The automated checks of a branch that brings a whole building take minutes
 * too (`branches.proposeMerge`, a pull request read by id). A run may answer
 * pending while it waits for them (`duringBranchChecks`). What it then ended
 * with is read back only while the branch or review is still current.
 *
 * So can external simulations (`thermal.runEnergyPlus`), several in one run. A
 * run may answer pending while it waits for them (`duringAnalyses`), so a
 * client learns that the same call reads the result before it gives up. The
 * result is for the model as it was when the run started.
 *
 * An apply often saves in seconds and then spends longer checking what landed or making files. Once the model server
 * has confirmed the save, a pending answer says so, with its revision (`noteApplySaved`): `save_confirmed: true`. Without
 * that field the save isn't confirmed.
 *
 * An apply is a historical receipt: later edits must never restart a save.
 *
 * A run's answer is read only by the calls waiting on it. When every one of
 * them has left and none came back within `ABANDONED_AFTER_MS`, the run is
 * told to stop (`abandonedRunSignal`), unless it already answered pending.
 * An apply is never told: it may still save.
 */

/** How long an apply works before it answers pending: well under the 60 s an MCP client waits by default. */
export const APPLY_ANSWER_MS = 40_000;
/** Applies one tool server tracks at once (a running one may be waiting up to the host's approval window). */
export const MAX_RUNNING_APPLIES = 256;
const MAX_ENDED = 256;
/** A poll waits at least this long to learn whether a run's ending still holds. Every poll asks again, so one that never waited for the answer would never show the ending. */
const HOLDS_MS = 5_000;
/** How long a run goes on with nobody waiting: a client that gave up often sends the same call again, and joins it. */
export const ABANDONED_AFTER_MS = 30_000;
/** How long an ended apply that answered pending can still be read. */
const ENDED_KEEP_MS = 24 * 60 * 60_000;

export type ApplyPhase = "checking" | "branch_checks" | "simulating" | "approval" | "saving" | "after_save" | "rendering";

/** How far a long call is: `done` 0 to 1, and what it is doing, in words. */
export interface LongCallProgress {
  readonly done: number;
  readonly message: string;
}

/** The tools whose long calls the ledger answers. */
export type LongCallTool = "bim_apply_output" | "bim_run_script";

/** Where the person approves, as a gate announces it while it waits. */
export interface ApprovalWaiting {
  readonly url?: string;
  readonly message: string;
}

/** Bind a replay to what the original call actually read, not a mutable branch name. */
export interface ApplyAccess {
  readonly modelId: string;
  readonly branch: string | null;
  /** Where the branch's revision numbers started (`branchStartOf`); null on Main. */
  readonly branchStart: string | null;
  readonly script: boolean;
  readonly privateNotes: boolean;
  /** Other lines of the model whose questions the call read (`reads.branchQuestions`), by id. */
  readonly lines?: readonly string[];
}

interface Running {
  /** The whole key: the same call has it in every process. */
  readonly saveKey: string;
  access: ApplyAccess | undefined;
  readonly id: string;
  readonly callerId: string;
  readonly startedAt: number;
  phase: ApplyPhase;
  showcase?: ShowcaseRequest["action"];
  /** The revision the model server confirmed, while the work after the save goes on. */
  savedRevision: number | undefined;
  approval: ApprovalWaiting | undefined;
  answeredPending: boolean;
  done: Promise<ToolResult>;
  progress: LongCallProgress | undefined;
  /** Calls waiting on this one that asked for progress notifications. */
  readonly listeners: Set<(progress: LongCallProgress) => void>;
  /** Settles once this call may answer pending (an apply at once; a run once a render, a print, a simulation or a branch's checks start). */
  readonly pendable: Promise<void>;
  readonly markPendable: () => void;
  /** It may answer pending whenever it is late, so it can wait long for the person. */
  readonly pendingAtOnce: boolean;
  /** Calls whose client is still there to read the answer. */
  waiting: number;
  alone: ReturnType<typeof setTimeout> | undefined;
  readonly abandoned: AbortController;
  /** Whether what this run found still holds, asked as the call that wants to read it (`pinRunFreshness`). */
  holds: ((extra: unknown) => Promise<boolean>) | undefined;
}

const current = new AsyncLocalStorage<Running>();

export function pinApplyAccess(access: ApplyAccess): void {
  const running = current.getStore();
  if (running) running.access ??= access;
}

/** Live release state belongs to the host. Polls retain a stable call ID, never a cached link. */
export function markShowcase(action: ShowcaseRequest["action"]): string | undefined {
  const running = current.getStore();
  if (running) running.showcase = action;
  return running?.id;
}

/** Inside an apply: what its edit is saved under, so the same call can find that save after a restart. */
export function applySaveKey(): string | undefined {
  return current.getStore()?.saveKey;
}

/** Inside a run: aborted once nobody waits for its answer any more. */
export function abandonedRunSignal(): AbortSignal | undefined {
  return current.getStore()?.abandoned.signal;
}

/** The call also read these lines (questions, watched values): a replay needs them readable too. */
export function pinApplyLines(lines: readonly string[]): void {
  const running = current.getStore();
  if (running?.access) running.access = { ...running.access, lines: [...new Set([...(running.access.lines ?? []), ...lines])] };
}

/** The lines this call's answer needs readable, for any other cache that keeps the answer. */
export function pinnedApplyLines(): readonly string[] {
  return current.getStore()?.access?.lines ?? [];
}

/** Inside an apply: what it waits for now (the gate and the edit say it). */
export function setApplyPhase(phase: ApplyPhase): void {
  const running = current.getStore();
  if (running) running.phase = phase;
}

/** Inside an apply: the model server confirmed the save as this revision. Only its own answer may call this, never a sent request. */
export function noteApplySaved(revision: number): void {
  const running = current.getStore();
  if (!running) return;
  running.savedRevision = revision;
  running.phase = "after_save";
}

/**
 * Inside a ledger call: waits for a branch's automated checks. A run may
 * answer pending from here on. The checks go on and run once, whoever waits.
 */
export const duringBranchChecks = <T>(work: () => Promise<T>): Promise<T> => duringLongWait("branch_checks", work);

/** Inside a ledger call: waits for external simulations. A run may answer pending from here on. They go on and run once, whoever waits. */
export const duringAnalyses = <T>(work: () => Promise<T>): Promise<T> => duringLongWait("simulating", work);

async function duringLongWait<T>(phase: "branch_checks" | "simulating", work: () => Promise<T>): Promise<T> {
  const running = current.getStore();
  if (!running) return work();
  const before = running.phase;
  running.phase = phase;
  running.markPendable();
  try {
    return await work();
  } finally {
    running.phase = before;
  }
}

/** Inside a run: an ending nobody read yet is shown only while `holds` says so. Otherwise the same call runs again. */
export function pinRunFreshness(check: (extra: unknown) => Promise<boolean>, kind: "branch_checks" | "revision" = "branch_checks"): void {
  const running = current.getStore();
  if (!running) return;
  // Only checks that can launch more work may answer pending. A revision read is
  // repeated on every poll, so marking it pending can make a finished run
  // permanently unreadable when the read takes longer than the polling budget.
  const holds = kind === "revision" ? check : (reader: unknown) => duringBranchChecks(() => check(reader));
  const prior = running.holds;
  running.holds = prior ? async reader => await prior(reader) && await holds(reader) : holds;
}

/**
 * Inside a ledger call: a render's or a print's progress. The call is now rendering (a run
 * may answer pending from here on), and every waiting call that sent a
 * progressToken gets an MCP progress notification. A no-op outside one.
 */
export function reportLongCallProgress(progress: LongCallProgress): void {
  const running = current.getStore();
  if (!running) return;
  running.phase = "rendering";
  running.progress = { done: Math.max(0, Math.min(1, Number.isFinite(progress.done) ? progress.done : 0)), message: progress.message.slice(0, 300) };
  running.markPendable();
  for (const listener of running.listeners) listener(running.progress);
}

/**
 * Inside an apply: how a gate names where the person approves while it waits,
 * and whether the call already answered pending. Absent outside an apply.
 */
export function applyApprovalHooks(): { waiting(where: ApprovalWaiting): void; answeredPending(): boolean; readonly canAnswerPending: boolean } | undefined {
  const running = current.getStore();
  if (!running) return undefined;
  return {
    waiting(where) {
      running.approval = { message: running.showcase ? "Showcase approval requested" : where.message.slice(0, 600), ...(where.url ? { url: where.url.slice(0, 600) } : {}) };
    },
    answeredPending: () => running.answeredPending,
    canAnswerPending: running.pendingAtOnce,
  };
}

/** Whether an earlier result may be shown again. "renumbered": yes, but the branch was rebased since, so its revision numbers name other work. */
export type ReplayAllowed = boolean | "renumbered";

export interface ApplyLedgerOptions {
  readonly answerMs?: number;
  readonly now?: () => number;
  /** An apply that answered pending ended: its result, for the host to settle what it tracks for that call. */
  readonly ended?: (extra: unknown, result: ToolResult) => void | Promise<void>;
  /** Whose calls these are (default `bim_apply_output`): the words, the id, and when a call may answer pending. */
  readonly tool?: LongCallTool;
}

export interface ApplyCall {
  /** Collect only this pending render. An expired, consumed or mismatched run never starts new work. */
  readonly pendingRenderId?: string;
  /** A fresh creation preview has a unique identity even when its source has not changed. */
  readonly distinctCreation?: boolean;
  /** The apply's identity: retry scope, caller and exact apply_with.args. */
  readonly key: string;
  readonly callerId: string;
  readonly extra: unknown;
  /** Aborts when this call's client can no longer read an answer. Absent: it is taken to be there. */
  readonly left?: AbortSignal | undefined;
  readonly modelId: string | undefined;
  /** Time already used by the script before it asked for a separate pending comparison. */
  readonly elapsedMs?: number;
  /** The apply itself, run once. */
  readonly work: () => Promise<ToolResult>;
  /** Before an earlier apply's result is shown again: the caller may still read this model (refusal otherwise), and its revisions still count from where they did. */
  readonly stillAllowed: (access: ApplyAccess | undefined) => Promise<ReplayAllowed>;
}

export interface ApplyLedger {
  answer(call: ApplyCall): Promise<ToolResult>;
}

const json = (value: unknown): ToolResult => ({ content: [{ type: "text", text: stringifyToolJson(value) }] });

/** A refused retry cannot undo earlier work or promise that pending work will stop. `nothing_changed` is about the retry; the message says what the first call may have done. */
export function refusedReplay(state: "pending" | "ended" | "unknown"): ToolResult {
  return json({
    status: "refused",
    message: "Cannot verify access to the original result. This retry changed nothing. If the first call was an apply, it may already have saved, or may still save. Check the model and your permissions before trying again.",
    ...(state === "pending" ? { apply_pending: true } : state === "ended" ? { nothing_changed: true } : {}),
  });
}

interface Receipt { readonly action?: unknown; readonly status?: unknown; readonly kind?: unknown; readonly revision?: unknown; readonly exported_files?: unknown }

function receiptOf(result: ToolResult): Receipt {
  const first = result.content[0];
  if (result.isError || !first || first.type !== "text") return {};
  try {
    const parsed: unknown = JSON.parse(first.text);
    return typeof parsed === "object" && parsed !== null ? parsed : {};
  } catch {
    return {};
  }
}

function statusOf(result: ToolResult): string | undefined {
  const { status } = receiptOf(result);
  return typeof status === "string" ? status : undefined;
}

/**
 * The answer to an apply sent again: its first result, unless that is an edit saved before a rebase renumbered the
 * branch. The save may have been undone and folded away, and an outside client's fresh output on the reused number
 * is the same call as a retry, so the old receipt can't be shown as if it still held.
 */
export function replayedResult(result: ToolResult, allowed: ReplayAllowed): ToolResult {
  if (allowed === false) return refusedReplay(statusOf(result) === "pending" ? "pending" : "ended");
  const { status, kind, revision } = receiptOf(result);
  if (allowed === true || status !== "saved" || kind === "branch_action") return result;
  return json({
    status: "refused",
    code: "branch_rebased",
    message: `This exact apply was already saved${typeof revision === "number" ? ` as Rev ${revision}` : ""}, but the branch has been rebased since and its revisions are numbered again, so that save may no longer be on it. This call saved nothing.`,
    next: "Read the branch first. If the change is missing, run bim_run_script again and send the new apply_with.args unchanged. A client that can't send branch_start, or that runs scripts itself, gives the output a new label first.",
    nothing_changed: true,
  });
}

/**
 * A saved model edit pins the revision it was previewed on and where its
 * branch's numbers started (`branch_start`), so the same call again can only
 * be a retry. An outside client's call may carry no start: `replayedResult`
 * refuses that one after a rebase. A branch action (rebase, propose a merge,
 * comment, close, checkout) can be asked for again with the same arguments
 * after other work: it must run, not read the last one's "saved".
 */
function onlyARetry(result: ToolResult, call: ApplyCall): boolean {
  const { status, kind, action } = receiptOf(result);
  return status === "saved" && (kind !== "branch_action" || (call.distinctCreation === true && action === "create"));
}

const READ_AGAIN = "Call bim_apply_output again with exactly the same apply_with.args to read this apply's result. While the server retains the apply, this joins it or reads its ending. Do not preview it again or split the script, unless it answers stale_preview: then the model changed while it waited and only a new preview can be approved. After a sign-in change or long delay, check the model before retrying.";
const READ_SAVED_AGAIN = "The change is saved. Do not preview it or send it as a new change. To read the check of what landed and any files, call bim_apply_output again with exactly the same apply_with.args. While the server retains the apply, this joins it or reads its ending.";
const READ_CHECKS_AGAIN = "Call bim_run_script again with exactly the same arguments in a minute to read this run's answer. The checks go on on the server and run once: while they run the answer is pending again; once they end you get the run's whole answer. If the branch was saved meanwhile, the same call checks its new revision. Don't change the script or preview something else to hurry them.";
const READ_RUN_AGAIN = "Call bim_run_script again with exactly the same arguments to read this run's answer. The render or print goes on on the server and runs once: while it runs the answer is pending again; once it ends you get the run's whole answer with its exported_files, once. Changing the script, values or model starts a new render.";

const READ_SIMULATION_AGAIN = "Call bim_run_script again with exactly the same arguments in a minute to read this run's answer. The simulation goes on on the server and runs once: while it runs the answer is pending again; once it ends you get the run's whole answer, once, for the model as it was when the run started. Changing the script or values starts a new simulation.";

interface ToolWords {
  readonly idField: "apply_id" | "run_id";
  readonly idPrefix: string;
  readonly next: string;
  /** Instead of `next`, while it waits for one of these. */
  readonly nextIn?: Partial<Record<ApplyPhase, string>>;
  readonly tooMany: string;
  readonly failed: (message: string) => string;
  /** A run answers pending only once it renders, simulates or waits for a branch's checks; an apply whenever it is late. */
  readonly pendingAtOnce: boolean;
}

const TOOL_WORDS: Readonly<Record<LongCallTool, ToolWords>> = {
  bim_apply_output: {
    idField: "apply_id",
    idPrefix: "apply_",
    next: READ_AGAIN,
    tooMany: "Too many applies are still running on this connection. Wait for one to end, then send this again.",
    failed: (message) => `Not applied: ${message}. Nothing changed.`,
    pendingAtOnce: true,
  },
  bim_run_script: {
    idField: "run_id",
    idPrefix: "run_",
    next: READ_RUN_AGAIN,
    nextIn: { branch_checks: READ_CHECKS_AGAIN, simulating: READ_SIMULATION_AGAIN },
    tooMany: "Too many runs are still running on this connection. Wait for one to end, then send this again.",
    failed: (message) => `The script couldn't be run: ${message}. Nothing changed.`,
    pendingAtOnce: false,
  },
};

function waitingWords(running: Running, tool: LongCallTool): string {
  if (running.phase === "rendering") {
    const doing = running.progress?.message ?? "Rendering on the server.";
    return tool === "bim_apply_output" && running.savedRevision === undefined ? `The change is saved; its files are being made from the saved revision. ${doing}` : doing;
  }
  if (running.phase === "branch_checks") return "The automated checks of the branch are still running on the server. A branch that changes many sheets takes minutes. Nothing is proposed or saved yet.";
  if (running.phase === "simulating") return "The simulation is still running on the server. Several in one script run in turn and can take minutes.";
  if (running.phase === "approval") {
    // A publication already has a saved snapshot. Keep host prompt details out of polls.
    if (running.showcase) return running.approval?.url
      ? `The owner was asked to approve this showcase step at ${running.approval.url}.`
      : "The owner was asked to approve this showcase step.";
    const waiting = running.approval?.url ? `Waiting for the person to approve it at ${running.approval.url}.` : running.approval?.message.replace(/\.?$/, ".") ?? "Waiting for the person to approve it.";
    return `${waiting} Nothing is saved until they approve.`;
  }
  if (running.phase === "after_save") return "Comparing what landed with the preview, and making any files.";
  if (running.phase === "saving") return "Approved and sent; waiting for the model server to confirm the save.";
  return "Still re-running and checking the script on the model (the model server is slow).";
}

// Include only the operation. Release IDs, links and the current publication
// state are read from the host, never from an old pending answer.
const showcaseSteps: Record<ShowcaseRequest["action"], string> = {
  meetingLink: "Creating a meeting link lets anyone with the link book a time.",
  revokeMeetingLink: "Closing a meeting link disables booking and its appointment lobbies.",
  save: "Saving a private snapshot does not publish it. Publication needs a separate owner approval.",
  publish: "Publishing makes the saved walk and its cover public to anyone with the link.",
  cover: "A cover change on a public walk is visible immediately. Changing a private snapshot’s cover keeps it private.",
  withdraw: "Withdrawal retires both the public link and the release ID.",
  status: "Reading showcase status does not change a release.",
};

function pendingBody(running: Running, modelId: string | undefined, now: number, tool: LongCallTool): ToolResult {
  const words = TOOL_WORDS[tool];
  const saved = running.savedRevision;
  return json({
    status: "pending",
    ...(saved === undefined ? {} : { save_confirmed: true, revision: saved }),
    [words.idField]: running.id,
    waiting_for: running.phase,
    ...(running.phase === "approval" && running.approval?.url ? { approval_url: running.approval.url } : {}),
    ...(running.phase === "rendering" && running.progress ? { progress_percent: Math.floor(running.progress.done * 100) } : {}),
    running_s: Math.max(0, Math.round((now - running.startedAt) / 1000)),
    message: `${saved === undefined ? "Not finished yet:" : `Saved as Rev ${saved}. Not finished yet:`} ${waitingWords(running, tool)}`,
    ...(running.showcase && { kind: "showcase", action: running.showcase }),
    next: running.showcase
      ? showcaseSteps[running.showcase] + (running.showcase === "meetingLink" || running.showcase === "revokeMeetingLink"
        ? " Check the link status in Meet before retrying the exact same request."
        : " Check rendering.showcaseRelease with action status before retrying the exact same request.")
      : saved === undefined ? words.nextIn?.[running.phase] ?? words.next : READ_SAVED_AGAIN,
    ...(modelId ? { model_id: modelId } : {}),
  });
}

type ProgressExtra = {
  readonly _meta?: { readonly progressToken?: string | number };
  readonly sendNotification?: (notification: { method: string; params?: Record<string, unknown> }) => Promise<void>;
};

/** MCP progress notifications for a call that sent a progressToken, in percent, only ever rising. */
function progressNotifier(extra: unknown): ((progress: LongCallProgress) => void) | undefined {
  if (typeof extra !== "object" || extra === null) return undefined;
  const { _meta, sendNotification } = extra as ProgressExtra;
  const progressToken = _meta?.progressToken;
  if (progressToken === undefined || typeof sendNotification !== "function") return undefined;
  let last = -1;
  return (progress) => {
    const percent = Math.floor(progress.done * 1000) / 10;
    if (percent <= last) return;
    last = percent;
    sendNotification({ method: "notifications/progress", params: { progressToken, progress: percent, total: 100, message: progress.message } }).catch(() => {
      // A client that went away no longer needs progress; the call goes on.
    });
  };
}

export function createApplyLedger(options: ApplyLedgerOptions = {}): ApplyLedger {
  const tool = options.tool ?? "bim_apply_output";
  const words = TOOL_WORDS[tool];
  const answerMs = options.answerMs ?? APPLY_ANSWER_MS;
  // Reserve time inside the 40 s deadline to check access before revealing a link.
  const initialWaitMs = Math.min(answerMs, APPLY_ANSWER_MS - 5_000);
  const now = options.now ?? Date.now;
  const running = new Map<string, Running>();
  /**
   * Results the caller may not have read: every apply that answered pending, and every saved model edit. A client
   * that gave up while the server was busy never saw a pending answer; its retry reads the save instead of running
   * again. An edit that wrote files is kept only when it answered pending, as its files have their own list.
   */
  const ended = new Map<string, { readonly answeredPending: boolean; readonly access: ApplyAccess | undefined; readonly callerId: string; readonly result: ToolResult; readonly at: number; readonly applyId: string; readonly holds: Running["holds"] }>();

  const forget = () => {
    const cutoff = now() - ENDED_KEEP_MS;
    for (const [key, item] of ended) if (item.at < cutoff) ended.delete(key);
    while (ended.size > MAX_ENDED) {
      const oldest = ended.keys().next().value;
      if (oldest === undefined) break;
      ended.delete(oldest);
    }
  };

  /** This call waits on the run until its client leaves. */
  function attend(call: ApplyCall, entry: Running): void {
    if (tool === "bim_apply_output") return;
    entry.waiting += 1;
    clearTimeout(entry.alone);
    const leave = () => {
      entry.waiting -= 1;
      if (entry.waiting > 0 || running.get(call.key) !== entry) return;
      entry.alone = setTimeout(() => {
        if (entry.answeredPending || running.get(call.key) !== entry) return;
        // The same call sent later starts again: it must not join a run that is stopping.
        running.delete(call.key);
        entry.abandoned.abort(new Error("Stopped: nobody was waiting for the answer any more"));
      }, ABANDONED_AFTER_MS);
      entry.alone.unref?.();
    };
    if (call.left?.aborted) leave();
    else call.left?.addEventListener("abort", leave, { once: true });
  }

  async function shown(call: ApplyCall, access: ApplyAccess | undefined, result: ToolResult, applyId?: string, budgetMs = APPLY_ANSWER_MS): Promise<ToolResult> {
    const kept = ended.get(call.key);
    let allowed: ReplayAllowed = false;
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
    const answer = replayedResult(result, allowed);
    if (answer !== result) return answer;
    // A waiting poll and a later retry must both pass the read check before
    // consuming a one-shot result, even when the action itself ended refused.
    // A second reader may already have consumed it and started new work.
    if (kept?.result === result && !onlyARetry(result, call) && ended.get(call.key) === kept) ended.delete(call.key);
    return applyId ? withCallId(result, words.idField, applyId) : result;
  }

  async function await_(call: ApplyCall, entry: Running, budgetMs: number, initial = false): Promise<ToolResult> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Late once the budget is spent and the call may answer pending (a run: once it renders).
    const late = new Promise<"late">((resolve) => {
      timer = setTimeout(() => void entry.pendable.then(() => resolve("late")), budgetMs);
      timer.unref?.();
    });
    const notify = progressNotifier(call.extra);
    if (notify) {
      entry.listeners.add(notify);
      if (entry.progress) notify(entry.progress);
    }
    try {
      const first = await Promise.race([entry.done, late]);
      if (first !== "late") return first;
      entry.answeredPending = true;
      const result = pendingBody(entry, call.modelId, now(), tool);
      // Check the same snapshot that produced the link, before a later
      // transition to "saving" can change the phase. Polls check below.
      if (initial && entry.phase === "approval" && entry.approval) {
        return shown(call, entry.access, result, undefined, APPLY_ANSWER_MS - budgetMs);
      }
      // The same check before naming a revision. One that can't finish in time leaves the plain pending answer.
      if (initial && entry.savedRevision !== undefined) {
        const plain = pendingBody({ ...entry, savedRevision: undefined, phase: "saving" }, call.modelId, now(), tool);
        return await shown(call, entry.access, result, undefined, APPLY_ANSWER_MS - budgetMs) === result ? result : plain;
      }
      return result;
    } finally {
      if (timer) clearTimeout(timer);
      if (notify) entry.listeners.delete(notify);
    }
  }

  return {
    async answer(call) {
      forget();
      const before = ended.get(call.key);
      if (call.pendingRenderId !== undefined) {
        const active = running.get(call.key);
        const id = before?.answeredPending ? before.applyId : active?.answeredPending ? active.id : undefined;
        if (tool !== "bim_run_script" || before?.holds || id !== call.pendingRenderId) {
          return json({ status: "refused", message: "No matching pending render remains available. Check the model's files before starting a new render.", nothing_changed: true });
        }
      }
      if (before && before.callerId !== call.callerId) return refusedReplay("unknown");
      if (before && !before.holds) {
        return shown(call, before.access, before.result, before.answeredPending ? before.applyId : undefined);
      }
      const joined = running.get(call.key);
      if (joined) {
        if (joined.callerId !== call.callerId) return refusedReplay("unknown");
        attend(call, joined);
        // Concurrent callers share the initial wait. Only shorten polls once
        // a pending answer has actually been sent, or an ordinary concurrent
        // save would enter the pending cache after just one second.
        const waitMs = joined.answeredPending ? Math.min(1_000, initialWaitMs) : initialWaitMs;
        const result = await await_(call, joined, waitMs);
        return shown(call, joined.access, result, joined.answeredPending ? joined.id : undefined, APPLY_ANSWER_MS - waitMs);
      }
      if (running.size >= MAX_RUNNING_APPLIES) {
        return json({ status: "refused", message: words.tooMany, nothing_changed: true });
      }
      const pendable = Promise.withResolvers<void>();
      if (words.pendingAtOnce) pendable.resolve();
      const entry: Running = {
        saveKey: call.key,
        access: before?.access,
        id: `${words.idPrefix}${call.key.slice(0, 24)}`,
        callerId: call.callerId,
        startedAt: now(),
        phase: "checking",
        savedRevision: undefined,
        approval: undefined,
        answeredPending: false,
        done: Promise.resolve(json({})),
        progress: undefined,
        listeners: new Set(),
        pendable: pendable.promise,
        markPendable: () => pendable.resolve(),
        pendingAtOnce: words.pendingAtOnce,
        waiting: 0,
        alone: undefined,
        abandoned: new AbortController(),
        holds: undefined,
      };
      entry.done = current.run(entry, async () => {
        try {
          // Reading a changed review can itself start a long check. Share that wait
          // across polls and let it answer pending, just like the original run.
          const holds = before?.holds;
          if (before && holds) {
            if (await Promise.resolve().then(() => holds(call.extra)).catch(() => false)) {
              entry.holds = holds;
              return before.result;
            }
            ended.delete(call.key);
            entry.access = undefined;
          }
          return await call.work();
        } catch (err) {
          return { content: [{ type: "text" as const, text: words.failed(err instanceof Error ? err.message : String(err)) }], isError: true };
        }
      });
      running.set(call.key, entry);
      attend(call, entry);
      void entry.done.then(async (result) => {
        clearTimeout(entry.alone);
        if (running.get(call.key) === entry) running.delete(call.key);
        const { answeredPending } = entry;
        // Release links and company permissions can change without a model edit.
        // Only the host can answer a retry, including a poll after a pending reply.
        if (!entry.showcase) {
          if (!answeredPending && (tool !== "bim_apply_output" || !onlyARetry(result, call) || receiptOf(result).exported_files !== undefined)) return;
          ended.set(call.key, { answeredPending, access: entry.access, callerId: entry.callerId, result, at: now(), applyId: entry.id, holds: tool === "bim_run_script" ? entry.holds : undefined });
          forget();
        }
        if (!answeredPending) return;
        try {
          await options.ended?.(call.extra, result);
        } catch (err) {
          console.error(`[mcp:${tool}] settling a call that answered pending failed`, err);
        }
      });
      if (!before) return await_(call, entry, Math.max(0, initialWaitMs - (call.elapsedMs ?? 0)), true);
      const result = await await_(call, entry, Math.max(initialWaitMs, HOLDS_MS), true);
      return shown(call, entry.access, result, entry.id, APPLY_ANSWER_MS - initialWaitMs);
    },
  };
}

/** The call's id beside an earlier result read again, so the agent can match it to the pending answer. */
function withCallId(result: ToolResult, idField: ToolWords["idField"], applyId: string): ToolResult {
  const [first, ...rest] = result.content;
  if (result.isError || !first || first.type !== "text") return result;
  try {
    const parsed = JSON.parse(first.text) as unknown;
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return result;
    return { ...result, content: [{ ...first, text: stringifyToolJson({ ...parsed, [idField]: applyId }) }, ...rest] };
  } catch {
    return result;
  }
}
