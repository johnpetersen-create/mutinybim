/**
 * Which runs to do: the request set, the selection (`--only`, `--task`,
 * `--repeat`), and what to do with runs already on disk (skip a finished
 * one, restart an interrupted one from clean). Pure: the caller reads files.
 */

import { artifactExpectations, type ArtifactExpectation } from "./artifacts";
import { requiredCheckIds } from "./reps";

/** One line of the request set. Fields the runner doesn't read are carried as they are. */
export interface BenchRequest {
  readonly id: string;
  readonly task: string;
  readonly discipline: string;
  readonly clarity: string;
  /** An example script's name (packages/bim-script/examples), or "empty" or "showcase". */
  readonly model: string;
  /** A script that seeds the model before the request is given, relative to the request set. */
  readonly setup_script: string | null;
  readonly request: string;
  readonly reference_script?: string | null;
  readonly expected_outcome?: string;
  readonly applies_edit?: boolean;
  readonly notes?: string;
  readonly artifact_expectations?: readonly ArtifactExpectation[];
  readonly require_unchanged_model?: boolean;
  readonly [field: string]: unknown;
}

/** Preserve the original output requirements when the first trace event cannot be read. */
export function summaryRequest(request: BenchRequest) {
  return {
    id: request.id, task: request.task, discipline: String(request.discipline ?? ""), clarity: String(request.clarity ?? ""),
    model: request.model, setup_script: request.setup_script, text: request.request,
    ...(request.artifact_expectations !== undefined ? { artifact_expectations: request.artifact_expectations } : {}),
    ...(request.require_unchanged_model !== undefined ? { require_unchanged_model: request.require_unchanged_model } : {}),
    ...(request.artifact_expectations?.length || request.require_unchanged_model ? { required_checks: requiredCheckIds(request) } : {}),
  } as const;
}

export class RequestSetError extends Error {}

/** A single portable directory name in the run tree. */
export function validFolderName(value: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(value) && !value.endsWith(".") &&
    !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(value);
}

/** Reads a request set (one JSON object per line). Says which line is wrong. */
export function parseRequestSet(text: string): BenchRequest[] {
  const requests: BenchRequest[] = [];
  const seen = new Set<string>();
  text.split(/\r?\n/).forEach((line, i) => {
    if (line.trim() === "") return;
    let row: unknown;
    try {
      row = JSON.parse(line);
    } catch {
      throw new RequestSetError(`Line ${i + 1} of the request set isn't JSON.`);
    }
    if (row === null || typeof row !== "object" || Array.isArray(row)) throw new RequestSetError(`Line ${i + 1} must be a JSON object.`);
    const r = row as Record<string, unknown>;
    for (const field of ["id", "task", "model", "request"]) {
      if (typeof r[field] !== "string" || r[field] === "") throw new RequestSetError(`Line ${i + 1} of the request set has no "${field}".`);
    }
    const id = r.id as string;
    if (!validFolderName(id)) throw new RequestSetError(`Line ${i + 1}: the id "${id}" is not a valid folder name.`);
    if (!validFolderName(r.model as string)) throw new RequestSetError(`Line ${i + 1}: the model name is not a valid folder name.`);
    const key = id.toLowerCase();
    if (seen.has(key)) throw new RequestSetError(`The id ${id} is in the request set twice.`);
    seen.add(key);
    try { artifactExpectations(r.artifact_expectations); }
    catch (error) { throw new RequestSetError(`Line ${i + 1} has invalid artifact expectations: ${error instanceof Error ? error.message : String(error)}`); }
    if (r.require_unchanged_model !== undefined && typeof r.require_unchanged_model !== "boolean") {
      throw new RequestSetError(`Line ${i + 1}: require_unchanged_model must be true or false.`);
    }
    requests.push({ ...r, setup_script: typeof r.setup_script === "string" ? r.setup_script : null } as BenchRequest);
  });
  return requests;
}

