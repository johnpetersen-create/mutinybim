import {
  ForkHistoryError,
  addonsPinnedBy,
  changedSettingsKeys,
  MODEL_SETTINGS_DISCIPLINE,
  MODEL_SETTINGS_MERGE_ID,
  approvalEvaluator,
  coveringResponsibilities,
  disciplineLabel,
  elementsOfKind,
  isLiveElement,
  mergeDependencies,
  mergeElementName,
  mergeParts,
  mergeRecordDigest,
  partDeltaDigest,
  modelCoverageContext,
  settingsDeltaDigest,
  sheetMembership,
  sinceLandings,
  suggestedScopeFor,
  planLanding,
  recordsNotDeleted,
  threeWayMerge,
  threeWayMergeSettings,
  timedWork,
  topologyConnections,
  type ApprovalRule,
  type BimElement,
  type BranchRef,
  type Changeset,
  type Connection,
  type ElementId,
  type MergeApprovalRecord,
  type MergePart,
  type MergeWrite,
  type ModelSettings,
  type ModelState,
  type ProjectLead,
  type Responsibility,
  type UpgradePolicy,
} from "@permitzip/bim-kernel";
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import {
  netConnectionChanges,
} from "@permitzip/bim-kernel/lineages";
import { targetSinceFork, type HistoryReader, type MergeFork } from "../branches/history";
import { computeBranchMergeIntoDetails, type BranchLine } from "../branches/merge-into";
import type { CarryingBranch, ReceivedByTarget, ReceivedReader } from "../branches/received";
import { MERGE_WORDS, type LandedPart, type MergePreview, type PreviewPart, type WaitingPart } from "./messages";

/**
 * The merge engine (round 8 step 8b, lane M), host-neutral: it reads both
 * histories, runs the kernel's three-way merge over the changed sets only,
 * groups the branch's changes into parts by who must approve them, and at
 * apply time lands only the approved parts that hang on no waiting part.
 *
 * The host supplies who is responsible and who approved, read as the person
 * (`MergeApprovalSource`); the engine recomputes coverage from the model it
 * holds, so a forged or stale proposal row can't widen what lands.
 */

/** Explicit sibling branch destination (#1436): reuses #1339 branch-to-branch planning and never touches Main. */
export interface SiblingMergeSides {
  readonly source: BranchRef;
  readonly target: BranchRef;
  readonly ancestorRevision: number;
  readonly sourceLine: BranchLine;
  readonly targetLine: BranchLine;
  readonly upgradePolicy?: UpgradePolicy | undefined;
  readonly carrying?: (modelId: string) => Promise<CarryingBranch | null>;
}

export interface MergeSides {
  readonly branch: Pick<BranchRef, "branchId" | "modelId" | "name" | "baseRevision" | "baseModelId" | "state">;
  readonly mainHistory: HistoryReader;
  readonly branchHistory: HistoryReader;
  /** The branch head, for coverage (classes, systems) and its topology. */
  readonly branchHead: ModelState;
  /**
   * Set when the branch's parent already merged into the target (`mainHistory`
   * is then the target's line, not the parent's): the base is the branch's own
   * line at its base revision, and the target's changes are read since `targetPin`.
   */
  readonly fork?: MergeFork;
  /** Set when merging into an open sibling working branch from the same parent (#1436). */
  readonly sibling?: SiblingMergeSides;
  /** Reads what the target already has of the branch's work through other branches. Absent: only the branch's own landings count. */
  readonly received?: ReceivedReader;
}

export interface ApprovalSnapshot {
  readonly responsibilities: readonly Responsibility[];
  readonly approvals: readonly MergeApprovalRecord[];
  readonly leads: readonly ProjectLead[];
  readonly rules: Readonly<Record<string, ApprovalRule>>;
}

/** What the host knows about one proposal, read as the person. */
export interface ProposalSnapshot extends ApprovalSnapshot {
  /** Bound by the host to this reviewed proposal and authenticated person.
   * Never a merge message field. Absent for proposer-only hosts. */
  readonly authorizedMergerId?: string;
  readonly proposal: { readonly id: string; readonly baseModelId: string; readonly branchId: string; readonly status: string; readonly proposedBy: string };
}

