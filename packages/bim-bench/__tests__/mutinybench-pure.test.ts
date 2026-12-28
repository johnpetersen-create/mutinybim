/**
 * @jest-environment node
 */
import { agentServiceFault, attributionOf, effectiveAttribution, environmentFault, isRunnerStartFailure, runnerHealthVerdict } from "../src/attribution";
import { DEFAULT_PROMPT_TEMPLATE, agentEnv, quoteArg, readAgentReport, renderCommand, renderPrompt, type AgentVars } from "../src/command";
import { diffFingerprints, fingerprintElement, fingerprintModel, stableJson } from "../src/fingerprint";
import { actionFor, classifyRun, parseRequestSet, parseRunArgs, planRuns, resumeProblems, runKeys, selectRequests, type RunIdentity } from "../src/plan";
import { checkedNotes, readerHtml } from "../src/reader";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { declaredReads, landingCall } from "../src/script-flow";
import { WireRecorder, toolResultBody, type TraceEvent } from "../src/wire";

// The pure parts of the MutinyBench runner. No model, no tool server and no agent is started here.

describe("fingerprint and diff", () => {
  const wall = { id: "w1", kind: "wall", name: "North", start: { x: 0, y: 0 }, end: { x: 10, y: 0 }, version: 3, authoredRev: 7 };

  test("key order and the bookkeeping fields don't change a fingerprint", () => {
    const again = { authoredRev: 99, version: 4, end: { y: 0, x: 10 }, start: { y: 0, x: 0 }, name: "North", kind: "wall", id: "w1" };
    expect(fingerprintElement(again)).toBe(fingerprintElement(wall));
    expect(stableJson({ b: 1, a: undefined, c: [{ z: 1, y: 2 }] })).toBe('{"b":1,"c":[{"y":2,"z":1}]}');
  });

  test("a real change does, and a nested field called version still counts", () => {
    expect(fingerprintElement({ ...wall, end: { x: 11, y: 0 } })).not.toBe(fingerprintElement(wall));
    expect(fingerprintElement({ id: "p", kind: "part", type: { id: "t", version: 1 } })).not.toBe(fingerprintElement({ id: "p", kind: "part", type: { id: "t", version: 2 } }));
  });

  test("the diff lists added, removed and changed elements by kind", () => {
    const before = fingerprintModel({ revision: 1, elements: { w1: wall, d1: { id: "d1", kind: "opening", mark: "101A" }, s1: { id: "s1", kind: "drawing_item", shape: "markup" } }, settings: { a: 1 } });
    const after = fingerprintModel({
      revision: 2,
      elements: { w1: { ...wall, version: 4, end: { x: 12, y: 0 } }, s1: { id: "s1", kind: "drawing_item", shape: "markup", version: 9 }, p1: { id: "p1", kind: "part", mark: "L-2C" } },
      settings: { a: 1 },
    });
    const diff = diffFingerprints(before, after);
    expect(diff.revision).toEqual([1, 2]);
    expect(diff.added).toEqual([{ id: "p1", kind: "part", label: "L-2C" }]);
    expect(diff.removed).toEqual([{ id: "d1", kind: "opening", label: "101A" }]);
    expect(diff.changed).toEqual([{ id: "w1", kind: "wall", label: "North" }]);
    expect(diff.unchanged).toBe(1);
    expect(diff.by_kind).toEqual({ added: { part: 1 }, removed: { opening: 1 }, changed: { wall: 1 } });
    expect(diff.any_change).toBe(true);
  });

  test("the same model read twice has no difference; a settings change alone is a difference", () => {
    const model = { revision: 5, elements: [wall], settings: { minStraightMm: 100 }, connections: [] };
    const same = diffFingerprints(fingerprintModel(model), fingerprintModel(JSON.parse(JSON.stringify(model))));
    expect(same.any_change).toBe(false);
    expect(same.unchanged).toBe(1);
    const moved = diffFingerprints(fingerprintModel(model), fingerprintModel({ ...model, settings: { minStraightMm: 50 } }));
    expect(moved.settings_changed).toBe(true);
    expect(moved.any_change).toBe(true);
    expect(fingerprintModel(model).model_fp).not.toBe(fingerprintModel({ ...model, settings: { minStraightMm: 50 } }).model_fp);
  });
});

