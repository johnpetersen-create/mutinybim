/**
 * @jest-environment node
 *
 * Two builds may write into one folder while other processes start programs
 * from it. Whichever finishes last, scripts and lookups come from one build,
 * and nobody sees half of one.
 */
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, cpSync, existsSync, lstatSync, lutimesSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DEFAULT_SETTINGS } from "@permitzip/bim-kernel";
import { KIT_ENTRIES, SLICE_FORMAT, type ScriptAddOn } from "@permitzip/bim-script";
import { buildScriptRunner } from "../src/build";
import { LOOKUP_MEMORY_MB, SCRIPT_RUNNER_CAPS, childEnv, childNodeArgs } from "../src/protocol";

/** Called before a build asks its new program for the catalog or a cache. */
let mockBeforeAsk: (args: readonly string[]) => Promise<void> = () => Promise.resolve();
jest.mock("node:child_process", () => {
  const actual = jest.requireActual<typeof import("node:child_process")>("node:child_process");
  const { promisify } = jest.requireActual<typeof import("node:util")>("node:util");
  const ask = promisify(actual.execFile);
  const execFile = Object.assign((...args: Parameters<typeof actual.execFile>) => actual.execFile(...args), {
    [promisify.custom]: async (file: string, args: readonly string[], options: object) => {
      await mockBeforeAsk(args);
      return ask(file, args, options);
    },
  });
  return { ...actual, execFile };
});

/** Files whose next move into place, or back, fails: the end of each one's path. */
let mockStuck: string[] = [];
jest.mock("node:fs", () => {
  const actual = jest.requireActual<typeof import("node:fs")>("node:fs");
  const renameSync: typeof actual.renameSync = (from, to) => {
    const stuck = mockStuck.findIndex((end) => String(from).endsWith(end));
    if (stuck >= 0) throw new Error(`can't move ${mockStuck.splice(stuck, 1)[0]}`);
    actual.renameSync(from, to);
  };
  return { ...actual, renameSync };
});

const ROOT = resolve(__dirname, "../../..");
const FIXTURES = "./packages/bim-script-runner/__tests__/fixtures";
const ONE = { module: `${FIXTURES}/opt-in-addon.ts`, pin: { id: "optintest", version: "0.1.0" }, read: "optintest.answer" };
const OTHER = { module: `${FIXTURES}/opt-in-addon-logs.ts`, pin: { id: "optinlogs", version: "0.1.0" }, read: "optinlogs.answer" };
type OptIn = typeof ONE;
const FILES = ["opt-in-addons.json", "script-child.cjs", "script-child.cjs.bundle", "script-child.cjs.cache", "script-runner.cjs"];

let dir: string;
beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "shared-output-")));
});
afterEach(() => {
  mockBeforeAsk = () => Promise.resolve();
  mockStuck = [];
  rmSync(dir, { recursive: true, force: true });
});

const buildWith = (carried: OptIn) => buildScriptRunner(dir, ROOT, { optInAddOns: [carried.module] });
const digest = (file: string) => createHash("sha256").update(readFileSync(join(dir, file))).digest("hex");

function start(lookup: boolean, request: object) {
  const args = childNodeArgs({ ...SCRIPT_RUNNER_CAPS, ...(lookup ? { memoryMb: LOOKUP_MEMORY_MB } : {}) }, join(dir, "script-child.cjs"));
  const { stdout, stderr } = spawnSync(process.execPath, [...args, ...(lookup ? ["--discovery"] : []), "--cache-status"], { env: childEnv(), encoding: "utf8", input: JSON.stringify(request) });
  const answer = stdout.split("\n").findLast((line) => line.startsWith('{"ok":'));
  return { cache: stderr, answer: JSON.parse(answer ?? "null") as { ok: boolean; output?: unknown; message?: string } | null };
}

const lookUp = (addOns: readonly ScriptAddOn[], read = "") => start(true, { discover: `kit => kit.topic(${JSON.stringify(read)})?.name ?? null`, offset: 0, addOns });
const run = (addOns: readonly ScriptAddOn[]) => start(false, {
  source: KIT_ENTRIES.find((e) => e.name === "PartBuilder.connector")?.example, scriptHash: "sha256:shared-output", values: {},
  slice: { format: SLICE_FORMAT, version: 1, modelId: "none", revision: 0, reads: {}, selection: [], elements: {}, connections: [], settings: DEFAULT_SETTINGS, features: [], addOns },
});

