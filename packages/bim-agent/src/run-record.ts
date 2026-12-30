// SPDX-License-Identifier: Apache-2.0
//
// A record of one agent run, kept as the run goes, so a person can check later how the AI got to an edit: the task,
// the plan, every tool call (a script's source, declared reads and SHA-384, a preview's counts and the binding its
// apply is pinned to, a check's findings), what the run read, the applies, the receipts, the AgentRun, the read-back
// outcome, and (when requested for offline replay) the cleaned AI replies.
//
// The record is built only from what the loop already sees. It is off unless the host asks (`AgentOptions.record`).
// Entries are appended in order and handed to `onEntry` as they are made, so a host can append them to disk as the run
// goes. The line for an apply is made and flushed before the apply is sent: a run killed during the call still shows
// the apply it asked for, with no answer after it.
//
// Free text (the task, the plan, script sources, statuses, lookups, replies) has keys, tokens and local file paths cut
// out before it is kept. A digest is always of the exact source sent to the tool, so it matches what the preview ran,
// even when the kept copy had something cut out. The record has a size cap: past it, script sources are left out
// (their digests stay), then later entries are counted but not kept.

import type { FinishReason, Receipt, Usage } from "@permitzip/bim-ai";
import type { AgentScript } from "./approval";
import { READ_BACK_TOOL, type AgentOutcome } from "./outcome";
import { isSecretProperty } from "./problems";
import { MAX_IDS_PER_CALL, MAX_SHORT, cleanForRecord, cleanJsonValue, extractDeclaredReads, sha384Of, summarizeDeclaredReads } from "./record-text";
import type { AgentRun } from "./provenance";
import { isObject } from "./record";
import { AGENT_TOOLS, type ToolAnswer } from "./tools";

export { cleanForRecord, extractDeclaredReads, sha384Of, summarizeDeclaredReads } from "./record-text";

/** The format name a kept record carries. Internal for now: a later version may change it. */
export const AGENT_RECORD_FORMAT = "mutinybim.agent-record/1";
/** Default cap for one record, in bytes, counted as UTF-16 (two bytes a character): 2 MiB. */
export const DEFAULT_RECORD_BYTES = 2 * 1024 * 1024;
/** The most element ids and lookups the record's read summary keeps. */
export const RECORD_MAX_READS = 500;

/** A script the run sent to a tool. */
export interface RecordedScript {
  /** The source with keys, tokens and local paths cut out; null when the size cap left it out. */
  readonly source: string | null;
  readonly values?: Readonly<Record<string, string | number | boolean>>;
  /** Plain-value `reads` declared by the script or passed beside it, cleaned for the record. */
  readonly reads?: Readonly<Record<string, unknown>>;
  /** `sha384:<hex>` of the exact source sent to the tool (before anything was cut out). */
  readonly digest: string;
}

/** What a bim_run_script preview said. */
export interface RecordedPreview {
  readonly status: string | null;
  readonly changes: { readonly creates: number; readonly edits: number; readonly deletes: number } | null;
  /** Findings the preview listed (0 when it listed none). */
  readonly findings: number;
  /** The output hash and base revision the apply is pinned to (apply_with.args), when the preview gave them. */
  readonly binding: { readonly outputHash: string | null; readonly baseRevision: number | null } | null;
}

/** One recorded tool call emitted by the AI in a reply, cleaned for offline replay. */
export interface RecordedReplyToolCall {
  readonly id: string;
  readonly name: string;
  readonly input: unknown;
}

/** One answered AI reply recorded for offline replay (`mutiny agent replay`). */
export interface RecordedReplyEntry {
  readonly type: "reply";
  readonly step: number;
  readonly task: string;
  readonly finish: FinishReason;
  readonly text: string;
  readonly toolCalls: readonly RecordedReplyToolCall[];
  readonly usage: Usage;
  readonly llmModel: string | null;
}

export type AgentRecordEntry =
  | { readonly type: "plan"; readonly step: number; readonly text: string }
  | RecordedReplyEntry
  | {
    readonly type: "call";
    readonly step: number;
    readonly tool: string;
    readonly ok: boolean;
    readonly status: string | null;
    readonly script?: RecordedScript;
    /** bim_check_output: how many findings the check listed. */
    readonly findings?: number;
    readonly preview?: RecordedPreview;
    /** bim_query_elements: the ids it asked for or answered with (at most 200 a call). */
    readonly queried?: readonly string[];
    /** bim_script_reference: what it looked up, like `search: level`. */
    readonly lookup?: string;
  }
  | {
    /** Made before bim_apply_output is sent. A record that ends here was stopped during the apply. */
    readonly type: "apply-sent";
    readonly step: number;
    /** The digest of the previewed script being applied; null when the run did not know its source. */
    readonly scriptDigest: string | null;
    readonly outputHash: string | null;
    readonly baseRevision: number | null;
  }
  | {
    readonly type: "apply";
    readonly step: number;
    readonly status: string;
    readonly landed: boolean;
    readonly revision: number | null;
    readonly approvedBy: string | null;
    readonly verdict: string | null;
  }
  | { readonly type: "end"; readonly step: number; readonly status: string; readonly reason: string };

