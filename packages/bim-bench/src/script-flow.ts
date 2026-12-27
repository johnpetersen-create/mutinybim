/**
 * One script through the core tools, the way an agent does it:
 * bim_check_output → bim_run_script (a preview) → bim_apply_output.
 * Used to seed a model with a setup script and by the built-in reference
 * agent. It needs only a way to call a tool, so it imports nothing heavy.
 */

import { z } from "zod";

export type ToolBody = Record<string, unknown>;
export type CallTool = (name: string, args: ToolBody) => Promise<ToolBody>;

const toolReply = z.looseObject({ content: z.array(z.unknown()) });
const textBlock = z.looseObject({ text: z.string() });
const applyWith = z.looseObject({ tool: z.string().min(1).optional(), args: z.looseObject({}) });
const toolFields = z.looseObject({
  status: z.string().optional(),
  label: z.string().nullish(),
  apply_with: applyWith.nullish(),
  findings: z.array(z.unknown()).optional(),
});

/** A tool answer's first text block: parsed when it is JSON, else `{ message }`. */
export function toolBody(result: unknown): ToolBody {
  const reply = toolReply.safeParse(result);
  const block = textBlock.safeParse(reply.success ? reply.data.content[0] : undefined);
  const text = block.success ? block.data.text : "";
  if (!text.trimStart().startsWith("{")) return { message: text };
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { message: text };
  }
  const parsed = toolFields.safeParse(value);
  if (!parsed.success) throw new Error("The MCP tool reply has invalid script results or apply instructions.");
  return parsed.data;
}

/** The `reads` a script declares in its defineScript call, as plain JSON (the server checks them). */
export function declaredReads(source: string): unknown {
  const m = /reads:\s*(\{[^}]*\})/.exec(source);
  if (!m?.[1]) throw new Error("The script declares no reads ({ levels: true } at least).");
  return JSON.parse(m[1].replace(/([{,]\s*)(\w+)\s*:/g, '$1"$2":'));
}

export interface ScriptFlowResult {
  readonly findings: readonly unknown[];
  /** The preview's status: "previewed", "reported" (no edits, only reports), "stopped", "has_issues"... */
  readonly status: string;
  readonly label: string;
  readonly preview: ToolBody;
  /** The apply's status ("saved") when the preview could be applied; null when nothing was applied. */
  readonly applied: string | null;
  /** The tool that landed it: bim_apply_output (edits to the model) or bim_save_part_type (part types to the firm library). */
  readonly applyTool: string | null;
  readonly apply: ToolBody | null;
}

/** The library entry a part script is saved under when the preview leaves `save_as` for the caller to fill. */
export interface SaveAs {
  readonly key: string;
  readonly name: string;
  readonly version: string;
}

/**
 * The call that lands a preview, as an agent makes it: the tool `apply_with`
 * names (bim_apply_output by default) with its args unchanged, except that a
 * part script's `save_as` placeholder is filled in. Null when nothing can land.
 */
export function landingCall(preview: ToolBody, saveAs: SaveAs | null): { readonly tool: string; readonly args: ToolBody } | null {
  if (preview.status !== "previewed") return null;
  const parsed = applyWith.safeParse(preview.apply_with);
  if (!parsed.success) return null;
  const tool = parsed.data.tool ?? "bim_apply_output";
  const args = { ...parsed.data.args };
  if (args.save_as !== undefined && saveAs) args.save_as = { ...saveAs };
  return { tool, args };
}

/** `previewOnly`: stop at the preview, as an agent does when the person asked to see it before it is saved. */
export async function runScriptThroughTools(call: CallTool, modelId: string, source: string, saveAs: SaveAs | null = null, previewOnly = false): Promise<ScriptFlowResult> {
  const script = { source, reads: declaredReads(source) };
  const checked = await call("bim_check_output", { script });
  const findings = Array.isArray(checked.findings) ? (checked.findings as unknown[]) : [];
  const preview = await call("bim_run_script", { model_id: modelId, script });
  const status = String(preview.status ?? "");
  const landing = previewOnly ? null : landingCall(preview, saveAs);
  const apply = landing ? await call(landing.tool, landing.args) : null;
  return { findings, status, label: String(preview.label ?? ""), preview, applied: apply ? String(apply.status ?? "") : null, applyTool: landing?.tool ?? null, apply };
}
