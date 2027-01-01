// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { MODEL_SETTINGS_MERGE_ID, partShapeSources, elementEntries, elementsOfKind, evaluateRoutingZones, isLiveElement, kindRowOf, sheetProof, validateModelSteps, type BimElement, type ModelState, type SheetProofKind } from "@permitzip/bim-kernel";
import { withDefaultModelStatePacks } from "@permitzip/bim-kernel/packs";
import { LintEngine } from "./engine";
import { activeLintRules } from "./rules";
import { rulesFor } from "./rules/registry";
import { effectiveLintConfig } from "./settings";
import { finish, inTurns, oneAtATime, packsOf, type Steps } from "./turns";
import { readLintConfig, type Finding, type Severity } from "./types";

/**
 * Automated checks on a merge proposal: the cheap checks a reviewer wants
 * before reading a branch, like CI on a pull request. They run over what
 * the branch changed, on the branch head:
 *
 * - **clash**: the coordination lint (the engine `checks.clashes` and the
 *   Coordination panel run), around changed elements, hosts of removed openings and instances of changed types, keeping the
 *   findings that name one of them or depend on one;
 * - **validation**: the model invariants and routing-zone rules
 *   (`bim_validation_issues`) that name a changed element;
 * - **sheet**: Print Proof (`documents.proofSheet`, which includes the
 *   layout checks of `documents.inspectSheetLayout`) on every sheet the
 *   branch changed: the sheet itself, a view placed on it, or a note or
 *   drawing item it or one of its views owns.
 *
 * This read never edits the model or prevents recording a proposal. Each
 * skipped check explains why in its summary. The target's branch rules
 * determine whether the results allow a merge.
 */

export const MERGE_CHECKS_VERSION = 1;

export type MergeCheckKind = "clash" | "validation" | "sheet";
export const MERGE_CHECK_KINDS: readonly MergeCheckKind[] = ["clash", "validation", "sheet"];

/** One finding as a proposal carries it. */
export interface MergeCheckFinding {
  readonly check: MergeCheckKind;
  /** The lint rule id, validation code or Print Proof kind. */
  readonly rule: string;
  readonly severity: Severity;
  readonly message: string;
  readonly elementIds: readonly string[];
  /** Sheet findings: the sheet's number. */
  readonly sheet?: string;
  /** Clash findings: the level the finding sits on. */
  readonly level?: string;
}

export interface MergeCheckCounts {
  readonly error: number;
  readonly warning: number;
  readonly info: number;
}

export interface MergeCheckSummary extends MergeCheckCounts {
  /** False: this check could not run (`note` says why). */
  readonly ran: boolean;
  readonly note?: string;
}

/** The proposal compares two revisions, but checks see only the source model.
 * A reparented branch can have a base on a different revision line. Never
 * infer that the target is included from an ordering of revision numbers. */
export interface MergeCheckScope {
  readonly model: "source";
  readonly baseRevision: number;
  readonly targetRevision: number;
}

export function mergeCheckScopeWords(revision: number, scope?: MergeCheckScope): string {
  const source = `Source branch r${revision} only.`;
  if (!scope) return `${source} Rebase and refresh to include target changes.`;
  const comparison = `Base r${scope.baseRevision}, target r${scope.targetRevision}.`;
  return `${source} ${comparison}` + (scope.baseRevision === scope.targetRevision ? "" : " Rebase and refresh to include target changes.");
}

export function mergeCheckRemovalWords(removed: number): string {
  return `${plural(removed, "removed element")} ${removed === 1 ? "was" : "were"} not checked. Inspect the comparison before approving.`;
}

/** There are no surviving changes to report per-check results for. Older
 * hosts may omit the counts, so require an explicit zero. */
export function onlyMergeRemovals(checks: { readonly removed?: number; readonly checked?: number; readonly complete: boolean; readonly total: number }): boolean {
  return !!checks.removed && checks.checked === 0 && checks.complete && checks.total === 0;
}

