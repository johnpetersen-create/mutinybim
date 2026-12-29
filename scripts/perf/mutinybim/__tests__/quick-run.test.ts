/**
 * @jest-environment node
 *
 * Pull requests with relative budgets take a quick run of the perf gate: each suite once, three at a time.
 * That gives up steady timings, so a run whose timings block (absolute budgets) refuses it, and the suites
 * that measure sizes, which always block, keep every round. No run may measure nothing.
 */
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { REPO_ROOT, loadBudgets, percentile, roundFailure, runShape } from "../lib";

const budgets = loadBudgets();
const pullRequest = { ci: true, relative: true, quick: true };

it("reads a percentile as a fraction, and refuses 50 for the median", () => {
  expect(percentile([9, 1, 2], 0.5)).toBe(2);
  expect(() => percentile([9, 1, 2], 50)).toThrow("from 0 to 1");
});

describe("a quick run of the perf gate", () => {
  it("takes each suite once, three at a time, and every round of the suites that measure sizes", () => {
    const quick = runShape(budgets, pullRequest, null);
    expect(quick.atOnce).toBe(3);
    expect(["sheets", "electrical", "batch"].map(quick.roundsOf)).toEqual([1, 1, 1]);
    expect(["synthetic", "lint"].map(quick.roundsOf)).toEqual([3, 3]);
  });

  it("rejects omitted or partial blocking measurements even when no size suite supplied the round count", () => {
    const { requiredRounds } = runShape(budgets, pullRequest, "4");
    const size = { unit: "MB", status: "active" } as const;
    expect(roundFailure("heap", size, 0, requiredRounds)).toContain("0 of 4");
    expect(roundFailure("heap", size, 3, requiredRounds)).toContain("3 of 4");
    expect(roundFailure("heap", size, 4, requiredRounds)).toBeNull();
    expect(roundFailure("unselected", size, undefined, requiredRounds)).toBeNull();
    expect(roundFailure("planned", { ...size, status: "pending" }, 0, requiredRounds)).toBeNull();
    expect(roundFailure("time", { ...size, unit: "ms" }, 1, requiredRounds)).toBeNull();
  });

  it("is refused on absolute budgets, which take the full run: three rounds, one at a time", () => {
    expect(() => runShape(budgets, { ...pullRequest, relative: false }, null)).toThrow("needs MUTINYBIM_PERF_BUDGETS=relative");
    const full = runShape(budgets, { ci: true, relative: false, quick: false }, null);
    expect([full.atOnce, full.roundsOf("sheets"), full.roundsOf("synthetic")]).toEqual([1, 3, 3]);
  });

  it.each(["0", "-1", "1.5", "", "one"])("refuses %p rounds, which could measure nothing and pass", (n) => {
    expect(() => runShape(budgets, pullRequest, n)).toThrow("whole number");
  });

  it.each([true, false])("refuses fewer rounds than the gate judges by (quick: %p)", (quick) => {
    expect(() => runShape(budgets, { ci: true, relative: quick, quick }, "2")).toThrow("too few");
    expect(runShape(budgets, { ci: true, relative: quick, quick }, "4").roundsOf("synthetic")).toBe(4);
    expect(runShape(budgets, { ci: false, relative: true, quick: false }, "1").roundsOf("synthetic")).toBe(1);
  });

  const workflow = readFileSync(path.join(REPO_ROOT, ".github/workflows/perf-gate.yml"), "utf8");

  it("measures every suite's package and the packages the benchmarks import", () => {
    const scope = new RegExp(/^ +scope='(.+)'$/m.exec(workflow)![1]!);
    const runner = readFileSync(path.join(REPO_ROOT, "tools/perf/run-perf-suites.cjs"), "utf8");
    const suites = runner.match(/packages\/[^"']+\.test\.ts/g) ?? [];
    expect(suites.length).toBeGreaterThan(0);
    const files = readdirSync(path.dirname(__dirname)).filter(file => file.endsWith(".ts"));
    const inputs = new Set([
      "package.json", "package-lock.json", "jest.config.cjs", ".github/scripts/report.sh", ".github/scripts/ci-report.cjs",
      "tools/jest/esbuild-transform.cjs", "tools/jest/sequencer.cjs", "tools/jest/setup.cjs", "tools/jest/polyfills.cjs", ...suites,
    ]);
    for (const file of [...files.map(name => path.join(path.dirname(__dirname), name)), ...suites.map(name => path.join(REPO_ROOT, name))]) {
      for (const [, pkg] of readFileSync(file, "utf8").matchAll(/(?:@permitzip|packages)\/(bim-[\w-]+)/g)) {
        inputs.add(`packages/${pkg}/src/index.ts`);
      }
    }
    expect([...inputs].filter(file => !scope.test(file))).toEqual([]);
    expect(scope.test("docs/PERFORMANCE.md")).toBe(false);
  });

  it("splits relative pull requests and merge groups behind one required Perf gate", () => {
    expect(workflow.match(/--quick|--runs/g)).toEqual(["--quick"]);
    expect(workflow).toContain("QUICK: ${{ env.MUTINYBIM_PERF_BUDGETS == 'relative' && (github.event_name == 'pull_request' || github.event_name == 'merge_group') && '--quick' || '' }}");
    expect(workflow).toContain(`&& '["bim","suites"]' || '["full"]'`);
    expect(workflow.match(/^    name: Perf gate$/gm)).toHaveLength(1);
    expect(workflow).toContain("needs: [measure]");
    expect(workflow).toContain("RESULT: ${{ needs.measure.result }}");
  });

  it("accepts an explicit scope skip but fails a missing command or an unsuccessful matrix", () => {
    const run = (step: string, env: Record<string, string>) => {
      const script = workflow.split(`- name: ${step}\n`)[1]?.split("run: |\n")[1]?.split("\n\n")[0];
      if (!script) throw new Error(`Missing step ${step}`);
      return spawnSync("bash", ["-ec", script], { env }).status;
    };
    const check = (PART: string, BIM: string, SUITES: string, SCOPE = "true") =>
      run("Check that every scheduled command ran", { PART, BIM, SUITES, SCOPE });
    expect(check("bim", "success", "skipped")).toBe(0);
    expect(check("suites", "skipped", "success")).toBe(0);
    expect(check("full", "success", "success")).toBe(0);
    for (const part of ["bim", "suites", "full"]) {
      expect(check(part, "skipped", "skipped", "false")).toBe(0);
      expect(check(part, "skipped", "skipped")).toBe(1);
      expect(check(part, "skipped", "skipped", "")).toBe(1);
    }
    expect(check("full", "success", "skipped")).toBe(1);
    for (const RESULT of ["success", "failure", "cancelled", "skipped", ""]) {
      expect(run("Every performance job passed", { RESULT })).toBe(RESULT === "success" ? 0 : 1);
    }
  });
});
