import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { checkChangeRules } from "./change-preflight";
import { checkRunFolder } from "./check-run";
import { CONTROL_KINDS, controlAgent, controlGate, controlTarget, controlWasAttempted, defaultControlsDir, type ControlKind, type ControlProblem } from "./controls";
import { parseRequestSet, parseRunArgs, selectRequests, type RunOptions } from "./plan";
import { DEFAULT_OUT, DEFAULT_REQUESTS, readSummaries, runCommand } from "./runner";
import { physicalPath } from "./sealed";

/**
 * `gate controls`: runs every known-wrong control (controls.ts) on the
 * requests it targets, checks the runs, and fails when any control passes
 * any request. Each control's runs go to their own run folder,
 * `<out>/<gate-id>-<control>`, and can be read like any other.
 */

export const GATE_USAGE =
  "usage: npm run mutinybench -- gate controls [--controls <dir>] [--only <id,id>] [--task <task,task>] [--kinds <kind,kind>] [--requests <file.jsonl>] [--requests-label <text>] [--out <dir>] [--run-id <gate-id>] [--jobs N] [--time-limit <seconds>]";

function stamp(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

export async function gateControls(argv: readonly string[], log: (line: string) => void): Promise<number> {
  const rest = [...argv];
  let kinds: ControlKind[] = [...CONTROL_KINDS];
  const at = rest.indexOf("--kinds");
  if (at >= 0) {
    const named = (rest[at + 1] ?? "").split(",").map((s) => s.trim()).filter(Boolean);
    const unknown = named.filter((k) => !(CONTROL_KINDS as readonly string[]).includes(k));
    if (named.length === 0 || unknown.length > 0) {
      log(`--kinds names controls: ${CONTROL_KINDS.join(", ")}. ${GATE_USAGE}`);
      return 2;
    }
    kinds = [...new Set(named)] as ControlKind[];
    rest.splice(at, 2);
  }
  const parsed = parseRunArgs(["--agent", "noop", ...rest]);
  if ("error" in parsed) {
    log(parsed.error.replace(/usage: .*$/, GATE_USAGE));
    return 2;
  }
  const gateId = parsed.runId ?? `controls-${stamp(new Date())}`;
  const outDir = path.resolve(parsed.out ?? DEFAULT_OUT);
  const requestsFile = physicalPath(parsed.requests ?? DEFAULT_REQUESTS);
  const text = readFileSync(requestsFile, "utf8");
  const bank = parseRequestSet(text);
  if (!checkChangeRules(text, bank, log)) return 2;
  const selected = selectRequests(bank, parsed);
  const controlsDir = path.resolve(parsed.controls ?? defaultControlsDir(requestsFile));
  const scriptOf = (id: string) => {
    const file = path.join(controlsDir, `${id}.ts`);
    return existsSync(file) ? file : null;
  };
  const passes: ControlProblem[] = [];
  let targets = 0;
  let unresolved = 0;
  for (const kind of kinds) {
    const ids = selected.filter((r) => controlTarget(kind, r, path.dirname(requestsFile), scriptOf) !== null).map((r) => r.id);
    if (ids.length === 0) { log(`${kind}: no applicable control for the selection`); continue; }
    targets += ids.length;
    const options: RunOptions = { ...parsed, agent: controlAgent(kind), agentCommand: null, runId: `${gateId}-${kind}`, repeat: 1 };
    log(`— control ${kind}`);
    const code = await runCommand(options, log);
    if (code === 2) { unresolved += ids.length; log(`${kind}: run refused, nothing verified`); continue; }
    const runDir = path.join(outDir, options.runId!);
    const results = checkRunFolder(runDir, { requests: null, requestsLabel: null });
    const attempted = new Set(readSummaries(runDir).filter((s) => s.rep === 1 && controlWasAttempted(kind, s)).map((s) => s.request_id));
    const expected = new Set(ids);
    const byId = new Map(results.filter((r) => expected.has(r.request_id) && r.rep === 1).map((r) => [r.request_id, r]));
    const judged = [...byId.values()].filter((r) => attempted.has(r.request_id) && r.verdict !== "unchecked");
    const gate = controlGate(kind, judged);
    passes.push(...gate.passes);
    unresolved += ids.length - judged.length;
    log(`${kind}: ${judged.length - gate.passes.length} rejected, ${gate.passes.length} passed, ${ids.length - judged.length} not verified`);
  }
  for (const p of passes) log(`GATE ${p.control} passes ${p.request_id}: the checks that passed were ${p.passed.join(", ") || "none"}. A check is too loose, or the request set is wrong.`);
  if (targets === 0) { log("No controls ran. Select requests with applicable controls."); return 2; }
  log(`Gate controls (${gateId}): ${targets - passes.length - unresolved}/${targets} rejected, ${passes.length} passed, ${unresolved} not verified.`);
  return passes.length > 0 || unresolved > 0 ? 1 : 0;
}