/** One run's record, at its end (or reconstructed from a partial stream). */
export interface AgentRunRecord {
  readonly format: typeof AGENT_RECORD_FORMAT;
  readonly runId: string;
  readonly agentName: string;
  readonly task: string;
  readonly modelId: string;
  /** The first model revision a tool answer named (a read, or the revision a preview ran on); null when none did. */
  readonly startRevision: number | null;
  /** The plan the AI wrote first; null when the run made no plan call. */
  readonly plan: string | null;
  /** Everything in the order it happened. */
  readonly entries: readonly AgentRecordEntry[];
  /** What the run read to decide: element ids it queried, kit reference lookups, and declared script reads, deduplicated. */
  readonly read: {
    readonly elementIds: readonly string[];
    readonly lookups: readonly string[];
    readonly declaredReads?: readonly string[];
  };
  /** One line per apply, from the run's apply records (an apply's AgentRun is the run's, at that step). */
  readonly applies: readonly {
    readonly step: number; readonly status: string; readonly landed: boolean; readonly revision: number | null;
    readonly approvedBy: string | null; readonly verdict: string | null; readonly changedIds: readonly string[];
  }[];
  readonly receipts: readonly Receipt[];
  readonly agentRun: AgentRun;
  /** The read-back after the last apply; null when nothing landed. */
  readonly outcome: AgentOutcome | null;
  readonly status: string;
  readonly reason: string;
  /** What the size cap left out: script sources dropped (digests kept), and entries not kept at all. */
  readonly cut: { readonly sources: number; readonly entries: number };
}

/** What the host asks of the record. `onEntry` sees each entry as it is made, already cleaned. */
export interface AgentRecordOptions {
  readonly maxBytes?: number;
  /** Record cleaned AI replies so the run can be replayed offline without calling an external LLM. */
  readonly includeReplies?: boolean;
  readonly onEntry?: (entry: AgentRecordEntry) => void | Promise<void>;
}

/** First line of an incremental NDJSON record file (`mutiny agent --record`). */
export interface AgentRecordStartLine {
  readonly format: typeof AGENT_RECORD_FORMAT;
  readonly type: "start";
  readonly runId: string;
  readonly agentName: string;
  readonly task: string;
  readonly modelId: string;
  readonly startedAt: string;
}

/** Final line of a completed NDJSON record file. Absent when the process was killed mid-run. */
export interface AgentRecordFinishLine {
  readonly format: typeof AGENT_RECORD_FORMAT;
  readonly type: "finish";
  readonly record: AgentRunRecord;
}

/** Result of reading a record file (either single-object JSON or incremental NDJSON, complete or partial). */
export interface ParsedAgentRecord {
  readonly record: AgentRunRecord;
  /** True when the file stopped before the run finished (no `end` or `finish` line). */
  readonly partial: boolean;
  /** `apply-sent` entries with no matching `apply` answer after them (e.g. process killed mid-apply). */
  readonly openApplies: readonly Extract<AgentRecordEntry, { type: "apply-sent" }>[];
  /** Trailing or malformed lines skipped while recovering an interrupted NDJSON stream. */
  readonly corruptLines: number;
}

/** Take a detached copy before streaming. Values may contain paths or credentials even when the script does not. */
function recordedValues(values: NonNullable<AgentScript["values"]>): NonNullable<RecordedScript["values"]> {
  return Object.fromEntries(Object.entries(values).map(([name, value]) => [
    cleanForRecord(name),
    isSecretProperty(name) ? "[redacted]" : typeof value === "string" ? cleanForRecord(value) : value,
  ]));
}

