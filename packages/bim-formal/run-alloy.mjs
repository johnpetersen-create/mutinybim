import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const exec = promisify(execFile);
const alloy = {
  version: "6.2.0",
  sha256: "6b8c1cb5bc93bedfc7c61435c4e1ab6e688a242dc702a394628d9a9801edb78d",
};
const models = [
  {
    item: 4, dir: "relationships", file: "opening-hosts.als",
    scope: "Two snapshots, up to five walls and five openings per top-level Alloy scope. One delete, split or import.",
    assumptions: [
      "Editable openings have exactly one active wall host. A linked or rejected import is not editable.",
      "Split assignment is nondeterministic between the two new walls. The model does not check geometric placement.",
      "The checked operations are abstract contracts, not translation or certification of the TypeScript.",
    ],
    checks: ["DeleteKeepsHosts", "SplitKeepsHosts", "EditableImportKeepsHosts"],
    witnesses: ["WitnessDelete", "WitnessSplit", "WitnessImport"],
    mutants: ["MutantDelete", "MutantSplit", "MutantImport"],
  },
  {
    item: 9, dir: "sharing", file: "sharing.als",
    scope: "Exactly two organizations, two grant snapshots and two projected views. Up to four people, models and notes per top-level Alloy scope.",
    assumptions: [
      "Editor, history and assistant use the current subject's exact model grants at a projection boundary.",
      "Ancestry and links are references, not grants.",
      "Both private-note policy choices are modeled. Neither is chosen for the product.",
      "The model evaluates an atomic grant snapshot. It does not cover cache timing, transport, write access or migration.",
    ],
    checks: ["SeparateBranchesAndLinks", "InternalNotesRequireTheirAudience", "SurfacesAgree", "RevocationDoesNotKeepHistory"],
    witnesses: ["WitnessLinkAndBranchIsolation", "WitnessSharedReadSurfaces", "WitnessOutsideReaderWithoutInternalNote", "WitnessNamedAudience", "WitnessHistoryRevocation"],
    mutants: ["MutantFollowsLink", "MutantIncludesAllPrivateNotes", "MutantCachesHistoryAfterRevocation"],
  },
];

const here = fileURLToPath(new URL(".", import.meta.url));
const root = fileURLToPath(new URL("../../", import.meta.url));
const sha256 = (contents) => createHash("sha256").update(contents).digest("hex");

async function runModel(model, jar, out) {
  const sub = join(out, model.dir);
  await mkdir(sub);
  const copied = join(sub, model.file);
  await copyFile(join(here, model.dir, model.file), copied);
  const spec = { path: model.dir + "/" + model.file, sha256: sha256(await readFile(copied)) };
  const expected = [
    ...model.checks.map((id) => ({ id, kind: "check", sat: false, role: "assertion" })),
    ...model.witnesses.map((id) => ({ id, kind: "run", sat: true, role: "reachability" })),
    ...model.mutants.map((id) => ({ id, kind: "run", sat: true, role: "mutation" })),
  ];
  const entries = [];
  for (const e of expected) {
    const runDir = join(sub, e.id);
    // Exact names keep Windows launchers from expanding a wildcard into files.
    await exec("java", ["-jar", jar, "exec", "-q", "-c", e.id, "-s", "sat4j", "-t", "json", "-o", runDir, copied], {
      maxBuffer: 8 * 1024 * 1024,
      timeout: 120_000,
      windowsHide: true,
    });
    const output = await readFile(join(runDir, "receipt.json"));
    const receipt = JSON.parse(output);
    const command = receipt.commands?.[e.id];
    if (!command || command.type !== e.kind || command.name !== e.id || Object.keys(receipt.commands).length !== 1) {
      throw new Error("Missing or unexpected Alloy command receipt for " + e.id);
    }
    const sat = Array.isArray(command.solution) && command.solution.length > 0;
    const prefix = model.dir + "/" + e.id + "/";
    const artifacts = [spec, { path: prefix + "receipt.json", sha256: sha256(output) }];
    if (sat) {
      const file = e.id + "-solution-0.json";
      artifacts.push({ path: prefix + file, sha256: sha256(await readFile(join(runDir, file))) });
    }
    entries.push({
      item: model.item,
      id: e.id,
      method: "model-checked",
      role: e.role,
      outcome: sat === e.sat ? "pass" : "fail",
      scope: model.scope + " Command: " + command.source,
      assumptions: model.assumptions,
      tool: { name: "Alloy / SAT4J", version: alloy.version },
      artifacts,
    });
  }
  return entries;
}

async function main(args) {
  if (args.length !== 4 || args[0] !== "--jar" || args[2] !== "--out") {
    throw new Error("Usage: node packages/bim-formal/run-alloy.mjs --jar <Alloy 6.2.0 jar> --out <new evidence directory>");
  }
  const jar = resolve(args[1]);
  const out = resolve(args[3]);
  if (sha256(await readFile(jar)) !== alloy.sha256) {
    throw new Error("The Alloy jar is not the pinned 6.2.0 release asset");
  }
  const { stdout } = await exec("git", ["rev-parse", "HEAD"], { cwd: root, windowsHide: true });
  const sourceRevision = stdout.trim();
  // Never reuse an old result directory or overwrite user data.
  await mkdir(out);
  const lanes = await Promise.allSettled(models.map((model) => runModel(model, jar, out)));
  const checks = lanes.flatMap((lane) => lane.status === "fulfilled" ? lane.value : []);
  if (checks.length) {
    const packet = { format: "mutinybim-verification/v1", sourceRevision, checks };
    await writeFile(join(out, "evidence.json"), JSON.stringify(packet, null, 2) + "\n", { flag: "wx" });
  }
  for (const lane of lanes) {
    if (lane.status === "rejected") console.error(lane.reason);
  }
  for (const check of checks) console.log(check.outcome.toUpperCase(), check.id, check.role);
  if (lanes.some((lane) => lane.status === "rejected")) return 3;
  return checks.some((check) => check.outcome === "fail") ? 1 : 0;
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 3;
}