export interface Selection {
  readonly only?: readonly string[];
  readonly task?: readonly string[];
}

/** The requests `--only` and `--task` pick, in the set's order. An id or task that isn't in the set is an error. */
export function selectRequests(all: readonly BenchRequest[], selection: Selection): BenchRequest[] {
  const only = selection.only ?? [];
  const task = selection.task ?? [];
  const unknownIds = only.filter((id) => !all.some((r) => r.id === id));
  if (unknownIds.length > 0) throw new RequestSetError(`--only names ${unknownIds.join(", ")}, not in the request set.`);
  const tasks = [...new Set(all.map((r) => r.task))];
  const unknownTasks = task.filter((t) => !tasks.includes(t));
  if (unknownTasks.length > 0) throw new RequestSetError(`--task names ${unknownTasks.join(", ")}. Tasks in the set: ${tasks.join(", ")}.`);
  return all.filter((r) => (only.length === 0 || only.includes(r.id)) && (task.length === 0 || task.includes(r.task)));
}

export interface RunKey {
  readonly requestId: string;
  /** 1 to `--repeat`. */
  readonly rep: number;
}

export function runKeys(requests: readonly BenchRequest[], repeat: number): RunKey[] {
  return requests.flatMap((r) => Array.from({ length: repeat }, (_unused, i) => ({ requestId: r.id, rep: i + 1 })));
}

/**
 * What is on disk for one run: nothing; a finished run (its summary was
 * written, which is the last thing a run does); a finished run that was a
 * harness fault or met the environment's fault (the script runner didn't
 * start); or a folder with no summary (the runner was stopped midway).
 */
export type RunState = "missing" | "finished" | "faulted" | "interrupted";

export function classifyRun(files: readonly string[] | null, summary: { readonly attribution?: unknown } | null): RunState {
  if (files === null) return "missing";
  if (!files.includes("summary.json") || summary === null) return "interrupted";
  return summary.attribution === "harness_fault" || summary.attribution === "environment" ? "faulted" : "finished";
}

export type RunAction = "run" | "skip" | "restart";

/** A finished run is skipped. A missing one runs. An interrupted, harness-faulted or environment-faulted one is archived and run again. */
export function actionFor(state: RunState): RunAction {
  if (state === "finished") return "skip";
  return state === "missing" ? "run" : "restart";
}

export function planRuns(keys: readonly RunKey[], stateOf: (key: RunKey) => RunState): { readonly key: RunKey; readonly state: RunState; readonly action: RunAction }[] {
  return keys.map((key) => {
    const state = stateOf(key);
    return { key, state, action: actionFor(state) };
  });
}

/** What must be the same for new runs to join an existing run folder. */
export interface RunIdentity {
  readonly agent_name: string;
  readonly agent_command: string;
  readonly request_set_sha256: string;
  readonly repo_commit: string;
  readonly time_limit_s: number;
  readonly approve: string;
  readonly prompt_template: string;
}

const IDENTITY_WORDS: Readonly<Record<keyof RunIdentity, string>> = {
  agent_name: "the agent",
  agent_command: "the agent command",
  request_set_sha256: "the request set",
  repo_commit: "the repository commit",
  time_limit_s: "the time limit",
  approve: "the approval mode",
  prompt_template: "the prompt template",
};

/** Why a run folder can't be resumed with these settings, in words; empty when it can. */
export function resumeProblems(saved: RunIdentity, now: RunIdentity): string[] {
  return (Object.keys(IDENTITY_WORDS) as (keyof RunIdentity)[]).filter((k) => saved[k] !== now[k]).map((k) => `${IDENTITY_WORDS[k]} changed (was ${JSON.stringify(saved[k])}, now ${JSON.stringify(now[k])})`);
}