const SAFE_ID = /^[\w.:#-]{1,128}$/;
const idOf = (v: unknown) => (typeof v === "string" && SAFE_ID.test(v) ? v : null);
const count = (v: unknown) => (typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : null);
const bytesOf = (v: unknown) => JSON.stringify(v).length * 2;

function changesOf(v: unknown): RecordedPreview["changes"] {
  if (!isObject(v)) return null;
  const creates = count(v.creates), edits = count(v.edits), deletes = count(v.deletes);
  return creates === null || edits === null || deletes === null ? null : { creates, edits, deletes };
}

function bindingOf(args: unknown): RecordedPreview["binding"] {
  if (!isObject(args)) return null;
  const hash = typeof args.output_hash === "string" && /^[a-z0-9]+:[0-9a-f]{16,128}$/i.test(args.output_hash) ? args.output_hash : null;
  const base = count(args.base_revision);
  return hash === null && base === null ? null : { outputHash: hash, baseRevision: base };
}

function queriedIds(args: Record<string, unknown> | null, body: Record<string, unknown>): string[] {
  const asked: readonly unknown[] = Array.isArray(args?.ids) ? args.ids : [];
  const rows: readonly unknown[] = Array.isArray(body.rows) ? body.rows.map((r) => (isObject(r) ? r.id : null)) : [];
  return [...new Set([...asked, ...rows].map(idOf).filter((id): id is string => id !== null))].slice(0, MAX_IDS_PER_CALL);
}

function lookupOf(args: Record<string, unknown> | null): string | null {
  if (!args) return null;
  const parts = ["search", "namespace", "topic", "example", "name"].flatMap((k) => typeof args[k] === "string" ? [`${k}: ${args[k]}`] : []);
  return parts.length ? cleanForRecord(parts.join(", "), MAX_SHORT) : null;
}

/** Keeps one run's record. The loop feeds it; it never calls a tool or the AI. */
export class RunRecorder {
  private readonly entries: AgentRecordEntry[] = [];
  private readonly elementIds = new Set<string>();
  private readonly lookups = new Set<string>();
  private readonly declaredReads = new Set<string>();
  private readonly maxBytes: number;
  private readonly includeReplies: boolean;
  /** True when the host's maxBytes is not a non-negative whole number: the loop then ends the run before any call. */
  readonly invalid: boolean;
  private bytes = 0;
  private startRevision: number | null = null;
  private plan: string | null = null;
  private readonly cut = { sources: 0, entries: 0 };
  private pending: Promise<void> = Promise.resolve();
  private inFlight = 0;

  constructor(
    private readonly who: { readonly runId: string; readonly agentName: string; readonly task: string; readonly modelId: string },
    private readonly options: AgentRecordOptions = {},
  ) {
    const max = options.maxBytes ?? DEFAULT_RECORD_BYTES;
    this.invalid = !Number.isSafeInteger(max) || max < 0;
    this.maxBytes = this.invalid ? 0 : max;
    this.includeReplies = options.includeReplies === true;
    this.bytes = bytesOf(cleanForRecord(who.task));
  }

  /** Wait for every async `onEntry` callback queued so far to settle. */
  flush(): Promise<void> {
    return this.pending;
  }

  private add(entry: AgentRecordEntry): void {
    let kept = entry;
    let size = bytesOf(kept);
    if (this.bytes + size > this.maxBytes && kept.type === "call" && kept.script?.source) {
      kept = { ...kept, script: { ...kept.script, source: null } };
      size = bytesOf(kept);
      this.cut.sources++;
    }
    // The end and apply-sent lines are always kept if they fit or are terminal, so a capped/killed record still shows them.
    if (this.bytes + size > this.maxBytes && kept.type !== "end" && kept.type !== "apply-sent") {
      this.cut.entries++;
      return;
    }
    this.bytes += size;
    this.entries.push(kept);
    const onEntry = this.options.onEntry;
    if (onEntry) {
      const copy = structuredClone(kept);
      if (this.inFlight > 0) {
        this.inFlight++;
        this.pending = this.pending.then(() => onEntry(copy)).finally(() => { this.inFlight--; });
      } else {
        const res = onEntry(copy);
        if (res && typeof (res as PromiseLike<void>).then === "function") {
          this.inFlight++;
          this.pending = Promise.resolve(res).finally(() => { this.inFlight--; });
        }
      }
    }
  }

  private seeRevision(v: unknown): void {
    const n = count(v);
    if (this.startRevision === null && n !== null) this.startRevision = n;
  }

  /** The plan the AI wrote before its first tool call. */
  notePlan(step: number, text: string): void {
    if (!text) return;
    this.plan = cleanForRecord(text);
    this.add({ type: "plan", step, text: this.plan });
  }

  /** One answered AI reply, kept only when `includeReplies` is set (for offline `mutiny agent replay`). */
  noteReply(step: number, task: string, reply: {
    readonly finish: FinishReason;
    readonly text: string;
    readonly toolCalls: readonly { readonly id: string; readonly name: string; readonly input: unknown }[];
    readonly usage: Usage;
    readonly llmModel: string | null;
  }): void {
    if (!this.includeReplies) return;
    this.add({
      type: "reply",
      step,
      task: cleanForRecord(task, 64),
      finish: reply.finish,
      text: cleanForRecord(reply.text, Number.MAX_SAFE_INTEGER),
      toolCalls: reply.toolCalls.map((tc) => ({
        id: cleanForRecord(tc.id, 128),
        name: cleanForRecord(tc.name, 128),
        input: cleanJsonValue(tc.input),
      })),
      usage: { ...reply.usage },
      llmModel: reply.llmModel ? cleanForRecord(reply.llmModel, MAX_SHORT) : null,
    });
  }

  /** A call that never reached a tool (cut off, or skipped after a repeated failure). */
  noteSkipped(step: number, tool: string, status: string): void {
    this.add({ type: "call", step, tool: cleanForRecord(tool, 128), ok: false, status: cleanForRecord(status, MAX_SHORT) });
  }

  /** One answered tool call; `script` is the script it sent, when the loop knows it. */
  async noteCall(step: number, tool: string, args: Record<string, unknown> | null, answer: ToolAnswer, script: AgentScript | null): Promise<void> {
    const b = answer.body;
    const status = typeof b.status === "string" ? cleanForRecord(b.status, MAX_SHORT) : null;
    const extra: { -readonly [K in "script" | "findings" | "preview" | "queried" | "lookup"]?: Extract<AgentRecordEntry, { type: "call" }>[K] } = {};
    if (script && (tool === AGENT_TOOLS.check || tool === AGENT_TOOLS.run)) {
      const explicitReads = isObject(args?.script) ? args.script.reads : undefined;
      const reads = extractDeclaredReads(script.source, explicitReads ?? (isObject(b.reads) ? b.reads : undefined));
      if (reads) {
        for (const item of summarizeDeclaredReads(reads)) {
          if (this.declaredReads.size < RECORD_MAX_READS) this.declaredReads.add(item);
        }
      }
      extra.script = {
        source: cleanForRecord(script.source, Number.MAX_SAFE_INTEGER),
        ...(script.values ? { values: recordedValues(script.values) } : {}),
        ...(reads ? { reads } : {}),
        digest: await sha384Of(script.source),
      };
    }
    if (tool === AGENT_TOOLS.check && Array.isArray(b.findings)) extra.findings = b.findings.length;
    if (tool === AGENT_TOOLS.run && !answer.isError) {
      const applyArgs = isObject(b.apply_with) ? b.apply_with.args : null;
      const binding = bindingOf(applyArgs);
      this.seeRevision(binding?.baseRevision);
      extra.preview = { status, changes: changesOf(b.changes), findings: Array.isArray(b.findings) ? b.findings.length : 0, binding };
    }
    if (tool === READ_BACK_TOOL && !answer.isError) {
      this.seeRevision(b.revision);
      const ids = queriedIds(args, b);
      for (const id of ids) if (this.elementIds.size < RECORD_MAX_READS) this.elementIds.add(id);
      if (ids.length) extra.queried = ids;
    }
    if (tool === AGENT_TOOLS.reference) {
      const lookup = lookupOf(args);
      if (lookup) {
        if (this.lookups.size < RECORD_MAX_READS) this.lookups.add(lookup);
        extra.lookup = lookup;
      }
    }
    this.add({ type: "call", step, tool: cleanForRecord(tool, 128), ok: !answer.isError, status, ...extra });
  }

  /** Before bim_apply_output is sent: what is about to be applied. Flushes any async writer before returning. */
  async noteApplySent(step: number, script: AgentScript | null, args: Record<string, unknown>): Promise<void> {
    const binding = bindingOf(args);
    this.add({
      type: "apply-sent", step, scriptDigest: script ? await sha384Of(script.source) : null,
      outputHash: binding?.outputHash ?? null, baseRevision: binding?.baseRevision ?? null,
    });
    await this.flush();
  }

  noteApply(apply: { readonly step: number; readonly status: string; readonly landed: boolean; readonly revision: number | null; readonly approvedBy: string | null; readonly verdict: string | null }): void {
    const { step, status, landed, revision, approvedBy, verdict } = apply;
    this.add({
      type: "apply", step, status: cleanForRecord(status, MAX_SHORT), landed, revision,
      approvedBy: approvedBy && cleanForRecord(approvedBy, MAX_SHORT), verdict: verdict && cleanForRecord(verdict, MAX_SHORT),
    });
  }

  /** The record at the run's end. */
  finish(end: {
    readonly steps: number; readonly status: string; readonly reason: string; readonly receipts: readonly Receipt[]; readonly agentRun: AgentRun;
    readonly outcome: AgentOutcome | null;
    readonly applies: readonly { readonly step: number; readonly status: string; readonly landed: boolean; readonly revision: number | null; readonly approvedBy: string | null; readonly verdict: string | null; readonly evidence: { readonly changedIds: readonly string[] } | null }[];
  }): AgentRunRecord {
    this.add({ type: "end", step: end.steps, status: cleanForRecord(end.status, MAX_SHORT), reason: cleanForRecord(end.reason) });
    return {
      format: AGENT_RECORD_FORMAT,
      runId: this.who.runId,
      agentName: cleanForRecord(this.who.agentName, MAX_SHORT),
      task: cleanForRecord(this.who.task),
      modelId: this.who.modelId,
      startRevision: this.startRevision,
      plan: this.plan,
      entries: [...this.entries],
      read: {
        elementIds: [...this.elementIds],
        lookups: [...this.lookups],
        ...(this.declaredReads.size ? { declaredReads: [...this.declaredReads] } : {}),
      },
      applies: end.applies.map((a) => ({
        step: a.step, status: cleanForRecord(a.status, MAX_SHORT), landed: a.landed, revision: a.revision,
        approvedBy: a.approvedBy && cleanForRecord(a.approvedBy, MAX_SHORT), verdict: a.verdict && cleanForRecord(a.verdict, MAX_SHORT),
        changedIds: (a.evidence?.changedIds ?? []).map(idOf).filter((id): id is string => id !== null).slice(0, MAX_IDS_PER_CALL),
      })),
      receipts: [...end.receipts],
      agentRun: end.agentRun,
      outcome: end.outcome && {
        applied: end.outcome.applied.map((text) => cleanForRecord(text)),
        verified: end.outcome.verified.map((text) => cleanForRecord(text)),
        unverified: end.outcome.unverified.map((text) => cleanForRecord(text)),
        readBack: end.outcome.readBack && {
          ...end.outcome.readBack,
          note: end.outcome.readBack.note && cleanForRecord(end.outcome.readBack.note),
        },
      },
      status: cleanForRecord(end.status, MAX_SHORT),
      reason: cleanForRecord(end.reason),
      cut: { ...this.cut },
    };
  }
}

/** Encode the opening line of an incremental NDJSON record file (`mutiny agent --record`). */
export function encodeRecordStart(who: { readonly runId: string; readonly agentName: string; readonly task: string; readonly modelId: string; readonly startedAt?: string }): string {
  const line: AgentRecordStartLine = {
    format: AGENT_RECORD_FORMAT,
    type: "start",
    runId: who.runId,
    agentName: cleanForRecord(who.agentName, MAX_SHORT),
    task: cleanForRecord(who.task),
    modelId: who.modelId,
    startedAt: who.startedAt ?? new Date().toISOString(),
  };
  return `${JSON.stringify(line)}\n`;
}

/** Encode one entry line for an incremental NDJSON record file. */
export function encodeRecordEntry(entry: AgentRecordEntry): string {
  return `${JSON.stringify(entry)}\n`;
}

/** Encode the closing line of an incremental NDJSON record file. */
export function encodeRecordFinish(record: AgentRunRecord): string {
  const line: AgentRecordFinishLine = { format: AGENT_RECORD_FORMAT, type: "finish", record };
  return `${JSON.stringify(line)}\n`;
}

/** Finds every `apply-sent` entry that has no matching `apply` answer after it (an interrupted apply). */
export function openAppliesIn(entries: readonly AgentRecordEntry[]): Extract<AgentRecordEntry, { type: "apply-sent" }>[] {
  const open: Extract<AgentRecordEntry, { type: "apply-sent" }>[] = [];
  for (const entry of entries) {
    if (entry.type === "apply-sent") open.push(entry);
    else if (entry.type === "apply" && open.length > 0) open.shift();
  }
  return open;
}

function emptyAgentRun(runId: string, agentName: string): AgentRun {
  return {
    runId, agentName, endpointId: null, llmModel: null, upstreamId: null, aiVendor: null, profile: null,
    calls: 0, tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0, total: 0 },
    cost: { usd: null, source: "unknown", unpricedCalls: 0 }, verified: false,
  };
}

