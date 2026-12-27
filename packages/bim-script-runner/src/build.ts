/**
 * Bundles the script runner: `script-runner.cjs` (no dependencies) and
 * `script-child.cjs` (loader), its V8 cache and `.bundle` (the kit, kernel, library, units, zod and the add-ons it
 * carries, `addons.ts`, inside, with the opt-in add-ons in
 * `MUTINYBIM_OPT_IN_ADDONS`, `opt-in.ts`), plus `opt-in-addons.json`, the
 * inventory of those opt-in add-ons. A bad opt-in list fails the build, in
 * words. A sealed host bakes the output directory into its image,
 * root-owned; `LocalScriptRunner` builds it once into a cache directory.
 *
 *   node --import tsx packages/bim-script-runner/src/build.ts <out-dir>   (from the checkout root)
 */
import { build, type Plugin } from "esbuild";
import { execFile, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { promisify } from "node:util";
import { dirname, join, resolve } from "node:path";
import { OPT_IN_INVENTORY_FILE, checkOptInProbe, optInAddOnNames, optInPacksModule, optInProbeModule, type OptInAddOn, type OptInProbe } from "./opt-in";
import { childEnv, childNodeArgs, SCRIPT_RUNNER_CAPS, SCRIPT_CHILD_FILE, SCRIPT_RUNNER_FILE } from "./protocol";

const HERE = "packages/bim-script-runner/src";

export interface BuildScriptRunnerOptions {
  /** A path map for the kit, kernel and add-ons; default: the checkout's tsconfig.json when it has one. */
  readonly tsconfig?: string | null;
  /** The opt-in add-on modules the child carries, each exporting `addOnPack`; default: the packages in `MUTINYBIM_OPT_IN_ADDONS`. */
  readonly optInAddOns?: readonly string[];
}

export interface BuiltScriptRunner {
  readonly runner: string;
  readonly child: string;
  /** The inventory file beside them (`opt-in-addons.json`). */
  readonly inventory: string;
  /** The opt-in add-ons the child carries, in list order. */
  readonly optInAddOns: readonly OptInAddOn[];
}

/** Puts the carried opt-in add-ons into the bundle in place of the empty `opt-in-packs.ts`. */
function optInPlugin(carried: readonly OptInAddOn[], resolveDir: string): Plugin {
  return {
    name: "mutinybim-opt-in-addons",
    setup(b) {
      b.onLoad({ filter: /[\\/]bim-script-runner[\\/]src[\\/]opt-in-packs\.ts$/ }, () => ({ contents: optInPacksModule(carried), loader: "ts", resolveDir }));
    },
  };
}

type Common = Parameters<typeof build>[0];

/**
 * How the script child is bundled on top of the shared options. `keepNames`
 * keeps each class's `name`: the CAD reader (acad-ts) finds how to read a DXF
 * header value and entity by class name, and esbuild renames classes whose
 * names collide even without minifying, so a DXF read in the child lost its
 * `$INSUNITS` and misread entities. #804 fixed the same thing in the editor
 * bundle (`EDITOR_MINIFY`).
 *
 * `loader`, `define` and `supported` are for the geometry engine
 * (`part-geometry.ts`): its WebAssembly goes in the bundle, which the child may
 * read, and its module gets a URL, which a CommonJS bundle has none of, to look
 * up Node's built-in modules from. Nothing is read from that URL. `loader.ts`
 * runs the bundle as a `vm.Script`, where `import()` is refused, so it is
 * bundled as `require`.
 */
export const SCRIPT_CHILD_BUNDLE = {
  // The whole program shares the lookup heap. Shorten internal bindings
  // while preserving the observable names the CAD reader relies on.
  minifyIdentifiers: true,
  keepNames: true,
  loader: { ".wasm": "binary" },
  define: { "import.meta.url": JSON.stringify("file:///script-child.cjs") },
  // Template text becomes ordinary strings, which esbuild escapes (`asciiProgram`).
  supported: { "dynamic-import": false, "template-literal": false },
} as const;

/**
 * The child's program as pure ASCII. V8 keeps a program's text in the heap the
 * caps limit, one byte a character, or two for every character once a single
 * one is outside Latin-1. One `″` doubled a 23 MB bundle, and lookups ran
 * within a few megabytes of their cap before they were asked anything.
 *
 * esbuild escapes strings, and `SCRIPT_CHILD_BUNDLE` has it write template
 * text as strings, so a tag still reads the raw text its author wrote. With
 * comments stripped, what is left are regular expressions and names, where
 * `\uXXXX` means the same character. A backslash before one in a regular
 * expression says nothing, and goes: kept, it would escape the escape.
 */
export function asciiProgram(source: string): string {
  return source.replace(/(\\*)([\u0080-\uffff])/g, (_, slashes: string, c: string) =>
    `${slashes.slice(slashes.length % 2)}\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

/**
 * Loads each listed module once, in a throwaway process (never the script
 * child), and checks its `addOnPack`: an add-on, not first-party, its id not
 * a first-party one nor repeated. Throws, in words, when the list is wrong.
 */
async function probeOptInAddOns(specifiers: readonly string[], common: Common, resolveDir: string): Promise<readonly OptInAddOn[]> {
  if (specifiers.length === 0) return [];
  const dir = mkdtempSync(join(tmpdir(), "mutinybim-opt-in-probe-"));
  try {
    const probe = join(dir, "probe.cjs");
    try {
      await build({ ...common, stdin: { contents: optInProbeModule(specifiers), loader: "ts", resolveDir, sourcefile: "opt-in-probe.ts" }, outfile: probe });
    } catch (err: unknown) {
      throw new Error(`The script machine's opt-in add-on list is wrong: a listed module can't be bundled (${err instanceof Error ? err.message : String(err)}).`);
    }
    // The probe writes its result to a file: what a listed module prints at load goes to stdout and stays out of it.
    const result = join(dir, "probe.json");
    try {
      execFileSync(process.execPath, [probe, result], { encoding: "utf8", stdio: ["ignore", "ignore", "pipe"] });
    } catch (err: unknown) {
      const stderr = (err as { stderr?: unknown }).stderr;
      throw new Error(`The script machine's opt-in add-on list couldn't be checked: loading the listed modules stopped (${typeof stderr === "string" && stderr.trim() ? stderr.trim() : String(err)}).`);
    }
    return checkOptInProbe(JSON.parse(readFileSync(result, "utf8")) as OptInProbe);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function entrypoints(repoRoot: string) {
  const runner = join(repoRoot, HERE, "supervisor.ts");
  const child = join(repoRoot, HERE, "child.ts");
  if (existsSync(runner) && existsSync(child)) return { runner, child };
  // A published install has the same source files under the runner package, not under a workspace's packages/.
  const installed = createRequire(resolve(repoRoot, "package.json"));
  return {
    runner: installed.resolve("@permitzip/bim-script-runner/supervisor"),
    child: installed.resolve("@permitzip/bim-script-runner/child"),
  };
}

/** `repoRoot`: a source checkout holding `packages/`, or an installed workspace/package root (the kit resolves through its path map, else its node_modules links). */
export async function buildScriptRunner(outDir: string, repoRoot = process.cwd(), options: BuildScriptRunnerOptions = {}): Promise<BuiltScriptRunner> {
  const entries = entrypoints(repoRoot);
  const listed = options.optInAddOns ?? optInAddOnNames();
  const common = { bundle: true, platform: "node", format: "cjs", target: "node22", logLevel: "error", legalComments: "none", absWorkingDir: repoRoot } as const;
  // The checkout's own path map, so the kit, kernel and add-ons bundled are this checkout's (a worktree's node_modules links can lead to another checkout's packages).
  const rootConfig = join(repoRoot, "tsconfig.json");
  const tsconfig = options.tsconfig === undefined ? (existsSync(rootConfig) ? rootConfig : null) : options.tsconfig;
  const childCommon = { ...common, ...SCRIPT_CHILD_BUNDLE, ...(tsconfig ? { tsconfig } : {}) };
  // Checked before anything is written: a bad list leaves no half-built runner.
  const optInAddOns = await probeOptInAddOns(listed, childCommon, repoRoot);
  mkdirSync(outDir, { recursive: true });
  const dir = realpathSync(outDir);
  const runner = join(dir, SCRIPT_RUNNER_FILE);
  const child = join(dir, SCRIPT_CHILD_FILE);
  const inventory = join(dir, OPT_IN_INVENTORY_FILE);
  await build({ ...common, entryPoints: [entries.runner], outfile: runner });
  await build({ ...common, entryPoints: [join(dirname(entries.child), "loader.ts")], outfile: child });
  const bundled = await build({
    ...childCommon, entryPoints: [entries.child], outfile: child + ".bundle", plugins: [optInPlugin(optInAddOns, repoRoot)],
    // Local names and whitespace count against every child's heap. Keep class and function
    // names via keepNames above, and preserve property names used by scripts and DXF readers.
    minifyWhitespace: true, minifyIdentifiers: true, lineLimit: 500, write: false,
    banner: { js: "(function(exports, require, module, __filename, __dirname) {" },
    footer: { js: "})" },
  });
  const program = bundled.outputFiles[0];
  if (!program) throw new Error("The script machine's program wasn't built.");
  writeFileSync(program.path, asciiProgram(program.text));
  // Same flags and empty environment as a real run. Only the builder writes files.
  const { stdout: cache } = await promisify(execFile)(process.execPath, [...childNodeArgs(SCRIPT_RUNNER_CAPS, child), "--warm-cache"], {
    env: childEnv(), encoding: "buffer", maxBuffer: 64 * 1024 * 1024,
  });
  writeFileSync(child + ".cache", cache);
  writeFileSync(inventory, `${JSON.stringify(optInAddOns, null, 2)}\n`);
  return { runner, child, inventory, optInAddOns };
}

if (process.argv[1]?.endsWith(`${HERE}/build.ts`)) {
  const out = process.argv[2];
  if (!out) {
    console.error("usage: build.ts <out-dir>");
    process.exitCode = 2;
  } else {
    buildScriptRunner(resolve(out))
      .then((files) => console.log(`[script-runner] built ${files.runner} and ${files.child}${files.optInAddOns.length > 0 ? `, carrying ${files.optInAddOns.map((a) => `${a.id} ${a.version} (${a.package})`).join(", ")}` : ""}`))
      .catch((err: unknown) => {
        console.error("[script-runner] build failed", err);
        process.exitCode = 1;
      });
  }
}
