// SPDX-License-Identifier: Apache-2.0
// Approval evidence shared with browsers. Keep the tool server and local runner out of this entry point.
import type { ApprovalProposal } from "@permitzip/bim-mcp";
import type { AgentRun } from "./provenance";
import { cleanForRecord, extractDeclaredReads, summarizeDeclaredReads } from "./record-text";

export {
  AGENT_RUN_META_KEY,
  agentRunFrom,
  agentRunOf,
  type AgentRun,
  type AgentRunCost,
  type AgentRunTokens,
} from "./provenance";
export {
  cleanForRecord,
  extractDeclaredReads,
  sha384Of,
  summarizeDeclaredReads,
} from "./record-text";

/** The script an apply lands, as the agent sent it to bim_run_script. */
export interface AgentScript {
  readonly source: string;
  readonly values?: Readonly<Record<string, string | number | boolean>>;
}

/**
 * How the AI got to this apply, built from what the loop or hosted server actually observed.
 * Shared by the terminal approval prompt (`approvalQuestion`) and the hosted approval card.
 */
export interface ApprovalTrail {
  readonly script?: {
    readonly source: string | null;
    readonly digest: string | null;
    readonly outputHash?: string | null;
    readonly declaredReads?: readonly string[];
  };
  readonly checks: {
    readonly total: number;
    readonly failed: number;
    readonly reasons: readonly string[];
  };
  readonly previews: {
    readonly total: number;
    readonly lastStatus: string | null;
    readonly lastFindings: number | null;
    readonly outputHash: string | null;
  };
  readonly read: {
    readonly queriedCount: number;
    readonly queriedLevels: readonly string[];
    readonly lookups: readonly string[];
    readonly declaredReads: readonly string[];
  };
}

/** What an approval sees: the tool's proposal, the script behind it, the run's provenance, the MCP request. */
export interface ApplyReview {
  readonly proposal: ApprovalProposal;
  /** null when the agent's script for this apply is not known (an apply by id the run did not preview). */
  readonly script: AgentScript | null;
  readonly agentRun: AgentRun | null;
  /** Observed checks, previews and reads leading up to this apply (optional for direct callers). */
  readonly trail?: ApprovalTrail | null;
  /** The tool call's MCP request extra (the host's own reads go through it). */
  readonly extra: unknown;
}

/** MutinyBIM's verdict on what an apply landed, as bim_apply_output reports it (feat: apply verifies what landed). */
export interface ApplyVerification {
  readonly verdict: string;
  readonly summary?: string;
  readonly reasons?: readonly string[];
}

const MAX_TERMINAL_SCRIPT_LINES = 14;
const MAX_TERMINAL_SCRIPT_CHARS = 1_200;

/** One-line summary of checks and previews observed before an apply (null when neither happened). */
export function formatChecksAndPreviews(trail: Pick<ApprovalTrail, "checks" | "previews">): string | null {
  const parts: string[] = [];
  if (trail.checks.total > 0) {
    const plural = trail.checks.total === 1 ? "script" : "scripts";
    const failPart = trail.checks.failed > 0
      ? `, ${trail.checks.failed} failed${trail.checks.reasons.length ? ` (${trail.checks.reasons.slice(0, 2).join("; ")})` : ""}`
      : "";
    parts.push(`${trail.checks.total} ${plural} checked${failPart}`);
  }
  if (trail.previews.total > 0) {
    const plural = trail.previews.total === 1 ? "preview" : "previews";
    const findingsPart = trail.previews.lastFindings !== null
      ? `, the last one has ${trail.previews.lastFindings} finding${trail.previews.lastFindings === 1 ? "" : "s"}`
      : trail.previews.lastStatus ? `, the last one was ${trail.previews.lastStatus}` : "";
    parts.push(`${trail.previews.total} ${plural}${findingsPart}`);
  }
  return parts.length ? `${parts.join("; ")}.` : null;
}

