import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import * as screen from "./screen-session.mjs";

const here = fileURLToPath(new URL(".", import.meta.url));
const root = fileURLToPath(new URL("../../../", import.meta.url));
const bounds = {
  SaveRetry: "Two clients, two keys, two command payloads, one failover, one durable log, up to three journal entries including mutants.",
  ApprovalApply: "One preview, two branches, two people, two output identities and two attempts, up to two revisions per branch.",
  [screen.moduleName]: screen.bounds,
};
const modelAssumptions = {
  SaveRetry: [
    "Batches append atomically and carry the generation used for the lease fence.",
    "Fresh digest-bearing save keys only. A refusal has no durable edit.",
    "No database, network, authorization, history trimming, or eventual progress claim.",
  ],
  ApprovalApply: [
    "The person approves an exact branch, output identity, requester and base revision.",
    "An accepted apply rechecks the branch revision at the atomic durable boundary.",
    "This is the desired contract. The production deferred approval binding and transaction behavior are not proved to implement it.",
  ],
  [screen.moduleName]: screen.assumptions,
};
const modelIds = { SaveRetry: "save-retry-model", ApprovalApply: "approval-apply-model", [screen.moduleName]: screen.assertionId };
const saveInvariants = ["UniqueKeys", "Fenced", "DurableBeforeSave", "SavedPayloadMatches"];
const approvalInvariants = ["HumanApproved", "ExactIntent", "CurrentPreview", "AtMostOneLanding"];
const saveMutants = [
  ["duplicate", "UniqueKeys"],
  ["unfenced", "Fenced"],
  ["early-ack", "DurableBeforeSave"],
  ["wrong-payload", "SavedPayloadMatches"],
];
const approvalMutants = [
  ["no-human", "HumanApproved"],
  ["wrong-branch", "ExactIntent"],
  ["summary-only", "ExactIntent"],
  ["no-final-fence", "CurrentPreview"],
  ["no-final-fence", "AtMostOneLanding"],
];
const witnesses = [
  "WitnessCrashRetry",
  "WitnessDurableReplay",
  "WitnessConflict",
  "WitnessTwoRevisions",
];

function command(binary, args, options = {}) {
  const result = spawnSync(binary, args, { cwd: root, encoding: "utf8", maxBuffer: 8 * 1024 * 1024, timeout: 120_000, ...options });
  if (result.error) throw result.error;
  if (result.status === null) throw new Error(binary + " stopped with signal " + result.signal);
  return { code: result.status, stdout: result.stdout, stderr: result.stderr };
}