describe("the agent command", () => {
  const vars: AgentVars = {
    request: `add a 14" branch; don't touch $HOME`,
    prompt: "P",
    request_file: "/r/request.txt",
    prompt_file: "/r/prompt.txt",
    mcp_url: "http://127.0.0.1:4000/mcp",
    mcp_stdio: "node bridge.ts http://127.0.0.1:4000/mcp",
    mcp_stdio_json: "{}",
    mcp_config: "/r/mcp.json",
    workspace: "/r/workspace",
    run_id: "run-1",
    request_id: "RJ-01",
    rep: "2",
    model_id: "rooftop-unit",
    time_limit_s: "600",
    reply_file: "/r/reply.txt",
    usage_file: "/r/usage.json",
  };

  test("placeholders are filled; free text goes in as one quoted argument", () => {
    expect(renderCommand("agent --mcp {mcp_url} --id {request_id}-{rep} -p {request}", vars, "posix")).toBe(`agent --mcp http://127.0.0.1:4000/mcp --id RJ-01-2 -p 'add a 14" branch; don'\\''t touch $HOME'`);
    expect(renderCommand("agent {request}", vars, "win32")).toBe(`agent "add a 14\\" branch; don't touch $HOME"`);
    expect(quoteArg("two\nlines", "win32")).toBe('"two lines"');
    expect(quoteArg("two\nlines", "posix")).toBe("'two\nlines'");
  });

  test("an unknown placeholder is refused in words, and JSON braces are left alone", () => {
    expect(() => renderCommand("agent {reqest}", vars, "posix")).toThrow(/\{reqest\}.*Placeholders: \{request\}/);
    expect(renderCommand(`agent --json '{"a": 1}' {run_id}`, vars, "posix")).toBe(`agent --json '{"a": 1}' run-1`);
  });

  test("every placeholder is also an environment variable", () => {
    const env = agentEnv(vars);
    expect(env.MUTINYBENCH_REQUEST).toBe(vars.request);
    expect(env.MUTINYBENCH_MCP_URL).toBe(vars.mcp_url);
    expect(env.MUTINYBENCH_TIME_LIMIT_S).toBe("600");
    expect(Object.keys(env)).toHaveLength(Object.keys(vars).length);
  });

  test("the prompt template takes the request and the model id, and a $ in the request stays as typed", () => {
    expect(renderPrompt(DEFAULT_PROMPT_TEMPLATE, "cost is $& more", "small-office")).toContain('model "small-office"');
    expect(renderPrompt("{request}", "cost is $& more", "m")).toBe("cost is $& more");
  });

  test("the reply is the reply file, else a JSON result on standard output, else standard output", () => {
    expect(readAgentReport({ stdout: "ignored", replyFile: "from file", usageFile: null })).toEqual({ reply: { text: "from file", source: "reply_file" }, usage: null });
    const printed = JSON.stringify({ type: "result", result: "All done.", total_cost_usd: 0.12, num_turns: 4, usage: { input_tokens: 900, output_tokens: 45 } });
    expect(readAgentReport({ stdout: printed, replyFile: null, usageFile: null })).toEqual({ reply: { text: "All done.", source: "stdout_json" }, usage: { input_tokens: 900, output_tokens: 45, cost_usd: 0.12, turns: 4 } });
    expect(readAgentReport({ stdout: "plain words\n", replyFile: null, usageFile: '{"input_tokens": 10, "model": "m-1"}' })).toEqual({ reply: { text: "plain words\n", source: "stdout" }, usage: { input_tokens: 10, model: "m-1" } });
    expect(readAgentReport({ stdout: "  \n", replyFile: null, usageFile: "not json" })).toEqual({ reply: { text: "", source: "none" }, usage: null });
  });
});

