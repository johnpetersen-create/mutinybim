/**
 * What a branch and its target still differ by after some of its parts landed.
 *
 * "Merge approved parts" can land one part and leave the branch open. From
 * then on the two sides last agreed on the landed records at that landing,
 * not at the branch's base revision. Compared with the old base, the branch
 * changing a landed record again reads as a conflict with its own landing,
 * and deleting a record that landed new reads as no change at all.
 *
 * So each record gets its own base: the newest version both sides held right
 * after a landing from this branch, else the one at the branch's base
 * revision. The landings are read from the target's history (the
 * `merge_branch_part` changesets naming the branch) and the versions are
 * compared by content, so older histories need no migration and a record
 * whose part still waits is never taken for landed. A landing undone on the
 * target moves no base: the two sides are back to what they shared before it,
 * and the branch's work waits to merge again. Merges into Main and rebases
 * share this.
 */
import type { Changeset } from "../changeset";
import { connectionChangesSinceFork, netConnectionChanges } from "../lineages/acts";
import { undoneRevisions } from "../part-commands";
import type { BimElement, Connection, ElementId, ModelSettings } from "../types";
import { agreedRecord, agreedSettings, changedSettingsKeys, landedAgreement, sameMergeContent } from "./merge";
import type { ConnectionChanges, ElementAt, MergeBase } from "./merge-types";
import type { ReceivedThrough } from "./received-through";

export interface SinceLandingsInput {
  /** The branch as the landings name it. */
  readonly branchModelId: string;
  readonly baseRevision: number;
  /** Records and settings at the branch's base revision. */
  readonly base: ElementAt;
  readonly baseSettings: ModelSettings;
  /** Each side's changesets since the base. */
  readonly targetChanges: readonly Changeset[];
  readonly branchChanges: readonly Changeset[];
  /** What each side made and cut since the base. */
  readonly connections: { readonly branch: ConnectionChanges; readonly main: ConnectionChanges };
  /** What the target got of the branch's work through other branches. It counts for what no landing of the branch's own touched. */
  readonly received?: ReceivedThrough;
}

export interface SinceLandings {
  /** Records where the two sides last agreed, including any uncertain older landings. */
  readonly base: MergeBase;
  readonly settings: ModelSettings;
  /** What each side made and cut since they last agreed. */
  readonly connections: { readonly branch: ConnectionChanges; readonly main: ConnectionChanges };
  /**
   * The target revision a record last landed as, undone since or not: an approval given before that landing never counts
   * again. For one that came through another branch, the branch revision that arrived.
   */
  readonly landedAt: (id: ElementId) => number | undefined;
  /** Records that came through another branch as the branch still has them. The target holding one otherwise is its own choice. */
  readonly settled: ReadonlySet<ElementId>;
  readonly settingsLandedAt?: number;
}

/** This branch's landings on the target, oldest first. */
function landingsOf(input: SinceLandingsInput): Changeset[] {
  return input.targetChanges
    .filter((cs) => cs.command.type === "merge_branch_part" && cs.command.branchModelId === input.branchModelId)
    .sort((a, b) => a.revision - b.revision);
}

/** The branch revision a landing was computed from. */
interface Source {
  readonly revision: number;
  /**
   * False for landings saved before they recorded it. `revision` is then the
   * branch's newest at the time the landing was saved, but the landing was
   * computed a moment earlier and the branch can have moved on in between. So
   * what it changed on Main tells which of the versions up to then it came from.
   */
  readonly recorded: boolean;
}

function sourceOfLanding(landing: Changeset, branchChanges: readonly Changeset[], baseRevision: number): Source {
  if (landing.command.type === "merge_branch_part" && landing.command.sourceRevision !== undefined) return { revision: landing.command.sourceRevision, recorded: true };
  const at = Date.parse(landing.committedAt);
  return { revision: branchChanges.reduce((newest, cs) => (Date.parse(cs.committedAt) <= at ? Math.max(newest, cs.revision) : newest), baseRevision), recorded: false };
}

/** Either side's records for the ids the landings touched: at a revision, and every version up to it. */
function recordHistory(input: SinceLandingsInput, landings: readonly Changeset[], changes: readonly Changeset[]): { readonly changed: ReadonlySet<ElementId>; readonly at: (id: ElementId, revision: number) => BimElement | null; readonly createdAt: (id: ElementId) => number | undefined; readonly upTo: (id: ElementId, revision: number, from: number) => readonly (BimElement | null)[] } {
  const landed = new Set<ElementId>(landings.flatMap((cs) => [...cs.elements.map((el) => el.id), ...(cs.removedIds ?? [])]));
  const versions = new Map<ElementId, { readonly revision: number; readonly record: BimElement | null }[]>();
  const add = (id: ElementId, revision: number, record: BimElement | null) => {
    if (!landed.has(id)) return;
    const list = versions.get(id);
    if (list) list.push({ revision, record });
    else versions.set(id, [{ revision, record }]);
  };
  for (const cs of changes) {
    for (const id of cs.removedIds ?? []) add(id, cs.revision, null);
    for (const el of cs.elements) add(el.id, cs.revision, el);
  }
  return {
    changed: new Set(versions.keys()),
    at: (id, revision) => {
      const hit = versions.get(id)?.findLast((v) => v.revision <= revision);
      return hit ? hit.record : input.base(id);
    },
    createdAt: (id) => input.base(id) ? undefined : versions.get(id)?.find(v => v.record !== null)?.revision,
    upTo: (id, revision, from) => {
      const entries = versions.get(id) ?? [];
      const first = entries.findLast(v => v.revision <= from);
      return [first ? first.record : input.base(id), ...entries.filter(v => v.revision > from && v.revision <= revision).map(v => v.record)];
    },
  };
}

