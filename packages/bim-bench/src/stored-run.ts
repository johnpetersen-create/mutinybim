// SPDX-License-Identifier: Apache-2.0
import { existsSync, readFileSync } from "node:fs";
import { z } from "zod";
import { artifactExpectations, type ArtifactEvidence } from "./artifacts";
import { feedbackTokenKeys } from "./feedback-tokens";
import type { ModelDiff } from "./fingerprint";
import { validFolderName } from "./plan";
import { SUMMARY_SCHEMA, type RunSummary } from "./run-one";

/** Name the damaged field without printing the contents of a private run. */
export function readStored<T>(file: string, schema: z.ZodType<T>): T {
  const text = readFileSync(file, "utf8");
  let value: unknown;
  try { value = JSON.parse(text); }
  catch { throw new Error(`Cannot read ${file}. The file is not valid JSON.`); }
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  throw new Error(`Cannot read ${file}. Check ${result.error.issues[0]?.path.join(".") || "the file format"}.`);
}

const name = z.string().refine(validFolderName);
const count = z.number().int().nonnegative();
const counts = z.record(z.string(), count);
const names = z.string().array();
const requirements = z.looseObject({
  id: name.optional(), model: name.optional(), setup_script: z.string().nullable().optional(),
  require_unchanged_model: z.boolean().optional(), required_checks: names.optional(),
  artifact_expectations: z.unknown().transform((value, ctx) => {
    try { return artifactExpectations(value); }
    catch { ctx.addIssue({ code: "custom", message: "Invalid artifact expectations." }); return z.NEVER; }
  }).optional(),
});

export const traceEventSchema = z.looseObject({
  type: z.string(), name: z.string().optional(), request: requirements.optional(), required_checks: names.optional(),
}).refine(event => event.type !== "run_start" || event.request !== undefined)
  .refine(event => event.type !== "mcp" || event.message !== undefined);

/** An interrupted writer can leave a final fragment. Never discard a bad event between valid ones. */
export function readTraceEvents(file: string) {
  const events: z.infer<typeof traceEventSchema>[] = [];
  if (!existsSync(file)) return events;
  const lines = readFileSync(file, "utf8").split("\n");
  for (const [index, line] of lines.entries()) {
    if (!line.trim()) continue;
    let value: unknown;
    try { value = JSON.parse(line); }
    catch {
      if (index === lines.length - 1 && events.length) break;
      throw new Error(`Cannot read ${file} line ${index + 1}. Check the JSON.`);
    }
    const parsed = traceEventSchema.safeParse(value);
    if (!parsed.success) throw new Error(`Cannot read ${file} line ${index + 1}. Check the trace event.`);
    events.push(parsed.data);
  }
  return events;
}

const entries = z.looseObject({ id: z.string(), kind: z.string(), label: z.string() }).array();
const diff: z.ZodType<ModelDiff> = z.looseObject({
  revision: z.tuple([count, count]), added: entries, removed: entries, changed: entries, unchanged: count,
  by_kind: z.looseObject({ added: counts, removed: counts, changed: counts }),
  settings_changed: z.boolean(), connections_changed: z.boolean(), any_change: z.boolean(),
});

const evidence: z.ZodType<ArtifactEvidence> = z.looseObject({
  from: z.enum(["workspace", "mutinybim-files"]), path: z.string(), format: z.enum(["ifc", "pdf", "dxf", "xlsx"]),
  bytes: count.nullable(), sha256: z.string().nullable(), problem: z.string().nullable(),
  facts: z.looseObject({
    reader: z.string(), schema: z.string().optional(), pages: count.optional(), entities: counts.optional(), sheets: count.optional(),
  }).nullable(),
});

/** Older summaries have enough evidence to grade without the agent and timing details needed to resume. */
export const gradingSummarySchema = z.looseObject({
  run_id: name, request_id: name, rep: z.number().int().positive(),
  attribution: z.enum(["agent", "timeout", "environment", "harness_fault"]),
  request: requirements.extend({ model: name }), reply: z.looseObject({ text: z.string() }),
  model: z.looseObject({ before_fp: z.string().optional(), after_fp: z.string().nullable().optional(), diff: diff.nullable() }),
  artifacts: evidence.array().optional(),
});

export const runSummarySchema: z.ZodType<RunSummary> = gradingSummarySchema.extend({
  schema: z.literal(SUMMARY_SCHEMA), agent: z.looseObject({ name: z.string(), command: z.string() }),
  request: requirements.extend({
    id: name, model: name, task: z.string(), discipline: z.string(), clarity: z.string(), setup_script: z.string().nullable(), text: z.string(),
  }),
  started_at: z.string(), ended_at: z.string(), wall_ms: z.number(), phases_ms: z.record(z.string(), z.number()),
  harness_fault: z.looseObject({ stage: z.string(), message: z.string() }).nullable(),
  environment: z.looseObject({
    tool: z.string(), seq: z.number(), message: z.string(), source: z.enum(["script_runner", "agent_service"]).optional(),
  }).nullish(),
  agent_exit: z.looseObject({
    code: z.number().nullable(), signal: z.string().nullable(), timed_out: z.boolean(), spawn_error: z.string().nullable(),
    command_not_found: z.boolean(), wall_ms: z.number(), stdout_truncated: z.boolean(),
  }).nullable(),
  reply: gradingSummarySchema.shape.reply.extend({ source: z.string(), chars: count }),
  usage: z.looseObject({
    input_tokens: z.number().optional(), output_tokens: z.number().optional(), cost_usd: z.number().optional(),
    model: z.string().optional(), turns: z.number().optional(),
    token_breakdown: z.record(z.enum(feedbackTokenKeys), count).optional(),
  }).nullable(),
  mcp: z.looseObject({
    sessions: count, client: z.looseObject({ name: z.string(), version: z.string() }).nullable(), tools_listed: names.nullable(),
    tool_calls: count, tool_errors: count, unanswered_calls: count, protocol_errors: count, server_requests: names,
    calls: z.looseObject({
      call_id: z.string(), seq: count, name: z.string(), started_ms: z.number(), duration_ms: z.number().nullable(),
      is_error: z.boolean().nullable(), status: z.string().nullable(),
    }).array(),
  }),
  applied: z.looseObject({ apply_calls: count, saved: count, revision_before: count, revision_after: count.nullable() }),
  model: gradingSummarySchema.shape.model.extend({ id: z.string(), before_fp: z.string(), after_fp: z.string().nullable() }),
  flags: z.looseObject({
    connected: z.boolean(), called_tools: z.boolean(), replied: z.boolean(), applied: z.boolean(), model_changed: z.boolean(),
    timed_out: z.boolean(), exit_nonzero: z.boolean(), harness_fault: z.boolean(), runner_down: z.boolean().optional(),
  }),
}).refine(summary => summary.request.id === summary.request_id, { path: ["request", "id"] });
