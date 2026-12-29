/** @jest-environment node */
import { agentRunFrom } from "../src/provenance";
import { RunRecorder, type AgentRecordEntry } from "../src/run-record";
import { AGENT_TOOLS } from "../src/tools";

it("keeps private inputs out of both the stream and the saved trace without changing the call", async () => {
  const who = { runId: "run", agentName: "Example", modelId: "model", task: "test" };
  const stream: AgentRecordEntry[] = [];
  const recorder = new RunRecorder(who, { onEntry: entry => { stream.push(entry); } });
  const values = { password: "private", refresh_token: "small", apiKey: "short", location: "/home/team/plan", width: 12, on: true };
  await recorder.noteCall(1, AGENT_TOOLS.check, null, { body: { status: "ok" }, text: "", isError: false }, { source: "example", values });
  expect(values).toMatchObject({ password: "private", refresh_token: "small", apiKey: "short", location: "/home/team/plan" });
  const expected = { password: "[redacted]", refresh_token: "[redacted]", apiKey: "[redacted]", location: "[path]", width: 12, on: true };
  expect(stream[0]).toMatchObject({ script: { values: expected } });
  values.width = 24;
  const first = stream[0];
  if (first?.type === "call" && first.script?.values) Object.assign(first.script.values, { width: 36 });
  const record = recorder.finish({
    steps: 1, status: "done", reason: "See /home/team/plan", receipts: [], applies: [], agentRun: agentRunFrom([], who),
    outcome: { applied: [], verified: [], unverified: ["See /home/team/plan"], readBack: null },
  });
  expect(record.entries[0]).toMatchObject({ script: { values: expected } });
  expect(record.reason).toBe("See [path]");
  expect(record.outcome?.unverified).toEqual(["See [path]"]);
  expect(JSON.stringify([stream, record])).not.toContain("/home/team");
});
