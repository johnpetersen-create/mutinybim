// SPDX-License-Identifier: Apache-2.0
import { Worker } from "node:worker_threads";
import { summaryOfFileSchema, type SummaryOfFile } from "./model-summary";

/** The worker retains Main and parses history one record at a time, about 6 bytes of heap for each byte of it. One too large for this is opened instead. */
const HEAP_MB = 256;
/** Loading the worker takes longer than most files, and a list asks for many. */
const IDLE_MS = 30_000;

/** Makes the summary of a saved model in a thread of its own, one file at a time. */
export class SummaryReader {
  private worker: Worker | null = null;
  private ending: NodeJS.Timeout | undefined;
  private line: Promise<unknown> = Promise.resolve();
  private asked = 0;

  constructor(private readonly idleMs = IDLE_MS) {}

  read(file: string): Promise<SummaryOfFile> {
    this.asked += 1;
    const turn = this.line.then(() => this.one(file)).finally(() => {
      this.asked -= 1;
      if (this.asked === 0) this.ending = setTimeout(() => void this.close(), this.idleMs).unref();
    });
    this.line = turn.catch(() => {});
    return turn;
  }

  private async one(file: string): Promise<SummaryOfFile> {
    clearTimeout(this.ending);
    const worker = this.worker ??= new Worker(new URL("./summary-worker.ts", import.meta.url), {
      execArgv: ["--import", "tsx"], resourceLimits: { maxOldGenerationSizeMb: HEAP_MB },
    });
    const answer = await new Promise<unknown>((resolve, reject) => {
      const done = (act: () => void) => {
        worker.off("message", onMessage).off("error", onError).off("exit", onExit);
        act();
      };
      const onMessage = (said: unknown) => done(() => resolve(said));
      const lost = (why: Error) => done(() => {
        if (this.worker === worker) this.worker = null;
        reject(why);
      });
      const onError = (err: Error) => lost(err);
      const onExit = () => lost(new Error("[mutinybim-web] the summary reader stopped early"));
      worker.on("message", onMessage).on("error", onError).on("exit", onExit);
      worker.postMessage(file);
    });
    const found = summaryOfFileSchema.safeParse(answer);
    if (!found.success) throw new Error("[mutinybim-web] the summary reader couldn't read this file");
    return found.data;
  }

  async close(): Promise<void> {
    clearTimeout(this.ending);
    const worker = this.worker;
    this.worker = null;
    await worker?.terminate();
  }
}
