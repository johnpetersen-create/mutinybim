/**
 * @jest-environment node
 *
 * An EnergyPlus run (thermal.runEnergyPlus) can outlast the 60 s an MCP client
 * waits for a tool call. A read-only bim_run_script that waits for one answers
 * "pending" and says that the same call reads the result. The simulation goes
 * on and runs once.
 */
import { resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { LOCAL_SCHEMAS, createBimToolServer, type ScriptAnalysisResult } from "../src";
import { createLocalHost, startInMemoryModelServer, starterModel, type LocalModelServer } from "../src/local";
import { withSuiteRunner } from "../testing/local-runner";

type Body = Record<string, unknown>;
const REPO_ROOT = resolve(__dirname, "../../..");
const runner = withSuiteRunner(REPO_ROOT);
const ANSWER_MS = 150;

const source = (calls: string): string => `import { defineScript, thermal } from "@permitzip/bim-script";
export default defineScript({ kind: "layout", reads: { all: true }, parameters: {}, run(ctx) {
  ${calls}
  ctx.label("Simulate");
} });`;

describe("bim_run_script answers pending while a simulation runs", () => {
  let models: LocalModelServer;
  let client: Client;
  let dispose: (() => void) | undefined;
  /** Ends each simulation, in the order they started. */
  let ends: ((results: readonly ScriptAnalysisResult[]) => void)[] = [];
  const dryRuns: (boolean | undefined)[] = [];

  const call = async (args: Body, name = "bim_run_script"): Promise<Body> => JSON.parse(((await client.callTool({ name, arguments: args })).content as { text: string }[])[0]!.text) as Body;

  const connect = async (answerMs: number): Promise<void> => {
    installFirstPartyAddOns();
    ends = [];
    dryRuns.length = 0;
    models = startInMemoryModelServer();
    await models.seed(starterModel("demo"));
    const host = createLocalHost({
      server: models, repoRoot: REPO_ROOT, runner, approve: "auto",
      runAnalyses: ({ dryRun }) => { dryRuns.push(dryRun); return new Promise((done) => ends.push(done)); },
    });
    dispose = () => host.dispose();
    const server = createBimToolServer({ schemas: LOCAL_SCHEMAS, host: { ...host, applyAnswerMs: answerMs } });
    const [a, b] = InMemoryTransport.createLinkedPair();
    client = new Client({ name: "simulation-pending-test", version: "1.0.0" });
    await Promise.all([server.connect(b), client.connect(a)]);
  };
  afterEach(async () => {
    await client.close();
    dispose?.();
    await models.close();
  });

  it("says the same call reads the result, and the same call does, simulated once", async () => {
    await connect(ANSWER_MS);
    const args = { model_id: "demo", script: { source: source('thermal.runEnergyPlus(ctx, { label: "Slow run", writeback: false });') } };
    const pending = await call(args);
    expect(pending).toMatchObject({ status: "pending", waiting_for: "simulating", run_id: expect.stringMatching(/^run_/), model_id: "demo" });
    expect(pending.message).toMatch(/simulation is still running on the server/);
    expect(pending.next).toMatch(/^Call bim_run_script again with exactly the same arguments/);
    expect(pending.next).not.toMatch(/render|print|branch/);

    // Still running: pending again, with the same id.
    expect(await call(args)).toMatchObject({ status: "pending", waiting_for: "simulating", run_id: pending.run_id });

    ends[0]!([{ engine: "energyplus_native", label: "Slow run", status: "completed", summary: { stagedUnits: { units: [{ occupiedHours: 10 }] } } }]);
    const read = await call(args);
    expect(read).toMatchObject({ status: "reported", run_id: pending.run_id, analyses: [{ status: "completed", summary: { stagedUnits: { units: [{ occupiedHours: 10 }] } } }] });
    expect([ends.length, dryRuns]).toEqual([1, [true]]);
  });

  it("says a save waits for its simulation, not for the model server", async () => {
    await connect(ANSWER_MS);
    const done: readonly ScriptAnalysisResult[] = [{ engine: "energyplus_native", status: "completed", writebackCommands: [{ type: "update_level", levelId: "level-1", name: "Simulated" }] }];
    const args = { model_id: "demo", script: { source: source('thermal.runEnergyPlus(ctx, { label: "Saved run", writeback: true });') } };
    /** Sends the same call until its answer is `ready`. */
    const until = async (tool: string, sent: Body, ready: (body: Body) => boolean): Promise<Body> => {
      for (let n = 0; n < 100; n += 1) { const body = await call(sent, tool); if (ready(body)) return body; }
      throw new Error("still pending");
    };
    await until("bim_run_script", args, (b) => b.waiting_for === "simulating");
    ends[0]!(done);
    const preview = await until("bim_run_script", args, (b) => b.status !== "pending");
    const apply = (preview.apply_with as { args: Body }).args;
    const pending = await until("bim_apply_output", apply, (b) => b.waiting_for === "simulating" || b.status !== "pending");
    expect(pending).toMatchObject({ status: "pending", waiting_for: "simulating", apply_id: expect.any(String) });
    expect(pending.message).toMatch(/simulation is still running/);
    ends[1]!(done);
    expect(await until("bim_apply_output", apply, (b) => b.status !== "pending")).toMatchObject({ status: "saved" });
    expect(dryRuns).toEqual([true, false]);
  });

  it("says a save with edits waits for the simulation after it, and saves once", async () => {
    await connect(ANSWER_MS);
    const args = { model_id: "demo", script: { source: source('ctx.edit({ type: "update_level", levelId: "level-1", name: "Edited" }); thermal.runEnergyPlus(ctx, { label: "After the edit", writeback: false });') } };
    const until = async (tool: string, sent: Body, ready: (body: Body) => boolean): Promise<Body> => {
      for (let n = 0; n < 100; n += 1) { const body = await call(sent, tool); if (ready(body)) return body; }
      throw new Error("still pending");
    };
    const done: readonly ScriptAnalysisResult[] = [{ engine: "energyplus_native", status: "completed", summary: {} }];
    let preview = await until("bim_run_script", args, (b) => b.waiting_for === "simulating" || b.status !== "pending");
    if (preview.status === "pending") { ends[0]!(done); preview = await until("bim_run_script", args, (b) => b.status !== "pending"); }
    const before = ends.length;
    const apply = (preview.apply_with as { args: Body }).args;
    const pending = await until("bim_apply_output", apply, (b) => b.waiting_for === "simulating" || b.status !== "pending");
    expect(pending).toMatchObject({ status: "pending", waiting_for: "simulating", apply_id: expect.any(String) });
    ends[before]!(done);
    const saved = await until("bim_apply_output", apply, (b) => b.status !== "pending");
    expect(saved).toMatchObject({ status: "saved", analyses: [{ status: "completed" }] });
    // The same call again reads that save: nothing is saved or simulated twice.
    expect((await until("bim_apply_output", apply, (b) => b.status !== "pending")).revision).toBe(saved.revision);
    expect(ends.length).toBe(before + 1);
  });

  it("answers in one call when the simulation ends in time", async () => {
    await connect(30_000);
    const answer = call({ model_id: "demo", script: { source: source('thermal.runEnergyPlus(ctx, { label: "Quick run", writeback: false });') } });
    while (ends.length === 0) await new Promise((next) => setTimeout(next, 5));
    ends[0]!([{ engine: "energyplus_native", status: "completed", summary: {} }]);
    expect(await answer).toMatchObject({ status: "reported", analyses: [{ status: "completed" }] });
  });
});
