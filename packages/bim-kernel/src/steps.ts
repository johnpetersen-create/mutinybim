/** Long work written as a generator that yields where other work may come in between. Its answer is the same however it is run. */
export type Steps<T> = Generator<void, T>;

/** Run the steps to the end in one piece. */
export function finishSteps<T>(steps: Steps<T>): T {
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
  }
}

/** Things done between two yields: a millisecond or two of a surface's points. */
const BLOCK = 1024;

/** `each` of `count` things, yielding after every block of them. */
export function* inBlocks(count: number, each: (i: number) => void, block = BLOCK): Steps<void> {
  for (let from = 0; from < count; from += block) {
    const end = Math.min(count, from + block);
    for (let i = from; i < end; i++) each(i);
    yield;
  }
}
