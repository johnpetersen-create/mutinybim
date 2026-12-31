// SPDX-License-Identifier: Apache-2.0
import { checkInterveningEditors, type InterveningEditorsRefusalReason } from "@permitzip/bim-kernel";
import { z } from "zod";
import type { BranchRequest } from "../client";
import { UNDO_HISTORY_MAX_CHANGESETS } from "./limits";
import type { BranchServerMessage } from "./protocol";

/**
 * Intervening-editor guard for saved option review sheets (#2353 / #3485).
 *
 * Verifies through the branch's authorized session that:
 * 1. The run is on an option branch (not Main).
 * 2. The referenced version is a saved version on THIS branch and matches the branch's head.
 * 3. Between the lower boundary (either `previousVersion`, the immediately preceding
 *    saved version on this branch, or the branch's fork `baseRevision`) and the target
 *    saved version, every committed revision was authored by the same actor who saved
 *    the version(s), with complete contiguous history (fail-closed on truncation).
 */

export interface SavedVersionEditGuardSpec {
  /** Target saved version on this branch: version id, exact unique name, or revision number. */
  readonly version: string | number;
  /** Optional earlier saved version on this branch to bound the check; defaults to the immediately preceding saved version (or branch fork base). */
  readonly previousVersion?: string | number;
}

export type SavedVersionEditGuardRefusalReason =
  | "not_a_branch"
  | "unknown_version"
  | "ambiguous_version"
  | "other_model"
  | "not_saved"
  | "not_at_saved_head"
  | "backwards_versions"
  | "unavailable"
  | InterveningEditorsRefusalReason;

export type SavedVersionEditGuardResult =
  | {
      readonly status: "clean";
      readonly branchId: string;
      readonly branchName: string;
      readonly revision: number;
      readonly versionId: string;
      readonly versionName: string;
      readonly fromRevision: number;
      readonly previousVersionId?: string;
      readonly previousVersionName?: string;
      readonly checkedRevisions: number;
    }
  | {
      readonly status: "refused";
      readonly reason: SavedVersionEditGuardRefusalReason;
      readonly message: string;
      readonly branchId?: string;
      readonly branchName?: string;
      readonly revision?: number;
      readonly versionId?: string;
      readonly versionName?: string;
      readonly fromRevision?: number;
      readonly previousVersionId?: string;
      readonly previousVersionName?: string;
      readonly checkedRevisions?: number;
      readonly missingRevisionCount?: number;
      readonly interveningRevisions?: readonly number[];
      readonly interveningActorCount?: number;
    };

export interface SavedVersionEditGuardReader {
  request(msg: BranchRequest): Promise<BranchServerMessage>;
  model(): { readonly modelId: string };
  branch(): { readonly branchId: string; readonly name: string; readonly baseRevision: number } | null;
}

const versionsReplySchema = z.looseObject({
  type: z.literal("versions"),
  head: z.number().int().min(0),
  versions: z.array(z.looseObject({
    modelId: z.string().min(1).max(200),
    versionId: z.string().min(1).max(200),
    revision: z.number().int().min(0),
    name: z.string().max(200),
    savedBy: z.string().max(200),
  })),
});
type ListedVersion = z.infer<typeof versionsReplySchema>["versions"][number];

const undoHistoryReplySchema = z.looseObject({
  type: z.literal("undo_history_result"),
  changesets: z.array(z.looseObject({
    revision: z.number().int().min(0),
    actor: z.looseObject({ id: z.string().min(1).max(200) }),
  })),
});

type ResolvedVersion =
  | { readonly ok: true; readonly version: ListedVersion }
  | { readonly ok: false; readonly reason: SavedVersionEditGuardRefusalReason; readonly message: string };

