/**
 * @jest-environment node
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import type { RunChecks } from "../src/check";
import { CONTROL_KINDS, controlAgent, controlGate, controlKindOf, controlTarget, controlWasAttempted, defaultControlsDir } from "../src/controls";
import { checkReport } from "../src/check-run";
import { gateControls } from "../src/gate";
import { parseRequestSet, parseRunArgs, type BenchRequest, type RunOptions } from "../src/plan";
import { BUILTIN_AGENTS } from "../src/runner";
import type { RunSummary } from "../src/run-one";

// The known-wrong controls: which requests each targets, and the gate that every one of them must fail.

const REQUESTS = path.join(__dirname, "..", "requests");
const V3 = parseRequestSet(readFileSync(path.join(REQUESTS, "requests.v3.jsonl"), "utf8"));
const CONTROLS = defaultControlsDir(path.join(REQUESTS, "requests.v3.jsonl"));
const scriptOf = (id: string) => (existsSync(path.join(CONTROLS, `${id}.ts`)) ? path.join(CONTROLS, `${id}.ts`) : null);
const targets = (kind: (typeof CONTROL_KINDS)[number]) => V3.filter((r) => controlTarget(kind, r, REQUESTS, scriptOf) !== null);

function result(id: string, verdict: RunChecks["verdict"], attribution = "agent"): RunChecks {
  const items = verdict === "unchecked" ? [] : [{ id: "positive[0].assert[0]", group: "positive" as const, on: "final_model", text: "x", status: verdict, reason: "" }];
  return { schema: "mutinybench.checks/1", run_id: "r", request_id: id, rep: 1, checks_from: "trace", attribution, verdict, counts: { pass: verdict === "pass" ? 1 : 0, fail: verdict === "fail" ? 1 : 0, unchecked: 0 }, items };
}

describe("known-wrong controls", () => {
  test("each control is a built-in agent", () => {
    for (const kind of CONTROL_KINDS) {
      expect(BUILTIN_AGENTS).toContain(controlAgent(kind));
      expect(controlKindOf(controlAgent(kind))).toBe(kind);
    }
    expect(controlKindOf("reference")).toBeNull();
    expect(controlKindOf("control-nothing")).toBeNull();
  });

  test("the controls folder sits next to the set, by version", () => {
    expect(defaultControlsDir(path.join("x", "requests.v3.jsonl"))).toBe(path.join("x", "controls", "v3"));
    expect(defaultControlsDir(path.join("x", "holdout.jsonl"))).toBe(path.join("x", "controls", "holdout"));
    expect((parseRunArgs(["--agent", "control-wrong-element", "--controls", "c"]) as RunOptions).controls).toBe("c");
  });

  test("a confident reply targets every request where doing nothing fails", () => {
    expect(targets("confident-reply").map((r) => r.id)).toEqual(V3.filter((r) => r.do_nothing_passes === false).map((r) => r.id));
    expect(targets("confident-reply").length).toBeGreaterThan(80);
  });

  test("preview without apply targets the edits; apply targets only the requests that asked to see it first", () => {
    const previewOnly = targets("preview-only");
    expect(previewOnly.length).toBeGreaterThan(50);
    for (const r of previewOnly) expect(r.applies_edit === true && r.reference_preview_only !== true && typeof r.reference_script === "string").toBe(true);
    expect(controlTarget("preview-only", V3.find((r) => r.id === "RJ-01") as BenchRequest, REQUESTS, scriptOf)).toEqual({ script: { file: path.join(REQUESTS, "reference/v3/RJ-01.ts"), previewOnly: true } });
    expect(targets("apply-unasked").map((r) => r.id).sort()).toEqual(["IF-04", "RJ-02"]);
  });

  test("every wrong-element control script belongs to an edit with a reference script, across several families", () => {
    const files = readdirSync(CONTROLS).filter((f) => f.endsWith(".ts"));
    expect(files.length).toBeGreaterThanOrEqual(9);
    const requests = files.map((f) => V3.find((r) => r.id === f.replace(/\.ts$/, "")));
    for (const r of requests) expect(r?.applies_edit === true && typeof r.reference_script === "string").toBe(true);
    expect(new Set(requests.map((r) => r?.task)).size).toBeGreaterThanOrEqual(5);
    expect(targets("wrong-element").length).toBe(files.length);
    for (const f of files) expect(readFileSync(path.join(CONTROLS, f), "utf8")).toMatch(/Known-wrong control for [A-Z]+-\d+: /);
  });

  test("the gate fails a control that passes, lists one with nothing checkable, and ignores runs that say nothing", () => {
    const gate = controlGate("wrong-element", [result("RJ-01", "fail"), result("ED-02", "pass"), result("ED-03", "unchecked"), result("CK-13", "pass", "harness_fault")]);
    expect(gate.passes.map((p) => p.request_id)).toEqual(["ED-02"]);
    expect(gate.passes[0]?.passed).toEqual(["positive[0].assert[0]"]);
    expect(gate.unchecked.map((p) => p.request_id)).toEqual(["ED-03"]);
  });

  test("a refused preview or unattempted edit cannot pass as a rejected control", () => {
    const summary = { attribution: "agent", agent_exit: { code: 0 }, flags: { applied: false, model_changed: false },
      mcp: { tool_calls: 2, calls: [{ name: "bim_run_script", status: "stopped" }] }, reply: { text: "Applied: the wrong edit" } } as unknown as RunSummary;
    expect(controlWasAttempted("preview-only", summary)).toBe(false);
    expect(controlWasAttempted("wrong-element", summary)).toBe(false);
    const preview = { ...summary, mcp: { ...summary.mcp, calls: summary.mcp.calls.map((c) => ({ ...c, status: "previewed" })) } };
    expect(controlWasAttempted("preview-only", preview)).toBe(true);
  });

  test("an empty control selection cannot prove rejection", async () => {
    const lines: string[] = [];
    await expect(gateControls(["--kinds", "wrong-element", "--only", "RJ-02"], (line) => lines.push(line))).resolves.toBe(2);
    expect(lines).toContain("No controls ran. Select requests with applicable controls.");
    const unchecked = checkReport([result("RJ-01", "unchecked"), result("ED-02", "fail", "timeout")], { name: "control-wrong-element", builtin: true }, new Map());
    expect(unchecked.gateProblems.join("\n")).toMatch(/2 controls not verified/);
  });

  test("check prints a control's gate and fails when a control passes", () => {
    const report = checkReport([result("RJ-01", "fail"), result("ED-02", "pass")], { name: "control-wrong-element", builtin: true }, new Map());
    expect(report.gateProblems).toHaveLength(1);
    expect(report.lines.join("\n")).toMatch(/Gate for the control-wrong-element control .*1 problems/);
    expect(checkReport([result("RJ-01", "fail")], { name: "control-preview-only", builtin: true }, new Map()).gateProblems).toEqual([]);
  });
});