/** Scripts and lookups both carry `carried` and not `absent`, and each starts from its own build's cache. */
function expectOneBuild(carried: OptIn, absent: OptIn) {
  expect(readdirSync(dir).sort()).toEqual(FILES);
  expect(JSON.parse(readFileSync(join(dir, "opt-in-addons.json"), "utf8"))).toEqual([{ package: carried.module, ...carried.pin }]);
  expect(run([carried.pin])).toMatchObject({ cache: "hit", answer: { ok: true } });
  expect(lookUp([carried.pin], carried.read)).toEqual({ cache: "hit", answer: { ok: true, output: JSON.stringify({ result: carried.read }) } });
  const refused = `${absent.pin.id} ${absent.pin.version} (this script machine doesn't carry it)`;
  for (const { answer } of [run([absent.pin]), lookUp([absent.pin], absent.read)]) expect(answer).toMatchObject({ ok: false, message: expect.stringContaining(refused) });
}

it("keeps each build's catalog with its own scripts when two builds share a folder", async () => {
  let reached = () => {}, release = () => {};
  const atCatalog = new Promise<void>((done) => { reached = done; });
  const released = new Promise<void>((done) => { release = done; });
  mockBeforeAsk = async () => {
    mockBeforeAsk = () => Promise.resolve();
    reached();
    await released;
  };
  // The first build has its scripts and waits to ask for their catalog while the second runs from start to end.
  const first = buildWith(ONE);
  await Promise.race([atCatalog, first]);
  await buildWith(OTHER);
  release();
  await first;
  expectOneBuild(ONE, OTHER);

  // The cache of another build is only a miss.
  const otherCache = join(dir, "other.cache");
  copyFileSync(join(dir, "script-child.cjs.cache"), otherCache);
  await buildWith(OTHER);
  copyFileSync(otherCache, join(dir, "script-child.cjs.cache"));
  expect(run([OTHER.pin])).toMatchObject({ cache: "miss", answer: { ok: true } });
  expect(lookUp([OTHER.pin], OTHER.read)).toMatchObject({ cache: "miss", answer: { ok: true } });
}, 240_000);

it("gives a reader the old program or the new one, never part of one, and cleans up after a failed build", async () => {
  await buildWith(ONE);
  // Nothing a build writes may say where it was made.
  for (const file of FILES) expect(readFileSync(join(dir, file)).includes(".script-runner-build")).toBe(false);
  const before = FILES.map(digest);
  const old = digest("script-child.cjs.bundle");

  const steps: string[] = [];
  mockBeforeAsk = async (args) => {
    steps.push(args.slice(args.findLastIndex((a) => a.endsWith("script-child.cjs")) + 1).join(" "));
    expect(FILES.map(digest)).toEqual(before);
    expect(lookUp([ONE.pin], ONE.read)).toMatchObject({ cache: "hit", answer: { ok: true } });
    if (args.includes("--warm-cache") && args.includes("--discovery")) throw new Error("stopped at the last step");
  };
  await expect(buildWith(OTHER)).rejects.toThrow("stopped at the last step");
  expect(steps).toEqual(["--catalog", "--warm-cache", "--warm-cache --discovery"]);
  expect(readdirSync(dir).sort()).toEqual(FILES);
  expect(FILES.map(digest)).toEqual(before);

  // Another process reads the program over and over while a build replaces it.
  mockBeforeAsk = () => Promise.resolve();
  const reader = spawn(process.execPath, ["-e", `
    const { readFileSync } = require("node:fs"), { createHash } = require("node:crypto"), seen = new Set();
    let stop = false;
    process.stdin.on("data", () => { stop = true; });
    (function read() {
      try { seen.add(createHash("sha256").update(readFileSync(process.argv[1])).digest("hex")); } catch (err) { seen.add(err.code); }
      if (seen.size === 1) process.stdout.write(".");
      if (stop) { console.log("\\n" + JSON.stringify([...seen])); process.exit(); }
      setTimeout(read, 1);
    })();`, join(dir, "script-child.cjs.bundle")], { stdio: ["pipe", "pipe", "inherit"] });
  let printed = "";
  const closed = new Promise((done) => reader.on("close", done));
  await new Promise<void>((ready) => reader.stdout.on("data", (chunk: Buffer) => { printed += chunk.toString(); ready(); }));
  try {
    await buildWith(OTHER);
  } finally {
    reader.stdin.write("stop");
    await closed;
  }
  expect(JSON.parse(printed.slice(printed.indexOf("\n")))).toEqual([old, digest("script-child.cjs.bundle")]);
  expectOneBuild(OTHER, ONE);
}, 240_000);

it("puts the previous files back when a new one can't be moved into place", async () => {
  // A first build that fails leaves nothing.
  mockStuck = ["/opt-in-addons.json"];
  await expect(buildWith(ONE)).rejects.toThrow("can't move /opt-in-addons.json");
  expect(readdirSync(dir)).toEqual([]);

  await buildWith(ONE);
  const before = FILES.map(digest);
  // The new loader, bundle and cache are in place when the add-on list's move fails.
  mockStuck = ["/opt-in-addons.json"];
  await expect(buildWith(OTHER)).rejects.toThrow("can't move /opt-in-addons.json");
  expect(mockStuck).toEqual([]);
  expect(FILES.map(digest)).toEqual(before);
  expectOneBuild(ONE, OTHER);

  mockStuck = ["/opt-in-addons.json", "/previous/script-child.cjs.bundle"];
  await expect(buildWith(OTHER)).rejects.toThrow("its previous ones couldn't be put back. Build it again before you use that folder.");
  await buildWith(OTHER);
  expectOneBuild(OTHER, ONE);
}, 240_000);