function resolveSavedVersion(ref: string | number, versions: readonly ListedVersion[], modelId: string, head: number): ResolvedVersion {
  if (typeof ref === "number") {
    if (!Number.isSafeInteger(ref) || ref < 0) {
      return { ok: false, reason: "unknown_version", message: `${JSON.stringify(ref)} isn't a valid revision number.` };
    }
    if (ref > head) {
      return { ok: false, reason: "not_saved", message: `Revision ${ref} isn't saved on this branch yet (it is at revision ${head}).` };
    }
    const atRev = versions.filter((v) => v.modelId === modelId && v.revision === ref);
    const [first] = atRev;
    if (!first) {
      return { ok: false, reason: "not_saved", message: `Revision ${ref} has no saved version on this branch. Save the option and redraw.` };
    }
    if (atRev.length > 1) {
      const savers = new Set(atRev.map((v) => v.savedBy));
      if (savers.size > 1) {
        return { ok: false, reason: "ambiguous_version", message: `${atRev.length} saved versions exist at revision ${ref} by different actors. Name a specific version id.` };
      }
    }
    return { ok: true, version: first };
  }
  const trimmed = ref.trim();
  if (!trimmed) return { ok: false, reason: "unknown_version", message: "Name a saved version id or exact name on this branch." };
  const byId = versions.filter((v) => v.versionId === trimmed);
  const found = byId.length > 0 ? byId : versions.filter((v) => v.name === trimmed);
  const [version, ...others] = found;
  if (!version) {
    return { ok: false, reason: "unknown_version", message: `There is no saved version "${trimmed}" on this branch.` };
  }
  if (others.length > 0) {
    return { ok: false, reason: "ambiguous_version", message: `${found.length} saved versions are named "${trimmed}". Use the version id instead.` };
  }
  if (version.modelId !== modelId) {
    return { ok: false, reason: "other_model", message: `Saved version "${trimmed}" belongs to another model or branch.` };
  }
  if (version.revision > head) {
    return { ok: false, reason: "not_saved", message: `Saved version "${trimmed}" names revision ${version.revision}, ahead of this branch's head (${head}).` };
  }
  return { ok: true, version };
}

/**
 * Verify that no other actor edited this option branch between two saved
 * versions (or since the branch fork base for the first saved version).
 */
