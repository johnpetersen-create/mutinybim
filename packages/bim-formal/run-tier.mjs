/** Opt-in verification tiers. Replaying a receipt never executes a command from it. */
import { isSha384 } from "./evidence-format.mjs";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const scope = "packages/bim-formal";
const format = "mutinybim-verification-tier/v1";
const alloySha256 = "6b8c1cb5bc93bedfc7c61435c4e1ab6e688a242dc702a394628d9a9801edb78d";
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
// New pins use SHA-384 (docs/CRYPTOGRAPHY.md). The Alloy jar keeps its published SHA-256.
const sha384 = (bytes) => "sha384:" + createHash("sha384").update(bytes).digest("hex");
const tiers = Object.freeze({
  quick: Object.freeze(["tool-tests"]),
  review: Object.freeze(["tool-tests", "report-packet", "report-readback"]),
  deep: Object.freeze(["tool-tests", "report-packet", "alloy-packet", "report-readback"]),
});

function insist(condition, message) {
  if (!condition) throw new Error(message);
}

function git(...args) {
  return execFileSync("git", args, { cwd: root, encoding: "utf8", timeout: 20_000, windowsHide: true }).trim();
}

function versionOfJava() {
  const ran = spawnSync("java", ["-version"], { encoding: "utf8", windowsHide: true, timeout: 20_000 });
  insist(!ran.error && ran.status === 0, "Deep verification needs a working Java runtime.");
  const version = (ran.stderr + ran.stdout).trim();
  insist(version.length > 0, "Could not identify the Java runtime.");
  return version.replaceAll("\r\n", "\n");
}

async function pin(tier, jar) {
  insist(!git("status", "--porcelain", "--untracked-files=no"), "Recorded runs need a clean tracked checkout so the revision identifies the code.");
  const revision = git("rev-parse", "HEAD");
  const tree = git("rev-parse", "HEAD^{tree}");
  const paths = git("ls-tree", "-r", "--name-only", "HEAD", "--", scope).split("\n").filter(Boolean);
  insist(paths.includes(`${scope}/run-tier.mjs`), "Commit the runner and its tracked tool sources before recording evidence.");
  const files = await Promise.all(paths.map(async (path) => ({ path, digest: sha384(await readFile(join(root, path))) })));
  const tools = { node: process.version, v8: process.versions.v8, platform: process.platform, arch: process.arch };
  if (tier === "deep") {
    insist(jar, "The deep tier requires --alloy-jar with the pinned Alloy 6.2.0 release.");
    const digest = sha256(await readFile(jar));
    insist(digest === alloySha256, "The Alloy release digest does not match the pinned jar.");
    tools.alloy = { version: "6.2.0", sha256: digest, java: versionOfJava() };
  } else {
    insist(!jar, "--alloy-jar is only used by the deep tier.");
  }
  return { revision, tree, tools, files };
}

/** Fail before execution if the supplied environment cannot reproduce an older run. */
export function checkReplay(receipt, tier, expected) {
  insist(receipt?.format === format && receipt.tier === tier && Object.hasOwn(tiers, tier), "Invalid or mismatched verification run receipt.");
  insist(receipt.pins?.revision === expected.revision && receipt.pins?.tree === expected.tree, "Replay requires the recorded Git revision and tree.");
  insist(JSON.stringify(receipt.pins.tools) === JSON.stringify(expected.tools), "Replay requires the recorded tool versions, platform and architecture.");
  insist(JSON.stringify(receipt.pins.files) === JSON.stringify(expected.files), "Replay requires the recorded tool source bytes.");
  const plan = tiers[tier];
  insist(Array.isArray(receipt.jobs) && receipt.jobs.length > 0 && receipt.jobs.length <= plan.length && receipt.jobs.every((job, i) =>
    job?.id === plan[i] && (job.status === "pass" || (job.status === "failed" && i === receipt.jobs.length - 1))) &&
    (receipt.jobs.length === plan.length || receipt.jobs.at(-1)?.status === "failed"),
  "Replay requires a previously completed run with the recorded tier jobs.");
}

async function checkOldLogs(file, jobs) {
  const folder = await realpath(dirname(resolve(file)));
  for (const job of jobs) {
    const name = job.id + ".log";
    insist(job.log?.path === name && isSha384(job.log?.digest), "Invalid recorded job log.");
    const log = await realpath(join(folder, name));
    insist(relative(folder, log) === name && sha384(await readFile(log)) === job.log.digest, "Recorded job log does not match: " + name);
  }
}