function isRecordEntry(v: unknown): v is AgentRecordEntry {
  if (!isObject(v) || typeof v.type !== "string" || typeof v.step !== "number") return false;
  switch (v.type) {
    case "plan": return typeof v.text === "string";
    case "reply": return typeof v.task === "string" && typeof v.finish === "string" && typeof v.text === "string" && Array.isArray(v.toolCalls);
    case "call": return typeof v.tool === "string" && typeof v.ok === "boolean";
    case "apply-sent": return (v.scriptDigest === null || typeof v.scriptDigest === "string");
    case "apply": return typeof v.status === "string" && typeof v.landed === "boolean";
    case "end": return typeof v.status === "string" && typeof v.reason === "string";
    default: return false;
  }
}

function isCompleteRecordObject(v: unknown): v is AgentRunRecord {
  return isObject(v)
    && v.format === AGENT_RECORD_FORMAT
    && typeof v.runId === "string"
    && typeof v.agentName === "string"
    && typeof v.task === "string"
    && typeof v.modelId === "string"
    && Array.isArray(v.entries)
    && isObject(v.read)
    && Array.isArray(v.applies)
    && Array.isArray(v.receipts)
    && isObject(v.agentRun)
    && typeof v.status === "string"
    && typeof v.reason === "string";
}