/** The host side, read as the person (their own token), never with a service key. */
export interface MergeApprovalSource {
  responsibilitiesFor(input: { readonly userId: string; readonly token: string; readonly baseModelId: string }): Promise<ApprovalSnapshot | { readonly error: string }>;
  proposalFor(input: { readonly userId: string; readonly token: string; readonly proposalId: string }): Promise<ProposalSnapshot | { readonly error: string } | null>;
}

/** Lands one part (or an atomic landing group) on Main as one ordinary revision attributed to the person (the store's commit path). */
export interface MainLander {
  land(input: {
    /** Exact reviewed parts in this group, for a host saving the receipt with the revision. */
    readonly parts?: readonly Omit<LandedPart, "revision">[];
    readonly writes: readonly MergeWrite[];
    readonly add: readonly Connection[];
    readonly remove: readonly Connection[];
    readonly label: string;
    readonly discipline?: string;
    /** All disciplines participating when an atomic landing group merges multiple parts in one revision. */
    readonly disciplines?: readonly string[];
    /** Merged `ModelSettings` to apply on Main with this landing (when landing `model_settings`). */
    readonly settings?: ModelSettings;
    /** Main's head the merge was computed on: a later change on Main to what this part writes refuses it. */
    readonly mainHead?: number;
    /** Source head used to compute this landing, including partial merges. */
    readonly sourceRevision?: number;
    /** Historical Main merge revision being reversed when initializing a reversal branch (#1488). */
    readonly reversesRevision?: number;
  }): Promise<{ readonly ok: true; readonly revision: number } | { readonly ok: false; readonly message: string }>;
}

function lastTouched(changesets: readonly Changeset[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const cs of changesets) {
    for (const el of cs.elements) out.set(el.id, Math.max(out.get(el.id) ?? 0, cs.revision));
    for (const id of cs.removedIds ?? []) out.set(id, Math.max(out.get(id) ?? 0, cs.revision));
  }
  return out;
}

function touchedIds(changesets: readonly Changeset[]): ElementId[] {
  const ids = new Set<ElementId>();
  for (const cs of changesets) {
    for (const el of cs.elements) ids.add(el.id);
    for (const id of cs.removedIds ?? []) ids.add(id);
  }
  return [...ids];
}

function ruleReader(rules: Readonly<Record<string, ApprovalRule>>): (discipline: string) => ApprovalRule {
  return (d) => (rules[d] === "any_one" ? "any_one" : "each");
}

function fallbackSettings(
  mainChanges: readonly Changeset[],
  branchChanges: readonly Changeset[],
  branchHeadSettings: ModelSettings,
): { readonly baseSettings: ModelSettings; readonly mainSettings: ModelSettings } {
  const baseFromMain = mainChanges.find((cs) => cs.beforeSettings !== undefined)?.beforeSettings;
  const mainFromMain = [...mainChanges].reverse().find((cs) => cs.settings !== undefined)?.settings;
  const baseFromBranch = branchChanges.find((cs) => cs.beforeSettings !== undefined)?.beforeSettings;
  const baseSettings = baseFromMain ?? baseFromBranch ?? branchHeadSettings;
  const mainSettings = mainFromMain ?? baseSettings;
  return { baseSettings, mainSettings };
}

async function resolveSettings(
  sides: MergeSides,
  base: number,
  mainHead: number,
  mainChanges: readonly Changeset[],
  branchChanges: readonly Changeset[],
): Promise<{ readonly baseSettings: ModelSettings; readonly mainSettings: ModelSettings }> {
  if (sides.mainHistory.settingsAt) {
    try {
      const [baseSettings, mainSettings] = await Promise.all([
        sides.mainHistory.settingsAt(base),
        sides.mainHistory.settingsAt(mainHead),
      ]);
      return { baseSettings, mainSettings };
    } catch {
      return fallbackSettings(mainChanges, branchChanges, sides.branchHead.settings);
    }
  }
  return fallbackSettings(mainChanges, branchChanges, sides.branchHead.settings);
}

/** Settings at a fork across a merged parent: the branch line's at its base, the target's at its head. */
async function forkSettings(sides: MergeSides, base: number, mainHead: number): Promise<{ readonly baseSettings: ModelSettings; readonly mainSettings: ModelSettings }> {
  const baseAt = sides.branchHistory.settingsAt;
  const mainAt = sides.mainHistory.settingsAt;
  if (!baseAt || !mainAt) throw new ForkHistoryError("This model server can't read model settings at a past revision yet.");
  const [baseSettings, mainSettings] = await Promise.all([baseAt(base), mainAt(mainHead)]);
  return { baseSettings, mainSettings };
}

