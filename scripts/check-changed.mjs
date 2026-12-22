// Local feedback only. CI still runs the complete checks.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { parseArgs } from "node:util";

const { values: { base, "dry-run": dryRun } } = parseArgs({
  options: {
    base: { type: "string", default: "origin/main" },
    "dry-run": { type: "boolean" },
  },
});

const fullChecks = "Run npm run check:quality and npm test.";
const suiteLimit = 100;
const jest = ["node_modules/jest/bin/jest.js", "--maxWorkers=2", "--workerIdleMemoryLimit=1GB"];

const capture = { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 };

function git(...args) {
  return execFileSync("git", args, capture);
}

function changedFiles() {
  let ancestor;
  try {
    ancestor = git("merge-base", "--", base, "HEAD").trim();
  } catch {
    throw new Error(`Cannot compare HEAD with ${base}. Fetch the base and its history or pass --base <ref>.`);
  }
  console.log(`Comparing working tree with ${base} at merge base ${ancestor}.`);
  // Compare the final on-disk contents. Expose the old side of renames as
  // a deletion because Jest can only trace imports in the current tree.
  const tracked = git("diff", "--name-only", "--no-renames", "-z", ancestor, "--");
  const added = git("ls-files", "--others", "--exclude-standard", "-z");
  return [...new Set((tracked + added).split("\0").filter(Boolean))].sort();
}

function show(...args) {
  const [tool, ...inputs] = args;
  console.log(tool === process.env.npm_execpath ? "npm" : tool, ...inputs.map(arg => JSON.stringify(arg)));
}

function run(...args) {
  show(...args);
  if (dryRun) return;
  const result = spawnSync(process.execPath, args, { stdio: "inherit" });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

function relatedSuites(code) {
  const args = [...jest, "--listTests", "--json", "--no-forceExit", "--findRelatedTests", ...code];
  show(...args);
  const suites = JSON.parse(execFileSync(process.execPath, args, capture));
  console.log(`Jest selected ${suites.length} suite${suites.length === 1 ? "" : "s"} by imports. Runtime file reads, subprocesses and dynamic imports can be missed.`);
  if (suites.length > suiteLimit) throw new Error(`Over the local limit of ${suiteLimit} suites. ${fullChecks}`);
  return suites;
}

function canScope(file) {
  if (!/^(packages|services|apps|scripts|tools)\//.test(file)) return false;
  if (file.startsWith("packages/bim-script/examples/")) return false;
  if (file.startsWith("tools/jest/") || file.includes("/__mocks__/")) return false;
  if (/\.config\.|\.d\.[cm]?ts$/.test(file)) return false;
  return /\.[cm]?[jt]sx?$/.test(file) && existsSync(file);
}

function main() {
  if (!process.env.npm_execpath) throw new Error("Run this command with npm run check:changed.");
  const files = changedFiles();
  const code = [];
  const broad = [];
  for (const file of files) {
    // Tests read these documents directly, outside Jest's import graph.
    const trackedDoc = file.startsWith("packages/") || file.startsWith("docs/reference/") || file === "docs/SCRIPTING-COVERAGE.md";
    if (/\.md$/i.test(file) && !trackedDoc) {
      console.log("Skipping Markdown:", file);
      continue;
    }
    if (!canScope(file)) {
      broad.push(file);
    } else {
      code.push(`./${file}`);
    }
  }

  // Imports rarely lead to these, and they take seconds, so they run even when the rest is refused.
  if (code.length || broad.length) run(process.env.npm_execpath, "run", "check:guards");

  if (broad.length) {
    console.error("Cannot safely scope these changes:", ...broad);
    throw new Error(fullChecks);
  }
  if (!code.length) {
    console.log(files.length ? "Only Markdown changed. No code checks run." : "No changes.");
    return;
  }

  const suites = relatedSuites(code);
  run("node_modules/eslint/bin/eslint.js", "--", ...code);
  console.log("Types cover the packages, web, thermal worker and model server projects. Files outside those projects are unchecked.");
  run(process.env.npm_execpath, "run", "typecheck");
  if (suites.length) run(...jest, "--runTestsByPath", ...suites);
  else console.log("No related suites. Skipping Jest execution.");
}

try {
  main();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