export async function readSavedVersionEditGuard(
  reader: SavedVersionEditGuardReader,
  spec: SavedVersionEditGuardSpec,
): Promise<SavedVersionEditGuardResult> {
  const branch = reader.branch();
  if (!branch) {
    return { status: "refused", reason: "not_a_branch", message: "This run reads Main, not an option branch." };
  }
  const baseMeta = { branchId: branch.branchId, branchName: branch.name };
  const { modelId } = reader.model();

  const reply = await reader.request({ type: "version_list" });
  const parsed = versionsReplySchema.safeParse(reply);
  if (!parsed.success) {
    const reason = reply.type === "request_refused" ? reply.reason : "The model server didn't return a valid list of saved versions.";
    return { status: "refused", reason: "unavailable", message: reason, ...baseMeta };
  }
  const { head, versions } = parsed.data;

  const targetRes = resolveSavedVersion(spec.version, versions, modelId, head);
  if (!targetRes.ok) {
    return { status: "refused", reason: targetRes.reason, message: targetRes.message, ...baseMeta };
  }
  const target = targetRes.version;
  const targetMeta = { ...baseMeta, revision: target.revision, versionId: target.versionId, versionName: target.name };

  if (target.revision !== head) {
    return {
      status: "refused",
      reason: "not_at_saved_head",
      message: `The branch is at revision ${head}, but "${target.name || target.versionId}" was saved at revision ${target.revision}. Save the option again and redraw.`,
      ...targetMeta,
    };
  }

  let fromRevision = branch.baseRevision;
  let previous: ListedVersion | undefined;

  if (spec.previousVersion !== undefined) {
    const prevRes = resolveSavedVersion(spec.previousVersion, versions, modelId, head);
    if (!prevRes.ok) {
      return { status: "refused", reason: prevRes.reason, message: prevRes.message, ...targetMeta };
    }
    previous = prevRes.version;
    if (previous.revision > target.revision) {
      return {
        status: "refused",
        reason: "backwards_versions",
        message: `Previous version "${previous.name || previous.versionId}" (r${previous.revision}) is newer than "${target.name || target.versionId}" (r${target.revision}).`,
        ...targetMeta,
      };
    }
    fromRevision = previous.revision;
  } else {
    const earlier = versions
      .filter((v) => v.modelId === modelId && v.revision < target.revision && v.revision >= branch.baseRevision)
      .sort((a, b) => b.revision - a.revision);
    const [latestEarlier] = earlier;
    if (latestEarlier) {
      const highestRev = latestEarlier.revision;
      const atHighest = earlier.filter((v) => v.revision === highestRev);
      const distinctSavers = new Set(atHighest.map((v) => v.savedBy));
      if (distinctSavers.size > 1) {
        return {
          status: "refused",
          reason: "boundary_actor_mismatch",
          message: `Multiple actors saved versions at the prior boundary revision ${highestRev}; name an explicit previousVersion id.`,
          ...targetMeta,
          fromRevision: highestRev,
        };
      }
      previous = atHighest[0] ?? latestEarlier;
      fromRevision = previous.revision;
    }
  }

  const boundaryMeta = {
    ...targetMeta,
    fromRevision,
    ...(previous ? { previousVersionId: previous.versionId, previousVersionName: previous.name } : {}),
  };

  if (fromRevision < branch.baseRevision) {
    return {
      status: "refused",
      reason: "history_incomplete",
      message: `Previous version revision ${fromRevision} precedes this branch's base revision (${branch.baseRevision}), so branch commit history cannot verify intervening edits.`,
      ...boundaryMeta,
    };
  }

  const span = target.revision - fromRevision;
  if (span > UNDO_HISTORY_MAX_CHANGESETS) {
    return {
      status: "refused",
      reason: "history_incomplete",
      message: `${span} revisions separate revision ${fromRevision} and revision ${target.revision}, exceeding the history check window (${UNDO_HISTORY_MAX_CHANGESETS}); intervening edits cannot be ruled out.`,
      ...boundaryMeta,
    };
  }

  let commits: { revision: number; actorId: string }[] = [];
  if (span > 0) {
    const histReply = await reader.request({ type: "undo_history", revision: fromRevision + 1 });
    const histParsed = undoHistoryReplySchema.safeParse(histReply);
    if (!histParsed.success) {
      const detail = histReply.type === "request_refused" ? histReply.reason : "The model server did not return branch commit history.";
      return { status: "refused", reason: "history_incomplete", message: detail, ...boundaryMeta };
    }
    commits = histParsed.data.changesets.map((cs) => ({ revision: cs.revision, actorId: cs.actor.id }));
  }

  // Re-verify the branch head did not advance during the history read.
  const recheck = await reader.request({ type: "version_list" });
  const recheckParsed = versionsReplySchema.safeParse(recheck);
  if (!recheckParsed.success || recheckParsed.data.head !== target.revision || !recheckParsed.data.versions.some((v) => v.versionId === target.versionId && v.modelId === modelId && v.revision === target.revision)) {
    return {
      status: "refused",
      reason: "not_at_saved_head",
      message: `The branch changed while checking saved version "${target.name || target.versionId}". Re-run the check.`,
      ...boundaryMeta,
    };
  }

  const checked = checkInterveningEditors(commits, {
    afterRevision: fromRevision,
    throughRevision: target.revision,
    expectedActorId: target.savedBy,
    ...(previous ? { boundaryActorId: previous.savedBy } : {}),
  });

  if (checked.status === "refused") {
    return {
      status: "refused",
      reason: checked.reason,
      message: checked.message,
      ...boundaryMeta,
      checkedRevisions: checked.checkedRevisions,
      ...(checked.missingRevisionCount !== undefined ? { missingRevisionCount: checked.missingRevisionCount } : {}),
      interveningRevisions: checked.interveningRevisions,
      interveningActorCount: checked.interveningActorCount,
    };
  }

  return {
    status: "clean",
    ...boundaryMeta,
    checkedRevisions: checked.checkedRevisions,
  };
}
