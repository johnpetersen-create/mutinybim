import { spawn } from "node:child_process";
import { readdir, readFile, stat } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import { canonicalJson, executeCommand, starterModel, type ModelState } from "@permitzip/bim-kernel";
import { FindingLedger } from "@permitzip/bim-kernel/findings";
import { bindModelPacks, installedFirstPartyPacks, PackSet, PackSetError, unbindModelPacks, type Pack } from "@permitzip/bim-kernel/packs";
import type { KnownPoint } from "@permitzip/bim-pack";
import { summarizeModel, validationIssues } from "@permitzip/bim-sync";
import { parseModelFile } from "./model-file";
import { UsageError } from "./options";
import { PROTOCOL_CONFORMANCE_CHECKS, protocolProfile, type ProtocolProfileOptions } from "./conformance-protocol";
import { STATION9_ARCHIVE_CHECK, STATION9_CONFORMANCE_CHECKS, station9Profile } from "./conformance-station9";
import {
  describeConformanceBadge,
  escapeBadgeXml,
  renderConformanceBadgeSvg,
  validateBadgeOutputPath,
  type ConformanceBadgeReport,
  type ConformanceBadgeStatus,
  type ConformanceBadgeSummary,
} from "./conformance-badge";
import type { MutinyIo, Out, Parsed } from "./cli";

/**
 * `mutiny conformance`: one versioned suite that a pack, a build or a
 * downstream distribution runs to show it behaves. Each profile is a list of
 * checks the repository already runs in its own tests (pack conformance,
 * the kit examples, the IFC readback), packaged so someone outside the repo
 * can run them against their own build. Pass or fail per check, with the
 * reason. No score, no aggregate beyond the counts.
 *
 * The suite version is semver. A major version means a build that passed
 * may now fail (a check added to a profile, or made stricter). A minor
 * version adds a profile or more detail to a reason. A patch fixes a check
 * that failed builds it should have passed. "Passes conformance 1.0" means
 * the same checks everywhere.
 */
export const CONFORMANCE_SUITE_VERSION = "1.2.0";

export const CONFORMANCE_PROFILES = ["pack", "kit", "interchange", "protocol", "station-9"] as const;
export type ConformanceProfile = (typeof CONFORMANCE_PROFILES)[number];

export const CONFORMANCE_USAGE =
  "conformance --profile pack|kit|interchange|protocol|station-9 [--target <path|ws-url>] [--only <name,name>] [--badge <file.svg>] [--json]";

export {
  PROTOCOL_CONFORMANCE_CHECKS,
  STATION9_ARCHIVE_CHECK,
  STATION9_CONFORMANCE_CHECKS,
  describeConformanceBadge,
  escapeBadgeXml,
  renderConformanceBadgeSvg,
  type ConformanceBadgeReport,
  type ConformanceBadgeStatus,
  type ConformanceBadgeSummary,
};

export interface ConformanceCheck {
  /** `<profile>:<check>[:<subject>]`, stable across runs of one suite version. */
  readonly id: string;
  readonly status: "passed" | "failed" | "skipped";
  /** Why it failed or was skipped, in plain words. Absent when it passed. */
  readonly reason?: string;
}

export interface ConformanceReport {
  readonly suite: string;
  readonly profile: ConformanceProfile;
  readonly target?: string;
  readonly passed: number;
  readonly failed: number;
  readonly skipped: number;
  readonly results: readonly ConformanceCheck[];
}

/** One example run, as the kit profile needs it: throws when the example didn't run. */
export type KitExampleRun = (name: string, source: string) => Promise<ModelState>;

type KitExamples = readonly { readonly name: string; readonly source: string }[];

/** What the suite reaches outside itself; tests replace these. */
export interface ConformanceDeps {
  /** The module at a path (a .ts file runs through tsx, as `mutiny` registers it). */
  importModule(path: string): Promise<Record<string, unknown>>;
  /** Runs a command in a folder; resolves with its exit code and the end of its output. */
  runCommand(command: string, args: readonly string[], cwd: string): Promise<{ readonly code: number; readonly output: string }>;
  /** The kit examples to run: their names and sources. */
  kitExamples(): KitExamples | Promise<KitExamples>;
  /** Runs one kit example on a new model through the core tools. Built per run of the profile; disposed after. */
  kitRunner(repoRoot: string): Promise<{ readonly run: KitExampleRun; dispose(): Promise<void> | void }>;
}