describe("the plan", () => {
  const set = parseRequestSet(
    [
      { id: "RJ-01", task: "route_join", model: "rooftop-unit", request: "a", setup_script: null, reference_script: "reference/RJ-01.ts" },
      { id: "QA-02", task: "question", model: "electrical-room", request: "b" },
      { id: "FR-12", task: "fault_review", model: "plumbing-riser", request: "c", setup_script: "setup/FR-12.ts" },
    ]
      .map((r) => JSON.stringify(r))
      .join("\n"),
  );

  test("the request set is read line by line, and a bad line is named", () => {
    expect(set.map((r) => [r.id, r.setup_script])).toEqual([["RJ-01", null], ["QA-02", null], ["FR-12", "setup/FR-12.ts"]]);
    expect(() => parseRequestSet('{"id":"A","task":"t","model":"m","request":"r"}\n{oops')).toThrow("Line 2 of the request set isn't JSON.");
    expect(() => parseRequestSet('{"id":"A","task":"t","model":"m"}')).toThrow('Line 1 of the request set has no "request".');
    expect(() => parseRequestSet('{"id":"../A","task":"t","model":"m","request":"r"}')).toThrow(/valid folder name/);
    expect(() => parseRequestSet('{"id":"A","task":"t","model":"m","request":"r"}\n{"id":"A","task":"t","model":"m","request":"r"}')).toThrow("The id A is in the request set twice.");
  });

  test("--only and --task pick requests in the set's order, and an unknown name is an error", () => {
    expect(selectRequests(set, { only: ["FR-12", "RJ-01"] }).map((r) => r.id)).toEqual(["RJ-01", "FR-12"]);
    expect(selectRequests(set, { task: ["question"] }).map((r) => r.id)).toEqual(["QA-02"]);
    expect(selectRequests(set, { only: ["RJ-01"], task: ["question"] })).toEqual([]);
    expect(() => selectRequests(set, { only: ["RJ-99"] })).toThrow("--only names RJ-99, not in the request set.");
    expect(() => selectRequests(set, { task: ["routing"] })).toThrow(/Tasks in the set: route_join, question, fault_review/);
  });

  test("a finished run is skipped, an interrupted or harness-faulted one restarts from clean", () => {
    expect(classifyRun(null, null)).toBe("missing");
    expect(classifyRun(["trace.jsonl", "workspace"], null)).toBe("interrupted");
    expect(classifyRun(["trace.jsonl", "summary.json"], null)).toBe("interrupted");
    expect(classifyRun(["trace.jsonl", "summary.json"], { attribution: "agent" })).toBe("finished");
    expect(classifyRun(["trace.jsonl", "summary.json"], { attribution: "timeout" })).toBe("finished");
    expect(classifyRun(["trace.jsonl", "summary.json"], { attribution: "harness_fault" })).toBe("faulted");
    // The script runner didn't start: the run says nothing about the agent, so resume runs it again.
    expect(classifyRun(["trace.jsonl", "summary.json"], { attribution: "environment" })).toBe("faulted");
    expect((["missing", "finished", "faulted", "interrupted"] as const).map(actionFor)).toEqual(["run", "skip", "restart", "restart"]);

    const keys = runKeys(set.slice(0, 2), 2);
    expect(keys).toEqual([{ requestId: "RJ-01", rep: 1 }, { requestId: "RJ-01", rep: 2 }, { requestId: "QA-02", rep: 1 }, { requestId: "QA-02", rep: 2 }]);
    const onDisk: Record<string, ReturnType<typeof classifyRun>> = { "RJ-01/1": "finished", "RJ-01/2": "interrupted", "QA-02/1": "faulted" };
    expect(planRuns(keys, (k) => onDisk[`${k.requestId}/${k.rep}`] ?? "missing").map((p) => p.action)).toEqual(["skip", "restart", "restart", "run"]);
  });

  test("a run folder is resumed only with the settings it was started with", () => {
    const saved: RunIdentity = { agent_name: "noop", agent_command: "node noop", request_set_sha256: "abc", repo_commit: "19bb686", time_limit_s: 600, approve: "auto", prompt_template: "{request}" };
    expect(resumeProblems(saved, { ...saved })).toEqual([]);
    expect(resumeProblems(saved, { ...saved, repo_commit: "fffffff", time_limit_s: 60 })).toEqual(['the repository commit changed (was "19bb686", now "fffffff")', "the time limit changed (was 600, now 60)"]);
  });

  test("run arguments", () => {
    expect(parseRunArgs(["--agent", "noop"])).toMatchObject({ agent: "noop", agentCommand: null, repeat: 1, jobs: null, timeLimitS: 600, approve: "auto", only: [], task: [] });
    expect(parseRunArgs(["--agent", "mine", "--agent-command", "x {request}", "--only", "RJ-01, QA-02", "--only", "FR-12", "--task", "question", "--repeat", "3", "--jobs", "2", "--time-limit", "90", "--run-id", "r1", "--approve", "ask"])).toMatchObject({
      agent: "mine",
      agentCommand: "x {request}",
      only: ["RJ-01", "QA-02", "FR-12"],
      task: ["question"],
      repeat: 3,
      jobs: 2,
      timeLimitS: 90,
      runId: "r1",
      approve: "ask",
    });
    expect(parseRunArgs([])).toMatchObject({ error: expect.stringMatching(/^Name the agent with --agent\./) });
    expect(parseRunArgs(["--agent", "noop", "--repeat", "0"])).toMatchObject({ error: expect.stringMatching(/^--repeat is a whole number, 1 or more, not 0\./) });
    expect(parseRunArgs(["--agent", "noop", "--run-id", "../x"])).toMatchObject({ error: expect.stringMatching(/^--run-id must be/) });
    expect(parseRunArgs(["--agent", "noop", "--run-id", ".."])) .toMatchObject({ error: expect.stringMatching(/^--run-id must be/) });
    expect(parseRunArgs(["--agent", "noop", "--fast"])).toMatchObject({ error: expect.stringMatching(/^Unknown option --fast\./) });
  });
});

