import {
  branchModelId, compareDesignOption, designOptionBriefProblem, designOptionSelectedIds, isBranchId, measureDesignOption,
  type DesignOptionBrief, type SavedVersion,
} from "@permitzip/bim-kernel";
import type { SyncClient } from "../client";

type Reader = Pick<SyncClient, "confirmedModel" | "request">;
type Pin = Pick<SavedVersion, "versionId" | "revision">;

export interface SavedDesignOptionsSpec {
  readonly baseModelId: string;
  readonly frozenBase: Pin;
  readonly brief: DesignOptionBrief;
  readonly options: readonly { readonly branchId: string; readonly saved: Pin; readonly title: string }[];
}

const versionOf = (versions: readonly SavedVersion[], head: number, modelId: string, pin: Pin): SavedVersion | null => {
  const [match, ...others] = versions.filter((version) => version.versionId === pin.versionId && version.revision === pin.revision &&
    version.modelId === modelId && Number.isSafeInteger(version.revision) && version.revision >= 0 && version.revision <= head);
  return match && others.length === 0 ? match : null;
};
const exact = (reader: Reader, modelId: string) => reader.confirmedModel()?.modelId === modelId;
const display = ({ versionId, revision, savedBy }: SavedVersion) => ({ versionId, revision, savedBy });
const stop = (reason: string) => ({ state: "not_reviewed" as const, reason });

/** Read authorized named branches, not client working copies. Does not grant access or apply edits. */
export async function readSavedDesignOptions(base: Reader, readers: ReadonlyMap<string, Reader>, spec: SavedDesignOptionsSpec) {
  const problem = designOptionBriefProblem(spec.brief);
  if (problem) return stop(problem);
  if (!spec.baseModelId.trim() || spec.baseModelId.includes("~") || spec.options.length < 2 || spec.options.length > 6 ||
      new Set(spec.options.map((o) => o.branchId)).size !== spec.options.length ||
      spec.options.some((o) => !isBranchId(o.branchId) || !o.title.trim() || o.title.length > 160)) {
    return stop("Choose two to six separate native branches and their named versions.");
  }
  if (!exact(base, spec.baseModelId)) return stop("Connect to the exact base model to review its saved options.");
  try {
    const [versions, branches] = await Promise.all([base.request({ type: "version_list" }), base.request({ type: "branch_list" })]);
    const baseline = versions.type === "versions" && versionOf(versions.versions, versions.head, spec.baseModelId, spec.frozenBase);
    if (!exact(base, spec.baseModelId) || !baseline || branches.type !== "branches") return stop("The exact registered base or its branches could not be read.");
    const ids = [...designOptionSelectedIds(spec.brief)];
    const reference = await base.request({ type: "state_at", revision: spec.frozenBase.revision, ids });
    if (!exact(base, spec.baseModelId) || reference.type !== "state_at_result" || reference.revision !== baseline.revision) {
      return stop("The model did not return the exact saved base history.");
    }
    const before = measureDesignOption(spec.brief, reference.elements);
    const options = await Promise.all(spec.options.map(async (option) => {
      const modelId = branchModelId(spec.baseModelId, option.branchId);
      const identity = { modelId, title: option.title, branchId: option.branchId };
      const unavailable = (reason: string) => ({ ...identity, ...stop(reason) });
      // A nested branch pins a revision of its parent, even when the number also exists on Main.
      const registered = branches.branches.filter((b) => b.modelId === modelId && b.branchId === option.branchId &&
        b.baseModelId === spec.baseModelId && b.parentBranchId === undefined && b.baseRevision === baseline.revision);
      if (registered.length !== 1) return unavailable("This option does not branch from the frozen baseline.");
      const reader = readers.get(modelId);
      if (!reader || !exact(reader, modelId)) return unavailable("Connect an authorized reader to the exact option branch.");
      try {
        const versionList = await reader.request({ type: "version_list" });
        const saved = versionList.type === "versions" && versionOf(versionList.versions, versionList.head, modelId, option.saved);
        if (!exact(reader, modelId) || !saved || saved.revision < baseline.revision) return unavailable("The exact named option version could not be read.");
        const snapshot = await reader.request({ type: "state_at", revision: saved.revision, ids });
        if (!exact(reader, modelId) || snapshot.type !== "state_at_result" || snapshot.revision !== saved.revision) {
          return unavailable("The branch did not return the exact saved option history.");
        }
        const after = measureDesignOption(spec.brief, snapshot.elements);
        return { ...identity, state: "reviewed" as const, saved: display(saved), outlineEvidence: after,
          comparison: compareDesignOption(spec.brief, before, after) };
      } catch {
        return unavailable("The branch history could not be read.");
      }
    }));
    if (!exact(base, spec.baseModelId)) return stop("The base connection changed during the review.");
    return { state: "review" as const, scope: "selected_native_plan_outlines" as const, base: display(baseline),
      briefDigest: before.status === "measured" ? before.briefDigest : null, outlineEvidence: before,
      title: spec.brief.title, sources: [...spec.brief.sources], options };
  } catch {
    return stop("The saved option registration or base history could not be read.");
  }
}
