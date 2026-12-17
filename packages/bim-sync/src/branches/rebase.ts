import {
  asBranchState,
  asElementId,
  branchAcceptsEdits,
  branchClosedMessage,
  elementsOfKind,
  ForkHistoryError,
  MODEL_SETTINGS_MERGE_ID,
  planCommit,
  orphanedMarkups,
  markupOwnerWarning,
  resolveThreeWayMerge,
  settingsAt,
  stateAt,
  threeWayMerge,
  threeWayMergeSettings,
  withUpgradePolicy,
  type Actor,
  type BimElement,
  type BranchRef,
  type Changeset,
  type ElementId,
  type MergeConflict,
  type MergeResolution,
  type ModelSettings,
  type ModelState,
  type UpgradePolicy,
} from "@permitzip/bim-kernel";
import { netConnectionChanges } from "@permitzip/bim-kernel/lineages";
import { peerHas, serverProtocol } from "../protocol-version";
import type { HistoryReader } from "./history";
import { BranchRefusal } from "./registry";

const defaultServerUpgradePolicy: UpgradePolicy = (feature) => peerHas(serverProtocol(), feature);

/**
 * Host-independent branch rebase engine: pulls the parent's (Main's) latest
 * revision into an open branch using the kernel's field-level three-way merge.
 *
 * - If Main has not advanced past `branch.baseRevision`, returns `up_to_date`.
 * - If Main and the branch modified conflicting fields (or deleted/edited the
 *   same element or connected the same port differently), returns `conflict`
 *   with structured `MergeConflict[]` and mutates nothing.
 * - If disjoint or cleanly auto-merged, returns the rebased `ModelState` and
 *   optional single rebased `Changeset` (null for fast-forward) ready for the
 *   backing store (`InMemoryBranchHost` or `PostgresCommitStore`) to persist
 *   atomically while advancing `baseRevision` to `mainHead`.
 */

export interface ComputeBranchRebaseInput {
  readonly branch: BranchRef;
  /** Consistent head state of the parent (Main) to rebase onto. */
  readonly mainHeadModel: ModelState;
  /** Optional consistent head state of the branch itself (avoids an extra store round-trip). */
  readonly branchHeadModel?: ModelState;
  readonly mainHistory: HistoryReader;
  readonly branchHistory: HistoryReader;
  readonly actor: Actor;
  /** Optional explicit per-element or per-field conflict resolutions (`ours` = Main, `theirs` = branch). */
  readonly resolutions?: readonly MergeResolution[];
  /** Peer-read policy for gated schema features (defaults to this server's advertised protocol). */
  readonly upgradePolicy?: UpgradePolicy;
  readonly now?: () => string;
  /** #1339: what the line rebased onto is called in messages ("Main", or a parent branch's name in quotes). Default "Main". */
  readonly ontoName?: string;
}

export type ComputedBranchRebase =
  | {
      readonly status: "up_to_date";
      readonly previousBaseRevision: number;
      readonly baseRevision: number;
      readonly branchHead: number;
      readonly mainHead: number;
      readonly autoMergedIds: readonly ElementId[];
      readonly conflicts: readonly MergeConflict[];
      readonly message: string;
    }
  | {
      readonly status: "conflict";
      readonly previousBaseRevision: number;
      readonly baseRevision: number;
      readonly branchHead: number;
      readonly mainHead: number;
      readonly autoMergedIds: readonly ElementId[];
      readonly conflicts: readonly MergeConflict[];
      readonly message: string;
    }
  | {
      readonly status: "rebased";
      readonly previousBaseRevision: number;
      readonly baseRevision: number;
      readonly branchHead: number;
      readonly mainHead: number;
      readonly model: ModelState;
      readonly ownChangeset: Changeset | null;
      readonly autoMergedIds: readonly ElementId[];
      readonly conflicts: readonly MergeConflict[];
      readonly message: string;
    };

function touchedIds(changesets: readonly Changeset[]): ElementId[] {
  const ids = new Set<ElementId>();
  for (const cs of changesets) {
    for (const el of cs.elements) ids.add(el.id);
    for (const id of cs.removedIds ?? []) ids.add(id);
  }
  return [...ids];
}