export interface ConformanceOptions {
  readonly profile: ConformanceProfile;
  /** pack: a module file or package folder exporting packs; interchange: a model file; protocol: a ws:// or http:// sync URL; station-9: an envelope JSON file, benchmark folder, or release archive. The kit profile tests this build. */
  readonly target?: string;
  /** kit: only these examples; protocol: only these checks; station-9: only these checks. */
  readonly only?: readonly string[];
  /** The repository this build runs scripts from. */
  readonly repoRoot: string;
  readonly deps?: Partial<ConformanceDeps>;
  /** protocol: optional per-step peer timeout configuration. */
  readonly protocolOptions?: ProtocolProfileOptions;
}

const pass = (id: string): ConformanceCheck => ({ id, status: "passed" });
const fail = (id: string, reason: string): ConformanceCheck => ({ id, status: "failed", reason });
const skip = (id: string, reason: string): ConformanceCheck => ({ id, status: "skipped", reason });
const message = (err: unknown) => (err instanceof Error ? err.message : String(err)).replace(/\s+/g, " ").trim().slice(0, 600);

/** Runs one profile and returns every check's result. Never throws for a failing target; throws UsageError for a request it can't run. */
export async function runConformance(options: ConformanceOptions): Promise<ConformanceReport> {
  const deps: ConformanceDeps = { ...defaultDeps(), ...options.deps };
  let results: ConformanceCheck[];
  switch (options.profile) {
    case "pack":
      results = await packProfile(options.target, deps);
      break;
    case "kit":
      if (options.target !== undefined) throw new UsageError("The kit profile tests the build you run it from. Run `mutiny conformance --profile kit` from that build, without --target.");
      results = await kitProfile(options.repoRoot, options.only, deps);
      break;
    case "interchange":
      results = await interchangeProfile(options.target);
      break;
    case "protocol":
      results = await protocolProfile(options.target, options.only, options.protocolOptions);
      break;
    case "station-9":
      results = await station9Profile(options.target, options.only, options.repoRoot, deps);
      break;
  }
  const count = (status: ConformanceCheck["status"]) => results.filter((r) => r.status === status).length;
  return {
    suite: CONFORMANCE_SUITE_VERSION,
    profile: options.profile,
    ...(options.target !== undefined ? { target: options.target } : {}),
    passed: count("passed"),
    failed: count("failed"),
    skipped: count("skipped"),
    results,
  };
}

// ---------------------------------------------------------------- pack

/** Check the module boundary. Each point checks its own item values later, against the pack set. */
const callable = z.custom((v) => typeof v === "function");
const exportedPack = z.object({
  manifest: z.object({
    id: z.string(), name: z.string(), version: z.string(), kernel: z.string(),
    description: z.string().optional(), firstParty: z.boolean().optional(),
    requires: z.array(z.object({ id: z.string(), range: z.string() })).optional(),
  }),
  contributions: z.array(z.object({
    pointId: z.string(), pointVersion: z.number(), pointLabel: z.string(),
    items: z.array(z.unknown()), idOf: callable.nullable(), namespaced: z.boolean(),
  })),
});

function isPack(value: unknown): value is Pack {
  if (typeof value !== "object" || value === null || !("manifest" in value && "contributions" in value)) return false;
  const read = exportedPack.safeParse(value);
  if (!read.success) {
    const issue = read.error.issues[0];
    throw new Error(`Invalid pack export at ${issue?.path.join(".")}: ${issue?.message}`);
  }
  return true;
}

const exportedPoint = z.object({ id: z.string(), version: z.number(), label: z.string(), check: callable, builtinCounts: callable });
function isDeclaredPoint(value: unknown): value is KnownPoint {
  return exportedPoint.safeParse(value).success;
}

/** The extension points a module declares for its own packs (as Electrical exports ELECTRICAL_POINTS). */
export function declaredPointsOfModule(mod: Record<string, unknown>): KnownPoint[] {
  const out: KnownPoint[] = [];
  for (const value of Object.values(mod)) {
    for (const c of Array.isArray(value) ? value : [value]) if (isDeclaredPoint(c) && !out.some((p) => p.id === c.id)) out.push(c);
  }
  return out;
}

