const CHECK_MS = 250;

/**
 * How long to wait for another service, counting only time this process could
 * have read the answer.
 *
 * `AbortSignal.timeout` counts the clock. When one long piece of work holds the
 * event loop, the answer waits unread, and Node runs the expired timer before
 * it reads the socket: a reply that came in 10 ms was thrown away as late.
 * Here a held-up stretch counts as two checks at most, however long it was, so
 * an answer already waiting is always read first. A service that really is
 * silent still ends after `ms`.
 *
 * `run` gets the signal for the request and for reading its body. Nothing is
 * sent again: after a timeout, whether a write happened is not known.
 */
export async function withinLimit<T>(ms: number, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const over = new AbortController();
  let left = ms;
  let last = performance.now();
  const check = setInterval(() => {
    const now = performance.now();
    left -= Math.min(now - last, 2 * CHECK_MS);
    last = now;
    // The same error `AbortSignal.timeout` gives, so logs and callers read it as before.
    if (left <= 0) over.abort(new DOMException("The operation was aborted due to timeout", "TimeoutError"));
  }, CHECK_MS);
  check.unref();
  try {
    return await run(over.signal);
  } finally {
    clearInterval(check);
  }
}
