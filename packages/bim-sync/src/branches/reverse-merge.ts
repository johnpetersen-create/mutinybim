import {
  ForkHistoryError,
  MERGE_REVERSAL_NOT_A_MERGE_REFUSAL,
  planMergeReversal,
  settingsAt,
  stateAt,
  type Actor,
  type BimElement,
  type BranchRef,
  type Changeset,
  type ElementId,
  type MergeReversalPlan,
  type ModelSettings,
  type ModelState,
} from "@permitzip/bim-kernel";
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import type { HistoryReader } from "./history";
import type { BranchLine } from "./merge-into";
import { BranchRefusal } from "./registry";

/**
 * Host-independent merge reversal computation (#1488, #787 §3).
 *
 * Reads only the targeted merge changeset `R` and later changesets `(R, H]`
 * on Main, reconstructs only the touched element states at `R - 1`, `R`, and
 * `H`, and delegates to the kernel's `planMergeReversal`. Never mutates Main.
 */

export interface BranchReverseMergeHost {
  /** Main's live line (head + history). */
  readonly mainLine: () => Promise<BranchLine>;
  /**
   * Creates a new open reversal branch forked from Main at `baseRevision` and
   * lands the reversal plan as a single revision on THAT NEW BRANCH ONLY.
   * Main stays untouched until the branch passes the normal reviewed merge flow.
   */
  readonly createReversalBranch: (input: {
    readonly name: string;
    readonly baseRevision: number;
    readonly settings?: ModelSettings;
    readonly actor: Actor;
    readonly managerRequired: boolean;
    readonly plan: MergeReversalPlan;
    readonly label: string;
    /** Rechecked before creating the branch and inside the branch commit queue. */
    readonly recheck: () => Promise<string | null>;
  }) => Promise<
    | { readonly ok: true; readonly branch: BranchRef; readonly branchHead: number }
    | { readonly ok: false; readonly message: string }
  >;
}

export interface ComputeMergeReversalInput {
  /** The merge revision `R` on Main to reverse. */
  readonly revision: number;
  /** Main's line (head + history). */
  readonly mainLine: BranchLine;
  /** Optional readable source branch ids (prevents leaking restricted branch names/ids). */
  readonly readableSources?: ReadonlySet<string>;
}

export interface ComputedMergeReversal {
  readonly mainHead: number;
  readonly mainSettings: ModelSettings;
  readonly plan: MergeReversalPlan;
}

function touchedIds(changesets: readonly Changeset[]): ElementId[] {
  const ids = new Set<ElementId>();
  for (const cs of changesets) {
    for (const el of cs.elements) ids.add(el.id);
    for (const id of cs.removedIds ?? []) ids.add(id);
  }
  return [...ids];
}

async function readAt(
  model: ModelState,
  history: HistoryReader,
  revision: number,
  after: readonly Changeset[],
  ids: readonly ElementId[],
): Promise<Record<string, BimElement | null>> {
  if (ids.length === 0) return {};
  try {
    return stateAt(model, revision, after, ids);
  } catch (err) {
    if (!(err instanceof ForkHistoryError)) throw err;
    return history.elementsAt(revision, ids);
  }
}

async function readSettingsAt(
  model: ModelState,
  history: HistoryReader,
  revision: number,
  after: readonly Changeset[],
): Promise<ModelSettings> {
  try {
    return settingsAt(model, revision, after);
  } catch (err) {
    if (!(err instanceof ForkHistoryError) || !history.settingsAt) throw err;
    return history.settingsAt(revision);
  }
}

/**
 * Computes the three-way merge reversal plan for merge revision `revision` on Main
 * against Main's live head. Throws `BranchRefusal` if the revision does not exist
 * in retained history or is not a `merge_branch_part` commit.
 */
export async function computeMergeReversal(input: ComputeMergeReversalInput): Promise<ComputedMergeReversal> {
  const { revision, mainLine, readableSources } = input;
  const mainModel = await mainLine.head();
  const mainHead = Number(mainModel.revision);
  if (!Number.isInteger(revision) || revision < 1) {
    throw new BranchRefusal("Choose a saved merge revision (Rev 1 or later) on Main to reverse.");
  }
  if (revision > mainHead) {
    throw new BranchRefusal(`Revision ${revision} isn't saved on Main yet (Main is at Rev ${mainHead}).`);
  }
  const fromPrev = await mainLine.history.changesBetween(revision - 1, mainHead);
  const mergeChangeset = fromPrev.find((cs) => Number(cs.revision) === revision);
  if (!mergeChangeset) {
    throw new BranchRefusal(`Revision ${revision} is older than the history Main keeps, so it can't be reversed automatically.`);
  }
  if (mergeChangeset.command.type !== "merge_branch_part") {
    throw new BranchRefusal(MERGE_REVERSAL_NOT_A_MERGE_REFUSAL);
  }
  const laterChangesets = fromPrev.filter((cs) => Number(cs.revision) > revision);
  const allIds = touchedIds([mergeChangeset, ...laterChangesets]);
  const [beforeRec, afterRec, beforeSettings, afterSettings] = await Promise.all([
    readAt(mainModel, mainLine.history, revision - 1, fromPrev, allIds),
    readAt(mainModel, mainLine.history, revision, laterChangesets, allIds),
    readSettingsAt(mainModel, mainLine.history, revision - 1, fromPrev),
    readSettingsAt(mainModel, mainLine.history, revision, laterChangesets),
  ]);
  const readMap = (rec: Record<string, BimElement | null>) => (id: ElementId) => rec[id] ?? null;
  const readHead = (id: ElementId) => mainModel.elements[id] ?? null;

  const plan = withModelStatePacks(mainModel, () =>
    planMergeReversal({
      mergeChangeset,
      laterChangesets,
      currentHeadRevision: mainHead,
      beforeMerge: readMap(beforeRec),
      afterMerge: readMap(afterRec),
      currentHead: readHead,
      currentModel: mainModel,
      settings: {
        beforeMerge: beforeSettings,
        afterMerge: afterSettings,
        currentHead: mainModel.settings,
      },
      ...(readableSources ? { readableSources } : {}),
    }),
  );

  return {
    mainHead,
    mainSettings: mainModel.settings,
    plan,
  };
}
