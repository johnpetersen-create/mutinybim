import type { ModelState } from "@permitzip/bim-kernel";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { runAgent, type AgentExit } from "./agent-process";
import { agentServiceFault, attributionOf, environmentFault, type Attribution, type EnvironmentFault } from "./attribution";
import { artifactExpectations, collectArtifacts, type ArtifactEvidence } from "./artifacts";
import { agentEnv, readAgentReport, renderCommand, renderPrompt, type AgentUsage, type AgentVars } from "./command";
import { diffFingerprints, fingerprintModel, type ModelDiff } from "./fingerprint";
import { summaryRequest, type BenchRequest } from "./plan";
import { requiredCheckIds } from "./reps";
import { startSession, type Session } from "./session";
import { WireRecorder, type ToolCallRecord, type TraceEvent } from "./wire";

/**
 * One run: a fresh copy of the model, a tool server on it, the agent's
 * command, then what is left in the model when the agent stops or the time
 * runs out. Writes the run's folder:
 *
 *   trace.jsonl        every event in order (see README.md)
 *   summary.json       written last; a folder without it is an interrupted run
 *   model-after.json   the whole model at the end
 *   agent-stdout.txt, agent-stderr.txt
 *   agent-io/          what the agent was handed and what it wrote back
 *   workspace/         the folder the agent started in (empty at the start)
 *   mutinybim-files/   what an add-on tool family printed or issued, if the agent turned one on
 */

export const SUMMARY_SCHEMA = "mutinybench.summary/1";
export const TRACE_SCHEMA = "mutinybench.trace/1";

/** Who a run's outcome belongs to. Assigned by the runner from facts, not judged (attribution.ts). */
export type { Attribution } from "./attribution";

export interface RunSummary {
  readonly schema: typeof SUMMARY_SCHEMA;
  readonly run_id: string;
  readonly request_id: string;
  readonly rep: number;
  readonly agent: { readonly name: string; readonly command: string };
  readonly request: ReturnType<typeof summaryRequest>;
  readonly started_at: string;
  readonly ended_at: string;
  readonly wall_ms: number;
  readonly phases_ms: Readonly<Record<string, number>>;
  /**
   * "agent": the agent ran and stopped by itself; what it did is its own.
   * "timeout": it was stopped at the time limit; the model is as it was then.
   * "environment": the agent ran, but a script call (check, preview or apply) answered that the
   *   script runner didn't start (see environment); the outcome isn't the agent's. Run again on resume.
   * "harness_fault": the runner failed (see harness_fault); says nothing about the agent.
   */
  readonly attribution: Attribution;
  readonly harness_fault: { readonly stage: string; readonly message: string } | null;
  /** The first call that met the script runner's start failure; null when none did. Missing in summaries written before it existed. */
  readonly environment?: EnvironmentFault | null;
  readonly agent_exit: Omit<AgentExit, "stdout"> | null;
  readonly reply: { readonly text: string; readonly source: string; readonly chars: number };
  /** Token use and cost, only when the agent reported them. */
  readonly usage: AgentUsage | null;
  readonly mcp: {
    readonly sessions: number;
    readonly client: { readonly name: string; readonly version: string } | null;
    readonly tools_listed: readonly string[] | null;
    readonly tool_calls: number;
    readonly tool_errors: number;
    readonly unanswered_calls: number;
    readonly protocol_errors: number;
    readonly server_requests: readonly string[];
    readonly calls: readonly ToolCallRecord[];
  };
  readonly applied: {
    /** Calls to a tool that lands a change (bim_apply_output, bim_save_part_type). */
    readonly apply_calls: number;
    /** Of those, how many answered "saved". */
    readonly saved: number;
    readonly revision_before: number;
    readonly revision_after: number | null;
  };
  readonly model: {
    readonly id: string;
    readonly before_fp: string;
    readonly after_fp: string | null;
    /** null when the model couldn't be read at the end. */
    readonly diff: ModelDiff | null;
  };
  readonly artifacts?: readonly ArtifactEvidence[];
  /** Plain facts for filtering in the reader. None of them says the run was right or wrong. */
  readonly flags: {
    readonly connected: boolean;
    readonly called_tools: boolean;
    readonly replied: boolean;
    readonly applied: boolean;
    readonly model_changed: boolean;
    readonly timed_out: boolean;
    readonly exit_nonzero: boolean;
    readonly harness_fault: boolean;
    /** A script call met the runner's start failure. Missing in summaries written before it existed. */
    readonly runner_down?: boolean;
  };
}

