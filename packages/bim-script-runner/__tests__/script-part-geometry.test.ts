/**
 * @jest-environment node
 *
 * The solid geometry engine in the script process: a script's checks use it,
 * but the script can't reach it, and it opens nothing (no file, no global).
 * Without it the findings say they are approximate, and a check that runs out
 * of time is stopped with no partial count.
 */
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { MeshCache } from "@permitzip/bim-geometry";
import { RUNNER_CONTRACT, parseScriptOutput, runFailureWords, sliceModel, type RunnerLimits, type ScriptReport } from "@permitzip/bim-script";
import { nodeManifoldEngine } from "../../bim-geometry/testing/node-manifold";
import { buildScriptRunner } from "../src/build";
import { childNodeArgs } from "../src/protocol";
import { superviseRun, type SupervisedResult } from "../src/supervisor";
import { ONE_ANSWER, READ_CLASHES, WITHOUT_ENGINE, hardClashes, hollowUnitModel } from "./fixtures/hollow-unit";

let dir = "";
let childFile = "";
beforeAll(async () => {
  installFirstPartyAddOns();
  dir = realpathSync(mkdtempSync(join(tmpdir(), "script-part-geometry-")));
  childFile = (await buildScriptRunner(join(dir, "runner"), resolve(__dirname, "../../.."), { optInAddOns: [] })).child;
}, 120_000);
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function run(source: string, file = childFile, limits: RunnerLimits = RUNNER_CONTRACT): Promise<SupervisedResult> {
  const slice = sliceModel(hollowUnitModel("solid"), { all: true });
  return superviseRun({ source, scriptHash: "sha256:solid", values: {}, slice }, { nodePath: process.execPath, childFile: file, limits });
}

function reportOf(result: SupervisedResult): readonly ScriptReport[] {
  if (!result.ok) throw new Error(result.message);
  const output = parseScriptOutput(result.output);
  if (output.kind !== "edits") throw new Error(output.kind);
  return output.report ?? [];
}

/**
 * Follows every property (a bundled module's exports are getters) from
 * `roots`: the paths to anything that is or holds the engine. Runs here and,
 * as text, in the script, so it uses nothing outside itself.
 */
function findEngine(roots: Record<string, unknown>): { found: string[]; seen: number } {
  const seen = new Set<unknown>();
  const found: string[] = [];
  const queue = Object.entries(roots).map(([path, value]) => ({ value, path }));
  for (let next = queue.shift(); next && seen.size < 200_000; next = queue.shift()) {
    const { value, path } = next;
    if (value === null || (typeof value !== "object" && typeof value !== "function") || seen.has(value)) continue;
    seen.add(value);
    const names = Object.getOwnPropertyNames(value);
    const holds = ["convexPieces", "pieceEntries", "Manifold", "_ManifoldInitialized", "wasmBinary", "wasmMemory"].some((name) => names.includes(name));
    // A class's own prototype has the tag as its own property; only an instance inherits it.
    const wasm = !Object.hasOwn(value, Symbol.toStringTag) && /^\[object WebAssembly\.(Memory|Instance|Module)\]$/.test(Object.prototype.toString.call(value));
    if (holds || wasm) found.push(path);
    if (ArrayBuffer.isView(value)) continue;
    if (value instanceof Map || value instanceof Set) for (const held of value.values()) queue.push({ value: held as unknown, path: `${path}(value)` });
    queue.push({ value: Object.getPrototypeOf(value) as unknown, path: `${path}.__proto__` });
    for (const name of [...names, ...Object.getOwnPropertySymbols(value)]) {
      let held: unknown;
      try {
        held = Reflect.get(value, name);
      } catch {
        continue; // not skipped: a getter that throws hands the script nothing
      }
      queue.push({ value: held, path: `${path}.${String(name)}` });
    }
  }
  return { found, seen: seen.size };
}

