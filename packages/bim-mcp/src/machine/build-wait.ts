// SPDX-License-Identifier: Apache-2.0

/**
 * Waiting out a release. The app and its script and render machines are
 * deployed one after the other, so for a while they run different builds. A
 * machine refuses work from another build before it reads any of it, and that
 * refusal stays. What a client may do is send the same job again until the
 * builds match, for a short time.
 *
 * One of these is shared by every job a client sends. The first refusal starts
 * the clock; once `waitMs` has passed, each later job is tried once and refused
 * at once, so a release that failed halfway never makes everyone wait. The
 * first job the machine takes ends it, with nothing to reset by hand.
 */
export interface BuildWait {
  /** Milliseconds left for retrying this job, bounded by both the job and the shared mismatch window. */
  refused(words: string, startedAt: number): number;
  /** The machine took a job, so the builds match. */
  matched(): void;
  /** The machine's words, how long this has gone on and what to do. */
  words(said: string, what: string): string;
}

/** The code a machine refuses another build with. */
export const BUILD_REFUSAL = "build";

export function buildWait(options: { readonly machine: string; readonly waitMs: number; readonly log: (line: string) => void; readonly now?: () => number }): BuildWait {
  const now = options.now ?? Date.now;
  let since: number | null = null;
  let gaveUp = false;
  const seconds = () => Math.round((now() - (since ?? now())) / 1000);
  return {
    refused(words, startedAt) {
      // Requests may alternate between several versions behind one address.
      // Only an accepted job confirms a compatible deployment.
      const at = now();
      if (since === null) {
        since = at;
        gaveUp = false;
        log(`builds differ, sending again for up to ${Math.round(options.waitMs / 1000)} s: ${words}`);
      }
      const shared = options.waitMs - (at - since);
      // A different job can succeed while this one keeps reaching old replicas.
      if (shared > 0) return Math.max(0, Math.min(shared, options.waitMs - (at - startedAt)));
      if (!gaveUp) log(`builds still differ after ${seconds()} s; refusing until they match: ${words}`);
      gaveUp = true;
      return 0;
    },
    matched() {
      if (since !== null) log(`builds match again after ${seconds()} s`);
      since = null;
      gaveUp = false;
    },
    words: (said, what) =>
      `${said} The two have run different builds for ${seconds()} s. During a release this ends by itself, and each new ${what} checks again: try again in a few minutes. If it goes on, ask the server's operator to finish the release.`,
  };
  function log(line: string): void {
    options.log(`${options.machine}: ${line}`);
  }
}
