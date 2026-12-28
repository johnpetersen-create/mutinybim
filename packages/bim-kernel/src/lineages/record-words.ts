import { mergeElementName } from "../branches/merge-refs";
import { boundedWords, naturalList } from "../words";
import type { ElementAt, MergeConflict } from "../branches/merge-types";
import { asElementId, type ElementId } from "../types";
import type { LineageSide } from "./compare";

/**
 * What a person reads about the records a copy changed: their names, and why
 * an accept back was refused, with what to pick or change next.
 */

const NAMED = 5;
const WORDS_MAX = 1000;

const isGone = (el: ReturnType<ElementAt>): boolean => el === null || ("deleted" in el && el.deleted === true);

/** Each record's name on the copy; one the copy deleted keeps the name it had, and says so. */
export function changedRecordNames(child: LineageSide, anchorRevision: number, ids: readonly string[]): Record<string, string> {
  const at: ElementAt = (id) => child.head.elements[id] ?? null;
  const all = ids.map(asElementId);
  // The name just before a hard removal can differ from the original name.
  // Names are optional: older history without a before-image still lists the id.
  const gone = new Set(all.filter((id) => !at(id)));
  const last = new Map<ElementId, { revision: number; name: string }>();
  if (gone.size) {
    for (const change of child.changes) {
      if (change.revision <= anchorRevision || change.revision > child.head.revision) continue;
      for (const id of change.removedIds ?? []) {
        if (!gone.has(id) || (last.get(id)?.revision ?? -1) >= change.revision) continue;
        last.set(id, { revision: change.revision, name: mergeElementName(change.before?.[id] ?? null, id) });
      }
    }
  }
  return Object.fromEntries(all.map((id) => {
    const now = at(id);
    const name = now ? mergeElementName(now, id) : last.get(id)?.name ?? id;
    return [id, isGone(now) ? `${name} (deleted)` : name];
  }));
}

/** Use the same label in the picking list and the instructions that point to it.
 * Check all choices, since only one of two equally named records may be involved. */
export function recordLabels<T extends string>(ids: Iterable<T>, read: (id: T) => string | undefined): ReadonlyMap<T, string> {
  const labels = new Map<T, string>();
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const id of ids) {
    const value = read(id);
    const name = typeof value === "string" && value.trim() ? value : id;
    if (seen.has(name)) duplicates.add(name);
    seen.add(name);
    labels.set(id, name);
  }
  if (duplicates.size) for (const [id, name] of labels) {
    if (duplicates.has(name)) labels.set(id, `${name} · ${id}`);
  }
  return labels;
}

export interface AcceptBackSides {
  readonly base: ElementAt;
  readonly target: ElementAt;
  readonly child: ElementAt;
  /** The records picked to go back, and every record the copy changed. */
  readonly chosen: ReadonlySet<string>;
  readonly changedOnChild: ReadonlySet<ElementId>;
  readonly releases?: ReadonlySet<ElementId>;
  /** The name of the copy they go back to. */
  readonly targetName: string;
}

function listed(names: readonly string[]): string {
  if (names.length > NAMED) return `${names.slice(0, NAMED).join(", ")} and ${names.length - NAMED} more`;
  return naturalList(names);
}

/** Why an accept back can't land, by name, and what to do about each. */
export function acceptBackRefusal(conflicts: readonly MergeConflict[], sides: AcceptBackSides): string {
  const involved = new Set(sides.changedOnChild);
  for (const c of conflicts) {
    involved.add(c.elementId);
    for (const id of c.dependentIds ?? []) involved.add(id);
  }
  const labels = recordLabels(involved, (id) => mergeElementName(sides.child(id) ?? sides.target(id) ?? sides.base(id), id));
  const nameOf = (id: ElementId) => labels.get(id) ?? id;
  const names = (ids: readonly ElementId[]) => listed(ids.map(nameOf));
  const { targetName } = sides;
  const out: string[] = [];
  const changedOnBoth: ElementId[] = [];
  for (const c of conflicts) {
    const others = c.dependentIds ?? [];
    const name = nameOf(c.elementId);
    if (c.kind === "deleted_on_branch" && others.length > 0) {
      // The copy may already have let go of it: then those changes go back too.
      const pick: ElementId[] = [];
      const change: ElementId[] = [];
      for (const id of others) {
        if ((sides.releases ?? sides.changedOnChild).has(id) && !sides.chosen.has(id)) pick.push(id);
        else change.push(id);
      }
      const why = `${name} can't be deleted on ${targetName} yet: ${names(others)} still ${others.length === 1 ? "uses" : "use"} it there.`;
      if (change.length === 0) out.push(`${why} Pick ${names(pick)} as well, then accept again.`);
      else out.push(`${why} ${pick.length > 0 ? `Pick ${names(pick)} as well, and change` : "Change"} ${names(change)} on ${targetName} first, or leave ${name} out.`);
    } else if (c.kind === "deleted_on_main" && others.length > 0) {
      const them = others.length === 1 ? "it" : "them";
      out.push(`${name} uses ${names(others)}, which ${others.length === 1 ? "was" : "were"} deleted on ${targetName} after this copy was made. Put ${them} back there, change ${name} on the copy, or leave ${name} out.`);
    } else if (c.kind === undefined || c.kind === "both_modified" || c.kind === "both_added" || c.kind === "deleted_on_main" || c.kind === "deleted_on_branch") {
      changedOnBoth.push(c.elementId);
    } else out.push(c.words);
  }
  if (changedOnBoth.length > 0) {
    out.unshift(`${names(changedOnBoth)} also changed on ${targetName} after this copy was made. Compare the two, then leave ${changedOnBoth.length === 1 ? "it" : "them"} out.`);
  }
  return boundedWords(out.join(" "), WORDS_MAX);
}

/** Why a chosen record can't go back alone: it uses something new that wasn't picked. */
export function newRecordsNeeded(id: ElementId, missing: readonly ElementId[], child: ElementAt, changedOnChild: ReadonlySet<ElementId>): string {
  const labels = recordLabels(changedOnChild, (m) => mergeElementName(child(m), m));
  const needed = listed(missing.map((m) => labels.get(m) ?? m));
  return boundedWords(`${labels.get(id) ?? id} uses ${needed}, which ${missing.length === 1 ? "is" : "are"} new on this copy. Pick ${needed} as well, then accept again.`, WORDS_MAX);
}
