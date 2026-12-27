/** @jest-environment node */
import { spawnSync } from "node:child_process";
import { copyFile, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { DEFAULT_SETTINGS } from "@permitzip/bim-kernel";
import { runMutiny, type MutinyIo } from "../src/cli";

const root = path.resolve(__dirname, "../../..");
const bin = path.resolve(__dirname, "../bin/mutiny.mjs");

function harness(overrides: Partial<MutinyIo> = {}) {
  const stdout = jest.fn();
  const readFileIfExists = jest.fn<Promise<Uint8Array | null>, [string]>();
  const writeFile = jest.fn();
  const writeNewFile = jest.fn();
  const io: MutinyIo = {
    repoRoot: root, readFile: jest.fn(), readFileIfExists, writeFile, writeNewFile,
    stdout, stderr: jest.fn(), ...overrides,
  };
  return { io, readFileIfExists, writeFile, writeNewFile, answer: () => JSON.parse(stdout.mock.calls[0]?.[0] ?? "{}") };
}

it("checks the CLI without a file, starting no tool host and reading or writing nothing", async () => {
  const createPacks = jest.fn();
  const ready = harness({ packsFor: createPacks, env: {} });
  expect(await runMutiny(["doctor", "--json"], ready.io)).toBe(0);
  expect(ready.answer().checks).toEqual([
    expect.objectContaining({ id: "cli", status: "ok", message: expect.stringContaining("TypeScript loader") }),
    expect.objectContaining({ id: "opt-in-addons", status: "skipped" }),
    expect.objectContaining({ id: "model", status: "skipped" }),
  ]);
  expect(createPacks).not.toHaveBeenCalled();
  expect(ready.readFileIfExists).not.toHaveBeenCalled();
  expect(ready.writeFile).not.toHaveBeenCalled();
  expect(ready.writeNewFile).not.toHaveBeenCalled();
});

it("reads only the opt-in list from the environment, and refuses bad usage with exit 2", async () => {
  const h = harness({ env: { MUTINYBIM_OPT_IN_ADDONS: "", SECRET_KEY: "private-key-value" } });
  expect(await runMutiny(["doctor", "--json"], h.io)).toBe(0);
  expect(JSON.stringify(h.answer())).not.toContain("private-key-value");
  for (const args of [["doctor", "a", "b"], ["doctor", "--apply"], ["doctor", "--limit", "3"]]) {
    const bad = harness();
    expect(await runMutiny(args, bad.io)).toBe(2);
    expect((bad.io.stderr as jest.Mock).mock.calls[0]?.[0]).toMatch(/^Use mutiny doctor \[<file>\] \[--probe-opt-in-addons\] \[--json\]\./);
    expect(bad.readFileIfExists).not.toHaveBeenCalled();
  }
});

it("distinguishes missing, denied, corrupt, and server backup inputs without echoing paths or data", async () => {
  const h = harness();
  const cases: { readonly value?: Uint8Array | null; readonly error?: Error; readonly message: RegExp }[] = [
    { value: null, message: /check the path/i },
    { error: new Error("private-path-or-value"), message: /permissions/i },
    { value: new Uint8Array([0xC0]), message: /not a readable single-model snapshot/i },
    { value: new TextEncoder().encode(JSON.stringify({ main: { head: {} } })), message: /saved model server/i },
  ];
  for (const item of cases) {
    if (item.error) h.readFileIfExists.mockRejectedValueOnce(item.error);
    else h.readFileIfExists.mockResolvedValueOnce(item.value ?? null);
    expect(await runMutiny(["doctor", "non-reportable-path", "--json"], h.io)).toBe(1);
    const result = JSON.parse((h.io.stdout as jest.Mock).mock.lastCall?.[0] ?? "{}");
    const model = result.checks.find((row: { id: string }) => row.id === "model");
    expect(model).toMatchObject({ status: "failed", message: expect.stringMatching(item.message) });
    expect(JSON.stringify(result)).not.toMatch(/non-reportable-path|private-path-or-value/);
  }
  expect(h.writeFile).not.toHaveBeenCalled();
  expect(h.writeNewFile).not.toHaveBeenCalled();
});

it("opens a real snapshot through the bin without changes and diagnoses an isolated missing loader", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "mutiny-doctor-"));
  try {
    const model = path.join(dir, "snapshot.model.json");
    const original = JSON.stringify({ modelId: "synthetic", revision: 3, elements: {}, connections: [], settings: DEFAULT_SETTINGS });
    await writeFile(model, original);
    const run = spawnSync(process.execPath, [bin, "doctor", model, "--json"], { encoding: "utf8", cwd: dir, timeout: 60000 });
    expect({ status: run.status, error: run.error, stderr: run.stderr }).toEqual({ status: 0, error: undefined, stderr: "" });
    expect(JSON.parse(run.stdout).checks).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "model", status: "ok", message: expect.stringContaining("revision 3") }),
    ]));
    expect(await readdir(dir)).toEqual(["snapshot.model.json"]);
    expect(await readFile(model, "utf8")).toBe(original);
    const standalone = path.join(dir, "mutiny.mjs");
    await copyFile(bin, standalone);
    const isolated = spawnSync(process.execPath, [standalone, "doctor", model, "--json"], { encoding: "utf8", cwd: dir, timeout: 60000 });
    expect(isolated.status).toBe(1);
    expect(JSON.parse(isolated.stdout).checks).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "cli", status: "failed", message: expect.stringContaining("loader") }),
      expect.objectContaining({ id: "model", status: "skipped" }),
    ]));
  } finally {
    // Both names are created by this test in its newly allocated temporary directory.
    await rm(path.join(dir, "snapshot.model.json"), { force: true });
    await rm(path.join(dir, "mutiny.mjs"), { force: true });
    await (await import("node:fs/promises")).rmdir(dir);
  }
}, 120000);

it("keeps a failed built-in import out of the report and stderr", async () => {
  const h = harness();
  const log = jest.spyOn(console, "error").mockImplementation(() => {});
  jest.doMock("@permitzip/bim-first-party", () => {
    throw new Error("Cannot load /private/installation/addon");
  });
  try {
    expect(await runMutiny(["doctor", "model.json", "--json"], h.io)).toBe(1);
    expect(h.answer().checks).toEqual([
      expect.objectContaining({ id: "cli", status: "failed" }),
      expect.objectContaining({ id: "model", status: "skipped" }),
    ]);
    expect(JSON.stringify(h.answer())).not.toContain("private/installation");
    expect(h.io.stderr).not.toHaveBeenCalled();
    expect(log).not.toHaveBeenCalled();
    expect(h.readFileIfExists).not.toHaveBeenCalled();
  } finally {
    jest.dontMock("@permitzip/bim-first-party");
    log.mockRestore();
  }
});
