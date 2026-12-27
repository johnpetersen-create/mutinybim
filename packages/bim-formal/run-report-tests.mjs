import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));
const root = fileURLToPath(new URL("../../", import.meta.url));
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

async function main(args) {
  if (args.length !== 2 || args[0] !== "--out") throw new Error("Usage: node packages/bim-formal/run-report-tests.mjs --out <new evidence directory>");
  const out = resolve(args[1]);
  const sourceRevision = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8", windowsHide: true }).trim();
  await mkdir(out);
  const names = ["report.mjs", "report.test.mjs", "claim-registry.mjs", "claims.json", "coverage.mjs"];
  for (const name of names) await copyFile(join(here, name), join(out, name));
  const result = spawnSync(process.execPath, ["--test", "--test-reporter=tap", join(out, "report.test.mjs")], {
    timeout: 60_000, encoding: "utf8", windowsHide: true,
  });
  const tap = result.stdout ?? "";
  if (result.error || result.status === null || !/^# tests [1-9][0-9]*$/mu.test(tap)) {
    throw new Error("No usable test run: " + (result.error ?? result.stderr));
  }
  await writeFile(join(out, "report-tests.tap"), tap, { flag: "wx" });
  const artifacts = await Promise.all([...names, "report-tests.tap"].map(async (path) =>
    ({ path, sha256: sha256(await readFile(join(out, path))) })));
  const packet = {
    format: "mutinybim-verification/v1",
    sourceRevision,
    checks: [{
      item: 11,
      id: "report-evidence-contract",
      method: "implementation-tested",
      outcome: result.status === 0 ? "pass" : "fail",
      scope: "Node tests of report packet validation, evidence classification and CLI exit states.",
      assumptions: ["The artifacts record what was tested. This does not authenticate evidence produced by other tools."],
      tool: { name: "Node test runner", version: process.versions.node },
      artifacts,
    }],
  };
  await writeFile(join(out, "evidence.json"), JSON.stringify(packet, null, 2) + "\n", { flag: "wx" });
  process.stdout.write(tap);
  return result.status === 0 ? 0 : 1;
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 3;
}
