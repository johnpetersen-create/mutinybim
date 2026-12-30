import { DEFAULT_DECISION_IMPACT_LIMIT } from "@permitzip/bim-kernel";
import { scriptReadsSchema } from "@permitzip/bim-library";
import type { ScriptDecisionImpact, ScriptImpactReport } from "@permitzip/bim-script";

/**
 * A preview groups the kernel's bounded list of decision ids by whether
 * the script supersedes them. Repeating records and notices for every
 * impact used to dominate the response on large models (#1117).
 *
 * Use ctx.model.get(id) with reads.ids, or read the kind if the exact id cannot fit.
 * ctx.decisions.query summarizes the decisions for a set of subjects.
 * Changes, checks, clashes, stale detail views and strict provenance
 * refusals all keep their existing response formats.
 */
export interface CompactDecisionImpacts {
  /** The kernel bounds its report before the preview receives it. */
  readonly total?: number;
  readonly returned?: number;
  readonly may_be_truncated?: true;
  /** Impacted and not superseded by this script: review or supersede them. */
  readonly not_superseded: number;
  readonly superseded: number;
  readonly not_superseded_ids: readonly string[];
  /**
   * The first few not-superseded decisions by title, so the person approving reads what the change overrides
   * without another run. Their notes and the rest stay one script read away.
   */
  readonly not_superseded_titles?: readonly { readonly id: string; readonly title: string }[];
  /** Not-superseded decisions listed by id only, beyond those titled. */
  readonly more_not_superseded_titles?: number;
  readonly superseded_ids: readonly string[];
  /** The elements, systems or spaces the decisions were made on: what `ctx.decisions.query` takes. */
  readonly subject_ids: readonly string[];
}

/** How to read each impacted decision whole: re-run with `governance: "full"` or query from a script. */
export const GOVERNANCE_FULL_WITH =
  'Counts cover listed decisions only. Re-run bim_run_script with governance: "full" for impacted decision details and notices, or before applying read a few decision ids at a time with reads.ids and ctx.model.get(id). For subject summaries include determination, rule and requirement_state in reads.kinds and use ctx.decisions.query({ elementIds: subject_ids }).';

/** Full governance payload returned when the caller explicitly requests `governance: "full"` on `bim_run_script`. */
export interface FullGovernanceSummary {
  readonly decisions: CompactDecisionImpacts;
  readonly decision_impacts: readonly ScriptDecisionImpact[];
  readonly notices: readonly string[];
}

/** How many not-superseded decisions a preview names by title. */
export const TITLED_DECISIONS = 10;

/** Impacted decisions by count and id. At the kernel limit only the number returned is known. */
export function compactDecisionImpacts(impacts: readonly ScriptDecisionImpact[]): CompactDecisionImpacts {
  const notSuperseded = impacts.filter((d) => !d.superseded);
  const open = notSuperseded.map((d) => d.id);
  const titled = notSuperseded.slice(0, TITLED_DECISIONS).map((d) => ({ id: d.id, title: d.title }));
  const superseded = impacts.filter((d) => d.superseded).map((d) => d.id);
  return {
    ...(impacts.length >= DEFAULT_DECISION_IMPACT_LIMIT
      ? { returned: impacts.length, may_be_truncated: true as const }
      : { total: impacts.length }),
    not_superseded: open.length,
    superseded: superseded.length,
    not_superseded_ids: open,
    ...(titled.length > 0 ? { not_superseded_titles: titled } : {}),
    ...(open.length > titled.length ? { more_not_superseded_titles: open.length - titled.length } : {}),
    superseded_ids: superseded,
    subject_ids: [...new Set(impacts.map((d) => d.subjectId))],
  };
}

/** The compact `governance` block of a preview (default); nothing when the change reaches no earlier decision. */
export function compactGovernance(report: Pick<ScriptImpactReport, "decisionImpacts">): { readonly governance?: { readonly decisions: CompactDecisionImpacts; readonly full_with: string } } {
  if (report.decisionImpacts.length === 0) return {};
  // Local rules gain a "rule:" prefix in storage. A listed id can therefore
  // exceed the reads.ids limit, or change when the manifest trims it.
  const byKind = new Set<ScriptDecisionImpact["kind"]>();
  for (const { id, kind } of report.decisionImpacts) {
    const parsed = scriptReadsSchema.safeParse({ ids: [id] });
    if (!parsed.success || parsed.data.ids?.[0] !== id) byKind.add(kind);
  }
  const full_with = byKind.size === 0
    ? GOVERNANCE_FULL_WITH
    : `Counts cover listed decisions only. Re-run bim_run_script with governance: "full" for impacted decision details and notices, or because some ids cannot be passed unchanged in reads.ids, before applying set reads.kinds to ${JSON.stringify([...byKind])}, put only ids that fit unchanged in reads.ids and call ctx.model.get(id) with each exact listed id.`;
  return { governance: { decisions: compactDecisionImpacts(report.decisionImpacts), full_with } };
}

/** The full `governance` block of a preview when the caller opts in with `governance: "full"`; private notes are never included. */
export function fullGovernance(report: Pick<ScriptImpactReport, "decisionImpacts" | "notices">): { readonly governance?: FullGovernanceSummary } {
  if (report.decisionImpacts.length === 0) return {};
  return {
    governance: {
      decisions: compactDecisionImpacts(report.decisionImpacts),
      decision_impacts: report.decisionImpacts,
      notices: report.notices.filter((n) => n.startsWith("[decision:")),
    },
  };
}
