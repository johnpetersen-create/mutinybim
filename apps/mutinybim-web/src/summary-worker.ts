// SPDX-License-Identifier: Apache-2.0
/** Reads Main out of one saved model file at a time and answers with its summary only, so the server parses nothing. */
import { open } from "node:fs/promises";
import { parentPort } from "node:worker_threads";
import { fileStamp, summarize } from "./model-summary";
import { mainOf } from "./saved-part";

parentPort?.on("message", (file: string) => {
  void (async () => {
    const handle = await open(file, "r");
    try {
      const stamp = fileStamp(await handle.stat({ bigint: true }));
      return { stamp, summary: summarize(await mainOf(handle)) };
    } finally { await handle.close(); }
  })().then((found) => parentPort?.postMessage(found), (err: unknown) => parentPort?.postMessage({ failed: err instanceof Error ? err.name : "Error" }));
});
