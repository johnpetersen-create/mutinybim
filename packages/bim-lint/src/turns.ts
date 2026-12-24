// SPDX-License-Identifier: Apache-2.0
import { withDefaultModelStatePacks } from "@permitzip/bim-kernel/packs";
import type { ModelState } from "@permitzip/bim-kernel";

/** Long work written as a generator that yields where other work may come in between. Its answer is the same however it is run. */
export type Steps<T> = Generator<void, T>;

/** Lets other work in after this long. */
const PAUSE_AFTER_MS = 12;
/** Steps in one scope run together for this long before the caller hears of it. */
const BURST_MS = 4;

/** A script's sealed realm has no clock. Nothing waits on it there, so its steps run as one burst. */
const now = typeof performance === "undefined" ? () => 0 : () => performance.now();

/** Run the steps to the end in one piece. */
export function finish<T>(steps: Steps<T>): T {
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
  }
}

/**
 * Run the steps for a host or page with other work to do. An aborted
 * `signal` stops them at the next step, and the promise rejects with its reason.
 */
export async function inTurns<T>(steps: Steps<T>, signal?: AbortSignal): Promise<T> {
  let since = -Infinity;
  try {
    for (;;) {
      signal?.throwIfAborted();
      const step = steps.next();
      if (step.done) return step.value;
      if (now() - since < PAUSE_AFTER_MS) continue;
      await new Promise<void>((resume) => setTimeout(resume, 0));
      since = now();
    }
  } finally {
    // Stopped early: the steps still close what they opened.
    steps.return(undefined as T);
  }
}

/** The steps, run in short bursts inside `scope`. Outside work in the pauses never sees that scope. */
export function* stepsWithin<T>(scope: <R>(run: () => R) => R, steps: Steps<T>): Steps<T> {
  const burst = (): IteratorResult<void, T> => {
    const until = now() + BURST_MS;
    for (;;) {
      const step = steps.next();
      if (step.done || now() >= until) return step;
    }
  };
  try {
    for (;;) {
      const step = scope(burst);
      if (step.done) return step.value;
      yield;
    }
  } finally {
    steps.return(undefined as T);
  }
}

/** The steps under the model's add-ons, unless a caller's own scope is already in force. */
export function inPacksOf<T>(model: ModelState, steps: Steps<T>): Steps<T> {
  return stepsWithin((run) => withDefaultModelStatePacks(model, run), steps);
}
