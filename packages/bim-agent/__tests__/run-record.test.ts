/**
 * @jest-environment node
 */
// SPDX-License-Identifier: Apache-2.0
//
// The run record (run-record.ts) on the recorded-reply runs the loop tests use: real core tools in process, an
// in-memory model server, the local script runner. The record is off unless asked for, is kept as the run goes (the
// apply line before the apply is sent), holds the script's SHA-384 and the preview it is pinned to, and never keeps a
// key, a token or a local path.

import { createHash } from "node:crypto";
import path from "node:path";
import { startInMemoryModelServer, starterModel, type LocalModelServer } from "@permitzip/bim-mcp/local";
import {
  agentAiClient, AGENT_RECORD_FORMAT, askPerson, cleanForRecord, runAgent, startLocalAgent, type AgentRecordEntry, type AgentRunRecord, type LocalAgent,
} from "../src";
import { addLevelTurns, LEVEL_SCRIPT, RECORDED_ENDPOINT, recordedReplies, resolveSecret, ROUTES, type Turn } from "./recorded";

jest.setTimeout(300_000);

const REPO = path.resolve(__dirname, "../../..");
const MODEL = "record-test";
const KEY = "sk-" + "x".repeat(24);
const TASK = `Add a level called Level 2 at 3.5 m. My key is ${KEY}; the plans are in C:\\Users\\someone\\Desktop\\plans.ifc and /home/someone/plans.ifc.`;
const SECRET_SCRIPT = LEVEL_SCRIPT.replace('parameters: {},', `parameters: {},\n  // token: ${KEY}`);

let server: LocalModelServer;
let agent: LocalAgent;
let sentApply: string[] = [];

beforeAll(async () => {
  server = startInMemoryModelServer();
  await server.seed(starterModel(MODEL));
  agent = await startLocalAgent({ server, repoRoot: REPO, approval: () => askPerson(async () => "yes"), runId: "run-record-1", agentName: "test agent" });
  // Note when the apply reaches the tool, to show the record's apply line was made before it.
  const call = agent.tools.call.bind(agent.tools);
  agent.tools.call = async (name, args, meta, signal) => {
    if (name === "bim_apply_output") sentApply.push("tool");
    return call(name, args, meta, signal);
  };
});

afterAll(async () => {
  await agent?.close();
  await server?.close();
});

async function run(turns: readonly Turn[], record?: Parameters<typeof runAgent>[0]["record"], task = TASK) {
  const replies = recordedReplies(turns);
  const ai = agentAiClient({ endpoints: [RECORDED_ENDPOINT], router: { routes: ROUTES }, fetch: replies.fetch, resolveSecret }, agent.state);
  return runAgent({ task, modelId: MODEL, ai, tools: agent.tools, state: agent.state, ...(record ? { record } : {}) });
}

const sha384 = (text: string) => `sha384:${createHash("sha384").update(text, "utf8").digest("hex")}`;

