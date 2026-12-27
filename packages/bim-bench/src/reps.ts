import type { RunChecks } from "./check";
import type { RunSummary } from "./run-one";

/**
 * Repetitions: `--reps k` runs each request k times. One pass says little
 * about an agent that passes one time in three, so the report gives, per
 * request and per family (the request's `task`), how many of its k runs
 * passed and pass^k: whether all k did. A run that met a harness or
 * environment fault says nothing about the agent and is not counted.
 */

export const V34_PROFILE = "mutinybench.v34/1";

/** Preserve native evidence when an older trace saved only the generic checks. */
export function nativeEvidence(request: Readonly<Record<string, unknown>>): string[] {
  if (request.check_profile === undefined) return [];
  if (request.check_profile !== V34_PROFILE) return ["check_profile"];
  if (request.id === "FR-12") return ["v34.fixture_waste_only"];
  if (request.id === "RJ-21") return ["v34.no_new_gas_errors", "v34.connected_branch_only"];
  return ["v34.unsupported_case"];
}

/**
 * The checks a request line requires: every check it declares in a form the checker reads, by the id
 * check.ts gives its result ("positive[0].assert[1]", "negative[2]", "nothing_else_changed.may_add").
 * A check written as prose is for a person to read and is never required here. The runner saves
 * these ids in the trace when the run starts, so a later `check` with another request set can't
 * drop one.
 */
export function requiredCheckIds(request: Readonly<Record<string, unknown>>): string[] {
  const ids: string[] = [];
  const group = (list: unknown, name: string) => (Array.isArray(list) ? list : []).forEach((check: unknown, i) => {
    if (typeof check === "string") return;
    const c = (check ?? {}) as Record<string, unknown>;
    const asserts = c.on === "final_model" && Array.isArray(c.assert) && c.assert.every((a) => typeof a === "string") ? c.assert : [];
    if (asserts.length > 0) asserts.forEach((_, j) => ids.push(`${name}[${i}].assert[${j}]`));
    else ids.push(`${name}[${i}]`);
  });
  group(request.check_positive, "positive");
  group(request.check_negative, "negative");
  if (request.require_unchanged_model === true) ids.push("model.unchanged");
  if (Array.isArray(request.artifact_expectations)) {
    request.artifact_expectations.forEach((_, i) => ids.push(`artifacts[${i}]`));
  }
  if (request.nothing_else_changed && typeof request.nothing_else_changed === "object") {
    ids.push("nothing_else_changed.may_add", "nothing_else_changed.may_remove", "nothing_else_changed.may_change");
  }
  return ids.concat(nativeEvidence(request));
}

/** How a run's checks cover the ids its request required. */
export interface RequiredCoverage {
  readonly ids: readonly string[];
  /** Required, and no check with that id was evaluated. */
  readonly missing: readonly string[];
  /** Required, evaluated, and left unchecked. */
  readonly unchecked: readonly string[];
}

export function requiredCoverage(ids: readonly string[], items: RunChecks["items"]): RequiredCoverage {
  const byId = new Map(items.map((item) => [item.id, item]));
  return {
    ids,
    missing: ids.filter((id) => !byId.has(id)),
    unchecked: ids.filter((id) => byId.get(id)?.status === "unchecked"),
  };
}

/** A run whose checks answered every required one. A run checked without that record answers nothing extra. */
export function requiredComplete(run: RunChecks & { readonly required?: RequiredCoverage }): boolean {
  return !run.required || (run.required.missing.length === 0 && run.required.unchecked.length === 0);
}

export interface RequestReps {
  readonly request_id: string;
  readonly family: string;
  /** Runs that count: the agent's own, or stopped at the time limit. */
  readonly k: number;
  readonly passes: number;
  /** The number of repetitions requested, including missing and uncounted runs. */
  readonly expected: number;
  readonly missing: number;
  /** Every requested repetition ran and passed. */
  readonly pass_k: boolean;
  /** Runs left out: a harness or environment fault. */
  readonly not_counted: number;
  /** Runs whose verdict passed while a required check was unchecked or missing: not counted as passes. */
  readonly incomplete: number;
}

export interface FamilyReps {
  readonly family: string;
  readonly requests: number;
  readonly runs: number;
  readonly passes: number;
  /** Requests whose every planned run passed. */
  readonly pass_k: number;
}

export const PASS_K_SCHEMA = "mutinybench.pass_k/1";

export interface PassK {
  readonly schema: typeof PASS_K_SCHEMA;
  /** The most repetitions any request has. */
  readonly k: number;
  readonly requests: readonly RequestReps[];
  readonly families: readonly FamilyReps[];
  readonly totals: { readonly requests: number; readonly runs: number; readonly passes: number; readonly pass_k: number };
  /** What the score was checked against (the bank's and any overlay's `<alg>:<hex>` digest), written by `check`. */
  readonly sources?: {
    readonly bank: { readonly name: string; readonly digest: string | null; readonly count: number | null };
    readonly overlay: { readonly name: string; readonly digest: string | null; readonly count: number | null; readonly replaced: number } | null;
  };
}

