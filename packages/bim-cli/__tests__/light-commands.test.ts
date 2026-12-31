/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { PDFDocument } from "pdf-lib";

const BIN = resolve("packages/bim-cli/bin/mutiny.mjs");
const sha256 = (data: string | Uint8Array) => createHash("sha256").update(data).digest("hex");

/** What only model commands need. Any one of these takes seconds to load on a busy machine. */
const HEAVY = ["/bim-kernel/src/index.ts", "/bim-first-party/", "/bim-mcp/", "/bim-mcp-packs/src/index.ts", "/bim-script/src/index.ts",
  "/bim-lint/src/index.ts", "/bim-sheets/src/index.ts", "/bim-ifc/", "/bim-sync/", "/bim-editor/", "/@modelcontextprotocol/"];

const moduleUrl = (source: string) => "data:text/javascript," + encodeURIComponent(source);
const loader = moduleUrl(`
  export function load(name, context, next) {
    const heavy = ${JSON.stringify(HEAVY)}.find((part) => name.includes(part));
    if (heavy) throw new Error("Loaded " + heavy);
    return next(name, context);
  }
`);
const preload = moduleUrl(`import { register } from "node:module"; register(${JSON.stringify(loader)});`);

/** Runs the real command. It fails if it reaches a heavy module. */
function mutiny(...args: string[]) {
  const run = spawnSync(process.execPath, ["--import", preload, BIN, ...args], { encoding: "utf8", timeout: 20_000 });
  expect(run.error).toBeUndefined();
  return { exit: run.status, stdout: run.stdout, stderr: run.stderr };
}

it.each([
  { args: ["help"], exit: 0, stdout: /^usage: mutiny <command>[^]*--ruleset default\|coordination\|documents\|issue/ },
  { args: [], exit: 2, stderr: /^usage: mutiny <command>/ },
  { args: ["version"], exit: 2, stderr: /^There is no command "version"\.\n\nusage: mutiny/ },
  { args: ["examples"], exit: 0, stdout: /small-office/ },
  { args: ["template", "help"], exit: 0, stdout: /^mutiny template/ },
  { args: ["mcp", "help"], exit: 0, stdout: /^usage: mutiny mcp/ },
  { args: ["mcp", "--help"], exit: 0, stdout: /^usage: mutiny mcp/ },
  { args: ["variants", "help"], exit: 0, stdout: /^mutiny variants pin/ },
  { args: ["intake", "help"], exit: 0, stdout: /^mutiny intake/ },
  { args: ["schedule", "gantt"], exit: 1, stderr: /^Usage: mutiny schedule gantt/ },
  { args: ["evidence", "help"], exit: 0, stdout: /^usage: mutiny evidence/ },
  { args: ["info", "--model", "bad/target", "--server", "https://example.org"], exit: 2, stderr: /^Give a model ID from mutiny model list\./ },
  { args: ["auth", "nothing"], exit: 2, stderr: /^Use auth login, status, token or logout\.\n$/ },
])("mutiny $args answers without loading the model code", ({ args, exit, stdout = /^$/, stderr = /^$/ }) => {
  const run = mutiny(...args);
  expect(run.stderr).toMatch(stderr);
  expect(run.stdout).toMatch(stdout);
  expect(run.exit).toBe(exit);
});