/** One-line summary of what the run read before asking (null when nothing was recorded). */
export function formatReadSummary(read: ApprovalTrail["read"]): string | null {
  const parts: string[] = [];
  if (read.queriedCount > 0) {
    const levels = read.queriedLevels.length ? ` on ${read.queriedLevels.slice(0, 3).join(", ")}${read.queriedLevels.length > 3 ? "…" : ""}` : "";
    parts.push(`Queried ${read.queriedCount} element${read.queriedCount === 1 ? "" : "s"}${levels}`);
  }
  if (read.lookups.length > 0) {
    parts.push(`looked up ${read.lookups.slice(0, 3).join(", ")}${read.lookups.length > 3 ? "…" : ""}`);
  }
  if (read.declaredReads.length > 0) {
    parts.push(`the script reads ${read.declaredReads.slice(0, 6).join(", ")}${read.declaredReads.length > 6 ? "…" : ""}`);
  }
  if (!parts.length) return null;
  const sentence = parts.join("; ");
  return `${sentence.charAt(0).toUpperCase()}${sentence.slice(1)}.`;
}

/** One-line summary of the AI run metadata, clearly labelling untrusted client claims. */
export function formatAgentRunLine(run: AgentRun): string {
  const vendor = run.aiVendor ?? run.endpointId ?? "unknown";
  const model = run.llmModel ?? run.upstreamId ?? "unknown";
  const calls = `${run.calls} call${run.calls === 1 ? "" : "s"}`;
  const tokens = `${run.tokens.total} tokens (${run.tokens.input} in, ${run.tokens.output} out)`;
  const cost = run.cost.usd === null ? "unpriced" : `$${run.cost.usd.toFixed(4)}`;
  const trust = run.verified ? "" : " (reported by the assistant, not checked)";
  return `${vendor} / ${model}, ${calls}, ${tokens}, ${cost}${trust}`;
}

function shortHash(hash: string | null | undefined): string | null {
  if (!hash) return null;
  return hash.length > 24 ? `${hash.slice(0, 23)}…` : hash;
}

/** Formats the "How the AI got here" block for terminal approval prompts. Empty when no context is available. */
export function howAiGotHereLines(review: ApplyReview): string[] {
  const scriptSource = review.trail?.script?.source ?? (review.script ? cleanForRecord(review.script.source, 16_000) : null);
  const scriptDigest = review.trail?.script?.digest ?? null;
  const outputHash = review.trail?.script?.outputHash ?? review.trail?.previews.outputHash ?? review.proposal.outputEvidence?.outputHash ?? null;
  const declaredReads = review.trail?.read.declaredReads.length
    ? review.trail.read.declaredReads
    : review.script ? summarizeDeclaredReads(extractDeclaredReads(review.script.source)) : [];
  const checksLine = review.trail ? formatChecksAndPreviews(review.trail) : null;
  const readLine = formatReadSummary(review.trail?.read ?? { queriedCount: 0, queriedLevels: [], lookups: [], declaredReads });
  const aiLine = review.agentRun ? formatAgentRunLine(review.agentRun) : null;

  if (!scriptSource && !scriptDigest && !checksLine && !readLine && !aiLine) return [];

  const out: string[] = ["  How the AI got here:"];
  if (scriptSource || scriptDigest) {
    const hashBits = [scriptDigest ? `script ${shortHash(scriptDigest)}` : null, outputHash ? `preview ${shortHash(outputHash)}` : null].filter(Boolean);
    out.push(`  - Script${hashBits.length ? ` (${hashBits.join(", ")})` : ""}:`);
    if (scriptSource) {
      const clipped = scriptSource.length > MAX_TERMINAL_SCRIPT_CHARS
        ? `${scriptSource.slice(0, MAX_TERMINAL_SCRIPT_CHARS)}…`
        : scriptSource;
      const srcLines = clipped.trimEnd().split("\n");
      const shown = srcLines.slice(0, MAX_TERMINAL_SCRIPT_LINES);
      for (const sl of shown) out.push(`      ${sl}`);
      if (srcLines.length > shown.length) {
        out.push(`      (+${srcLines.length - shown.length} more line${srcLines.length - shown.length === 1 ? "" : "s"})`);
      }
    }
  }
  if (checksLine) out.push(`  - Checks and previews: ${checksLine}`);
  if (readLine) out.push(`  - Read: ${readLine}`);
  if (aiLine) out.push(`  - AI: ${aiLine}`);
  return out;
}