/** Problems as one reason: the first 20, then how many more. */
function listed(problems: readonly string[]): string {
  return problems.length <= 20 ? problems.join("; ") : `${problems.slice(0, 20).join("; ")}; and ${problems.length - 20} more`;
}

/** Every pack a module exports, its default export included, once each. */
export function packsOfModule(mod: Record<string, unknown>): Pack[] {
  const out: Pack[] = [];
  for (const value of Object.values(mod)) {
    const candidates = Array.isArray(value) ? value : [value];
    for (const c of candidates) if (isPack(c) && !out.includes(c)) out.push(c);
  }
  return out;
}

async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

/** The fields of a pack's package.json the suite reads; anything else is left alone. */
const packageJson = z.looseObject({
  exports: z.union([z.string(), z.looseObject({ ".": z.unknown().optional() })]).optional(),
  main: z.string().optional(),
  scripts: z.record(z.string(), z.unknown()).optional(),
});

async function readPackageJson(dir: string): Promise<z.infer<typeof packageJson>> {
  const read = packageJson.safeParse(JSON.parse(await readFile(join(dir, "package.json"), "utf8")) as unknown);
  if (!read.success) throw new Error(`${join(dir, "package.json")} isn't a package.json: ${read.error.issues[0]?.message ?? "unreadable"}`);
  return read.data;
}

/** Node visits active import conditions in declaration order, including nested conditions. */
function importEntry(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map(importEntry).find((entry) => entry !== undefined);
  if (value && typeof value === "object") {
    for (const [condition, entry] of Object.entries(value)) {
      if (!["import", "node", "default", "node-addons"].includes(condition)) continue;
      const found = importEntry(entry);
      if (found !== undefined) return found;
    }
  }
  return undefined;
}

/** The module a pack target names: a file, or a package folder's `exports["."]`, `main`, or src/index.ts. */
async function packEntry(target: string): Promise<{ readonly entry: string; readonly packageDir: string | null }> {
  const at = resolve(target);
  if (await isFile(at)) return { entry: at, packageDir: null };
  const manifest = join(at, "package.json");
  if (!(await isFile(manifest))) throw new Error(`${target} is neither a module file nor a package folder with a package.json.`);
  const pkg = await readPackageJson(at);
  const dot = typeof pkg.exports === "object" && "." in pkg.exports ? pkg.exports["."] : pkg.exports;
  const relative = importEntry(dot) ?? pkg.main ?? "src/index.ts";
  return { entry: join(at, relative), packageDir: at };
}

async function packProfile(target: string | undefined, deps: ConformanceDeps): Promise<ConformanceCheck[]> {
  const results: ConformanceCheck[] = [];
  const { runPackConformance } = await import("@permitzip/bim-pack");
  const { ELECTRICAL_POINTS } = await import("@permitzip/bim-pack-electrical");
  const { THERMAL_POINTS } = await import("@permitzip/bim-pack-thermal");
  let packs: Pack[];
  const points: KnownPoint[] = [...ELECTRICAL_POINTS, ...THERMAL_POINTS];
  let packageDir: string | null = null;
  if (target === undefined) {
    // No target: the first-party packs this build installs, as a self-check, with the points
    // first-party packs declare for themselves (Electrical's and Thermal's), as the pack contract tests run them.
    packs = [...installedFirstPartyPacks()];
    if (packs.length === 0) return [fail("pack:load", "No first-party packs are installed to check.")];
    results.push(pass("pack:load"));
  } else {
    try {
      const found = await packEntry(target);
      packageDir = found.packageDir;
      const mod = await deps.importModule(found.entry);
      packs = packsOfModule(mod);
      for (const point of declaredPointsOfModule(mod)) if (!points.some((p) => p.id === point.id)) points.push(point);
    } catch (err) {
      return [fail("pack:load", `The pack module didn't load: ${message(err)}`)];
    }
    if (packs.length === 0) return [fail("pack:load", "The module exports no pack. Export the value definePack returns.")];
    results.push(pass("pack:load"));
  }
  const firstParty = new Set(installedFirstPartyPacks().map((p) => p.manifest.id));
  for (const pack of packs) {
    const id = pack.manifest.id;
    // The suite adds the installed first-party packs itself; `with` is only the target's other packs.
    const others = packs.filter((p) => p !== pack && !firstParty.has(p.manifest.id));
    const check = (name: string, read: () => readonly string[]) => {
      try {
        const problems = read();
        results.push(problems.length === 0 ? pass(name) : fail(name, listed(problems)));
      } catch (err) {
        results.push(fail(name, message(err)));
      }
    };
    check(`pack:conformance:${id}`, () => runPackConformance(pack, { with: others, points }).problems);
    check(`pack:open-values:${id}`, () => openValuesProblems([pack, ...others]));
  }
  results.push(target === undefined
    ? skip("pack:tests", "The self-check runs the first-party packs, whose tests run in this repository's own suite. Give --target a pack's package folder to run its tests.")
    : await packTests(packageDir, deps));
  return results;
}