describe("what the tool server saw", () => {
  function recorded() {
    const events: TraceEvent[] = [];
    let clock = 0;
    const recorder = new WireRecorder((e) => events.push(e), () => clock);
    const at = (ms: number, dir: "in" | "out", message: unknown, session = 1) => {
      clock = ms;
      recorder.record({ dir, session, message });
    };
    return { events, recorder, at };
  }

  test("a tool call and its answer are joined, in order, with timing and status", () => {
    const { events, recorder, at } = recorded();
    at(5, "in", { jsonrpc: "2.0", id: 0, method: "initialize", params: { clientInfo: { name: "some-agent", version: "2.1" } } });
    at(6, "out", { jsonrpc: "2.0", id: 0, result: { serverInfo: { name: "mutinybim" } } });
    at(7, "in", { jsonrpc: "2.0", method: "notifications/initialized" });
    at(8, "in", { jsonrpc: "2.0", id: 1, method: "tools/list" });
    at(9, "out", { jsonrpc: "2.0", id: 1, result: { tools: [{ name: "bim_run_script" }, { name: "bim_apply_output" }] } });
    at(100, "in", { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "bim_run_script", arguments: { model_id: "m", script: { source: "x" } } } });
    at(900, "out", { jsonrpc: "2.0", id: 2, result: { content: [{ type: "text", text: '{"status":"previewed","steps":1}' }] } });
    at(950, "in", { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "bim_apply_output", arguments: {} } });
    at(960, "out", { jsonrpc: "2.0", id: 9, method: "elicitation/create", params: { message: "Approve?" } });
    at(970, "in", { jsonrpc: "2.0", id: 9, result: { action: "accept" } });
    at(990, "out", { jsonrpc: "2.0", id: 3, result: { isError: true, content: [{ type: "text", text: "Not applied: stale preview." }] } });
    at(1000, "in", { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "bim_model_summary", arguments: { model_id: "m" } } });

    const stats = recorder.stats();
    expect(stats.client).toEqual({ name: "some-agent", version: "2.1" });
    expect(stats.tools_listed).toEqual(["bim_run_script", "bim_apply_output"]);
    expect(stats.server_requests).toEqual(["elicitation/create"]);
    expect(stats.calls).toEqual([
      { call_id: "1:2", seq: 1, name: "bim_run_script", started_ms: 100, duration_ms: 800, is_error: false, status: "previewed" },
      { call_id: "1:3", seq: 2, name: "bim_apply_output", started_ms: 950, duration_ms: 40, is_error: true, status: null },
      { call_id: "1:4", seq: 3, name: "bim_model_summary", started_ms: 1000, duration_ms: null, is_error: null, status: null },
    ]);
    const calls = events.filter((e) => e.type.startsWith("tool_call"));
    expect(calls.map((e) => [e.type, e.seq])).toEqual([["tool_call_start", 1], ["tool_call_end", 1], ["tool_call_start", 2], ["tool_call_end", 2], ["tool_call_start", 3]]);
    expect(calls[0]).toMatchObject({ name: "bim_run_script", arguments: { model_id: "m", script: { source: "x" } }, t_ms: 100 });
    expect(calls[1]).toMatchObject({ result: { status: "previewed", steps: 1 }, duration_ms: 800 });
    expect(calls[3]).toMatchObject({ result: "Not applied: stale preview.", is_error: true });
    // The agent's answer to the server's question is not mistaken for a tool answer.
    expect(events.find((e) => e.type === "mcp" && e.answers === "elicitation/create")).toMatchObject({ dir: "in" });
  });

  test("the same request id on two connections is two calls, and a protocol error is an error", () => {
    const { recorder, at } = recorded();
    at(1, "in", { id: 1, method: "tools/call", params: { name: "a" } }, 1);
    at(2, "in", { id: 1, method: "tools/call", params: { name: "b" } }, 2);
    at(3, "out", { id: 1, error: { code: -32602, message: "bad arguments" } }, 2);
    at(4, "out", { id: 1, result: { content: [{ type: "text", text: "ok" }] } }, 1);
    const stats = recorder.stats();
    expect(stats.sessions).toBe(2);
    expect(stats.protocol_errors).toBe(1);
    expect(stats.calls.map((c) => [c.call_id, c.name, c.is_error, c.duration_ms])).toEqual([["1:1", "a", false, 3], ["2:1", "b", true, 1]]);
  });

  test("a tool answer is parsed when it is JSON and kept as text when it is not", () => {
    expect(toolResultBody({ content: [{ type: "text", text: '{"status":"saved"}' }] })).toEqual({ is_error: false, json: { status: "saved" }, text: null, other_content: 0 });
    expect(toolResultBody({ content: [{ type: "text", text: "{not json" }, { type: "image", data: "…" }] })).toEqual({ is_error: false, json: null, text: "{not json", other_content: 1 });
    expect(toolResultBody(undefined)).toEqual({ is_error: false, json: null, text: null, other_content: 0 });
  });
});

