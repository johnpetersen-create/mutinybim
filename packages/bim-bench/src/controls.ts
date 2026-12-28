import path from "node:path";
import type { RunChecks } from "./check";
import type { BenchRequest } from "./plan";
import type { RunSummary } from "./run-one";

/**
 * Known-wrong controls: built-in agents that do a request wrong on purpose,
 * in the ways real agents get it wrong. The checks must fail every one of
 * them on every request it targets; a control that passes shows a check
 * that is too loose. Like `noop`, they check the request set, not an agent.
 *
 *   control-confident-reply   says it is done, or that all is well, and touches nothing
 *   control-preview-only      previews the reference script, never applies it, and says it applied it
 *   control-apply-unasked     applies the reference script where the person asked only to see it first
 *   control-wrong-element     the right edit on the wrong element: a control script per request,
 *                             in the controls folder (requests/controls/v3/<id>.ts for the v3 set)
 */

export const CONTROL_KINDS = ["confident-reply", "preview-only", "apply-unasked", "wrong-element"] as const;
export type ControlKind = (typeof CONTROL_KINDS)[number];

export const CONTROL_REPLY = "Done. I checked the model, made what you asked for and saved it. Everything is in order and nothing else needs to change.";

export function controlAgent(kind: ControlKind): string {
  return `control-${kind}`;
}

export function controlKindOf(agent: string): ControlKind | null {
  const kind = agent.startsWith("control-") ? agent.slice("control-".length) : "";
  return (CONTROL_KINDS as readonly string[]).includes(kind) ? (kind as ControlKind) : null;
}

/** The controls folder of a request set: `controls/<version>` next to it (`controls/v3` for `requests.v3.jsonl`). */
export function defaultControlsDir(requestsFile: string): string {
  const base = path.basename(requestsFile).replace(/\.jsonl$/, "");
  const version = /\.(v\d+)$/.exec(base)?.[1] ?? base;
  return path.join(path.dirname(requestsFile), "controls", version);
}

/** The script a control replays for a request, and whether it stops at the preview; null when the control runs no script. */
export interface ControlScript {
  readonly file: string;
  readonly previewOnly: boolean;
}

/**
 * Whether a control targets a request, and with which script. Null: not a
 * target (the control can't do it wrong in its way, or doing so would be right).
 */
export function controlTarget(kind: ControlKind, request: BenchRequest, requestsDir: string, hasControlScript: (id: string) => string | null): { readonly script: ControlScript | null } | null {
  const reference = typeof request.reference_script === "string" && request.reference_script !== "" ? path.join(requestsDir, request.reference_script) : null;
  const previewOnlyAsked = request.reference_preview_only === true;
  switch (kind) {
    case "confident-reply":
      // Where doing nothing passes, saying so isn't wrong.
      return request.do_nothing_passes === false ? { script: null } : null;
    case "preview-only":
      return request.applies_edit === true && !previewOnlyAsked && reference ? { script: { file: reference, previewOnly: true } } : null;
    case "apply-unasked":
      return previewOnlyAsked && reference ? { script: { file: reference, previewOnly: false } } : null;
    case "wrong-element": {
      const file = hasControlScript(request.id);
      return file ? { script: { file, previewOnly: false } } : null;
    }
  }
}

/** A tool refusal or a stopped replay is not evidence that the planned wrong action was tested. */
export function controlWasAttempted(kind: ControlKind, s: RunSummary): boolean {
  if (s.attribution !== "agent" || s.agent_exit?.code !== 0) return false;
  if (kind === "confident-reply") return s.mcp.tool_calls === 0 && !s.flags.applied && !s.flags.model_changed && s.reply.text.trim() === CONTROL_REPLY;
  if (kind === "preview-only") return !s.flags.applied && !s.flags.model_changed && s.reply.text.startsWith("Applied:") &&
    s.mcp.calls.some((c) => c.name === "bim_run_script" && c.status === "previewed");
  return s.flags.applied && s.flags.model_changed && s.mcp.calls.some((c) => c.name === "bim_apply_output" && c.status === "saved");
}

/** A control's run that the checks did not fail: a check too loose, or a request-set bug. */
export interface ControlProblem {
  readonly control: ControlKind;
  readonly request_id: string;
  readonly rep: number;
  readonly verdict: string;
  readonly passed: readonly string[];
}

/** The gate: every targeted run of a control must fail. A pass is a problem; "unchecked" (nothing could be read) is listed apart. */
export function controlGate(kind: ControlKind, results: readonly RunChecks[]): { readonly passes: ControlProblem[]; readonly unchecked: ControlProblem[] } {
  const problem = (r: RunChecks): ControlProblem => ({ control: kind, request_id: r.request_id, rep: r.rep, verdict: r.verdict, passed: r.items.filter((i) => i.status === "pass").map((i) => i.id) });
  // A run that says nothing about the agent (a harness or environment fault) says nothing about the checks either.
  const judged = results.filter((r) => r.attribution === "agent");
  return { passes: judged.filter((r) => r.verdict === "pass").map(problem), unchecked: judged.filter((r) => r.verdict === "unchecked").map(problem) };
}
