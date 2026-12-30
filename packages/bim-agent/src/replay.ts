// SPDX-License-Identifier: Apache-2.0
//
// Offline replay of a recorded agent run (`mutiny agent replay`): feeds the recorded AI replies back through
// bim-ai's `fetch` option (no external LLM calls) against a live local/remote model server, compares every tool
// answer with what the record saw, and reports any differences. Works on both complete and partial/interrupted records.

import { type AiEndpoint, type AiFetch, type AiFetchResponse } from "@permitzip/bim-ai";
import { agentAiClient } from "./local";
import { runAgent, type AgentEvent, type AgentResult } from "./loop";
import { isObject } from "./record";
import {
  openAppliesIn, type AgentRecordEntry, type AgentRecordOptions, type AgentRunRecord, type ParsedAgentRecord,
  type RecordedReplyEntry,
} from "./run-record";
import type { AgentRunState } from "./state";
import { AGENT_TOOLS, type AgentTools } from "./tools";

export interface ReplayDiff {
  readonly index: number;
  readonly step: number;
  readonly tool: string;
  readonly field: string;
  readonly recorded: unknown;
  readonly replayed: unknown;
}

export interface ReplayReport {
  readonly runId: string;
  readonly recordedModelId: string;
  readonly targetModelId: string;
  readonly startRevision: number | null;
  readonly partialRecord: boolean;
  readonly openAppliesInRecord: number;
  readonly recordedReplies: number;
  readonly replayedReplies: number;
  readonly stoppedAfterRecordedReplies: boolean;
  readonly comparedCalls: number;
  readonly diffs: readonly ReplayDiff[];
  readonly extraCalls: readonly { readonly step: number; readonly tool: string; readonly status: string | null }[];
  readonly missingCalls: readonly { readonly step: number; readonly tool: string; readonly status: string | null }[];
  readonly match: boolean;
  readonly result: AgentResult;
}

export interface ReplayOptions {
  readonly modelId: string;
  readonly tools: AgentTools;
  readonly state: AgentRunState;
  readonly signal?: AbortSignal;
  readonly onEvent?: (event: AgentEvent) => void;
  readonly record?: AgentRecordOptions | true;
  /**
   * When replaying onto a fresh copy or after a kit fix changed the preview output, substitute the live preview's
   * `apply_with.args` into a recorded `bim_apply_output` call so the apply step still exercises the new output
   * (while `bim_run_script` still reports any preview/hash diff). Default: true.
   */
  readonly adaptApplyArgs?: boolean;
}

const REPLAY_ENDPOINT: AiEndpoint = {
  id: "replay",
  label: "Recorded replay (offline)",
  stack: "openai-compatible",
  aiVendor: "replay",
  dialects: ["openai-chat"],
  baseUrl: "https://replay.local/v1",
  auth: { scheme: "none" },
  models: { main: { upstreamId: "recorded-reply" } },
  locked: true,
};

const REPLAY_ROUTES = {
  plan: [{ endpointId: "replay", logicalId: "main" }],
  script: [{ endpointId: "replay", logicalId: "main" }],
  review: [{ endpointId: "replay", logicalId: "main" }],
};

async function* sseBytes(chunks: readonly unknown[]): AsyncGenerator<Uint8Array> {
  const text = chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("") + "data: [DONE]\n\n";
  yield new TextEncoder().encode(text);
}

