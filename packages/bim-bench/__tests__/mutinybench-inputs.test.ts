/** @jest-environment node */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { readStdioCommand } from "../src/agents/builtin";
import { main } from "../src/cli";
import { readerData, writeReader } from "../src/reader";
import { landingCall, toolBody } from "../src/script-flow";

test("a malformed stdio command is refused before transport startup", () => {
  for (const text of ["{", "null", '{"command":" ","args":[]}', '{"command":"node","args":[5]}']) {
    expect(() => readStdioCommand(text)).toThrow(/MUTINYBENCH_MCP_STDIO_JSON/);
  }
  expect(readStdioCommand('{"command":"node","args":["a b",""],"extra":true}')).toEqual({ command: "node", args: ["a b", ""] });
});

test("only a well-formed preview supplies apply arguments", () => {
  const reply = (text: string) => toolBody({ content: [{ type: "text", text }] });
  expect(reply("plain answer")).toEqual({ message: "plain answer" });
  expect(reply("{broken")).toEqual({ message: "{broken" });
  const preview = { status: "previewed", apply_with: { args: { output_hash: "h", future: [1] } }, extra: true };
  const parsed = reply(JSON.stringify(preview));
  expect(parsed).toEqual(preview);
  expect(landingCall(parsed, null)).toEqual({ tool: "bim_apply_output", args: preview.apply_with.args });
  for (const apply_with of [{ args: [] }, { args: "x" }, { args: {}, tool: false }]) {
    expect(() => reply(JSON.stringify({ ...preview, apply_with }))).toThrow(/MCP tool reply/);
    expect(landingCall({ ...preview, apply_with }, null)).toBeNull();
  }
});

test("a malformed external flag stops report before writing, and an older manifest still works", async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "bench-report-"));
  try {
    const dir = path.join(root, "saved");
    mkdirSync(dir);
    const file = path.join(dir, "manifest.json");
    const legacy = { agent_name: "noop", agent_builtin: true };
    writeFileSync(file, JSON.stringify({ ...legacy, request_set: { external: "false" } }));
    const report = () => main(["report", "saved", "--out", root]);
    await expect(report()).rejects.toThrow(/request_set.external/);
    expect(existsSync(path.join(dir, "index.json"))).toBe(false);
    writeFileSync(file, JSON.stringify(legacy));
    await expect(report()).resolves.toBe(0);
    expect(existsSync(path.join(dir, "reader.html"))).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the reader preserves older events and names a damaged trace before replacing files", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "bench-reader-"));
  try {
    const dir = path.join(root, "T-01", "1");
    mkdirSync(dir, { recursive: true });
    const summary = {
      schema: "mutinybench.summary/1", run_id: "old", request_id: "T-01", rep: 1,
      agent: { name: "noop", command: "noop" },
      request: { id: "T-01", task: "test", discipline: "test", clarity: "", model: "empty", setup_script: null, text: "Read." },
      started_at: "2026-01-01T00:00:00Z", ended_at: "2026-01-01T00:00:01Z", wall_ms: 1000, phases_ms: {},
      attribution: "agent", harness_fault: null, agent_exit: null, usage: null, reply: { text: "", source: "stdout", chars: 0 },
      mcp: { sessions: 0, client: null, tools_listed: null, tool_calls: 0, tool_errors: 0, unanswered_calls: 0, protocol_errors: 0, server_requests: [], calls: [] },
      applied: { apply_calls: 0, saved: 0, revision_before: 0, revision_after: 0 },
      model: { id: "empty", before_fp: "", after_fp: null, diff: null },
      flags: { connected: false, called_tools: false, replied: false, applied: false, model_changed: false, timed_out: false, exit_nonzero: false, harness_fault: false },
    };
    writeFileSync(path.join(dir, "summary.json"), JSON.stringify(summary));
    const trace = path.join(dir, "trace.jsonl");
    const event = { type: "future_event", extra: 7 };
    writeFileSync(trace, JSON.stringify(event) + '\n{"type":');
    expect(readerData(root).runs[0]?.events).toEqual([event]);
    const output = writeReader(root);
    const previous = readFileSync(output, "utf8");
    writeFileSync(trace, '{"type":"mcp"}\n' + JSON.stringify(event));
    expect(() => writeReader(root)).toThrow(/trace\.jsonl/);
    expect(readFileSync(output, "utf8")).toBe(previous);
    writeFileSync(trace, JSON.stringify(event));
    writeFileSync(path.join(dir, "checks.json"), '{"verdict":"pass","items":"bad"}');
    expect(() => writeReader(root)).toThrow(/checks\.json/);
    expect(readFileSync(output, "utf8")).toBe(previous);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