function reconstructFromStream(start: AgentRecordStartLine, entries: readonly AgentRecordEntry[]): AgentRunRecord {
  let startRevision: number | null = null;
  let plan: string | null = null;
  const elementIds = new Set<string>();
  const lookups = new Set<string>();
  const declaredReads = new Set<string>();
  const applies: AgentRunRecord["applies"][number][] = [];
  let status = "interrupted";
  let reason = "interrupted before completion";
  let replyCount = 0;
  let lastModel: string | null = null;
  let inputTokens = 0;
  let outputTokens = 0;

  for (const e of entries) {
    if (e.type === "plan" && plan === null) plan = e.text;
    if (e.type === "reply") {
      replyCount++;
      if (e.llmModel) lastModel = e.llmModel;
      inputTokens += e.usage.inputTokens ?? 0;
      outputTokens += e.usage.outputTokens ?? 0;
    }
    if (e.type === "call") {
      if (startRevision === null && e.preview?.binding?.baseRevision !== null && e.preview?.binding?.baseRevision !== undefined) {
        startRevision = e.preview.binding.baseRevision;
      }
      if (e.queried) for (const id of e.queried) if (elementIds.size < RECORD_MAX_READS) elementIds.add(id);
      if (e.lookup && lookups.size < RECORD_MAX_READS) lookups.add(e.lookup);
      if (e.script?.reads) {
        for (const item of summarizeDeclaredReads(e.script.reads)) {
          if (declaredReads.size < RECORD_MAX_READS) declaredReads.add(item);
        }
      }
    }
    if (e.type === "apply-sent" && startRevision === null && e.baseRevision !== null) {
      startRevision = e.baseRevision;
    }
    if (e.type === "apply") {
      applies.push({
        step: e.step, status: e.status, landed: e.landed, revision: e.revision,
        approvedBy: e.approvedBy, verdict: e.verdict, changedIds: [],
      });
    }
    if (e.type === "end") {
      status = e.status;
      reason = e.reason;
    }
  }

  const baseRun = emptyAgentRun(start.runId, start.agentName);
  const agentRun: AgentRun = {
    ...baseRun,
    llmModel: lastModel,
    calls: replyCount,
    tokens: { ...baseRun.tokens, input: inputTokens, output: outputTokens, total: inputTokens + outputTokens },
    cost: { usd: null, source: "unknown", unpricedCalls: replyCount },
  };

  return {
    format: AGENT_RECORD_FORMAT,
    runId: start.runId,
    agentName: start.agentName,
    task: start.task,
    modelId: start.modelId,
    startRevision,
    plan,
    entries,
    read: {
      elementIds: [...elementIds],
      lookups: [...lookups],
      ...(declaredReads.size ? { declaredReads: [...declaredReads] } : {}),
    },
    applies,
    receipts: [],
    agentRun,
    outcome: null,
    status,
    reason,
    cut: { sources: 0, entries: 0 },
  };
}

