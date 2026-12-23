/**
 * @jest-environment node
 *
 * One model, one answer: the `clashes` option of bim_run_script,
 * `checks.clashReport` in a script and `mutiny check` each run the clash check
 * in a process of their own, and name the same clashes. Each is started fresh
 * here, so nothing loaded by one can help another.
 */
import { execFile } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { ONE_ANSWER, hardClashes, hollowUnitModel } from "../../bim-script-runner/__tests__/fixtures/hollow-unit";
import { modelFileText } from "../src/model-file";

const run = promisify(execFile);
const ROOT = path.resolve(__dirname, "../../..");
const options = { cwd: ROOT, encoding: "utf8", timeout: 170_000, maxBuffer: 16 * 1024 * 1024 } as const;

/** What a fresh tool server answers on its first and second call. */
async function toolServer(mode: "read" | "place"): Promise<unknown> {
  const { stdout } = await run(process.execPath, ["--import", "tsx", path.join(__dirname, "fixtures/clash-answers.ts"), mode], options);
  return JSON.parse(stdout.trim().split("\n").at(-1) ?? "");
}

/** What `mutiny check` prints for the model file; an error found exits 1. */
async function mutinyCheck(file: string): Promise<string[]> {
  const stdout = await run(process.execPath, ["packages/bim-cli/bin/mutiny.mjs", "check", file, "--json"], options)
    .then((r) => r.stdout, (err: { readonly code?: unknown; readonly stdout?: string }) => {
      if (err.code !== 1) throw err;
      return err.stdout ?? "";
    });
  return hardClashes((JSON.parse(stdout) as { readonly coordination: unknown }).coordination);
}

const same = { option: ONE_ANSWER, script: ONE_ANSWER };

it("the clashes option, a script and mutiny check name the same clash, on the first call too", async () => {
  installFirstPartyAddOns();
  const dir = mkdtempSync(path.join(tmpdir(), "clash-one-answer-"));
  try {
    const file = path.join(dir, "unit.model.json");
    writeFileSync(file, modelFileText(hollowUnitModel("answers")));
    const [server, check] = await Promise.all([toolServer("read"), mutinyCheck(file)]);
    expect(server).toEqual({ readyAtStart: false, first: same, second: same });
    expect(check).toEqual(ONE_ANSWER);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 180_000);

it("a script that places the model's first modeled part gets the same answer on the first call", async () => {
  expect(await toolServer("place")).toEqual({ readyAtStart: false, first: same, second: same });
}, 180_000);
