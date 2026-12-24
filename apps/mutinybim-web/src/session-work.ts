/**
 * What each assistant session is in the middle of: calls not answered yet, and questions shown in the assistant's own
 * box. A session with any of it isn't closed to make room, because its answer, or the person's, has nowhere else to go.
 *
 * Everything counted ends by itself, so a session is never kept for good: a call when its answer is sent, its
 * connection closes or its client cancels it; a question when it is answered or its request times out.
 */
export class SessionWork {
  private readonly open = new WeakMap<object, Set<unknown>>();

  start(session: object, work: unknown): void {
    this.open.set(session, (this.open.get(session) ?? new Set()).add(work));
  }

  end(session: object, work: unknown): void {
    this.open.get(session)?.delete(work);
  }

  busy(session: object): boolean {
    return (this.open.get(session)?.size ?? 0) > 0;
  }
}

/** The calls one message (or batch) starts and cancels, by the id their client gave them. */
export function callsIn(body: unknown): { readonly started: readonly unknown[]; readonly cancelled: readonly unknown[] } {
  const started: unknown[] = [];
  const cancelled: unknown[] = [];
  const messages: readonly unknown[] = Array.isArray(body) ? body : [body];
  for (const message of messages) {
    if (typeof message !== "object" || message === null || !("method" in message)) continue;
    if ("id" in message) started.push(message.id);
    else if (message.method === "notifications/cancelled" && "params" in message && typeof message.params === "object" && message.params !== null && "requestId" in message.params) cancelled.push(message.params.requestId);
  }
  return { started, cancelled };
}
