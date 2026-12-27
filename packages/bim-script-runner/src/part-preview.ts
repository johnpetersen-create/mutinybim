import { createHash } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { isUint8Array } from "node:util/types";
import { z } from "zod";
import { DEFAULT_SETTINGS } from "@permitzip/bim-kernel";
import { MAX_SCRIPT_SOURCE_CHARS, SCRIPT_PARAMETER_NAME_PATTERN, scriptSourceIssues, scriptValueSchema } from "@permitzip/bim-library";
import { parseScriptOutput, SLICE_FORMAT } from "@permitzip/bim-script";
import type { ScriptSandbox } from "./sandbox";

const payload = z.strictObject({
  source: z.string().min(1).max(MAX_SCRIPT_SOURCE_CHARS),
  values: z.record(z.string().regex(SCRIPT_PARAMETER_NAME_PATTERN), scriptValueSchema).default({}),
});

/** Hosts check identity and origin first. No project, file paths or model reads
 * cross this boundary. The caller can only review independent definitions. */
export async function previewPart(req: IncomingMessage, userId: string, runner: Pick<ScriptSandbox, "availability" | "run">) {
  const fail = (status: number, error: string) => ({ status, body: { error } });
  if (req.method !== "POST") return fail(405, "Use POST to preview a script.");
  if (req.headers["content-type"]?.split(";")[0]?.trim() !== "application/json") return fail(415, "Send a JSON request.");
  const chunks: Uint8Array[] = [];
  let size = 0;
  let rejected: ReturnType<typeof fail> | undefined;
  const stream: AsyncIterable<unknown> = req.iterator({ destroyOnReturn: false });
  for await (const value of stream) {
    const chunk = typeof value === "string" ? Buffer.from(value) : value;
    if (!isUint8Array(chunk)) {
      rejected = fail(400, "Check the request JSON.");
      break;
    }
    size += chunk.byteLength;
    if (size > 6 * MAX_SCRIPT_SOURCE_CHARS + 65536) {
      rejected = fail(413, "This request exceeds the script size limit.");
      break;
    }
    chunks.push(chunk);
  }
  if (rejected) {
    // Resume only after the iterator has detached its readable listener.
    req.resume();
    return rejected;
  }
  let raw: unknown;
  try {
    raw = JSON.parse(Buffer.concat(chunks).toString());
  } catch {
    return fail(400, "Check the request JSON.");
  }
  const parsed = payload.safeParse(raw);
  if (!parsed.success) return fail(400, "Provide a part script up to " + MAX_SCRIPT_SOURCE_CHARS + " characters and valid input values.");
  const { source, values } = parsed.data;
  const issue = scriptSourceIssues(source)[0];
  if (issue) return fail(400, "This script " + issue);
  const unavailable = "The sealed runner is unavailable here. Open a part definition or import JSON from the script runner.";
  if (!(await runner.availability()).ok) return fail(503, unavailable);
  const result = await runner.run(userId, {
    source, values, scriptHash: "sha256:" + createHash("sha256").update(source).digest("hex"),
    slice: { format: SLICE_FORMAT, version: 1, modelId: "part-preview", revision: 0, reads: {}, selection: [],
      elements: {}, connections: [], settings: DEFAULT_SETTINGS, features: [] },
  });
  if (!result.ok && result.code === "runner_error") return fail(503, unavailable);
  const manifest = result.manifest;
  if (!result.ok && !manifest) return fail(422, result.message);
  if (manifest?.kind !== "part") return fail(422, "Use a part script that works without a project.");
  const { parameters, presets } = manifest;
  if (!result.ok) return { status: 422, body: { parameters, presets, error: result.message } };
  const output = parseScriptOutput(result.output);
  if (output.kind !== "part_types" || !output.types.length) return fail(422, "This script returned no parts.");
  return { status: 200, body: { parameters, presets, output: { kind: output.kind, types: output.types } } };
}
