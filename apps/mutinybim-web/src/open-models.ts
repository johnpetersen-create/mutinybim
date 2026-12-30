// SPDX-License-Identifier: Apache-2.0
/** How many models this process holds open: when those nobody uses are let go, and when another has to wait. */
import { getHeapStatistics } from "node:v8";

const MiB = 1024 * 1024;
export const inMiB = (bytes: number): number => Math.round(bytes / MiB);

export interface OpenModelLimits {
  /** With no page or assistant on it and no request for it, a model is let go after this long. */
  readonly idleMs: number;
  /** How often that is looked at, and how full the heap is. */
  readonly checkMs: number;
  /** Above this share of the heap's limit, models nobody uses are let go without waiting for `idleMs`, but only after `graceMs`. */
  readonly heapShare: number;
  readonly graceMs: number;
  /** A large model that would fill the heap past this share waits until others are let go. Past it, `graceMs` no longer counts. */
  readonly fullShare: number;
  /** It is refused, with words to show, after this long. */
  readonly waitMs: number;
  readonly recheckMs: number;
  /** A full collection takes a processor for seconds on a full heap, so at most one is asked for in this time. */
  readonly collectEveryMs: number;
  /** Must not hold other work up: everyone on the server waits for it. */
  readonly collect: () => void;
  /** It gives memory back only at its end. Nothing is refused for this long after it was asked for. */
  readonly collectMs: number;
  readonly heap: () => { readonly used: number; readonly limit: number };
  /** Files from this size are read one after another, once there is room. Smaller ones take turns of their own and never wait for room. */
  readonly largeFileBytes: number;
  /** What an open model takes on the heap for each byte of its file. */
  readonly keptPerFileByte: number;
  /** The most reading one is taken to need: what is made of it, and the text of the pieces not collected yet. */
  readonly readPerFileByte: number;
  /** No file is taken to need more than this share of the heap's limit before it is read. How much one really takes shows as it is read. */
  readonly largestShare: number;
}

/** V8 looks at its own memory once 64 MiB more is held outside its heap. This is over that. */
const NUDGE_BYTES = 100 * MiB;
/**
 * Asks V8 for a full collection in its own steps, most of it beside other work. `gc()` stops everything instead, for
 * seconds on a full heap. V8 begins one when memory outside its heap has grown, so this takes some and leaves it at once.
 * Nothing is written to it, so the system never has to provide it.
 */
function collect(): void {
  new ArrayBuffer(NUDGE_BYTES);
}

export const OPEN_MODEL_LIMITS: OpenModelLimits = {
  idleMs: 5 * 60_000,
  checkMs: 10_000,
  heapShare: 0.6,
  graceMs: 90_000,
  fullShare: 0.9,
  waitMs: 20_000,
  recheckMs: 250,
  collectEveryMs: 10_000,
  collect,
  collectMs: 8_000,
  heap: () => {
    const { used_heap_size, heap_size_limit } = getHeapStatistics();
    return { used: used_heap_size, limit: heap_size_limit };
  },
  largeFileBytes: 8 * MiB,
  keptPerFileByte: 3,
  readPerFileByte: 6,
  largestShare: 0.5,
};

/** Shown as it is: the model is fine, and there is no room to open it now. */
export class ModelsBusy extends Error {
  constructor() {
    super("The server has as many large models open as it can hold. Nothing was changed. Try again in a minute.");
  }
}