/** The pack's own tests: its package's `test` script, when it has one. */
async function packTests(packageDir: string | null, deps: ConformanceDeps): Promise<ConformanceCheck> {
  const id = "pack:tests";
  if (!packageDir) return skip(id, "The target is a module file, so there is no package test script to run. Give --target the pack's package folder.");
  let script: unknown;
  try {
    script = (await readPackageJson(packageDir)).scripts?.test;
  } catch (err) {
    return fail(id, `Its package.json can't be read: ${message(err)}`);
  }
  if (typeof script !== "string" || script.trim() === "") return skip(id, "The package has no test script.");
  try {
    const { code, output } = await deps.runCommand(process.platform === "win32" ? "npm.cmd" : "npm", ["test"], packageDir);
    return code === 0 ? pass(id) : fail(id, `npm test exited with ${code}. ${output.trim().split(/\r?\n/).slice(-5).join(" ")}`.trim());
  } catch (err) {
    return fail(id, `npm test didn't start: ${message(err)}`);
  }
}

/** The add-on no host has: its pin and records ride along in the probe model. */
export const UNKNOWN_ADDON_ID = "zzconformance";
const UNKNOWN_PIN = { id: UNKNOWN_ADDON_ID, version: "1.0.0", digest: `sha256:${"c".repeat(64)}`, tier: "data" } as const;
const UNKNOWN_RECORDS: readonly Record<string, unknown>[] = [
  // A record of a kind only the unknown add-on knows.
  { id: `${UNKNOWN_ADDON_ID}-record-1`, kind: `${UNKNOWN_ADDON_ID}.widget`, levelId: "level-1", [`${UNKNOWN_ADDON_ID}.rating`]: { value: 3, unit: "kW" }, values: { [`${UNKNOWN_ADDON_ID}.label`]: "kept" } },
  // A second, with a nested value and a list, so a reader that only keeps flat fields is caught.
  { id: `${UNKNOWN_ADDON_ID}-record-2`, kind: `${UNKNOWN_ADDON_ID}.widget`, levelId: "level-1", [`${UNKNOWN_ADDON_ID}.ports`]: [{ name: "in", sizeMm: 50 }, { name: "out", sizeMm: 40 }] },
];

/** A model's text as a file holds it, read back the way `mutiny` reads a model file. */
function throughFile(model: ModelState, path: string): ModelState {
  return parseModelFile(JSON.stringify(model), path);
}

/** A pin's identity as stored: what a host must keep to know which add-on and build the model needs. */
const pinIdentity = (pins: ModelState["settings"]["packs"]) => {
  const pin = (pins ?? []).find((p) => p.id === UNKNOWN_ADDON_ID);
  return pin ? canonicalJson({ id: pin.id, version: pin.version, digest: pin.digest, tier: pin.tier }) : null;
};

/**
 * The open-values check: with these packs installed, a model holding another
 * add-on's pin and records keeps them unchanged through a load, the reads a
 * host makes on open (findings from every source, the summary, the model
 * checks), an ordinary edit, and a save and reload. Returns every problem;
 * empty when the records came back byte for byte.
 */
