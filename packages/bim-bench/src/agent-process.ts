import { spawn, spawnSync } from "node:child_process";
import { createWriteStream } from "node:fs";

/**
 * Runs the agent's command line in a shell, with a time limit. Standard
 * output and error go to files; at the limit the whole process tree is
 * stopped. Nothing here knows what the agent is.
 */

export interface AgentExit {
  /** null when the process was stopped by a signal or never started. */
  readonly code: number | null;
  readonly signal: string | null;
  readonly timed_out: boolean;
  /** The shell or the command couldn't be started at all. */
  readonly spawn_error: string | null;
  /** The shell ran but found no such command (exit 127; on Windows 9009, or cmd.exe saying it "is not recognized"). */
  readonly command_not_found: boolean;
  readonly wall_ms: number;
  /** Standard output, up to `maxStdoutChars` (the file has all of it). */
  readonly stdout: string;
  readonly stdout_truncated: boolean;
}

export interface AgentRun {
  readonly command: string;
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;
  readonly timeLimitMs: number;
  readonly stdoutPath: string;
  readonly stderrPath: string;
  readonly maxStdoutChars?: number;
  /** Called at the limit, before the process tree is stopped. */
  readonly onTimeout?: () => void;
}

/** Stops a process and everything it started. */
export function killTree(pid: number): void {
  try {
    if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
    else process.kill(-pid, "SIGKILL");
  } catch {
    // Already gone.
  }
}

/*
 * An agent costs money while it runs. On POSIX it runs in its own process
 * group (so the time limit can stop the whole tree), which also means Ctrl-C
 * in the runner's terminal doesn't reach it. So while any agent runs, the
 * runner stops every agent tree when it is interrupted (SIGINT, SIGTERM,
 * SIGHUP; SIGBREAK on Windows) and when it exits for any reason, including a
 * crash. A signal is then passed on, so the runner still stops as it would
 * have.
 */
const activePids = new Set<number>();
const STOP_SIGNALS: readonly NodeJS.Signals[] = process.platform === "win32" ? ["SIGINT", "SIGTERM", "SIGHUP", "SIGBREAK"] : ["SIGINT", "SIGTERM", "SIGHUP"];
let hooksInstalled = false;

/** Stops every agent process tree that is still running. Returns how many there were. */
export function stopAllAgents(): number {
  const pids = [...activePids];
  activePids.clear();
  for (const pid of pids) killTree(pid);
  removeHooks();
  return pids.length;
}

function onStopSignal(signal: NodeJS.Signals): void {
  stopAllAgents();
  // Our listener is gone: if nobody else listens, the signal now stops the runner as it would have.
  if (process.listenerCount(signal) > 0) return;
  try {
    process.kill(process.pid, signal);
  } catch {
    process.exit(signal === "SIGINT" ? 130 : 143);
  }
}

const onExit = (): void => {
  stopAllAgents();
};

function installHooks(): void {
  if (hooksInstalled) return;
  hooksInstalled = true;
  for (const signal of STOP_SIGNALS) process.on(signal, onStopSignal);
  process.on("exit", onExit);
}

function removeHooks(): void {
  if (!hooksInstalled) return;
  hooksInstalled = false;
  for (const signal of STOP_SIGNALS) process.off(signal, onStopSignal);
  process.off("exit", onExit);
}

export function runAgent(run: AgentRun): Promise<AgentExit> {
  const started = Date.now();
  const max = run.maxStdoutChars ?? 4_000_000;
  return new Promise((resolve) => {
    const out = createWriteStream(run.stdoutPath);
    const err = createWriteStream(run.stderrPath);
    let stdout = "";
    let stderrTail = "";
    let truncated = false;
    let timedOut = false;
    let spawnError: string | null = null;
    let settled = false;
    const child = spawn(run.command, { shell: true, cwd: run.cwd, env: run.env, stdio: ["ignore", "pipe", "pipe"], detached: process.platform !== "win32", windowsHide: true });
    if (child.pid !== undefined) {
      activePids.add(child.pid);
      installHooks();
    }
    const timer = setTimeout(() => {
      timedOut = true;
      run.onTimeout?.();
      if (child.pid !== undefined) killTree(child.pid);
    }, run.timeLimitMs);
    const finish = (code: number | null, signal: string | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (child.pid !== undefined && activePids.delete(child.pid)) {
        // On POSIX the agent's group can outlive its shell (a server it started and left behind): stop what is left of it.
        if (process.platform !== "win32") killTree(child.pid);
        if (activePids.size === 0) removeHooks();
      }
      let open = 2;
      const done = () => {
        if (--open > 0) return;
        const notFound = code === 127 || code === 9009 || (process.platform === "win32" && code === 1 && /is not recognized as an internal or external command/.test(stderrTail));
        resolve({ code, signal, timed_out: timedOut, spawn_error: spawnError, command_not_found: !timedOut && notFound, wall_ms: Date.now() - started, stdout, stdout_truncated: truncated });
      };
      out.end(done);
      err.end(done);
    };
    child.stdout?.on("data", (chunk: Buffer) => {
      out.write(chunk);
      if (stdout.length < max) stdout += chunk.toString("utf8");
      else truncated = true;
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      err.write(chunk);
      stderrTail = (stderrTail + chunk.toString("utf8")).slice(-2000);
    });
    child.on("error", (e) => {
      spawnError = e.message;
      finish(null, null);
    });
    child.on("close", (code, signal) => finish(code, signal));
  });
}
