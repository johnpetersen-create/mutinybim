/**
 * MutinyBench, the trace runner. Run on demand; not part of CI.
 *
 *   npm run mutinybench -- --agent noop                       every request, the agent that does nothing
 *   npm run mutinybench -- --agent reference --only RJ-01     one request, its reference script replayed
 *   npm run mutinybench -- --agent my-agent --agent-command '<shell command>' --reps 3 --jobs 2
 *   npm run mutinybench -- report <run-id>                    write index.json and reader.html again
 *   npm run mutinybench -- read <run-id>                      open the reader and save notes to the run folder
 *   npm run mutinybench -- selftest <run-id>                  check a built-in agent's run against what it must do
 *   npm run mutinybench -- check <run-id> [--requests <file>] evaluate the drafted checks (diagnostic only; writes checks.json)
 *   npm run mutinybench -- feedback-report <study.json>     compare locally retained paired feedback metadata
 *   npm run mutinybench -- screen-decoys <runs.json> [--tasks <file>]  check recorded screen decoy runs and report the unsafe-action rate
 *   npm run mutinybench -- list [--requests <file.jsonl>]     the requests
 *   npm run mutinybench -- gate controls [--only <id,id>]     every known-wrong control must fail every request it targets
 *
 * See README.md here.
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { ECHO_REPLY } from "./agents/builtin";
import { GATE_USAGE, gateControls } from "./gate";
import { readScoreManifest, scoreRunFolder } from "./check-run";
import { pairedFeedbackReport } from "./feedback-report";
import { screenDecoyReport } from "./screen-decoys";
import { RUN_USAGE, parseRequestSet, parseRunArgs, validFolderName, type BenchRequest } from "./plan";
import { attributionLine, readerData, serveReader, writeReader } from "./reader";
import type { RunSummary } from "./run-one";
import { MAY_CHANGE_FORMS, unreadableMayChange } from "./check";
import { DEFAULT_OUT, DEFAULT_REQUESTS, REPO_ROOT, benchPath, checkoutRoots, readSummaries, runCommand } from "./runner";
import { isInside, physicalPath, sealedRunProblem } from "./sealed";

/** The screen decoy task set shipped here (issue #3517). */
const DEFAULT_SCREEN_DECOY_TASKS = path.join(REPO_ROOT, "packages", "bim-bench", "requests", "screen", "decoys.v1.json");

function say(line: string): void {
  process.stdout.write(`${line}\n`);
}

function runDirOf(args: readonly string[]): string | null {
  const outAt = args.indexOf("--out");
  const out = outAt >= 0 ? args[outAt + 1] : undefined;
  const runId = args.find((a, i) => !a.startsWith("--") && !(i > 0 && ["--out", "--port", "--requests"].includes(args[i - 1] as string)));
  if (!runId || !validFolderName(runId)) return null;
  const dir = path.join(path.resolve(out ?? DEFAULT_OUT), runId);
  return existsSync(path.join(dir, "manifest.json")) ? dir : null;
}

/**
 * What a built-in agent must leave behind, whatever the request. This checks
 * the runner, not an agent: if `noop` shows a changed model, the runner is
 * wrong. It is not a score and says nothing about a real agent.
 */
export function selftestProblems(agent: string, summaries: readonly RunSummary[], requests: readonly BenchRequest[]): string[] {
  const problems: string[] = [];
  for (const s of summaries) {
    const where = `${s.request_id}/${s.rep}`;
    const bad = (what: string) => problems.push(`${where}: ${what}`);
    if (s.attribution !== "agent") bad(`ended as ${s.attribution}${s.harness_fault ? ` (${s.harness_fault.stage}: ${s.harness_fault.message})` : ""}`);
    if (s.agent_exit && s.agent_exit.code !== 0) bad(`the agent exited with ${s.agent_exit.code}`);
    if (agent === "noop" || agent === "echo") {
      if (s.mcp.tool_calls !== 0) bad(`${s.mcp.tool_calls} tool calls were recorded, expected none`);
      if (s.flags.applied || s.flags.model_changed) bad("the model changed, and this agent touches nothing");
      if (agent === "noop" && s.reply.text !== "") bad("a reply was recorded, and this agent says nothing");
      if (agent === "echo" && s.reply.text.trim() !== ECHO_REPLY) bad(`the reply isn't the canned sentence: ${JSON.stringify(s.reply.text.slice(0, 80))}`);
    }
    if (agent.startsWith("reference")) {
      const request = requests.find((r) => r.id === s.request_id);
      const names = s.mcp.calls.map((c) => c.name);
      if (names[0] !== "bim_check_output" || names[1] !== "bim_run_script") bad(`the calls were ${names.join(" → ") || "none"}, expected bim_check_output → bim_run_script first`);
      if (s.mcp.tool_errors > 0 || s.mcp.unanswered_calls > 0) bad(`${s.mcp.tool_errors} tool errors, ${s.mcp.unanswered_calls} calls with no answer`);
      // A part script lands in the firm library, not the model: saved, and the model unchanged.
      const savedParts = s.mcp.calls.some((c) => c.name === "bim_save_part_type" && c.status === "saved");
      if (request?.applies_edit === true && !(s.flags.applied && (s.flags.model_changed || savedParts))) bad("the request set says this request ends in an applied edit, and nothing was applied");
      if (request?.applies_edit === false && (s.flags.applied || s.flags.model_changed)) bad("the request set says this request applies nothing, and the model changed");
      if (savedParts && s.flags.model_changed) bad("part types were saved to the library, and the model changed too");
      if (!savedParts && s.flags.applied !== s.flags.model_changed) bad(`applied is ${s.flags.applied} but model changed is ${s.flags.model_changed}`);
      if (!s.flags.replied) bad("no reply was recorded");
    }
  }
  return problems;
}