export interface ComputedMerge {
  readonly preview: MergePreview;
  /** Each part's digest now, from the held model. */
  readonly digestOf: (part: MergePart) => string;
  readonly parts: readonly MergePart[];
  readonly writes: ReadonlyMap<ElementId, MergeWrite>;
  /** Merged `ModelSettings` to write onto Main when the `model_settings` part lands, or null. */
  readonly settingsWrite: ModelSettings | null;
  readonly connections: { readonly add: readonly Connection[]; readonly remove: readonly Connection[] };
  readonly branchChanges: readonly Changeset[];
  readonly deps: ReadonlyMap<ElementId, readonly ElementId[]>;
  /** Main's record of a changed element, for naming one the branch removed. */
  readonly onMain: (id: ElementId) => BimElement | null;
  readonly conflicts: MergePreview["conflicts"];
}

/** The merge as it stands now: both histories read, merged, split into parts. */
export async function computeMerge(sides: MergeSides, snapshot: ApprovalSnapshot): Promise<ComputedMerge> {
  if (sides.sibling) return computeSiblingMerge(sides, sides.sibling, snapshot);
  const base = sides.branch.baseRevision;
  const [mainHead, branchHead] = await Promise.all([sides.mainHistory.headRevision(), sides.branchHistory.headRevision()]);
  const fork = sides.fork ? await targetSinceFork({ fork: sides.fork, base, line: sides.branchHistory, target: sides.mainHistory, targetHead: mainHead }) : null;
  const [mainChanges, branchChanges] = await Promise.all([fork ? fork.targetChanges : sides.mainHistory.changesBetween(base, mainHead), sides.branchHistory.changesBetween(base, branchHead)]);
  const onBranch = touchedIds(branchChanges);
  const onMain = fork ? fork.touched : new Set(touchedIds(mainChanges));
  const both = [...new Set<ElementId>([...onBranch, ...onMain])];
  // Across a merged parent the base is the branch's own line at its base revision, not the target's.
  const baseLine = fork ? sides.branchHistory : sides.mainHistory;
  const [atBase, atMain, atBranch, settings] = await Promise.all([
    baseLine.elementsAt(base, both),
    sides.mainHistory.elementsAt(mainHead, both),
    sides.branchHistory.elementsAt(branchHead, onBranch),
    fork ? forkSettings(sides, base, mainHead) : resolveSettings(sides, base, mainHead, mainChanges, branchChanges),
  ]);
  const pin = sides.fork?.targetPin ?? base;
  const through = await sides.received?.({
    source: { modelId: sides.branch.modelId, start: sides.branch, head: branchHead, from: base, base: (id) => atBase[id] ?? null, changes: branchChanges, now: (id) => atBranch[id] ?? null },
    target: { sharedRevision: pin, after: pin, changes: mainChanges, now: (id) => atMain[id] ?? null },
  });
  const digests = await recordDigests(Object.values(atBranch));
  return timedWork("compare a branch with its parent", both.length, () =>
    mergeOf(sides, snapshot, { digests, through, base, mainHead, branchHead, fork, mainChanges, branchChanges, onBranch, onMain, both, atBase, atMain, atBranch, ...settings }));
}

type Records = Record<string, BimElement | null>;

/** Lets other work in after this long. */
const PAUSE_AFTER_MS = 12;

/** Each record's digest, for this comparison alone. They are most of its work on a large branch, so they are worked out in turns. */
async function recordDigests(records: readonly (BimElement | null)[]): Promise<ReadonlyMap<BimElement, string>> {
  const digests = new Map<BimElement, string>();
  let since = performance.now();
  for (const record of records) {
    if (record === null) continue;
    digests.set(record, mergeRecordDigest(record));
    if (performance.now() - since < PAUSE_AFTER_MS) continue;
    await new Promise<void>((resume) => setTimeout(resume, 0));
    since = performance.now();
  }
  return digests;
}