/** Connections the two sides held (or had both cut) right after a landing, as changes since the base. */
function sharedConnections(input: SinceLandingsInput, landings: readonly Changeset[], sourceOf: (cs: Changeset) => Source): ConnectionChanges | null {
  if (!landings.some((cs) => cs.addedConnections?.length || cs.removedConnections?.length)) return null;
  // Whether the base held a connection: what the target holds now, with its changes since the base taken back.
  const onTarget = new Map<string, boolean>();
  for (const cs of [...input.targetChanges].sort((a, b) => a.revision - b.revision)) {
    for (const c of cs.removedConnections ?? []) onTarget.set(c.id, false);
    for (const c of cs.addedConnections ?? []) onTarget.set(c.id, true);
  }
  const made = new Set<string>(input.connections.main.added.map((c) => c.id));
  const cut = new Set<string>(input.connections.main.removed.map((c) => c.id));
  const atBase = (id: string) => (made.has(id) ? false : cut.has(id) || onTarget.get(id) === true);

  const added = new Map<string, Connection>();
  const removed = new Map<string, Connection>();
  for (const cs of landings) {
    if (!cs.addedConnections?.length && !cs.removedConnections?.length) continue;
    const { revision, recorded } = sourceOf(cs);
    const source = netConnectionChanges(input.branchChanges, input.baseRevision, revision);
    const branchMade = new Set<string>(source.added.map((c) => c.id));
    const branchCut = new Set<string>(source.removed.map((c) => c.id));
    const earlier = recorded ? [] : input.branchChanges.filter((c) => c.revision <= revision);
    const everMade = new Set<string>(earlier.flatMap((c) => (c.addedConnections ?? []).map((made) => made.id)));
    const everCut = new Set<string>(earlier.flatMap((c) => (c.removedConnections ?? []).map((cut) => cut.id)));
    const after = new Map<string, { readonly c: Connection; readonly held: boolean }>();
    for (const c of cs.removedConnections ?? []) after.set(c.id, { c, held: false });
    for (const c of cs.addedConnections ?? []) after.set(c.id, { c, held: true });
    for (const [id, { c, held }] of after) {
      const before = atBase(id);
      if (held !== (branchMade.has(id) || (before && !branchCut.has(id))) && !(held ? everMade : everCut).has(id)) continue;
      added.delete(id);
      removed.delete(id);
      if (held && !before) added.set(id, c);
      else if (!held && before) removed.set(id, c);
    }
  }
  return added.size + removed.size > 0 ? { added: [...added.values()], removed: [...removed.values()] } : null;
}

/** The branch's settings a landing came from, out of those it held up to then: preferring the latest of those matching the most changed keys. */
function landedSettings(before: ModelSettings, main: ModelSettings, versions: readonly [ModelSettings, ...ModelSettings[]], recorded: boolean): ModelSettings {
  const [first, ...later] = versions;
  if (recorded) return later.at(-1) ?? first;
  const landed = changedSettingsKeys(before, main);
  const differing = (version: ModelSettings) => changedSettingsKeys(version, main).filter((key) => landed.includes(key)).length;
  return later.reduce((source, version) => (differing(version) <= differing(source) ? version : source), first);
}

/** Moves the comparison's base to where the branch's own landings, and what came through other branches, left it. The input comes back unchanged when neither did since the base. */
export function sinceLandings(input: SinceLandingsInput): SinceLandings {
  const landings = landingsOf(input);
  const own = sinceOwnLandings(input, landings);
  const { received } = input;
  if (!received || received.records.size + received.connectionRevisions.size === 0) return own;
  const touched = new Set<ElementId>(landings.flatMap((cs) => [...cs.elements.map((el) => el.id), ...(cs.removedIds ?? [])]));
  const joined = new Set<string>(landings.flatMap((cs) => [...(cs.addedConnections ?? []), ...(cs.removedConnections ?? [])].map((c) => c.id)));
  const came = (id: ElementId) => received.records.has(id) && !touched.has(id);
  const shared: ConnectionChanges = { added: received.connections.added.filter((c) => !joined.has(c.id)), removed: received.connections.removed.filter((c) => !joined.has(c.id)) };
  return {
    ...own,
    base: Object.assign((id: ElementId) => came(id) ? received.records.get(id) ?? null : own.base(id), { uncertainLandings: own.base.uncertainLandings }),
    connections: { branch: connectionChangesSinceFork(own.connections.branch, shared), main: connectionChangesSinceFork(own.connections.main, shared) },
    landedAt: (id) => came(id) ? received.revisions.get(id) : own.landedAt(id),
    settled: new Set([...received.settled].filter(came)),
  };
}

