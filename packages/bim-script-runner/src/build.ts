/**
 * Bundles the script runner: `script-runner.cjs` (no dependencies) and
 * `script-child.cjs` (loader), its V8 cache and `.bundle` (the kit, kernel, library, units, zod and the add-ons it
 * carries, `addons.ts`, inside, with the opt-in add-ons in
 * `MUTINYBIM_OPT_IN_ADDONS`, `opt-in.ts`; then the small program that answers
 * reference lookups, `lookup-child.ts`, with the catalog the first one wrote), plus `opt-in-addons.json`, the
 * inventory of those opt-in add-ons. A bad opt-in list fails the build, in
 * words. A sealed host bakes the output directory into its image,
 * root-owned; `LocalScriptRunner` builds it once into a cache directory.
 *
 *   node --import tsx packages/bim-script-runner/src/build.ts <out-dir>   (from the checkout root)
 */
import { build, type Plugin } from "esbuild";
import { z } from "zod";
import { execFile, execFileSync } from "node:child_process";
import { constants, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, rmdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { dirname, join, resolve } from "node:path";
import { OPT_IN_INVENTORY_FILE, checkOptInProbe, optInAddOnNames, optInPacksModule, optInProbeModule, type OptInAddOn, type OptInProbe } from "./opt-in";
import { CATALOG_LINE, CTX_ENTRIES_LINE, childEnv, childNodeArgs, LOOKUP_MEMORY_MB, SCRIPT_RUNNER_CAPS, SCRIPT_CHILD_FILE, SCRIPT_RUNNER_FILE } from "./protocol";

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

/** The only packages a lookup's program may load: small, and free of commands, calculations and trades. */
const LOOKUP_IMPORTS: ReadonlySet<string> = new Set(["@permitzip/bim-kernel/lookup", "@permitzip/bim-kernel/packs", "@permitzip/bim-script/lookup"]);

/** Gives a lookup's program the catalog in place of the kernel, bim-calc and the library (`reference-source.ts`), and refuses any other way to load them. */
export function makePrebuiltReferencePlugin(catalogJson?: string): Plugin {
  return {
    name: "mutinybim-prebuilt-reference",
    setup(b) {
      b.onLoad({ filter: /[\\/]bim-script[\\/]src[\\/]reference-source\.ts$/ }, ({ path }) => ({
        contents: catalogJson === undefined
          ? 'export * from "./reference-source.prebuilt";'
          : `import { catalogSource, type LookupCatalog } from "./lookup-catalog";\nexport const PREBUILT_LOOKUP_CATALOG: LookupCatalog = JSON.parse(${JSON.stringify(catalogJson)});\nexport const REFERENCE_SOURCE = catalogSource(PREBUILT_LOOKUP_CATALOG);`,
        loader: "ts",
        resolveDir: dirname(path),
      }));
      b.onResolve({ filter: /^@permitzip\// }, ({ path, importer }) => (LOOKUP_IMPORTS.has(path) ? undefined : {
        errors: [{ text: `${importer} imports ${path}, which every script-reference lookup would then load. Read the value in packages/bim-script/src/reference-source.ts and carry it in lookup-catalog.ts.` }],
      }));
    },
  };
}

/** Gives a lookup's program the catalog in place of the kernel, bim-calc and the library (`reference-source.ts`), and refuses any other way to load them. */
export const prebuiltReferencePlugin: Plugin = makePrebuiltReferencePlugin();

/**
 * Strips documentation, reference tables, and example script source strings out of the
 * shipped script-execution program (`child.ts`). Reference lookups run in `lookup-child.ts`
 * from the prebuilt catalog; a running script only needs the tiny list of ctx-first
 * namespace signatures that `guardKitNamespaces()` wraps on startup.
 */
