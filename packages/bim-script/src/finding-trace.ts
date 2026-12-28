import { questionByNumber, type ModelState } from "@permitzip/bim-kernel";
import { decisionReach, findingSourceIds, findingTrace, lintFindingRef, type DecisionReach, type FindingTrace } from "@permitzip/bim-kernel/findings";
import type { ScriptContext } from "./context";
import type { runClashCheck } from "./kit-checks";
import { assertKnownOptions, knownOptionKeys, nearestOf } from "./option-keys";
import { ScriptBuildError, onCompleteWorking, onWorking, sliceOf } from "./working";

/**
 * The script side of the finding trace (#2261): checks a spec, runs the clash
 * check where it is asked for (its findings are lint's, which the kernel can't
 * produce), and reads the kernel's `findingTrace` / `decisionReach` on the
 * whole model. A partial slice is refused: a decision left out of it would
 * read as no decision.
 */

/** The source kind of clash and clearance findings (`bim-lint`'s rules). */
export const CLASH_FINDING_SOURCE = "lint_rule";

export interface FindingLedgerSpec {
  /** Findings about any of these elements. Absent: every finding the sources report, and every decision on file. Not empty. */
  readonly elementIds?: readonly string[];
  /**
   * Which sources to read: "lint_rule" (clashes and clearances, checked near `elementIds`, or over the whole model when
   * there are none), and the model's own ("question", "requirement", "reliance", "divergence", an add-on's). Absent: the
   * model's own, plus clashes when `elementIds` are given. Not empty.
   */
  readonly sources?: readonly string[];
  /** Only the findings that still need someone: open, re-opened by a new check version, or a deferral that ran out. */
  readonly open?: boolean;
}

const LEDGER_OPTIONS = knownOptionKeys<FindingLedgerSpec>({ elementIds: true, sources: true, open: true });

export const PARTIAL_FINDINGS_WORDS = "The model was read in part (reads), so a decision outside the part read can't be seen. Set reads: { all: true } to list findings.";

function idList(value: unknown, what: string, helper: string): readonly string[] {
  if (!Array.isArray(value)) throw new ScriptBuildError(`${helper}: ${what} is a list of ids.`);
  if (value.length === 0) throw new ScriptBuildError(`${helper}: ${what} is empty. Give at least one, or leave ${what} out.`);
  for (const v of value) if (typeof v !== "string" || v.trim() === "") throw new ScriptBuildError(`${helper}: every entry in ${what} is a non-empty string; got ${JSON.stringify(v)}.`);
  return value as readonly string[];
}

interface Plan {
  readonly elementIds?: readonly string[];
  readonly rows: readonly string[] | undefined;
  readonly clashes: boolean;
  readonly open: boolean;
}

function planOf(model: ModelState, spec: FindingLedgerSpec, helper: string): Plan {
  const elementIds = spec.elementIds === undefined ? undefined : idList(spec.elementIds, "elementIds", helper);
  if (spec.open !== undefined && typeof spec.open !== "boolean") throw new ScriptBuildError(`${helper}: open is true or false.`);
  const known = [CLASH_FINDING_SOURCE, ...findingSourceIds(model)];
  if (spec.sources === undefined) return { ...(elementIds ? { elementIds } : {}), rows: undefined, clashes: elementIds !== undefined, open: spec.open === true };
  const sources = idList(spec.sources, "sources", helper);
  for (const s of sources) {
    if (known.includes(s)) continue;
    const near = nearestOf(s, known);
    throw new ScriptBuildError(`${helper}: there is no finding source "${s}".${near ? ` Did you mean "${near}"?` : ""} Sources: ${known.join(", ")}.`);
  }
  return { ...(elementIds ? { elementIds } : {}), rows: sources.filter((s) => s !== CLASH_FINDING_SOURCE), clashes: sources.includes(CLASH_FINDING_SOURCE), open: spec.open === true };
}

/** The clash check's findings as the ledger reads them: near the live ids among `elementIds` and naming one, or over the whole model. */
function clashRefs(check: typeof runClashCheck, ctx: ScriptContext, model: ModelState, elementIds: readonly string[] | undefined, checked: Set<string>) {
  let found;
  if (elementIds) {
    const live = elementIds.filter((id) => {
      const el = model.elements[id];
      return el !== undefined && !("deleted" in el && (el as { deleted?: boolean }).deleted === true);
    });
    // Nothing left to check near: a clash can't name an element that is gone.
    if (live.length === 0) return [];
    found = check(ctx, { ids: live, involving: true, scope: "all" }, checked);
  } else found = check(ctx, {}, checked);
  return found.map((f) => {
    const ref = lintFindingRef(f, model, "main");
    return f.linked?.length ? { ...ref, linked: f.linked } : ref;
  });
}

