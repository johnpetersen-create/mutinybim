/**
 * @jest-environment node
 *
 * The shear plate example in the real script process, from its own source file, and its ZIP through the exporter the
 * script tools use: the same report and the same bytes every time.
 */
// SPDX-License-Identifier: Apache-2.0
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { asRevision, DEFAULT_SETTINGS, executeCommand, withUpgradePolicy } from "@permitzip/bim-kernel";
import type { ModelState } from "@permitzip/bim-kernel/types";
import { parseScriptOutput, RUNNER_CONTRACT, sliceModel } from "@permitzip/bim-script";
import { serverProtocol } from "@permitzip/bim-sync";
import { buildScriptRunner } from "../../bim-script-runner/src/build";
import { superviseRun } from "../../bim-script-runner/src/supervisor";
import { exportScriptRequests } from "../src/scripts/export-files";

const root = resolve(__dirname, "../../.."), source = readFileSync(join(root, "packages/bim-script/examples/shear-plate-fabrication.ts"), "utf8");
let dir = "", childFile = "";
beforeAll(async () => {
  installFirstPartyAddOns();
  dir = realpathSync(mkdtempSync(join(tmpdir(), "shear-plate-")));
  childFile = (await buildScriptRunner(join(dir, "runner"), root, { optInAddOns: [] })).child;
}, 300_000);
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const empty: ModelState = { modelId: "shear-plate", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
async function run(text: string) {
  const r = await superviseRun({ source: text, scriptHash: "sha256:shear-plate", values: {}, slice: sliceModel(empty, { all: true }, [], [...serverProtocol().features]) }, { nodePath: process.execPath, childFile, limits: RUNNER_CONTRACT });
  if (!r.ok) return { refused: r.message };
  const output = parseScriptOutput(r.output);
  if (output.kind !== "edits") throw new Error(output.kind);
  return { output };
}

it("runs in the script process and exports the same ZIP twice", async () => {
  const [first, second] = [await run(source), await run(source)];
  expect(first.refused).toBeUndefined();
  expect(second).toEqual(first);
  const output = first.output;
  if (!output) throw new Error("no output");
  let model = empty;
  for (const command of output.batches) {
    const r = withUpgradePolicy(() => true, () => executeCommand(model, command));
    if (!r.ok) throw new Error(r.error.message);
    model = r.model;
  }
  const files: Uint8Array[] = [];
  const write = () => exportScriptRequests(model, output.exports ?? [], { timeStamp: "2026-12-30T00:00:00Z", persist: async (f) => { files.push(f.bytes); } });
  const [a, b] = [await write(), await write()];
  expect(a[0]).toMatchObject({ fileName: "NOT-FOR-FABRICATION_shear-plates.zip" });
  expect(b).toEqual(a);
  expect(files).toHaveLength(2);
  expect(Buffer.from(files[0] ?? []).equals(Buffer.from(files[1] ?? []))).toBe(true);
  if (process.env.SHEAR_PLATE_OUT) writeFileSync(process.env.SHEAR_PLATE_OUT, files[0] ?? new Uint8Array());
}, 120_000);

it("stops the script when the connection contradicts itself", async () => {
  const wrong = source.replace("height: inch(9)", "height: inch(10)");
  expect(wrong).not.toBe(source);
  expect((await run(wrong)).refused).toMatch(/plateHeight/);
}, 120_000);
