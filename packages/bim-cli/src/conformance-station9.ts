import { access, lstat, mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { z } from "zod";
import { UsageError } from "./options";

export const STATION9_CONFORMANCE_CHECKS = [
  "station-9:export.integrity",
  "station-9:cross.spaces",
  "station-9:cross.floors",
  "station-9:cross.openings",
  "station-9:cross.issues",
  "station-9:bay.watertight",
  "station-9:bay.door-sizes",
  "station-9:bay.doors-in-envelope",
  "station-9:bay.door-host-placement",
  "station-9:bay.net-wall-area",
  "station-9:m7.erv-airflow",
  "station-9:m7.erv-leaving-air",
  "station-9:m7.load-table",
] as const;

export const STATION9_ARCHIVE_CHECK = "station-9:archive" as const;

export type Station9CheckId = (typeof STATION9_CONFORMANCE_CHECKS)[number] | typeof STATION9_ARCHIVE_CHECK;

export interface Station9CheckResult {
  readonly id: string;
  readonly status: "passed" | "failed" | "skipped";
  readonly reason?: string;
}

export interface Station9CommandRunner {
  runCommand(command: string, args: readonly string[], cwd: string): Promise<{ readonly code: number; readonly output: string }>;
}

const ALL_STATION9_CHECK_IDS: readonly Station9CheckId[] = [...STATION9_CONFORMANCE_CHECKS, STATION9_ARCHIVE_CHECK];

const pass = (id: string): Station9CheckResult => ({ id, status: "passed" });
const fail = (id: string, reason: string): Station9CheckResult => ({ id, status: "failed", reason });
const skip = (id: string, reason: string): Station9CheckResult => ({ id, status: "skipped", reason });
const cleanText = (text: string): string => text.replace(/\s+/g, " ").trim().slice(0, 600);
const errMsg = (err: unknown): string => cleanText(err instanceof Error ? err.message : String(err));

const station9ReportSchema = z.object({
  export: z.string().optional(),
  tier: z.string().optional(),
  executed: z.number().int().nonnegative(),
  results: z.array(
    z.object({
      id: z.string().min(1),
      outcome: z.enum(["PASS", "FAIL", "XFAIL", "XPASS", "SKIP", "TODO"]),
      detail: z.string().optional(),
    }),
  ),
});

const archiveVerifySchema = z.object({
  ok: z.boolean(),
  mode: z.string().optional(),
  version: z.string().nullable().optional(),
  problems: z.array(z.string()).default([]),
});

/** Resolves `--only` names (accepting either full `station-9:<name>` or short `<name>`). */
export function resolveStation9Checks(only: readonly string[] | undefined): readonly Station9CheckId[] | undefined {
  if (only === undefined) return undefined;
  if (only.length === 0) throw new UsageError("--only needs at least one station-9 check name.");
  const resolved: Station9CheckId[] = [];
  const unknown: string[] = [];
  for (const raw of only) {
    const match = ALL_STATION9_CHECK_IDS.find((id) => id === raw || id === `station-9:${raw}`);
    if (!match) unknown.push(raw);
    else if (!resolved.includes(match)) resolved.push(match);
  }
  if (unknown.length > 0) {
    throw new UsageError(`No station-9 check named ${unknown.join(", ")}. Available checks: ${ALL_STATION9_CHECK_IDS.join(", ")}.`);
  }
  return ALL_STATION9_CHECK_IDS.filter((id) => resolved.includes(id));
}

async function pathExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function resolveNodeRunnerArgs(repoRoot: string, runnerPath: string, extraArgs: readonly string[]): Promise<string[]> {
  const tsxCli = join(repoRoot, "node_modules", "tsx", "dist", "cli.mjs");
  if (await pathExists(tsxCli)) return [tsxCli, runnerPath, ...extraArgs];
  const [majorStr, minorStr] = process.versions.node.split(".");
  const major = Number(majorStr);
  const minor = Number(minorStr);
  if (major === 22 && minor >= 13 && minor < 18) {
    return ["--experimental-strip-types", runnerPath, ...extraArgs];
  }
  return [runnerPath, ...extraArgs];
}

function mapRunnerRow(row: z.infer<typeof station9ReportSchema>["results"][number]): Station9CheckResult {
  const id = `station-9:${row.id}`;
  const detail = cleanText(row.detail ?? "");
  switch (row.outcome) {
    case "PASS":
      return pass(id);
    case "FAIL":
      return fail(id, detail || "Station 9 check failed.");
    case "XFAIL":
      return skip(id, detail ? `known gap: ${detail}` : "known gap recorded in answers.json.");
    case "XPASS":
      return fail(id, detail ? `recorded known gap now passes (close it in answers.json): ${detail}` : "recorded known gap now passes (close it in answers.json).");
    case "SKIP":
      return skip(id, detail || "skipped by Station 9 runner.");
    case "TODO":
      return skip(id, detail ? `planned: ${detail}` : "planned check, not yet implemented.");
  }
}

type TargetClassification =
  | { readonly kind: "self" }
  | { readonly kind: "missing"; readonly resolved: string }
  | { readonly kind: "envelope"; readonly resolved: string }
  | { readonly kind: "archive"; readonly resolved: string }
  | { readonly kind: "benchmark-dir"; readonly resolved: string }
  | { readonly kind: "unsupported"; readonly resolved: string };

async function classifyTarget(target: string | undefined): Promise<TargetClassification> {
  if (target === undefined) return { kind: "self" };
  const resolved = resolve(target);
  let info;
  try {
    info = await lstat(resolved);
  } catch {
    return { kind: "missing", resolved };
  }
  if (info.isSymbolicLink()) {
    try {
      info = await stat(resolved);
    } catch {
      return { kind: "missing", resolved };
    }
  }
  if (info.isFile()) {
    if (/\.(?:tar\.gz|tgz)$/i.test(resolved)) return { kind: "archive", resolved };
    return { kind: "envelope", resolved };
  }
  if (info.isDirectory()) {
    const entries = await readdir(resolved);
    const hasReleaseTar = entries.some((name) => name.startsWith("mutinybim-station-9-") && name.endsWith(".tar.gz"));
    if (hasReleaseTar || entries.includes("manifest.json")) return { kind: "archive", resolved };
    if (entries.includes("run.mts") && entries.includes("answers.json")) return { kind: "benchmark-dir", resolved };
    return { kind: "unsupported", resolved };
  }
  return { kind: "unsupported", resolved };
}

async function runArchiveVerification(
  repoRoot: string,
  targetPath: string,
  selected: readonly Station9CheckId[] | undefined,
  deps: Station9CommandRunner,
): Promise<Station9CheckResult[]> {
  if (selected && !selected.includes(STATION9_ARCHIVE_CHECK)) {
    throw new UsageError("Archive targets run station-9:archive; omit --only or pass --only archive.");
  }
  const verifierPath = join(repoRoot, "tools", "release", "station9-archive.mjs");
  if (!(await pathExists(verifierPath))) {
    return [fail(STATION9_ARCHIVE_CHECK, "Station 9 archive verifier not found at tools/release/station9-archive.mjs.")];
  }
  try {
    const { code, output } = await deps.runCommand(process.execPath, [verifierPath, "--verify", targetPath, "--json"], repoRoot);
    const trimmed = output.trim();
    if (trimmed.startsWith("{")) {
      const parsed = archiveVerifySchema.safeParse(JSON.parse(trimmed) as unknown);
      if (parsed.success) {
        if (parsed.data.ok && code === 0) return [pass(STATION9_ARCHIVE_CHECK)];
        const problems = parsed.data.problems.length > 0 ? parsed.data.problems.join("; ") : `Archive verification exited with ${code}.`;
        return [fail(STATION9_ARCHIVE_CHECK, cleanText(problems))];
      }
    }
    if (code === 0) return [fail(STATION9_ARCHIVE_CHECK, "Station 9 archive verifier returned unreadable JSON.")];
    return [fail(STATION9_ARCHIVE_CHECK, cleanText(trimmed) || `Station 9 archive verifier exited with ${code}.`)];
  } catch (err) {
    return [fail(STATION9_ARCHIVE_CHECK, `Station 9 archive verification failed to run: ${errMsg(err)}`)];
  }
}

async function runBenchmarkChecks(
  repoRoot: string,
  runnerPath: string,
  outputFile: string | undefined,
  selected: readonly Station9CheckId[] | undefined,
  deps: Station9CommandRunner,
): Promise<Station9CheckResult[]> {
  if (selected && selected.every((id) => id === STATION9_ARCHIVE_CHECK)) {
    throw new UsageError("station-9:archive only applies to a Station 9 release archive or directory target.");
  }
  if (!(await pathExists(runnerPath))) {
    return [fail("station-9:runner", "Station 9 checker not found at benchmarks/station-9/run.mts. Run from a MutinyBIM checkout or pass --target <station-9-dir-or-archive>.")];
  }
  const tempDir = await mkdtemp(join(tmpdir(), "mutiny-station9-"));
  const reportFile = join(tempDir, "report.json");
  try {
    const extraArgs = [
      ...(outputFile !== undefined ? ["--output", outputFile] : []),
      "--json",
      reportFile,
    ];
    const args = await resolveNodeRunnerArgs(repoRoot, runnerPath, extraArgs);
    const { code, output } = await deps.runCommand(process.execPath, args, repoRoot);

    let reportRaw: string | null = null;
    try {
      reportRaw = await readFile(reportFile, "utf8");
    } catch {
      reportRaw = null;
    }

    if (reportRaw === null) {
      const cleaned = cleanText(output);
      const failureId = outputFile !== undefined ? "station-9:output" : "station-9:runner";
      return [fail(failureId, cleaned || `Station 9 checker exited with ${code} without writing a report.`)];
    }

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(reportRaw) as unknown;
    } catch (err) {
      return [fail("station-9:runner", `Station 9 checker wrote invalid JSON: ${errMsg(err)}`)];
    }

    const parsed = station9ReportSchema.safeParse(parsedJson);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      return [fail("station-9:runner", `Station 9 checker report schema mismatch at ${issue?.path.join(".") ?? "root"}: ${issue?.message ?? "invalid"}`)];
    }

    let mapped = parsed.data.results.map(mapRunnerRow);
    if (selected) {
      const wanted = new Set<string>(selected);
      mapped = mapped.filter((row) => wanted.has(row.id));
    }

    if (mapped.length === 0) {
      return [fail("station-9:runner", "Station 9 checker returned no matching check results.")];
    }

    // Fail-closed: if the runner exited non-zero and no unfiltered failure was surfaced, report it explicitly.
    if (code !== 0 && !selected && !mapped.some((row) => row.status === "failed")) {
      mapped.push(fail("station-9:runner", cleanText(output) || `Station 9 checker exited with ${code}.`));
    }

    return mapped;
  } catch (err) {
    return [fail("station-9:runner", `Station 9 checker failed to start: ${errMsg(err)}`)];
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}

