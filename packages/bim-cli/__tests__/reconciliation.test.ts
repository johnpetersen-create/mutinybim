/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { starterModel } from "@permitzip/bim-mcp/local";
import { InMemoryBranchHost, type InMemoryHostSnapshot } from "@permitzip/bim-sync";
import { runMutiny, type MutinyIo } from "../src/cli";
import { modelFileText } from "../src/model-file";

function fixture() {
  const encoder = new TextEncoder();
  const files = new Map<string, Uint8Array>(["local", "survey"].map(id => [id, encoder.encode(modelFileText(starterModel(id)))]));
  const answers: string[] = [], errors: string[] = [];
  const io: MutinyIo = {
    repoRoot: process.cwd(),
    stdout: text => answers.push(text), stderr: text => errors.push(text),
    readFile: async path => files.get(path) ?? new Uint8Array(),
    readFileIfExists: async path => files.get(path) ?? null,
    writeFile: async () => { throw Error("An input was overwritten"); },
    writeNewFile: async (path, data) => {
      if (files.has(path)) return false;
      files.set(path, data);
      return true;
    },
  };
  const run = (values: object, ...more: string[]) => runMutiny(["run", "host.reconciliation", "--model", "local",
    "--source-model", "survey", "--values", JSON.stringify(values), "--json", ...more], io);
  return { run, answers, errors, files, io };
}
const request = { name: "Compare survey", revision: 0, destination: 0, "keep.level-1": true };

test("file reconciliation reports, rehearses and restores a genuine destination branch without modifying either input", async () => {
  const { run, answers, files } = fixture();
  const originals = [...files.entries()];
  expect(await run({})).toBe(0);
  expect(JSON.parse(answers[0]!)).toMatchObject({ status: "reported", rows: [{ target: "level-1" }] });
  expect(await run({ ...request, focus: "conflicts" })).toBe(0);
  expect(JSON.parse(answers[1]!)).toMatchObject({ status: "previewed", writes: 1, total: 1, filteredTotal: 0,
    rows: [], counts: { byAction: { keep: 1 } }, filteredCounts: { byAction: { keep: 0 } } });
  expect(files.size).toBe(2);
  expect(await run(request, "--apply", "--out", "review")).toBe(0);
  const saved = JSON.parse(new TextDecoder().decode(files.get("review"))) as InMemoryHostSnapshot;
  const host = await InMemoryBranchHost.start(saved.main.head, {}, null, {}, saved);
  const [branch] = await host.registry.list("local");
  expect(branch).toMatchObject({ name: request.name, baseModelId: "local", baseRevision: 0 });
  expect((await (await host.open(branch!.modelId))?.sequencer.head())?.elements["level-1"]).toMatchObject({
    reconciliation: [{ object: "level-1", revision: 0 }],
  });
  expect(saved.main.head.elements["level-1"]).not.toHaveProperty("reconciliation");
  expect(await run(request, "--apply", "--out", "review")).toBe(1);
  expect([...files.entries()].slice(0, 2)).toEqual(originals);
}, 60_000);

test("file reconciliation refuses stale pins, duplicate choices, remote scope and replacement paths", async () => {
  const { run, files, errors } = fixture();
  for (const change of [{ source: "wrong" }, { revision: 1 }, { destination: 1 }]) {
    expect(await run({ ...request, ...change }, "--apply", "--out", "proposal")).toBe(1);
  }
  expect(await run({ ...request, "adopt.level-1": true })).toBe(2);
  expect(await run({ ...request, snapshot: "copy" })).toBe(2);
  expect(await run(request, "--apply")).toBe(2);
  expect(await run(request, "--apply", "--out", "survey")).toBe(1);
  expect(await run(request, "--main")).toBe(1);
  expect(errors.at(-1)).toMatch(/one model/);
  expect(files.size).toBe(2);
}, 60_000);