/** The global names of a bare Node process started as the script's is. */
function bareGlobals(): string[] {
  const args = [...childNodeArgs(RUNNER_CONTRACT, childFile).slice(0, -1), "-p", "JSON.stringify(Object.getOwnPropertyNames(globalThis))"];
  return JSON.parse(execFileSync(process.execPath, args, { encoding: "utf8" })) as string[];
}

it("a script reads the unit's hollow as the host does", async () => {
  expect(hardClashes(reportOf(await run(READ_CLASHES))[0]?.value)).toEqual(ONE_ANSWER);
}, 60_000);

it("the search below does find an engine that is within reach", async () => {
  const engine = await nodeManifoldEngine();
  expect(findEngine({ kit: { deep: [{ held: new MeshCache(engine) }] } }).found).toContain("kit.deep.0.held");
  expect(findEngine({ engine }).found).toContain("engine");
});

it("a script can't reach the engine, even from the runner process's own globals, and the process still reads no file", async () => {
  // A kit function's constructor is the process's own Function: the way out of the kit's context container-sealed.test.ts uses.
  const source = `import * as kit from "@permitzip/bim-script";
const findEngine = ${findEngine.toString()};
export default kit.defineScript({ kind: "report", reads: { all: true }, parameters: {}, run(ctx) {
  kit.checks.clashReport(ctx, { onlyRules: ["clash-hard"], scope: "all" });
  const outer = kit.defineScript.constructor("return globalThis")();
  let file = "read";
  try { outer.process.getBuiltinModule("node:fs").readFileSync("/etc/hostname"); } catch (err) { file = err.code; }
  const search = findEngine({ kit, context: globalThis, main: outer.process.mainModule, ctx });
  ctx.report("result", { ...search, file, env: Object.keys(outer.process.env), globals: Object.getOwnPropertyNames(outer) });
} });
`;
  const value = reportOf(await run(source))[0]?.value as { readonly seen: number; readonly globals: readonly string[]; readonly env: readonly string[] };
  expect(value).toMatchObject({ found: [], file: "ERR_ACCESS_DENIED" });
  // macOS may supply its own text-encoding variable even to an empty environment.
  expect(value.env).toEqual(process.platform === "darwin" && value.env.includes("__CF_USER_TEXT_ENCODING") ? ["__CF_USER_TEXT_ENCODING"] : []);
  const bare = bareGlobals();
  // Zod's own two registries, there before the engine was.
  expect(value.globals.filter((name) => !bare.includes(name)).sort()).toEqual(["__zod_globalConfig", "__zod_globalRegistry"]);
  // The search went through the kit, and wasn't cut off.
  expect(value.seen).toBeGreaterThan(2_000);
  expect(value.seen).toBeLessThan(200_000);
}, 60_000);

it("without the engine the script still answers, and each finding says it is approximate", async () => {
  const broken = join(dir, "broken", "script-child.cjs");
  const text = readFileSync(`${childFile}.bundle`, "utf8");
  // The base64 of a WebAssembly file's first bytes ("\0asm", version 1).
  expect(text.split("AGFzbQEAAAA").length).toBe(2);
  mkdirSync(join(dir, "broken"));
  copyFileSync(childFile, broken);
  writeFileSync(`${broken}.bundle`, text.replace("AGFzbQEAAAA", "AAAAAAAAAAA"));
  expect(hardClashes(reportOf(await run(READ_CLASHES, broken))[0]?.value)).toEqual(WITHOUT_ENGINE);
}, 60_000);

it("a check that runs out of time stops the script in words, with none of its report", async () => {
  const slow = READ_CLASHES.replace('ctx.report("clashes"', 'ctx.report("started", true);\n  for (;;) ctx.report("clashes"');
  const stopped = await run(slow, childFile, { ...RUNNER_CONTRACT, wallMs: 1_500 });
  expect(stopped).toEqual({ ok: false, code: "cap_time", message: "stopped after 1500 ms", ms: expect.any(Number) });
  expect(runFailureWords({ ok: false, code: "cap_time", message: "stopped after 1500 ms", ms: stopped.ms }, RUNNER_CONTRACT)).toMatch(/^The script ran longer than 30 s, so it was stopped\./);
}, 60_000);
