// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { runEnergyPlusEpJson } from "../src/runner";

const finished = (count: number) => `EnergyPlus Completed Successfully-- 16 Warning; ${count} Severe Errors; Elapsed Time=00hr 05min 36.62sec`;
const warning = "   ** Warning ** There are 5 nominally unused constructions in input.";
const warmup = [
  '   ** Severe  ** CheckWarmupConvergence: Loads Initialization, Zone="ZONE_A" did not converge after 25 warmup days.',
  "   **   ~~~   ** ..Max Heat Load Comparison = 0.8736 vs Loads Convergence Tolerance=4.00E-002 - Fail Convergence",
].join("\r\n");

function run(err?: string, end?: string, stdout = "EnergyPlus Completed Successfully.\n", stderr = "") {
  return runEnergyPlusEpJson({ epJson: {} }, {
    skipVersionCheck: true,
    execFileFn: async (_file, _args, { cwd }) => {
      if (!cwd) throw new Error("Missing run directory");
      if (err !== undefined) await writeFile(join(cwd, "eplusout.err"), err);
      if (end !== undefined) await writeFile(join(cwd, "eplusout.end"), end);
      await writeFile(join(cwd, "eplustbl.json"), '{"report":"diagnostic"}');
      return { stdout, stderr };
    },
  });
}

it("rejects a zero-exit run with severe warmup errors and preserves the zone diagnosis", async () => {
  const log = [warning, warmup, "   ************* EnergyPlus Warmup Error Summary. During Warmup: 0 Warning; 6 Severe Errors.",
    "   ************* EnergyPlus Sizing Error Summary. During Sizing: 6 Warning; 0 Severe Errors.",
    "   ************* " + finished(6)].join("\r\n");
  const result = await run(log, finished(6));
  expect(result).toMatchObject({
    ok: false, status: "failed", code: "simulation_failed", exitCode: 0, errText: log,
    summaryJson: { report: "diagnostic" },
  });
  expect(result.error).toMatch(/6 severe errors.*CheckWarmupConvergence.*ZONE_A/i);
  expect(result.warnings).toContainEqual(expect.stringMatching(/^Severe: .*Fail Convergence/));
  expect(result.inputDigest).toBeUndefined();
});

it.each([
  [warmup, finished(0)],
  ["   ************* " + finished(1), undefined],
  ["   ************* EnergyPlus Warmup Error Summary. During Warmup: 0 Warning; 1 Severe Error.", finished(0)],
  [finished(0), finished(6)],
  [undefined, finished(1)],
])("does not let a missing or clean report override a severe signal, case %#", async (err, end) => {
  const result = await run(err, end);
  expect(result).toMatchObject({ ok: false, status: "failed", code: "simulation_failed", exitCode: 0 });
  expect(result.error).toMatch(/severe error/i);
});

it.each([
  [warning + "\n" + finished(0), finished(0)],
  [undefined, finished(0)],
  ["   ** Warning ** Check construction named 3 Severe Errors.", undefined],
  [undefined, undefined],
])("accepts warning-only runs with tables, case %#", async (err, end) => {
  expect(await run(err, end)).toMatchObject({ ok: true, status: "succeeded", exitCode: 0 });
});

const fatalSummary = "EnergyPlus Terminated--Fatal Error Detected. 0 Warning; 0 Severe Errors; Elapsed Time=00hr 00min  0.05sec";

it.each([
  [fatalSummary, "", ""],
  [finished(0), finished(7), ""],
  [finished(0), "", finished(7)],
  [finished(0), "", fatalSummary],
  [undefined, "", "Program terminated: EnergyPlus Terminated--Error(s) Detected."],
  [undefined, "", "   ** Severe  ** simulation detail"],
  [undefined, "   **  Fatal  ** simulation detail", ""],
])("refuses contradictory or console-only diagnostics without disclosing console text, case %#", async (end, stdout, stderr) => {
  const result = await run(undefined, end, stdout, stderr);
  expect(result).toMatchObject({ ok: false, status: "failed", code: "simulation_failed", exitCode: 0 });
  expect(result.inputDigest).toBeUndefined();
  expect(result.error).not.toContain("simulation detail");
});

it("allows warning and continuation text quoting a failure", async () => {
  const log = "  ** Warning ** Construction named " + fatalSummary + "\n  ** ~~~ ** " + finished(7);
  expect(await run(log, finished(0), finished(0), log)).toMatchObject({ ok: true, status: "succeeded" });
});

it("keeps the highest count across overlapping streams", async () => {
  const pair = "   ** Severe  ** First\n   ** Severe  ** Second";
  expect((await run(undefined, finished(1), pair, pair)).error).toMatch(/2 severe errors/);
});
