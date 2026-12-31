/**
 * Asking the person before an outside assistant changes a model.
 *
 * In order, the first way that works:
 * 1. The assistant's own approval box (MCP elicitation, form mode), when
 *    the assistant has one and the request has no plan review. The person answers there.
 *    A box closed without an answer is no decision: the page (2) still asks.
 * 2. An approval page in this app (/approvals/<id>). An assistant that can
 *    open links (MCP elicitation, URL mode) is asked to show it; the tool
 *    call waits a little under a minute for the answer, sending progress.
 * 3. If no one answered by then, the request stays on the approvals page
 *    for 30 minutes. An edit lands the moment the person approves it there;
 *    a script's output lands when the assistant sends it again.
 *
 * Requests are kept in the account database, so a restart of the server
 * loses none of them: an edit approved after a restart still lands, and a
 * retry approved before it still matches.
 *
 * Nothing here can be approved by the assistant: only the signed-in person
 * on the page, or the person in the assistant's own approval box.
 */
import { z } from "zod";
import { reviewPictureSchema } from "@permitzip/bim-kernel";
import { randomUUID } from "node:crypto";
import type { ScriptReviewFeedback } from "@permitzip/bim-mcp";
import { requestedPlanReview, returnedPlanReview, type ReturnedPlanReview } from "./approval-feedback";
import { approvalPlanEvidence, outdatedWords, standingAllowsApproval, type ApprovalPlanEvidence, type ApprovalStanding } from "./approval-plan";
import { approvalProvenance } from "./approval-provenance";
import type { AssistantApprovalRow, AssistantApprovalState, Db } from "./db";
import { keyedQueue } from "./keyed-queue";
import { approvalWork, savedByNewer, savedByNewerWords, supersedes, type ApprovalWork, type SavedByNewer } from "./approval-work";

export const APPROVAL_WAIT_MS = 50_000;
export const APPROVAL_KEEP_MS = 30 * 60_000;
const PROGRESS_EVERY_MS = 10_000;
/** Every page asks what is waiting every few seconds: compare a request with its model at most this often. */
const STANDING_KEEP_MS = 2_000;
/** The account database didn't answer: try again after this long. */
const TRY_AGAIN_MS = 5_000;
const TRIES = 12;
const APPLYING_WORDS = "Approved. Applying it now.";
const SEND_AGAIN_WORDS = "Approved. Tell your assistant to send it again; it lands then.";
const INTERRUPTED_WORDS = "Approved, but the app was interrupted before it could confirm the change. Check whether it is in the model before asking your assistant again.";
const EXPIRED_WORDS = "Nobody approved it within 30 minutes, so it was dropped. Nothing changed.";

export type ApprovalState = AssistantApprovalState;

export interface PendingApproval {
  readonly id: string;
  readonly userId: string;
  readonly clientName: string;
  readonly modelId: string;
  readonly modelName: string;
  /** One line the person reads: what lands and where. */
  readonly summary: string;
  readonly details: readonly string[];
  readonly createdAt: number;
  /** "edit": lands on approval even after the call returned. "retry": the assistant sends it again (a script's output). */
  readonly kind: "edit" | "retry";
  /** The request a retry must match (retry kind). */
  readonly key: string | null;
  readonly state: ApprovalState;
  /** What happened after the person answered, in words. */
  readonly outcome: string | null;
  /** What an approval applies, kept from the start, or (for a retry) optional presentation evidence, never an executable command. */
  readonly landing: unknown;
}

/** What the app shows about a request that is waiting for the person: only words they read, and where to answer. */
export interface WaitingApproval {
  readonly id: string;
  readonly assistant: string;
  /** The exact model or copy; empty for a library save. */
  readonly modelId: string;
  readonly modelName: string;
  readonly title: string;
  readonly askedAt: number;
  readonly href: string;
  /** Approved only on its own page, after seeing the before and after. */
  readonly hasPlan?: true;
  readonly hasPicture?: true;
  /** Why it can't be approved any more, in words the person reads. Only a new preview can replace it. */
  readonly outdated?: string;
}

