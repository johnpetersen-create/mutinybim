import type { Actor, BranchRef } from "@permitzip/bim-kernel";
import type { Sequencer } from "../sequencer";
import { thisServerReads } from "../upgrade-policy";
import type { MainLander } from "./engine";

/**
 * Lands merged parts on Main through Main's own sequencer, as the person who
 * pressed Merge: one `merge_branch_part` revision per part, the records
 * supplied as the server's command context (never on the wire). Every part
 * of one apply shares a session id, so a part decided on the merge's Main
 * head doesn't read the parts before it as someone else's change; a change
 * anyone else made on Main since then to what a part writes refuses that part.
 */
export function sequencerLander(input: {
  readonly sequencer: Pick<Sequencer, "head" | "submit">;
  readonly actor: Actor;
  readonly branchModelId: string;
  /** The host distinguishes managers and the person landing this change is not one. */
  readonly managerRequired?: boolean;
  /** Asked in the target's commit queue, just before the write. A reason refuses it. */
  readonly recheck?: () => Promise<string | null>;
  /** For branch-to-branch landings only. */
  readonly sourceFork?: Pick<BranchRef, "baseRevision" | "parentBranchId">;
  /** Server-only initialization of a brand-new proposed reversal branch (#1488); never set on Main. */
  readonly reversalBranchInit?: true;
}): MainLander {
  const session = `merge-${globalThis.crypto.randomUUID()}`;
  const sourceFork = input.sourceFork;
  return {
    async land({ writes, add, remove, label, discipline, disciplines, settings, mainHead, sourceRevision, reversesRevision }) {
      const base = mainHead ?? (await input.sequencer.head()).revision;
      const outcome = await input.sequencer.submit(
        {
          idempotencyKey: `${session}-${globalThis.crypto.randomUUID()}`.slice(0, 128),
          baseRevision: base,
          actor: input.actor,
          clientSessionId: session,
          command: {
            type: "merge_branch_part",
            branchModelId: input.branchModelId,
            discipline: discipline ?? "unassigned",
            ...(disciplines && disciplines.length > 1 ? { disciplines: [...disciplines] } : {}),
            label: label.slice(0, 160),
            ...(sourceRevision !== undefined ? { sourceRevision } : {}),
            ...(sourceFork ? { sourceFork: {
              baseRevision: sourceFork.baseRevision,
              ...(sourceFork.parentBranchId ? { parentBranchId: sourceFork.parentBranchId } : {}),
            } } : {}),
            ...(reversesRevision !== undefined ? { reversesRevision } : {}),
          },
        },
        {
          writerReads: thisServerReads,
          ...(input.managerRequired ? { managerRequired: true } : {}),
          ...(input.reversalBranchInit ? { reversalBranchInit: true as const } : {}),
          mergeLanding: { writes, add, remove, ...(settings ? { settings } : {}) },
          ...(input.recheck ? { recheck: input.recheck } : {}),
        },
      );
      return outcome.status === "committed" ? { ok: true, revision: outcome.revision } : { ok: false, message: outcome.error.message };
    },
  };
}