/** The comparison itself, in one piece, from what both histories answered. */
function mergeOf(sides: MergeSides, snapshot: ApprovalSnapshot, held: {
  readonly base: number; readonly mainHead: number; readonly branchHead: number;
  readonly fork: Awaited<ReturnType<typeof targetSinceFork>> | null;
  readonly mainChanges: readonly Changeset[]; readonly branchChanges: readonly Changeset[];
  readonly onBranch: ElementId[]; readonly onMain: ReadonlySet<ElementId>; readonly both: readonly ElementId[];
  readonly atBase: Records; readonly atMain: Records; readonly atBranch: Records;
  readonly baseSettings: ModelSettings; readonly mainSettings: ModelSettings;
  readonly through: ReceivedByTarget | undefined;
  readonly digests: ReadonlyMap<BimElement, string>;
}): ComputedMerge {
  const { digests: recordDigest, through, base, mainHead, branchHead, fork, mainChanges, branchChanges, onBranch, onMain, both, atBase, atMain, atBranch, baseSettings, mainSettings } = held;
  const read = (rec: Records) => (id: ElementId) => rec[id] ?? null;
  // Unchanged ids have the same value in both heads. Use the held branch
  // kind index for those only, and Main's exact history for every touched id.
  const docs: BimElement[] = [];
  if (onBranch.some((id) => {
    const el = atBranch[id];
    return el?.kind === "view" || el?.kind === "viewport" || el?.kind === "drawing_item";
  })) {
    const changed = new Set(both);
    for (const el of elementsOfKind(sides.branchHead.elements, "view", "viewport", "drawing_item")) {
      if (!changed.has(el.id)) docs.push(el);
    }
    for (const id of both) {
      const el = atMain[id];
      if (el && (el.kind === "view" || el.kind === "viewport" || el.kind === "drawing_item")) docs.push(el);
    }
  }
  // A part of this branch that already landed, itself or through another branch, moved where the two sides last agreed.
  const since = sinceLandings({
    branchModelId: sides.branch.modelId, baseRevision: base, base: read(atBase), baseSettings, targetChanges: mainChanges, branchChanges,
    connections: { branch: netConnectionChanges(branchChanges, base, branchHead), main: fork ? fork.connections : netConnectionChanges(mainChanges, base, mainHead) },
    ...(through ? { received: through.received } : {}),
  });
  // The model's own add-ons say what its catalog records are named by.
  const merged = withModelStatePacks(sides.branchHead, () => threeWayMerge(since.base, read(atMain), read(atBranch), onBranch, onMain, since.connections, docs));
  const branchSettings = sides.branchHead.settings;
  const settingsMerged = threeWayMergeSettings(since.settings, mainSettings, branchSettings);
  const allConflicts = settingsMerged.conflict ? [...merged.conflicts, settingsMerged.conflict] : merged.conflicts;

  // Parts over what the branch brings (writes) and what it can't yet (conflicts): the branch's record, or the one it removed.
  const conflictIds = merged.conflicts.map((c) => c.elementId);
  const recordOf = (id: ElementId) => atBranch[id] ?? since.base(id) ?? atMain[id] ?? null;
  const subjects = [...merged.writes.map((w) => w.elementId), ...conflictIds].flatMap((id) => {
    const r = recordOf(id);
    return r ? [r] : [];
  });
  // A responsibility scoped to sheets covers what the branch's sheets show (built once from the sheets' view lists).
  const ctx = modelCoverageContext(sides.branchHead, { sheetsOf: sheetMembership(sides.branchHead) });
  const coverage = coveringResponsibilities(subjects, snapshot.responsibilities, ctx);
  const elementParts = mergeParts(coverage);
  const settingsPart: MergePart | null =
    settingsMerged.nextSettings !== null || settingsMerged.conflict !== null
      ? { discipline: MODEL_SETTINGS_DISCIPLINE, responsibilityIds: [], elementIds: [MODEL_SETTINGS_MERGE_ID] }
      : null;
  const parts: readonly MergePart[] = settingsPart ? [...elementParts, settingsPart] : elementParts;
  const subjectById = new Map(subjects.map((el) => [el.id, el]));
  const digestNow = (p: MergePart) => p.discipline === MODEL_SETTINGS_DISCIPLINE
    ? settingsDeltaDigest(base, branchSettings, since.settingsLandedAt)
    : partDeltaDigest(p, base, read(atBranch), since.landedAt, (record) => recordDigest.get(record) ?? mergeRecordDigest(record));
  const digests = new Map<MergePart, string>(parts.map((p) => [p, digestNow(p)]));
  const digestOf = (p: MergePart) => digests.get(p) ?? digestNow(p);
  const evaluator = approvalEvaluator(parts, { ...snapshot, ruleFor: ruleReader(snapshot.rules), changedSince: () => new Set(), digestOf });
  const touched = lastTouched(branchChanges);
  const settingsLastChanged = branchChanges.reduce(
    (max, cs) => (cs.settings !== undefined ? Math.max(max, cs.revision) : max),
    base,
  );
  const previewParts: PreviewPart[] = parts.map((p) => {
    const approvers = evaluator.approversOf(p).map((a) => a.label);
    const isSettings = p.discipline === MODEL_SETTINGS_DISCIPLINE;
    // No one covers it: "Take responsibility for this" starts from the part's own levels and systems (not applicable to model settings).
    const suggested =
      !isSettings && p.responsibilityIds.length === 0
        ? suggestedScopeFor(p.elementIds.flatMap((id) => subjectById.get(id) ?? []), ctx, sides.branchHead)
        : null;
    return {
      ...p,
      lastChangedRevision: isSettings ? settingsLastChanged : Math.max(base, ...p.elementIds.map((id) => touched.get(id) ?? base)),
      deltaDigest: digestOf(p),
      approvers,
      ...(suggested ? { suggestedScope: suggested.scope, suggestedScopeWords: suggested.words } : {}),
    };
  });
  // Deleted openings have no record at the branch head. Only the comparison
  // knows the old host. Reuse its pinned base, including across a merged parent.
  const removedOpeningHosts = new Set<string>();
  for (const part of elementParts) {
    for (const id of part.elementIds) {
      const before = since.base(id);
      if (before?.kind !== "opening" || isLiveElement(atBranch[id] ?? undefined)) continue;
      const host = sides.branchHead.elements[before.hostId];
      if (isLiveElement(host)) removedOpeningHosts.add(before.hostId);
    }
  }
  const records = new Map<ElementId, BimElement | null>(merged.writes.map((w) => [w.elementId, w.record]));
  const deps = withModelStatePacks(sides.branchHead, () => mergeDependencies(records, {
    connectionsOf: topologyConnections(sides.branchHead), targetOf: read(atMain),
    targetSettings: mainSettings,
    addonsInSettings: settingsMerged.nextSettings ? addonsPinnedBy(mainSettings, settingsMerged.nextSettings) : [],
    conflicted: new Map(conflictIds.map((id) => [id, atBranch[id] ?? null])),
  }));
  const notDeleted = recordsNotDeleted({ base: since.base, target: read(atMain), source: read(atBranch), changedOnSource: onBranch, settled: since.settled });
  const left = new Set(notDeleted.map((r) => r.elementId));
  return {
    preview: {
      branchId: sides.branch.branchId,
      branchName: sides.branch.name,
      baseRevision: base,
      branchHead,
      mainHead,
      parts: previewParts,
      ...(removedOpeningHosts.size ? { removedOpeningHostIds: [...removedOpeningHosts].sort() } : {}),
      conflicts: allConflicts,
      ...(notDeleted.length > 0 ? { notDeleted } : {}),
      ...(through?.cutShort ? { checkCutShort: true } : {}),
      // One listed as not deleted is not "already there": the two sides differ on it.
      alreadyOnMain: merged.alreadyOnMain.filter((id) => !left.has(id)).length + settingsMerged.alreadyOnMainKeys.length,
      ...(settingsMerged.changedKeys.length > 0
        ? {
            settingsChange: {
              changedKeys: settingsMerged.changedKeys,
              ...(settingsMerged.autoMergedKeys.length > 0 ? { autoMergedKeys: settingsMerged.autoMergedKeys } : {}),
            },
          }
        : {}),
    },
    digestOf,
    parts,
    writes: new Map(merged.writes.map((w) => [w.elementId, w])),
    settingsWrite: settingsMerged.nextSettings,
    connections: { add: merged.addConnections, remove: merged.removeConnections },
    branchChanges,
    deps,
    onMain: read(atMain),
    conflicts: allConflicts,
  };
}

