/**
 * A paid agent must not outlive the runner: when the runner is interrupted or
 * stops early, every agent it started, and everything that agent started,
 * stops too. The fake agent here starts a long-lived child of its own, as a
 * real agent CLI starts tool servers.
 */
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { runAgent, stopAllAgents } from "../src/agent-process";

const REPO_ROOT = path.resolve(__dirname, "..", "..", "..");
const posixOnly = process.platform === "win32" ? test.skip : test;

let dir = "";
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "mutinybench-agent-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** A fake agent: starts a child that never ends, writes the child's pid, then waits (or exits when `exitAfter`). */
function fakeAgent(exitAfter: boolean): { command: string; pidFile: string } {
  const script = path.join(dir, "fake-agent.js");
  const pidFile = path.join(dir, "child.pid");
  writeFileSync(
    script,
    [
      'const { spawn } = require("node:child_process");',
      'const { writeFileSync } = require("node:fs");',
      'const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });',
      "writeFileSync(process.argv[2], String(child.pid));",
      exitAfter ? "process.exit(0);" : "setInterval(() => {}, 1000);",
    ].join("\n"),
  );
  return { command: `"${process.execPath}" "${script}" "${pidFile}"`, pidFile };
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

async function until(test: () => boolean, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (test()) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  return test();
}

async function childPid(pidFile: string): Promise<number> {
  expect(await until(() => existsSync(pidFile) && readFileSync(pidFile, "utf8").length > 0, 15_000)).toBe(true);
  return Number(readFileSync(pidFile, "utf8"));
}

function run(command: string) {
  return runAgent({ command, cwd: dir, env: process.env, timeLimitMs: 120_000, stdoutPath: path.join(dir, "out.txt"), stderrPath: path.join(dir, "err.txt") });
}

describe("agent processes stop with the runner", () => {
  test("stopAllAgents stops a running agent and the child it started", async () => {
    const { command, pidFile } = fakeAgent(false);
    const exit = run(command);
    const pid = await childPid(pidFile);
    expect(alive(pid)).toBe(true);
    expect(stopAllAgents()).toBe(1);
    const result = await exit;
    expect(result.timed_out).toBe(false);
    expect(await until(() => !alive(pid), 10_000)).toBe(true);
    expect(stopAllAgents()).toBe(0);
  }, 40_000);

  posixOnly("a child left behind by an agent that exited is stopped when the agent's run ends", async () => {
    const { command, pidFile } = fakeAgent(true);
    await run(command);
    const pid = await childPid(pidFile);
    expect(await until(() => !alive(pid), 10_000)).toBe(true);
  }, 40_000);

  // Windows has no signal a test can send that runs the runner's handler (process.kill ends the process outright); there, stopAllAgents above is the check.
  posixOnly.each(["SIGINT", "SIGTERM"] as const)("%s to the runner stops the agent and its child, and still stops the runner", async (signal) => {
    const { command, pidFile } = fakeAgent(false);
    const runnerScript = path.join(dir, "runner.ts");
    writeFileSync(
      runnerScript,
      [
        `import { runAgent } from ${JSON.stringify(pathToFileURL(path.join(REPO_ROOT, "packages", "bim-bench", "src", "agent-process.ts")).href)};`,
        `void runAgent({ command: ${JSON.stringify(command)}, cwd: ${JSON.stringify(dir)}, env: process.env, timeLimitMs: 120_000, stdoutPath: ${JSON.stringify(path.join(dir, "out.txt"))}, stderrPath: ${JSON.stringify(path.join(dir, "err.txt"))} });`,
      ].join("\n"),
    );
    const runner = spawn(process.execPath, ["--import", "tsx", runnerScript], { cwd: REPO_ROOT, stdio: "ignore" });
    const ended = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => runner.on("exit", (code, sig) => resolve({ code, signal: sig })));
    const pid = await childPid(pidFile);
    expect(alive(pid)).toBe(true);
    runner.kill(signal);
    const result = await ended;
    expect(result.signal).toBe(signal);
    expect(await until(() => !alive(pid), 10_000)).toBe(true);
  }, 60_000);
});