export interface MergeProposalChecks {
  /** Absent on older proposals or when no comparison was available. */
  readonly scope?: MergeCheckScope;
  readonly version: typeof MERGE_CHECKS_VERSION;
  /** The branch revision checked. */
  readonly revision: number;
  /** Live changes submitted to the checks. See complete and each check's note for limits. */
  readonly checked: number;
  /** Changed elements the branch removed (nothing left to check). */
  readonly removed: number;
  /** Numbers of the sheets Print Proof read. */
  readonly sheets: readonly string[];
  readonly counts: MergeCheckCounts;
  readonly total: number;
  /** False if a check failed or covered only part of its scope. */
  readonly complete: boolean;
  readonly checks: Readonly<Record<MergeCheckKind, MergeCheckSummary>>;
  /** The most severe findings first, at most `top` of them. */
  readonly top: readonly MergeCheckFinding[];
  /** Findings do not block recording a proposal. The target may require passing checks to merge. */
  readonly blocking: false;
  /** Review summary, including any removals the checks could not inspect. */
  readonly words: string;
}

export interface MergeProposalCheckOptions {
  /** Revision pins from the preview. The check input remains the source model. */
  readonly comparison?: { readonly baseRevision: number; readonly mainHead: number };
  /** From the comparison's base. Only live hosts enter the clash budget. */
  readonly removedOpeningHostIds?: readonly string[] | undefined;
  /** Work kept from earlier checks of this model and its branches. The answer is the same without it. */
  readonly reuse?: ProposalCheckReuse;
  /** How many findings `top` lists (default 10, at most 50). */
  readonly top?: number;
  /** Optional total limit on sheets read. Skipped sheets keep the check incomplete. */
  readonly maxSheets?: number;
  /** Most affected elements in the clash check (default 5000). Paper-only changes do not use this budget. */
  readonly maxClashIds?: number;
  /** Printed on the title block for Print Proof. */
  readonly projectName?: string;
  /** The queue `mergeProposalChecksAsync` waits its turn in: a host's own, shared with its other heavy work. Default: one for all proposal checks of the process. */
  readonly queue?: <T>(work: () => Promise<T>) => Promise<T>;
  /** Who runs the checks for `mergeProposalChecksAsync`: a server's process apart, for one. Default: this process, in steps. */
  readonly run?: ProposalCheckRunner;
}

/** What shapes the checks of one branch head, besides the model: plain values a process apart can be sent. */
export type ProposalCheckInput = { readonly changedIds: readonly string[] } &
  Pick<MergeProposalCheckOptions, "removedOpeningHostIds" | "top" | "maxSheets" | "maxClashIds" | "projectName">;

/**
 * Answers what `mergeProposalChecks` would for this input. One that can't
 * finish answers `unfinishedProposalChecks`, or throws when `signal` aborted.
 */
export type ProposalCheckRunner = (model: ModelState, input: ProposalCheckInput, signal?: AbortSignal) => Promise<MergeProposalChecks>;

/** Derive the same totals when running checks and reading the worker's report. */
function proposalTotals(summary: MergeProposalChecks["checks"]) {
  const counts = { error: 0, warning: 0, info: 0 };
  for (const kind of MERGE_CHECK_KINDS) {
    counts.error += summary[kind].error;
    counts.warning += summary[kind].warning;
    counts.info += summary[kind].info;
  }
  return {
    counts,
    total: counts.error + counts.warning + counts.info,
    complete: MERGE_CHECK_KINDS.every((kind) => summary[kind].ran && !summary[kind].note),
  };
}

const count = z.number().int().nonnegative();
const countsShape = { error: count, warning: count, info: count };
const summarySchema = z.looseObject({ ...countsShape, ran: z.boolean(), note: z.string().optional() });

/** The checks as another process or a file answers them. */
export const mergeProposalChecksSchema: z.ZodType<MergeProposalChecks> = z.looseObject({
  scope: z.looseObject({ model: z.literal("source"), baseRevision: z.number(), targetRevision: z.number() }).optional(),
  version: z.literal(MERGE_CHECKS_VERSION),
  revision: z.number(),
  checked: count,
  removed: count,
  sheets: z.array(z.string()),
  counts: z.looseObject(countsShape),
  total: count,
  complete: z.boolean(),
  checks: z.looseObject({ clash: summarySchema, validation: summarySchema, sheet: summarySchema }),
  top: z.array(z.looseObject({
    check: z.enum(["clash", "validation", "sheet"]), rule: z.string(), severity: z.enum(["error", "warning", "info"]),
    message: z.string(), elementIds: z.array(z.string()), sheet: z.string().optional(), level: z.string().optional(),
  })),
  blocking: z.literal(false),
  words: z.string(),
}).refine((report) => {
  // A failed check cannot be a pass, nor can reported errors disappear in transit.
  const { counts, complete, total } = proposalTotals(report.checks);
  return report.complete === complete && report.total === total && report.top.length <= total
    && report.counts.error === counts.error && report.counts.warning === counts.warning && report.counts.info === counts.info;
});

