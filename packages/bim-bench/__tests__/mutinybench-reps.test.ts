/**
 * @jest-environment node
 */
import type { RunChecks } from "../src/check";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { checkReport, checkRunFolder, passKOf } from "../src/check-run";
import { parseRunArgs, runKeys, type BenchRequest, type RunOptions } from "../src/plan";
import { passK, passKLines, repetitionRecords, requiredCheckIds, requiredCoverage } from "../src/reps";
import type { RunSummary } from "../src/run-one";

// --reps k: each request k times, reported as passes out of k and pass^k, per request and per family.

function run(id: string, rep: number, verdict: RunChecks["verdict"], attribution = "agent"): RunChecks {
  return { schema: "mutinybench.checks/1", run_id: "r", request_id: id, rep, checks_from: "trace", attribution, verdict, counts: { pass: 0, fail: 0, unchecked: 0 }, items: [] };
}

const FAMILY: Record<string, string> = { "RJ-01": "route_join", "RJ-02": "route_join", "QA-01": "question" };

describe("repetitions", () => {
  test("--reps is --repeat, and each repetition is its own run", () => {
    expect((parseRunArgs(["--agent", "noop", "--reps", "3"]) as RunOptions).repeat).toBe(3);
    expect((parseRunArgs(["--agent", "noop", "--repeat", "2"]) as RunOptions).repeat).toBe(2);
    expect(parseRunArgs(["--agent", "noop", "--reps", "0"])).toHaveProperty("error");
    expect(runKeys([{ id: "RJ-01" } as BenchRequest], 3)).toEqual([1, 2, 3].map((rep) => ({ requestId: "RJ-01", rep })));
  });

  test("pass^k requires every requested run and never counts a faulted run", () => {
    const report = passK(
      [run("RJ-01", 1, "pass"), run("RJ-01", 2, "pass"), run("RJ-01", 3, "pass"), run("RJ-02", 1, "pass"), run("RJ-02", 2, "fail"), run("RJ-02", 3, "pass"), run("QA-01", 1, "pass"), run("QA-01", 2, "pass"), run("QA-01", 3, "fail", "environment")],
      (id) => FAMILY[id] ?? "?",
    );
    expect(report.k).toBe(3);
    expect(report.requests).toEqual([
      { request_id: "RJ-01", family: "route_join", k: 3, passes: 3, expected: 3, missing: 0, pass_k: true, not_counted: 0, incomplete: 0 },
      { request_id: "RJ-02", family: "route_join", k: 3, passes: 2, expected: 3, missing: 0, pass_k: false, not_counted: 0, incomplete: 0 },
      { request_id: "QA-01", family: "question", k: 2, passes: 2, expected: 3, missing: 0, pass_k: false, not_counted: 1, incomplete: 0 },
    ]);
    expect(report.families).toEqual([
      { family: "route_join", requests: 2, runs: 6, passes: 5, pass_k: 1 },
      { family: "question", requests: 1, runs: 2, passes: 2, pass_k: 0 },
    ]);
    expect(report.totals).toEqual({ requests: 3, runs: 8, passes: 7, pass_k: 1 });
    const lines = passKLines(report).join("\n");
    expect(lines).toMatch(/RJ-02\t2\/3 passed\tpass\^3 no/);
    expect(lines).toMatch(/family route_join: 2 requests, 5\/6 runs passed, pass\^k on 1 of 2/);
    expect(lines).toMatch(/pass\^k .* on 1 of 3 requests/);
  });

  test("a request with no counted run has no pass^k", () => {
    expect(passK([run("RJ-01", 1, "pass", "harness_fault")], () => "x").requests[0]).toMatchObject({ k: 0, pass_k: false, not_counted: 1 });
  });

  test("check prints the repetitions by family from the request lines", () => {
    const requests = new Map(Object.entries(FAMILY).map(([id, task]) => [id, { id, task }]));
    const lines = checkReport([run("RJ-01", 1, "pass"), run("RJ-01", 2, "fail")], { name: "someone", builtin: false }, requests).lines.join("\n");
    expect(lines).toMatch(/RJ-01\t1\/2 passed\tpass\^2 no/);
    expect(lines).toMatch(/family route_join: 1 requests, 1\/2 runs passed/);
  });

  test("missing and duplicate repetitions do not improve the result", () => {
    const report = passK([run("A", 1, "pass"), run("A", 1, "pass"), run("A", 2, "pass")], () => "edit", { A: 3, B: 2 });
    expect(report.requests).toMatchObject([
      { request_id: "A", expected: 3, k: 1, passes: 1, not_counted: 1, missing: 1, pass_k: false },
      { request_id: "B", expected: 2, k: 0, passes: 0, not_counted: 0, missing: 2, pass_k: false },
    ]);
    expect(passKLines(report).join("\n")).toMatch(/A\t1\/1 passed\tpass\^3 incomplete/);
  });

  test("the manifest keeps one record per repetition, in the set's order", () => {
    const summary = (id: string, rep: number) => ({ request_id: id, rep, attribution: "agent", started_at: "a", ended_at: "b", wall_ms: 5, flags: { applied: false, model_changed: false } }) as unknown as RunSummary;
    const records = repetitionRecords([summary("RJ-02", 2), summary("QA-01", 1), summary("RJ-02", 1)], ["RJ-02", "QA-01"]);
    expect(records.map((r) => `${r.request_id}/${r.rep}`)).toEqual(["RJ-02/1", "RJ-02/2", "QA-01/1"]);
    expect(records[0]).toEqual({ request_id: "RJ-02", rep: 1, attribution: "agent", started_at: "a", ended_at: "b", wall_ms: 5, applied: false, model_changed: false });
  });
});

