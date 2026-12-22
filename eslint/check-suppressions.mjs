// Lint checks the working tree against its own counts. Also compare them
// with the PR base so regenerating a file can't hide a new violation.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { parseSuppressionCounts } from "./suppression-counts.mjs";

const git = (...args) => execFileSync("git", args, { encoding: "utf8" });

function branchBase() {
  try {
    return git("merge-base", "origin/main", "HEAD").trim();
  } catch {
    console.error("Fetch origin/main and its history, or pass a base ref to node eslint/check-suppressions.mjs.");
    process.exit(1);
  }
}

const base = process.argv[2] ?? branchBase();

const inBase = (file) => git("ls-tree", "--name-only", base, "--", file).trim() !== "";

// Compare IDs, not counts. Covering one check cannot excuse another.
const exceptions = "tools/jest/rule-exceptions.json";
if (inBase(exceptions) && existsSync(exceptions)) {
  const previous = JSON.parse(git("show", `${base}:${exceptions}`));
  const current = JSON.parse(readFileSync(exceptions, "utf8"));
  for (const id of Object.keys(current)) {
    if (Object.hasOwn(previous, id)) continue;
    console.error(`${exceptions}: add a failing model for ${id} and list its suite in tools/jest/rule-examples.json instead of adding an exception.`);
    process.exitCode = 1;
  }
}

// Dropping a type-aware rule would also drop its counts.
const oxlint = ".oxlintrc.json";
if (inBase(oxlint)) {
  const current = existsSync(oxlint) ? JSON.parse(readFileSync(oxlint, "utf8")).rules : {};
  for (const rule of Object.keys(JSON.parse(git("show", `${base}:${oxlint}`)).rules)) {
    if (rule in current) continue;
    console.error(`${oxlint}: ${rule} was removed. Put it back.`);
    process.exitCode = 1;
  }
}

for (const file of ["eslint-suppressions.json", "typed-lint-suppressions.json"]) {
  if (!existsSync(file)) continue;
  const current = parseSuppressionCounts(file, readFileSync(file, "utf8"));
  // The PR introducing a file has no earlier counts to compare.
  if (!inBase(file)) continue;
  const previous = parseSuppressionCounts(file, git("show", `${base}:${file}`));
  const config = "eslint.config.mjs";
  const baseConfig = git("ls-tree", "--name-only", base, "--", config).trim() ? git("show", `${base}:${config}`) : null;
  // An inherited rule may have no literal name in the config. Never exempt
  // existing counts or allow a baseline for a rule absent from both configs.
  const known = new Set(Object.values(previous).flatMap(Object.keys));
  const currentConfig = existsSync(config) ? readFileSync(config, "utf8") : "";
  const isNewRule = (rule) => baseConfig !== null && !known.has(rule) &&
    !baseConfig.includes(rule) && (currentConfig.includes(JSON.stringify(rule)) || currentConfig.includes(`'${rule}'`));
  for (const [path, rules] of Object.entries(current)) {
    for (const [rule, { count }] of Object.entries(rules)) {
      if (file === "eslint-suppressions.json" && isNewRule(rule)) continue;
      const allowed = previous[path]?.[rule]?.count ?? 0;
      if (count > allowed) {
        console.error(`${path}: ${rule} suppressions grew from ${allowed} to ${count}. Fix the new violations.`);
        process.exitCode = 1;
      }
    }
  }
}
