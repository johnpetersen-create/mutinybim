/**
 * Turns the MCP messages seen at the tool server into trace events.
 *
 * The runner taps every message the server receives and sends, whatever the
 * agent is, so a trace never depends on the agent logging its own calls. A
 * `tools/call` request and its answer become a `tool_call_start` and a
 * `tool_call_end` joined by `call_id`; every other message is kept as an
 * `mcp` event. Pure: time comes from the caller.
 */

export interface WireMessage {
  /** "in": the server received it from the agent. "out": the server sent it. */
  readonly dir: "in" | "out";
  /** Which connection (an agent may open more than one). Starts at 1. */
  readonly session: number;
  readonly message: unknown;
}

export type TraceEvent = { readonly type: string; readonly [field: string]: unknown };

export interface ToolCallRecord {
  readonly call_id: string;
  readonly seq: number;
  readonly name: string;
  readonly started_ms: number;
  /** null while the call has no answer (the agent stopped or the time ran out). */
  readonly duration_ms: number | null;
  /** The tool said it failed (`isError`), or the server answered with a protocol error. */
  readonly is_error: boolean | null;
  /** The `status` field of the tool's answer when it has one ("previewed", "saved", "stopped"...). */
  readonly status: string | null;
}

export interface WireStats {
  readonly sessions: number;
  readonly client: { readonly name: string; readonly version: string } | null;
  /** Tool names from the last `tools/list` answer the agent received; null when it never asked. */
  readonly tools_listed: readonly string[] | null;
  readonly calls: readonly ToolCallRecord[];
  /** Requests the server sent to the client (for example an approval question). */
  readonly server_requests: readonly string[];
  readonly protocol_errors: number;
}

type Rpc = { readonly id?: unknown; readonly method?: unknown; readonly params?: unknown; readonly result?: unknown; readonly error?: unknown };

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

/** A tool answer as the reader shows it: parsed JSON when the tool's text is JSON, else its text. */
export function toolResultBody(result: unknown): { readonly is_error: boolean; readonly json: unknown; readonly text: string | null; readonly other_content: number } {
  const r = asRecord(result) ?? {};
  const content = Array.isArray(r.content) ? (r.content as unknown[]) : [];
  const texts = content.map((c) => asRecord(c)).filter((c) => c?.type === "text" && typeof c.text === "string").map((c) => c?.text as string);
  const text = texts.length > 0 ? texts.join("\n") : null;
  let json: unknown = null;
  if (text !== null && /^\s*[{[]/.test(text)) {
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
  }
  return { is_error: r.isError === true, json, text: json === null ? text : null, other_content: content.length - texts.length };
}

export class WireRecorder {
  private readonly pending = new Map<string, ToolCallRecord>();
  private readonly requests = new Map<string, string>();
  private readonly callList: ToolCallRecord[] = [];
  private readonly sessionsSeen = new Set<number>();
  private readonly serverRequests: string[] = [];
  private client: WireStats["client"] = null;
  private toolsListed: string[] | null = null;
  private protocolErrors = 0;

  constructor(private readonly emit: (event: TraceEvent) => void, private readonly nowMs: () => number) {}

  record(wire: WireMessage): void {
    this.sessionsSeen.add(wire.session);
    const messages = Array.isArray(wire.message) ? (wire.message as unknown[]) : [wire.message];
    for (const message of messages) this.one(wire.dir, wire.session, (asRecord(message) ?? {}) as Rpc, message);
  }

  private one(dir: "in" | "out", session: number, rpc: Rpc, raw: unknown): void {
    const t_ms = this.nowMs();
    const method = typeof rpc.method === "string" ? rpc.method : null;
    const key = `${session}:${dir === "in" ? "c" : "s"}:${String(rpc.id)}`;
    if (method !== null && rpc.id !== undefined) {
      // A request. From the agent: maybe a tool call. From the server: a question to the client.
      if (dir === "out") this.serverRequests.push(method);
      this.requests.set(key, method);
      if (dir === "in" && method === "initialize") {
        const info = asRecord(asRecord(rpc.params)?.clientInfo);
        if (info) this.client = { name: String(info.name ?? ""), version: String(info.version ?? "") };
      }
      if (dir === "in" && method === "tools/call") {
        const params = asRecord(rpc.params) ?? {};
        const seq = this.callList.length + 1;
        const record: ToolCallRecord = { call_id: `${session}:${String(rpc.id)}`, seq, name: String(params.name ?? ""), started_ms: t_ms, duration_ms: null, is_error: null, status: null };
        this.callList.push(record);
        this.pending.set(key, record);
        this.emit({ type: "tool_call_start", t_ms, call_id: record.call_id, seq, session, name: record.name, arguments: params.arguments ?? {} });
        return;
      }
      this.emit({ type: "mcp", t_ms, dir, session, method, id: rpc.id, message: raw });
      return;
    }
    if (method !== null) {
      this.emit({ type: "mcp", t_ms, dir, session, method, message: raw });
      return;
    }
    // An answer: to the agent's request when the server sends it, to the server's request when the agent sends it.
    const asked = `${session}:${dir === "out" ? "c" : "s"}:${String(rpc.id)}`;
    const answered = this.requests.get(asked) ?? null;
    this.requests.delete(asked);
    if (rpc.error !== undefined) this.protocolErrors++;
    const call = this.pending.get(asked);
    if (dir === "out" && call) {
      this.pending.delete(asked);
      const body = rpc.error !== undefined ? null : toolResultBody(rpc.result);
      const status = typeof asRecord(body?.json)?.status === "string" ? (asRecord(body?.json)?.status as string) : null;
      const done: ToolCallRecord = { ...call, duration_ms: t_ms - call.started_ms, is_error: body === null ? true : body.is_error, status };
      this.callList[done.seq - 1] = done;
      this.emit({
        type: "tool_call_end",
        t_ms,
        call_id: done.call_id,
        seq: done.seq,
        session,
        name: done.name,
        duration_ms: done.duration_ms,
        is_error: done.is_error,
        status,
        ...(body === null ? { protocol_error: rpc.error } : { result: body.json ?? body.text, ...(body.other_content > 0 ? { other_content: body.other_content } : {}) }),
      });
      return;
    }
    if (dir === "out" && answered === "tools/list") {
      const tools = asRecord(rpc.result)?.tools;
      if (Array.isArray(tools)) this.toolsListed = tools.map((t) => String(asRecord(t)?.name ?? ""));
    }
    this.emit({ type: "mcp", t_ms, dir, session, answers: answered, id: rpc.id, message: raw });
  }

  stats(): WireStats {
    return { sessions: this.sessionsSeen.size, client: this.client, tools_listed: this.toolsListed, calls: [...this.callList], server_requests: [...this.serverRequests], protocol_errors: this.protocolErrors };
  }
}