export function openValuesProblems(packs: readonly Pack[]): string[] {
  const problems: string[] = [];
  const base = starterModel("conformance-open-values");
  const records = Object.fromEntries(UNKNOWN_RECORDS.map((r) => [r.id as string, r]));
  const probe = { ...base, elements: { ...base.elements, ...records }, settings: { ...base.settings, packs: [...(base.settings.packs ?? []), UNKNOWN_PIN] } } as ModelState;
  const expected = new Map(UNKNOWN_RECORDS.map((r) => [r.id as string, canonicalJson(r)]));
  const expectedPin = pinIdentity(probe.settings.packs);
  let set: PackSet;
  try {
    const own = new Set(packs.map((p) => p.manifest.id));
    set = PackSet.create([...installedFirstPartyPacks().filter((p) => !own.has(p.manifest.id)), ...packs]);
  } catch (err) {
    return [`a set with these packs didn't build: ${err instanceof PackSetError ? err.problems.join("; ") : message(err)}`];
  }
  const compare = (stage: string, model: ModelState) => {
    for (const [id, bytes] of expected) {
      const now = model.elements[id];
      if (!now) problems.push(`after ${stage}, record ${id} from add-on ${UNKNOWN_ADDON_ID} is gone`);
      else if (canonicalJson(now) !== bytes) problems.push(`after ${stage}, record ${id} from add-on ${UNKNOWN_ADDON_ID} changed: ${canonicalJson(now).slice(0, 200)}`);
    }
    if (pinIdentity(model.settings.packs) !== expectedPin) problems.push(`after ${stage}, the pin for add-on ${UNKNOWN_ADDON_ID} ${UNKNOWN_PIN.version} is gone or changed`);
  };
  const step = (stage: string, fn: () => void): boolean => {
    try {
      fn();
      return true;
    } catch (err) {
      problems.push(`${stage} threw: ${message(err)}`);
      return false;
    }
  };
  let model: ModelState = probe;
  const ledger = new FindingLedger();
  if (!step("loading the model", () => void (model = throughFile(probe, "conformance-open-values.model.json")))) return problems;
  bindModelPacks(model.modelId, set);
  try {
    if (!step("reading findings on open", () => void ledger.open(model))) return problems;
    if (!step("reading the summary and model checks", () => {
      summarizeModel(model);
      validationIssues(model);
    })) return problems;
    compare("the reads on open", model);
    if (!step("an ordinary edit", () => {
      const made = executeCommand(model, { type: "create_level", levelId: "conformance-level-2", name: "Conformance level 2", elevationMm: 3000 });
      if (!made.ok) throw new Error(made.error.message);
      ledger.apply(made.model, made.changedIds);
      model = made.model;
    })) return problems;
    compare("an ordinary edit", model);
    if (!step("saving and reloading", () => void (model = throughFile(model, "conformance-open-values.model.json")))) return problems;
    compare("a save and reload", model);
  } finally {
    unbindModelPacks(model.modelId);
  }
  return [...new Set(problems)];
}

// ---------------------------------------------------------------- kit

/** Every kit example file is in the catalogue the reference serves, with the same source (as examples-run.test.ts holds it). */
async function kitCatalogue(repoRoot: string): Promise<ConformanceCheck> {
  const { KIT_EXAMPLES, KIT_EXAMPLE_SOURCES, KIT_EXAMPLES_PATH } = await import("@permitzip/bim-script/examples");
  const id = "kit:catalogue";
  // The packaged CLI runs from the containing node_modules directory.
  const dir = basename(repoRoot) === "node_modules" ? join(repoRoot, "@permitzip/bim-script/examples") : join(repoRoot, KIT_EXAMPLES_PATH);
  let files: string[];
  try {
    files = (await readdir(dir)).filter((f) => f.endsWith(".ts")).map((f) => f.slice(0, -3)).sort();
  } catch (err) {
    return fail(id, `The examples folder can't be read: ${message(err)}`);
  }
  const listed = KIT_EXAMPLES.map((e) => e.name).sort();
  const missing = files.filter((f) => !listed.includes(f));
  const gone = listed.filter((n) => !files.includes(n));
  const stale: string[] = [];
  for (const f of files) {
    if (!listed.includes(f)) continue;
    const onDisk = (await readFile(join(dir, `${f}.ts`), "utf8")).replace(/\r\n/g, "\n");
    if (KIT_EXAMPLE_SOURCES[f] !== onDisk) stale.push(f);
  }
  const problems = [
    ...(missing.length ? [`not in the catalogue: ${missing.join(", ")}`] : []),
    ...(gone.length ? [`in the catalogue without a file: ${gone.join(", ")}`] : []),
    ...(stale.length ? [`catalogue source differs from the file (run npm run docs): ${stale.join(", ")}`] : []),
  ];
  return problems.length === 0 ? pass(id) : fail(id, problems.join("; "));
}

