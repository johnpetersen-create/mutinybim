import { readModelSnapshot } from "@permitzip/bim-kernel";
import { z } from "zod";
import { readStored, runSummarySchema } from "./stored-run";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { DEFAULT_PROMPT_TEMPLATE } from "./command";
import { CONTROL_KINDS, controlAgent, controlKindOf, controlTarget, defaultControlsDir } from "./controls";
import { classifyRun, parseRequestSet, planRuns, resumeProblems, runKeys, selectRequests, validFolderName, type BenchRequest, type RunIdentity, type RunKey, type RunOptions } from "./plan";
import { checkChangeRules } from "./change-preflight";
import { writeReader } from "./reader";
import { runFolder, runOne, type RunSummary } from "./run-one";
import { repetitionRecords, type RepetitionRecord } from "./reps";
import { physicalPath, requestSetRecord, sealedRunProblem, type RequestSetRecord } from "./sealed";
import { buildModel, servedTools } from "./session";

/**
 * `run`: plans the runs, builds each model once, runs up to `--jobs` at a
 * time, and writes the run folder:
 *
 *   <out>/<run-id>/manifest.json            what was run, with which versions
 *   <out>/<run-id>/_models/<model>.json     each request's starting model
 *   <out>/<run-id>/<request-id>/<rep>/...   one folder per run (run-one.ts)
 *   <out>/<run-id>/index.json, reader.html  written at the end (reader.ts)
 */

/** The bim-bench package folder: requests/ and fixtures/ sit beside src/. */
export const PACKAGE_DIR = path.resolve(__dirname, "..");
export const REPO_ROOT = path.resolve(PACKAGE_DIR, "../..");
export const BENCH_DIR = __dirname;
export const DEFAULT_OUT = path.join(REPO_ROOT, ".mutinybench", "runs");
export const DEFAULT_REQUESTS = path.join(PACKAGE_DIR, "requests", "requests.v3.jsonl");
/** Where MutinyBench lived before it became the bim-bench package. */
export const LEGACY_BENCH_DIR = path.join(REPO_ROOT, "tools", "mutinybench");

/**
 * Resolves a file the person named. A path under the old tools/mutinybench
 * folder that no longer exists there (a request set, a controls folder, a
 * manifest's request file) resolves to the same file in this package, so old
 * commands and old run folders keep working. Any other path is only resolved.
 */
export function benchPath(file: string): string {
  const abs = path.resolve(file);
  if (existsSync(abs)) return abs;
  const rel = path.relative(LEGACY_BENCH_DIR, abs);
  if (rel === "" || rel.startsWith("..") || path.isAbsolute(rel)) return abs;
  const moved = path.join(PACKAGE_DIR, rel);
  return existsSync(moved) ? moved : abs;
}
export const MANIFEST_SCHEMA = "mutinybench.manifest/1";
export const BUILTIN_AGENTS: readonly string[] = ["noop", "echo", "reference", "reference-stdio", ...CONTROL_KINDS.map(controlAgent)];
export const DEFAULT_JOBS = 2;

function quoted(text: string): string {
  return `"${text}"`;
}

/** `node --import tsx <file>`, with absolute paths so it works from any folder. */
function nodeTsx(file: string): { readonly command: string; readonly args: string[] } {
  return { command: process.execPath, args: ["--import", pathToFileURL(require.resolve("tsx")).href, file] };
}

function commandLine(parts: { readonly command: string; readonly args: readonly string[] }): string {
  return [parts.command, ...parts.args].map(quoted).join(" ");
}

export function builtinCommand(name: string): string {
  const base = nodeTsx(path.join(BENCH_DIR, "agents", "builtin.ts"));
  return commandLine({ command: base.command, args: [...base.args, name] });
}

export function stdioCommand(url: string): { readonly command: string; readonly args: readonly string[]; readonly line: string } {
  const base = nodeTsx(path.join(BENCH_DIR, "agents", "stdio-bridge.ts"));
  const parts = { command: base.command, args: [...base.args, url] };
  return { ...parts, line: commandLine(parts) };
}

