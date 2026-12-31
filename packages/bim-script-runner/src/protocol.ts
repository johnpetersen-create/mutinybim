/**
 * The MutinyBIM script runner: one script, one fresh process, hard caps.
 *
 * Runner files (build.ts):
 *
 * - `script-runner.cjs` (supervisor.ts): reads one request file, starts the
 *   script as a fresh child process with `childNodeArgs`, an empty
 *   environment and the caps, prints one JSON line (a `ScriptRunResult`).
 * - `script-child.cjs` (loader.ts, child.ts in .bundle and optional .cache): runs one script with
 *   the kit's `runScript` and prints its output. With `--discovery` it answers
 *   one reference lookup instead (lookup-child.ts, also in .bundle).
 *
 * A host that runs other people's scripts puts these files on a sealed
 * machine with a deny-all network (a container or a microVM) and runs only
 * that copy. `LocalScriptRunner` (local.ts) runs them on this computer for one
 * person's own scripts. The files bundle with esbuild alone; the supervisor
 * has no dependencies, so its bundle stays small.
 */

import type { DiscoveryRequest } from "@permitzip/bim-script";

export const SCRIPT_RUNNER_FILE = "script-runner.cjs";
export const SCRIPT_CHILD_FILE = "script-child.cjs";

/** What the child prints before the lookup catalog when the build asks for it (`--catalog`): an add-on may print while it loads. */
export const CATALOG_LINE = "lookup-catalog ";

/** What the child prints before the ctx-first namespace entries needed by `guardKitNamespaces` (`--catalog`). */
export const CTX_ENTRIES_LINE = "ctx-entries ";

/** The kit's runner contract (`RUNNER_CONTRACT` in @permitzip/bim-script), repeated so the supervisor bundles without the kit. */
export const SCRIPT_RUNNER_CAPS = { memoryMb: 1024, wallMs: 30_000, outputBytes: 2 * 1024 * 1024 } as const;

/** A lookup's memory cap (`DISCOVERY_CAPS` in @permitzip/bim-script), repeated so the build doesn't load the kit. */
export const LOOKUP_MEMORY_MB = 128;

export interface ScriptRunnerLimits {
  readonly memoryMb: number;
  readonly wallMs: number;
  readonly outputBytes: number;
}

/** The request file's shape. `run` is a `ScriptRunRequest`; the child re-checks the slice with the kit's schema. */
export interface ScriptRunnerRequestFile {
  readonly v: 1;
  readonly limits?: Partial<ScriptRunnerLimits>;
  readonly run: DiscoveryRequest | {
    readonly source: string;
    readonly scriptHash: string;
    readonly values: Readonly<Record<string, string | number | boolean>>;
    readonly slice: unknown;
    /** Picture-free geometry, by original surface id and its own checked file digest. */
    readonly modelSurfaces?: readonly (readonly [original: string, digest: string, bytes: string])[];
    /** Authorized IFC solid bodies for the runner, separate from script-visible data. */
    readonly modelMeshes?: readonly (readonly [digest: string, bytes: string])[];
  };
}

/** Requested limits, never above the contract. */
export function clampLimits(requested: Partial<ScriptRunnerLimits> | undefined): ScriptRunnerLimits {
  const pick = (want: number | undefined, cap: number) => (typeof want === "number" && Number.isFinite(want) && want > 0 ? Math.min(Math.floor(want), cap) : cap);
  return {
    memoryMb: pick(requested?.memoryMb, SCRIPT_RUNNER_CAPS.memoryMb),
    wallMs: pick(requested?.wallMs, SCRIPT_RUNNER_CAPS.wallMs),
    outputBytes: pick(requested?.outputBytes, SCRIPT_RUNNER_CAPS.outputBytes),
  };
}

/**
 * The child's node flags, exactly (round 11's fix): its own heap cap (V8 flags
 * are process-wide, so a parent's `--max-old-space-size` must not decide it),
 * and the permission model with only the loader, bundle and cache readable: no file
 * writes, no child processes, no worker threads, no addons, no WASI. Node 22's
 * permission model does not cover sockets; the network is denied by the
 * sandbox's deny-all policy.
 *
 * The young generation is pinned too: V8's heap limit is old space plus three
 * semi-spaces, and the default semi-space grew in Node 24 (1024 MB of old
 * space reports 1120–1216 MB there, 1072 MB on Node 22), which the
 * supervisor's 64 MB allowance refuses.
 */
export const CHILD_SEMI_SPACE_MB = 16;

export function childNodeArgs(limits: ScriptRunnerLimits, childFile: string): string[] {
  return [`--max-old-space-size=${limits.memoryMb}`, `--max-semi-space-size=${CHILD_SEMI_SPACE_MB}`, "--permission", `--allow-fs-read=${childFile}`, `--allow-fs-read=${childFile}.bundle`, `--allow-fs-read=${childFile}.cache`, "--disable-warning=ExperimentalWarning", childFile];
}

/** The child's environment: nothing at all (no NODE_OPTIONS, no PATH, no credential). */
export function childEnv(): Record<string, string> {
  return {};
}

/** Lines the child prints on stdout. The host checks the result shape. */
export type ChildLine =
  | { readonly ready: true; readonly heapLimitMb: number }
  | { readonly ok: true; readonly output: unknown; readonly manifest?: unknown }
  | { readonly ok: false; readonly message: string; readonly manifest?: unknown; readonly kernel_code?: unknown; readonly element_ids?: unknown; readonly repair?: unknown };

/** Whether a parsed line is one the child prints. A script's `output` and a refusal's details stay unchecked here: the host checks the result it builds from them. */
export function isChildLine(line: unknown): line is ChildLine {
  if (typeof line !== "object" || line === null) return false;
  if ("ready" in line) return line.ready === true && "heapLimitMb" in line && typeof line.heapLimitMb === "number";
  if (!("ok" in line)) return false;
  return line.ok === true ? "output" in line : line.ok === false && "message" in line && typeof line.message === "string";
}

/** The longest failure message a run result carries (the host's result schema takes 4,000 characters; longer ones were refused whole). */
export const RUN_MESSAGE_MAX = 3500;

/** A failure message within `RUN_MESSAGE_MAX`, saying how much was cut. */
export function clipRunMessage(message: string): string {
  return message.length <= RUN_MESSAGE_MAX ? message : `${message.slice(0, RUN_MESSAGE_MAX)}… (${message.length - RUN_MESSAGE_MAX} more characters cut)`;
}

/**
 * Words for a script process that ended with no answer. `started`: it said
 * it was ready, so the machine itself came up and something in the run ended
 * it; otherwise the machine never started and the script is not at fault.
 */
export function exitWords(code: number | null, signal: string | null, stderr: string, started: boolean): string {
  const said = stderr.trim().slice(0, 300);
  const base = `the script process exited ${code ?? signal} before answering${said ? `: ${said}` : ""}`;
  if (!started) return `${base}. It ended before it was ready, so the script machine didn't start`;
  if (signal === "SIGKILL") return `${base}. The machine stopped it, most often for using too much memory: read less or build less in one run`;
  return base;
}

/** Said by the script process when it has nothing left to wait for and no result: `run()` awaits something that never finishes. */
export const NEVER_FINISHED_WORDS = "The script ended without a result: run() is waiting on something that never finishes (a promise nothing resolves). A script has no timers or network to wait for; make the edits and return.";

/** Added to an error from a promise the script made and didn't await. */
export const UNAWAITED_WORDS = "(thrown by an async call the script didn't await: put await in front of it)";
