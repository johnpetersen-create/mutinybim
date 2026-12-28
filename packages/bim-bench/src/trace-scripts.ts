import type { CallFact } from "./check";

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

const project = (args: Record<string, unknown>) => args.project_id ?? "local";
const scopeOf = (args: Record<string, unknown>) => JSON.stringify([project(args), args.model_id ?? null, args.base_revision ?? null, args.output_hash, args.level ?? null, args.zone ?? null]);
const cachedKey = (args: Record<string, unknown>, id: string) => JSON.stringify([project(args), id]);

/** Same literal, ordered replacement rules as the MCP script cache. */
function replaceSource(source: string, changes: unknown): string | null {
  if (changes === undefined) return source;
  if (!Array.isArray(changes)) return null;
  let text = source;
  for (const change of changes) {
    const { old, new: next, all } = record(change);
    if (typeof old !== "string" || old === "" || typeof next !== "string" || old === next) return null;
    const pieces = text.split(old);
    if (pieces.length === 1 || (pieces.length > 2 && all !== true)) return null;
    text = pieces.join(next);
  }
  return text;
}

const startOf = (call: CallFact) => call.start_order ?? call.seq;
const endOf = (call: CallFact) => call.end_order ?? call.seq;

/** Recover only the effective sources that a successful apply landed, not drafts or refused applies. */
export function appliedScriptTexts(calls: readonly CallFact[]): { texts: string[]; missing: boolean } {
  const sources = new Map<string, { source: string; at: number }>();
  const previews: { args: Record<string, unknown>; source: string | null; at: number }[] = [];
  const texts: string[] = [];
  let missing = false;
  for (const call of [...calls].sort((a, b) => startOf(a) - startOf(b))) {
    const { name, result } = call;
    if (name !== "bim_check_output" && name !== "bim_run_script" && name !== "bim_apply_output") continue;
    const args = record(call.arguments);
    const script = record(args.script);
    const id = typeof script.id === "string" ? script.id : null;
    const kept = id === null ? undefined : sources.get(cachedKey(args, id));
    const source = typeof script.source === "string" ? script.source : kept && kept.at <= startOf(call) ? replaceSource(kept.source, script.replace) : null;
    const response = record(result);
    if (call.is_error === true) continue;

    if (name === "bim_apply_output") {
      if (call.status !== "saved") {
        if (call.status === null) missing = true;
        continue;
      }
      // An inline apply carries its own source. A kept id must match the
      // earlier, applicable preview for this output, scope and script.
      if (typeof script.source === "string") {
        texts.push(script.source);
        continue;
      }
      const matching = typeof args.output_hash === "string" && args.output === undefined ? previews.filter((p) => {
        if (p.at > startOf(call) || scopeOf(p.args) !== scopeOf(args)) return false;
        const expected = record(p.args.script);
        return (id === null || expected.id === id) &&
          (script.key === undefined || (expected.key === script.key && expected.version === script.version));
      }) : [];
      const resolved = new Set(matching.map((p) => p.source ?? source));
      if (resolved.size === 1 && !resolved.has(null)) texts.push([...resolved][0] as string);
      else missing = true;
      continue;
    }

    // Even a refused source can be kept for repair. A failed replacement
    // returns the old id, however, and must never overwrite that old version.
    const returned = response.script_id;
    if (typeof returned === "string" && source !== null && (id !== returned || script.replace === undefined)) {
      const key = cachedKey(args, returned);
      const old = sources.get(key);
      if (!old || endOf(call) < old.at) sources.set(key, { source, at: endOf(call) });
    }
    const apply = record(response.apply_with);
    const previewArgs = record(apply.args);
    if (name === "bim_run_script" && call.status === "previewed" && (apply.tool === undefined || apply.tool === "bim_apply_output") && typeof previewArgs.output_hash === "string") {
      const offeredScript = record(previewArgs.script);
      previews.push({
        args: { ...previewArgs, ...(offeredScript.id === undefined && typeof returned === "string" ? { script: { ...offeredScript, id: returned } } : {}) },
        source: typeof offeredScript.source === "string" ? offeredScript.source : source,
        at: endOf(call),
      });
    }
  }
  return { texts, missing };
}
