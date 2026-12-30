// SPDX-License-Identifier: Apache-2.0
//
// What one agent run knows that its approval gate needs: the scripts it previewed (by the id bim_run_script gave
// back), the script of the apply being decided (and its digest/reads), what checks, previews and reads led here,
// the decisions taken, and the receipts of every LLM call.

import { isObject } from "./record";
import type { Receipt } from "@permitzip/bim-ai";
import type { AgentDecision, AgentScript, ApprovalTrail } from "./approval";
import { agentRunFrom, type AgentRun } from "./provenance";
import { cleanForRecord, extractDeclaredReads, RECORD_MAX_READS, summarizeDeclaredReads } from "./run-record";

const MAX_FAILURE_REASONS = 4;
const MAX_LEVELS = 8;

export interface AgentRunState {
  readonly runId: string;
  readonly agentName: string;
  /** Every LLM call's receipt, failures included, in order. */
  readonly receipts: readonly Receipt[];
  addReceipt(receipt: Receipt): void;
  /** Provenance for the run so far. */
  agentRun(): AgentRun;
  /** Remembers the script behind a preview id (a script sent once is then patched or applied by id). */
  rememberScript(scriptId: string, script: AgentScript): void;
  scriptFor(ref: unknown, values?: AgentScript["values"]): AgentScript | null;
  /** Set by the loop just before bim_apply_output; read by the approval gate during that call. */
  setPendingScript(script: AgentScript | null, info?: { readonly digest?: string | null; readonly outputHash?: string | null }): void;
  pendingScript(): AgentScript | null;
  /** Record what the run checked, previewed and read so the approval shows how the AI got here. */
  noteCheck(ok: boolean, reason?: string | null): void;
  notePreview(status: string | null, findings: number | null, outputHash: string | null): void;
  noteQuery(ids: readonly string[], levels?: readonly string[]): void;
  noteLookup(lookup: string): void;
  /** Summary of how the AI got to the current apply, built from what the loop observed. */
  approvalTrail(): ApprovalTrail | null;
  readonly decisions: readonly { readonly mode: string; readonly decision: AgentDecision }[];
  recordDecision(mode: string, decision: AgentDecision): void;
}

function defaultRunId(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  return `agent-${(c?.randomUUID?.() ?? `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`).slice(0, 8)}`;
}

export function createAgentRunState(options: { readonly runId?: string; readonly agentName?: string } = {}): AgentRunState {
  const runId = options.runId ?? defaultRunId();
  const agentName = options.agentName ?? "MutinyBIM agent";
  const receipts: Receipt[] = [];
  const scripts = new Map<string, AgentScript>();
  const decisions: { mode: string; decision: AgentDecision }[] = [];
  let pending: AgentScript | null = null;
  let pendingDigest: string | null = null;
  let pendingOutputHash: string | null = null;

  let checksTotal = 0;
  let checksFailed = 0;
  const failureReasons = new Set<string>();
  let previewsTotal = 0;
  let lastPreviewStatus: string | null = null;
  let lastPreviewFindings: number | null = null;
  let lastPreviewHash: string | null = null;
  const queriedIds = new Set<string>();
  const queriedLevels = new Set<string>();
  const lookups = new Set<string>();

  /** A script reference as the tools take it: `{ source }`, `{ id }` or `{ id, replace: [{ old, new }] }`. */
  function scriptFor(ref: unknown, values?: AgentScript["values"]): AgentScript | null {
    if (!isObject(ref)) return null;
    const withValues = (source: string): AgentScript => ({ source, ...(values ? { values } : {}) });
    if (typeof ref.source === "string") return withValues(ref.source);
    if (typeof ref.id !== "string") return null;
    const known = scripts.get(ref.id);
    if (!known) return null;
    if (!Array.isArray(ref.replace)) return values ? { source: known.source, values } : known;
    let source = known.source;
    for (const patch of ref.replace) {
      if (!isObject(patch) || typeof patch.old !== "string" || typeof patch.new !== "string") return null;
      const at = source.indexOf(patch.old);
      if (at < 0 || source.indexOf(patch.old, at + 1) >= 0) return null; // the tool refuses an ambiguous patch too
      source = source.slice(0, at) + patch.new + source.slice(at + patch.old.length);
    }
    return withValues(source);
  }

  return {
    runId,
    agentName,
    receipts,
    addReceipt: (r) => { receipts.push(r); },
    agentRun: () => agentRunFrom(receipts, { runId, agentName }),
    rememberScript: (id, script) => { scripts.set(id, script); },
    scriptFor,
    setPendingScript: (script, info) => {
      pending = script;
      pendingDigest = script ? (info?.digest ?? null) : null;
      pendingOutputHash = script ? (info?.outputHash ?? null) : null;
    },
    pendingScript: () => pending,
    noteCheck: (ok, reason) => {
      checksTotal++;
      if (!ok) {
        checksFailed++;
        if (reason && failureReasons.size < MAX_FAILURE_REASONS) {
          failureReasons.add(cleanForRecord(reason, 80));
        }
      }
    },
    notePreview: (status, findings, outputHash) => {
      previewsTotal++;
      lastPreviewStatus = status ? cleanForRecord(status, 60) : null;
      lastPreviewFindings = findings;
      if (outputHash) lastPreviewHash = outputHash;
    },
    noteQuery: (ids, levels) => {
      for (const id of ids) if (queriedIds.size < RECORD_MAX_READS) queriedIds.add(id);
      if (levels) {
        for (const lvl of levels) {
          if (lvl && queriedLevels.size < MAX_LEVELS) queriedLevels.add(cleanForRecord(lvl, 60));
        }
      }
    },
    noteLookup: (lookup) => {
      if (lookup && lookups.size < RECORD_MAX_READS) lookups.add(cleanForRecord(lookup, 120));
    },
    approvalTrail: (): ApprovalTrail | null => {
      const declaredReads = pending ? summarizeDeclaredReads(extractDeclaredReads(pending.source)) : [];
      const hasAny = Boolean(pending) || checksTotal > 0 || previewsTotal > 0 || queriedIds.size > 0 || lookups.size > 0 || declaredReads.length > 0;
      if (!hasAny) return null;
      return {
        ...(pending ? {
          script: {
            source: cleanForRecord(pending.source, 16_000),
            digest: pendingDigest,
            outputHash: pendingOutputHash ?? lastPreviewHash,
            declaredReads,
          },
        } : {}),
        checks: { total: checksTotal, failed: checksFailed, reasons: [...failureReasons] },
        previews: { total: previewsTotal, lastStatus: lastPreviewStatus, lastFindings: lastPreviewFindings, outputHash: pendingOutputHash ?? lastPreviewHash },
        read: {
          queriedCount: queriedIds.size,
          queriedLevels: [...queriedLevels],
          lookups: [...lookups].slice(0, 6),
          declaredReads,
        },
      };
    },
    decisions,
    recordDecision: (mode, decision) => { decisions.push({ mode, decision }); },
  };
}