/** Sibling pull request planning (#1436): delegates three-way merge planning to #1339 (`computeBranchMergeIntoDetails`) and projects the result into review parts and digests. */
async function computeSiblingMerge(sides: MergeSides, sibling: SiblingMergeSides, snapshot: ApprovalSnapshot): Promise<ComputedMerge> {
  const details = await computeBranchMergeIntoDetails({
    source: sibling.source,
    target: sibling.target,
    ancestorRevision: sibling.ancestorRevision,
    sourceLine: sibling.sourceLine,
    targetLine: sibling.targetLine,
    upgradePolicy: sibling.upgradePolicy,
    ...(sibling.carrying ? { carrying: sibling.carrying } : {}),
  });
  const { base, sourceHead, targetHead, plan, cutShort, sourceModel, targetModel, sourceChanges, onSource, baseOf, baseSettings } = details;
  const sourceOf = (id: ElementId) => sourceModel.elements[id] ?? null;
  const targetOf = (id: ElementId) => targetModel.elements[id] ?? null;
  const conflictIds = plan.conflicts.filter((c) => c.elementId !== MODEL_SETTINGS_MERGE_ID).map((c) => c.elementId);
  const settingsConflict = plan.conflicts.find((c) => c.elementId === MODEL_SETTINGS_MERGE_ID) ?? null;
  const recordOf = (id: ElementId) => sourceOf(id) ?? baseOf(id) ?? targetOf(id);
  const subjectIds = [...new Set<ElementId>([...plan.writes.map((w) => w.elementId), ...conflictIds])];
  const subjects = subjectIds.flatMap((id) => {
    const r = recordOf(id);
    return r ? [r] : [];
  });
  const digests = await recordDigests(subjectIds.map((id) => sourceOf(id)));
  return timedWork("compare a branch with its sibling destination", onSource.length, () => {
    const ctx = modelCoverageContext(sourceModel, { sheetsOf: sheetMembership(sourceModel) });
    const coverage = coveringResponsibilities(subjects, snapshot.responsibilities, ctx);
    const elementParts = mergeParts(coverage);
    const settingsPart: MergePart | null =
      plan.settings !== null || settingsConflict !== null
        ? { discipline: MODEL_SETTINGS_DISCIPLINE, responsibilityIds: [], elementIds: [MODEL_SETTINGS_MERGE_ID] }
        : null;
    const parts: readonly MergePart[] = settingsPart ? [...elementParts, settingsPart] : elementParts;
    const subjectById = new Map(subjects.map((el) => [el.id, el]));
    const digestBase = base.sourceRevision;
    const digestNow = (p: MergePart) => p.discipline === MODEL_SETTINGS_DISCIPLINE
      ? settingsDeltaDigest(digestBase, sourceModel.settings)
      : partDeltaDigest(p, digestBase, sourceOf, undefined, (record) => digests.get(record) ?? mergeRecordDigest(record));
    const partDigests = new Map<MergePart, string>(parts.map((p) => [p, digestNow(p)]));
    const digestOf = (p: MergePart) => partDigests.get(p) ?? digestNow(p);
    const evaluator = approvalEvaluator(parts, { ...snapshot, ruleFor: ruleReader(snapshot.rules), changedSince: () => new Set(), digestOf });
    const touched = lastTouched(sourceChanges);
    const settingsLastChanged = sourceChanges.reduce(
      (max, cs) => (cs.settings !== undefined ? Math.max(max, cs.revision) : max),
      digestBase,
    );
    const previewParts: PreviewPart[] = parts.map((p) => {
      const approvers = evaluator.approversOf(p).map((a) => a.label);
      const isSettings = p.discipline === MODEL_SETTINGS_DISCIPLINE;
      const suggested =
        !isSettings && p.responsibilityIds.length === 0
          ? suggestedScopeFor(p.elementIds.flatMap((id) => subjectById.get(id) ?? []), ctx, sourceModel)
          : null;
      return {
        ...p,
        lastChangedRevision: isSettings ? settingsLastChanged : Math.max(digestBase, ...p.elementIds.map((id) => touched.get(id) ?? digestBase)),
        deltaDigest: digestOf(p),
        approvers,
        ...(suggested ? { suggestedScope: suggested.scope, suggestedScopeWords: suggested.words } : {}),
      };
    });
    const removedOpeningHosts = new Set<string>();
    for (const part of elementParts) {
      for (const id of part.elementIds) {
        const before = baseOf(id);
        if (before?.kind !== "opening" || isLiveElement(sourceOf(id) ?? undefined)) continue;
        const host = sourceModel.elements[before.hostId];
        if (isLiveElement(host)) removedOpeningHosts.add(before.hostId);
      }
    }
    const records = new Map<ElementId, BimElement | null>(plan.writes.map((w) => [w.elementId, w.record]));
    const deps = withModelStatePacks(sourceModel, () => mergeDependencies(records, {
      connectionsOf: topologyConnections(sourceModel),
      targetOf,
      targetSettings: targetModel.settings,
      addonsInSettings: plan.settings ? addonsPinnedBy(targetModel.settings, plan.settings) : [],
      conflicted: new Map(conflictIds.map((id) => [id, sourceOf(id)])),
    }));
    const changedSettings = plan.settings !== null || settingsConflict !== null
      ? changedSettingsKeys(baseSettings, plan.settings ?? sourceModel.settings)
      : [];
    const carried = new Set<ElementId>([
      ...plan.writes.map((w) => w.elementId),
      ...conflictIds,
      ...plan.notDeleted.map((r) => r.elementId),
    ]);
    return {
      preview: {
        targetId: sibling.target.branchId,
        branchId: sides.branch.branchId,
        branchName: sides.branch.name,
        baseRevision: sides.branch.baseRevision,
        branchHead: sourceHead,
        mainHead: targetHead,
        parts: previewParts,
        ...(removedOpeningHosts.size ? { removedOpeningHostIds: [...removedOpeningHosts].sort() } : {}),
        conflicts: plan.conflicts,
        ...(plan.notDeleted.length > 0 ? { notDeleted: plan.notDeleted } : {}),
        ...(cutShort ? { checkCutShort: true } : {}),
        alreadyOnMain: onSource.filter((id) => !carried.has(id)).length,
        ...(changedSettings.length > 0 ? { settingsChange: { changedKeys: changedSettings } } : {}),
      },
      digestOf,
      parts,
      writes: new Map(plan.writes.map((w) => [w.elementId, w])),
      settingsWrite: plan.settings,
      connections: { add: plan.addConnections, remove: plan.removeConnections },
      branchChanges: sourceChanges,
      deps,
      onMain: targetOf,
      conflicts: plan.conflicts,
    };
  });
}

