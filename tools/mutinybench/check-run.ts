import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { effectiveAttribution } from "./attribution";
import { artifactExpectations, checkArtifacts } from "./artifacts";
import { controlGate, controlKindOf } from "./controls";
import { PASS_K_SCHEMA, nativeEvidence, passK, passKLines, requiredCheckIds, requiredComplete, requiredCoverage, type PassK, type RequiredCoverage } from "./reps";
import { CHECKS_SCHEMA, counts, evaluateRun, noopGateProblems, referenceGateProblems, verdictOf, type CallFact, type CheckItem, type RunChecks } from "./check";
import type { RunSummary } from "./run-one";

/**
 * `check <run-id>`: the drafted checks of each run in a run folder,
 * evaluated by check.ts, written to `checks.json` next to each run's
 * summary. Diagnostic only: it changes no summary and scores nothing.
 */

type Event = Record<string, unknown>;

function readEvents(file: string): Event[] {
  if (!existsSync(file)) return [];
  const out: Event[] = [];
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line) as Event);
    } catch {
      // A torn last line in an interrupted trace.
    }
  }
  return out;
}

/** Every tool call with its arguments and its answer, in order. */
export function callFacts(events: readonly Event[]): CallFact[] {
  const starts = new Map<string, number>();
  const calls: CallFact[] = [];
  events.forEach((event, order) => {
    const id = String(event.call_id);
    if (event.type === "tool_call_start") {
      starts.set(id, calls.length);
      calls.push({ seq: Number(event.seq), name: String(event.name), arguments: event.arguments ?? {}, status: null, result: null, start_order: order });
    } else if (event.type === "tool_call_end") {
      const index = starts.get(id);
      const start = index === undefined ? undefined : calls[index];
      if (start && index !== undefined) {
        starts.delete(id);
        calls[index] = { ...start, status: typeof event.status === "string" ? event.status : null, result: event.result ?? null, is_error: event.is_error === true, end_order: order };
      }
    }
  });
  return calls;
}

function readJson(file: string): unknown {
  return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null;
}

export interface CheckRunOptions {
  /** A request set whose lines replace the ones the runs were started with, by id; ids it lacks keep the trace's line. */
  readonly requests: readonly Record<string, unknown>[] | null;
  readonly requestsLabel: string | null;
}

/**
 * Output-file and unchanged-model checks read with a replacement request set's lines. Kept apart from `items`:
 * their ids start with `recheck:`, so they never answer a check the run's original request required.
 */
export interface Recheck {
  readonly from: string;
  readonly verdict: RunChecks["verdict"];
  readonly counts: RunChecks["counts"];
  readonly items: readonly CheckItem[];
}

/** A run's checks with how they cover the checks its request required when it started. */
export type CheckedRun = RunChecks & { readonly required?: RequiredCoverage; readonly recheck?: Recheck };

/** `model.unchanged` when the request asks for it: the same saved revision and full model fingerprint. */
function unchangedModelItems(request: Record<string, unknown>, summary: RunSummary): CheckItem[] {
  if (request.require_unchanged_model !== true) return [];
  const diff = summary.model.diff;
  const item = { id: "model.unchanged", on: "model_diff", group: "nothing_else_changed", text: "The complete saved model and revision are unchanged." } as const;
  const evidence = diff && summary.model.before_fp && summary.model.after_fp;
  const changed = evidence && (diff.any_change || diff.revision[0] !== diff.revision[1] || summary.model.before_fp !== summary.model.after_fp);
  return [{
    ...item,
    status: !evidence ? "unchecked" : changed ? "fail" : "pass",
    reason: !evidence ? "The before and after models were not both captured." : changed ? "The model or its saved revision changed." : "The saved revision and the full model fingerprint match.",
  }];
}

/**
 * The ids a run must answer: the ones saved in its trace when it started, else (a trace from before they
 * were saved) the ones its trace's own request line declares. Never the replacement set's: a set that
 * drops a check can't make a run complete.
 */
function requiredOf(start: Record<string, unknown> | undefined, fromTrace: Record<string, unknown> | null, request: Record<string, unknown>): string[] {
  const saved = start?.required_checks;
  if (Array.isArray(saved) && saved.every((id) => typeof id === "string")) {
    return fromTrace ? Array.from(new Set(saved.concat(nativeEvidence(fromTrace)))) : saved;
  }
  return requiredCheckIds(fromTrace ?? request);
}

