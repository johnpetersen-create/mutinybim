// SPDX-License-Identifier: Apache-2.0
//
// A record of one agent run, kept as the run goes, so a person can check later how the AI got to an edit: the task,
// the plan, every tool call (a script's source and its SHA-384, a preview's counts and the binding its apply is pinned
// to, a check's findings), what the run read, the applies, the receipts, the AgentRun and the read-back outcome.
//
// The record is built only from what the loop already sees. It is off unless the host asks (`AgentOptions.record`).
// Entries are appended in order and handed to `onEntry` as they are made, so a host can write them out as the run goes.
// The line for an apply is made before the apply is sent: a run killed during the call still shows the apply it asked
// for, with no answer after it.
//
// Free text (the task, the plan, script sources, statuses, lookups) has keys, tokens and local file paths cut out
// before it is kept. A digest is always of the exact source sent to the tool, so it matches what the preview ran,
// even when the kept copy had something cut out. The record has a size cap: past it, script sources are left out
// (their digests stay), then later entries are counted but not kept.

import type { Receipt } from "@permitzip/bim-ai";
import type { AgentScript } from "./approval";
import { READ_BACK_TOOL, type AgentOutcome } from "./outcome";
import { isSecretProperty, redactSecrets } from "./problems";
import type { AgentRun } from "./provenance";
import { isObject } from "./record";
import { AGENT_TOOLS, type ToolAnswer } from "./tools";

/** The format name a kept record carries. Internal for now: a later version may change it. */
export const AGENT_RECORD_FORMAT = "mutinybim.agent-record/1";
/** Default cap for one record, in bytes, counted as UTF-16 (two bytes a character): 2 MiB. */
export const DEFAULT_RECORD_BYTES = 2 * 1024 * 1024;
/** The most element ids and lookups the record's read summary keeps. */
export const RECORD_MAX_READS = 500;

const MAX_TEXT = 4_000;
const MAX_SHORT = 240;
const MAX_IDS_PER_CALL = 200;

/** A script the run sent to a tool. */
export interface RecordedScript {
  /** The source with keys, tokens and local paths cut out; null when the size cap left it out. */
  readonly source: string | null;
  readonly values?: Readonly<Record<string, string | number | boolean>>;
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

export type AgentRecordEntry =
  | { readonly type: "plan"; readonly step: number; readonly text: string }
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

/** One run's record, at its end. */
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
  /** What the run read to decide: element ids it queried and kit reference lookups, deduplicated. */
  readonly read: { readonly elementIds: readonly string[]; readonly lookups: readonly string[] };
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
  readonly onEntry?: (entry: AgentRecordEntry) => void;
}

// Absolute local paths: a drive letter, a file URL, or a home, temp or mount folder. Kept records never name them.
const LOCAL_PATH = /\bfile:\/\/[^\s"'`<>|,;()]+|\b[A-Za-z]:[\\/][^\s"'`<>|,;()]*|(?<![\w.:/-])\/(?:home|Users|tmp|var|private|mnt|opt|root|srv|Volumes)\/[^\s"'`<>|,;()]*/g;

/** Cut keys, tokens and local file paths out of text that goes into a record. */
export function cleanForRecord(text: string, max = MAX_TEXT): string {
  // A sentence's full stop after a path stays.
  const clean = redactSecrets(text.replace(LOCAL_PATH, (path) => `[path]${/[.:]+$/.exec(path)?.[0] ?? ""}`));
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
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

/** `sha384:<hex>` of a text, through Web Crypto (no Node import, so the package stays within its layer). */
export async function sha384Of(text: string): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest("SHA-384", new TextEncoder().encode(text));
  return `sha384:${Buffer.from(digest).toString("hex")}`;
}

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
  private readonly maxBytes: number;
  /** True when the host's maxBytes is not a non-negative whole number: the loop then ends the run before any call. */
  readonly invalid: boolean;
  private bytes = 0;
  private startRevision: number | null = null;
  private plan: string | null = null;
  private readonly cut = { sources: 0, entries: 0 };

  constructor(
    private readonly who: { readonly runId: string; readonly agentName: string; readonly task: string; readonly modelId: string },
    private readonly options: AgentRecordOptions = {},
  ) {
    const max = options.maxBytes ?? DEFAULT_RECORD_BYTES;
    this.invalid = !Number.isSafeInteger(max) || max < 0;
    this.maxBytes = this.invalid ? 0 : max;
    this.bytes = bytesOf(cleanForRecord(who.task));
  }

  private add(entry: AgentRecordEntry): void {
    let kept = entry;
    let size = bytesOf(kept);
    if (this.bytes + size > this.maxBytes && kept.type === "call" && kept.script?.source) {
      kept = { ...kept, script: { ...kept.script, source: null } };
      size = bytesOf(kept);
      this.cut.sources++;
    }
    // The end line is always kept, so a capped record still says how the run ended.
    if (this.bytes + size > this.maxBytes && kept.type !== "end") {
      this.cut.entries++;
      return;
    }
    this.bytes += size;
    this.entries.push(kept);
    this.options.onEntry?.(structuredClone(kept));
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
      extra.script = { source: cleanForRecord(script.source, Number.MAX_SAFE_INTEGER), ...(script.values ? { values: recordedValues(script.values) } : {}), digest: await sha384Of(script.source) };
    }
    if (tool === AGENT_TOOLS.check && Array.isArray(b.findings)) extra.findings = b.findings.length;
    if (tool === AGENT_TOOLS.run && !answer.isError) {
      const args = isObject(b.apply_with) ? b.apply_with.args : null;
      const binding = bindingOf(args);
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

  /** Before bim_apply_output is sent: what is about to be applied. */
  async noteApplySent(step: number, script: AgentScript | null, args: Record<string, unknown>): Promise<void> {
    const binding = bindingOf(args);
    this.add({
      type: "apply-sent", step, scriptDigest: script ? await sha384Of(script.source) : null,
      outputHash: binding?.outputHash ?? null, baseRevision: binding?.baseRevision ?? null,
    });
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
      read: { elementIds: [...this.elementIds], lookups: [...this.lookups] },
      applies: end.applies.map((a) => ({
        step: a.step, status: cleanForRecord(a.status, MAX_SHORT), landed: a.landed, revision: a.revision,
        approvedBy: a.approvedBy && cleanForRecord(a.approvedBy, MAX_SHORT), verdict: a.verdict && cleanForRecord(a.verdict, MAX_SHORT),
        changedIds: (a.evidence?.changedIds ?? []).map(idOf).filter((id): id is string => id !== null).slice(0, MAX_IDS_PER_CALL),
      })),
      receipts: [...end.receipts],
      agentRun: end.agentRun,
      outcome: end.outcome && {
        applied: end.outcome.applied.map(text => cleanForRecord(text)),
        verified: end.outcome.verified.map(text => cleanForRecord(text)),
        unverified: end.outcome.unverified.map(text => cleanForRecord(text)),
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