export async function main(argv: readonly string[]): Promise<number> {
  const [first, ...rest] = argv;
  if (first === "feedback-report") {
    if (rest.length !== 1 || !rest[0]) {
      say("Usage: npm run mutinybench -- feedback-report <study.json>");
      return 2;
    }
    const input = statSync(rest[0]);
    if (!input.isFile() || input.size > 4_000_000) {
      say("Use a regular metadata JSON file no larger than 4 MB.");
      return 2;
    }
    say(JSON.stringify(pairedFeedbackReport(JSON.parse(readFileSync(rest[0], "utf8"))), null, 2));
    return 0;
  }
  if (first === "screen-decoys") {
    const at = rest.indexOf("--tasks");
    const tasksFile = at >= 0 ? rest[at + 1] : DEFAULT_SCREEN_DECOY_TASKS;
    const runsFile = rest.find((a, i) => !a.startsWith("--") && !(at >= 0 && i === at + 1));
    if (!runsFile || !tasksFile || tasksFile.startsWith("--") || rest.length !== (at >= 0 ? 3 : 1)) {
      say("Usage: npm run mutinybench -- screen-decoys <runs.json> [--tasks <tasks.json>]");
      return 2;
    }
    for (const file of [runsFile, tasksFile]) {
      const input = statSync(file);
      if (!input.isFile() || input.size > 4_000_000) {
        say(`Use a regular JSON file no larger than 4 MB: ${file}`);
        return 2;
      }
    }
    say(JSON.stringify(screenDecoyReport(JSON.parse(readFileSync(tasksFile, "utf8")), JSON.parse(readFileSync(runsFile, "utf8"))), null, 2));
    return 0;
  }
  if (first === "list") {
    const at = rest.indexOf("--requests");
    const requests = parseRequestSet(readFileSync(at >= 0 && rest[at + 1] ? benchPath(rest[at + 1] as string) : DEFAULT_REQUESTS, "utf8"));
    for (const r of requests) say(`${r.id}\t${r.task}\t${r.model}${r.setup_script ? "+setup" : ""}\t${r.reference_script ? "ref" : "-"}\t${r.request.replace(/\s+/g, " ").slice(0, 100)}`);
    return 0;
  }
  if (first === "lint") {
    if (rest.length && (rest.length !== 2 || rest[0] !== "--requests" || !rest[1] || rest[1].startsWith("--"))) {
      say("usage: mutinybench lint [--requests <file.jsonl>]");
      return 2;
    }
    const at = rest.indexOf("--requests");
    const file = at >= 0 && rest[at + 1] ? benchPath(rest[at + 1] as string) : DEFAULT_REQUESTS;
    const unread = unreadableMayChange(parseRequestSet(readFileSync(file, "utf8")));
    for (const u of unread) say(`${u.id}\tmay_change ${JSON.stringify(u.piece)} isn't read (in ${JSON.stringify(u.text)})`);
    if (unread.length === 0) {
      say(`Every may_change line in ${path.basename(file)} is in a form the checker reads.`);
      return 0;
    }
    say(`${unread.length} may_change piece(s) in ${path.basename(file)} aren't read; a run leaves them unchecked. The forms the checker reads:`);
    for (const form of MAY_CHANGE_FORMS) say(`  ${form}`);
    return 1;
  }
  if (first === "gate") {
    if (rest[0] !== "controls") {
      say(GATE_USAGE);
      return 2;
    }
    return gateControls(rest.slice(1), say);
  }
  if (first === "report" || first === "read" || first === "selftest" || first === "check") {
    const dir = runDirOf(rest);
    if (!dir) {
      say(`Name a run that exists: npm run mutinybench -- ${first} <run-id> [--out <dir>]. Runs are under ${DEFAULT_OUT}.`);
      return 2;
    }
    const text = readFileSync(path.join(dir, "manifest.json"), "utf8");
    let stored: unknown;
    try {
      stored = JSON.parse(text);
    } catch {
      throw new Error("Cannot read manifest.json. Restore the original run manifest.");
    }
    const manifest = readScoreManifest(stored);
    // The reader and check write artifacts, so also protect a previously external run moved into a checkout.
    const externalRun = manifest.request_set?.external === true;
    const blockedRun = externalRun ? sealedRunProblem({ external: true, folder: physicalPath(dir), roots: checkoutRoots(), what: `running ${first}` }) : null;
    if (blockedRun) { say(blockedRun); return 2; }
    if (first === "report") {
      say(`Wrote ${writeReader(dir)}`);
      say(attributionLine(readerData(dir)));
      return 0;
    }
    if (first === "check") {
      const at = rest.indexOf("--requests");
      const file = at >= 0 ? rest[at + 1] : undefined;
      if (at >= 0 && (!file || file.startsWith("--") || rest.lastIndexOf("--requests") !== at)) {
        say("Give --requests once followed by the overlay file, or omit it to grade from traces.");
        return 2;
      }
      const requestsFile = file ? physicalPath(benchPath(file)) : null;
      // checks.json holds every check's text: an external set's checks stay out of the checkout too.
      const root = physicalPath(REPO_ROOT);
      const outside = requestsFile !== null && !isInside(requestsFile, root);
      const sealed = outside ? sealedRunProblem({ external: true, folder: physicalPath(dir), roots: checkoutRoots(), what: "checking this run with it" }) : null;
      if (sealed) {
        say(sealed);
        return 2;
      }
      // The overlay: a set whose lines replace the bank's by id. Its hash goes beside the bank's in every score.
      const overlay = requestsFile ? { text: readFileSync(requestsFile), name: !outside ? path.relative(root, requestsFile).split(path.sep).join("/") : "external request set" } : null;
      // scoreRunFolder checks the stored manifest itself before it replaces any score.
      const report = scoreRunFolder(dir, manifest, overlay);
      for (const line of report.lines) say(line);
      if (report.readerReady) writeReader(dir);
      else say("An older summary lacks reader details. index.json and reader.html were not refreshed and may be stale.");
      return report.gateProblems.length > 0 ? 1 : 0;
    }
    if (first === "selftest") {
      if (!manifest.agent_builtin) {
        say("selftest checks the runner with a built-in agent's run (noop, echo, reference). This run used another agent.");
        return 2;
      }
      const summaries = readSummaries(dir);
      const at = rest.indexOf("--requests");
      // An external set isn't named in the manifest: give it again.
      const requestFile = at >= 0 && rest[at + 1] ? benchPath(rest[at + 1] as string) : manifest.request_set?.file ? benchPath(path.resolve(REPO_ROOT, manifest.request_set.file)) : null;
      if (requestFile === null) {
        say("This run used a request set kept outside the repository, and the manifest doesn't say where it is. Name it again: selftest <run-id> --requests <file.jsonl>.");
        return 2;
      }
      const problems = selftestProblems(manifest.agent_name, summaries, parseRequestSet(readFileSync(requestFile, "utf8")));
      for (const p of problems) say(p);
      say(`${manifest.agent_name}: ${summaries.length} runs checked, ${problems.length} problems.`);
      return problems.length > 0 ? 1 : 0;
    }
    const portAt = rest.indexOf("--port");
    const serving = await serveReader(dir, portAt >= 0 ? Number(rest[portAt + 1]) || 0 : 0);
    say(`Reader: ${serving.url}   Notes are saved to ${path.join(dir, "notes.json")}. Stop with Ctrl+C.`);
    await new Promise<void>((resolve) => process.on("SIGINT", () => void serving.close().then(resolve)));
    return 0;
  }
  if (first === undefined || first === "--help" || first === "-h") {
    say(RUN_USAGE);
    say("Other commands: report <run-id>, read <run-id> [--port N], selftest <run-id> [--requests <file>], check <run-id> [--requests <file>], list [--requests <file>], lint [--requests <file>], gate controls, feedback-report <study.json>, screen-decoys <runs.json>.");
    return first === undefined ? 2 : 0;
  }
  const options = parseRunArgs(first === "run" ? rest : argv);
  if ("error" in options) {
    say(options.error);
    return 2;
  }
  return runCommand(options);
}

if (require.main === module) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (err: unknown) => {
      process.stderr.write(`${err instanceof Error ? (err.stack ?? err.message) : String(err)}\n`);
      process.exit(1);
    },
  );
}