export async function computeBranchRebase(input: ComputeBranchRebaseInput): Promise<ComputedBranchRebase> {
  const { branch, mainHeadModel, branchHeadModel, mainHistory, branchHistory, actor, now } = input;
  const onto = input.ontoName ?? "Main";
  if (!branchAcceptsEdits(branch.state)) {
    throw new BranchRefusal(branchClosedMessage(branch.state));
  }

  const oldBase = branch.baseRevision;
  const mainHead = mainHeadModel.revision;
  const branchHead = branchHeadModel ? branchHeadModel.revision : await branchHistory.headRevision();

  if (mainHead <= oldBase) {
    return {
      status: "up_to_date",
      previousBaseRevision: oldBase,
      baseRevision: oldBase,
      branchHead,
      mainHead,
      autoMergedIds: [],
      conflicts: [],
      message: `Branch "${branch.name}" is already up to date with ${onto} (Rev ${mainHead}).`,
    };
  }

  const [mainChanges, branchChanges] = await Promise.all([
    mainHistory.changesBetween(oldBase, mainHead),
    branchHistory.changesBetween(oldBase, branchHead),
  ]);

  const onBranch = touchedIds(branchChanges);
  const onMain = new Set(touchedIds(mainChanges));
  const both = [...new Set<ElementId>([...onBranch, ...onMain])];

  // Derive the fork-base snapshot directly from `mainHeadModel` + `mainChanges` when complete
  // so it stays 100% atomic with `mainHeadModel` and avoids reloading the whole Main model again.
  let atBase: Record<string, BimElement | null>;
  if (both.length === 0) {
    atBase = {};
  } else {
    try {
      atBase = stateAt(mainHeadModel, oldBase, mainChanges, both);
    } catch (err) {
      if (!(err instanceof ForkHistoryError)) throw err;
      atBase = await mainHistory.elementsAt(oldBase, both);
    }
  }

  const atBranch: Record<string, BimElement | null> =
    onBranch.length === 0
      ? {}
      : branchHeadModel
        ? Object.fromEntries(onBranch.map((id) => [id, branchHeadModel.elements[id] ?? null]))
        : await branchHistory.elementsAt(branchHead, onBranch);

  const readBase = (id: ElementId): BimElement | null => atBase[id] ?? null;
  const readMain = (id: ElementId): BimElement | null => mainHeadModel.elements[id] ?? null;
  const readBranch = (id: ElementId): BimElement | null => atBranch[id] ?? null;

  const connChanges = {
    branch: netConnectionChanges(branchChanges, oldBase, branchHead),
    main: netConnectionChanges(mainChanges, oldBase, mainHead),
  };
  const mainDocElements = elementsOfKind(mainHeadModel.elements, "view", "viewport", "drawing_item");
  const merged =
    input.resolutions && input.resolutions.length > 0
      ? resolveThreeWayMerge(readBase, readMain, readBranch, onBranch, onMain, input.resolutions, connChanges, mainDocElements)
      : threeWayMerge(readBase, readMain, readBranch, onBranch, onMain, connChanges, mainDocElements);

  let baseSettings: ModelSettings;
  try {
    baseSettings = settingsAt(mainHeadModel, oldBase, mainChanges);
  } catch (err) {
    if (!(err instanceof ForkHistoryError)) throw err;
    if (mainHistory.settingsAt) {
      baseSettings = await mainHistory.settingsAt(oldBase);
    } else {
      const firstBranchSettings = branchChanges.find((cs) => cs.beforeSettings !== undefined)?.beforeSettings;
      baseSettings = firstBranchSettings ?? mainHeadModel.settings;
    }
  }
  const branchSettings: ModelSettings =
    branchHeadModel?.settings ??
    [...branchChanges].reverse().find((cs) => cs.settings !== undefined)?.settings ??
    baseSettings;
  const settingsMerged = threeWayMergeSettings(baseSettings, mainHeadModel.settings, branchSettings, input.resolutions);

  const autoMergedIds: ElementId[] = [
    ...(merged.autoMerged ?? []),
    ...(settingsMerged.autoMergedKeys.length > 0 ? [MODEL_SETTINGS_MERGE_ID] : []),
  ];
  const allConflicts: MergeConflict[] = [
    ...merged.conflicts,
    ...(settingsMerged.conflict ? [settingsMerged.conflict] : []),
  ];

  if (allConflicts.length > 0) {
    return {
      status: "conflict",
      previousBaseRevision: oldBase,
      baseRevision: oldBase,
      branchHead,
      mainHead,
      autoMergedIds,
      conflicts: allConflicts,
      message: `Cannot rebase "${branch.name}" onto ${onto} Rev ${mainHead}: ${allConflicts.length} conflict${allConflicts.length === 1 ? "" : "s"} found. Nothing was changed.`,
    };
  }

  const baseBranch = asBranchState(mainHeadModel, branch.modelId);
  const hasWrites =
    merged.writes.length > 0 ||
    merged.addConnections.length > 0 ||
    merged.removeConnections.length > 0 ||
    settingsMerged.nextSettings !== null;

  if (!hasWrites) {
    return {
      status: "rebased",
      previousBaseRevision: oldBase,
      baseRevision: mainHead,
      branchHead: mainHead,
      mainHead,
      model: baseBranch,
      ownChangeset: null,
      autoMergedIds,
      conflicts: [],
      message: `Rebased "${branch.name}" onto ${onto} Rev ${mainHead} (fast-forward from Rev ${oldBase}).`,
    };
  }

  const policy = input.upgradePolicy ?? defaultServerUpgradePolicy;
  const decision = withUpgradePolicy(policy, () =>
    planCommit(
      baseBranch,
      [],
      {
        idempotencyKey: `rebase-${branch.branchId}-${oldBase}-to-${mainHead}-${globalThis.crypto.randomUUID()}`.slice(0, 128),
        baseRevision: mainHead,
        actor,
        command: {
          type: "merge_branch_part",
          branchModelId: branch.modelId,
          discipline: "rebase",
          label: `Rebase "${branch.name}" onto ${onto} Rev ${mainHead}`.slice(0, 160),
        },
      },
      now,
      [],
      {
        mergeLanding: {
          writes: merged.writes,
          add: merged.addConnections,
          remove: merged.removeConnections,
          ...(settingsMerged.nextSettings ? { settings: settingsMerged.nextSettings } : {}),
        },
      },
    ),
  );

  if (!decision.ok) {
    const conflictEl = decision.error.elementIds[0] ?? asElementId("model");
    return {
      status: "conflict",
      previousBaseRevision: oldBase,
      baseRevision: oldBase,
      branchHead,
      mainHead,
      autoMergedIds,
      conflicts: [{ elementId: conflictEl, words: decision.error.message }],
      message: `Cannot rebase "${branch.name}" onto ${onto} Rev ${mainHead}: ${decision.error.message}`,
    };
  }

  const ownChangeset: Changeset = {
    ...decision.changeset,
    rebased: true,
  };
  const warning = markupOwnerWarning(orphanedMarkups(decision.model, "whole-model"));
  const autoPart = autoMergedIds.length > 0 ? `, ${autoMergedIds.length} auto-merged` : "";
  const settingsPart =
    settingsMerged.nextSettings !== null
      ? merged.writes.length > 0
        ? " + model settings"
        : "model settings"
      : "";
  const replayDesc =
    merged.writes.length > 0
      ? `${merged.writes.length} record${merged.writes.length === 1 ? "" : "s"}${settingsPart} replayed`
      : settingsPart
        ? `${settingsPart} replayed`
        : "0 records replayed";
  return {
    status: "rebased",
    previousBaseRevision: oldBase,
    baseRevision: mainHead,
    branchHead: decision.model.revision,
    mainHead,
    model: decision.model,
    ownChangeset,
    autoMergedIds,
    conflicts: [],
    message: `Rebased "${branch.name}" onto ${onto} Rev ${mainHead} (from Rev ${oldBase}; ${replayDesc}${autoPart}).${warning ? " " + warning : ""}`,
  };
}
