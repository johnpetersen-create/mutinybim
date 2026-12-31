// SPDX-License-Identifier: Apache-2.0
//
// Standalone read-only computer-use preflight CLI (#3521).
//
// Usage:
//   node --import tsx tools/ui/screen-preflight.ts [options]
//
// Exit codes:
//   0  Preflight ok (or degraded without --strict when requested --mode is available)
//   1  Preflight failed (or --strict with degraded, or requested --mode unavailable)
//   2  Invalid CLI arguments or unreadable input file

import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  PREFLIGHT_MODES,
  assertPreflightReady,
  formatPreflightReport,
  probeLoopbackInteractTarget,
  runPreflight,
  type PreflightMode,
  type PreflightReport,
  type RunPreflightOptions,
} from "./computer-use/preflight";

export * from "./computer-use/preflight";

export type ScreenPreflightExitCode = 0 | 1 | 2;

export interface ParsedScreenPreflightCliArgs {
  readonly help: boolean;
  readonly json: boolean;
  readonly strict: boolean;
  readonly mode?: PreflightMode | undefined;
  readonly targetUrl?: string | undefined;
  readonly traceDir?: string | undefined;
  readonly policyPath?: string | undefined;
  readonly agentEndpointSpec?: string | undefined;
  readonly allowedDesktopApps?: readonly string[] | undefined;
}

export interface ScreenPreflightCliOptions {
  readonly runPreflightFn?: ((opts: RunPreflightOptions) => Promise<PreflightReport>) | undefined;
  readonly probeInteractTarget?: ((targetUrl: string) => Promise<unknown> | unknown) | undefined;
  readonly readFile?: ((filePath: string) => string) | undefined;
  readonly writeStdout?: ((text: string) => void) | undefined;
  readonly writeStderr?: ((text: string) => void) | undefined;
  readonly basePreflightOptions?: Partial<RunPreflightOptions> | undefined;
}

export interface ScreenPreflightCliResult {
  readonly exitCode: ScreenPreflightExitCode;
  readonly report?: PreflightReport | undefined;
  readonly stdout: string;
  readonly stderr: string;
}

const VALID_MODE_SET: ReadonlySet<string> = new Set(PREFLIGHT_MODES);

export const SCREEN_PREFLIGHT_CLI_USAGE = [
  "Usage: node --import tsx tools/ui/screen-preflight.ts [options]",
  "",
  "Read-only computer-use preflight: checks whether screen work can run on this machine.",
  "",
  "Options:",
  "  --json                        Output the versioned JSON report (schemaVersion: 1)",
  "  --mode <interact|agent|desktop>  Require a specific mode to be available",
  "  --target-url <url>            Disposable Showcase loopback URL for interact mode",
  "  --trace-dir <dir>             Temp trace folder to verify (private, outside source tree)",
  "  --policy <path>               JSON policy manifest file to validate and digest (sha384)",
  "  --agent-endpoint <path|json>  JSON file or inline JSON with agent endpoint data-policy metadata",
  "  --allowed-app <name>          Desktop app expected to be installed (repeatable)",
  "  --strict                      Exit 1 on degraded status as well as failed",
  "  -h, --help                    Show this help message",
  "",
  "Exit codes:",
  "  0  ok (or degraded without --strict when requested --mode is available)",
  "  1  failed (or --strict with degraded, or requested --mode unavailable)",
  "  2  invalid CLI arguments or unreadable input",
].join("\n");

function takeFlagValue(
  args: readonly string[],
  index: number,
  flagName: string,
): { readonly ok: true; readonly value: string; readonly nextIndex: number } | { readonly ok: false; readonly error: string } {
  const current = args[index] ?? "";
  const eqIdx = current.indexOf("=");
  if (eqIdx !== -1) {
    const val = current.slice(eqIdx + 1);
    if (val.length === 0) {
      return { ok: false, error: `${flagName} requires a non-empty value.` };
    }
    return { ok: true, value: val, nextIndex: index };
  }
  const next = args[index + 1];
  if (next === undefined || next.length === 0 || next.startsWith("-")) {
    return { ok: false, error: `${flagName} requires a value.` };
  }
  return { ok: true, value: next, nextIndex: index + 1 };
}

