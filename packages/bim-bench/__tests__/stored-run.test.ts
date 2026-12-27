/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { scoreRunFolder } from "../src/check-run";
import { main } from "../src/cli";
import { parseRunArgs } from "../src/plan";
import { MANIFEST_SCHEMA, readSummaries, runCommand } from "../src/runner";

let out: string;
beforeEach(() => { out = mkdtempSync(path.join(tmpdir(), "mutinybench-stored-")); });
afterEach(() => { rmSync(out, { recursive: true, force: true }); });

const manifest = { agent_name: "noop", agent_builtin: true };
function save(id: string) {
  const dir = path.join(out, id, "1");
  mkdirSync(dir, { recursive: true });
  const request = { id, task: "question", model: "empty", check_positive: [{ on: "reply", any: ["ok"] }] };
  const start = JSON.stringify({ type: "run_start", request, required_checks: ["positive[0]"] });
  const summary = { run_id: "case", request_id: id, rep: 1, attribution: "agent",
    request: { model: "empty" }, model: { diff: null }, reply: { text: "ok" } };
  writeFileSync(path.join(dir, "summary.json"), JSON.stringify(summary));
  writeFileSync(path.join(dir, "trace.jsonl"), start + "\n");
  return { dir, summary, start };
}

test("a partial older summary can be graded, but cannot certify a finished run on resume", () => {
  const { dir, start } = save("A");
  writeFileSync(path.join(dir, "trace.jsonl"), start + '\n{"type":');
  expect(scoreRunFolder(out, manifest, null).lines.join("\n")).toContain("A/1\tPASS");
  expect(() => readSummaries(out)).toThrow(/summary\.json/);
});

test("invalid stored evidence leaves all previous scores intact", () => {
  const first = save("A"), second = save("B");
  const scores = [path.join(first.dir, "checks.json"), path.join(second.dir, "checks.json"), path.join(out, "pass_k.json")];
  for (const file of scores) writeFileSync(file, "previous");
  const grade = () => scoreRunFolder(out, manifest, null);
  const trace = path.join(second.dir, "trace.jsonl");
  writeFileSync(trace, second.start + "\nnull\n");
  expect(grade).toThrow(/trace\.jsonl line 2/);
  writeFileSync(trace, first.start + "\n");
  expect(grade).toThrow(/does not match/);
  writeFileSync(trace, second.start + "\n");
  writeFileSync(path.join(second.dir, "summary.json"), JSON.stringify({ ...second.summary, rep: "1" }));
  expect(grade).toThrow(/summary\.json.*rep/);
  for (const file of scores) expect(readFileSync(file, "utf8")).toBe("previous");
});

test("resume refuses a damaged repetition plan before preparing the run or replacing its manifest", async () => {
  const dir = path.join(out, "case");
  mkdirSync(dir);
  const file = path.join(dir, "manifest.json");
  const saved = JSON.stringify({ ...manifest, schema: MANIFEST_SCHEMA, run_id: "case", created_at: new Date(0).toISOString(),
    agent_command: "previous command", request_set_sha256: "0".repeat(64), repo_commit: "previous commit",
    time_limit_s: 600, approve: "auto", prompt_template: "previous template", planned_reps: { "AR-02": "2" } });
  writeFileSync(file, saved);
  const options = parseRunArgs(["--agent", "noop", "--only", "AR-02", "--run-id", "case", "--out", out]);
  if ("error" in options) throw new Error(options.error);
  const lines: string[] = [];
  expect(await runCommand(options, line => lines.push(line))).toBe(2);
  expect(lines.join("\n")).toMatch(/manifest\.json.*planned_reps/);
  expect(readFileSync(file, "utf8")).toBe(saved);
  expect(existsSync(path.join(dir, "_models"))).toBe(false);
});

test.each(["missing", "empty", "no start", "empty request", "duplicate start"])("folder scoring rejects a %s trace before an overlay can replace evidence", (kind) => {
  const first = save("A"), second = save("B");
  const trace = path.join(second.dir, "trace.jsonl");
  const scores = [path.join(first.dir, "checks.json"), path.join(second.dir, "checks.json"), path.join(out, "pass_k.json")];
  for (const file of scores) writeFileSync(file, "previous");
  if (kind === "missing") rmSync(trace);
  if (kind === "empty") writeFileSync(trace, "");
  if (kind === "no start") writeFileSync(trace, '{"type":"run_end"}\n');
  if (kind === "empty request") writeFileSync(trace, '{"type":"run_start","request":{}}\n');
  if (kind === "duplicate start") writeFileSync(trace, second.start + "\n" + second.start);
  const text = JSON.stringify({ id: "B", task: "question", model: "empty", request: "Reply ok", check_positive: [{ on: "reply", any: ["ok"] }] });
  expect(() => scoreRunFolder(out, manifest, { text, name: "repair" })).toThrow(/trace\.jsonl.*run_start/);
  for (const file of scores) expect(readFileSync(file, "utf8")).toBe("previous");
});

test("folder scoring refuses a damaged versioned summary before replacing scores", () => {
  const { dir, summary } = save("A");
  writeFileSync(path.join(dir, "summary.json"), JSON.stringify({ ...summary, schema: "mutinybench.summary/1" }));
  expect(() => scoreRunFolder(out, manifest, null)).toThrow(/summary\.json/);
  expect(existsSync(path.join(dir, "checks.json"))).toBe(false);
  expect(existsSync(path.join(out, "pass_k.json"))).toBe(false);
});

test("CLI check grades an older summary and warns that the previous reader may be stale", async () => {
  const { dir } = save("A");
  writeFileSync(path.join(out, "manifest.json"), JSON.stringify(manifest));
  const reports = ["index.json", "reader.html"].map(name => path.join(out, name));
  for (const file of reports) writeFileSync(file, "previous");
  const output = jest.spyOn(process.stdout, "write").mockReturnValue(true);
  try {
    await expect(main(["check", path.basename(out), "--out", path.dirname(out)])).resolves.toBe(0);
    expect(output).toHaveBeenCalledWith(expect.stringMatching(/index\.json and reader\.html.*stale/));
  } finally {
    output.mockRestore();
  }
  expect(readFileSync(path.join(dir, "checks.json"), "utf8")).toContain('"verdict": "pass"');
  expect(readFileSync(path.join(out, "pass_k.json"), "utf8")).toContain('"pass_k": true');
  for (const file of reports) expect(readFileSync(file, "utf8")).toBe("previous");
});
