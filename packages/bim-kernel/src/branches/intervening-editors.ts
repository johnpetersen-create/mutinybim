// SPDX-License-Identifier: Apache-2.0

/**
 * Checks whether any other actor committed revisions on a line between two
 * revision boundaries `(afterRevision, throughRevision]` (#2353).
 *
 * Pure and fail-closed:
 * - Every integer revision in `(afterRevision, throughRevision]` must be
 *   present in `commits`. Missing revisions return `history_incomplete` so
 *   truncated or pruned history is never mistaken for a clean interval.
 * - If `boundaryActorId` is supplied (the actor who saved the lower boundary
 *   version), it must match `expectedActorId`.
 * - Any commit in the interval whose `actorId` differs from `expectedActorId`
 *   returns `intervening_edits` with the sorted revision numbers and distinct
 *   intervening actor count.
 */

export interface InterveningEditorCommit {
  readonly revision: number;
  readonly actorId: string;
}

export interface InterveningEditorsSpec {
  /** Exclusive lower bound (earlier saved version revision or fork base revision). */
  readonly afterRevision: number;
  /** Inclusive upper bound (target saved version revision). */
  readonly throughRevision: number;
  /** Verified actor id expected for every edit in the interval (e.g. target version saver). */
  readonly expectedActorId: string;
  /** Optional verified actor id for the lower boundary version when both ends are saved versions. */
  readonly boundaryActorId?: string;
}

export type InterveningEditorsRefusalReason =
  | "invalid_range"
  | "missing_actor"
  | "boundary_actor_mismatch"
  | "history_incomplete"
  | "intervening_edits";

export type InterveningEditorsResult =
  | {
      readonly status: "clean";
      readonly checkedRevisions: number;
      readonly interveningRevisions: readonly number[];
      readonly interveningActorCount: number;
    }
  | {
      readonly status: "refused";
      readonly reason: InterveningEditorsRefusalReason;
      readonly message: string;
      readonly checkedRevisions: number;
      readonly missingRevisionCount?: number;
      readonly interveningRevisions: readonly number[];
      readonly interveningActorCount: number;
    };

/**
 * Maps a server-bound agent actor id (`agent:<ownerId>:<runId>`) to its
 * verified owner id (`<ownerId>`). Plain user ids and unbound ids (such as
 * `"agent:local"` with only two segments) stay as-is.
 */
function principalOwnerOf(actorId: string): string {
  const trimmed = actorId.trim();
  if (!trimmed.startsWith("agent:")) return trimmed;
  const rest = trimmed.slice("agent:".length);
  const sep = rest.indexOf(":");
  if (sep <= 0 || sep === rest.length - 1) return trimmed;
  return rest.slice(0, sep);
}

export function checkInterveningEditors(
  commits: readonly InterveningEditorCommit[],
  spec: InterveningEditorsSpec,
): InterveningEditorsResult {
  const { afterRevision, throughRevision } = spec;
  const expectedActorId = typeof spec.expectedActorId === "string" ? spec.expectedActorId.trim() : "";
  if (!expectedActorId) {
    return {
      status: "refused",
      reason: "missing_actor",
      message: "The saved version does not record which actor saved it, so intervening edits cannot be ruled out.",
      checkedRevisions: 0,
      interveningRevisions: [],
      interveningActorCount: 0,
    };
  }
  const expectedOwner = principalOwnerOf(expectedActorId);
  if (!Number.isSafeInteger(afterRevision) || afterRevision < 0 || !Number.isSafeInteger(throughRevision) || throughRevision < afterRevision) {
    return {
      status: "refused",
      reason: "invalid_range",
      message: `Revision interval (${String(afterRevision)}, ${String(throughRevision)}] is invalid.`,
      checkedRevisions: 0,
      interveningRevisions: [],
      interveningActorCount: 0,
    };
  }
  const boundaryActorId = spec.boundaryActorId === undefined ? undefined : spec.boundaryActorId.trim();
  if (boundaryActorId !== undefined && principalOwnerOf(boundaryActorId) !== expectedOwner) {
    return {
      status: "refused",
      reason: "boundary_actor_mismatch",
      message: "Another actor saved one of the two referenced versions on this line.",
      checkedRevisions: 0,
      interveningRevisions: [],
      interveningActorCount: 1,
    };
  }

  const expectedCount = throughRevision - afterRevision;
  if (expectedCount === 0) {
    return {
      status: "clean",
      checkedRevisions: 0,
      interveningRevisions: [],
      interveningActorCount: 0,
    };
  }

  const byRevision = new Map<number, string>();
  for (const entry of commits) {
    if (!Number.isSafeInteger(entry.revision)) continue;
    if (entry.revision <= afterRevision || entry.revision > throughRevision) continue;
    const actor = typeof entry.actorId === "string" ? entry.actorId.trim() : "";
    if (!actor) continue;
    const owner = principalOwnerOf(actor);
    // Conflicting duplicate entries for the same revision fail closed by keeping the non-matching owner.
    const existing = byRevision.get(entry.revision);
    if (existing === undefined || (existing === expectedOwner && owner !== expectedOwner)) {
      byRevision.set(entry.revision, owner);
    }
  }

  const interveningRevisions: number[] = [];
  const otherActors = new Set<string>();
  let missingRevisionCount = 0;

  for (let rev = afterRevision + 1; rev <= throughRevision; rev += 1) {
    const owner = byRevision.get(rev);
    if (owner === undefined) {
      missingRevisionCount += 1;
      continue;
    }
    if (owner !== expectedOwner) {
      interveningRevisions.push(rev);
      otherActors.add(owner);
    }
  }

  if (interveningRevisions.length > 0) {
    const revList = interveningRevisions.slice(0, 6).map((r) => `r${r}`).join(", ");
    const suffix = interveningRevisions.length > 6 ? ` (+${interveningRevisions.length - 6} more)` : "";
    return {
      status: "refused",
      reason: "intervening_edits",
      message: `Another editor made ${interveningRevisions.length} intervening edit${interveningRevisions.length === 1 ? "" : "s"} (${revList}${suffix}) between revision ${afterRevision} and revision ${throughRevision}.`,
      checkedRevisions: expectedCount - missingRevisionCount,
      interveningRevisions,
      interveningActorCount: otherActors.size,
    };
  }

  if (missingRevisionCount > 0) {
    return {
      status: "refused",
      reason: "history_incomplete",
      message: `History between revision ${afterRevision} and revision ${throughRevision} is incomplete (${missingRevisionCount} of ${expectedCount} revision${expectedCount === 1 ? "" : "s"} unavailable), so intervening edits cannot be ruled out.`,
      checkedRevisions: expectedCount - missingRevisionCount,
      missingRevisionCount,
      interveningRevisions: [],
      interveningActorCount: 0,
    };
  }

  return {
    status: "clean",
    checkedRevisions: expectedCount,
    interveningRevisions: [],
    interveningActorCount: 0,
  };
}