/** Keep the run verdict and built-in reference gate aligned on missing file evidence. */
function unreadOutputEvidence(items: readonly CheckItem[]): CheckItem[] {
  const hasFiles = items.some((item) => item.on === "output_artifact");
  return items.filter((item) => item.status === "unchecked" && (item.on === "output_artifact" ||
    item.id === "model.unchanged" || (hasFiles && item.group === "nothing_else_changed")));
}

/** Checks one run folder. Pure apart from reading the run's files. */
export function checkRun(runDir: string, requestDir: string, options: CheckRunOptions): CheckedRun | null {
  const summaryFile = path.join(requestDir, "summary.json");
  if (!existsSync(summaryFile)) return null;
  const summary = JSON.parse(readFileSync(summaryFile, "utf8")) as RunSummary;
  const events = readEvents(path.join(requestDir, "trace.jsonl"));
  const start = events.find((e) => e.type === "run_start");
  const fromTrace = (start?.request ?? null) as Record<string, unknown> | null;
  const fromSet = options.requests?.find((r) => r.id === summary.request_id) ?? null;
  const request = fromSet ?? fromTrace ?? {};
  const model = String(request.model ?? summary.request.model);
  const setup = request.setup_script ?? summary.request.setup_script;
  const baseFile = path.join(runDir, "_models", `${setup ? `${model}+setup-${summary.request_id}` : model}.model.json`);
  // Output files and the unchanged model count toward the run only as the run was started: a replacement
  // line may keep `artifacts[0]` while changing what it proves, so it gets a separate recheck instead.
  const original = (fromTrace ?? summary.request ?? {}) as Record<string, unknown>;
  const expected = artifactExpectations(original.artifact_expectations);
  const artifactItems = checkArtifacts(requestDir, expected, summary.artifacts);
  // Older summaries can identify a capture without telling us which proof it had to meet.
  // Never infer that proof from a replacement request.
  if (!fromTrace && !expected.length && summary.artifacts?.length) {
    summary.artifacts.forEach((_, i) => artifactItems.push({
      id: `artifacts[${i}]`, group: "positive", on: "output_artifact", text: "Original file requirement",
      status: "unchecked", reason: "Restore the original run_start event to verify the captured file.",
    }));
  }
  const modelItems = evaluateRun({
    request,
    base: readJson(baseFile) as never,
    after: readJson(path.join(requestDir, "model-after.json")) as never,
    diff: summary.model.diff,
    calls: callFacts(events),
    reply: summary.reply.text,
  });
  modelItems.push(...unchangedModelItems(original, summary));
  const items = [...modelItems, ...artifactItems];
  let recheck: Recheck | undefined;
  if (fromSet && (fromSet.artifact_expectations !== undefined || fromSet.require_unchanged_model === true)) {
    const rechecked = [...unchangedModelItems(fromSet, summary), ...checkArtifacts(requestDir, artifactExpectations(fromSet.artifact_expectations), summary.artifacts)]
      .map((item) => ({ ...item, id: `recheck:${item.id}` }));
    recheck = { from: options.requestsLabel ?? "request set", verdict: verdictOf(rechecked), counts: counts(rechecked), items: rechecked };
  }
  const summaryHasOutput = artifactItems.length > 0 || original.require_unchanged_model === true;
  const required = !fromTrace && summaryHasOutput
    ? [...new Set([...requiredOf(start ?? original, original, request), ...artifactItems.map((item) => item.id)])]
    : requiredOf(start, fromTrace, request);
  const ordinaryVerdict = verdictOf(items);
  const requiredUnread = unreadOutputEvidence(items).length > 0;
  return {
    schema: CHECKS_SCHEMA,
    run_id: summary.run_id,
    request_id: summary.request_id,
    rep: summary.rep,
    checks_from: fromSet ? (options.requestsLabel ?? "request set") : "trace",
    attribution: effectiveAttribution(summary, events).attribution,
    verdict: ordinaryVerdict !== "fail" && requiredUnread ? "unchecked" : ordinaryVerdict,
    counts: counts(items),
    items,
    required: requiredCoverage(required, items),
    ...(recheck ? { recheck } : {}),
  };
}

/** Checks every run in a run folder and writes each `checks.json`. */
export function checkRunFolder(runDir: string, options: CheckRunOptions): CheckedRun[] {
  const results: CheckedRun[] = [];
  for (const entry of readdirSync(runDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isDirectory() || entry.name.startsWith("_")) continue;
    for (const rep of readdirSync(path.join(runDir, entry.name)).sort((a, b) => Number(a) - Number(b))) {
      const dir = path.join(runDir, entry.name, rep);
      const result = checkRun(runDir, dir, options);
      if (!result) continue;
      writeFileSync(path.join(dir, "checks.json"), `${JSON.stringify(result, null, 2)}\n`);
      results.push(result);
    }
  }
  return results;
}

