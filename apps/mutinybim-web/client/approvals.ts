/**
 * What an outside assistant is waiting for this person to approve, read from
 * this app (the signed-in person's own requests only), and their answer sent
 * back. The editor page shows it above the model, so nobody has to go and
 * look on the Approvals page.
 */
import type { EditorApprovalsPort, EditorWaitingApproval } from "@permitzip/bim-editor-host";
import { baseModelOf } from "@permitzip/bim-kernel";
import { z } from "zod";

export interface WaitingApproval extends EditorWaitingApproval {
  readonly assistant: string;
  /** Empty when the change is to the person's script library, not a model. */
  readonly modelId: string;
  readonly modelName: string;
  /** Approved only on its review page, after seeing the before and after. */
  readonly hasPlan?: boolean | undefined;
  readonly hasPicture?: boolean | undefined;
}

const waitingAnswer: z.ZodType<{ readonly waiting: readonly Omit<WaitingApproval, "here">[] }> = z.looseObject({
  waiting: z.array(z.looseObject({
    id: z.string(), assistant: z.string(), modelId: z.string(), modelName: z.string(), title: z.string(), href: z.string(),
    hasPlan: z.boolean().optional(), hasPicture: z.boolean().optional(), outdated: z.string().optional(),
  })),
});

export type ApprovalAnswer = "approve" | "decline";

/** A problem the person can read and act on. */
export class ApprovalsError extends Error {
  constructor(
    message: string,
    readonly signedOut = false,
  ) {
    super(message);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

const SIGNED_OUT = "You are signed out, so approval requests can't be shown. Log in again.";

export async function fetchWaitingApprovals(signal?: AbortSignal): Promise<readonly WaitingApproval[]> {
  const response = await fetch("/api/hosted/approvals/waiting", { credentials: "same-origin", headers: { accept: "application/json" }, ...(signal ? { signal } : {}) });
  if (response.status === 401) throw new ApprovalsError(SIGNED_OUT, true);
  if (!response.ok) throw new ApprovalsError(`Checking for approval requests failed (the server answered ${response.status}). Open Approvals to see what is waiting.`);
  const read = waitingAnswer.safeParse(await response.json());
  if (!read.success) {
    console.error("[mutinybim-web] the list of approval requests couldn't be read", read.error.issues.slice(0, 3));
    throw new ApprovalsError("Checking for approval requests failed (this page can't read the server's answer). Open Approvals to see what is waiting.");
  }
  return read.data.waiting.map((item) => ({ ...item, here: !item.hasPlan && !item.hasPicture && !item.outdated }));
}

/** Sends the person's answer; the words say what happened (applied, declined, or why not). */
export async function answerApproval(id: string, answer: ApprovalAnswer): Promise<{ readonly ok: boolean; readonly words: string }> {
  const response = await fetch(`/approvals/${encodeURIComponent(id)}`, {
    method: "POST",
    credentials: "same-origin",
    headers: { accept: "application/json", "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ decision: answer }).toString(),
  });
  if (response.status === 401) throw new ApprovalsError("You are signed out, so your answer wasn't sent. Log in again, then answer on Approvals.", true);
  const body: unknown = (response.headers.get("content-type") ?? "").includes("application/json") ? await response.json() : null;
  if (!response.ok) {
    throw new ApprovalsError(isRecord(body) && typeof body.error === "string" ? body.error : `Your answer wasn't accepted (the server answered ${response.status}). Nothing changed; answer it on Approvals instead.`);
  }
  const state = isRecord(body) && typeof body.state === "string" ? body.state : "";
  const outcome = isRecord(body) && typeof body.outcome === "string" ? body.outcome : "";
  const approved = state === "approved" || state === "landed";
  if (answer === "approve" ? approved : state === "declined") return { ok: true, words: outcome || (approved ? "Approved." : "Declined. Nothing changed.") };
  // The first answer counts. They may have given another one in a second tab.
  const already = answer === "approve" ? state === "declined" : approved || state === "failed";
  return { ok: false, words: `${already ? "You already answered this. " : ""}${outcome || "Open Approvals to see how it ended."}` };
}

export interface ApprovalDesk {
  readonly waiting: readonly WaitingApproval[];
  readonly problem: string | null;
  /** The one being answered now. */
  readonly busy: string | null;
  readonly signedOut: boolean;
}

/** The editor banner, tab count and meeting share the open model's requests. */
export class Approvals implements EditorApprovalsPort {
  private readonly baseModelId: string;
  private state: ApprovalDesk = { waiting: [], problem: null, busy: null, signedOut: false };
  private readonly listeners = new Set<() => void>();
  // A slow response must not be invalidated by every five-second poll.
  private reading: AbortController | null = null;

  constructor(modelId: string) {
    this.baseModelId = baseModelOf(modelId);
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  snapshot = (): ApprovalDesk => this.state;

  waiting = (): readonly WaitingApproval[] => this.state.waiting;

  refresh = (): void => void this.check();

  async answer(id: string, answer: ApprovalAnswer): Promise<{ readonly ok: boolean; readonly words: string }> {
    // The meeting and the approval bar have separate buttons but share this inbox.
    if (this.state.busy !== null) return { ok: false, words: "Another answer is being saved. Try again when it finishes." };
    this.reading?.abort();
    this.reading = null;
    this.set({ busy: id });
    try {
      const result = await answerApproval(id, answer);
      if (result.ok) this.set({ waiting: this.state.waiting.filter(item => item.id !== id) });
      return result;
    } catch (err) {
      if (err instanceof ApprovalsError && err.signedOut) this.set({ signedOut: true });
      console.error("[mutinybim-web] answering an approval request failed", err);
      return { ok: false, words: err instanceof ApprovalsError ? err.message : "Your answer wasn't sent. Check your connection, then answer it on Approvals." };
    } finally {
      this.set({ busy: null });
      this.refresh();
    }
  }

  private async check(): Promise<void> {
    if (this.state.signedOut || this.reading || this.state.busy || document.visibilityState !== "visible") return;
    const read = this.reading = new AbortController();
    try {
      const account = await fetchWaitingApprovals(read.signal);
      if (read.signal.aborted) return;
      // Keep other models and library changes on the account's Approvals page.
      const waiting = account.filter(item => item.modelId !== "" && baseModelOf(item.modelId) === this.baseModelId);
      const same = JSON.stringify(waiting) === JSON.stringify(this.state.waiting);
      if (!same || this.state.problem) this.set({ waiting: same ? this.state.waiting : waiting, problem: null });
    } catch (err) {
      if (read.signal.aborted) return;
      if (err instanceof ApprovalsError && err.signedOut) return this.set({ signedOut: true });
      console.error("[mutinybim-web] checking for approval requests failed", err);
      this.set({ problem: err instanceof ApprovalsError ? err.message : "Checking for approval requests failed. Open Approvals to see what is waiting." });
    } finally {
      if (this.reading === read) this.reading = null;
    }
  }

  private set(change: Partial<ApprovalDesk>): void {
    this.state = { ...this.state, ...change };
    for (const listener of this.listeners) listener();
  }
}