// Required checks (reported and first patched by @5hyycjb77y on #518): a run whose verdict passes while a
// check its request required is unchecked or missing does not count as a pass, and reopening a run judges it
// against the ids saved in its own trace, not against a request set given later.
describe("required checks", () => {
  const REQUEST = { id: "QA-01", task: "question", model: "empty", setup_script: null,
    check_positive: [{ on: "reply", any: ["ok"] }, { on: "reply", any: ["done"] }, "a person reads this one"] };

  function folder(start: Record<string, unknown>): { runDir: string; done: () => void } {
    const runDir = mkdtempSync(path.join(os.tmpdir(), "mutinybench-required-"));
    const dir = path.join(runDir, "QA-01", "1");
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "trace.jsonl"), `${JSON.stringify({ type: "run_start", run_id: "r", request_id: "QA-01", rep: 1, request: REQUEST, ...start })}\n`);
    writeFileSync(path.join(dir, "summary.json"), JSON.stringify({ run_id: "r", request_id: "QA-01", rep: 1, attribution: "agent",
      request: { model: "empty", setup_script: null }, model: { diff: null }, reply: { text: "ok, done" } }));
    return { runDir, done: () => rmSync(runDir, { recursive: true, force: true }) };
  }
  const requests = new Map([["QA-01", REQUEST as Record<string, unknown>]]);

  test("the runner saves the ids, and a run that answers all of them passes", () => {
    const { runDir, done } = folder({ required_checks: ["positive[0]", "positive[1]"] });
    try {
      const results = checkRunFolder(runDir, { requests: null, requestsLabel: null });
      expect(results[0]?.verdict).toBe("pass");
      expect(passKOf(results, requests).requests[0]).toMatchObject({ passes: 1, pass_k: true });
    } finally { done(); }
  });

  test("reopening with a set that drops or blurs a required check leaves the run incomplete, not passed", () => {
    const { runDir, done } = folder({ required_checks: ["positive[0]", "positive[1]"] });
    try {
      for (const second of [[], [{ on: "reply", note: "no longer checked" }]]) {
        const set = [{ ...REQUEST, check_positive: [REQUEST.check_positive[0], ...second] }];
        const results = checkRunFolder(runDir, { requests: set, requestsLabel: "edited set" });
        expect(results[0]?.verdict).toBe("pass");
        const report = passKOf(results, requests, { "QA-01": 1 });
        expect(report.requests[0]).toMatchObject({ k: 1, passes: 0, pass_k: false, incomplete: 1 });
        const lines = checkReport(results, { name: "someone", builtin: false }, requests, { "QA-01": 1 }).lines.join("\n");
        expect(lines).toMatch(/QA-01\/1\tPASS\t.*incomplete, a required check was not checked: positive\[1\] (missing|unchecked)/);
      }
    } finally { done(); }
  });

  test("a trace from before the ids were saved is judged against its own request line", () => {
    const { runDir, done } = folder({});
    try {
      const set = [{ ...REQUEST, check_positive: [REQUEST.check_positive[0]] }];
      const results = checkRunFolder(runDir, { requests: set, requestsLabel: "edited set" });
      expect(passKOf(results, requests).requests[0]).toMatchObject({ passes: 0, pass_k: false, incomplete: 1 });
    } finally { done(); }
  });

  test("an unchecked required check makes a passing verdict incomplete in pass^k", () => {
    const required = { ids: ["positive[0]", "positive[1]"], missing: [], unchecked: ["positive[1]"] };
    const report = passK([{ ...run("QA-01", 1, "pass"), required }, { ...run("QA-01", 2, "pass"), required: { ...required, unchecked: [] } }], () => "question");
    expect(report.requests[0]).toMatchObject({ k: 2, passes: 1, pass_k: false, incomplete: 1 });
    expect(passKLines(report).join("\n")).toMatch(/QA-01\t1\/2 passed\tpass\^2 incomplete\t\(1 passed with a required check not checked\)/);
  });
});

it("retains original artifact and unchanged-model requirements when a recheck omits them", () => {
  const ids = requiredCheckIds({ require_unchanged_model: true, artifact_expectations: [{ path: "a.pdf" }, { path: "b.pdf" }] });
  expect(ids).toEqual(["model.unchanged", "artifacts[0]", "artifacts[1]"]);
  expect(requiredCoverage(ids, []).missing).toEqual(ids);
  expect(requiredCheckIds({ require_unchanged_model: false })).toEqual([]);
});