export interface RunOneOptions {
  readonly runId: string;
  readonly runDir: string;
  readonly request: BenchRequest;
  readonly rep: number;
  readonly agentName: string;
  readonly commandTemplate: string;
  readonly promptTemplate: string;
  readonly timeLimitS: number;
  readonly approve: "auto" | "ask";
  readonly repoRoot: string;
  /** A fresh copy of the request's model (after its setup script). */
  readonly model: () => Promise<ModelState>;
  /** Extra variables for this agent only (the reference agent's script path). */
  readonly extraEnv?: Readonly<Record<string, string>>;
  /** The command line that serves `url` on stdio. */
  readonly stdioCommand: (url: string) => { readonly command: string; readonly args: readonly string[]; readonly line: string };
}

const APPLY_TOOLS = ["bim_apply_output", "bim_save_part_type"];

function writeAtomic(file: string, text: string): void {
  writeFileSync(`${file}.tmp`, text);
  renameSync(`${file}.tmp`, file);
}

function readIfThere(file: string): string | null {
  return existsSync(file) ? readFileSync(file, "utf8") : null;
}

async function within<T>(ms: number, what: string, work: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([work, new Promise<never>((_resolve, reject) => (timer = setTimeout(() => reject(new Error(`${what} took more than ${ms / 1000} s`)), ms)))]);
  } finally {
    clearTimeout(timer);
  }
}

export function runFolder(runDir: string, requestId: string, rep: number): string {
  return path.join(runDir, requestId, String(rep));
}