/** Passes out of k per request and per family (the request's task). */
export function passKOf(results: readonly CheckedRun[], requests: ReadonlyMap<string, Record<string, unknown>>, planned?: Readonly<Record<string, number>>): PassK {
  return passK(results, (id) => String(requests.get(id)?.task ?? "unknown"), planned);
}

export { PASS_K_SCHEMA };

/** The lines `check` prints: one per run, then the totals and, for a built-in agent, its gate. */
export function checkReport(results: readonly CheckedRun[], agent: { readonly name: string; readonly builtin: boolean }, requests: ReadonlyMap<string, Record<string, unknown>>, planned?: Readonly<Record<string, number>>): { readonly lines: string[]; readonly gateProblems: string[] } {
  const lines = results.map((r) => {
    const reasons = r.items.filter((i) => i.status === "fail").map((i) => `${i.id}: ${i.reason}`);
    const open = r.required && !requiredComplete(r) ? [...r.required.unchecked.map((id) => `${id} unchecked`), ...r.required.missing.map((id) => `${id} missing`)] : [];
    const incomplete = open.length ? `\tincomplete, a required check was not checked: ${open.join(", ").slice(0, 300)}` : "";
    return `${r.request_id}/${r.rep}\t${r.verdict.toUpperCase()}\t${r.counts.pass} pass, ${r.counts.fail} fail, ${r.counts.unchecked} unchecked${r.attribution !== "agent" ? `\t[${r.attribution}]` : ""}${incomplete}${reasons.length ? `\t${reasons.join(" | ").slice(0, 400)}` : ""}`;
  });
  const by = (v: string) => results.filter((r) => r.verdict === v).length;
  const items = results.flatMap((r) => r.items);
  lines.push(...passKLines(passKOf(results, requests, planned)));
  lines.push(`${results.length} runs: ${by("pass")} pass, ${by("fail")} fail, ${by("unchecked")} with nothing checkable. ${items.length} checks: ${items.filter((i) => i.status === "pass").length} pass, ${items.filter((i) => i.status === "fail").length} fail, ${items.filter((i) => i.status === "unchecked").length} unchecked. Diagnostic only: no score.`);
  let gateProblems: string[] = [];
  if (agent.builtin && agent.name.startsWith("reference")) {
    gateProblems = referenceGateProblems(results);
    for (const run of results) {
      for (const id of run.required?.missing ?? []) {
        if (id.startsWith("v34.") || id === "check_profile") gateProblems.push(`${run.request_id}/${run.rep} missing native evidence for ${id}`);
      }
      for (const item of unreadOutputEvidence(run.items)) {
        gateProblems.push(`${run.request_id}/${run.rep} ${item.id}: ${item.reason}`);
      }
    }
  }
  else if (agent.builtin && agent.name === "noop") gateProblems = noopGateProblems(results, requests);
  const control = agent.builtin ? controlKindOf(agent.name) : null;
  if (control) {
    const judged = results.filter((r) => r.attribution === "agent" && r.verdict !== "unchecked");
    gateProblems = controlGate(control, judged).passes.map((p) => `${p.request_id}/${p.rep}: the ${control} control passed (${p.passed.join(", ")}), and it must fail`);
    const expected = planned ? Object.values(planned).reduce((a, b) => a + b, 0) : results.length;
    if (judged.length < expected || judged.length === 0) gateProblems.push(`${expected - judged.length} controls not verified. A missing, faulted or unchecked control does not prove rejection.`);
    lines.push(...gateProblems.map((p) => `GATE ${p}`));
    lines.push(`Gate for the ${agent.name} control (every request it targets must fail): ${gateProblems.length === 0 ? "holds" : `${gateProblems.length} problems`}.`);
  }
  if (agent.builtin && (agent.name.startsWith("reference") || agent.name === "noop")) {
    lines.push(...gateProblems.map((p) => `GATE ${p}`));
    lines.push(`Gate for the ${agent.name} agent (${agent.name === "noop" ? "every request whose do_nothing_passes is false must fail" : "every check that could be read must pass; checks on the reply's wording don't apply, its reply is the script's raw report"}): ${gateProblems.length === 0 ? "holds" : `${gateProblems.length} problems`}.`);
  }
  return { lines, gateProblems };
}
