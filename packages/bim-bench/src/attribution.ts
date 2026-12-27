/**
 * Who a run's outcome belongs to, from facts the runner saw. Pure: no file
 * access, no server. Used when a run ends (run-one.ts), on resume (plan.ts)
 * and when the reader or `report` reads runs written before the
 * "environment" attribution existed.
 */

/**
 * "agent": the agent ran and stopped by itself; what it did is its own.
 * "timeout": it was stopped at the time limit.
 * "environment": the agent ran, but the script runner didn't start for at least one of its scripts, so the outcome is not the agent's.
 * "harness_fault": the runner failed before or around the agent; says nothing about the agent.
 */
export type Attribution = "agent" | "timeout" | "environment" | "harness_fault";

/**
 * The tools whose answer can carry the script runner's start failure. The
 * apply tools run the script again before they land it, so they meet it too
 * (full-sonnet-1 RJ-21: the preview ran, both applies found the runner down).
 */
export const SCRIPT_TOOLS: readonly string[] = ["bim_run_script", "bim_check_output", "bim_apply_output", "bim_save_part_type"];

/** Where the run met the environment's fault: the script runner's start failure, or the agent's model service refusing it. */
export interface EnvironmentFault {
  readonly tool: string;
  readonly seq: number;
  readonly message: string;
  /** Absent in summaries written before it existed: the script runner. */
  readonly source?: "script_runner" | "agent_service";
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

/**
 * True when a tool answer says the script process never started: status
 * `stopped`, code `runner_error`, and the runner's own words for a process
 * that exited before it was ready (packages/bim-script-runner/src/protocol.ts).
 * On Windows this was exit 3221225794 (0xC0000142). A runner_error for any
 * other reason (an answer that isn't a result, a heap over the cap) is not
 * this, and stays the agent's.
 */
export function isRunnerStartFailure(result: unknown): boolean {
  const r = record(result);
  if (!r || r.code !== "runner_error") return false;
  const message = typeof r.message === "string" ? r.message : "";
  return /before it was ready|the script machine didn't start/i.test(message);
}

/** The first script-tool answer in a trace that says the runner didn't start; null when there is none. */
export function environmentFault(events: readonly { readonly [field: string]: unknown }[]): EnvironmentFault | null {
  for (const e of events) {
    if (e.type !== "tool_call_end" || !SCRIPT_TOOLS.includes(String(e.name))) continue;
    if (isRunnerStartFailure(e.result)) {
      const message = String(record(e.result)?.message ?? "");
      return { tool: String(e.name), seq: Number(e.seq ?? 0), message: message.slice(0, 400) };
    }
  }
  return null;
}

/**
 * True when the agent's printed result says its model service stopped it
 * (a usage limit, a rate limit, an API error): one JSON object with
 * `is_error: true` and an `api_error` or `terminal_reason: "api_error"`,
 * as Claude Code's `--output-format json` prints it. The run then says
 * nothing about the agent (rerun 2026-12-01: three runs hit the 5-hour
 * limit, exit 1, no tool calls). Other agents print other things; this
 * reads nothing else.
 */
export function agentServiceFault(stdout: string): EnvironmentFault | null {
  const text = stdout.trim();
  if (!text.startsWith("{")) return null;
  let printed: Record<string, unknown> | null;
  try {
    printed = record(JSON.parse(text));
  } catch {
    return null;
  }
  if (!printed || printed.is_error !== true) return null;
  const apiError = typeof printed.api_error === "string" ? printed.api_error : printed.terminal_reason === "api_error" ? "api_error" : null;
  if (!apiError) return null;
  const status = typeof printed.api_error_status === "number" ? ` (${printed.api_error_status})` : "";
  const said = typeof printed.result === "string" ? `: ${printed.result}` : "";
  return { tool: "agent", seq: 0, message: `The agent's model service stopped it: ${apiError}${status}${said}`.slice(0, 400), source: "agent_service" };
}

/** A harness fault wins, then the environment, then the time limit; otherwise the agent. */
export function attributionOf(facts: { readonly harnessFault: boolean; readonly environment: boolean; readonly timedOut: boolean }): Attribution {
  if (facts.harnessFault) return "harness_fault";
  if (facts.environment) return "environment";
  return facts.timedOut ? "timeout" : "agent";
}

/**
 * The attribution of a run as it would be given now. A summary written
 * before "environment" existed says "agent" or "timeout" for a run whose
 * script runner never started; its trace still shows it.
 */
export function effectiveAttribution(summary: { readonly attribution: string }, events: readonly { readonly [field: string]: unknown }[]): { readonly attribution: Attribution; readonly rederived: boolean } {
  const saved = summary.attribution as Attribution;
  if (saved === "harness_fault" || saved === "environment") return { attribution: saved, rederived: false };
  return environmentFault(events) ? { attribution: "environment", rederived: true } : { attribution: saved, rederived: false };
}

/**
 * The script the runner runs once before each agent starts, to prove the
 * script runner starts on this computer. It reads the levels and reports;
 * it changes nothing.
 */
export const HEALTH_SCRIPT = `import { defineScript } from "@permitzip/bim-script";
export default defineScript({
  kind: "layout",
  reads: { levels: true },
  parameters: {},
  run(ctx) {
    ctx.report("runner_health", { levels: ctx.model.levels().length });
  },
});
`;

/** What the health check's preview answer means. Only "reported" proves the runner started and ran the script. */
export function runnerHealthVerdict(body: unknown): { readonly ok: boolean; readonly status: string; readonly message: string } {
  const r = record(body) ?? {};
  const status = typeof r.status === "string" ? r.status : "";
  if (status === "reported") return { ok: true, status, message: "" };
  const code = typeof r.code === "string" ? r.code : "";
  const said = typeof r.message === "string" ? r.message : JSON.stringify(body).slice(0, 400);
  const why = isRunnerStartFailure(r) ? "the script runner didn't start" : `the trivial script answered ${status || "nothing"}${code ? ` (${code})` : ""}`;
  return { ok: false, status, message: `${why}: ${said.slice(0, 400)}` };
}
