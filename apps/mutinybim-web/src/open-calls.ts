import { randomUUID } from "node:crypto";
import type { ServerResponse } from "node:http";
import { CONFIRM_APPLY_NEXT, CORE_READ_TOOLS, INSPECT_APPLY_NEXT, isOwnTool } from "@permitzip/bim-mcp";

/**
 * Tool requests whose answer hasn't been sent.
 *
 * An assistant's POST is answered as an event stream: the status goes out
 * first and the result when the tool ends. When the server restarts, or the
 * session closes, before then, the stream used to end with nothing in it. The
 * assistant read an empty answer and couldn't tell a call that never ran from
 * one that saved. Every request still waiting is now answered in words: what
 * is known, what isn't, and what to send next.
 *
 * It never sends a call again itself, and never says that one worked. Only
 * some applies can be confirmed from model history (`saved-earlier.ts`).
 */

/** Why a request ended before its answer. */
export type EndedBy = "restart" | "closed";

const BECAUSE: Readonly<Record<EndedBy, string>> = {
  restart: "The server restarted before this call was answered.",
  closed: "The connection to this call's session closed before it was answered.",
};

const READS: ReadonlySet<string> = new Set(CORE_READ_TOOLS);

/** What to do about a call whose outcome isn't known here. */
function next(tool: string | null): string {
  if (tool === null || READS.has(tool)) return "It only reads, so nothing changed. Send it again.";
  if (tool === "bim_apply_output") return `It may or may not have saved. If the call included files or analyses, stop here. ${INSPECT_APPLY_NEXT} For a model edit alone, follow these steps. ${CONFIRM_APPLY_NEXT}`;
  if (tool === "bim_run_script") return "A run doesn't edit the model, so a script that only previews can be sent again. If the script proposes, merges or comments on a branch, read the branch first: that may have happened.";
  return "Whether it changed anything isn't known here. Read the model back before you send it again.";
}

export function unansweredWords(tool: string | null, by: EndedBy, reference: string, handedOver = true): string {
  return `${BECAUSE[by]} ${handedOver ? next(tool) : "It hadn't started, so nothing changed. Send it again."} Reference: ${reference}.`;
}

type RequestId = string | number;

/** The requests one message (or batch) waits for, by id, each with its tool (null for a protocol request). */
function requestsIn(body: unknown): Map<RequestId, string | null> {
  const found = new Map<RequestId, string | null>();
  const messages: readonly unknown[] = Array.isArray(body) ? body : [body];
  for (const message of messages) {
    if (typeof message !== "object" || message === null || !("method" in message) || !("id" in message)) continue;
    const { id, method } = message;
    if (typeof id !== "string" && typeof id !== "number") continue;
    const params = "params" in message ? message.params : undefined;
    const name = typeof params === "object" && params !== null && "name" in params ? params.name : undefined;
    found.set(id, method === "tools/call" ? (typeof name === "string" ? name : "") : null);
  }
  return found;
}

function answerTo(id: RequestId, tool: string | null, words: string): object {
  return tool === null
    ? { jsonrpc: "2.0", id, error: { code: -32000, message: words } }
    : { jsonrpc: "2.0", id, result: { content: [{ type: "text", text: words }], isError: true } };
}

interface Waiting {
  readonly requests: Map<RequestId, string | null>;
  /** The session transport that has the message, once it does: from then on it may have run. */
  owner: object | null;
}

export class OpenCalls {
  /** Every request waiting, by the response that carries its answer. */
  private readonly waiting = new Map<ServerResponse, Waiting>();
  private readonly idle = new Set<() => void>();
  private restarting = false;

  /** A POST arrived. It is waiting until its whole answer has left or its connection ends. */
  open(res: ServerResponse, body: unknown): boolean {
    if (res.writableEnded || res.destroyed) return false;
    const requests = requestsIn(body);
    if (requests.size === 0) return true;
    this.waiting.set(res, { requests, owner: null });
    res.once("finish", () => this.forget(res)).once("close", () => this.forget(res));
    // Authentication or a slow request body may have outlasted the restart drain.
    if (!this.restarting) return true;
    this.finish(res);
    return false;
  }

  /** About to give the message to `owner`. False when its answer already went out: then it must not run. */
  handOver(res: ServerResponse, owner: object): boolean {
    if (res.writableEnded || res.destroyed) return false;
    const waiting = this.waiting.get(res);
    // Session restoration can finish after shutdown started but before the grace period ends.
    if (waiting && this.restarting) {
      this.finish(res);
      return false;
    }
    if (waiting) waiting.owner = owner;
    return true;
  }

  /** `owner` answered `id`, or its client cancelled it. */
  settle(owner: object, id: unknown): void {
    if (typeof id !== "string" && typeof id !== "number") return;
    for (const waiting of this.waiting.values()) if (waiting.owner === owner && waiting.requests.delete(id)) return;
  }

  /** Ends a response, answering in words whatever it still owes. */
  finish(res: ServerResponse, by: EndedBy = this.restarting ? "restart" : "closed"): void {
    if (res.writableEnded || res.destroyed) return;
    const { requests, owner } = this.waiting.get(res) ?? { requests: new Map<RequestId, string | null>(), owner: null };
    if (requests.size === 0) return void res.end();
    const reference = randomUUID().slice(0, 8);
    const answers = [...requests].map(([id, tool]) => answerTo(id, tool, unansweredWords(tool, by, reference, owner !== null)));
    // The tool's name only when it is one of ours: a name is what the client typed.
    console.error("[mutinybim-web] a tool request ended before its answer; the assistant was told what to do", {
      reference, by, tools: [...requests.values()].map((tool) => (tool === null ? "protocol" : isOwnTool(tool) ? tool : "other")),
    });
    if (!res.headersSent) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(answers.length === 1 ? answers[0] : answers));
    } else if (String(res.getHeader("content-type") ?? "").includes("text/event-stream")) {
      res.end(answers.map((answer) => `event: message\ndata: ${JSON.stringify(answer)}\n\n`).join(""));
    } else res.end();
  }

  /**
   * The server is stopping. Calls about to end get `graceMs` to answer for themselves; the rest are answered in
   * words, and get `flushMs` to leave. Bounded, whatever a tool or a slow client does.
   */
  async restart(graceMs: number, flushMs: number): Promise<void> {
    this.restarting = true;
    if (this.waiting.size > 0) await within(new Promise<void>((resolve) => this.idle.add(resolve)), graceMs);
    if (this.waiting.size === 0) return;
    const sent = new Promise<void>((resolve) => this.idle.add(resolve));
    // One that has its answer is still sending it: ending it here would cut that off.
    for (const [res, { requests }] of this.waiting) if (requests.size > 0) this.finish(res);
    await within(sent, flushMs);
  }

  private forget(res: ServerResponse): void {
    if (!this.waiting.delete(res) || this.waiting.size > 0) return;
    for (const resolve of this.idle) resolve();
    this.idle.clear();
  }
}

async function within(work: Promise<unknown>, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([work, new Promise<void>((resolve) => { timer = setTimeout(resolve, ms); })]);
  clearTimeout(timer);
}