async function kitProfile(repoRoot: string, only: readonly string[] | undefined, deps: ConformanceDeps): Promise<ConformanceCheck[]> {
  if (only?.length === 0) throw new UsageError("--only needs at least one kit example name.");
  const all = await deps.kitExamples();
  const unknown = (only ?? []).filter((n) => !all.some((e) => e.name === n));
  if (unknown.length) throw new UsageError(`No kit example named ${unknown.join(", ")}. List them with \`mutiny examples\`.`);
  const chosen = only ? all.filter((e) => only.includes(e.name)) : all;
  const results: ConformanceCheck[] = [await kitCatalogue(repoRoot)];
  const runner = await deps.kitRunner(repoRoot);
  try {
    for (const { name, source } of chosen) {
      const id = `kit:example:${name}`;
      try {
        const model = await runner.run(name, source);
        // The same check examples-run.test.ts makes of every example: it ran on a new model and used the Level 1 there.
        const named = Object.values(model.elements).filter((e) => e.kind === "level" && (e as { name?: unknown }).name === "Level 1").map((e) => e.id);
        results.push(named.length === 1 && named[0] === "level-1" ? pass(id) : fail(id, `The model it left has ${named.length === 0 ? "no Level 1" : `Level 1 as ${named.join(", ")}`}; it should keep the one level-1 a new model starts with.`));
      } catch (err) {
        results.push(fail(id, message(err)));
      }
    }
  } finally {
    await runner.dispose();
  }
  return results;
}

// ---------------------------------------------------------------- interchange

const INTERCHANGE_TIME = "2026-12-10T00:00:00Z";

async function interchangeProfile(target: string | undefined): Promise<ConformanceCheck[]> {
  const { danglingReferences, exportIfc, readStep, scoreIfcExport } = await import("@permitzip/bim-ifc");
  let model: ModelState;
  if (target === undefined) model = (await import("@permitzip/bim-first-party/seed")).createShowcaseDemoModel("showcase");
  else {
    try {
      model = parseModelFile(await readFile(resolve(target), "utf8"), target);
    } catch (err) {
      return [fail("interchange:export", `The model file didn't load: ${message(err)}`)];
    }
  }
  const project = { id: model.modelId, name: target === undefined ? "Showcase conformance" : model.modelId };
  const results: ConformanceCheck[] = [];
  let text: string;
  try {
    text = exportIfc({ model, project, timeStamp: INTERCHANGE_TIME }).text;
    results.push(pass("interchange:export"));
  } catch (err) {
    return [fail("interchange:export", `The IFC export refused or threw: ${message(err)}`)];
  }
  try {
    const dangling = danglingReferences(readStep(text));
    results.push(dangling.length === 0 ? pass("interchange:readback") : fail("interchange:readback", `${dangling.length} references point at no entity, first #${dangling.slice(0, 5).join(", #")}.`));
  } catch (err) {
    results.push(fail("interchange:readback", `The exported file doesn't read back as STEP: ${message(err)}`));
  }
  try {
    const score = scoreIfcExport(model, { project, timeStamp: INTERCHANGE_TIME });
    results.push(score.counts.dropped === 0 ? pass("interchange:round-trip")
      : fail("interchange:round-trip", `${score.counts.dropped} records were dropped on reimport. ${score.roundTripNotes.slice(0, 3).join(" ")}`.trim()));
    const misplaced = [
      ...(score.counts.unplaced ? [`${score.counts.unplaced} products have no placement`] : []),
      ...(score.counts.brokenCircuits ? [`${score.counts.brokenCircuits} circuits are broken`] : []),
    ];
    results.push(misplaced.length === 0 ? pass("interchange:placement") : fail("interchange:placement", `${misplaced.join("; ")}.`));
  } catch (err) {
    results.push(fail("interchange:round-trip", `Scoring the export threw: ${message(err)}`));
  }
  return results;
}