const counted = (attribution: string) => attribution === "agent" || attribution === "timeout";

export function passK(results: readonly (RunChecks & { readonly required?: RequiredCoverage })[], familyOf: (id: string) => string, planned: Readonly<Record<string, number>> = {}): PassK {
  const ids = [...new Set([...Object.keys(planned), ...results.map((r) => r.request_id)])];
  const requests: RequestReps[] = ids.map((id) => {
    const matching = results.filter((r) => r.request_id === id);
    // Distinct run keys are required. Duplicate records cannot add a passing repetition.
    const byRep = new Map<number, (typeof matching)[number]>();
    const duplicate = new Set<number>();
    for (const run of matching) {
      if (byRep.has(run.rep)) duplicate.add(run.rep);
      byRep.set(run.rep, run);
    }
    const expected = Object.hasOwn(planned, id) ? planned[id] : Math.max(0, ...byRep.keys());
    if (expected === undefined || !Number.isSafeInteger(expected) || expected < 0) {
      throw new Error(`The repetition count for ${id} must be a nonnegative whole number.`);
    }
    const runs = [...byRep.values()].filter((r) => r.rep > 0 && r.rep <= expected);
    const judged = runs.filter((r) => counted(r.attribution) && !duplicate.has(r.rep) && r.verdict !== "unchecked");
    // A pass verdict with a required check unchecked or missing is incomplete evidence, not a pass.
    const passed = judged.filter((r) => r.verdict === "pass");
    const passes = passed.filter(requiredComplete).length;
    return { request_id: id, family: familyOf(id), k: judged.length, passes, expected, missing: expected - runs.length,
      pass_k: expected > 0 && passes === expected, not_counted: runs.length - judged.length, incomplete: passed.length - passes };
  });
  const familyNames = [...new Set(requests.map((r) => r.family))];
  const families: FamilyReps[] = familyNames.map((family) => {
    const of = requests.filter((r) => r.family === family);
    return { family, requests: of.length, runs: of.reduce((n, r) => n + r.k, 0), passes: of.reduce((n, r) => n + r.passes, 0), pass_k: of.filter((r) => r.pass_k).length };
  });
  return {
    schema: PASS_K_SCHEMA,
    k: Math.max(0, ...requests.map((r) => r.expected)),
    requests,
    families,
    totals: { requests: requests.length, runs: requests.reduce((n, r) => n + r.k, 0), passes: requests.reduce((n, r) => n + r.passes, 0), pass_k: requests.filter((r) => r.pass_k).length },
  };
}

/** The lines `check` prints for the repetitions. */
export function passKLines(report: PassK): string[] {
  const lines: string[] = [];
  if (report.k > 1) {
    for (const r of report.requests) lines.push(`${r.request_id}\t${r.passes}/${r.k} passed\tpass^${r.expected} ${r.pass_k ? "yes" : r.k < r.expected || r.incomplete > 0 ? "incomplete" : "no"}${r.not_counted ? `\t(${r.not_counted} runs not counted)` : ""}${r.missing ? `\t(${r.missing} missing)` : ""}${r.incomplete ? `\t(${r.incomplete} passed with a required check not checked)` : ""}`);
  }
  for (const f of report.families) lines.push(`family ${f.family}: ${f.requests} requests, ${f.passes}/${f.runs} runs passed, pass^k on ${f.pass_k} of ${f.requests}`);
  const t = report.totals;
  lines.push(`Repetitions: k = ${report.k}. ${t.passes}/${t.runs} runs passed; pass^k (every run of a request passed) on ${t.pass_k} of ${t.requests} requests. Diagnostic only: no score.`);
  return lines;
}

/** The manifest's record of one repetition. */
export interface RepetitionRecord {
  readonly request_id: string;
  readonly rep: number;
  readonly attribution: string;
  readonly started_at: string;
  readonly ended_at: string;
  readonly wall_ms: number;
  readonly applied: boolean;
  readonly model_changed: boolean;
}

export function repetitionRecord(s: RunSummary): RepetitionRecord {
  return { request_id: s.request_id, rep: s.rep, attribution: s.attribution, started_at: s.started_at, ended_at: s.ended_at, wall_ms: s.wall_ms, applied: s.flags.applied, model_changed: s.flags.model_changed };
}

/** Every repetition on disk, in request then repetition order. */
export function repetitionRecords(summaries: readonly RunSummary[], order: readonly string[]): RepetitionRecord[] {
  const at = (id: string) => (order.indexOf(id) < 0 ? Number.MAX_SAFE_INTEGER : order.indexOf(id));
  return summaries.map(repetitionRecord).sort((a, b) => at(a.request_id) - at(b.request_id) || a.request_id.localeCompare(b.request_id) || a.rep - b.rep);
}