it("leaves a linked output and its target alone, even when the target is missing", async () => {
  const target = join(dir, "notes.txt");
  const bundle = join(dir, "script-child.cjs.bundle");
  symlinkSync(target, bundle);
  for (const present of [false, true]) {
    if (present) writeFileSync(target, "my notes");
    await expect(buildScriptRunner(dir, ROOT, { optInAddOns: [] })).rejects.toThrow("needs a regular file");
    expect(lstatSync(bundle).isSymbolicLink()).toBe(true);
    expect(existsSync(target)).toBe(present);
    if (present) expect(readFileSync(target, "utf8")).toBe("my notes");
  }
});

/** Dates a path in the output folder back by this many hours. */
function backdate(name: string, hours: number) {
  const at = new Date(Date.now() - hours * 3_600_000);
  lutimesSync(join(dir, name), at, at);
}

it("deletes only what a killed build left, whatever else has a name like it", async () => {
  // A build stopped at its first step shows what a killed one leaves.
  const killed = [".script-runner-build-killed", ".script-runner-build-recent"];
  mockBeforeAsk = () => {
    const staging = readdirSync(dir).find((name) => name.startsWith(".script-runner-build-"));
    for (const name of killed) cpSync(join(dir, staging!), join(dir, name), { recursive: true });
    return Promise.reject(new Error("stopped"));
  };
  await expect(buildWith(ONE)).rejects.toThrow("stopped");
  expect(readdirSync(dir).sort()).toEqual(killed);
  mockBeforeAsk = () => Promise.resolve();

  const marker = readdirSync(join(dir, killed[0]!)).find((name) => name.endsWith("-staging"))!;
  writeFileSync(join(dir, ".script-runner-build-notes"), "my notes");
  mkdirSync(join(dir, ".script-runner-build-photos", "2020"), { recursive: true });
  writeFileSync(join(dir, ".script-runner-build-photos", "2020", "site.txt"), "my photo");
  mkdirSync(join(dir, ".script-runner-build-other"));
  writeFileSync(join(dir, ".script-runner-build-other", marker), "not what a build writes");
  symlinkSync(join(dir, killed[1]!), join(dir, ".script-runner-build-link"));
  const indirect = ".script-runner-build-indirect";
  mkdirSync(join(dir, indirect));
  symlinkSync(join(dir, killed[1]!, marker), join(dir, indirect, marker));
  const notOurs = [indirect, ".script-runner-build-link", ".script-runner-build-notes", ".script-runner-build-other", ".script-runner-build-photos"];
  for (const name of [killed[0]!, ...notOurs]) backdate(name, 2);
  backdate(killed[1]!, 0.5);

  await buildWith(ONE);
  expect(readdirSync(dir).sort()).toEqual([...notOurs, killed[1]!, ...FILES].sort());
  expect(readFileSync(join(dir, ".script-runner-build-notes"), "utf8")).toBe("my notes");
  expect(readFileSync(join(dir, ".script-runner-build-photos", "2020", "site.txt"), "utf8")).toBe("my photo");
}, 120_000);

it("waits while another build moves its files in, and takes over from a killed one", async () => {
  const lock = ".script-runner-publish";
  mkdirSync(join(dir, lock));
  const building = buildWith(ONE);
  const ready = () => readdirSync(dir).some((name) => name.startsWith(".script-runner-build-") && existsSync(join(dir, name, "opt-in-addons.json")));
  for (let after = 0; after < 10;) { // A second after everything is built.
    backdate(lock, 0); // The other build is still at it.
    await Promise.race([delay(100), building]);
    if (ready()) after++;
  }
  expect(readdirSync(dir).filter((name) => FILES.includes(name))).toEqual([]);
  backdate(lock, 0.01); // It was killed: 36 seconds old.
  await building;
  expect(readdirSync(dir).sort()).toEqual(FILES);
}, 120_000);

it("leaves a folder with files in it alone where its lock goes, and says to move it", async () => {
  const lock = join(dir, ".script-runner-publish");
  mkdirSync(lock);
  writeFileSync(join(lock, "draft.txt"), "my draft");
  backdate(".script-runner-publish", 2);
  await expect(buildWith(ONE)).rejects.toThrow(`${lock} isn't an empty folder. Move it elsewhere and build again.`);
  expect(readdirSync(dir)).toEqual([".script-runner-publish"]);
  expect(readFileSync(join(lock, "draft.txt"), "utf8")).toBe("my draft");
}, 120_000);
