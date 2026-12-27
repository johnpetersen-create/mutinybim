/** Load only the trusted build artifacts beside this entry point. Never cache a user's script. */
import { isAscii } from "node:buffer";
import { hash } from "node:crypto";
import { readFileSync } from "node:fs";
import { cachedDataVersionTag } from "node:v8";
import { Script } from "node:vm";

const warming = process.argv[2] === "--warm-cache";
const source = readFileSync(__filename + ".bundle");
// V8 checks its flags and CPU features but only checks the source length.
const key = Buffer.from([process.version, process.arch, cachedDataVersionTag(), hash("sha256", source)].join(":") + "\n");

function readCache() {
  try {
    const data = readFileSync(__filename + ".cache");
    if (data.subarray(0, key.length).equals(key)) return data.subarray(key.length);
  } catch {
    // Missing or unreadable cache. The bundle alone is sufficient.
  }
  return undefined;
}

const cachedData = warming ? undefined : readCache();
// On cachedDataRejected, Script has already compiled the source normally.
// Node keeps a large Latin-1 string once, outside V8's heap, so the program's own text doesn't use up the script's memory cap. The build writes ASCII.
const script = new Script(source.toString(isAscii(source) ? "latin1" : "utf8"), { filename: __filename, ...(cachedData && { cachedData }) });
if (process.argv[2] === "--cache-status") process.stderr.write(!cachedData ? "miss" : script.cachedDataRejected ? "rejected" : "hit");
// The CommonJS wrapper emitted by buildScriptRunner, before reading stdin.
type Initialize = (exports: unknown, require: NodeRequire, module: NodeModule, filename: string, dirname: string) => void;
const initialize = script.runInThisContext() as Initialize;
initialize(exports, require, module, __filename, __dirname);
if (warming) {
  // Serialize after module initialization to include functions compiled lazily.
  process.stdout.write(key);
  process.stdout.write(script.createCachedData());
}