/** The request as one line a person reads: what changes and in which model by name, never a model id. */
export function approvalTitle(item: Pick<PendingApproval, "summary" | "modelId" | "modelName">): string {
  const where = `in “${item.modelName}”`;
  // The label is the agent's own description of its change: the summary marks it so.
  const landing = /^land "([\s\S]*)"(?: \(the agent's description\))? in model \S+ as one undo step: ([\s\S]+)$/.exec(item.summary);
  if (landing) return `${landing[1] ?? ""} — ${landing[2] ?? ""}, ${where}`;
  const named = item.modelId ? item.summary.split(` in model ${item.modelId}`).join(` ${where}`) : item.summary;
  const text = !item.modelId || named.includes(where) ? named : `${named}, ${where}`;
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
}

/** Never include the bytes in notices. Validate only on the detail page. */
function hasPullPicture(item: Pick<PendingApproval, "kind" | "landing">) {
  const value = item.landing;
  return item.kind === "retry" && !!value && typeof value === "object" && "format" in value && value.format === "pull-picture/v1";
}

const coverPreview = z.looseObject({ format: z.literal("cover-preview/v1"), file: z.uuid() });
/** Cover managers may have view-only access. Their preview route checks
 * the live cover grant separately from private model review access. */
export function hasReviewPicture(item: PendingApproval) {
  return hasPullPicture(item) || (item.kind === "retry" && item.state === "waiting" && coverPreview.safeParse(item.landing).success);
}

export function approvalPicture(item: PendingApproval) {
  const value = item.landing;
  if (item.kind === "retry" && item.state === "waiting" && /^[a-z0-9-]+$/.test(item.modelId)) {
    const staged = coverPreview.safeParse(value);
    if (staged.success) return {
      dataUrl: `/models/${item.modelId}/cover-preview/${staged.data.file}`, alt: "Proposed showcase cover",
    };
  }
  if (!hasPullPicture(item) || !value || typeof value !== "object" || !("image" in value)) return undefined;
  return reviewPictureSchema.safeParse(value.image).data;
}

export function toWaiting(item: PendingApproval, outdated?: string): WaitingApproval {
  return { id: item.id, assistant: item.clientName, modelId: item.modelId, modelName: item.modelName, title: approvalTitle(item), askedAt: item.createdAt, href: `/approvals/${item.id}`, ...(item.kind === "retry" && approvalPlanEvidence(item.landing) ? { hasPlan: true } : {}), ...(hasReviewPicture(item) ? { hasPicture: true } : {}), ...(outdated ? { outdated } : {}) };
}

/** How an approved change ended: whether it is in the model now, and the words the person reads. */
export interface LandingOutcome {
  readonly applied: boolean;
  readonly words: string;
  /** Not known yet: the page must not say it failed. */
  readonly unconfirmed?: true;
  /** The revision the model server said it saved. Only this closes older previews of the same work. */
  readonly revision?: number;
}

/** Lands an approved edit whose call already returned. */
export type Lander = (item: PendingApproval) => Promise<LandingOutcome>;

function toItem(row: AssistantApprovalRow): PendingApproval {
  return {
    id: row.id,
    userId: row.user_id,
    clientName: row.client_name,
    modelId: row.model_id,
    modelName: row.model_name,
    summary: row.summary,
    details: row.details,
    createdAt: row.created_at,
    kind: row.kind,
    key: row.key,
    state: row.state,
    outcome: row.outcome,
    landing: row.landing,
  };
}

function toRow(item: PendingApproval): AssistantApprovalRow {
  return {
    id: item.id,
    user_id: item.userId,
    client_name: item.clientName,
    model_id: item.modelId,
    model_name: item.modelName,
    summary: item.summary,
    details: item.details,
    kind: item.kind,
    key: item.key,
    state: item.state,
    outcome: item.outcome,
    landing: item.landing,
    created_at: item.createdAt,
  };
}

/** A request about a model's plan or session script provenance shows only to someone who can still change that model, also once it closed. */
export function needsReviewAccess(item: Pick<PendingApproval, "kind" | "modelId" | "landing">): boolean {
  return hasPullPicture(item) || (item.kind === "retry" && Boolean(
    approvalPlanEvidence(item.landing)
    ?? returnedPlanReview(item.landing)
    ?? savedByNewer(item.landing)
    ?? (item.modelId ? approvalProvenance(item.landing) : undefined),
  ));
}

export class ApprovalBook {
  private readonly listeners = new Set<(userId: string) => void>();
  /** Tool calls still waiting for an answer (in this process only). */
  private readonly waiters = new Map<string, (answer: "approved" | "declined" | "saved") => void>();
  /** How waiting plans last compared with their model, and when. */
  private readonly standings = new Map<string, { readonly at: number; readonly standing: Promise<ApprovalStanding | undefined> }>();
  /** Requests being approved, or approved and being applied, by this app now: no retry may take one, or it lands twice. */
  private readonly applying = new Set<string>();
  /** Those whose end the database never took. They stay in `applying`, so nothing uses the approval again. */
  private readonly unconfirmed = new Set<string>();
  /** One answer at a time for each request. */
  private readonly inTurn = keyedQueue();
  private lander: Lander | null = null;
  private answered: ((item: PendingApproval, saved: boolean) => void) | null = null;

  constructor(
    private readonly db: Db,
    private readonly canReviewPlan?: (userId: string, modelId: string) => Promise<boolean>,
    /** Where a waiting plan stands against the model it would change now. The page checks again when the person answers. */
    private readonly planStanding?: (review: ApprovalPlanEvidence, modelId: string) => Promise<ApprovalStanding>,
  ) {}

  /** Undefined when there is no plan to compare, or the model couldn't be read: that must not hide the request. */
  private standingOf(item: PendingApproval): Promise<ApprovalStanding | undefined> {
    const review = item.kind === "retry" && item.state === "waiting" && this.planStanding ? approvalPlanEvidence(item.landing) : undefined;
    if (!review || !this.planStanding) return Promise.resolve(undefined);
    const now = Date.now();
    // All entries have the same lifetime and Map preserves insertion order.
    // Visit the expired prefix once, not the entire cache for each waiting plan.
    for (const [id, entry] of this.standings) {
      if (now - entry.at < STANDING_KEEP_MS) break;
      this.standings.delete(id);
    }
    const kept = this.standings.get(item.id);
    if (kept) return kept.standing;
    const standing = this.planStanding(review, item.modelId).catch((err: unknown) => {
      console.error("[mutinybim-web] comparing a waiting request with its model failed", { id: item.id, err });
      return undefined;
    });
    this.standings.set(item.id, { at: now, standing });
    return standing;
  }

  /** Told when someone's list changes (a live page refreshes). */
  onChange(listener: (userId: string) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** How an approved edit lands after its call returned (the tool server sets it). */
  setLander(lander: Lander): void {
    this.lander = lander;
  }

  /** Who else hears that a request was declined, or approved and saved from here. It changes nothing about the answer. */
  setAnswered(answered: (item: PendingApproval, saved: boolean) => void): void {
    this.answered = answered;
  }

  /** A request as stored, except one left "applying" that this app isn't applying (it stopped, or lost the database, partway). */
  private read(row: AssistantApprovalRow): PendingApproval {
    const item = toItem(row);
    const left = this.unconfirmed.has(item.id) || (!this.applying.has(item.id) && /applying it now\.$/i.test(item.outcome ?? ""));
    return item.state === "approved" && left ? { ...item, outcome: INTERRUPTED_WORDS } : item;
  }

  private changed(userId: string): void {
    for (const listener of this.listeners) listener(userId);
  }

  private async prune(): Promise<void> {
    const cutoff = Date.now() - APPROVAL_KEEP_MS;
    await this.db.expireAssistantApprovals(cutoff, cutoff - APPROVAL_KEEP_MS, EXPIRED_WORDS);
  }

  private async save(item: PendingApproval): Promise<PendingApproval> {
    await this.db.saveAssistantApproval(toRow(item));
    return item;
  }

  async create(input: Pick<PendingApproval, "userId" | "clientName" | "modelId" | "modelName" | "summary" | "details" | "kind" | "key"> & { readonly landing?: unknown }): Promise<PendingApproval> {
    await this.prune();
    const item = await this.save({ ...input, id: randomUUID(), createdAt: Date.now(), state: "waiting", outcome: null, landing: input.landing ?? null });
    this.changed(item.userId);
    return item;
  }

  /** Newest first; only this person's. */
  async of(userId: string, state?: AssistantApprovalState): Promise<readonly PendingApproval[]> {
    await this.prune();
    const all = (await this.db.assistantApprovalsOf(userId, state)).map((row) => this.read(row));
    const canReview = this.canReviewPlan;
    // Share a check only within this read and only for the same exact model or
    // branch. Every subsequent poll and every decision rechecks access.
    const checks = new Map<string, Promise<boolean>>();
    const allowed = await Promise.all(all.map((item) => {
      if (!needsReviewAccess(item)) return true;
      if (!canReview) return false;
      const access = checks.get(item.modelId) ?? canReview(userId, item.modelId);
      checks.set(item.modelId, access);
      return access;
    }));
    return all.filter((_, i) => allowed[i]);
  }

  /** One authorized snapshot for the list, its notices and the tab count. */
  async forPage(userId: string) {
    const pending = await this.of(userId);
    return { pending, waiting: await this.notices(pending) };
  }

  /** What is waiting for this person's answer, oldest first. */
  async waiting(userId: string): Promise<readonly WaitingApproval[]> {
    return this.notices(await this.of(userId, "waiting"));
  }

  private notices(rows: readonly PendingApproval[]) {
    const open = rows.filter((i) => i.state === "waiting").reverse();
    return Promise.all(open.map(async (item) => {
      const standing = await this.standingOf(item);
      return toWaiting(item, standing && outdatedWords(standing));
    }));
  }

  async get(userId: string, id: string): Promise<PendingApproval | null> {
    let row = await this.db.assistantApproval(id);
    if (!row || row.user_id !== userId) return null;
    // Lists and creation still run the retention sweep. Opening a single
    // current request needs no writes. At either cutoff, re-read the result
    // of the conditional sweep so a concurrent decision still wins.
    const age = Date.now() - row.created_at;
    if (age > 2 * APPROVAL_KEEP_MS || (row.state === "waiting" && age > APPROVAL_KEEP_MS)) {
      await this.prune();
      row = await this.db.assistantApproval(id);
      if (!row || row.user_id !== userId) return null;
    }
    return this.read(row);
  }

  /**
   * Waits for the person's answer. "timeout" leaves the request on the page,
   * and so does "outdated": the model changed so the request can't be
   * approved any more, and only a new preview can move it on. "saved": a
   * newer preview of the same work was saved, so this one closed.
   */
  wait(item: PendingApproval, ms: number, tick: (waitedMs: number) => void): Promise<"approved" | "declined" | "timeout" | "outdated" | "saved"> {
    return new Promise((resolve) => {
      const started = Date.now();
      let staleLooks = 0;
      const look = async () => {
        const standing = await this.standingOf(item);
        if (!standing || standingAllowsApproval(standing)) staleLooks = 0;
        // A conflict is final. "stale" can also be a history read while another change was landing: look twice.
        else if (standing.state === "conflict" || ++staleLooks > 1) finish("outdated");
      };
      const ticker = setInterval(() => {
        tick(Date.now() - started);
        void look();
      }, PROGRESS_EVERY_MS);
      const timer = setTimeout(() => finish("timeout"), ms);
      const finish = (answer: "approved" | "declined" | "timeout" | "outdated" | "saved") => {
        clearInterval(ticker);
        clearTimeout(timer);
        // A later call may be the one waiting now.
        if (this.waiters.get(item.id) === finish) this.waiters.delete(item.id);
        resolve(answer);
      };
      this.waiters.set(item.id, finish);
    });
  }

  /** The person's answer from the page. Returns the item (with its outcome) or null when it isn't theirs. */
  answer(userId: string, id: string, approve: boolean): Promise<PendingApproval | null> {
    return this.inTurn(id, () => this.takeAnswer(userId, id, approve));
  }

  private async takeAnswer(userId: string, id: string, approve: boolean): Promise<PendingApproval | null> {
    const item = await this.get(userId, id);
    if (!item) return null;
    if (item.state !== "waiting") return item;
    let next: PendingApproval;
    if (!approve) {
      next = { ...item, state: "declined", outcome: "You declined it. Nothing changed.", landing: null };
      if (!await this.db.updateAssistantApproval(toRow(next), "waiting")) return this.get(userId, id);
      this.waiters.get(id)?.("declined");
      this.answered?.(item, false);
    } else {
      const lands = item.kind === "edit" && item.landing !== null && this.lander !== null;
      next = { ...item, state: "approved", outcome: APPLYING_WORDS, landing: approvalWork(item.landing) ?? null };
      this.applying.add(id);
      let recorded = false;
      try {
        recorded = await this.db.updateAssistantApproval(toRow(next), "waiting");
      } finally {
        if (!recorded) this.applying.delete(id);
      }
      if (!recorded) return this.get(userId, id);
      // Asked only now: the call may have stopped waiting while the approval was being written.
      const waiter = this.waiters.get(id);
      if (waiter) waiter("approved");
      else if (lands) next = await this.land(item);
      else {
        next = { ...next, outcome: SEND_AGAIN_WORDS };
        try {
          await this.db.updateAssistantApproval(toRow(next), "approved");
        } finally {
          this.applying.delete(id);
        }
      }
    }
    this.changed(userId);
    return next;
  }

  /** Lands an approved edit that no call is applying, and records how it ended. */
  private async land(item: PendingApproval): Promise<PendingApproval> {
    if (!this.lander) return item;
    const ended = await this.lander(item).catch((err: unknown): LandingOutcome => {
      console.error("[mutinybim-web] an approved change couldn't be applied", { id: item.id, err });
      return { applied: false, words: `Approved, but it couldn't be applied: ${err instanceof Error ? err.message : String(err)}. Nothing changed; ask your assistant again.` };
    });
    await this.recordEnd(item.userId, item.id, ended);
    if (ended.applied) this.answered?.(item, true);
    return ApprovalBook.ended(item, ended);
  }

  private static ended(item: PendingApproval, { applied, unconfirmed, words }: LandingOutcome): PendingApproval {
    return { ...item, state: applied ? "landed" : unconfirmed ? "approved" : "failed", outcome: words, landing: null };
  }

  /** Records how an approved request ended, trying for a minute. After that its page says it is unconfirmed (`read`). */
  private async recordEnd(userId: string, id: string, ended: LandingOutcome, tries = TRIES): Promise<void> {
    let work: ApprovalWork | undefined;
    let item: PendingApproval | null;
    try {
      item = await this.get(userId, id);
      if (item?.state === "approved") {
        work = approvalWork(item.landing);
        await this.save(ApprovalBook.ended(item, ended));
      }
    } catch (err) {
      console.error("[mutinybim-web] saving how an approved change ended failed", { id, tries: tries - 1, err });
      if (tries > 1) {
        setTimeout(() => void this.recordEnd(userId, id, ended, tries - 1), TRY_AGAIN_MS).unref();
      } else {
        this.unconfirmed.add(id);
        this.changed(userId);
      }
      return;
    }
    // Not before it is saved: a retry that reads "approved" would land it again.
    this.applying.delete(id);
    if (item && work && ended.applied && ended.revision !== undefined) {
      await this.closeOlder(item, work, ended.revision).catch((err: unknown) => console.error("[mutinybim-web] closing older previews of a saved change failed", { id, err }));
    }
    this.changed(userId);
  }

  /** Closes this person's older waiting previews of work that is now saved. Nothing is approved: each still has to be waiting. */
  private async closeOlder(saved: PendingApproval, work: ApprovalWork, revision: number): Promise<void> {
    for (const row of await this.db.assistantApprovalsOf(saved.userId, "waiting")) {
      const older = toItem(row);
      if (older.id === saved.id || older.kind !== "retry" || older.state !== "waiting" || older.modelId !== saved.modelId ||
          older.createdAt > saved.createdAt || !supersedes(work, revision, approvalWork(older.landing))) continue;
      const landing: SavedByNewer = { format: "script-saved-by-newer/v1", revision };
      const closed: PendingApproval = { ...older, state: "expired", outcome: savedByNewerWords(revision), landing };
      if (await this.db.updateAssistantApproval(toRow(closed), "waiting")) this.waiters.get(older.id)?.("saved");
    }
  }

  /** A human closes a waiting preview rather than applying it. The receipt is returned only through its checked retry. */
  returnForChanges(userId: string, id: string, feedback: ScriptReviewFeedback): Promise<PendingApproval | null> {
    return this.inTurn(id, () => this.takeReturn(userId, id, feedback));
  }

  private async takeReturn(userId: string, id: string, feedback: ScriptReviewFeedback): Promise<PendingApproval | null> {
    const item = await this.get(userId, id);
    const review = item?.kind === "retry" && item.state === "waiting" ? requestedPlanReview(item.landing) : undefined;
    if (!item || !review || feedback.approval_id !== id || feedback.model_id !== item.modelId || feedback.base_revision !== review.baseRevision) return null;
    const landing: ReturnedPlanReview = { format: "script-plan-returned/v1", recipientGrant: review.recipientGrant, feedback };
    const next = { ...item, state: "declined" as const, outcome: "Returned for changes. Only the requesting assistant connection can read your note. Nothing changed in the model and no files were saved.", landing };
    if (!await this.db.updateAssistantApproval(toRow(next), "waiting")) return null;
    this.waiters.get(id)?.("declined");
    this.changed(userId);
    return next;
  }

  /** A return for revision is idempotent and keeps later sends of the unchanged output from asking again. */
  async returnedReview(userId: string, key: string): Promise<ReturnedPlanReview | undefined> {
    for (const item of await this.of(userId)) {
      if (item.kind !== "retry" || item.state !== "declined" || item.key !== key) continue;
      const returned = returnedPlanReview(item.landing);
      if (returned) return returned;
    }
    return undefined;
  }

  /**
   * How it ended for a request the person approved while the assistant's call
   * was still waiting: applied, or not (with why). Without this the page would
   * say "applying it now" for good.
   */
  async settle(userId: string, id: string, applied: boolean, outcome: string, unconfirmed?: true, revision?: number): Promise<void> {
    if (this.applying.has(id)) await this.recordEnd(userId, id, { applied, words: outcome, ...(unconfirmed ? { unconfirmed } : {}), ...(revision !== undefined ? { revision } : {}) });
  }

  /** A retry of a request the person already approved on the page: used once. */
  async takeApprovedRetry(userId: string, key: string, followLanding = false): Promise<PendingApproval | null> {
    for (const item of await this.of(userId)) {
      // An approved row may be ready for retry, in flight or unconfirmed.
      // Only the explicit retry outcome (also written by older versions) is spendable.
      if (item.kind === "retry" && item.key === key && item.state === "approved" && !this.applying.has(item.id) && item.outcome === SEND_AGAIN_WORDS) {
        // A pinned preview can still race another edit after it was approved.
        // Consume the approval now, but say it landed only when the model confirms it.
        const used: PendingApproval = followLanding ? { ...item, outcome: APPLYING_WORDS } : { ...item, state: "failed", outcome: "Approved, but the save could not be confirmed. Check the model before asking again." };
        this.applying.add(item.id);
        let taken = false;
        try {
          // The claim keeps the approved state while waiting for confirmation.
          // Compare the prior outcome atomically across app processes.
          taken = await this.db.updateAssistantApproval(toRow(used), "approved", SEND_AGAIN_WORDS);
        } finally {
          if (!taken || !followLanding) this.applying.delete(item.id);
        }
        if (!taken) continue;
        if (!followLanding) this.changed(userId);
        return item;
      }
    }
    return null;
  }

  /** A retry the person hasn't answered yet (so a second call doesn't add a second request). */
  async waitingRetry(userId: string, key: string): Promise<PendingApproval | null> {
    return (await this.of(userId, "waiting")).find((i) => i.kind === "retry" && i.key === key && i.state === "waiting") ?? null;
  }
}
