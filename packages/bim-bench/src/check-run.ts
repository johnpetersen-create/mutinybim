import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { parseRequestSet, validFolderName } from "./plan";
import { effectiveAttribution } from "./attribution";
import { artifactExpectations, checkArtifacts } from "./artifacts";
import { controlGate, controlKindOf } from "./controls";
import { PASS_K_SCHEMA, nativeEvidence, passK, passKLines, requiredCheckIds, requiredComplete, requiredCoverage, type PassK, type RequiredCoverage } from "./reps";
import { CHECKS_SCHEMA, counts, evaluateRun, noopGateProblems, referenceGateProblems, verdictOf, type CallFact, type CheckItem, type RunChecks } from "./check";
import { readModelSnapshot } from "@permitzip/bim-kernel";
import { gradingSummarySchema, readStored, readTraceEvents, runSummarySchema } from "./stored-run";

/**
 * `check <run-id>`: the drafted checks of each run in a run folder,
 * evaluated by check.ts, written to `checks.json` next to each run's
 * summary. Diagnostic only: it changes no summary and scores nothing.
 */

type Event = Record<string, unknown>;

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

function readModel(file: string) {
  return existsSync(file) ? readModelSnapshot(readFileSync(file, "utf8"), file) : null;
}

export interface CheckRunOptions {
  /** A request set whose lines replace the ones the runs were started with, by id; ids it lacks keep the trace's line. */
  readonly requests: readonly Record<string, unknown>[] | null;
  readonly requestsLabel: string | null;
  /** The replacement set's digest (`sha384:<hex>`), saved in each `checks.json` whose checks came from it. */
  readonly requestsDigest?: string | null;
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
function unchangedModelItems(request: Record<string, unknown>, summary: z.infer<typeof gradingSummarySchema>): CheckItem[] {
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
  return gradeRun(runDir, requestDir, options, "diagnostic")?.result ?? null;
}

function gradeRun(runDir: string, requestDir: string, options: CheckRunOptions, mode: "diagnostic" | "folder") {
  const summaryFile = path.join(requestDir, "summary.json");
  if (!existsSync(summaryFile)) return null;
  const summary = readStored(summaryFile, gradingSummarySchema);
  // Unversioned summaries can be graded without inventing the details needed by the reader.
  const readerReady = summary.schema !== undefined;
  if (mode === "folder" && readerReady) {
    const parsed = runSummarySchema.safeParse(summary);
    if (!parsed.success) throw new Error(`Cannot read ${summaryFile}. Check ${parsed.error.issues[0]?.path.join(".") || "the summary"}.`);
  }
  const trace = path.join(requestDir, "trace.jsonl");
  const events = readTraceEvents(trace);
  const starts = events.filter(e => e.type === "run_start");
  const start = starts[0];
  const fromTrace = start?.request ?? null;
  // A single-run artifact diagnostic may use the summary. A score needs the original
  // request, since an overlay could otherwise replace the run's required checks.
  if (mode === "folder" && (starts.length !== 1 || start !== events[0] || !fromTrace?.id || !fromTrace.model ||
      typeof fromTrace.task !== "string" || !fromTrace.task)) {
    throw new Error(`Cannot grade ${trace}. Restore the original run_start request.`);
  }
  if ((start?.run_id !== undefined && start.run_id !== summary.run_id) ||
      (start?.request_id !== undefined && start.request_id !== summary.request_id) ||
      (start?.rep !== undefined && start.rep !== summary.rep) ||
      (fromTrace?.id !== undefined && fromTrace.id !== summary.request_id)) {
    throw new Error("The run, request or repetition in trace.jsonl does not match summary.json.");
  }
  const fromSet = options.requests?.find((r) => r.id === summary.request_id) ?? null;
  const request: Record<string, unknown> = fromSet ?? fromTrace ?? {};
  const model = request.model ?? summary.request.model;
  if (typeof model !== "string" || !validFolderName(model)) throw new Error("Check the request's model name before grading.");
  const setup = request.setup_script ?? summary.request.setup_script;
  const baseFile = path.join(runDir, "_models", `${setup ? `${model}+setup-${summary.request_id}` : model}.model.json`);
  // Output files and the unchanged model count toward the run only as the run was started: a replacement
  // line may keep `artifacts[0]` while changing what it proves, so it gets a separate recheck instead.
  const original = fromTrace ?? summary.request;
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
    base: readModel(baseFile),
    after: readModel(path.join(requestDir, "model-after.json")),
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
  const result: CheckedRun = {
    schema: CHECKS_SCHEMA,
    run_id: summary.run_id,
    request_id: summary.request_id,
    rep: summary.rep,
    checks_from: fromSet ? (options.requestsLabel ?? "request set") : "trace",
    ...(fromSet && options.requestsDigest ? { checks_from_digest: options.requestsDigest } : {}),
    attribution: effectiveAttribution(summary, events).attribution,
    verdict: ordinaryVerdict !== "fail" && requiredUnread ? "unchecked" : ordinaryVerdict,
    counts: counts(items),
    items,
    required: requiredCoverage(required, items),
    ...(recheck ? { recheck } : {}),
  };
  return { result, request, readerReady };
}

/** Checks every run in a run folder and writes each `checks.json`. */
export function checkRunFolder(runDir: string, options: CheckRunOptions): CheckedRun[] {
  return gradeFolder(runDir, options).results;
}

// Keep the request used to grade each run. Validate all inputs before replacing earlier scores.
function gradeFolder(runDir: string, options: CheckRunOptions) {
  let readerReady = true;
  const pending: { dir: string; result: CheckedRun }[] = [];
  const lines = new Map<string, Record<string, unknown>>();
  for (const entry of readdirSync(runDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isDirectory() || entry.name.startsWith("_")) continue;
    for (const rep of readdirSync(path.join(runDir, entry.name)).sort((a, b) => Number(a) - Number(b))) {
      const dir = path.join(runDir, entry.name, rep);
      const graded = gradeRun(runDir, dir, options, "folder");
      if (!graded) continue;
      if (!graded.readerReady) readerReady = false;
      const { result, request } = graded;
      if (result.request_id !== entry.name || String(result.rep) !== rep) {
        throw new Error(`Cannot grade ${dir}. The request or repetition in summary.json does not match the folder.`);
      }
      pending.push({ dir, result });
      lines.set(result.request_id, request);
    }
  }
  for (const { dir, result } of pending) writeFileSync(path.join(dir, "checks.json"), `${JSON.stringify(result, null, 2)}\n`);
  return { results: pending.map(row => row.result), lines, readerReady };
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

/** One request set a score was checked against: where it is, its digest and its size. */
export interface ScoreSource {
  /** The set's path in the repository, or the label of a set kept outside it. */
  readonly name: string;
  /** `<alg>:<hex>`: the bank's is the manifest's sha256, an overlay's is sha384. Null when the manifest didn't record it: never assumed. */
  readonly digest: string | null;
  readonly count: number | null;
}

/**
 * What a score was checked against: the bank the runs were started with (the
 * manifest's request set) and the overlay given to `check --requests`, whose
 * lines replace the bank's by id. Both digests go in every score, so a score
 * made with a repaired overlay stays apart from one made with the bank alone.
 */
export interface ScoreSources {
  readonly bank: ScoreSource;
  /** Null when no overlay was given: the checks are the bank's lines saved in each trace. */
  readonly overlay: (ScoreSource & { readonly replaced: number }) | null;
}

/** An overlay's digest: sha384 of its exact bytes, line endings included. */
function overlayDigest(bytes: string | Buffer): string {
  return `sha384:${createHash("sha384").update(bytes).digest("hex")}`;
}

const SHA256_HEX = /^[0-9a-f]{64}$/i;
const bankHash = z.string().regex(SHA256_HEX, "isn't a sha256 hash");

/** The part of a run's `manifest.json` that `check` reads. Older manifests lack the hashes and the request set. */
export interface ScoreManifest {
  readonly agent_name: string;
  readonly agent_builtin: boolean;
  readonly request_set_sha256?: string | undefined;
  readonly request_set?: { readonly external?: boolean | undefined; readonly file?: string | null | undefined; readonly label?: string | undefined; readonly sha256?: string | undefined; readonly count?: number | undefined } | undefined;
  readonly planned_reps?: Record<string, number> | undefined;
}

const scoreManifest: z.ZodType<ScoreManifest> = z.looseObject({
  agent_name: z.string(),
  agent_builtin: z.boolean(),
  request_set_sha256: bankHash.optional(),
  request_set: z.looseObject({
    external: z.boolean().optional(),
    file: z.string().nullable().optional(),
    label: z.string().optional(),
    sha256: bankHash.optional(),
    count: z.number().int().nonnegative().optional(),
  }).optional(),
  planned_reps: z.record(z.string(), z.number().int().nonnegative()).optional(),
});

/** The run's stored manifest, checked before `check` replaces any score. Throws naming the field that's wrong. */
export function readScoreManifest(value: unknown): ScoreManifest {
  const parsed = scoreManifest.safeParse(value);
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0];
  const field = issue?.path.length ? issue.path.join(".") : "the manifest";
  const hash = issue?.path.some((p) => p === "sha256" || p === "request_set_sha256") ? " (bank hash)" : "";
  throw new Error(`manifest.json can't be graded: ${field}${hash} ${issue?.message ?? "is malformed"}. Restore the original manifest before grading.`);
}

/** The score's sources from the manifest's request set and the overlay's lines; `replaced` counts the requests of these runs it replaced. */
export function scoreSources(
  bank: ScoreManifest["request_set"],
  overlay: { readonly name: string; readonly digest: string; readonly ids: readonly string[] } | null,
  results: readonly CheckedRun[],
): ScoreSources {
  const ids = new Set(overlay?.ids ?? []);
  return {
    bank: {
      name: bank?.file ?? bank?.label ?? "request set not recorded in the manifest",
      digest: typeof bank?.sha256 === "string" ? `sha256:${bank.sha256.toLowerCase()}` : null,
      count: typeof bank?.count === "number" ? bank.count : null,
    },
    overlay: overlay
      ? { name: overlay.name, digest: overlay.digest, count: overlay.ids.length, replaced: new Set(results.filter((r) => ids.has(r.request_id)).map((r) => r.request_id)).size }
      : null,
  };
}

/** "sha384 0123456789ab": the algorithm and the first 12 hex digits. */
function short(digest: string | null): string {
  if (!digest) return "hash not recorded";
  const [alg, hex] = digest.split(":");
  return `${alg} ${(hex ?? "").slice(0, 12)}`;
}

/** The line `check` prints first: what the score was checked against. */
export function scoreSourcesLine(s: ScoreSources): string {
  const size = (n: number | null) => (n === null ? "" : `, ${n} requests`);
  const bank = `bank ${s.bank.name} (${short(s.bank.digest)}${size(s.bank.count)})`;
  const overlay = s.overlay
    ? `overlay ${s.overlay.name} (${short(s.overlay.digest)}, ${s.overlay.count} requests, ${s.overlay.replaced} of them in these runs)`
    : "no overlay";
  return `Checked against ${bank} and ${overlay}.`;
}

/**
 * `check <run-id>` after its sealed-set guard: checks the stored manifest,
 * checks every run (with the overlay's lines when one is given), writes each
 * `checks.json` and `pass_k.json` with both digests, and returns the lines to
 * print, the sources first.
 */
export function scoreRunFolder(
  dir: string,
  stored: unknown,
  overlay: { readonly text: string | Buffer; readonly name: string } | null,
): { readonly lines: string[]; readonly gateProblems: string[]; readonly sources: ScoreSources; readonly readerReady: boolean } {
  // The runner records the same bank in its resume identity and request set.
  // Reject malformed or inconsistent provenance before replacing any existing checks.
  const manifest = readScoreManifest(stored);
  const recorded = manifest.request_set?.sha256;
  const identity = manifest.request_set_sha256;
  if (recorded && identity && recorded.toLowerCase() !== identity.toLowerCase()) {
    throw new Error("The bank hashes in manifest.json disagree. Restore the original manifest before grading.");
  }
  const bank = { ...manifest.request_set, sha256: recorded ?? identity };
  const set = overlay ? parseRequestSet(overlay.text.toString()) : null;
  const digest = overlay ? overlayDigest(overlay.text) : null;
  const { results, lines, readerReady } = gradeFolder(dir, { requests: set, requestsLabel: overlay?.name ?? null, requestsDigest: digest });
  const sources = scoreSources(bank, overlay && digest ? { name: overlay.name, digest, ids: (set ?? []).map((x) => String(x.id)) } : null, results);
  const report = checkReport(results, { name: manifest.agent_name, builtin: manifest.agent_builtin }, lines, manifest.planned_reps);
  writeFileSync(path.join(dir, "pass_k.json"), `${JSON.stringify({ ...passKOf(results, lines, manifest.planned_reps), sources }, null, 2)}\n`);
  return { lines: [scoreSourcesLine(sources), ...report.lines], gateProblems: report.gateProblems, sources, readerReady };
}
