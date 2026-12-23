/**
 * Read one linked IFC file into what Propose changes lands on a branch (the
 * same `readIfcFile` the model server runs), in its own process so a large
 * file never blocks the dev server or shares its memory. The dev server sends
 * the file's path (inside its linked models folder) and the read options over
 * the IPC channel; nothing here takes a path from a person.
 *
 *   fork("linked-read.ts") ← { ifcPath, expectedSha256, read }  → { ok: true, source } | { ok: false, message }
 *
 * It ends when the dev server is gone (stopped or killed), so no reader is
 * left behind holding memory: a small watchdog thread checks every 200 ms,
 * because the read itself runs without yielding to events.
 */
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { Worker } from "node:worker_threads";
import type { IfcReadOptions } from "@permitzip/bim-ifc";

interface ReadRequest {
  readonly ifcPath: string;
  readonly expectedSha256: string;
  readonly read: Omit<IfcReadOptions, "isCancelled" | "onUnreadable">;
}

const UNREADABLE = "This file couldn't be read as an IFC model. Export it again as IFC, then link it again.";
const MISSING = "This linked model's file isn't kept on this computer any more. Upload it again, then propose changes.";

/** The dev server that started this reader; once it is gone, this process has another parent. */
const parent = process.ppid;
const parentGone = () => process.ppid !== parent || !process.connected;

class ParentGone extends Error {}

/** Resolves once the whole answer is written to the channel (a large one takes many writes), so letting go of the channel afterwards loses nothing. */
function answer(message: unknown): Promise<void> {
  return new Promise<void>((resolve) => {
    if (!process.send || !process.connected) return resolve();
    process.send(message, undefined, {}, (err) => {
      if (err) console.error("[linked-read] the answer couldn't be sent", err);
      resolve();
    });
  });
}

async function read(request: ReadRequest): Promise<void> {
  let bytes: Buffer;
  try {
    bytes = await readFile(request.ifcPath);
  } catch (err) {
    console.error("[linked-read] the file couldn't be opened", err);
    return answer({ ok: false, message: MISSING });
  }
  // Verify the very bytes we parse, even if the file in the local cache was replaced.
  if (createHash("sha256").update(bytes).digest("hex") !== request.expectedSha256) {
    return answer({ ok: false, message: "The stored file no longer matches this linked version. Restore the original local file before proposing changes." });
  }
  const text = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  if (!/^\s*ISO-10303-21;/.test(text.replace(/^\uFEFF/, ""))) return answer({ ok: false, message: UNREADABLE });
  // Install the watchdog before loading the IFC reader, which can take seconds on a cold start.
  const { readIfcFile } = await import("@permitzip/bim-ifc");
  if (parentGone()) throw new ParentGone();
  const source = readIfcFile(text, `sha384:${createHash("sha384").update(bytes).digest("hex")}`, request.read);
  if (parentGone()) throw new ParentGone();
  await answer({ ok: true, source });
}

// The watchdog runs on its own thread, so it fires even mid-read. Once the dev server is gone
// this process has another parent, and nobody is left to take its answer.
new Worker(`
  const { workerData } = require("node:worker_threads");
  setInterval(() => { if (process.ppid !== workerData) process.kill(process.pid, "SIGKILL"); }, 200);
`, { eval: true, workerData: parent }).unref();

// The dev server let go of the channel while this waited for its request or the file. (This
// process disconnects itself only after its answer is written, so that case loses nothing.)
process.once("disconnect", () => process.exit());

process.once("message", (request: ReadRequest) => {
  read(request)
    .catch((err: unknown) => {
      if (err instanceof ParentGone || parentGone()) {
        process.exitCode = 1;
        return;
      }
      // The file's own text never goes back to the page: only that it failed.
      console.error("[linked-read] reading the file failed", err);
      return answer({ ok: false, message: UNREADABLE });
    })
    .finally(() => {
      if (process.connected) process.disconnect();
    });
});
