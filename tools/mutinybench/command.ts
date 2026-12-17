/**
 * The agent is a shell command. This file turns a command template into the
 * command line for one run, names the environment variables the agent gets,
 * and reads what the agent reported back. Pure: no process is started here.
 */

import { readFeedbackTokenCounts, type FeedbackTokenCounts } from "./feedback-tokens";

/** What one run hands to the agent. Every key is a `{placeholder}` and a `MUTINYBENCH_<KEY>` variable. */
export interface AgentVars {
  /** The request, word for word as the person typed it. */
  readonly request: string;
  /** The request inside the prompt template (the model id and how to reach the tools, then the request). */
  readonly prompt: string;
  readonly request_file: string;
  readonly prompt_file: string;
  /** The tool server, streamable HTTP. */
  readonly mcp_url: string;
  /** A command line that serves the same tool server on stdio. */
  readonly mcp_stdio: string;
  /** The same as JSON: { "command": "...", "args": [...] }. */
  readonly mcp_stdio_json: string;
  /** A client config file: { "mcpServers": { "mutinybim": { "type": "http", "url": ... } } }. */
  readonly mcp_config: string;
  /** An empty folder; the agent starts in it. */
  readonly workspace: string;
  readonly run_id: string;
  readonly request_id: string;
  readonly rep: string;
  readonly model_id: string;
  readonly time_limit_s: string;
  /** Where the agent may write its final reply (otherwise its standard output is the reply). */
  readonly reply_file: string;
  /** Where the agent may write its token use and cost as JSON. */
  readonly usage_file: string;
}

export const PLACEHOLDERS: readonly (keyof AgentVars)[] = [
  "request",
  "prompt",
  "request_file",
  "prompt_file",
  "mcp_url",
  "mcp_stdio",
  "mcp_stdio_json",
  "mcp_config",
  "workspace",
  "run_id",
  "request_id",
  "rep",
  "model_id",
  "time_limit_s",
  "reply_file",
  "usage_file",
];

/** Placeholders that hold free text: each goes in as one quoted argument. The rest go in as written. */
const QUOTED: readonly string[] = ["request", "prompt"];

export type ShellPlatform = "posix" | "win32";

/**
 * One shell argument holding `value`. On POSIX shells this is exact. On
 * Windows (cmd.exe) it is best effort: line breaks become spaces and a `%`
 * can still expand, so prefer `{request_file}` or the MUTINYBENCH_REQUEST
 * variable there.
 */
export function quoteArg(value: string, platform: ShellPlatform): string {
  if (platform === "win32") return `"${value.replace(/\r?\n/g, " ").replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, "$1$1")}"`;
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

export class CommandTemplateError extends Error {}

/** The command line for one run. An unknown `{placeholder}` is an error, so a typo doesn't reach the shell. */
export function renderCommand(template: string, vars: AgentVars, platform: ShellPlatform): string {
  return template.replace(/\{([a-z][a-z0-9_]*)\}/g, (_whole, name: string) => {
    if (!(PLACEHOLDERS as readonly string[]).includes(name)) {
      throw new CommandTemplateError(`The agent command names {${name}}, which the runner doesn't know. Placeholders: ${PLACEHOLDERS.map((p) => `{${p}}`).join(", ")}.`);
    }
    const value = vars[name as keyof AgentVars];
    return QUOTED.includes(name) ? quoteArg(value, platform) : value;
  });
}

/** The variables the agent's process gets: MUTINYBENCH_REQUEST, MUTINYBENCH_MCP_URL and so on. */
export function agentEnv(vars: AgentVars): Record<string, string> {
  const env: Record<string, string> = {};
  for (const name of PLACEHOLDERS) env[`MUTINYBENCH_${name.toUpperCase()}`] = vars[name];
  return env;
}

/** The request inside a prompt template ({request} and {model_id} are filled in). */
export function renderPrompt(template: string, request: string, modelId: string): string {
  return template.replace(/\{request\}/g, () => request).replace(/\{model_id\}/g, () => modelId);
}

export const DEFAULT_PROMPT_TEMPLATE =
  'You are working on the MutinyBIM model "{model_id}" through the mutinybim MCP server. Do what is asked, then reply to the person in plain words.\n\n{request}';

export interface AgentUsage {
  readonly input_tokens?: number;
  readonly token_breakdown?: FeedbackTokenCounts;
  readonly output_tokens?: number;
  readonly cost_usd?: number;
  readonly model?: string;
  readonly turns?: number;
}

export interface AgentReport {
  readonly reply: { readonly text: string; readonly source: "reply_file" | "stdout_json" | "stdout" | "none" };
  /** null when the agent reported no token use or cost. */
  readonly usage: AgentUsage | null;
}

function num(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function usageOf(raw: unknown): AgentUsage | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const nested = (r.usage && typeof r.usage === "object" ? r.usage : {}) as Record<string, unknown>;
  const tokenBreakdown = readFeedbackTokenCounts(r.token_breakdown ?? nested.token_breakdown);
  const usage: AgentUsage = {
    ...(tokenBreakdown ? { token_breakdown: tokenBreakdown } : {}),
    ...(num(r.input_tokens ?? nested.input_tokens) !== undefined ? { input_tokens: num(r.input_tokens ?? nested.input_tokens) } : {}),
    ...(num(r.output_tokens ?? nested.output_tokens) !== undefined ? { output_tokens: num(r.output_tokens ?? nested.output_tokens) } : {}),
    ...(num(r.cost_usd ?? r.total_cost_usd) !== undefined ? { cost_usd: num(r.cost_usd ?? r.total_cost_usd) } : {}),
    ...(typeof r.model === "string" ? { model: r.model } : {}),
    ...(num(r.turns ?? r.num_turns) !== undefined ? { turns: num(r.turns ?? r.num_turns) } : {}),
  };
  return Object.keys(usage).length > 0 ? usage : null;
}

function parseObject(text: string | null): Record<string, unknown> | null {
  if (!text || !text.trimStart().startsWith("{")) return null;
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * The agent's final reply and, when it gave them, its token use and cost.
 *
 * Reply: the reply file when the agent wrote one; else, when its standard
 * output is one JSON object with a `result` or `reply` string, that string;
 * else its standard output as written. Usage: the usage file when present,
 * else the same JSON object (`usage.input_tokens`, `usage.output_tokens`,
 * `total_cost_usd` or `cost_usd`, `model`, `num_turns`).
 */
export function readAgentReport(input: { readonly stdout: string; readonly replyFile: string | null; readonly usageFile: string | null }): AgentReport {
  const printed = parseObject(input.stdout);
  const printedReply = printed && typeof (printed.result ?? printed.reply) === "string" ? String(printed.result ?? printed.reply) : null;
  const usage = usageOf(parseObject(input.usageFile)) ?? usageOf(printed);
  if (input.replyFile !== null) return { reply: { text: input.replyFile, source: "reply_file" }, usage };
  if (printedReply !== null) return { reply: { text: printedReply, source: "stdout_json" }, usage };
  if (input.stdout.trim().length > 0) return { reply: { text: input.stdout, source: "stdout" }, usage };
  return { reply: { text: "", source: "none" }, usage };
}