export interface RunOptions {
  readonly agent: string;
  readonly agentCommand: string | null;
  readonly only: readonly string[];
  readonly task: readonly string[];
  readonly repeat: number;
  readonly jobs: number | null;
  readonly timeLimitS: number;
  readonly runId: string | null;
  readonly out: string | null;
  readonly requests: string | null;
  /** What the manifest calls a request set kept outside the repository (only its hash and size are recorded otherwise). */
  readonly requestsLabel: string | null;
  readonly approve: "auto" | "ask";
  readonly promptTemplateFile: string | null;
  /** The folder of the wrong-element control scripts (default: controls/<version> next to the request set). */
  readonly controls?: string | null;
}

export const RUN_USAGE =
  "usage: npm run mutinybench -- [run] --agent <noop|echo|reference|reference-stdio|name> [--agent-command '<shell command with {placeholders}>'] " +
  "[--only <id,id>] [--task <task,task>] [--reps N] [--jobs N] [--time-limit <seconds>] [--run-id <id>] [--out <dir>] [--requests <file.jsonl>] [--requests-label <text>] [--approve auto|ask] [--prompt-template <file>] [--controls <dir>]";

function list(value: string): string[] {
  return value.split(",").map((s) => s.trim()).filter(Boolean);
}

/** The options of `run`. Returns the problem in words when the arguments are wrong. */
export function parseRunArgs(argv: readonly string[]): RunOptions | { readonly error: string } {
  let agent: string | null = null;
  let agentCommand: string | null = null;
  const only: string[] = [];
  const task: string[] = [];
  let repeat = 1;
  let jobs: number | null = null;
  let timeLimitS = 600;
  let runId: string | null = null;
  let out: string | null = null;
  let requests: string | null = null;
  let requestsLabel: string | null = null;
  let approve: RunOptions["approve"] = "auto";
  let promptTemplateFile: string | null = null;
  let controls: string | null = null;
  const whole = (name: string, text: string, min: number): number => {
    const n = Number(text);
    if (!Number.isSafeInteger(n) || n < min) throw new Error(`${name} is a whole number, ${min} or more, not ${text}.`);
    return n;
  };
  try {
    for (let i = 0; i < argv.length; i++) {
      const arg = argv[i] as string;
      const value = (): string => {
        const v = argv[++i];
        if (v === undefined) throw new Error(`${arg} needs a value.`);
        return v;
      };
      if (arg === "--agent") agent = value();
      else if (arg === "--agent-command") agentCommand = value();
      else if (arg === "--only") only.push(...list(value()));
      else if (arg === "--task") task.push(...list(value()));
      else if (arg === "--repeat" || arg === "--reps") repeat = whole(arg, value(), 1);
      else if (arg === "--jobs") jobs = whole("--jobs", value(), 1);
      else if (arg === "--time-limit") timeLimitS = whole("--time-limit", value(), 1);
      else if (arg === "--run-id") {
        runId = value();
        if (!validFolderName(runId)) throw new Error("--run-id must be a valid folder name.");
      } else if (arg === "--out") out = value();
      else if (arg === "--requests") requests = value();
      else if (arg === "--requests-label") requestsLabel = value();
      else if (arg === "--approve") {
        const v = value();
        if (v !== "auto" && v !== "ask") throw new Error(`--approve is auto or ask, not ${v}.`);
        approve = v;
      } else if (arg === "--prompt-template") promptTemplateFile = value();
      else if (arg === "--controls") controls = value();
      else throw new Error(`Unknown option ${arg}.`);
    }
    if (!agent) throw new Error("Name the agent with --agent.");
    if (!validFolderName(agent)) throw new Error("--agent is a short name (letters, digits, dot, dash or underscore); give the command line with --agent-command.");
  } catch (err) {
    return { error: `${err instanceof Error ? err.message : String(err)} ${RUN_USAGE}` };
  }
  return { agent: agent as string, agentCommand, only, task, repeat, jobs, timeLimitS, runId, out, requests, requestsLabel, approve, promptTemplateFile, controls };
}
