/** @jest-environment node */
import { noteScriptMs, stage, withStages, type CallStages } from "../src/scripts/stages";
import { ScriptRunQueue } from "@permitzip/bim-script-runner";

describe("where a script call's time went", () => {
  let clock: jest.SpyInstance;
  let now = 0;
  beforeEach(() => { now = 0; clock = jest.spyOn(performance, "now").mockImplementation(() => now); });
  afterEach(() => clock.mockRestore());
  const spend = async (ms: number) => { now += ms; };

  it("counts a stage inside another once, and says what no stage covers", async () => {
    let told: CallStages | undefined;
    await withStages("bim_apply_output", async () => {
      await spend(7);
      await stage("read the model", async () => {
        await spend(100);
        await stage("read linked models", () => spend(40));
      });
      noteScriptMs(12);
      await stage("read linked models", () => spend(3));
    }, (call) => { told = call; });
    expect(told).toEqual({ tool: "bim_apply_output", ms: 150, stages: { "read linked models": 43, "read the model": 100 }, unnamedMs: 7, scriptMs: 12 });
  });

  it("reports a call that fails, and runs a stage outside any call", async () => {
    const told: CallStages[] = [];
    await expect(withStages("bim_run_script", () => stage("save", async () => { await spend(9); throw new Error("no"); }), (call) => told.push(call))).rejects.toThrow("no");
    expect(told).toMatchObject([{ ms: 9, stages: { save: 9 } }]);
    await expect(stage("save", () => 4)).resolves.toBe(4);
  });

  it("logs one line for a slow call, and none for a quick one or one that waited for a person", async () => {
    const log = jest.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      await withStages("bim_apply_output", () => stage("save", () => spend(100)));
      await withStages("bim_apply_output", () => stage("wait for approval", () => spend(60_000)));
      expect(log).not.toHaveBeenCalled();
      await withStages("bim_apply_output", () => stage("save", () => spend(6_000)));
      expect(log).toHaveBeenCalledTimes(1);
      expect(log).toHaveBeenCalledWith(expect.stringContaining("slow script call"), { tool: "bim_apply_output", ms: 6_000, stages: { save: 6_000 }, unnamedMs: 0 });
    } finally {
      log.mockRestore();
    }
  });

  it("counts a run that another person's run starts toward the call that queued it", async () => {
    const seen: Record<string, CallStages> = {};
    const runNow = () => stage("in the box", async () => { await Promise.resolve(); await spend(20); return { ok: false as const, code: "runner_error" as const, message: "", ms: 0 }; });
    const queue = new ScriptRunQueue({ maxRunning: 1, runNow });
    const request = { discover: "x", offset: 0, addOns: [] };
    await Promise.all(["a", "b"].map((who) => withStages(who, () => stage("wait for a script turn", () => queue.enqueue(who, request)), (call) => { seen[who] = call; })));
    // Without the caller's own context, both runs would count toward "a".
    expect(seen.a?.stages["in the box"]).toBe(20);
    expect(seen.b?.stages["in the box"]).toBe(20);
  });
});