export function parseScreenPreflightCliArgs(
  args: readonly string[],
):
  | { readonly ok: true; readonly parsed: ParsedScreenPreflightCliArgs }
  | { readonly ok: false; readonly error: string } {
  let help = false;
  let json = false;
  let strict = false;
  let mode: PreflightMode | undefined;
  let targetUrl: string | undefined;
  let traceDir: string | undefined;
  let policyPath: string | undefined;
  let agentEndpointSpec: string | undefined;
  const allowedDesktopApps: string[] = [];

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === undefined) continue;

    if (arg === "-h" || arg === "--help") {
      help = true;
      continue;
    }
    if (arg === "--json") {
      json = true;
      continue;
    }
    if (arg === "--strict") {
      strict = true;
      continue;
    }
    if (arg === "--mode" || arg.startsWith("--mode=")) {
      const taken = takeFlagValue(args, i, "--mode");
      if (!taken.ok) return taken;
      if (!VALID_MODE_SET.has(taken.value)) {
        return {
          ok: false,
          error: `Invalid --mode "${taken.value}". Expected one of: ${PREFLIGHT_MODES.join(", ")}.`,
        };
      }
      mode = taken.value as PreflightMode;
      i = taken.nextIndex;
      continue;
    }
    if (arg === "--target-url" || arg.startsWith("--target-url=")) {
      const taken = takeFlagValue(args, i, "--target-url");
      if (!taken.ok) return taken;
      targetUrl = taken.value;
      i = taken.nextIndex;
      continue;
    }
    if (arg === "--trace-dir" || arg.startsWith("--trace-dir=")) {
      const taken = takeFlagValue(args, i, "--trace-dir");
      if (!taken.ok) return taken;
      traceDir = taken.value;
      i = taken.nextIndex;
      continue;
    }
    if (arg === "--policy" || arg.startsWith("--policy=")) {
      const taken = takeFlagValue(args, i, "--policy");
      if (!taken.ok) return taken;
      policyPath = taken.value;
      i = taken.nextIndex;
      continue;
    }
    if (arg === "--agent-endpoint" || arg.startsWith("--agent-endpoint=")) {
      const taken = takeFlagValue(args, i, "--agent-endpoint");
      if (!taken.ok) return taken;
      agentEndpointSpec = taken.value;
      i = taken.nextIndex;
      continue;
    }
    if (arg === "--allowed-app" || arg.startsWith("--allowed-app=")) {
      const taken = takeFlagValue(args, i, "--allowed-app");
      if (!taken.ok) return taken;
      allowedDesktopApps.push(taken.value);
      i = taken.nextIndex;
      continue;
    }
    if (arg.startsWith("-")) {
      return { ok: false, error: `Unknown option "${arg}".\n${SCREEN_PREFLIGHT_CLI_USAGE}` };
    }
    return {
      ok: false,
      error: `Unexpected positional argument "${arg}".\n${SCREEN_PREFLIGHT_CLI_USAGE}`,
    };
  }

  return {
    ok: true,
    parsed: {
      help,
      json,
      strict,
      ...(mode !== undefined ? { mode } : {}),
      ...(targetUrl !== undefined ? { targetUrl } : {}),
      ...(traceDir !== undefined ? { traceDir } : {}),
      ...(policyPath !== undefined ? { policyPath } : {}),
      ...(agentEndpointSpec !== undefined ? { agentEndpointSpec } : {}),
      ...(allowedDesktopApps.length > 0 ? { allowedDesktopApps } : {}),
    },
  };
}

/** Computes the deterministic CLI exit code from a preflight report and flags. */
export function computePreflightExitCode(
  report: PreflightReport,
  options: { readonly mode?: PreflightMode | undefined; readonly strict?: boolean | undefined } = {},
): 0 | 1 {
  if (report.status === "failed") return 1;
  if (options.mode !== undefined && report.modes[options.mode] !== true) return 1;
  if (options.strict && report.status !== "ok") return 1;
  return 0;
}

