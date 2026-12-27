/**
 * @jest-environment node
 */
import { existsSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { gateControls } from "../src/gate";
import { parseRunArgs, type RunOptions } from "../src/plan";
import { DEFAULT_OUT, LEGACY_BENCH_DIR, PACKAGE_DIR, REPO_ROOT, checkoutRoots, runCommand } from "../src/runner";
import { DEFAULT_EXTERNAL_LABEL, isInside, physicalPath, requestSetRecord, sealedRunProblem } from "../src/sealed";

// A request set kept outside the repository (a private holdout): recorded by hash, never written into the checkout.

describe("a request set kept outside the repository", () => {
  test("inside or not, by path and not by spelling", () => {
    expect(isInside("/repo/tools/x.jsonl", "/repo", "linux")).toBe(true);
    expect(isInside("/repo", "/repo", "linux")).toBe(true);
    expect(isInside("/repo-private/x.jsonl", "/repo", "linux")).toBe(false);
    expect(isInside("/repo/../holdout/x.jsonl", "/repo", "linux")).toBe(false);
    expect(isInside("/Repo/x", "/repo", "linux")).toBe(false);
    // Windows paths don't care about case.
    expect(isInside("C:\\Users\\Me\\Repo\\.mutinybench\\runs\\a", "c:\\users\\me\\repo", "win32")).toBe(true);
    expect(isInside("C:\\Users\\Me\\Repo2\\a", "c:\\users\\me\\repo", "win32")).toBe(false);
  });

  test("the manifest names a set in the repository by its path, and an external one only by its label, hash and size", () => {
    const repo = path.resolve("/work/mutinybim");
    expect(requestSetRecord({ file: path.join(repo, "tools", "mutinybench", "requests", "requests.v3.jsonl"), repoRoot: repo, sha256: "abc", count: 119, label: null })).toEqual({
      external: false,
      file: "tools/mutinybench/requests/requests.v3.jsonl",
      sha256: "abc",
      count: 119,
    });
    const outside = requestSetRecord({ file: path.resolve("/private/holdout/gate-2027.jsonl"), repoRoot: repo, sha256: "def", count: 24, label: "holdout A" });
    expect(outside).toEqual({ external: true, file: null, label: "holdout A", sha256: "def", count: 24 });
    expect(JSON.stringify(outside)).not.toContain("gate-2027");
    expect(requestSetRecord({ file: path.resolve("/private/h.jsonl"), repoRoot: repo, sha256: "x", count: 1, label: null })).toMatchObject({ label: DEFAULT_EXTERNAL_LABEL });
  });

  test("a run of an external set is refused inside the checkout, in words that say what to do", () => {
    const roots = [path.resolve("/work/mutinybim")];
    const inside = sealedRunProblem({ external: true, folder: path.resolve("/work/mutinybim/.mutinybench/runs/gate-1"), roots, what: "this run" });
    expect(inside).toMatch(/outside the repository/);
    expect(isInside("/repo/..local", "/repo", "linux")).toBe(true);
    expect(inside).toMatch(/--out <folder>/);
    expect(sealedRunProblem({ external: true, folder: path.resolve("/private/runs/gate-1"), roots, what: "this run" })).toBeNull();
    // The public set may go anywhere, as before.
    expect(sealedRunProblem({ external: false, folder: path.resolve("/work/mutinybim/.mutinybench/runs/x"), roots, what: "this run" })).toBeNull();
  });

  test("the checkout is guarded, and so is the main checkout of a worktree", () => {
    const roots = checkoutRoots();
    expect(roots).toContain(path.resolve(REPO_ROOT));
    for (const r of roots) expect(existsSync(path.join(r, ".git"))).toBe(true);
  });

  test("an apparent outside output redirected to a checkout is refused before writing", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "mutinybench-checkout-link-"));
    try {
      const file = path.join(dir, "synthetic.jsonl");
      const redirect = path.join(dir, "redirect");
      symlinkSync(REPO_ROOT, redirect, process.platform === "win32" ? "junction" : "dir");
      expect(physicalPath(path.join(redirect, "not-created", "run"))).toBe(path.join(physicalPath(REPO_ROOT), "not-created", "run"));
      writeFileSync(file, '{"id":"LOCAL-01","task":"question","model":"empty","request":"Synthetic test only."}\n');
      const runId = `blocked-checkout-alias-${process.pid}`;
      expect(await runCommand(parseRunArgs(["--agent", "noop", "--requests", file, "--out", redirect, "--run-id", runId]) as RunOptions, () => undefined)).toBe(2);
      expect(existsSync(path.join(REPO_ROOT, runId))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("--requests-label is read", () => {
    const options = parseRunArgs(["--agent", "noop", "--requests", "/private/h.jsonl", "--requests-label", "holdout A"]) as RunOptions;
    expect(options.requests).toBe("/private/h.jsonl");
    expect(options.requestsLabel).toBe("holdout A");
    expect((parseRunArgs(["--agent", "noop"]) as RunOptions).requestsLabel).toBeNull();
  });

  test.each([["package", PACKAGE_DIR], ["legacy", LEGACY_BENCH_DIR]])("the gate and runner find a wrong-element target through the %s controls path", async (_name, base) => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "mutinybench-controls-"));
    try {
      const file = path.join(dir, "holdout.jsonl");
      writeFileSync(file, JSON.stringify({ id: "AR-02", task: "edit", model: "empty", request: "Synthetic edit." }));
      // A sealed set reaches the runner's output check only if both stages found the target. No agent starts.
      expect(isInside(physicalPath(file), physicalPath(REPO_ROOT))).toBe(false);
      const controls = path.join(base, "requests", "controls", "v3");
      const lines: string[] = [];
      const code = await gateControls(["--kinds", "wrong-element", "--requests", file, "--controls", controls], (line) => lines.push(line));
      expect(lines.join("\n")).toMatch(/outside the repository/);
      expect(lines).toContain("wrong-element: run refused, nothing verified");
      expect(code).toBe(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("the runner refuses an external set with the default run folder, and writes nothing", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "mutinybench-holdout-"));
    try {
      const file = path.join(dir, "holdout.jsonl");
      writeFileSync(file, `${JSON.stringify({ id: "HX-01", task: "question", discipline: "x", clarity: "x", model: "empty", setup_script: null, request: "A private request." })}\n`);
      const runId = `sealed-refusal-${process.pid}`;
      const lines: string[] = [];
      const options = parseRunArgs(["--agent", "noop", "--requests", file, "--run-id", runId]) as RunOptions;
      const code = await runCommand(options, (line) => lines.push(line));
      expect(code).toBe(2);
      expect(lines.join("\n")).toMatch(/outside the repository.*--out <folder>/s);
      expect(existsSync(path.join(DEFAULT_OUT, runId))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

test("run and gate both stop before creating output if any bank rule is unreadable", async () => {
  const temp = mkdtempSync(path.join(os.tmpdir(), "mutiny-change-check-"));
  try {
    const file = path.join(temp, "requests.v3.jsonl");
    const out = path.join(temp, "results");
    const row = { task: "edit", model: "empty", request: "private prompt" };
    writeFileSync(file, JSON.stringify({ ...row, id: "A" }) + "\n\n" +
      JSON.stringify({ ...row, id: "B", nothing_else_changed: { may_change: "private unreadable rule" } }));
    const args = ["--requests", file, "--only", "A", "--out", out];
    const logs: string[] = [];
    const log = (line: string) => logs.push(line);
    expect(await runCommand(parseRunArgs(["--agent", "noop", ...args]) as RunOptions, log)).toBe(2);
    expect(await gateControls(args, log)).toBe(2);
    expect(logs.filter((l) => l.includes("Line 3 (B)"))).toHaveLength(2);
    expect(logs.join(" ")).not.toContain("private");
    expect(existsSync(out)).toBe(false);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});