describe("the agent run record", () => {
  it("keeps the plan, each call's script and preview, what it read, the applies and the outcome, as the run goes", async () => {
    const [plan, ...work] = addLevelTurns(MODEL);
    const turns: Turn[] = [
      plan!,
      { tool: "bim_query_elements", args: { model_id: MODEL, kind: "level" } },
      ...work.map((t) => ("tool" in t && t.tool === "bim_check_output" ? { ...t, args: { script: { source: SECRET_SCRIPT } } } : t)),
    ];
    const streamed: AgentRecordEntry[] = [];
    sentApply = [];
    const result = await run(turns, { onEntry: (e) => { streamed.push(e); if (e.type === "apply-sent") sentApply.push("record"); } });
    expect(result.status).toBe("done");
    expect(result.applies).toEqual([expect.objectContaining({ status: "saved", landed: true })]);
    const record = result.record as AgentRunRecord;

    expect(record).toMatchObject({
      format: AGENT_RECORD_FORMAT, runId: "run-record-1", agentName: "test agent", modelId: MODEL, startRevision: 0,
      plan: expect.stringContaining("building.level"), status: "done", reason: "finished", cut: { sources: 0, entries: 0 },
    });
    // Every entry was handed out as it was made, in order; the end line comes last.
    expect(streamed).toEqual(record.entries);
    expect(record.entries.map((e) => e.type === "call" ? e.tool : e.type)).toEqual([
      "plan", "bim_query_elements", "bim_script_reference", "bim_check_output", "bim_run_script", "apply-sent", "apply", "bim_apply_output", "end"]);
    // The apply line went out before the apply reached the tool.
    expect(sentApply).toEqual(["record", "tool"]);

    const calls = record.entries.flatMap((e) => (e.type === "call" ? [e] : []));
    const [query, reference, check, preview] = calls;
    expect(query).toMatchObject({ ok: true, queried: ["level-1"] });
    expect(reference).toMatchObject({ ok: true, lookup: "search: level" });
    expect(check).toMatchObject({ ok: true, status: "ok", findings: 0, script: { digest: sha384(SECRET_SCRIPT) } });
    expect(preview).toMatchObject({
      ok: true, status: "previewed",
      script: { source: LEVEL_SCRIPT, digest: sha384(LEVEL_SCRIPT) },
      preview: { status: "previewed", changes: { creates: 1, edits: 0, deletes: 0 }, findings: 0, binding: { outputHash: expect.stringMatching(/^sha256:[0-9a-f]{64}$/), baseRevision: 0 } },
    });
    // The apply line names the previewed script by the same digest, and the binding its preview gave.
    const sent = record.entries.find((e) => e.type === "apply-sent");
    expect(sent).toEqual({
      type: "apply-sent", step: expect.any(Number), scriptDigest: sha384(LEVEL_SCRIPT),
      outputHash: preview?.preview?.binding?.outputHash, baseRevision: 0,
    });
    expect(record.entries.find((e) => e.type === "apply")).toMatchObject({ status: "saved", landed: true, revision: 1, approvedBy: "ask:person", verdict: "verified" });

    expect(record.read).toEqual({ elementIds: ["level-1"], lookups: ["search: level"] });
    expect(record.applies).toEqual([expect.objectContaining({ status: "saved", landed: true, revision: 1, changedIds: [expect.stringMatching(/^level-\w+$/)] })]);
    expect(record.outcome?.readBack).toMatchObject({ status: "confirmed", revision: 1 });
    expect(record.receipts).toHaveLength(result.receipts.length);
    expect(record.agentRun).toEqual(result.agentRun);

    // No key, token or local path anywhere in the record, though the task and a script held them.
    const text = JSON.stringify(record);
    expect(text).not.toContain(KEY);
    expect(text).not.toContain("sk-test-not-real");
    expect(text).not.toMatch(/someone/);
    expect(record.task).toBe("Add a level called Level 2 at 3.5 m. My key is [redacted]; the plans are in [path] and [path].");
    expect(check?.script?.source).toContain("// token: [redacted]");
  });

  it("is off unless asked for", async () => {
    const result = await run([{ text: "No plan." }, { text: "Nothing to do." }], undefined, "Say hello.");
    expect(result.status).toBe("done");
    expect(result.record).toBeUndefined();
  });

  it("leaves script sources out past its size cap, keeps their digests and always says how the run ended", async () => {
    const result = await run([
      { text: "I will check the script." },
      { tool: "bim_check_output", args: { script: { source: LEVEL_SCRIPT } } },
      { text: "Checked; nothing applied." },
    ], { maxBytes: 1_200 }, "Check a script.");
    const record = result.record as AgentRunRecord;
    const check = record.entries.find((e) => e.type === "call");
    expect(check).toMatchObject({ tool: "bim_check_output", script: { source: null, digest: sha384(LEVEL_SCRIPT) } });
    expect(record.cut.sources).toBe(1);
    expect(record.entries.at(-1)).toMatchObject({ type: "end", status: "done", reason: "finished" });

    const refused = await run([{ text: "x" }], { maxBytes: -1 }, "x");
    expect(refused).toMatchObject({ status: "failed", reason: "error", message: "record maxBytes must be a non-negative whole number.", steps: 0 });
  });
});

describe("cleanForRecord", () => {
  it("cuts local paths and keys but keeps kit imports, units and server addresses", () => {
    expect(cleanForRecord('import { units } from "@permitzip/bim-script"; units.m(3.5) at ws://localhost:3725/sync')).toBe(
      'import { units } from "@permitzip/bim-script"; units.m(3.5) at ws://localhost:3725/sync');
    expect(cleanForRecord("read /Users/a/b.ifc, D:/work/x.json and file:///tmp/y")).toBe("read [path], [path] and [path]");
    expect(cleanForRecord("Authorization: Bearer abc.def.ghi")).not.toContain("abc.def");
    expect(cleanForRecord("x".repeat(50), 10)).toHaveLength(10);
  });
});