describe("the request sets on disk", () => {
  const dir = path.join(__dirname, "..", "requests");
  const sets = readdirSync(dir).filter((f) => f.endsWith(".jsonl"));

  // The runner runs setup and reference scripts. Probes only document a refusal; v2's were never copied here, v3's are.
  test.each(sets)("%s reads, and every script the runner needs is there", (file) => {
    const requests = parseRequestSet(readFileSync(path.join(dir, file), "utf8"));
    expect(requests.length).toBeGreaterThan(0);
    const fields = file === "requests-100.v2.jsonl" ? (["setup_script", "reference_script"] as const) : (["setup_script", "reference_script", "probe_script"] as const);
    const missing = requests.flatMap((r) =>
      fields
        .map((field) => r[field])
        .filter((rel): rel is string => typeof rel === "string" && rel !== "")
        .filter((rel) => path.isAbsolute(rel) || rel.split(/[\\/]/).includes("..") || !existsSync(path.join(dir, rel)))
        .map((rel) => `${r.id}: ${rel}`),
    );
    expect(missing).toEqual([]);
  });

  test("v3 is v3 plus the archetype batch less the ten dropped: 119 requests", () => {
    const ids = parseRequestSet(readFileSync(path.join(dir, "requests.v3.jsonl"), "utf8")).map((r) => r.id);
    expect(ids).toHaveLength(119);
    for (const dropped of ["RJ-04", "RJ-07", "RJ-12", "RJ-13", "RJ-19", "ED-05", "ED-12", "ED-14", "AR-07", "SZ-09"]) expect(ids).not.toContain(dropped);
    for (const kept of ["ED-07", "GV-01", "PA-01", "XD-03"]) expect(ids).toContain(kept);
  });
});