export async function runOne(options: RunOneOptions): Promise<RunSummary> {
  const { request, rep } = options;
  const dir = runFolder(options.runDir, request.id, rep);
  if (existsSync(dir)) {
    const archive = path.join(options.runDir, "_attempts");
    mkdirSync(archive, { recursive: true });
    const attempt = mkdtempSync(path.join(archive, `${request.id}-${rep}-`));
    renameSync(dir, path.join(attempt, "run"));
  }
  const io = path.join(dir, "agent-io");
  const workspace = path.join(dir, "workspace");
  mkdirSync(io, { recursive: true });
  mkdirSync(workspace, { recursive: true });

  const startedAt = new Date();
  const t0 = Date.now();
  const now = () => Date.now() - t0;
  const tracePath = path.join(dir, "trace.jsonl");
  let environment: EnvironmentFault | null = null;
  const emit = (event: TraceEvent) => {
    appendFileSync(tracePath, `${JSON.stringify(event)}\n`);
    if (environment === null && event.type === "tool_call_end") environment = environmentFault([event]);
  };
  const recorder = new WireRecorder(emit, now);
  const phases: Record<string, number> = {};
  let fault: RunSummary["harness_fault"] = null;
  const failed = (stage: string, err: unknown) => {
    if (fault === null) fault = { stage, message: err instanceof Error ? err.message : String(err) };
    emit({ type: "harness_fault", t_ms: now(), stage, message: err instanceof Error ? (err.stack ?? err.message) : String(err) });
  };

  emit({ type: "run_start", t_ms: 0, schema: TRACE_SCHEMA, at: startedAt.toISOString(), run_id: options.runId, request_id: request.id, rep, agent: options.agentName, request, required_checks: requiredCheckIds(request as unknown as Record<string, unknown>) });

  let before: ModelState | null = null;
  let session: Session | null = null;
  let exit: AgentExit | null = null;
  let command = "";
  let after: ModelState | null = null;

  let mark = now();
  try {
    before = await options.model();
    emit({ type: "model_ready", t_ms: now(), model_id: before.modelId, revision: before.revision, elements: Object.keys(before.elements).length });
  } catch (err) {
    failed("model", err);
  }
  phases.model = now() - mark;

  if (before && !fault) {
    mark = now();
    try {
      session = await startSession({ model: before, repoRoot: options.repoRoot, approve: options.approve, filesDir: path.join(dir, "mutinybim-files"), onWire: (m) => recorder.record(m) });
      emit({ type: "server_ready", t_ms: now(), url: session.url, approve: options.approve });
    } catch (err) {
      failed("server", err);
    }
    phases.server = now() - mark;
  }

  // Prove the script runner starts before the agent is given a server whose scripts can't run.
  if (before && session && !fault) {
    mark = now();
    try {
      const health = await within(150_000, "the script runner health check", session.checkRunner());
      emit({ type: "runner_health", t_ms: now(), ok: health.ok, status: health.status, ms: health.ms, ...(health.ok ? {} : { message: health.message }) });
      if (!health.ok) failed("runner_health", new Error(`The script runner failed a trivial script before the agent started, so the agent wasn't run: ${health.message}`));
    } catch (err) {
      failed("runner_health", err);
    }
    phases.runner_health = now() - mark;
  }

  if (before && session && !fault) {
    mark = now();
    try {
      const stdio = options.stdioCommand(session.url);
      const prompt = renderPrompt(options.promptTemplate, request.request, before.modelId);
      const vars: AgentVars = {
        request: request.request,
        prompt,
        request_file: path.join(io, "request.txt"),
        prompt_file: path.join(io, "prompt.txt"),
        mcp_url: session.url,
        mcp_stdio: stdio.line,
        mcp_stdio_json: JSON.stringify({ command: stdio.command, args: stdio.args }),
        mcp_config: path.join(io, "mcp.json"),
        workspace,
        run_id: options.runId,
        request_id: request.id,
        rep: String(rep),
        model_id: before.modelId,
        time_limit_s: String(options.timeLimitS),
        reply_file: path.join(io, "reply.txt"),
        usage_file: path.join(io, "usage.json"),
      };
      writeFileSync(vars.request_file, request.request);
      writeFileSync(vars.prompt_file, prompt);
      writeFileSync(vars.mcp_config, `${JSON.stringify({ mcpServers: { mutinybim: { type: "http", url: session.url } } }, null, 2)}\n`);
      command = renderCommand(options.commandTemplate, vars, process.platform === "win32" ? "win32" : "posix");
      emit({ type: "agent_start", t_ms: now(), command, cwd: workspace, time_limit_s: options.timeLimitS });
      exit = await runAgent({
        command,
        cwd: workspace,
        env: { ...process.env, ...agentEnv(vars), ...options.extraEnv },
        timeLimitMs: options.timeLimitS * 1000,
        stdoutPath: path.join(dir, "agent-stdout.txt"),
        stderrPath: path.join(dir, "agent-stderr.txt"),
        onTimeout: () => emit({ type: "timeout", t_ms: now(), time_limit_s: options.timeLimitS }),
      });
      const { stdout: _stdout, ...exitFacts } = exit;
      emit({ type: "agent_exit", t_ms: now(), ...exitFacts });
      if (exit.spawn_error) failed("agent_spawn", new Error(`The agent command couldn't be started: ${exit.spawn_error}`));
      else if (exit.command_not_found) failed("agent_spawn", new Error(`The shell found no such command (exit ${exit.code}). Check --agent-command: ${command}`));
    } catch (err) {
      failed("agent", err);
    }
    phases.agent = now() - mark;
  }

  // Whatever is in the model now is the result, also at the time limit.
  let diff: ModelDiff | null = null;
  let afterFp: string | null = null;
  const beforeFp = before ? fingerprintModel(before) : null;
  if (before && session) {
    mark = now();
    try {
      after = await within(30_000, "reading the model at the end", session.head());
      const fp = fingerprintModel(after);
      afterFp = fp.model_fp;
      diff = diffFingerprints(beforeFp ?? fp, fp);
      writeFileSync(path.join(dir, "model-after.json"), JSON.stringify(after));
      emit({ type: "model_captured", t_ms: now(), revision: after.revision, model_fp: fp.model_fp, diff });
    } catch (err) {
      failed("capture", err);
    }
    phases.capture = now() - mark;
  }
  if (session) {
    try {
      await within(15_000, "stopping the tool server", session.close());
    } catch (err) {
      // The run's result is already captured; a slow stop is noted, not a fault.
      emit({ type: "harness_note", t_ms: now(), message: `Stopping the tool server: ${err instanceof Error ? err.message : String(err)}` });
    }
  }

  const expectedArtifacts = artifactExpectations(request.artifact_expectations);
  const artifacts = expectedArtifacts.length ? await collectArtifacts(dir, expectedArtifacts) : undefined;
  if (artifacts) emit({ type: "artifacts_captured", t_ms: now(), artifacts });

  const stats = recorder.stats();
  const report = readAgentReport({ stdout: exit?.stdout ?? "", replyFile: readIfThere(path.join(io, "reply.txt")), usageFile: readIfThere(path.join(io, "usage.json")) });
  const applyCalls = stats.calls.filter((c) => APPLY_TOOLS.includes(c.name));
  const saved = applyCalls.filter((c) => c.status === "saved").length;
  const envFault = (environment as EnvironmentFault | null) ?? (fault === null && exit ? agentServiceFault(exit.stdout) : null);
  const attribution: Attribution = attributionOf({ harnessFault: fault !== null, environment: envFault !== null, timedOut: exit?.timed_out ?? false });
  const endedAt = new Date();
  let exitSummary: RunSummary["agent_exit"] = null;
  if (exit) {
    const { stdout: _stdout, ...facts } = exit;
    exitSummary = facts;
  }
  const summary: RunSummary = {
    schema: SUMMARY_SCHEMA,
    run_id: options.runId,
    request_id: request.id,
    rep,
    agent: { name: options.agentName, command },
    request: summaryRequest(request),
    started_at: startedAt.toISOString(),
    ended_at: endedAt.toISOString(),
    wall_ms: now(),
    phases_ms: phases,
    attribution,
    harness_fault: fault,
    environment: envFault,
    agent_exit: exitSummary,
    reply: { text: report.reply.text, source: report.reply.source, chars: report.reply.text.length },
    usage: report.usage,
    mcp: {
      sessions: stats.sessions,
      client: stats.client,
      tools_listed: stats.tools_listed,
      tool_calls: stats.calls.length,
      tool_errors: stats.calls.filter((c) => c.is_error === true).length,
      unanswered_calls: stats.calls.filter((c) => c.duration_ms === null).length,
      protocol_errors: stats.protocol_errors,
      server_requests: stats.server_requests,
      calls: stats.calls,
    },
    applied: { apply_calls: applyCalls.length, saved, revision_before: before?.revision ?? 0, revision_after: after?.revision ?? null },
    model: { id: before?.modelId ?? request.model, before_fp: beforeFp?.model_fp ?? "", after_fp: afterFp, diff },
    ...(artifacts ? { artifacts } : {}),
    flags: {
      connected: stats.sessions > 0,
      called_tools: stats.calls.length > 0,
      replied: report.reply.text.trim().length > 0,
      applied: saved > 0,
      model_changed: diff?.any_change ?? false,
      timed_out: exit?.timed_out ?? false,
      exit_nonzero: exit !== null && !exit.timed_out && exit.code !== 0,
      harness_fault: fault !== null,
      runner_down: environment !== null,
    },
  };
  emit({ type: "run_end", t_ms: now(), attribution, reply: summary.reply, usage: summary.usage, flags: summary.flags });
  writeAtomic(path.join(dir, "summary.json"), `${JSON.stringify(summary, null, 2)}\n`);
  return summary;
}