function sha(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function artifact(out, path) {
  return { path, sha256: sha(join(out, path)) };
}

// TLC 1.7.4 emits the named event projection in each trace state. Only
// this fixed tuple is read, and only from a checker run of our model.
function readEvents(log) {
  const states = log.split(/\r?\n(?=State \d+:)/).slice(1);
  if (!states.length) throw new Error("TLC gave no state trace");
  return states.map((state, index) => {
    const event = state.match(/(?:^|\r?\n)\/\\ event = <<([^\r\n]+)>>/u);
    if (!event) throw new Error("State " + (index + 1) + " is missing the event tuple");
    const step = JSON.parse("[" + event[1] + "]");
    if (!Array.isArray(step) || step.length !== 7) throw new Error("unexpected event tuple from TLC");
    return step;
  });
}

function runTlc(out, jar, module, label, mutant, invariants, expected) {
  const dir = join(out, label);
  mkdirSync(dir);
  const modelPath = module + ".tla";
  const configPath = module + ".cfg";
  copyFileSync(join(here, "models", modelPath), join(dir, modelPath));
  writeFileSync(join(dir, configPath), [
    "SPECIFICATION Spec",
    "CHECK_DEADLOCK FALSE",
    'CONSTANT Mutant = "' + mutant + '"',
    "INVARIANTS " + invariants.join(" "),
    "",
  ].join("\n"));
  const run = command("java", ["-XX:+UseParallelGC", "-Xmx1g", "-jar", jar, "-workers", "1", "-config", configPath, module], { cwd: dir });
  const log = run.stdout + run.stderr;
  writeFileSync(join(dir, "tlc.log"), log);
  const version = log.match(/^TLC2 Version ([^\r\n]+)/mu)?.[1];
  if (!version) throw new Error(label + ": TLC did not identify itself");
  if (expected) {
    // Exit 12 is an invariant violation. Reject parser errors, timeouts,
    // unrelated invariants and missing traces, even for an expected failure.
    if (run.code !== 12 || !log.includes("Invariant " + expected + " is violated.") || !log.includes("State 1: <Initial predicate>")) {
      throw new Error(label + ": TLC did not identify a trace for the expected " + expected + " violation; see " + dir);
    }
  } else if (run.code !== 0 || !log.includes("Model checking completed. No error has been found.") || !log.includes("0 states left on queue.")) {
    throw new Error(label + ": TLC did not complete successfully; see " + dir);
  }
  const states = log.match(/(\d+) distinct states found/u)?.[1];
  if (!states || Number(states) < 2) throw new Error(label + ": no meaningful exploration");
  return {
    version, states: Number(states), log,
    files: [modelPath, configPath, "tlc.log"].map(file => artifact(out, label + "/" + file)),
  };
}

function checkModel(out, jar, item, module, invariants, mutants, extras = []) {
  const accepted = runTlc(out, jar, module, module + "-model", "none", invariants);
  const negatives = mutants.map(([mutant, invariant]) => runTlc(out, jar, module, module + "-" + mutant + "-" + invariant, mutant, [invariant], invariant));
  const controls = extras.map(invariant => runTlc(out, jar, module, module + "-" + invariant, "none", [invariant], invariant));
  return {
    item,
    id: modelIds[module],
    method: "model-checked",
    outcome: "pass",
    scope: bounds[module] + " TLC checked " + accepted.states + " distinct states and detected " + negatives.length + " broken-rule controls.",
    assumptions: [...modelAssumptions[module], "TLC JAR SHA-256 " + sha(jar) + "."],
    tool: { name: "TLC", version: accepted.version },
    artifacts: [accepted, ...negatives, ...controls].flatMap(result => result.files),
  };
}

function checkReplay(out, jar) {
  copyFileSync(join(here, "replay.mts"), join(out, "replay.mts"));
  let version;
  const results = witnesses.map(name => {
    const result = runTlc(out, jar, "SaveRetry", name, "none", [name], name);
    version = result.version;
    const file = name + "/trace.json";
    const events = readEvents(result.log);
    writeFileSync(join(out, file), JSON.stringify(events, null, 2) + "\n");
    const run = command(process.execPath, ["--import", "tsx", join(here, "replay.mts"), join(out, file)]);
    const replayLog = name + "/replay.log";
    writeFileSync(join(out, replayLog), run.stdout + run.stderr);
    if (run.code !== 0) throw new Error(name + ": witness disagreed with the implementation; see " + join(out, replayLog));
    const replay = JSON.parse(run.stdout);
    if (replay.steps !== events.length || !Number.isInteger(replay.finalRevision) || !Number.isInteger(replay.writes)) {
      throw new Error(name + ": no replay evidence");
    }
    return [...result.files, artifact(out, file), artifact(out, replayLog)];
  });
  const firstWitness = JSON.parse(readFileSync(join(out, witnesses[0], "trace.json"), "utf8"));
  firstWitness.at(-1)[5] += 1; // Same legal operations, but an intentionally false expected saved revision.
  const wrongRevision = "wrong-expected-revision.json";
  const wrongLog = "wrong-expected-revision.log";
  writeFileSync(join(out, wrongRevision), JSON.stringify(firstWitness, null, 2) + "\n");
  const broken = command(process.execPath, ["--import", "tsx", join(here, "replay.mts"), join(out, wrongRevision)]);
  writeFileSync(join(out, wrongLog), broken.stdout + broken.stderr);
  if (broken.code !== 1 || !broken.stderr.includes("different committed revision")) {
    throw new Error("the replay did not reject an intentionally false saved revision");
  }
  return {
    item: 2,
    id: "save-retry-typescript-replay",
    method: "implementation-tested",
    outcome: "pass",
    scope: witnesses.length + " TLC-generated schedules replayed through the real Sequencer and GroupCommitMemoryStore: retry across a durable save, failover mid-write, changed-payload refusal and two saved keys.",
    assumptions: ["The replay controls the timing before each durable write. It tests a real in-memory store, not Postgres or a network process.", "Positive reachability witnesses are intentional violations of negated coverage predicates, not violations of the safety rules."],
    tool: { name: "TLC and Node.js/tsx", version: "TLC " + version + ", Node.js " + process.version },
    artifacts: [artifact(out, "replay.mts"), ...results.flat(), artifact(out, wrongRevision), artifact(out, wrongLog)],
  };
}

const { values } = parseArgs({
  options: { tlc: { type: "string" }, out: { type: "string" }, only: { type: "string" } },
});
const selection = values.only ?? "all";
if (!["save", "replay", "approval", "screen", "all"].includes(selection)) throw new Error("use --only save, replay, approval, screen, or all");
const jarPath = values.tlc ?? process.env.TLA_TOOLS_JAR;
if (!jarPath) throw new Error("supply --tlc <tla2tools.jar> or set TLA_TOOLS_JAR; see the protocol README");
const jar = resolve(jarPath);
const revision = command("git", ["rev-parse", "--verify", "HEAD"]);
const sourceRevision = revision.stdout.trim();
if (revision.code !== 0 || !/^[a-f0-9]{40}$/u.test(sourceRevision)) throw new Error("cannot identify the source revision");
const out = values.out ? resolve(values.out) : mkdtempSync(join(tmpdir(), "mutiny-protocol-"));
if (values.out) mkdirSync(out); // Deliberately refuse to mix old and new artifacts.
const checks = [];
for (const item of ["save", "replay", "approval", "screen"]) {
  if (selection !== "all" && selection !== item) continue;
  if (item === "save") checks.push(checkModel(out, jar, 1, "SaveRetry", saveInvariants, saveMutants));
  if (item === "replay") checks.push(checkReplay(out, jar));
  if (item === "approval") checks.push(checkModel(out, jar, 3, "ApprovalApply", approvalInvariants, approvalMutants, ["WitnessLanding"]));
  if (item === "screen") checks.push(checkModel(out, jar, screen.claimItem, screen.moduleName, screen.invariants, screen.mutants, screen.witnesses));
}
writeFileSync(join(out, "evidence.json"), JSON.stringify({ format: "mutinybim-verification/v1", sourceRevision, checks }, null, 2) + "\n");
for (const check of checks) console.log(check.id + " " + check.outcome + " — " + check.scope);
console.log("Evidence: " + join(out, "evidence.json"));