/**
 * Reads an agent run record from either a single JSON `AgentRunRecord` or an incremental NDJSON stream
 * (complete or stopped halfway, including a torn trailing line from a killed process).
 */
export function parseAgentRecord(text: string): { readonly ok: true; readonly value: ParsedAgentRecord } | { readonly ok: false; readonly error: string } {
  const trimmed = text.trim();
  if (!trimmed) return { ok: false, error: "The record file is empty." };

  // Fast path: single JSON object (e.g. from `result.record` or single-object file).
  if (!trimmed.includes("\n") || trimmed.endsWith("}")) {
    try {
      const single: unknown = JSON.parse(trimmed);
      if (isCompleteRecordObject(single)) {
        const openApplies = openAppliesIn(single.entries);
        const hasEnd = single.entries.some((e) => e.type === "end");
        return { ok: true, value: { record: single, partial: !hasEnd || openApplies.length > 0, openApplies, corruptLines: 0 } };
      }
    } catch {
      // Fall through to NDJSON parsing.
    }
  }

  const lines = trimmed.split(/\r?\n/).filter((l) => l.trim().length > 0);
  let start: AgentRecordStartLine | null = null;
  let finished: AgentRunRecord | null = null;
  const entries: AgentRecordEntry[] = [];
  let corruptLines = 0;

  for (let i = 0; i < lines.length; i++) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(lines[i] as string);
    } catch {
      // A killed process can leave one torn final line; tolerate only trailing corrupt lines after a valid start.
      if (start && i === lines.length - 1) {
        corruptLines++;
        break;
      }
      return { ok: false, error: `Line ${i + 1} is not valid JSON.` };
    }
    if (i === 0 && isCompleteRecordObject(parsed)) {
      const openApplies = openAppliesIn(parsed.entries);
      const hasEnd = parsed.entries.some((e) => e.type === "end");
      return { ok: true, value: { record: parsed, partial: !hasEnd || openApplies.length > 0, openApplies, corruptLines: 0 } };
    }
    if (isObject(parsed) && parsed.type === "start" && parsed.format === AGENT_RECORD_FORMAT
      && typeof parsed.runId === "string" && typeof parsed.agentName === "string"
      && typeof parsed.task === "string" && typeof parsed.modelId === "string") {
      start = {
        format: AGENT_RECORD_FORMAT,
        type: "start",
        runId: parsed.runId,
        agentName: parsed.agentName,
        task: parsed.task,
        modelId: parsed.modelId,
        startedAt: typeof parsed.startedAt === "string" ? parsed.startedAt : "",
      };
      continue;
    }
    if (isObject(parsed) && parsed.type === "finish" && parsed.format === AGENT_RECORD_FORMAT && isCompleteRecordObject(parsed.record)) {
      finished = parsed.record;
      continue;
    }
    if (isRecordEntry(parsed)) {
      entries.push(parsed);
      continue;
    }
    corruptLines++;
  }

  if (finished) {
    const openApplies = openAppliesIn(finished.entries);
    return { ok: true, value: { record: finished, partial: openApplies.length > 0, openApplies, corruptLines } };
  }
  if (!start) {
    return { ok: false, error: `Not a ${AGENT_RECORD_FORMAT} record (missing header).` };
  }
  const record = reconstructFromStream(start, entries);
  const openApplies = openAppliesIn(entries);
  const hasEnd = entries.some((e) => e.type === "end");
  return { ok: true, value: { record, partial: !hasEnd || openApplies.length > 0, openApplies, corruptLines } };
}