describe("small helpers", () => {
  test("a preview lands with the tool it names; a part script's save_as is filled in", () => {
    const edits = { status: "previewed", apply_with: { tool: "bim_apply_output", args: { model_id: "m", output_hash: "h" } } };
    expect(landingCall(edits, null)).toEqual({ tool: "bim_apply_output", args: { model_id: "m", output_hash: "h" } });
    const parts = { status: "previewed", apply_with: { tool: "bim_save_part_type", args: { output_hash: "h", save_as: { key: "<firm>.<name>", name: "<name>", version: "1.0.0" } } } };
    expect(landingCall(parts, { key: "mutinybench.pa_01", name: "PA-01", version: "1.0.0" })).toEqual({ tool: "bim_save_part_type", args: { output_hash: "h", save_as: { key: "mutinybench.pa_01", name: "PA-01", version: "1.0.0" } } });
    expect(landingCall({ status: "reported" }, null)).toBeNull();
    expect(landingCall({ status: "has_issues", apply_with: edits.apply_with }, null)).toBeNull();
  });

  test("a script's declared reads are read from its text", () => {
    expect(declaredReads('export default defineScript({ kind: "route", reads: { levels: true, kinds: ["wall", "part"] }, run() {} })')).toEqual({ levels: true, kinds: ["wall", "part"] });
    expect(() => declaredReads("export default defineScript({ run() {} })")).toThrow(/declares no reads/);
  });

  test("notes sent by the reader are checked before they are written", () => {
    const ok = checkedNotes(JSON.stringify({ schema: "mutinybench.notes/1", run_id: "r1", notes: { "RJ-01/1": { note: "Branched off the return.", updated_at: "2026-12-01T10:00:00Z" }, "QA-02/1": { note: "  " } } }));
    expect("text" in ok && JSON.parse(ok.text)).toEqual({ schema: "mutinybench.notes/1", run_id: "r1", notes: { "RJ-01/1": { note: "Branched off the return.", updated_at: "2026-12-01T10:00:00Z" } } });
    expect(checkedNotes("{")).toEqual({ problem: "The notes aren't JSON." });
    expect(checkedNotes('{"notes":{}}')).toEqual({ problem: "That isn't a MutinyBench notes file." });
    expect(checkedNotes(JSON.stringify({ schema: "mutinybench.notes/1", notes: { "../../x": { note: "a" } } }))).toEqual({ problem: 'The note for "../../x" isn\'t a note.' });
  });

  test("the reader is one page with its data inside and nothing fetched from outside", () => {
    const html = readerHtml({ manifest: { run_id: "r1" }, runs: [{ key: "RJ-01/1", summary: { request: { text: "</script><b>x" } } as never, events: [], stderr_tail: "" }] });
    expect(html).not.toMatch(/<script[^>]+src=|<link|https?:\/\/(?!127\.0\.0\.1)/);
    expect(html).not.toContain("</script><b>x");
    expect(html).toContain("\\u003c/script>\\u003cb>x");
    expect(html).toContain("--mutiny-surface");
    expect(html.match(/#[0-9a-fA-F]{6}\b/g)?.every((hex) => html.indexOf(hex) < html.indexOf("*{box-sizing"))).toBe(true);
  });
});

describe("who a run belongs to", () => {
  // The words the tool server sent in full-sonnet-1 when the script process never started (Windows 0xC0000142).
  const startFailure = {
    status: "stopped",
    code: "runner_error",
    message:
      "The script couldn't be run here: the script process exited 3221225794 before answering. It ended before it was ready, so the script machine didn't start. That is the script machine, not a mistake in the script, so don't rewrite the script: run it once more as it is, and if it fails the same way tell the person.",
  };
  const end = (seq: number, name: string, result: unknown) => ({ type: "tool_call_end", seq, call_id: `1:${seq}`, name, result });

  test("an agent its model service stopped (a usage limit) is the environment's, not the agent's", () => {
    // What Claude Code printed in the 2026-12-01 rerun when the 5-hour limit was hit: exit 1, no tool calls.
    const limited = JSON.stringify({ type: "result", subtype: "success", is_error: true, terminal_reason: "api_error", api_error_status: 429, api_error_type: "rate_limit_error", api_error: "usage_limit_reached", result: "You've hit your 5-hour limit", num_turns: 1, total_cost_usd: 0 });
    expect(agentServiceFault(limited)).toEqual({ tool: "agent", seq: 0, message: "The agent's model service stopped it: usage_limit_reached (429): You've hit your 5-hour limit", source: "agent_service" });
    expect(agentServiceFault(JSON.stringify({ type: "result", is_error: true, terminal_reason: "api_error" }))?.message).toBe("The agent's model service stopped it: api_error");
    // An agent that ended with an error of its own, a normal result, or text: the agent's.
    expect(agentServiceFault(JSON.stringify({ type: "result", is_error: true, result: "I couldn't finish" }))).toBeNull();
    expect(agentServiceFault(JSON.stringify({ type: "result", is_error: false, result: "Done." }))).toBeNull();
    expect(agentServiceFault("Done. api_error")).toBeNull();
    expect(attributionOf({ harnessFault: false, environment: agentServiceFault(limited) !== null, timedOut: false })).toBe("environment");
  });

  test("the runner's start failure is told apart from other runner errors and from script errors", () => {
    expect(isRunnerStartFailure(startFailure)).toBe(true);
    expect(isRunnerStartFailure({ status: "stopped", code: "runner_error", message: "The script couldn't be run here: the script process printed something that isn't a result" })).toBe(false);
    expect(isRunnerStartFailure({ status: "stopped", code: "script_error", message: "It ended before it was ready" })).toBe(false);
    expect(isRunnerStartFailure({ status: "previewed" })).toBe(false);
    expect(isRunnerStartFailure("exited before it was ready")).toBe(false);
  });

  test("the health check passes only when the trivial script ran and reported", () => {
    expect(runnerHealthVerdict({ status: "reported", report: { runner_health: { levels: 2 } } })).toEqual({ ok: true, status: "reported", message: "" });
    const down = runnerHealthVerdict(startFailure);
    expect(down.ok).toBe(false);
    expect(down.message).toMatch(/^the script runner didn't start: The script couldn't be run here/);
    expect(runnerHealthVerdict({ status: "stopped", code: "script_error", message: "ctx.model.levels is not a function" })).toMatchObject({ ok: false, message: "the trivial script answered stopped (script_error): ctx.model.levels is not a function" });
    expect(runnerHealthVerdict({ message: "Unknown tool" }).ok).toBe(false);
  });

  test("a run whose script call met the start failure is the environment's, not the agent's", () => {
    const events = [
      { type: "tool_call_start", seq: 1, name: "bim_query_model" },
      end(1, "bim_query_model", startFailure),
      end(2, "bim_check_output", { status: "checked", findings: [] }),
      end(3, "bim_run_script", { status: "stopped", code: "script_error", message: "x is not defined" }),
      end(4, "bim_run_script", startFailure),
      end(5, "bim_run_script", startFailure),
    ];
    expect(environmentFault(events)).toEqual({ tool: "bim_run_script", seq: 4, message: startFailure.message.slice(0, 400) });
    // A tool that runs no script doesn't count, whatever it says.
    expect(environmentFault(events.slice(0, 4))).toBeNull();
    expect(environmentFault([end(1, "bim_check_output", startFailure)])).toMatchObject({ tool: "bim_check_output", seq: 1 });
    // The apply runs the script again: full-sonnet-1 RJ-21 previewed fine and both applies met the runner down.
    expect(environmentFault([end(10, "bim_run_script", { status: "previewed" }), end(11, "bim_apply_output", startFailure)])).toMatchObject({ tool: "bim_apply_output", seq: 11 });
  });

  test("a harness fault wins, then the environment, then the time limit", () => {
    expect(attributionOf({ harnessFault: false, environment: false, timedOut: false })).toBe("agent");
    expect(attributionOf({ harnessFault: false, environment: false, timedOut: true })).toBe("timeout");
    expect(attributionOf({ harnessFault: false, environment: true, timedOut: true })).toBe("environment");
    expect(attributionOf({ harnessFault: true, environment: true, timedOut: true })).toBe("harness_fault");
  });

  test("a summary written before the environment attribution is read again from its trace", () => {
    const events = [end(2, "bim_run_script", startFailure)];
    expect(effectiveAttribution({ attribution: "agent" }, events)).toEqual({ attribution: "environment", rederived: true });
    expect(effectiveAttribution({ attribution: "timeout" }, events)).toEqual({ attribution: "environment", rederived: true });
    expect(effectiveAttribution({ attribution: "agent" }, [])).toEqual({ attribution: "agent", rederived: false });
    expect(effectiveAttribution({ attribution: "harness_fault" }, events)).toEqual({ attribution: "harness_fault", rederived: false });
  });
});
