/** @jest-environment node */
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { runInNewContext } from "node:vm";
import { transform } from "esbuild";
import { DEFAULT_SETTINGS } from "@permitzip/bim-kernel";
import { DISCOVERY_CAPS, KIT_ENTRIES, kitDeclarations, SLICE_FORMAT } from "@permitzip/bim-script";
import { SCRIPT_CHILD_BUNDLE, asciiProgram, buildScriptRunner } from "../src/build";
import { discover } from "../src/discovery";
import { OPT_IN_INVENTORY_FILE } from "../src/opt-in";
import { childEnv, childNodeArgs, SCRIPT_CHILD_FILE, SCRIPT_RUNNER_CAPS, SCRIPT_RUNNER_FILE } from "../src/protocol";

it("runs the same part with a warm, rejected, stale or missing read-only cache", async () => {
  const dir = mkdtempSync(join(tmpdir(), "script-cache-"));
  try {
    const { child } = await buildScriptRunner(dir, resolve(__dirname, "../../.."));
    const args = childNodeArgs(SCRIPT_RUNNER_CAPS, child);
    expect(args).toEqual([
      "--max-old-space-size=1024", "--max-semi-space-size=16", "--permission",
      `--allow-fs-read=${child}`, `--allow-fs-read=${child}.bundle`, `--allow-fs-read=${child}.cache`,
      "--disable-warning=ExperimentalWarning", child,
    ]);
    expect(childEnv()).toEqual({});
    const input = JSON.stringify({
      source: KIT_ENTRIES.find(e => e.name === "PartBuilder.connector")?.example,
      scriptHash: "sha256:cache-test", values: {},
      slice: { format: SLICE_FORMAT, version: 1, modelId: "none", revision: 0, reads: {}, selection: [], elements: {}, connections: [], settings: DEFAULT_SETTINGS, features: [] },
    });
    const run = (status: string | string[], flags = args) => {
      const result = spawnSync(process.execPath, [...flags, "--cache-status"], { env: childEnv(), input, encoding: "utf8" });
      expect(Array.isArray(status) ? status : [status]).toContain(result.stderr);
      expect(result.status).toBe(0);
      expect(result.stdout).toContain('"kind":"part_types"');
      return result.stdout;
    };
    const cache = child + ".cache";
    const data = readFileSync(cache);
    const expected = run("hit");
    expect(readFileSync(cache).equals(data)).toBe(true);
    // Node 22 changes the V8 cache tag for a smaller heap. Node 26 can reuse it.
    // Only the ready line reports the heap limit. Compare the entire answer after it.
    const smaller = run(["hit", "miss"], childNodeArgs({ ...SCRIPT_RUNNER_CAPS, memoryMb: 512 }, child));
    expect(smaller.slice(smaller.indexOf("\n") + 1)).toBe(expected.slice(expected.indexOf("\n") + 1));
    const stale = Buffer.from(data);
    stale[0] = 0; // Mismatched Node version, with the V8 data intact.
    writeFileSync(cache, stale);
    expect(run("miss")).toBe(expected);
    writeFileSync(cache, data.subarray(0, data.indexOf(10) + 5));
    expect(run("rejected")).toBe(expected);
    writeFileSync(cache, data);
    const bundle = readFileSync(child + ".bundle", "utf8");
    const changed = bundle.replace("exports, require", "exports ,require");
    expect(changed).not.toBe(bundle);
    writeFileSync(child + ".bundle", changed);
    expect(run("miss")).toBe(expected);
    rmSync(cache);
    expect(run("miss")).toBe(expected);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 120_000);

it("keeps declaration lines in order across commands, types and namespaces", () => {
  const text = kitDeclarations().split("\n");
  const terms = ["EditCommand", "planpoint", "INSULAT", "missing-term-42"];
  const expected = terms.map(term => {
    const hits = text.filter(line => line.toLowerCase().includes(term.toLowerCase()));
    return [hits.length, hits[0] ?? null, hits.at(-1) ?? null];
  });
  const query = `kit => ${JSON.stringify(terms)}.map(term => {
    const hits = kit.lines(term);
    return [hits.length, hits[0] ?? null, hits.at(-1) ?? null];
  })`;
  expect(JSON.parse(discover(query, 0))).toEqual({ result: expected });
});

it("leaves a lookup room to grow under its memory cap", async () => {
  const dir = mkdtempSync(join(tmpdir(), "script-lookup-memory-"));
  try {
    const { child } = await buildScriptRunner(dir, resolve(__dirname, "../../.."));
    // One character outside ASCII would keep the whole program at two bytes a character.
    expect(readFileSync(child + ".bundle").findIndex((byte) => byte > 0x7f)).toBe(-1);
    const memoryMb = DISCOVERY_CAPS.memoryMb - 16;
    const result = spawnSync(process.execPath, [...childNodeArgs({ ...SCRIPT_RUNNER_CAPS, memoryMb }, child), "--discovery"], {
      env: childEnv(), encoding: "utf8",
      input: JSON.stringify({ discover: 'kit => [kit.declarations("PlanPoint"), kit.example("building.grid"), kit.search("defineScript"), kit.lines("insulat")]', offset: 0, addOns: [] }),
    });
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('"ok":true');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 120_000);

it("writes special characters as escapes that mean the same, whatever a template's tag reads", async () => {
  const source = String.raw`
    const raw = String.raw, own = (strings) => [strings[0], strings.raw[0]];
    const breve = "é", π = 3;
    result = [/^\d+\s*[″²]$/u.test("5 ″"), /^\″\\″$/.test("″\\″"), /^[\u{1F600}😀]$/u.test("😀"), raw${"`5″\\n`"}, own${"`6″\\t`"}, ${"`${breve}″${π}`"}];
  `;
  const { code } = await transform(source, { ...SCRIPT_CHILD_BUNDLE, loader: "js", target: "node22", minifyWhitespace: true });
  const ascii = asciiProgram(code);
  expect(ascii).toMatch(/^[\t\n -~]+$/);
  const run = (program: string) => {
    const context: { result?: unknown } = {};
    runInNewContext(program, context);
    return JSON.stringify(context.result);
  };
  expect(run(ascii)).toBe(run(source));
  expect(run(ascii)).toBe(JSON.stringify([true, true, true, "5″\\n", ["6″\t", "6″\\t"], "é″3"]));
});

it("canonicalizes a symlinked outDir so Node --permission allows reading the child", async () => {
  const root = mkdtempSync(join(tmpdir(), "script-cache-symlink-"));
  try {
    const realDir = join(root, "real");
    mkdirSync(realDir);
    const linkDir = join(root, "link");
    symlinkSync(realDir, linkDir, "dir");
    const canonicalDir = realpathSync(realDir);
    expect(linkDir).not.toBe(canonicalDir);

    const built = await buildScriptRunner(linkDir, resolve(__dirname, "../../.."));
    expect(built.runner).toBe(join(canonicalDir, SCRIPT_RUNNER_FILE));
    expect(built.child).toBe(join(canonicalDir, SCRIPT_CHILD_FILE));
    expect(built.inventory).toBe(join(canonicalDir, OPT_IN_INVENTORY_FILE));

    const input = JSON.stringify({
      source: KIT_ENTRIES.find(e => e.name === "PartBuilder.connector")?.example,
      scriptHash: "sha256:symlink-test", values: {},
      slice: { format: SLICE_FORMAT, version: 1, modelId: "none", revision: 0, reads: {}, selection: [], elements: {}, connections: [], settings: DEFAULT_SETTINGS, features: [] },
    });
    const result = spawnSync(process.execPath, [...childNodeArgs(SCRIPT_RUNNER_CAPS, built.child), "--cache-status"], {
      env: childEnv(), input, encoding: "utf8",
    });
    expect(result.status).toBe(0);
    expect(result.stderr).toBe("hit");
    expect(result.stdout).toContain('"kind":"part_types"');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 120_000);