function git(args: string[]): string {
  try {
    return execFileSync("git", args, { cwd: REPO_ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return "";
  }
}

const versionInfo = z.looseObject({ version: z.string().optional() });

function packageVersion(dir: string): string {
  try {
    return readStored(path.join(REPO_ROOT, dir, "package.json"), versionInfo).version ?? "";
  } catch {
    return "";
  }
}

export function versions(): Record<string, unknown> {
  return {
    repo_commit: git(["rev-parse", "HEAD"]),
    // Files changed outside the bench's own folder: the kernel and kit under test differ from the commit.
    repo_dirty: git(["status", "--porcelain", "--", "packages", "services", "apps"]) !== "",
    packages: {
      "@permitzip/bim-kernel": packageVersion("packages/bim-kernel"),
      "@permitzip/bim-script": packageVersion("packages/bim-script"),
      "@permitzip/bim-mcp": packageVersion("packages/bim-mcp"),
      "@permitzip/bim-first-party": packageVersion("packages/bim-first-party"),
      "@modelcontextprotocol/sdk": packageVersion("node_modules/@modelcontextprotocol/sdk"),
    },
    node: process.version,
    platform: `${process.platform} ${os.release()} ${process.arch}`,
  };
}

interface Manifest extends RunIdentity {
  readonly schema: typeof MANIFEST_SCHEMA;
  readonly run_id: string;
  readonly created_at: string;
  readonly updated_at: string;
  readonly agent_builtin: boolean;
  /** An external set (kept outside the repository) is recorded by its hash, size and label only. */
  readonly request_set: RequestSetRecord;
  readonly versions: Record<string, unknown>;
  readonly tools_served: readonly { readonly name: string; readonly description_sha256: string }[];
  readonly server_instructions: string;
  readonly repeat: number;
  readonly selected: readonly string[];
  /** Requests left out because this agent can't do them (the reference agent needs a reference script). */
  readonly not_applicable: readonly string[];
  /** One record per repetition on disk, kept up to date as runs finish. */
  readonly runs: readonly RepetitionRecord[];
  readonly planned_reps: Record<string, number>;
}

// Resume reads the identity and plan, including older runs from before per-request counts.
const requestId = z.string().refine(validFolderName);
const repeatCount = z.number().int().nonnegative();
const resumeManifest = z.looseObject({
  schema: z.literal(MANIFEST_SCHEMA), run_id: requestId, created_at: z.string().min(1),
  agent_name: z.string(), agent_command: z.string(), request_set_sha256: z.string(),
  repo_commit: z.string(), time_limit_s: z.number().int().positive(), approve: z.enum(["ask", "auto"]), prompt_template: z.string(),
  request_set: z.looseObject({
    sha256: z.string().optional(), external: z.boolean().optional(), count: repeatCount.optional(),
  }).optional(),
  repeat: repeatCount.optional(), selected: requestId.array().optional(), not_applicable: requestId.array().optional(),
  planned_reps: z.record(requestId, repeatCount).optional(),
});

function sha256(text: string | Buffer): string {
  return createHash("sha256").update(text).digest("hex");
}

function stamp(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

/**
 * All known linked checkouts, plus the active checkout if Git cannot list them.
 */
export function checkoutRoots(): string[] {
  const worktrees = git(["worktree", "list", "--porcelain", "-z"])
    .split("\0").filter((line) => line.startsWith("worktree ")).map((line) => line.slice("worktree ".length));
  const roots = [REPO_ROOT, ...worktrees.filter((r) => existsSync(path.join(r, ".git")))];
  const common = git(["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  if (common && path.basename(common) === ".git") roots.push(path.dirname(common));
  return [...new Set(roots.map(physicalPath))];
}

export function readSummaries(runDir: string): RunSummary[] {
  const summaries: RunSummary[] = [];
  for (const entry of readdirSync(runDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isDirectory() || entry.name.startsWith("_")) continue;
    const requestDir = path.join(runDir, entry.name);
    for (const rep of readdirSync(requestDir).sort((a, b) => Number(a) - Number(b))) {
      const file = path.join(requestDir, rep, "summary.json");
      if (!existsSync(file)) continue;
      const summary = readStored(file, runSummarySchema);
      if (summary.request_id !== entry.name || String(summary.rep) !== rep) {
        throw new Error(`Cannot read ${file}. Its request or repetition does not match the folder.`);
      }
      summaries.push(summary);
    }
  }
  return summaries;
}

function flagWords(s: RunSummary): string {
  const f = s.flags;
  return [
    s.attribution === "harness_fault"
      ? `HARNESS FAULT (${s.harness_fault?.stage}): ${s.harness_fault?.message.slice(0, 160)}`
      : s.attribution === "environment"
        ? s.environment?.source === "agent_service"
          ? `ENVIRONMENT: ${s.environment.message.slice(0, 160)}`
          : `ENVIRONMENT: the script runner didn't start (${s.environment?.tool} #${s.environment?.seq})`
        : s.attribution === "timeout"
          ? "timeout"
          : `exit ${s.agent_exit?.code}`,
    `${s.mcp.tool_calls} tool calls`,
    f.applied ? "applied" : "nothing applied",
    f.model_changed ? "model changed" : "model unchanged",
    f.replied ? "replied" : "no reply",
  ].join(", ");
}

/** Gate selection and execution must find the same controls, including paths from before the move. */
export function controlScriptLookup(requestsFile: string, controls: RunOptions["controls"]) {
  const controlsDir = controls ? benchPath(controls) : defaultControlsDir(requestsFile);
  return (id: string) => {
    const file = path.join(controlsDir, `${id}.ts`);
    return existsSync(file) ? file : null;
  };
}

export async function runCommand(options: RunOptions, log: (line: string) => void = (line) => process.stdout.write(`${line}\n`)): Promise<number> {
  const requestsFile = physicalPath(options.requests ? benchPath(options.requests) : DEFAULT_REQUESTS);
  const requestsBytes = readFileSync(requestsFile);
  const requestsText = requestsBytes.toString("utf8");
  const all = parseRequestSet(requestsText);
  if (!checkChangeRules(requestsText, all, log)) return 2;
  const requestsDir = path.dirname(requestsFile);

  const builtin = options.agentCommand === null && BUILTIN_AGENTS.includes(options.agent);
  if (options.agentCommand === null && !builtin) {
    log(`"${options.agent}" isn't a built-in agent (${BUILTIN_AGENTS.join(", ")}). Give its command line with --agent-command.`);
    return 2;
  }
  const commandTemplate = options.agentCommand ?? builtinCommand(options.agent);
  const promptTemplate = options.promptTemplateFile ? readFileSync(path.resolve(options.promptTemplateFile), "utf8") : DEFAULT_PROMPT_TEMPLATE;
  const usesReference = builtin && options.agent.startsWith("reference");
  const control = builtin ? controlKindOf(options.agent) : null;
  const controlScript = controlScriptLookup(requestsFile, options.controls);
  // The script a built-in agent replays for a request, and whether it stops at the preview.
  const scriptOf = (r: BenchRequest): { file: string; previewOnly: boolean } | null => {
    if (usesReference) return r.reference_script ? { file: path.join(requestsDir, r.reference_script), previewOnly: r.reference_preview_only === true } : null;
    return control ? (controlTarget(control, r, requestsDir, controlScript)?.script ?? null) : null;
  };

  const selected = selectRequests(all, { only: options.only, task: options.task });
  const notApplicable = usesReference
    ? selected.filter((r) => !r.reference_script).map((r) => r.id)
    : control
      ? selected.filter((r) => controlTarget(control, r, requestsDir, controlScript) === null).map((r) => r.id)
      : [];
  const requests = selected.filter((r) => !notApplicable.includes(r.id));
  if (requests.length === 0) {
    log("No request to run with this selection.");
    return 2;
  }

  const runId = options.runId ?? `${options.agent}-${stamp(new Date())}`;
  const outDir = path.resolve(options.out ?? DEFAULT_OUT);
  const runDir = physicalPath(path.join(outDir, runId));
  const requestSet = requestSetRecord({ file: requestsFile, repoRoot: physicalPath(REPO_ROOT), sha256: sha256(requestsBytes), count: all.length, label: options.requestsLabel });
  const sealed = requestSet.external ? sealedRunProblem({ external: true, folder: runDir, roots: checkoutRoots(), what: "this run" }) : null;
  if (sealed) {
    log(sealed);
    return 2;
  }
  const modelsDir = path.join(runDir, "_models");

  const v = versions();
  const identity: RunIdentity = {
    agent_name: options.agent,
    agent_command: commandTemplate,
    request_set_sha256: requestSet.sha256,
    repo_commit: String(v.repo_commit),
    time_limit_s: options.timeLimitS,
    approve: options.approve,
    prompt_template: promptTemplate,
  };
  const manifestPath = path.join(runDir, "manifest.json");
  let createdAt = new Date().toISOString();
  let earlier: Pick<Manifest, "selected" | "not_applicable" | "repeat" | "planned_reps"> = { selected: [], not_applicable: [], repeat: 0, planned_reps: {} };
  if (existsSync(manifestPath)) {
    let saved: z.infer<typeof resumeManifest>;
    try {
      saved = readStored(manifestPath, resumeManifest);
    } catch (error) {
      log(error instanceof Error ? error.message : "Cannot read manifest.json.");
      return 2;
    }
    const bank = saved.request_set;
    if (saved.run_id !== runId || (bank?.sha256 !== undefined && bank.sha256 !== saved.request_set_sha256) ||
        (bank?.external !== undefined && bank.external !== requestSet.external) || (bank?.count !== undefined && bank.count !== requestSet.count)) {
      log("The run or request set in manifest.json is inconsistent. Restore the original manifest or use another --run-id.");
      return 2;
    }
    const problems = resumeProblems(saved, identity);
    if (problems.length > 0) {
      log(`Run ${runId} was started with other settings, so these runs can't join it: ${problems.join("; ")}. Use another --run-id, or the same settings to resume.`);
      return 2;
    }
    createdAt = saved.created_at;
    earlier = { selected: saved.selected ?? [], not_applicable: saved.not_applicable ?? [], repeat: saved.repeat ?? 0, planned_reps: saved.planned_reps ?? Object.fromEntries((saved.selected ?? []).map((id) => [id, saved.repeat ?? 1])) };
  }
  // Read once before replacing the manifest. A damaged summary must not look like an interrupted run.
  mkdirSync(modelsDir, { recursive: true });
  const previous = readSummaries(runDir);
  if (previous.some(s => s.run_id !== runId)) {
    log("A summary.json belongs to a different run. Restore the original summaries or use another --run-id.");
    return 2;
  }
  const served = await servedTools(REPO_ROOT, options.approve, path.join(runDir, "_models", "files"));
  const manifest: Manifest = {
    schema: MANIFEST_SCHEMA,
    run_id: runId,
    created_at: createdAt,
    updated_at: new Date().toISOString(),
    ...identity,
    agent_builtin: builtin,
    request_set: requestSet,
    versions: v,
    tools_served: served.tools.map((t) => ({ name: t.name, description_sha256: sha256(t.description) })),
    server_instructions: served.instructions,
    // A run folder can be added to: these cover every invocation so far.
    repeat: Math.max(options.repeat, earlier.repeat),
    selected: all.map((r) => r.id).filter((id) => earlier.selected.includes(id) || requests.some((r) => r.id === id)),
    not_applicable: all.map((r) => r.id).filter((id) => earlier.not_applicable.includes(id) || notApplicable.includes(id)),
    runs: [],
    planned_reps: { ...earlier.planned_reps, ...Object.fromEntries(requests.map((r) => [r.id, Math.max(options.repeat, Object.hasOwn(earlier.planned_reps, r.id) ? (earlier.planned_reps[r.id] ?? 0) : 0)])) },
  };
  const order = all.map((r) => r.id);
  // The manifest keeps one record per repetition: rewritten from the summaries on disk as each run finishes.
  const writeManifest = (summaries = readSummaries(runDir)) => {
    const text = `${JSON.stringify({ ...manifest, updated_at: new Date().toISOString(), runs: repetitionRecords(summaries, order) }, null, 2)}\n`;
    writeFileSync(`${manifestPath}.tmp`, text);
    renameSync(`${manifestPath}.tmp`, manifestPath);
  };
  writeManifest(previous);
  const byFolder = new Map(previous.map(s => [runFolder(runDir, s.request_id, s.rep), s]));

  const stateOf = (key: RunKey) => {
    const dir = runFolder(runDir, key.requestId, key.rep);
    if (!existsSync(dir)) return classifyRun(null, null);
    return classifyRun(readdirSync(dir), byFolder.get(dir) ?? null);
  };
  const plan = planRuns(runKeys(requests, options.repeat), stateOf);
  const todo = plan.filter((p) => p.action !== "skip");
  // Two at a time by default: at 3 and more on Windows, script-runner processes stopped starting (0xC0000142); see README.md.
  const jobs = options.jobs ?? DEFAULT_JOBS;
  log(`MutinyBench run ${runId}: agent ${options.agent}, ${requests.length} requests x ${options.repeat}, ${todo.length} to run (${plan.length - todo.length} finished already, ${plan.filter((p) => p.action === "restart").length} restarted from clean), ${jobs} at a time, ${options.timeLimitS} s each.`);
  if (notApplicable.length > 0) log(control ? `${notApplicable.length} requests aren't a target of this control.` : `Left out (no reference script): ${notApplicable.join(", ")}`);
  log(`Folder: ${runDir}`);

  // Each starting model is built once from nothing and saved; every run gets its own copy of it.
  const built = new Map<string, Promise<string>>();
  const modelText = (request: BenchRequest): Promise<string> => {
    const key = request.setup_script ? `${request.model}+setup-${request.id}` : request.model;
    let text = built.get(key);
    if (!text) {
      text = (async () => {
        const file = path.join(modelsDir, `${key}.model.json`);
        if (existsSync(file)) return readFileSync(file, "utf8");
        const setup = request.setup_script ? readFileSync(path.join(requestsDir, request.setup_script), "utf8") : null;
        const json = JSON.stringify(await buildModel(request.model, setup, REPO_ROOT, path.join(modelsDir, "files")));
        writeFileSync(file, json);
        return json;
      })();
      built.set(key, text);
    }
    return text;
  };

  const startedAll = Date.now();
  let next = 0;
  let done = 0;
  const byId = new Map(requests.map((r) => [r.id, r]));
  const worker = async () => {
    for (;;) {
      const item = todo[next++];
      if (!item) return;
      const request = byId.get(item.key.requestId);
      if (!request) throw new Error("The planned request is missing from the request set.");
      const summary = await runOne({
        runId,
        runDir,
        request,
        rep: item.key.rep,
        agentName: options.agent,
        commandTemplate,
        promptTemplate,
        timeLimitS: options.timeLimitS,
        approve: options.approve,
        repoRoot: REPO_ROOT,
        model: async () => readModelSnapshot(await modelText(request), `the starting model for ${request.id}`),
        stdioCommand,
        ...((script) => (script ? { extraEnv: { MUTINYBENCH_REFERENCE_SCRIPT: script.file, ...(script.previewOnly ? { MUTINYBENCH_REFERENCE_PREVIEW_ONLY: "1" } : {}) } } : {}))(scriptOf(request)),
      });
      writeManifest();
      log(`[${++done}/${todo.length}] ${request.id} #${item.key.rep} ${(summary.wall_ms / 1000).toFixed(1)} s: ${flagWords(summary)}`);
    }
  };
  await Promise.all(Array.from({ length: Math.min(jobs, todo.length) }, worker));

  const summaries = readSummaries(runDir);
  const reader = writeReader(runDir);
  const count = (test: (s: RunSummary) => boolean) => summaries.filter(test).length;
  log(
    `Done in ${((Date.now() - startedAll) / 1000).toFixed(1)} s. ${summaries.length} runs on disk: ${count((s) => s.attribution === "agent")} ended by the agent, ${count((s) => s.attribution === "timeout")} at the time limit, ${count((s) => s.attribution === "environment")} met a fault of the environment (a script runner that didn't start, or the agent's model service stopping it), ${count((s) => s.attribution === "harness_fault")} harness faults; ` +
      `${count((s) => s.flags.applied)} applied a change, ${count((s) => s.flags.model_changed)} changed the model, ${count((s) => s.flags.replied)} replied.`,
  );
  log(`Read the traces: ${reader}   (to save notes next to them: npm run mutinybench -- read ${runId})`);
  const redo = count((s) => s.attribution === "harness_fault" || s.attribution === "environment");
  if (redo > 0) log(`${redo} runs say nothing about the agent; run the same command again to redo them.`);
  return redo > 0 ? 1 : 0;
}
