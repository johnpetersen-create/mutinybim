#!/usr/bin/env node
// Starts the dev server with a demo model, on every platform (#660).
// Usage: node scripts/devserver.mjs [model]
// The model name is passed through the environment here, not in package.json,
// because `VAR=value cmd` does not work in cmd.exe or PowerShell.
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import * as path from "node:path";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const model = process.argv[2];
const env = { ...process.env };
if (model) env.BIM_DEV_MODEL = model;

const child = spawn(process.execPath, ["packages/bim-devserver/scripts/start.mjs"], {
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