function lastToolAnswerFromRequest(body: Record<string, unknown>): Record<string, unknown> | null {
  const messages: readonly unknown[] = Array.isArray(body.messages) ? body.messages : [];
  for (let i = messages.length - 1; i >= 0; i--) {
    const m: unknown = messages[i];
    if (!isObject(m) || m.role !== "tool" || typeof m.content !== "string") continue;
    const inside = /^<tool-data[^>]*>\n([\s\S]*)\n<\/tool-data>/.exec(m.content)?.[1] ?? m.content;
    try {
      const parsed: unknown = JSON.parse(inside);
      return isObject(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }
  return null;
}

function rewriteModelId(input: unknown, recordedModelId: string, targetModelId: string): unknown {
  if (recordedModelId === targetModelId || !isObject(input)) return input;
  if (input.model_id === recordedModelId) return { ...input, model_id: targetModelId };
  return input;
}

function toFinishReason(finish: string): string {
  if (finish === "tool-calls") return "tool_calls";
  if (finish === "length") return "length";
  if (finish === "content-filter") return "content_filter";
  return "stop";
}

function replyChunks(
  reply: RecordedReplyEntry,
  body: Record<string, unknown>,
  recordedModelId: string,
  targetModelId: string,
  adaptApplyArgs: boolean,
): unknown[] {
  const usage = {
    prompt_tokens: reply.usage.inputTokens ?? 0,
    completion_tokens: reply.usage.outputTokens ?? 0,
  };
  const model = reply.llmModel ?? "recorded-reply";
  if (reply.toolCalls.length === 0) {
    return [
      { model, choices: [{ index: 0, delta: { role: "assistant", content: reply.text } }] },
      { choices: [{ index: 0, delta: {}, finish_reason: toFinishReason(reply.finish) }], usage },
    ];
  }
  const lastAnswer = adaptApplyArgs ? lastToolAnswerFromRequest(body) : null;
  const liveApplyArgs = isObject(lastAnswer?.apply_with) && isObject(lastAnswer.apply_with.args)
    ? lastAnswer.apply_with.args
    : null;
  const toolCalls = reply.toolCalls.map((tc, index) => {
    const argsObj = tc.name === AGENT_TOOLS.apply && liveApplyArgs
      ? liveApplyArgs
      : rewriteModelId(tc.input, recordedModelId, targetModelId);
    return {
      index,
      id: tc.id,
      type: "function",
      function: { name: tc.name, arguments: JSON.stringify(argsObj ?? {}) },
    };
  });
  return [
    { model, choices: [{ index: 0, delta: { role: "assistant", ...(reply.text ? { content: reply.text } : {}), tool_calls: toolCalls } }] },
    { choices: [{ index: 0, delta: {}, finish_reason: toFinishReason(reply.finish) }], usage },
  ];
}

function syntheticStopChunks(partial: boolean): unknown[] {
  const text = partial
    ? "Replay reached the end of the partial recording."
    : "Replay reached the end of the recorded replies.";
  return [
    { model: "recorded-reply", choices: [{ index: 0, delta: { role: "assistant", content: text } }] },
    { choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 0, completion_tokens: 0 } },
  ];
}

type CallEntry = Extract<AgentRecordEntry, { type: "call" }>;

function sameJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

function compareCalls(recorded: readonly CallEntry[], replayed: readonly CallEntry[]): {
  readonly comparedCalls: number;
  readonly diffs: ReplayDiff[];
  readonly extraCalls: { readonly step: number; readonly tool: string; readonly status: string | null }[];
  readonly missingCalls: { readonly step: number; readonly tool: string; readonly status: string | null }[];
} {
  const comparedCalls = Math.min(recorded.length, replayed.length);
  const diffs: ReplayDiff[] = [];
  for (let i = 0; i < comparedCalls; i++) {
    const rec = recorded[i] as CallEntry;
    const rep = replayed[i] as CallEntry;
    const push = (field: string, a: unknown, b: unknown) => {
      if (!sameJson(a, b)) diffs.push({ index: i, step: rep.step, tool: rep.tool, field, recorded: a ?? null, replayed: b ?? null });
    };
    push("tool", rec.tool, rep.tool);
    push("ok", rec.ok, rep.ok);
    push("status", rec.status, rep.status);
    if (rec.findings !== undefined || rep.findings !== undefined) push("findings", rec.findings ?? null, rep.findings ?? null);
    if (rec.preview || rep.preview) {
      push("preview.status", rec.preview?.status ?? null, rep.preview?.status ?? null);
      push("preview.changes", rec.preview?.changes ?? null, rep.preview?.changes ?? null);
      push("preview.findings", rec.preview?.findings ?? null, rep.preview?.findings ?? null);
      push("preview.binding.outputHash", rec.preview?.binding?.outputHash ?? null, rep.preview?.binding?.outputHash ?? null);
    }
    if (rec.queried || rep.queried) {
      push("queried", rec.queried ?? [], rep.queried ?? []);
    }
  }
  const extraCalls = replayed.slice(comparedCalls).map((c) => ({ step: c.step, tool: c.tool, status: c.status }));
  const missingCalls = recorded.slice(comparedCalls).map((c) => ({ step: c.step, tool: c.tool, status: c.status }));
  return { comparedCalls, diffs, extraCalls, missingCalls };
}

/**
 * Replays recorded AI replies offline (no external LLM network calls) against a live model/tool server and compares
 * every tool answer with the recorded run. Accepts complete and partial/interrupted records.
 */
export async function replayAgentRecord(input: ParsedAgentRecord | AgentRunRecord, options: ReplayOptions): Promise<ReplayReport> {
  const parsed: ParsedAgentRecord = "record" in input
    ? input
    : { record: input, partial: !input.entries.some((e) => e.type === "end") || openAppliesIn(input.entries).length > 0, openApplies: openAppliesIn(input.entries), corruptLines: 0 };
  const record = parsed.record;
  const replies = record.entries.filter((e): e is RecordedReplyEntry => e.type === "reply");
  if (replies.length === 0) {
    throw new Error("This record contains no recorded AI replies to replay. Record a run with `mutiny agent --record <file>`.");
  }

  const hasPlan = replies[0]?.task === "plan";
  const queue = [...replies];
  let replayedReplies = 0;
  let stoppedAfterRecordedReplies = false;
  const adaptApplyArgs = options.adaptApplyArgs !== false;

  const fetch: AiFetch = async (_url, init) => {
    const rawBody: unknown = JSON.parse(init.body);
    const body = isObject(rawBody) ? rawBody : {};
    const next = queue.shift();
    let chunks: unknown[];
    if (next) {
      replayedReplies++;
      chunks = replyChunks(next, body, record.modelId, options.modelId, adaptApplyArgs);
    } else {
      stoppedAfterRecordedReplies = true;
      chunks = syntheticStopChunks(parsed.partial);
    }
    const response: AiFetchResponse = {
      ok: true,
      status: 200,
      headers: { get: (name) => (name.toLowerCase() === "x-request-id" ? `replay_${replayedReplies}` : null) },
      body: sseBytes(chunks),
      text: async () => "",
    };
    return response;
  };

  const ai = agentAiClient({ endpoints: [REPLAY_ENDPOINT], router: { routes: REPLAY_ROUTES }, fetch }, options.state);
  const recordOpt: AgentRecordOptions = options.record === true ? { includeReplies: true } : options.record ? { ...options.record } : {};
  const result = await runAgent({
    task: record.task,
    modelId: options.modelId,
    ai,
    tools: options.tools,
    state: options.state,
    plan: hasPlan,
    maxSteps: replies.length + 4,
    record: recordOpt,
    ...(options.signal ? { signal: options.signal } : {}),
    ...(options.onEvent ? { onEvent: options.onEvent } : {}),
  });

  const recordedCalls = record.entries.filter((e): e is CallEntry => e.type === "call");
  const replayedCalls = (result.record?.entries ?? []).filter((e): e is CallEntry => e.type === "call");
  const { comparedCalls, diffs, extraCalls, missingCalls } = compareCalls(recordedCalls, replayedCalls);
  // In a partial record where an apply was sent without an answer, replaying that apply yields one extra answered call.
  const openExtra = parsed.openApplies.length > 0 && extraCalls.length <= parsed.openApplies.length && extraCalls.every((c) => c.tool === AGENT_TOOLS.apply);
  const match = diffs.length === 0 && missingCalls.length === 0 && (extraCalls.length === 0 || openExtra) && result.status !== "failed";

  return {
    runId: record.runId,
    recordedModelId: record.modelId,
    targetModelId: options.modelId,
    startRevision: record.startRevision,
    partialRecord: parsed.partial,
    openAppliesInRecord: parsed.openApplies.length,
    recordedReplies: replies.length,
    replayedReplies,
    stoppedAfterRecordedReplies,
    comparedCalls,
    diffs,
    extraCalls,
    missingCalls,
    match,
    result,
  };
}

/** Human-readable report for `mutiny agent replay`. */
export function formatReplayReport(report: ReplayReport): string {
  const lines: string[] = [];
  lines.push(`Replay of run ${report.runId} against model ${report.targetModelId}${report.startRevision !== null ? ` (recorded start Rev ${report.startRevision})` : ""}`);
  lines.push(`Recorded replies: ${report.replayedReplies}/${report.recordedReplies} replayed${report.partialRecord ? " (partial / interrupted source record)" : ""}${report.openAppliesInRecord ? ` · ${report.openAppliesInRecord} open apply in source record` : ""}`);
  lines.push(`Compared tool answers: ${report.comparedCalls} · Result: ${report.match ? "MATCH (no differences)" : "DIFFERENCES FOUND"}`);

  if (report.diffs.length > 0) {
    lines.push("");
    lines.push("Differences:");
    for (const d of report.diffs) {
      lines.push(`  - call #${d.index + 1} (step ${d.step}, ${d.tool}) ${d.field}: recorded=${JSON.stringify(d.recorded)} vs replayed=${JSON.stringify(d.replayed)}`);
    }
  }
  if (report.missingCalls.length > 0) {
    lines.push("");
    lines.push(`Recorded calls not reached in replay (${report.missingCalls.length}):`);
    for (const m of report.missingCalls) lines.push(`  - step ${m.step} · ${m.tool} (${m.status ?? "no status"})`);
  }
  if (report.extraCalls.length > 0) {
    lines.push("");
    lines.push(`Additional calls in replay (${report.extraCalls.length}):`);
    for (const e of report.extraCalls) lines.push(`  - step ${e.step} · ${e.tool} (${e.status ?? "no status"})`);
  }
  return lines.join("\n");
}
