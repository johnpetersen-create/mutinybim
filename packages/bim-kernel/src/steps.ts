/** Long work written as a generator that yields where other work may come in between. Its answer is the same however it is run. */
export type Steps<T> = Generator<void, T>;

/** Run the steps to the end in one piece. */
export function finishSteps<T>(steps: Steps<T>): T {
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
  }
}
