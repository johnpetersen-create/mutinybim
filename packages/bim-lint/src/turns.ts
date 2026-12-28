// SPDX-License-Identifier: Apache-2.0
import { activePackSet, withDefaultModelStatePacks } from "@permitzip/bim-kernel/packs";
import { timedWork, type ModelState, type Steps } from "@permitzip/bim-kernel";

export { finishSteps as finish, type Steps } from "@permitzip/bim-kernel";

/** Lets other work in after this long. */
const PAUSE_AFTER_MS = 12;
/** Steps in one scope run together for this long before the caller hears of it. */
const BURST_MS = 4;

/** A script's sealed realm has no clock. Nothing waits on it there, so its steps run as one burst. */
const now = typeof performance === "undefined" ? () => 0 : () => performance.now();

/**
 * Run the steps for a host or page with other work to do. An aborted
 * `signal` stops them at the next step, and the promise rejects with its reason.
 */
export async function inTurns<T>(steps: Steps<T>, signal?: AbortSignal): Promise<T> {
  let since = -Infinity;
  try {
    for (;;) {
      signal?.throwIfAborted();
      const step = timedWork("other steps of a check", undefined, () => steps.next());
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

/** A queue: runs what it is given one at a time, in the order asked. Never wait for a second job from inside one. */
export function oneAtATime(): <T>(work: () => Promise<T>) => Promise<T> {
  let last: Promise<unknown> = Promise.resolve();
  return (work) => {
    const mine = last.then(work);
    last = mine.catch(() => undefined);
    return mine;
  };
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

/** The add-ons in force for a model. */
export const packsOf = (model: ModelState): unknown => withDefaultModelStatePacks(model, activePackSet);

/** The steps under the model's add-ons, unless a caller's own scope is already in force. */
export function inPacksOf<T>(model: ModelState, steps: Steps<T>): Steps<T> {
  return stepsWithin((run) => withDefaultModelStatePacks(model, run), steps);
}
