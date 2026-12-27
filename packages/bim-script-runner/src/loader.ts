/**
 * Load only the trusted build artifacts beside this entry point. Never cache a user's script.
 *
 * `.bundle` holds two programs from one build: the one that runs scripts
 * (child.ts) and the one that answers lookups (lookup-child.ts), whose catalog
 * the first one wrote. One file, so a lookup can't answer for another kit.
 * Its first line is `//<length of the first program>`. `.cache` holds V8's
 * code for each, after a line with its key and length.
 */
import { isAscii } from "node:buffer";
import { hash } from "node:crypto";
import { readFileSync } from "node:fs";
import { cachedDataVersionTag } from "node:v8";
import { Script } from "node:vm";

const [mode, warmed] = process.argv.slice(2);
const warming = mode === "--warm-cache";
const lookup = (warming ? warmed : mode) === "--discovery";
const file = readFileSync(__filename + ".bundle");
const start = file.indexOf(10) + 1;
const split = start + Number(file.toString("latin1", 2, start) || NaN);
const source = lookup ? file.subarray(split) : file.subarray(start, split);
if (!(split <= file.length) || source.length === 0) throw new Error("The script machine's program is incomplete. Build the script runner again.");
// V8 checks its flags and CPU features but only checks the source length.
const key = [process.version, process.arch, cachedDataVersionTag(), hash("sha256", file)].join(":");

function readCache() {
  try {
    let data = readFileSync(__filename + ".cache");
    for (let skip = lookup ? 1 : 0; ; skip--) {
      const line = data.indexOf(10);
      const [madeWith, length] = data.toString("latin1", 0, line).split(" ");
      const end = line + 1 + Number(length);
      if (skip === 0) return madeWith === key ? data.subarray(line + 1, end) : undefined;
      data = data.subarray(end);
    }
  } catch {
    // Missing or unreadable cache. The bundle alone is sufficient.
  }
  return undefined;
}

const cachedData = warming ? undefined : readCache();
// On cachedDataRejected, Script has already compiled the source normally.
// Node keeps a large Latin-1 string once, outside V8's heap, so the program's own text doesn't use up the script's memory cap. The build writes ASCII.
// Its name carries no folder: V8 keeps it in the cache, which is made in another folder than the one it runs from.
const script = new Script(source.toString(isAscii(source) ? "latin1" : "utf8"), { filename: "script-child.cjs.bundle", ...(cachedData && { cachedData }) });
if (process.argv.includes("--cache-status")) process.stderr.write(!cachedData ? "miss" : script.cachedDataRejected ? "rejected" : "hit");
// The CommonJS wrapper emitted by buildScriptRunner, before reading stdin.
type Initialize = (exports: unknown, require: NodeRequire, module: NodeModule, filename: string, dirname: string) => void;
const initialize = script.runInThisContext() as Initialize;
initialize(exports, require, module, __filename, __dirname);
if (warming) {
  // Serialize after module initialization to include functions compiled lazily.
  const code = script.createCachedData();
  process.stdout.write(`${key} ${code.length}\n`);
  process.stdout.write(code);
}
