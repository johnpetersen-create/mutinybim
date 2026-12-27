// SPDX-License-Identifier: Apache-2.0
import { ensureFirstPartyAddOns } from "@permitzip/bim-editor/contracts/building-model/installed-packs";
import type { ModelState } from "@permitzip/bim-kernel";
import { unfinishedProposalChecks, type MergeProposalChecks, type ProposalCheckRunner } from "@permitzip/bim-lint";
import { proposalChecksApart, RenderJobError, ShortOfMemoryError } from "@permitzip/bim-mcp";
import { MergeRefusal } from "./hosted-pull-access";

/** Reading a pull request saves nothing, so checks saved with it stay as they are until someone asks for them again. */
const again = (waitMs: number) => {
  const minutes = waitMs / 60_000;
  return `To check the branch again, wait ${minutes} ${minutes === 1 ? "minute" : "minutes"}. Then choose Recheck revisions, or Submit current revisions for review, on the pull request. With no pull request yet, run the proposal again.`;
};

/** An open pull request asks every few seconds. Checks that crashed or ran out of time or memory don't start again for the same branch head before this. */
export const CHECKS_RETRY_MS = 5 * 60_000;
/** Checks that gave way because the machine was short of memory can go through sooner. */
export const SHORT_RETRY_MS = 60_000;

/**
 * Who runs the proposal checks of the hosted app: a process apart, so the
 * server keeps answering. One sheet takes seconds to lay out in one piece,
 * and a branch can change every sheet of a building.
 *
 * Checks that can't finish answer "could not finish", never a pass, and say
 * nothing about the branch. `stop` ends the run under way when the server is
 * going down: whoever waits is refused in words, and nothing is recorded.
 */
export function hostedChecks(runApart: ProposalCheckRunner = proposalChecksApart, now: () => number = Date.now): { readonly run: ProposalCheckRunner; readonly stop: () => void } {
  // Both processes then resolve a model's own add-on switches from the same list.
  ensureFirstPartyAddOns();
  const stopping = new AbortController();
  const failed = new WeakMap<ModelState, { readonly until: number; readonly input: string; readonly checks: MergeProposalChecks }>();
  return {
    stop: () => stopping.abort(new MergeRefusal(503, "The server is restarting, so the branch's checks were stopped and nothing was saved. Try again in a minute.")),
    async run(model, input, signal) {
      stopping.signal.throwIfAborted();
      const asked = JSON.stringify(input);
      const before = failed.get(model);
      if (before?.input === asked && now() < before.until) return before.checks;
      try {
        return await runApart(model, input, signal ? AbortSignal.any([signal, stopping.signal]) : stopping.signal);
      } catch (err) {
        stopping.signal.throwIfAborted();
        signal?.throwIfAborted();
        const wait = err instanceof ShortOfMemoryError ? SHORT_RETRY_MS : CHECKS_RETRY_MS;
        // A RenderJobError's words are the server's own. Any other error can hold paths or parts of the model.
        const why = err instanceof RenderJobError ? err.message : "The process that runs them failed.";
        console.error("[mutinybim-web] the checks of a branch could not finish", { modelId: model.modelId, revision: model.revision, why });
        const checks = unfinishedProposalChecks(model, `${why} ${again(wait)}`);
        failed.set(model, { until: now() + wait, input: asked, checks });
        return checks;
      }
    },
  };
}