function shortDigest(digest: string | null): string {
  if (!digest) return "(unknown digest)";
  return digest.length > 24 ? `${digest.slice(0, 23)}…` : digest;
}

/** Formats a parsed (complete or partial) `AgentRunRecord` for a person to read (`mutiny agent show`). */
export function formatAgentRecord(input: ParsedAgentRecord | AgentRunRecord): string {
  const parsed: ParsedAgentRecord = "record" in input
    ? input
    : { record: input, partial: !input.entries.some((e) => e.type === "end") || openAppliesIn(input.entries).length > 0, openApplies: openAppliesIn(input.entries), corruptLines: 0 };
  const r = parsed.record;
  const lines: string[] = [];

  lines.push(`Agent run ${r.runId} (${r.agentName}) — ${r.status}${r.reason ? ` (${r.reason})` : ""}`);
  lines.push(`Model: ${r.modelId}${r.startRevision !== null ? ` (started at Rev ${r.startRevision})` : ""}`);
  lines.push(`Task: ${r.task}`);
  if (parsed.partial) {
    lines.push("Status note: PARTIAL / INTERRUPTED RECORD — this run stopped before writing a closing summary.");
  }
  if (parsed.openApplies.length > 0) {
    for (const open of parsed.openApplies) {
      lines.push(`OPEN APPLY (step ${open.step}): bim_apply_output was sent (script ${shortDigest(open.scriptDigest)}${open.outputHash ? `, output ${shortDigest(open.outputHash)}` : ""}${open.baseRevision !== null ? `, base Rev ${open.baseRevision}` : ""}) with no recorded answer. Check the model before retrying.`);
    }
  }
  if (parsed.corruptLines > 0) {
    lines.push(`Note: skipped ${parsed.corruptLines} incomplete trailing line${parsed.corruptLines === 1 ? "" : "s"}.`);
  }

  lines.push("");
  lines.push("Plan:");
  lines.push(r.plan ? `  ${r.plan.replace(/\n/g, "\n  ")}` : "  (none)");

  lines.push("");
  lines.push("Steps:");
  const stepEntries = r.entries.filter((e) => e.type !== "plan" && e.type !== "reply");
  if (stepEntries.length === 0) {
    lines.push("  (no tool calls recorded)");
  } else {
    for (const e of stepEntries) {
      if (e.type === "call") {
        const parts: string[] = [`step ${e.step} · ${e.tool}: ${e.ok ? (e.status ?? "ok") : (e.status ?? "error")}`];
        if (e.findings !== undefined) parts.push(`${e.findings} finding${e.findings === 1 ? "" : "s"}`);
        if (e.preview) {
          const ch = e.preview.changes ? `+${e.preview.changes.creates}/~${e.preview.changes.edits}/-${e.preview.changes.deletes}` : "no diff";
          parts.push(`preview ${e.preview.status ?? "?"} (${ch}, ${e.preview.findings} finding${e.preview.findings === 1 ? "" : "s"})`);
          if (e.preview.binding?.outputHash) parts.push(`output ${shortDigest(e.preview.binding.outputHash)}`);
        }
        if (e.queried?.length) parts.push(`queried ${e.queried.length} element${e.queried.length === 1 ? "" : "s"}`);
        if (e.lookup) parts.push(e.lookup);
        lines.push(`  - ${parts.join(" · ")}`);
        if (e.script) {
          const reads = e.script.reads ? summarizeDeclaredReads(e.script.reads) : [];
          lines.push(`      script ${shortDigest(e.script.digest)}${reads.length ? ` · reads: ${reads.join(", ")}` : ""}${e.script.source === null ? " (source omitted by size cap)" : ""}`);
          if (e.script.source) {
            const srcLines = e.script.source.trimEnd().split("\n");
            const shown = srcLines.slice(0, 12);
            for (const sl of shown) lines.push(`      | ${sl}`);
            if (srcLines.length > shown.length) lines.push(`      | (+${srcLines.length - shown.length} more line${srcLines.length - shown.length === 1 ? "" : "s"})`);
          }
        }
      } else if (e.type === "apply-sent") {
        const isOpen = parsed.openApplies.includes(e);
        lines.push(`  - step ${e.step} · apply-sent${isOpen ? " [OPEN — NO ANSWER RECORDED]" : ""}: script ${shortDigest(e.scriptDigest)}${e.outputHash ? ` · output ${shortDigest(e.outputHash)}` : ""}${e.baseRevision !== null ? ` · base Rev ${e.baseRevision}` : ""}`);
      } else if (e.type === "apply") {
        lines.push(`  - step ${e.step} · apply: ${e.landed ? `saved${e.revision !== null ? ` at Rev ${e.revision}` : ""}` : e.status}${e.approvedBy ? ` (approved by ${e.approvedBy})` : ""}${e.verdict ? ` · verdict ${e.verdict}` : ""}`);
      } else if (e.type === "end") {
        lines.push(`  - step ${e.step} · end: ${e.status} (${e.reason})`);
      }
    }
  }

  lines.push("");
  const readParts: string[] = [];
  if (r.read.elementIds.length) readParts.push(`${r.read.elementIds.length} element id${r.read.elementIds.length === 1 ? "" : "s"} (${r.read.elementIds.slice(0, 8).join(", ")}${r.read.elementIds.length > 8 ? ", …" : ""})`);
  if (r.read.lookups.length) readParts.push(`lookups: ${r.read.lookups.slice(0, 6).join("; ")}${r.read.lookups.length > 6 ? "; …" : ""}`);
  if (r.read.declaredReads?.length) readParts.push(`declared reads: ${r.read.declaredReads.join(", ")}`);
  lines.push(`Read: ${readParts.length ? readParts.join(" · ") : "(nothing recorded)"}`);

  const landed = r.applies.filter((a) => a.landed);
  lines.push(`Applies: ${landed.length} landed of ${r.applies.length} answered${parsed.openApplies.length ? ` (${parsed.openApplies.length} open)` : ""}`);
  if (r.outcome?.readBack) {
    lines.push(`Read-back: ${r.outcome.readBack.status}${r.outcome.readBack.revision !== null ? ` at Rev ${r.outcome.readBack.revision}` : ""}${r.outcome.readBack.note ? ` — ${r.outcome.readBack.note}` : ""}`);
  }

  const run = r.agentRun;
  const cost = run.cost.usd === null ? "unpriced" : `$${run.cost.usd.toFixed(4)} (${run.cost.source})`;
  const repliesCount = r.entries.filter((e) => e.type === "reply").length;
  lines.push(`AI: ${run.aiVendor ?? run.endpointId ?? "-"}/${run.llmModel ?? run.upstreamId ?? "-"} · ${run.calls} call${run.calls === 1 ? "" : "s"} · ${run.tokens.total} tokens (${run.tokens.input} in / ${run.tokens.output} out) · ${cost}${!run.verified ? " · reported by the assistant, not checked" : ""}${repliesCount ? ` · ${repliesCount} recorded repl${repliesCount === 1 ? "y" : "ies"} for replay` : ""}`);

  if (r.cut.sources > 0 || r.cut.entries > 0) {
    lines.push(`Size cap: omitted ${r.cut.sources} script source${r.cut.sources === 1 ? "" : "s"} and ${r.cut.entries} entr${r.cut.entries === 1 ? "y" : "ies"}.`);
  }
  return lines.join("\n");
}
