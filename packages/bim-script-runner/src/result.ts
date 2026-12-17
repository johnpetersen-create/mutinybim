import { z } from "zod";
import { type PackSet } from "@permitzip/bim-kernel/packs";
import { ScriptOutputError, parseScriptOutput, scriptRefusalSchema, type ScriptRunResult } from "@permitzip/bim-script";
import { scriptManifestSchema } from "@permitzip/bim-library";

/**
 * The runner's one JSON line, as a host reads it back. Nothing the runner
 * prints is trusted as is: the shape is checked here and the output is
 * re-parsed with the kit's `parseScriptOutput`.
 */
const stopped = z.object({ ok: z.literal(false), message: z.string().max(4000), ms: z.number().min(0) });

export const RUNNER_RESULT_SCHEMA = z.union([
  z.object({ ok: z.literal(true), output: z.unknown(), manifest: z.unknown().optional(), bytes: z.number().int().min(0), ms: z.number().min(0) }),
  stopped.extend({ manifest: scriptManifestSchema.optional(), code: z.enum(["cap_memory", "cap_time", "cap_output", "script_error", "runner_error"]) }),
  stopped.extend({ code: z.literal("step_refused"), ...scriptRefusalSchema.shape }),
]);

export type RunnerResultLine = z.infer<typeof RUNNER_RESULT_SCHEMA>;

/** A checked runner line as the kit's run result: the output re-parsed, the manifest kept only when it is one. */
export function toScriptRunResult(line: RunnerResultLine, ms: () => number, packs?: PackSet | null): ScriptRunResult {
  if (!line.ok) return line;
  const manifest = scriptManifestSchema.safeParse(line.manifest);
  try {
    return { ok: true, output: parseScriptOutput(line.output, packs), bytes: line.bytes, ms: line.ms, ...(manifest.success ? { manifest: manifest.data } : {}) };
  } catch (err) {
    if (err instanceof ScriptOutputError) return { ok: false, code: "script_error", message: err.message, ms: ms() };
    throw err;
  }
}