// ---------------------------------------------------------------- defaults and the command

function defaultDeps(): ConformanceDeps {
  return {
    importModule: async (path) => (await import(pathToFileURL(path).href)) as Record<string, unknown>,
    runCommand: (command, args, cwd) =>
      new Promise((done, failed) => {
        const child = spawn(command, [...args], { cwd, shell: process.platform === "win32", stdio: ["ignore", "pipe", "pipe"] });
        let output = "";
        const keep = (chunk: Buffer) => {
          output = (output + chunk.toString()).slice(-4000);
        };
        child.stdout.on("data", keep);
        child.stderr.on("data", keep);
        child.on("error", failed);
        child.on("close", (code) => done({ code: code ?? 1, output }));
      }),
    kitExamples: async () => (await import("@permitzip/bim-script/examples")).KIT_EXAMPLES,
    kitRunner: async (repoRoot) => {
      // One runner, bundled once; each example still runs in its own fresh capped process (as examples-run.test.ts does).
      const { RUNNER_CONTRACT } = await import("@permitzip/bim-script");
      const { runExample } = await import("@permitzip/bim-mcp/examples");
      const { LocalScriptRunner } = await import("@permitzip/bim-script-runner/local");
      const runner = new LocalScriptRunner({ repoRoot, limits: RUNNER_CONTRACT });
      return {
        run: async (name, source) => (await runExample(source, { repoRoot, modelId: name, start: "starter", runner })).model,
        dispose: () => runner.dispose(),
      };
    },
  };
}

/** The text form: one line per check, then the summary with the suite version. */
export function conformanceText(report: ConformanceReport, badgePath?: string): string {
  const lines = report.results.map((r) => `${r.status === "passed" ? "pass" : r.status === "failed" ? "FAIL" : "skip"}  ${r.id}${r.reason ? `  ${r.reason}` : ""}`);
  lines.push("", `conformance ${report.suite}, profile ${report.profile}${report.target ? ` (${report.target})` : ""}: ${report.passed} passed, ${report.failed} failed${report.skipped ? `, ${report.skipped} skipped` : ""}`);
  if (badgePath !== undefined) lines.push(`badge  ${badgePath}`);
  return lines.join("\n");
}

/** `mutiny conformance`: exit 0 when every check passed or was skipped, 1 on any failure. */
export async function runConformanceCommand(io: MutinyIo, p: Parsed, out: Out): Promise<number> {
  const profile = p.named.get("profile");
  if (!profile || !(CONFORMANCE_PROFILES as readonly string[]).includes(profile)) throw new UsageError(`Use mutiny ${CONFORMANCE_USAGE}.`);
  if (p.positional.length > 0 || [...p.named.keys()].some((k) => !["profile", "target", "only", "badge"].includes(k)) || [...p.on].some((f) => f !== "json")) {
    throw new UsageError(`Use mutiny ${CONFORMANCE_USAGE}.`);
  }
  const only = p.named.get("only")?.split(",").map((s) => s.trim()).filter(Boolean);
  if (only && profile !== "kit" && profile !== "protocol" && profile !== "station-9") {
    throw new UsageError("--only picks kit examples, protocol checks, or station-9 checks; use it with --profile kit, --profile protocol, or --profile station-9.");
  }
  const target = p.named.get("target");
  const rawBadge = p.named.get("badge");
  const badgePath = rawBadge !== undefined ? await validateBadgeOutputPath(rawBadge, target) : undefined;
  const report = await runConformance({
    profile: profile as ConformanceProfile,
    ...(target !== undefined ? { target } : {}),
    ...(only ? { only } : {}),
    repoRoot: io.repoRoot,
  });
  if (badgePath !== undefined) {
    const svg = renderConformanceBadgeSvg(report);
    await io.writeFile(badgePath, new TextEncoder().encode(svg));
  }
  const jsonBody = badgePath !== undefined ? { ...report, badge: badgePath } : report;
  out(jsonBody, conformanceText(report, badgePath));
  return report.failed > 0 ? 1 : 0;
}