function parse(args) {
  const options = new Map();
  for (let i = 0; i < args.length; i += 2) {
    const name = args[i], value = args[i + 1];
    insist(["--tier", "--out", "--alloy-jar", "--replay"].includes(name) && value && !value.startsWith("--") && !options.has(name), "Unknown, repeated or missing option.");
    options.set(name, value);
  }
  insist(options.has("--out") && (options.has("--tier") !== options.has("--replay")),
    "Usage: node packages/bim-formal/run-tier.mjs (--tier <quick|review|deep> | --replay <run.json>) --out <new-dir> [--alloy-jar <jar>]");
  return options;
}

function command(id, tier, out, jar) {
  const tool = (file) => join(root, scope, file);
  switch (id) {
    case "tool-tests":
      return ["--test", "--test-reporter=tap", tool("report.test.mjs"), tool("attest.test.mjs"), tool("run-tier.test.mjs")];
    case "report-packet": return [tool("run-report-tests.mjs"), "--out", join(out, "report")];
    case "alloy-packet": return [tool("run-alloy.mjs"), "--jar", jar, "--out", join(out, "alloy")];
    case "report-readback": return [tool("report.mjs"), "--json", join(out, "report", "evidence.json"),
      ...(tier === "deep" ? [join(out, "alloy", "evidence.json")] : [])];
    default: throw new Error("Unregistered verification job.");
  }
}

async function runJob(id, tier, out, jar) {
  const ran = spawnSync(process.execPath, command(id, tier, out, jar), {
    cwd: root, windowsHide: true, encoding: "utf8", timeout: id === "alloy-packet" ? 240_000 : 60_000, maxBuffer: 8 * 1024 * 1024,
  });
  const stdout = ran.stdout ?? "";
  let status = ran.error || ran.status === null || ran.status >= 2 ? "unavailable" : ran.status === 1 ? "failed" : "pass";
  const detail = {};
  if (status === "pass" && id === "tool-tests") {
    const count = /^# tests ([1-9][0-9]*)$/mu.exec(stdout);
    if (!count || !/^# fail 0$/mu.test(stdout) || /^(# skipped|# cancelled|# todo) [1-9]/mu.test(stdout)) status = "unavailable";
    else detail.tests = Number(count[1]);
  }
  if (status === "pass" && id === "report-readback") {
    const report = JSON.parse(stdout);
    insist(report?.format === "mutinybim-verification-report/v1" && Array.isArray(report.items) && report.items.length, "The report reader did not produce evidence results.");
    detail.claims = report.items.map((row) => [row.number, row.status]);
  }
  const log = stdout + (ran.stderr ?? "") + (ran.error ? `\n${ran.error.message}\n` : "");
  const name = id + ".log";
  await writeFile(join(out, name), log, { flag: "wx" });
  return { id, status, ...detail, log: { path: name, digest: sha384(log) } };
}

export function outcomeSignature(jobs) {
  return jobs.map(({ id, status, tests, claims }) => ({ id, status, tests, claims }));
}

async function main(args) {
  // The tier promises a fixed suite. File-level TAP can still look green when
  // inherited Node test filters select no test bodies.
  insist(!process.env.NODE_OPTIONS?.trim(), "Unset NODE_OPTIONS before recording or replaying a verification tier.");
  const options = parse(args);
  const replayFile = options.get("--replay");
  const priorBytes = replayFile ? await readFile(replayFile) : undefined;
  const prior = priorBytes ? JSON.parse(priorBytes.toString("utf8")) : undefined;
  const tier = prior?.tier ?? options.get("--tier");
  insist(Object.hasOwn(tiers, tier), "Choose quick, review, or deep verification.");
  const jar = options.has("--alloy-jar") ? resolve(options.get("--alloy-jar")) : undefined;
  const pins = await pin(tier, jar);
  if (prior) {
    checkReplay(prior, tier, pins);
    await checkOldLogs(replayFile, prior.jobs);
  }
  const out = resolve(options.get("--out"));
  await mkdir(out);
  const jobs = [];
  for (const id of tiers[tier]) {
    const job = await runJob(id, tier, out, jar);
    jobs.push(job);
    console.log(job.id + " " + job.status.toUpperCase());
    if (job.status !== "pass") break;
  }
  const after = await pin(tier, jar);
  insist(JSON.stringify(after) === JSON.stringify(pins), "Inputs or tools changed while verification was running.");
  const replayMatches = prior ? JSON.stringify(outcomeSignature(prior.jobs)) === JSON.stringify(outcomeSignature(jobs)) : undefined;
  const receipt = { format, tier, pins, jobs, ...(priorBytes ? { replayMatches, replayOf: sha384(priorBytes) } : {}) };
  await writeFile(join(out, "run.json"), JSON.stringify(receipt, null, 2) + "\n", { flag: "wx" });
  if (jobs.some(({ status }) => status === "unavailable")) return 3;
  return jobs.some(({ status }) => status === "failed") || replayMatches === false ? 1 : 0;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    process.exitCode = await main(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 3;
  }
}