export async function previewMerge(sides: MergeSides, source: MergeApprovalSource, who: { readonly userId: string; readonly token: string }): Promise<{ readonly ok: true; readonly preview: MergePreview } | { readonly ok: false; readonly message: string }> {
  const snapshot = await source.responsibilitiesFor({ ...who, baseModelId: sides.branch.baseModelId });
  if ("error" in snapshot) return { ok: false, message: snapshot.error };
  const computed = await computeMerge(sides, snapshot);
  return { ok: true, preview: computed.preview };
}

export type ApplyOutcome =
  | { readonly ok: true; readonly landed: readonly LandedPart[]; readonly waiting: readonly WaitingPart[]; readonly allLanded: boolean }
  | { readonly ok: false; readonly message: string };

/**
 * Apply: recompute the merge and coverage from the model, read the
 * proposal's approvals as the person, land only what may land. Each atomic
 * landing group (a single part when acyclic, or a strongly-connected cycle of
 * mutually dependent parts) is one revision on Main; groups land in
 * dependency-first topological order. Never a change order, never a cost.
 */
export async function applyMerge(
  sides: MergeSides,
  source: MergeApprovalSource,
  lander: MainLander,
  who: { readonly userId: string; readonly token: string; readonly canEdit: boolean },
  proposalId: string,
): Promise<ApplyOutcome> {
  if (sides.branch.state === "merged" || sides.branch.state === "closed") return { ok: false, message: MERGE_WORDS.branchClosed };
  if (!who.canEdit) return { ok: false, message: MERGE_WORDS.noEdit };
  const snapshot = await source.proposalFor({ userId: who.userId, token: who.token, proposalId });
  if (snapshot === null) return { ok: false, message: MERGE_WORDS.wrongProposal };
  if ("error" in snapshot) return { ok: false, message: snapshot.error };
  if (snapshot.proposal.id !== proposalId || snapshot.proposal.branchId !== sides.branch.branchId ||
      snapshot.proposal.baseModelId !== sides.branch.baseModelId) return { ok: false, message: MERGE_WORDS.wrongProposal };
  if (snapshot.proposal.status !== "open" && snapshot.proposal.status !== "partly_merged") return { ok: false, message: MERGE_WORDS.proposalClosed };
  const delegated = snapshot.proposal.proposedBy !== who.userId;
  if (delegated && snapshot.authorizedMergerId !== who.userId) return { ok: false, message: MERGE_WORDS.notProposer };

  const computed = await computeMerge(sides, snapshot);
  // An approval counts only for the digest of the part as the model holds it now (product decision, answer 2).
  const evaluator = approvalEvaluator(computed.parts, { ...snapshot, ruleFor: ruleReader(snapshot.rules), changedSince: () => new Set(), digestOf: computed.digestOf });
  const labels = (d: string) => disciplineLabel(d);
  const name = (id: ElementId) => (id === MODEL_SETTINGS_MERGE_ID ? "Model settings" : mergeElementName(computed.writes.get(id)?.record ?? computed.onMain(id), id));
  const plan = planLanding(computed.parts, evaluator.gate, computed.deps, computed.conflicts, { label: labels, name });
  const waiting: WaitingPart[] = plan.verdicts.filter((v) => !v.lands).map((v) => ({ discipline: v.part.discipline, words: v.words ?? "Waiting" }));
  // Only the author can choose to land a subset of approved parts.
  if (delegated && waiting.length) return { ok: false, message: MERGE_WORDS.waitingForReview };
  if (plan.landingGroups.length === 0) return { ok: true, landed: [], waiting: waiting.length > 0 ? waiting : [{ discipline: "", words: MERGE_WORDS.nothingToLand }], allLanded: false };

  const landed: LandedPart[] = [];
  const failed = new Set<ElementId>();
  const landedAddedConnIds = new Set<string>();
  const landedRemovedConnIds = new Set<string>();
  const connectionEnds = (c: Connection) => [c.a.elementId, c.b.elementId];
  for (const group of plan.landingGroups) {
    const groupIds = new Set(group.elementIds);
    const hangsOnFailed = group.elementIds.find((id) => (computed.deps.get(id) ?? []).some((on) => !groupIds.has(on) && failed.has(on)));
    if (hangsOnFailed !== undefined) {
      group.elementIds.forEach((id) => failed.add(id));
      for (const part of group.parts) {
        waiting.push({ discipline: part.discipline, words: `${labels(part.discipline)} waits: what it depends on couldn't land just now. Try Merge approved parts again.` });
      }
      continue;
    }
    const writes = group.elementIds.flatMap((id) => {
      if (id === MODEL_SETTINGS_MERGE_ID) return [];
      const w = computed.writes.get(id);
      return w ? [w] : [];
    });
    const settingsToLand = groupIds.has(MODEL_SETTINGS_MERGE_ID) ? computed.settingsWrite : null;
    const add = computed.connections.add.filter((c) => !landedAddedConnIds.has(c.id) && connectionEnds(c).some((id) => groupIds.has(id)));
    const remove = computed.connections.remove.filter((c) => !landedRemovedConnIds.has(c.id) && connectionEnds(c).some((id) => groupIds.has(id)));
    const label = sides.sibling
      ? `Merge ${sides.branch.name} into ${sides.sibling.target.name}: ${group.disciplines.map(labels).join(" + ")}`
      : `Merge ${sides.branch.name}: ${group.disciplines.map(labels).join(" + ")}`;
    const groupParts = group.parts.map(part => ({
      discipline: part.discipline, elementIds: part.elementIds, deltaDigest: computed.digestOf(part),
    }));
    const result = await lander.land({
      parts: groupParts,
      writes,
      add,
      remove,
      label,
      discipline: group.disciplines[0],
      ...(group.disciplines.length > 1 ? { disciplines: group.disciplines } : {}),
      ...(settingsToLand ? { settings: settingsToLand } : {}),
      mainHead: computed.preview.mainHead,
      sourceRevision: computed.preview.branchHead,
    });
    if (!result.ok) {
      group.elementIds.forEach((id) => failed.add(id));
      for (const part of group.parts) {
        waiting.push({ discipline: part.discipline, words: result.message });
      }
      continue;
    }
    for (const c of add) landedAddedConnIds.add(c.id);
    for (const c of remove) landedRemovedConnIds.add(c.id);
    for (const part of groupParts) landed.push({ ...part, revision: result.revision });
  }
  return { ok: true, landed, waiting, allLanded: waiting.length === 0 && landed.length === computed.parts.length };
}