/** `checks.findingLedger`: each finding about the elements, its standing, who decided, when and why, and what it links to. */
export function readFindingLedger(check: typeof runClashCheck, ctx: ScriptContext, spec: FindingLedgerSpec, helper = "checks.findingLedger", clashes?: boolean): FindingTrace {
  if (typeof spec !== "object" || spec === null || Array.isArray(spec)) throw new ScriptBuildError(`${helper} takes an options object.`);
  assertKnownOptions(spec, LEDGER_OPTIONS, helper);
  const planned = onCompleteWorking(ctx, helper, (model) => planOf(model, spec, helper), `${helper}: ${PARTIAL_FINDINGS_WORDS}`);
  const plan = clashes === undefined ? planned : { ...planned, clashes };
  const checked = new Set<string>();
  const findings = plan.clashes ? onWorking(ctx, helper, (model) => clashRefs(check, ctx, model, plan.elementIds, checked)) : [];
  return onCompleteWorking(ctx, helper, (model) => findingTrace(model, {
    ...(plan.elementIds ? { elementIds: plan.elementIds } : {}),
    ...(plan.rows ? { sources: plan.rows } : {}),
    findings,
    givenSources: plan.clashes ? [CLASH_FINDING_SOURCE] : [],
    coversFinding(id, subjects) {
      if (!id.startsWith("lint_rule:")) return true;
      const [, rule, body] = /^lint_rule:([^:]+):(.+)$/.exec(id) ?? [];
      if (!rule || !body || !checked.has(rule) || subjects.length === 0) return false;
      // Linked bodies and missing elements cannot prove absence on the native model.
      return body.split("|").every((part) => part.startsWith("subject:") || (subjects.includes(part) && Object.hasOwn(model.elements, part)));
    },
    open: plan.open,
  }), `${helper}: ${PARTIAL_FINDINGS_WORDS}`);
}

export type DecisionReachSpec = { readonly questionId: string; readonly determinationId?: undefined } | { readonly determinationId: string; readonly questionId?: undefined };

const REACH_OPTIONS = knownOptionKeys<{ questionId: string; determinationId: string }>({ questionId: true, determinationId: true });

export interface CoordinationTraceOptions {
  /** Also run the clash check near the elements, so open clashes join the findings (decisions on clashes are listed either way). Default false. */
  readonly clashes?: boolean;
}

const TRACE_OPTIONS = knownOptionKeys<CoordinationTraceOptions>({ clashes: true });

/** `documents.coordinationTrace`'s findings: the model's own sources, clashes when asked, and every decision naming the elements. Empty with the reason on a partial slice. */
export function traceFindings(check: typeof runClashCheck, ctx: ScriptContext, elementIds: readonly string[], options: CoordinationTraceOptions | undefined, helper: string): { readonly findings: FindingTrace["entries"]; readonly findingSourcesRead: readonly string[]; readonly unreadableDecisions: number; readonly findingsNotRead?: string } {
  if (options !== undefined) {
    if (typeof options !== "object" || options === null || Array.isArray(options)) throw new ScriptBuildError(`${helper}: options is an object ({ clashes: true }).`);
    assertKnownOptions(options, TRACE_OPTIONS, helper);
    if (options.clashes !== undefined && typeof options.clashes !== "boolean") throw new ScriptBuildError(`${helper}: clashes is true or false.`);
  }
  if (sliceOf(ctx)?.complete !== true) return { findings: [], findingSourcesRead: [], unreadableDecisions: 0, findingsNotRead: PARTIAL_FINDINGS_WORDS };
  const ids = elementIds.filter((id) => typeof id === "string" && id.trim() !== "");
  if (ids.length === 0) return { findings: [], findingSourcesRead: [], unreadableDecisions: 0 };
  const ledger = readFindingLedger(check, ctx, { elementIds: ids }, helper, options?.clashes === true);
  return { findings: ledger.entries, findingSourcesRead: ledger.sourcesRead, unreadableDecisions: ledger.unreadableDecisions };
}

/** `documents.decisionReach`: every element, finding and sheet one question or determination reached. A question is named by its id or its number. */
export function readDecisionReach(ctx: ScriptContext, spec: DecisionReachSpec, helper = "documents.decisionReach"): DecisionReach {
  if (typeof spec !== "object" || spec === null || Array.isArray(spec)) throw new ScriptBuildError(`${helper} takes { questionId } or { determinationId }.`);
  assertKnownOptions(spec, REACH_OPTIONS, helper);
  const q = spec.questionId;
  const d = spec.determinationId;
  if (q !== undefined && d !== undefined) throw new ScriptBuildError(`${helper}: give questionId or determinationId, not both.`);
  if (q === undefined && d === undefined) throw new ScriptBuildError(`${helper}: give questionId or determinationId.`);
  const given = (q ?? d) as unknown;
  if (typeof given !== "string" || given.trim() === "") throw new ScriptBuildError(`${helper}: ${q !== undefined ? "questionId" : "determinationId"} is a non-empty string.`);
  return onCompleteWorking(ctx, helper, (model) => {
    let target: { readonly questionId: string } | { readonly determinationId: string };
    if (q !== undefined) {
      const el = model.elements[given];
      const byNumber = el?.kind === "question" ? undefined : questionByNumber(model.elements, given);
      const id = el?.kind === "question" && !("deleted" in el && (el as { deleted?: boolean }).deleted === true) ? given : (byNumber?.id ?? null);
      if (id === null) throw new ScriptBuildError(`${helper}: there is no question with the id or number "${given}".`);
      target = { questionId: id };
    } else target = { determinationId: given };
    const reach = decisionReach(model, target);
    if (!reach) throw new ScriptBuildError(`${helper}: there is no determination "${given}".`);
    return reach;
  }, `${helper}: ${PARTIAL_FINDINGS_WORDS}`);
}
