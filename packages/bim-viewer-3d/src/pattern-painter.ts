// SPDX-License-Identifier: Apache-2.0
import { paintPattern, type PaintedPattern, type PatternJob } from "./pattern-synthesis";

/**
 * Where finishes' patterns are painted. A building uses dozens and each takes
 * a good part of a second on a slow computer, so an app that serves
 * `pattern-worker.ts` has them painted there, one after another, and a surface
 * shows its plain colour until then. Without one, or if it fails, the page
 * paints each as it is asked for.
 */

type Paint = (painted: PaintedPattern) => void;
interface Asked { readonly job: PatternJob; readonly then: Paint }

let create: (() => Worker) | null = null;
let worker: Worker | null = null;
/** Asked for and not painted yet, by number, oldest first. */
const asked = new Map<number, Asked>();
let last = 0;
let idle: (() => void)[] = [];
/** A worker that has answered nothing at this many looks in a row has hung. However long the page itself is busy, that is one look, and it reads the answers that came before the next. */
const LOOKS = 4, LOOK_MS = 5000;
let looks = 0;
let watch: ReturnType<typeof setInterval> | undefined;

const BYTES = 4;
/** The worker's answer to one job, or null if it isn't that. */
function answerOf(data: unknown): { readonly id: number; readonly then: Paint; readonly painted: PaintedPattern } | null {
  if (typeof data !== "object" || data === null || !("id" in data) || typeof data.id !== "number" || !("painted" in data)) return null;
  const owed = asked.get(data.id);
  const painted = data.painted;
  if (!owed || typeof painted !== "object" || painted === null) return null;
  const whole = (["albedo", "normal", "roughness", "ao"] as const).every((name) => {
    const image: unknown = Reflect.get(painted, name);
    return image instanceof Uint8ClampedArray && image.length === owed.job.size * owed.job.size * BYTES;
  });
  return whole ? { id: data.id, then: owed.then, painted: painted as PaintedPattern } : null;
}

function stop(): void {
  worker?.terminate();
  worker = null;
  clearInterval(watch);
  const told = idle;
  idle = [];
  for (const then of told) then();
}

/** The worker can't be used: paint what it still owes here, and everything after it. */
function giveUp(why: unknown): void {
  console.error("[bim-viewer-3d] patterns are painted on the page: their worker failed", why);
  create = null;
  const left = [...asked.values()];
  asked.clear();
  for (const { job, then } of left) then(paintPattern(job));
  stop();
}

/** Have patterns painted by the worker `make` starts; null paints them on the page. */
export function paintPatternsWith(make: (() => Worker) | null): void {
  create = make;
}

/** Paint a pattern and hand it to `then`: at once without a worker, later with one. */
export function requestPattern(job: PatternJob, then: Paint): void {
  if (!create) return then(paintPattern(job));
  const id = ++last;
  asked.set(id, { job, then });
  try {
    if (!worker) {
      const made = worker = create();
      looks = 0;
      watch = setInterval(() => { if (++looks >= LOOKS) giveUp("it stopped answering"); }, LOOK_MS);
      made.onmessage = ({ data }: MessageEvent<unknown>) => {
        const answer = answerOf(data);
        if (!answer) return giveUp("an answer nobody asked for");
        looks = 0;
        asked.delete(answer.id);
        answer.then(answer.painted);
        if (asked.size === 0) stop();
      };
      made.onerror = (event) => { event.preventDefault(); giveUp(event.message); };
      made.onmessageerror = () => giveUp("an answer that can't be read");
    }
    worker.postMessage({ id, job });
  } catch (error) {
    giveUp(error);
  }
}

/** Settles when every pattern asked for so far is painted: a still picture waits for it. */
export function patternsPainted(): Promise<void> {
  return asked.size === 0 ? Promise.resolve() : new Promise((resolve) => idle.push(resolve));
}
