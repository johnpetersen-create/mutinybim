/** @jest-environment node */
// @mutinybim-bare-kernel
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

it("allows the initial baseline and decreases but rejects growth per file and rule", () => {
  const cwd = mkdtempSync(join(tmpdir(), "lint-baseline-"));
  const git = (...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  const check = (...args: string[]) => spawnSync(process.execPath,
    [resolve("eslint/check-suppressions.mjs"), ...args], { cwd, encoding: "utf8" });
  const save = (counts: Record<string, Record<string, { count: number }>>) =>
    writeFileSync(join(cwd, "eslint-suppressions.json"), JSON.stringify(counts));
  try {
    git("init", "-q");
    git("config", "user.name", "Lint test");
    git("config", "user.email", "lint@example.invalid");
    const empty = git("write-tree");
    save({ "a.ts": { "no-restricted-syntax": { count: 2 } } });
    expect(check(empty).status).toBe(0);
    git("add", "eslint-suppressions.json");
    const base = git("write-tree");
    const start = git("commit-tree", base, "-m", "Initial allowances");
    git("update-ref", "HEAD", start);
    expect(check().stderr).toContain("Fetch origin/main");
    save({});
    git("add", "eslint-suppressions.json");
    const pruned = git("commit-tree", git("write-tree"), "-p", start, "-m", "Prune on main");
    git("update-ref", "refs/remotes/origin/main", pruned);
    save({ "a.ts": { "no-restricted-syntax": { count: 2 } } });
    expect(check(pruned).status).toBe(1);
    // Main can lower its counts after the branch was cut.
    expect(check().status).toBe(0);
    expect(check(base).status).toBe(0);
    save({ "a.ts": { "no-restricted-syntax": { count: 1 } } });
    expect(check(base).status).toBe(0);
    save({
      "a.ts": { "no-restricted-syntax": { count: 3 }, "@typescript-eslint/no-non-null-assertion": { count: 1 } },
      "b.ts": { "no-restricted-syntax": { count: 1 } },
    });
    expect(check().status).toBe(1);
    const result = check(base);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("a.ts: no-restricted-syntax suppressions grew from 2 to 3");
    expect(result.stderr).toContain("a.ts: @typescript-eslint/no-non-null-assertion suppressions grew from 0 to 1");
    expect(result.stderr).toContain("b.ts: no-restricted-syntax suppressions grew from 0 to 1");
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

it("lets a moved file keep the allowances of its old path, and no more", () => {
  const cwd = mkdtempSync(join(tmpdir(), "lint-moved-"));
  const git = (...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  const check = (...args: string[]) => spawnSync(process.execPath,
    [resolve("eslint/check-suppressions.mjs"), ...args], { cwd, encoding: "utf8" });
  const save = (counts: Record<string, Record<string, { count: number }>>) =>
    writeFileSync(join(cwd, "eslint-suppressions.json"), JSON.stringify(counts));
  const rule = "@typescript-eslint/no-non-null-assertion";
  try {
    git("init", "-q");
    git("config", "user.name", "Lint test");
    git("config", "user.email", "lint@example.invalid");
    writeFileSync(join(cwd, "old.ts"), Array.from({ length: 20 }, (_, i) => `export const v${i} = [${i}][0]!;`).join("\n") + "\n");
    save({ "old.ts": { [rule]: { count: 2 } } });
    git("add", ".");
    git("commit", "-q", "-m", "Base");
    const base = git("rev-parse", "HEAD");
    git("mv", "old.ts", "new.ts");
    save({ "new.ts": { [rule]: { count: 2 } } });
    expect(check(base).status).toBe(0);
    save({ "new.ts": { [rule]: { count: 3 } } });
    const grown = check(base);
    expect(grown.status).toBe(1);
    expect(grown.stderr).toContain("new.ts: @typescript-eslint/no-non-null-assertion suppressions grew from 2 to 3");
    // The old path keeping counts of its own takes back its allowance: the move doesn't double it.
    save({ "new.ts": { [rule]: { count: 2 } }, "old.ts": { [rule]: { count: 1 } } });
    expect(check(base).stderr).toContain("new.ts: @typescript-eslint/no-non-null-assertion suppressions grew from 0 to 2");
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