function sinceOwnLandings(input: SinceLandingsInput, landings: readonly Changeset[]): SinceLandings {
  if (landings.length === 0) return { base: input.base, settings: input.baseSettings, connections: input.connections, landedAt: () => undefined, settled: new Set() };
  const branchChanges = [...input.branchChanges].sort((a, b) => a.revision - b.revision);
  const sources = new Map(landings.map((cs) => [cs, sourceOfLanding(cs, branchChanges, input.baseRevision)]));
  const sourceOf = (cs: Changeset): Source => sources.get(cs) ?? { revision: input.baseRevision, recorded: true };
  const branch = recordHistory(input, landings, branchChanges);
  // Histories predating undo may omit the before image. Reconstruct it
  // from the target once, and only if a landing actually needs it.
  let target: ReturnType<typeof recordHistory> | undefined;
  const beforeOf = (cs: Changeset, id: ElementId) => {
    if (cs.before !== undefined && Object.hasOwn(cs.before, id)) return cs.before[id];
    target ??= recordHistory(input, landings, [...input.targetChanges].sort((a, b) => a.revision - b.revision));
    return target.at(id, cs.revision - 1);
  };

  const settingsUpTo = (revision: number): [ModelSettings, ...ModelSettings[]] => [input.baseSettings, ...branchChanges.flatMap((cs) => (cs.revision <= revision && cs.settings !== undefined ? [cs.settings] : []))];

  const undone = undoneRevisions(input.targetChanges);
  const uncertainLandings = new Set<ElementId>();
  const agreed = new Map<ElementId, BimElement | null>();
  const landedAt = new Map<ElementId, number>();
  let settings = input.baseSettings;
  let settingsLandedAt: number | undefined;
  for (const cs of landings) {
    const after = new Map<ElementId, BimElement | null>((cs.removedIds ?? []).map((id) => [id, null]));
    for (const el of cs.elements) after.set(el.id, el);
    // A snapshot cannot predate another record that this same landing created.
    // Otherwise an older, accidentally identical value can hide a recomputation.
    let earliest = input.baseRevision;
    if (!sourceOf(cs).recorded) {
      for (const el of cs.elements) {
        if (beforeOf(cs, el.id) !== null) continue;
        const created = branch.createdAt(el.id);
        if (created !== undefined && created <= sourceOf(cs).revision) earliest = Math.max(earliest, created);
      }
    }
    for (const [id, onTarget] of after) {
      if (!branch.changed.has(id)) continue;
      const prior = agreed.has(id) ? agreed.get(id) ?? null : input.base(id);
      const before = beforeOf(cs, id);
      const { revision, recorded } = sourceOf(cs);
      const now = recorded
        ? agreedRecord(prior, onTarget, branch.at(id, revision), before === null)
        : landedAgreement(branch.upTo(id, revision, earliest), prior, before, onTarget);
      if (now === undefined) {
        landedAt.set(id, cs.revision);
        if (!undone.has(cs.revision)) uncertainLandings.add(id);
        continue;
      }
      const settled = uncertainLandings.has(id) && sameMergeContent(now, onTarget);
      if (!settled && sameMergeContent(prior, now)) continue;
      landedAt.set(id, cs.revision);
      if (!undone.has(cs.revision)) {
        if (settled) uncertainLandings.delete(id);
        agreed.set(id, now);
      }
    }
    if (cs.settings === undefined) continue;
    const onTarget = cs.settings;
    const { revision, recorded } = sourceOf(cs);
    const now = agreedSettings(settings, onTarget, landedSettings(cs.beforeSettings ?? settings, onTarget, settingsUpTo(revision), recorded));
    if (changedSettingsKeys(settings, now).length === 0) continue;
    settingsLandedAt = cs.revision;
    if (!undone.has(cs.revision)) settings = now;
  }
  const shared = sharedConnections(input, landings.filter((cs) => !undone.has(cs.revision)), sourceOf);
  return {
    base: Object.assign((id: ElementId) => agreed.has(id) ? agreed.get(id) ?? null : input.base(id), { uncertainLandings }),
    settings,
    connections: shared
      ? { branch: connectionChangesSinceFork(input.connections.branch, shared), main: connectionChangesSinceFork(input.connections.main, shared) }
      : input.connections,
    landedAt: (id) => landedAt.get(id),
    settled: new Set(),
    ...(settingsLandedAt === undefined ? {} : { settingsLandedAt }),
  };
}