function scriptRuntimeOnlyPlugin(ctxEntriesJson: string): Plugin {
  return {
    name: "mutinybim-script-runtime-only",
    setup(b) {
      b.onLoad({ filter: /[\\/]bim-script[\\/]src[\\/]examples\.generated\.ts$/ }, () => ({
        contents: "export const KIT_EXAMPLE_SOURCES = {};\nexport const OPT_IN_EXAMPLE_SOURCES = {};\n",
        loader: "ts",
      }));
      b.onLoad({ filter: /[\\/]bim-script[\\/]src[\\/]examples\.ts$/ }, () => ({
        contents: 'export const KIT_EXAMPLE_SOURCES = {};\nexport const KIT_EXAMPLES_PATH = "packages/bim-script/examples";\nexport const KIT_EXAMPLES = [];\nexport function kitExample() { return undefined; }\n',
        loader: "ts",
      }));
      b.onLoad({ filter: /[\\/]bim-script[\\/]src[\\/]reference-entries\.ts$/ }, () => ({
        contents: "export const KIT_ENTRIES = [];\nexport const KIT_RECIPES = [];\nexport const KIT_NAMESPACE_SEARCH_PREFIXES = {};\n",
        loader: "ts",
      }));
      b.onLoad({ filter: /[\\/]bim-script[\\/]src[\\/]reference\.ts$/ }, () => ({
        contents: [
          `export const KIT_ENTRIES = JSON.parse(${JSON.stringify(ctxEntriesJson)});`,
          "export const KIT_RECIPES = [];",
          "export const scriptCommands = () => [];",
          "export const searchCommands = () => [];",
          "export const allKitRecipes = () => [];",
          "export const kitDeclarationBlocks = () => [];",
          "export const kitFunctionIndex = () => new Map();",
          "export const prepareDiscoveryCatalog = () => {};",
          "export const searchReference = () => [];",
          "export const commandNamed = () => null;",
          "export const kitTypes = () => ({ blocks: new Map(), groups: new Map() });",
          "export const referenceTopic = () => null;",
          "export const scriptAddOnReadTopic = () => null;",
        ].join("\n"),
        loader: "ts",
      }));
      b.onLoad({ filter: /[\\/]bim-script[\\/]src[\\/]discovery\.ts$/ }, () => ({
        contents: "export const DISCOVERY_LIMIT = 6000;\nexport const discoveryTopic = () => null;\nexport const searchHits = () => ({ hits: [], total: 0, shown: 0 });\n",
        loader: "ts",
      }));
      b.onLoad({ filter: /[\\/]bim-script[\\/]src[\\/]recipe-catalog\.ts$/ }, () => ({
        contents: "export const RECIPE_STAGES = [];\nexport const RECIPE_PACKS = [];\nexport const recipesForStage = () => [];\n",
        loader: "ts",
      }));
      b.onLoad({ filter: /[\\/]bim-script[\\/]src[\\/]starters\.ts$/ }, () => ({
        contents: 'export const STARTER_AUTHOR = { provider: "mutinybim", subject: "starter-scripts", kind: "organization", displayName: "MutinyBIM starter scripts" };\nexport const starterScriptItems = () => [];\n',
        loader: "ts",
      }));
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

/** What the probe writes to its file (`optInProbeModule`). */
const optInProbeSchema: z.ZodType<OptInProbe> = z.looseObject({
  firstPartyIds: z.array(z.string()),
  entries: z.array(z.looseObject({
    package: z.string(),
    loadError: z.string().exactOptional(),
    hasPack: z.boolean().exactOptional(),
    firstParty: z.boolean().exactOptional(),
  })),
});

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
    const read = optInProbeSchema.safeParse(JSON.parse(readFileSync(result, "utf8")));
    if (!read.success) throw new Error(`The script machine's opt-in add-on list couldn't be checked: the listed modules' report can't be read (${z.prettifyError(read.error)}).`);
    return checkOptInProbe(read.data);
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

const STAGING_PREFIX = ".script-runner-build-";
/** Written into each staging directory as soon as it is made. The caller chose the output folder, so a name and an age don't show that something in it is ours. */
const STAGING_MARKER = { file: ".mutinybim-script-runner-staging", text: "Made by a MutinyBIM script runner build. A later build deletes this folder if this one was killed.\n" };

function olderThan(path: string, ms: number): boolean {
  const made = lstatSync(path, { throwIfNoEntry: false })?.mtimeMs;
  return made !== undefined && Date.now() - made > ms;
}

function isStaging(path: string): boolean {
  try {
    if (!lstatSync(path).isDirectory()) return false;
    const marker = join(path, STAGING_MARKER.file);
    const info = lstatSync(marker);
    return info.isFile() && info.size === Buffer.byteLength(STAGING_MARKER.text) && readFileSync(marker, "utf8") === STAGING_MARKER.text;
  } catch {
    return false; // Not a directory, or no marker.
  }
}

/**
 * Lets one build at a time move its files into `output`. The model server checks its opt-in list against
 * the inventory there, so that file must come from the same build as the bundle. `publish` takes
 * milliseconds and waits for nothing, so a lock 10 seconds old was left by a killed build.
 * The lock is an empty directory, only ever removed with rmdir, which can't delete anyone's files.
 */
async function withPublishLock(output: string, publish: () => void): Promise<void> {
  const lock = join(output, ".script-runner-publish");
  while (mkdirSync(lock, { recursive: true }) === undefined) {
    if (!olderThan(lock, 10_000)) {
      await delay(20);
      continue;
    }
    try {
      rmdirSync(lock);
    } catch (cause) {
      // Another waiting build may have removed it first.
      if (olderThan(lock, 10_000)) throw new Error(`The script runner's files can't be moved into ${output}: ${lock} isn't an empty folder. Move it elsewhere and build again.`, { cause });
    }
  }
  try {
    publish();
  } finally {
    try {
      rmdirSync(lock);
    } catch {
      // Something was put in it, or it is gone. Neither changes what was published.
    }
  }
}

/** Never follow a link into a backup, lose a dangling link, or try to read a pipe as a runner. */
function existingRunnerFiles(output: string, files: readonly string[]): string[] {
  return files.filter((file) => {
    const path = join(output, file);
    const info = lstatSync(path, { throwIfNoEntry: false });
    if (info && !info.isFile()) throw new Error(`The script runner needs a regular file at ${path}. Move it elsewhere and build again.`);
    return info !== undefined;
  });
}

/**
 * Moves a build's files from its staging directory into `output`. If one can't be moved, the ones already
 * moved are put back, so a failed build leaves a bundle and an add-on list that still belong together.
 */
function publishFiles(staging: string, output: string, files: readonly string[]): void {
  const previous = join(staging, "previous");
  mkdirSync(previous);
  // Copies, so the output is never without a file.
  for (const file of existingRunnerFiles(output, files)) {
    copyFileSync(join(output, file), join(previous, file), constants.COPYFILE_FICLONE);
  }
  const moved: string[] = [];
  try {
    for (const file of files) {
      renameSync(join(staging, file), join(output, file));
      moved.unshift(file);
    }
  } catch (cause) {
    try {
      for (const file of moved) {
        if (existsSync(join(previous, file))) renameSync(join(previous, file), join(output, file));
        else rmSync(join(output, file));
      }
    } catch (restoring) {
      throw new Error(`The script runner's new files couldn't be moved into ${output}, and its previous ones couldn't be put back. Build it again before you use that folder.`, { cause: new AggregateError([cause, restoring]) });
    }
    throw cause;
  }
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
  const output = realpathSync(outDir);
  const files = [SCRIPT_CHILD_FILE, SCRIPT_CHILD_FILE + ".bundle", SCRIPT_CHILD_FILE + ".cache", OPT_IN_INVENTORY_FILE, SCRIPT_RUNNER_FILE];
  // Refuse before bundling, then recheck under the lock in case another writer changed an output.
  existingRunnerFiles(output, files);
  // What killed builds left behind. No build goes an hour without writing a file.
  for (const name of readdirSync(output)) if (name.startsWith(STAGING_PREFIX) && olderThan(join(output, name), 3_600_000) && isStaging(join(output, name))) rmSync(join(output, name), { recursive: true, force: true });
  // Each build has its own staging directory, so --catalog and --warm-cache never read another builder's intermediate program.
  const dir = mkdtempSync(join(output, STAGING_PREFIX));
  try {
    writeFileSync(join(dir, STAGING_MARKER.file), STAGING_MARKER.text);
    const runner = join(dir, SCRIPT_RUNNER_FILE);
    const child = join(dir, SCRIPT_CHILD_FILE);
    const inventory = join(dir, OPT_IN_INVENTORY_FILE);
    await build({ ...common, entryPoints: [entries.runner], outfile: runner });
    await build({ ...common, entryPoints: [join(dirname(entries.child), "loader.ts")], outfile: child });
    // Local names and whitespace count against every child's heap. Keep class and function
    // names via keepNames above, and preserve property names used by scripts and DXF readers.
    const program = async (entry: string, extra: Common): Promise<string> => {
      const bundled = await build({
        ...childCommon, ...extra, entryPoints: [entry], outfile: child + ".bundle",
        minifyWhitespace: true, minifyIdentifiers: true, lineLimit: 500, write: false,
        banner: { js: "(function(exports, require, module, __filename, __dirname) {" },
        footer: { js: "})" },
      });
      const text = bundled.outputFiles[0]?.text;
      if (!text) throw new Error("The script machine's program wasn't built.");
      return asciiProgram(text);
    };
    /** What the child prints when the build asks it for a file. Same flags and empty environment as a real run: only the builder writes files. */
    const ask = async (memoryMb: number, ...args: readonly string[]): Promise<Buffer> => {
      const { stdout } = await promisify(execFile)(process.execPath, [...childNodeArgs({ ...SCRIPT_RUNNER_CAPS, memoryMb }, child), ...args], {
        env: childEnv(), encoding: "buffer", maxBuffer: 64 * 1024 * 1024,
      });
      return stdout;
    };
    // Build-time-only full bundle emits the lookup catalog and ctx-first guard list, so a lookup
    // describes the exact kit beside it while the shipped script program carries no docs or examples.
    const catalogBuilder = await program(entries.child, { plugins: [optInPlugin(optInAddOns, repoRoot)] });
    writeFileSync(child + ".bundle", `//${catalogBuilder.length}\n${catalogBuilder}`);
    const catalogLines = (await ask(SCRIPT_RUNNER_CAPS.memoryMb, "--catalog")).toString("utf8").split("\n");
    const ctxEntries = catalogLines.findLast((line) => line.startsWith(CTX_ENTRIES_LINE));
    const catalog = catalogLines.findLast((line) => line.startsWith(CATALOG_LINE));
    if (!ctxEntries || !catalog) throw new Error("The script machine didn't write its lookup catalog.");
    const scripts = await program(entries.child, { plugins: [optInPlugin(optInAddOns, repoRoot), scriptRuntimeOnlyPlugin(ctxEntries.slice(CTX_ENTRIES_LINE.length))] });
    const lookups = await program(join(dirname(entries.child), "lookup-child.ts"), { plugins: [makePrebuiltReferencePlugin(catalog.slice(CATALOG_LINE.length))], define: childCommon.define });
    writeFileSync(child + ".bundle", `//${scripts.length}\n${scripts}${lookups}`);
    // Each with its own heap cap: on some Node versions the cap decides whether V8 takes the code.
    writeFileSync(child + ".cache", Buffer.concat([await ask(SCRIPT_RUNNER_CAPS.memoryMb, "--warm-cache"), await ask(LOOKUP_MEMORY_MB, "--warm-cache", "--discovery")]));
    writeFileSync(inventory, `${JSON.stringify(optInAddOns, null, 2)}\n`);
    // Publish only complete files. The scripts and catalog change in a single
    // rename. Readers ignore a cache whose key doesn't match that bundle. The loader
    // goes first: a new one refuses an old bundle, but an old one could misread a new bundle.
    await withPublishLock(output, () => publishFiles(dir, output, files));
    return { runner: join(output, SCRIPT_RUNNER_FILE), child: join(output, SCRIPT_CHILD_FILE), inventory: join(output, OPT_IN_INVENTORY_FILE), optInAddOns };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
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