export async function runScreenPreflightCli(
  args: readonly string[],
  options: ScreenPreflightCliOptions = {},
): Promise<ScreenPreflightCliResult> {
  const stdoutChunks: string[] = [];
  const stderrChunks: string[] = [];
  const emitStdout = (text: string): void => {
    const line = text.endsWith("\n") ? text : `${text}\n`;
    stdoutChunks.push(line);
    options.writeStdout?.(line);
  };
  const emitStderr = (text: string): void => {
    const line = text.endsWith("\n") ? text : `${text}\n`;
    stderrChunks.push(line);
    options.writeStderr?.(line);
  };

  const parsedArgs = parseScreenPreflightCliArgs(args);
  if (!parsedArgs.ok) {
    emitStderr(`Error: ${parsedArgs.error}`);
    return { exitCode: 2, stdout: stdoutChunks.join(""), stderr: stderrChunks.join("") };
  }

  const cli = parsedArgs.parsed;
  if (cli.help) {
    emitStdout(SCREEN_PREFLIGHT_CLI_USAGE);
    return { exitCode: 0, stdout: stdoutChunks.join(""), stderr: stderrChunks.join("") };
  }

  const readTextFile = options.readFile ?? ((p: string) => readFileSync(p, "utf8"));

  // Validate readability of explicit --policy file up front so unreadable input exits 2.
  let policyManifestFromFile: unknown;
  if (cli.policyPath !== undefined) {
    let rawPolicyText: string;
    try {
      rawPolicyText = readTextFile(cli.policyPath);
    } catch (err) {
      const code = (err as { code?: unknown } | null)?.code;
      emitStderr(
        `Error: Could not read policy manifest file${typeof code === "string" ? ` (${code})` : ""}.`,
      );
      return { exitCode: 2, stdout: stdoutChunks.join(""), stderr: stderrChunks.join("") };
    }
    try {
      policyManifestFromFile = JSON.parse(rawPolicyText) as unknown;
    } catch (err) {
      const msg = err instanceof Error ? err.message : "invalid JSON";
      emitStderr(`Error: Policy manifest file is not valid JSON: ${msg}`);
      return { exitCode: 2, stdout: stdoutChunks.join(""), stderr: stderrChunks.join("") };
    }
  }

  let agentEndpoint: unknown;
  if (cli.agentEndpointSpec !== undefined) {
    const trimmed = cli.agentEndpointSpec.trim();
    if (trimmed.startsWith("{")) {
      try {
        agentEndpoint = JSON.parse(trimmed) as unknown;
      } catch (err) {
        const msg = err instanceof Error ? err.message : "invalid JSON";
        emitStderr(`Error: --agent-endpoint JSON is invalid: ${msg}`);
        return { exitCode: 2, stdout: stdoutChunks.join(""), stderr: stderrChunks.join("") };
      }
    } else {
      let rawText: string;
      try {
        rawText = readTextFile(trimmed);
      } catch (err) {
        const code = (err as { code?: unknown } | null)?.code;
        emitStderr(
          `Error: Could not read --agent-endpoint file${typeof code === "string" ? ` (${code})` : ""}.`,
        );
        return { exitCode: 2, stdout: stdoutChunks.join(""), stderr: stderrChunks.join("") };
      }
      try {
        agentEndpoint = JSON.parse(rawText) as unknown;
      } catch (err) {
        const msg = err instanceof Error ? err.message : "invalid JSON";
        emitStderr(`Error: --agent-endpoint file is not valid JSON: ${msg}`);
        return { exitCode: 2, stdout: stdoutChunks.join(""), stderr: stderrChunks.join("") };
      }
    }
  }

  const runFn = options.runPreflightFn ?? runPreflight;
  const preflightOpts: RunPreflightOptions = {
    ...options.basePreflightOptions,
    ...(cli.mode !== undefined ? { mode: cli.mode } : {}),
    ...(cli.targetUrl !== undefined ? { targetUrl: cli.targetUrl } : {}),
    ...(cli.traceDir !== undefined ? { traceDir: cli.traceDir } : {}),
    ...(policyManifestFromFile !== undefined ? { policyManifest: policyManifestFromFile } : {}),
    ...(agentEndpoint !== undefined ? { agentEndpoint } : {}),
    ...(cli.allowedDesktopApps !== undefined ? { allowedDesktopApps: cli.allowedDesktopApps } : {}),
    probeInteractTarget:
      options.probeInteractTarget ??
      options.basePreflightOptions?.probeInteractTarget ??
      probeLoopbackInteractTarget,
    readFile: readTextFile,
  };

  const report = await runFn(preflightOpts);
  const exitCode = computePreflightExitCode(report, { mode: cli.mode, strict: cli.strict });

  if (cli.json) {
    emitStdout(JSON.stringify(report, null, 2));
  } else {
    emitStdout(formatPreflightReport(report));
  }

  return {
    exitCode,
    report,
    stdout: stdoutChunks.join(""),
    stderr: stderrChunks.join(""),
  };
}

// Re-export assertPreflightReady explicitly for direct CLI/harness consumers.
export { assertPreflightReady };

function isDirectCliInvocation(): boolean {
  if (typeof process === "undefined" || !Array.isArray(process.argv)) return false;
  const entry = process.argv[1];
  if (typeof entry !== "string" || entry.length === 0) return false;
  try {
    return path.resolve(entry) === path.resolve(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isDirectCliInvocation()) {
  void runScreenPreflightCli(process.argv.slice(2), {
    writeStdout: (text) => {
      process.stdout.write(text);
    },
    writeStderr: (text) => {
      process.stderr.write(text);
    },
  }).then((result) => {
    process.exitCode = result.exitCode;
  });
}
