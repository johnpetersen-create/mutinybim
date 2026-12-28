#!/usr/bin/env node
// Runs one of the web app's entry points with its tsx settings, on every platform.
// Usage: node scripts/web.mjs <entry.ts> [arguments...]
// TSX_TSCONFIG_PATH is set here, not in package.json, because `VAR=value cmd`
// does not work in cmd.exe or PowerShell (the same fix as scripts/devserver.mjs, #660).
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import * as path from "node:path";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const [entry, ...args] = process.argv.slice(2);
if (!entry) {
  console.error("Usage: node scripts/web.mjs <entry.ts> [arguments...]");
  process.exit(2);
}
const env = { ...process.env, TSX_TSCONFIG_PATH: "apps/mutinybim-web/tsconfig.runtime.json" };

const child = spawn(process.execPath, ["--import", "tsx", entry, ...args], {
  cwd: root,
  env,
  stdio: "inherit",
});
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => child.kill(signal));
}
child.on("exit", (code, signal) => {
  if (signal) {
    // Drop our forwarding listeners first, or re-raising the signal just hits them again
    // and the default termination never happens.
    for (const sig of ["SIGINT", "SIGTERM"]) process.removeAllListeners(sig);
    process.kill(process.pid, signal);
  } else process.exit(code ?? 1);
});
