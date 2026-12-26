import type { Steps } from "./steps";

/** Work that ran without letting anything else in, once it ended. */
export interface WorkPiece {
  /** What it was, in words fixed in the code. Never a model, person or record. */
  readonly what: string;
  /** Its own time: the pieces timed inside it are left out. */
  readonly ms: number;
  /** Records it read, when that says how big it was. */
  readonly records?: number;
}

type Hear = (piece: WorkPiece) => void;

interface Listening {
  readonly hear: Hear;
  /** Time the pieces inside the one now running took. */
  inside: number;
}

let listening: Listening | null = null;

/**
 * A server hears of every timed piece until it calls the function this returns. A newer listener takes over from an
 * older one. Everywhere else timing is off and costs a null check.
 */
export function onTimedWork(hear: Hear): () => void {
  const mine: Listening = { hear, inside: 0 };
  listening = mine;
  return () => { if (listening === mine) listening = null; };
}

/** Runs `work`, telling a listening server what it was and how long it took. A piece the listener changed in isn't told. */
export function timedWork<T>(what: string, records: number | undefined, work: () => T): T {
  const mine = listening;
  if (!mine) return work();
  const outer = mine.inside;
  mine.inside = 0;
  const since = performance.now();
  try {
    return work();
  } finally {
    const took = performance.now() - since;
    if (listening === mine) mine.hear({ what, ms: took - mine.inside, ...(records === undefined ? {} : { records }) });
    mine.inside = outer + took;
  }
}

/** The steps, each timed as a piece of `what`. */
export function* timedSteps<T>(what: string, records: number | undefined, steps: Steps<T>): Steps<T> {
  try {
    for (;;) {
      const step = timedWork(what, records, () => steps.next());
      if (step.done) return step.value;
      yield;
    }
  } finally {
    steps.return(undefined as T);
  }
}
