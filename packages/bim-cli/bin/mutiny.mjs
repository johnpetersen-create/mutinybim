#!/usr/bin/env node
// mutiny: work with a MutinyBIM model file without the editor (run `mutiny help`).
// Scripts run in a local process with your own permissions, as mutinybim-script
// and `npm run example` run them: run only scripts you trust. Nothing here is a
// sealed runner for other people's scripts.
import { randomUUID } from "node:crypto";
import { constants, openAsBlob } from "node:fs";
import { access, link, mkdir, open, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = fileURLToPath(new URL("../../..", import.meta.url));
const argv = process.argv.slice(2);
const { runMutiny } = await loadCli();
// The add-on tool families are on the `mutiny mcp` server but off unless --packs names them, as in mutinybim-mcp.
const mcpHelp = argv[0] === "mcp" && (argv[1] === "help" || argv[1] === "--help" || argv[1] === "-h");
const packs = argv[0] === "mcp" && !mcpHelp ? await import(new URL("../../bim-mcp-packs/src/local.ts", import.meta.url).href).catch(() => null) : null;
const packsFor = packs?.localToolPacks ? (host, dir) => [packs.localToolPacks(host, dir)] : undefined;

const controller = new AbortController();
const cancelAgent = () => controller.abort();
if (process.argv[2] === "agent") {
  process.once("SIGINT", cancelAgent);
  process.once("SIGTERM", cancelAgent);
}
const io = {
  agentSignal: controller.signal,
  agentText: (text) => process.stderr.write(text),
  repoRoot,
  packsFor,
  readBlob: openAsBlob,
  readFile: async (file) => new Uint8Array(await readFile(file)),
  // `mutiny doctor`: a permission hint for the file's folder, asked without writing; never a promise that a save works.
  folderAccess: async (file) => {
    try {
      await access(path.dirname(path.resolve(file)), constants.W_OK);
      // On Windows a passed access check says nothing about the folder's access list.
      return process.platform === "win32" ? "unknown" : "permitted";
    } catch (error) {
      if (error?.code === "EROFS") return "read_only";
      if (error?.code === "EACCES" || error?.code === "EPERM") return "denied";
      return "unknown";
    }
  },
  readFileIfExists: async (file) => {
    try {
      return new Uint8Array(await readFile(file));
    } catch (err) {
      if (err && (err.code === "ENOENT" || err.code === "EISDIR")) return null;
      throw err;
    }
  },
  sameFile: async (source, target) => {
    const input = await stat(source, { bigint: true });
    try {
      const output = await stat(target, { bigint: true });
      return input.dev === output.dev && input.ino === output.ino;
    } catch (err) {
      if (err?.code === "ENOENT") return false;
      throw err;
    }
  },
  writeFile: async (file, bytes) => {
    const dir = path.dirname(path.resolve(file));
    await mkdir(dir, { recursive: true });
    const temp = path.join(dir, `.${randomUUID()}.tmp`);
    try {
      await writeFile(temp, bytes, { flag: "wx", flush: true });
      await rename(temp, file);
    } finally {
      await rm(temp, { force: true });
    }
  },
  writeNewFile: async (file, bytes) => {
    const dest = path.resolve(file);
    const dir = path.dirname(dest);
    await mkdir(dir, { recursive: true });
    const temp = path.join(dir, `.${randomUUID()}.tmp`);
    try {
      await writeFile(temp, bytes, { flag: "wx", flush: true });
      await link(temp, dest);
      return true;
    } catch (err) {
      if (err?.code === "EEXIST") return false;
      throw err;
    } finally {
      await rm(temp, { force: true });
    }
  },
  openRecordFile: async (file) => {
    const dest = path.resolve(file);
    await mkdir(path.dirname(dest), { recursive: true });
    // An agent record contains the person's prompt, model reads and cleaned replies.
    // Keep writing to the file we created even if the path is later replaced.
    const handle = await open(dest, "wx", 0o600).catch(err => {
      if (err?.code === "EEXIST") return null;
      throw err;
    });
    if (!handle) return null;
    return {
      async append(bytes) {
        await handle.writeFile(bytes);
        await handle.sync();
      },
      close: () => handle.close(),
    };
  },
  stdout: (text) => process.stdout.write(`${text}\n`),
  stderr: (text) => process.stderr.write(`${text}\n`),
  untilStopped: () =>
    new Promise((resolve) => {
      process.once("SIGINT", resolve);
      process.once("SIGTERM", resolve);
      // In stdio MCP mode (`docker run -i ... mutiny mcp` or an agent child process),
      // closing stdin ends the session so the server flushes and exits cleanly.
      if (argv[0] === "mcp" && !argv.includes("--http")) {
        process.stdin.once("end", resolve);
        process.stdin.once("close", resolve);
      }
    }),
  // `mutiny agent` reads its endpoint file path and keys from here, never from argv.
  env: process.env,
  // `mutiny agent --approve ask`: a yes from the person at this terminal; with no terminal nobody is asked.
  ask: async (question) => {
    if (!process.stdin.isTTY || !process.stderr.isTTY) return "unavailable";
    const { createInterface } = await import("node:readline/promises");
    const rl = createInterface({ input: process.stdin, output: process.stderr });
    rl.once("SIGINT", cancelAgent);
    try {
      const answer = await rl.question(`\n${question} [y/N] `, { signal: controller.signal });
      return /^y(es)?$/i.test(answer.trim()) ? "yes" : "no";
    } finally {
      rl.close();
    }
  },
};

process.exitCode = await runMutiny(argv, io);
await finish();

/**
 * The TypeScript loader and the CLI. When they don't load, `mutiny doctor` says so in its own format instead of a
 * stack trace; every other command fails as before.
 */
async function loadCli() {
  const doctor = argv[0] === "doctor";
  const [major, minor] = process.versions.node.split(".").map(Number);
  if (doctor && (major < 22 || (major === 22 && minor < 13))) return startupFailed("This MutinyBIM needs Node.js 22.13 or later. Install it, then run mutiny doctor again.");
  try {
    const { register } = await import("tsx/esm/api");
    register();
    return await import(new URL("../src/entry.ts", import.meta.url).href);
  } catch (error) {
    if (!doctor) throw error;
    return startupFailed("The local CLI or its TypeScript loader (tsx) did not load. Reinstall MutinyBIM's packages with npm install, then run mutiny doctor again.");
  }
}

async function startupFailed(message) {
  const checks = [
    { id: "cli", status: "failed", message },
    { id: "model", status: "skipped", message: "The CLI could not start, so no file was read." },
  ];
  process.stdout.write(`${argv.includes("--json") ? JSON.stringify({ checks }, null, 2) : checks.map((c) => `${c.status}: ${c.message}`).join("\n")}\n`);
  process.exitCode = 1;
  await finish();
}

async function finish() {
  // The tool server and the script runner leave handles open; the command is done.
  // Wait for both pipes to flush before exiting, including a large JSON answer.
  await Promise.all([process.stdout, process.stderr].map((stream) =>
    new Promise((resolve, reject) => stream.write("", (err) => err ? reject(err) : resolve())),
  ));
  // tsx saves its compiled files in the background. Exiting mid-save leaves empty ones that it
  // neither reads nor replaces for a day, so every command would compile everything again.
  const saveBy = Date.now() + 5_000;
  while (process.getActiveResourcesInfo().includes("FSReqPromise") && Date.now() < saveBy) await new Promise((resolve) => setImmediate(resolve));
  process.exit(process.exitCode);
}