const RANK: Readonly<Record<Severity, number>> = { error: 0, warning: 1, info: 2 };
const CHECK_ORDER: Readonly<Record<MergeCheckKind, number>> = { clash: 0, validation: 1, sheet: 2 };

/** How serious a Print Proof finding is for a reviewer: an unreadable or wrong sheet is an error. */
export const SHEET_PROOF_SEVERITY: Readonly<Record<SheetProofKind, Severity>> = {
  title_block_overflow: "error",
  value_mismatch: "error",
  part_mark_omitted: "warning",
  collision: "warning",
  label_off_host: "warning",
  unit_leak: "warning",
  viewport_overhang: "warning",
  viewport_overlap: "warning",
  schedule_overflow: "warning",
  note_overhang: "warning",
  faces_unordered: "warning",
  moved_label_off_view: "warning",
  tight: "info",
};

function why(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function tally(findings: readonly MergeCheckFinding[]): MergeCheckCounts {
  const out = { error: 0, warning: 0, info: 0 };
  for (const f of findings) out[f.severity] += 1;
  return out;
}

function live(model: ModelState, id: string): BimElement | undefined {
  const el = Object.hasOwn(model.elements, id) ? model.elements[id] : undefined;
  return isLiveElement(el) ? el : undefined;
}

/** Different sets of changes one branch head keeps answers for. */
const KEPT_PER_HEAD = 4;

/** Ids whose records differ between two models, by object: branches share every record they didn't change. */
function changedRecords(before: ModelState, after: ModelState): string[] {
  const out: string[] = [];
  for (const [id, el] of elementEntries(after.elements)) if (!Object.hasOwn(before.elements, id) || before.elements[id] !== el) out.push(id);
  for (const [id] of elementEntries(before.elements)) if (!Object.hasOwn(after.elements, id)) out.push(id);
  return out;
}

/**
 * What a host keeps between proposal checks of one model and its branches.
 *
 * The checks read the branch head, changed ids and the part files loaded for
 * this model. An answer holds only while those inputs match. It is kept by the head's own (immutable)
 * state object: an edit to the branch makes a new one. Whatever depends on
 * the target, such as the revisions named in the summary, is never kept.
 *
 * The clash index of the last model checked is moved to the next one by the
 * records that differ, instead of indexing the whole model again.
 *
 * Holds one index and, for each head the host still holds, a few answers.
 * Keep one per served model, and only pass it models with the same reader's
 * private notes removed.
 */
export class ProposalCheckReuse {
  private readonly answers = new WeakMap<ModelState, { readonly packs: unknown; readonly byChanges: Map<string, MergeProposalChecks> }>();
  private held: { readonly engine: LintEngine; readonly model: ModelState; readonly packs: unknown } | null = null;
  /** Work done so far, for tests and measurements. */
  readonly work = { checked: 0, reused: 0, indexed: 0, advanced: 0, advancedRecords: 0 };

  /** Lets go of the clash index (the larger part). Answers stay; the next new check indexes the model again. */
  releaseIndex(): void {
    this.held = null;
  }

  get holdsIndex(): boolean {
    return this.held !== null;
  }

  /** @internal */
  answer(model: ModelState, key: string): MergeProposalChecks | undefined {
    const kept = this.answers.get(model);
    const found = kept?.packs === packsOf(model) ? kept?.byChanges.get(key) : undefined;
    if (found) this.work.reused += 1;
    return found;
  }

  /** @internal */
  keep(model: ModelState, key: string, checks: MergeProposalChecks): void {
    this.work.checked += 1;
    // A check that failed is tried again.
    if (!MERGE_CHECK_KINDS.every(kind => checks.checks[kind].ran)) return;
    const packs = packsOf(model);
    let kept = this.answers.get(model);
    if (!kept || kept.packs !== packs) {
      kept = { packs, byChanges: new Map<string, MergeProposalChecks>() };
      this.answers.set(model, kept);
    }
    const oldest = kept.byChanges.size >= KEPT_PER_HEAD ? kept.byChanges.keys().next().value : undefined;
    if (oldest !== undefined) kept.byChanges.delete(oldest);
    kept.byChanges.set(key, checks);
  }

  /**
   * @internal The clash index at `model`, for one check to use alone. It is not
   * held here again until `giveBack`: a check that starts in this one's pauses
   * makes its own, and never moves this one to another model.
   */
  *takeEngine(model: ModelState): Steps<LintEngine> {
    const packs = packsOf(model);
    const held = this.held;
    // Dropped first: an index left half moved by an error is never given back.
    this.held = null;
    const engine = held?.engine ?? new LintEngine();
    const changed = held && held.packs === packs &&
      held.model.settings === model.settings && held.model.connections === model.connections ? changedRecords(held.model, model) : null;
    if (changed) {
      this.work.advanced += 1;
      this.work.advancedRecords += changed.length;
      yield* engine.readyToMoveSteps();
      engine.advance(model, changed);
    } else {
      this.work.indexed += 1;
      yield* engine.buildSteps(model);
    }
    return engine;
  }

  /** @internal Keeps an index that stands at `model` for the next check. */
  giveBack(engine: LintEngine, model: ModelState): void {
    this.held = { engine, model, packs: packsOf(model) };
  }
}

function* clashFindings(model: ModelState, present: readonly string[], limit: number, reuse: ProposalCheckReuse): Steps<{ findings: MergeCheckFinding[]; note?: string }> {
  if (present.length === 0) return { findings: [] };
  // Print Proof and validation still see every document. Conserve the coordination
  // budget for model changes, unless a configured rule also checks or reads documents.
  const config = readLintConfig({ ruleset: "coordination" });
  const rules = rulesFor(activeLintRules(), effectiveLintConfig(model, config));
  const usesDocuments = rules.some(rule => rule.scope === "document" || (rule.scope === "edit" && !rule.kinds));
  const inputs = new Set<string>(rules.flatMap(rule => [...(rule.kinds ?? []), ...(rule.reads ?? [])]));
  const candidates = usesDocuments ? present : present.filter(id => {
    const kind = model.elements[id]?.kind;
    return !kind || inputs.has(kind) || kindRowOf(kind)?.nature !== "document";
  });
  // An empty id list would ask the engine to check the whole model.
  if (!candidates.length) return { findings: [] };
  const engine = yield* reuse.takeEngine(model);
  let affected: readonly string[];
  let ids: readonly string[];
  let raw: readonly Finding[];
  try {
    // A type-only edit can move a placed body or its clearance into another element.
    // Use the same indexed expansion as lintEdit, bounded by the proposal budget.
    const typed = engine.withTypedInstances(candidates.slice(0, limit), model, model);
    // The framing of a moved wall moves with it, and its own record says nothing of that. A level is left out:
    // every body on it reads it, whatever about it changed.
    const drawn = yield* engine.drawnFromSteps(new Set(typed.filter((id) => model.elements[id]?.kind !== "level")));
    affected = [...new Set([...typed, ...drawn])];
    ids = affected.slice(0, limit);
    raw = yield* engine.checkSteps({ config, ids });
  } finally {
    reuse.giveBack(engine, model);
  }
  const changed = new Set(ids);
  const findings: MergeCheckFinding[] = raw
    .filter((f) => f.elementIds.some((id) => changed.has(id)) || f.dependencyIds?.some((id) => changed.has(id)))
    .map((f) => ({ check: "clash", rule: f.rule, severity: f.severity, message: f.message, elementIds: f.elementIds, ...(f.at.level ? { level: f.at.level } : {}) }));
  if (candidates.length > limit) return { findings, note: `Clash checks covered the first ${limit} of ${candidates.length} eligible changes.` };
  if (affected.length > limit) return { findings, note: `Clash checks covered the first ${limit} of ${affected.length} affected elements, including instances of changed types and what is drawn from changed elements.` };
  return { findings };
}

function* validationFindings(model: ModelState, changed: ReadonlySet<string>): Steps<MergeCheckFinding[]> {
  const out: MergeCheckFinding[] = [];
  for (const issue of yield* validateModelSteps(model)) {
    if (issue.elementIds.some((id) => changed.has(id))) {
      out.push({ check: "validation", rule: issue.code, severity: "error", message: issue.message, elementIds: [...issue.elementIds] });
    }
  }
  for (const v of evaluateRoutingZones(model).violations) {
    if (v.elementIds.some((id) => changed.has(id))) {
      out.push({ check: "validation", rule: v.code, severity: v.severity, message: v.message, elementIds: [...v.elementIds] });
    }
  }
  return out;
}

/** Sheets the branch changed: the sheet, a view on it, or something it or one of its views owns. */
export function changedSheets(model: ModelState, changedIds: readonly string[]): string[] {
  const changed = new Set(changedIds);
  const owners = new Set<string>();
  for (const id of changedIds) {
    const el = live(model, id);
    // Moving a viewport changes only the placement, whose owner is sheetId.
    if (el?.kind === "viewport") owners.add(el.sheetId);
    const owner = el && "ownerId" in el ? (el as { readonly ownerId?: unknown }).ownerId : undefined;
    if (typeof owner === "string") owners.add(owner);
  }
  const touches = (id: string) => changed.has(id) || owners.has(id);
  const out: string[] = [];
  for (const sheet of elementsOfKind(model.elements, "sheet")) {
    if (sheet.deleted) continue;
    if (touches(sheet.id) || sheet.viewIds.some(touches)) out.push(sheet.id);
  }
  return out.sort();
}

function sheetFindings(model: ModelState, sheetIds: readonly string[], projectName: string | undefined): { readonly findings: MergeCheckFinding[]; readonly numbers: string[] } {
  const findings: MergeCheckFinding[] = [];
  const numbers: string[] = [];
  for (const id of sheetIds) {
    const proof = sheetProof(model, id, projectName !== undefined ? { projectName } : {});
    numbers.push(proof.sheetNumber);
    for (const f of proof.findings) {
      findings.push({ check: "sheet", rule: f.kind, severity: SHEET_PROOF_SEVERITY[f.kind] ?? "warning", message: f.message, elementIds: [...f.ids], sheet: proof.sheetNumber });
    }
  }
  return { findings, numbers };
}

function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

function wordsFor(counts: MergeCheckCounts, by: Readonly<Record<MergeCheckKind, MergeCheckSummary>>, checked: number, sheets: number, hosts: number): string {
  const notRun = MERGE_CHECK_KINDS.filter((k) => !by[k].ran);
  const limited = MERGE_CHECK_KINDS.flatMap((k) => by[k].ran && by[k].note ? [by[k].note] : []);
  const tail = (notRun.length > 0 ? ` The ${notRun.join(" and ")} check${notRun.length === 1 ? "" : "s"} couldn't run.` : "") +
    (limited.length ? ` ${limited.join(" ")}` : "");
  const subjects = [checked || !hosts ? plural(checked, "changed element") : "", hosts ? plural(hosts, "host of a removed opening", "hosts of removed openings") : ""].filter(Boolean).join(" and ");
  const scope = `${tail ? "Checks incomplete for" : "Checked"} ${subjects}${sheets > 0 ? ` and ${plural(sheets, "sheet")}` : ""}`;
  const total = counts.error + counts.warning + counts.info;
  if (total === 0) return tail ? `${scope}.${tail}` : `${scope}: no findings.`;
  const sev = [counts.error ? plural(counts.error, "error") : "", counts.warning ? plural(counts.warning, "warning") : "", counts.info ? plural(counts.info, "note") : ""].filter(Boolean).join(", ");
  const n = (k: MergeCheckKind) => by[k].error + by[k].warning + by[k].info;
  const kinds = [n("clash") ? plural(n("clash"), "clash", "clashes") : "", n("validation") ? plural(n("validation"), "validation issue") : "", n("sheet") ? plural(n("sheet"), "sheet finding") : ""].filter(Boolean).join(", ");
  return `${scope}: ${sev} (${kinds}).${tail}`;
}

/**
 * Run the proposal checks on `model` (the branch head) over `changedIds`
 * (what the branch changed: the merge preview's parts, or the ids changed
 * since the branch base). Null means the server couldn't identify changes.
 */
export function mergeProposalChecks(model: ModelState, changedIds: readonly string[] | null, options: MergeProposalCheckOptions = {}): MergeProposalChecks {
  return finish(proposalSteps(model, changedIds, options));
}

const oneProposalCheckAtATime = oneAtATime();

/**
 * The same checks for a host or page with other work to do: they pause between
 * steps and run one at a time (`options.queue`), so several people's checks
 * never hold several indexes at once. A kept answer waits for nobody, and two
 * who ask the same share one run. An aborted `signal` stops the checks at the
 * next step. `options.run` runs them elsewhere, with the same queue and the
 * same kept answers.
 */
export async function mergeProposalChecksAsync(model: ModelState, changedIds: readonly string[] | null, options: MergeProposalCheckOptions = {}, signal?: AbortSignal): Promise<MergeProposalChecks> {
  return keptProposalChecks(model, changedIds, options) ?? (options.queue ?? oneProposalCheckAtATime)(async () => {
    const { run } = options;
    // Nothing changed is nothing to lay out: not worth another process.
    if (!run || !changedIds?.length) return inTurns(proposalSteps(model, changedIds, options), signal);
    signal?.throwIfAborted();
    // Someone ahead in the queue may have asked the same.
    const kept = keptProposalChecks(model, changedIds, options);
    if (kept) return kept;
    const { removedOpeningHostIds, top, maxSheets, maxClashIds, projectName } = options;
    const key = answerKey(model, changedIds, options);
    const checks = await run(model, { changedIds, removedOpeningHostIds, top, maxSheets, maxClashIds, projectName }, signal);
    signal?.throwIfAborted();
    if (key !== null && key === answerKey(model, changedIds, options)) options.reuse?.keep(model, key, checks);
    return withScope(model, changedIds, checks, options);
  });
}

/** The answer these checks already have in `options.reuse`, without running anything. Checks that didn't finish have none. */
export function keptProposalChecks(model: ModelState, changedIds: readonly string[] | null, options: MergeProposalCheckOptions): MergeProposalChecks | undefined {
  const key = answerKey(model, changedIds, options);
  const kept = key === null ? undefined : options.reuse?.answer(model, key);
  return kept && withScope(model, changedIds, kept, options);
}

/** Checks that never ran or were stopped: nothing about the branch is known, so they never count as passed. */
export function unfinishedProposalChecks(model: ModelState, note: string, words = `The checks could not finish. ${note}`): MergeProposalChecks {
  const counts = { error: 0, warning: 0, info: 0 };
  const skipped = { ...counts, ran: false, note };
  return {
    version: MERGE_CHECKS_VERSION, revision: model.revision, checked: 0, removed: 0, sheets: [], counts, total: 0,
    complete: false, checks: { clash: skipped, validation: skipped, sheet: skipped }, top: [],
    blocking: false, words,
  };
}

/** Whether not one of the checks ran, so that they can be asked for again. Checks held to a limit did run, and would answer the same. An older saved report doesn't say, so it isn't one. */
export function proposalChecksNeverRan({ checks }: { readonly checks?: Readonly<Record<MergeCheckKind, { readonly ran: boolean }>> | undefined }): boolean {
  return checks !== undefined && MERGE_CHECK_KINDS.every((kind) => !checks[kind].ran);
}

/** What a kept answer is found by: everything that shapes it but the head it is kept on. Null: it isn't kept. */
function answerKey(model: ModelState, changedIds: readonly string[] | null, options: MergeProposalCheckOptions): string | null {
  const { comparison: _comparison, reuse, queue: _queue, run: _run, ...rest } = options;
  // JSON turns NaN and both infinities into null, although they give different
  // check limits. Answer those uncommon requests directly.
  if (!reuse || !changedIds || Object.values(rest).some(value => typeof value === "number" && !Number.isFinite(value))) return null;
  // A vendor file can arrive for just this model without an edit or a global
  // event. Read the same inputs as the index, once per type. Check them again
  // before keeping an answer, since a file can change while a worker runs.
  try {
    const sources = withDefaultModelStatePacks(model, () =>
      elementsOfKind(model.elements, "part_type").map(type => partShapeSources(type.definition?.model)));
    return JSON.stringify([rest, [...new Set(changedIds)].sort(), sources]);
  } catch {
    // not skipped: only cache reuse is disabled. The full proposal checks still run and report unreadable shapes.
    return null;
  }
}

function* proposalSteps(model: ModelState, changedIds: readonly string[] | null, options: MergeProposalCheckOptions): Steps<MergeProposalChecks> {
  const key = answerKey(model, changedIds, options);
  let checks = key === null ? undefined : options.reuse?.answer(model, key);
  if (!checks) {
    checks = yield* sourceSteps(model, changedIds, options);
    if (key !== null && key === answerKey(model, changedIds, options)) options.reuse?.keep(model, key, checks);
  }
  return withScope(model, changedIds, checks, options);
}

function withScope(model: ModelState, changedIds: readonly string[] | null, checks: MergeProposalChecks, { comparison }: MergeProposalCheckOptions): MergeProposalChecks {
  if (!comparison) return checks;
  // Read from the comparison on every call: the target moves while the branch's own findings hold.
  const scope: MergeCheckScope = { model: "source", baseRevision: comparison.baseRevision, targetRevision: comparison.mainHead };
  return { ...checks, scope, words: changedIds === null ? checks.words : `${mergeCheckScopeWords(model.revision, scope)} ${checks.words}` };
}

/** The checks of the branch head alone. Nothing here may depend on the target. */
function* sourceSteps(model: ModelState, changedIds: readonly string[] | null, options: MergeProposalCheckOptions): Steps<MergeProposalChecks> {
  if (changedIds === null) {
    const note = "The server couldn't identify the branch changes.";
    return unfinishedProposalChecks(model, note, `Checks didn't run. ${note}`);
  }
  const unique = [...new Set(changedIds)].filter(id => id !== MODEL_SETTINGS_MERGE_ID).sort();
  const present = unique.filter((id) => live(model, id) !== undefined);
  const changed = new Set(present);
  const removed = unique.length - present.length;
  // Hosts are check dependencies, not changed records. Keep the removal
  // count and warning, and include these inputs in the reuse key via options.
  const hosts = removed && options.removedOpeningHostIds
    ? [...new Set(options.removedOpeningHostIds)].filter(id => !changed.has(id) && live(model, id))
    : [];
  const maxClash = Math.max(1, Math.round(options.maxClashIds ?? 5000) || 1);
  const topN = Math.max(1, Math.min(50, Math.round(options.top ?? 10)));

  const top: MergeCheckFinding[] = [];
  const summary = {} as Record<MergeCheckKind, MergeCheckSummary>;
  // Keep only the highest ranked candidates between steps. Counts always
  // include every finding, including those outside the displayed top list.
  const collect = (kind: MergeCheckKind, findings: readonly MergeCheckFinding[], note?: string) => {
    const prev = summary[kind];
    const n = tally(findings);
    summary[kind] = {
      ran: true, error: (prev?.error ?? 0) + n.error, warning: (prev?.warning ?? 0) + n.warning,
      info: (prev?.info ?? 0) + n.info, ...(note ? { note } : {}),
    };
    for (const f of findings) top.push(f);
    top.sort((a, b) => RANK[a.severity] - RANK[b.severity] || CHECK_ORDER[a.check] - CHECK_ORDER[b.check] || a.rule.localeCompare(b.rule));
    if (top.length > topN) top.length = topN;
  };
  const failed = (kind: MergeCheckKind, err: unknown) => {
    const prior = summary[kind] ?? { error: 0, warning: 0, info: 0 };
    summary[kind] = { ...prior, ran: false, note: `Couldn't run: ${why(err)}` };
  };
  try {
    const { findings, note } = yield* clashFindings(model, hosts.length ? [...present, ...hosts] : present, maxClash, options.reuse ?? new ProposalCheckReuse());
    collect("clash", findings, note);
  } catch (err) {
    // not skipped: the report says these checks couldn't run
    failed("clash", err);
  }
  yield;
  try {
    collect("validation", changed.size ? yield* validationFindings(model, changed) : []);
  } catch (err) {
    // not skipped: the report says these checks couldn't run
    failed("validation", err);
  }
  yield;

  const numbers: string[] = [];
  try {
    const ids = present.length ? changedSheets(model, present) : [];
    const limit = options.maxSheets === undefined ? ids.length : Math.max(0, Math.round(options.maxSheets) || 0);
    const selected = ids.slice(0, limit);
    for (const id of selected) {
      yield;
      const read = sheetFindings(model, [id], options.projectName);
      numbers.push(...read.numbers);
      collect("sheet", read.findings);
    }
    collect("sheet", [], numbers.length < ids.length ? `Proofed ${numbers.length} of ${ids.length} changed sheets.` : undefined);
  } catch (err) {
    // not skipped: the report says these checks couldn't run
    failed("sheet", err);
  }

  const totals = proposalTotals(summary);
  let words = wordsFor(totals.counts, summary, present.length, numbers.length, hosts.length);
  if (removed > 0) {
    const note = mergeCheckRemovalWords(removed);
    words = present.length || hosts.length ? `${words} ${note}` : note;
  }
  return {
    version: MERGE_CHECKS_VERSION,
    revision: model.revision,
    checked: present.length,
    removed,
    sheets: numbers,
    ...totals,
    checks: summary,
    top,
    blocking: false,
    words,
  };
}