it("reviews received files without loading the model code", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mutiny-light-"));
  const at = (name: string) => join(dir, name);
  const json = async (name: string, value: unknown) => { await writeFile(at(name), JSON.stringify(value)); return at(name); };

  const doc = await PDFDocument.create();
  doc.addPage([600, 300]).drawText("P-SYN-125", { x: 360, y: 150, size: 9 });
  const pdf = await doc.save();
  await writeFile(at("received.pdf"), pdf);
  const title = mutiny("title-block-review", at("received.pdf"), "--json", "--expect", await json("title.json", {
    profile: { status: "reviewed", source: { id: "basis", digest: `sha256:${sha256("basis")}` }, projectName: "Synthetic review",
      projectNumber: { kind: "project_number", value: "P-SYN-125" }, contractNumber: { kind: "contract_number", value: "AG-SYN-462" },
      disciplines: [{ discipline: "general", signatures: [{ field: "engineer_name", expectation: "not_applicable", reason: "Synthetic cover." }] }] },
    discipline: "general", pdf: { id: "received", origin: "received_pdf", digest: `sha256:${sha256(pdf)}`, page: 1 },
    regions: [{ field: "project_number", region: { left: 0.58, top: 0.4, right: 0.99, bottom: 0.6 } }],
  }));
  expect(title.stderr).toBe("");
  expect(JSON.parse(title.stdout)).toMatchObject({ status: "needs_review", fields: expect.arrayContaining([{ field: "project_number", status: "match" }]) });

  for (const folder of ["mount", "private"]) await mkdir(at(folder));
  await writeFile(at("mount/identity.txt"), "identity");
  await writeFile(at("mount/note.txt"), "note");
  const manifest = await json("manifest.json", { projectId: "test-project", store: "private",
    mounts: [{ id: "survey", sentinel: { path: "identity.txt", sha256: sha256("identity") }, candidates: [{ id: "only", root: "mount" }],
      files: [{ id: "note", path: "note.txt", sha256: sha256("note") }] }],
    requests: [{ id: "one", mountId: "survey", fileId: "note", destination: "Notes/Note.txt", transfer: "copy" }] });
  const source = (...args: string[]) => {
    const run = mutiny("source", ...args);
    expect(run.stderr).toBe("");
    return JSON.parse(run.stdout);
  };
  expect(source("health", manifest)).toMatchObject({ status: "source-health", mounts: [{ id: "survey", candidateId: "only" }] });
  const { approval } = source("preview", manifest);
  expect(source("apply", manifest, "--approve-digest", approval)).toMatchObject({ status: "recorded", rows: [{ status: "recorded" }] });
  expect(source("verify", manifest, "--alias", "Notes/Note.txt")).toMatchObject({ status: "verified", transfer: "copy" });
  const copies = (await readdir(at("private"), { recursive: true })).filter((name) => name.endsWith(sha256("note")));
  expect(copies).toHaveLength(1);
  expect(await readFile(join(at("private"), copies[0]!), "utf8")).toBe("note");

  const board = mutiny("intake", "board", await json("inventory.json", { project: "Synthetic workspace", inventory: [], confirmations: [], requirements: [] }));
  expect(board).toMatchObject({ exit: 0, stderr: "" });

  // The guard itself: a model command does reach the model code.
  expect(mutiny("info", at("missing.model.json"))).toMatchObject({ exit: 1, stderr: expect.stringContaining("Loaded /bim-") });
});

it("leaves whole compiled files for the next run", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mutiny-compiled-"));
  const run = spawnSync(process.execPath, [BIN, "intake", "help"], { encoding: "utf8", timeout: 20_000, env: { ...process.env, TMPDIR: dir, TEMP: dir, TMP: dir } });
  expect(run.status).toBe(0);
  const files = (await readdir(dir, { recursive: true })).filter((name) => /\d+-[\da-f]{40}$/.test(name));
  expect(files.length).toBeGreaterThan(5);
  const empty = [];
  for (const name of files) if ((await stat(join(dir, name))).size === 0) empty.push(name);
  expect(empty).toEqual([]);
});

it("reports a missing native keychain dependency without printing the child process stack", () => {
  const failKeyring = moduleUrl(`
    export function resolve(name, context, next) {
      if (name === "@napi-rs/keyring") throw new Error("private installation path");
      return next(name, context);
    }
  `);
  // The CLI forks a clean Node process to read saved credentials.
  const intercept = moduleUrl(`import { register } from "node:module"; register(${JSON.stringify(failKeyring)});`);
  const run = spawnSync(process.execPath, [BIN, "auth", "status"], {
    encoding: "utf8", timeout: 20_000,
    env: { ...process.env, MUTINYBIM_SERVER: "https://example.org", MUTINYBIM_TOKEN: undefined, NODE_OPTIONS: "--import=" + intercept },
  });
  expect(run.error).toBeUndefined();
  expect(run.status).toBe(1);
  expect(run.stdout).toBe("");
  expect(run.stderr).toMatch(/^Remote command failed: [^\n]*KEYCHAIN_LOAD_FAILED[^\n]*npm ci[^\n]*\n$/);
});
