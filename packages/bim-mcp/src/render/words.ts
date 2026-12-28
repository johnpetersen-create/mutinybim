// SPDX-License-Identifier: Apache-2.0
/**
 * The words a render job refuses or stops in, kept apart from the job itself
 * so the render machine's client and server (`service.ts`) can say the same
 * thing without loading the kernel.
 */

/** A render refused before tracing, or stopped: the words say what happened and what to change. */
export class RenderJobError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RenderJobError";
  }
}

/** Work that gave way because the machine ran short of memory, whoever took it: the same work can go through in a minute. */
export class ShortOfMemoryError extends RenderJobError {}

/** A job stopped at its wall-clock limit (`timeoutMs`); `flythrough` adds fps to what to lower. */
export function ranPastWords(timeoutMs: number, flythrough: boolean): string {
  return `The render ran past ${Number((timeoutMs / 1000).toFixed(timeoutMs < 10000 ? 1 : 0))} s and was stopped. Nothing was saved. Lower samples, size or bounces${flythrough ? ", or fps" : ""}, and render again.`;
}
