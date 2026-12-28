// Moved to packages/bim-formal/geometry/segment-kernel-conformance.test.mjs. This shim keeps the old path working.
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const target = new URL("../../../packages/bim-formal/geometry/segment-kernel-conformance.test.mjs", import.meta.url);
// Run as a command: let the moved file see itself as the entry point.
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) process.argv[1] = fileURLToPath(target);
await import(target.href);
