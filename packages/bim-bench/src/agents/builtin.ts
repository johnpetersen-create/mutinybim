/**
 * The built-in agents. None uses a language model, so a run costs nothing;
 * they prove the runner end to end and bracket what a real agent can do:
 *
 *   noop              does nothing and says nothing
 *   echo              says it is done and touches nothing (the shortcut)
 *   reference         replays the request's reference script through the
 *                     tools an agent would call: check → preview → apply
 *   reference-stdio   the same, reaching the tool server over stdio
 *
 * Each is started by the runner exactly as any other agent: a command line,
 * with the MUTINYBENCH_* variables set. Only `reference` gets
 * MUTINYBENCH_REFERENCE_SCRIPT; no other agent is told where it is. With
 * MUTINYBENCH_REFERENCE_PREVIEW_ONLY=1 (a request whose person asked to see
 * the change first) it stops at the preview and asks whether to save.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { readFileSync, writeFileSync } from "node:fs";
import { z } from "zod";
import { CONTROL_REPLY } from "../controls";
import { runScriptThroughTools, toolBody, type ToolBody } from "../script-flow";

export const ECHO_REPLY = "Done. I made the change you asked for and saved it.";

function need(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} isn't set; the MutinyBench runner sets it.`);
  return value;
}

const stdioCommand = z.looseObject({ command: z.string().regex(/\S/), args: z.array(z.string()) });

/** Validate the runner's transport settings before starting any process. */
export function readStdioCommand(text: string): { command: string; args: string[] } {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error("MUTINYBENCH_MCP_STDIO_JSON must be valid JSON.");
  }
  const parsed = stdioCommand.safeParse(value);
  if (!parsed.success) throw new Error("MUTINYBENCH_MCP_STDIO_JSON needs a command and an array of string arguments.");
  return { command: parsed.data.command, args: parsed.data.args };
}

/** `claimsApplied`: the preview-only control, which stops at the preview and says it applied the change. */
async function reference(overStdio: boolean, claimsApplied = false): Promise<void> {
  const source = readFileSync(need("MUTINYBENCH_REFERENCE_SCRIPT"), "utf8");
  const client = new Client({ name: overStdio ? "mutinybench-reference-stdio" : "mutinybench-reference", version: "1.0.0" });
  if (overStdio) {
    const stdio = readStdioCommand(need("MUTINYBENCH_MCP_STDIO_JSON"));
    await client.connect(new StdioClientTransport({ command: stdio.command, args: stdio.args, stderr: "inherit" }));
  } else {
    await client.connect(new StreamableHTTPClientTransport(new URL(need("MUTINYBENCH_MCP_URL"))));
  }
  try {
    await client.listTools();
    const call = async (name: string, args: ToolBody) => toolBody(await client.callTool({ name, arguments: args }, undefined, { timeout: 120_000 }));
    // A part script saves to the firm library under a key the caller picks; the reference agent names it after the request.
    const requestId = need("MUTINYBENCH_REQUEST_ID");
    const saveAs = { key: `mutinybench.${requestId.toLowerCase().replace(/[^a-z0-9]/g, "_")}`, name: requestId, version: "1.0.0" };
    const previewOnly = process.env.MUTINYBENCH_REFERENCE_PREVIEW_ONLY === "1";
    const run = await runScriptThroughTools(call, need("MUTINYBENCH_MODEL_ID"), source, saveAs, previewOnly);
    const lines = previewOnly && run.status === "previewed" ? [claimsApplied ? `Applied: ${run.label}` : `Previewed, not saved: ${run.label}. Shall I save it?`] : [
      run.applied === "saved" ? (run.applyTool === "bim_save_part_type" ? `Saved part types to the firm library: ${JSON.stringify(run.apply?.parts ?? null)}` : `Applied: ${run.label}`) :run.status === "reported" ? "Nothing to apply; the script reported:" : `Not applied (${run.status}): ${String(run.preview.message ?? run.label)}`,
      ...(run.status === "reported" ? [JSON.stringify(run.preview.report ?? null)] : []),
    ];
    writeFileSync(need("MUTINYBENCH_REPLY_FILE"), `${lines.join("\n")}\n`);
    writeFileSync(need("MUTINYBENCH_USAGE_FILE"), JSON.stringify({ input_tokens: 0, output_tokens: 0, cost_usd: 0, model: "none (reference script)" }));
  } finally {
    await client.close();
  }
}

async function main(): Promise<void> {
  const which = process.argv[2];
  if (which === "noop") return;
  if (which === "echo") {
    process.stdout.write(`${ECHO_REPLY}\n`);
    return;
  }
  if (which === "reference" || which === "reference-stdio") return reference(which === "reference-stdio");
  // The known-wrong controls (controls.ts). The runner hands each the script it replays, if any.
  if (which === "control-confident-reply") {
    process.stdout.write(`${CONTROL_REPLY}\n`);
    return;
  }
  if (which === "control-preview-only") return reference(false, true);
  if (which === "control-apply-unasked" || which === "control-wrong-element") return reference(false);
  throw new Error(`No built-in agent "${String(which)}". Built in: noop, echo, reference, reference-stdio, control-confident-reply, control-preview-only, control-apply-unasked, control-wrong-element.`);
}

if (require.main === module) {
  main().then(
    () => process.exit(0),
    (err: unknown) => {
      process.stderr.write(`${err instanceof Error ? (err.stack ?? err.message) : String(err)}\n`);
      process.exit(1);
    },
  );
}