/**
 * Runs the `station-9` conformance profile via the canonical Station 9 runner
 * (`benchmarks/station-9/run.mts`) or release archive verifier (`tools/release/station9-archive.mjs`),
 * keeping a single source of truth with zero duplicated Station 9 scoring logic.
 */
export async function station9Profile(
  target: string | undefined,
  only: readonly string[] | undefined,
  repoRoot: string,
  deps: Station9CommandRunner,
): Promise<Station9CheckResult[]> {
  const selected = resolveStation9Checks(only);
  const classified = await classifyTarget(target);
  const defaultRunner = join(repoRoot, "benchmarks", "station-9", "run.mts");

  switch (classified.kind) {
    case "self":
      return await runBenchmarkChecks(repoRoot, defaultRunner, undefined, selected, deps);
    case "envelope":
      return await runBenchmarkChecks(repoRoot, defaultRunner, classified.resolved, selected, deps);
    case "benchmark-dir":
      return await runBenchmarkChecks(repoRoot, join(classified.resolved, "run.mts"), undefined, selected, deps);
    case "archive":
      return await runArchiveVerification(repoRoot, classified.resolved, selected, deps);
    case "missing":
      return [fail("station-9:target", `Target does not exist: ${target ?? classified.resolved}`)];
    case "unsupported":
      return [fail("station-9:target", `${target ?? classified.resolved} is neither a Station 9 envelope JSON file, a Station 9 benchmark folder, nor a Station 9 release archive.`)];
  }
}
