/**
 * How long work spread over frames may take in one, milliseconds, after a frame of this many seconds. A tenth of a
 * slow frame is as little noticed as this much of a quick one, and the work is done sooner.
 */
export function frameShare(seconds: number): number {
  return Math.min(12, Math.max(4, seconds * 100));
}

/** Says there is time left until `ms` after it is first asked: for work spread over frames, each doing a little. */
export function within(ms: number): () => boolean {
  let end = 0;
  return () => {
    const now = performance.now();
    end ||= now + ms;
    return now < end;
  };
}
