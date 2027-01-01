// SPDX-License-Identifier: Apache-2.0
/**
 * One audience projection for every place a model leaves its own room:
 * a hosted share, a live wire frame, an issued drawing snapshot, a clean
 * fork, an export. Each used to strip private notes its own way and on a
 * different subset of record kinds. They all call these now.
 *
 * Fail closed: with no reader party every `privateNote` and `privateNotes`
 * entry is removed from every governed record kind. A named party keeps only
 * its own `privateNotes`. `"*"` is the explicit single-organization host
 * override and keeps everything.
 */
import { draftElements, elementValues, freezeElements, isFrozenElements, recordsOfKinds } from "../store";
import { asRevision, DEFAULT_BRANCH_APPROVALS, type BimElement, type ModelState } from "../types";
import { DEFAULT_BRANCH_REVIEW_RULES } from "../branches/review-rules";
import { filterPrivateNotesFor, KNOWN_RECORD_KINDS, type PartyPrivateNote } from "./record-bedrock";

/** Who will read the projected model. Omit (or pass null) for an outside audience. */
export interface AudienceReader {
  readonly readerPartyId?: string | null;
}

/** What a projection withheld, as counts only (never the withheld text). */
export interface AudienceWithheld {
  /** Records that carried at least one note the reader may not see. */
  readonly records: number;
  /** Private notes removed in total (legacy `privateNote` counts as one). */
  readonly notes: number;
}

function noteCount(el: BimElement): number {
  let count = 0;
  JSON.stringify(el, (key, value: unknown) => {
    if (key === "privateNote" && typeof value === "string" && value.trim()) count += 1;
    else if (key === "privateNotes" && Array.isArray(value)) count += value.length;
    return value;
  });
  return count;
}

/**
 * The model as `reader` may see it. Identity, geometry, public notes and the
 * revision are unchanged. Returns the same object when nothing was withheld,
 * so callers can compare by reference ("did this audience lose anything?").
 */
export function projectModelForAudience(model: ModelState, reader: AudienceReader = {}): ModelState {
  if (reader.readerPartyId?.trim() === "*") return model;
  // Only committed stores have an immutable kind index. Read the governed
  // records (including tombstones) and share unchanged chunks across readers.
  if (isFrozenElements(model.elements)) {
    let draft: ReturnType<typeof draftElements> | undefined;
    for (const element of recordsOfKinds(model.elements, KNOWN_RECORD_KINDS)) {
      const shared = filterPrivateNotesFor(element, reader.readerPartyId);
      if (shared !== element) (draft ??= draftElements(model.elements))[element.id] = shared;
    }
    return draft ? { ...model, elements: freezeElements(draft) } : model;
  }
  let replacements: Record<string, BimElement> | undefined;
  for (const element of elementValues(model.elements)) {
    const shared = filterPrivateNotesFor(element, reader.readerPartyId);
    if (shared !== element) (replacements ??= Object.create(null) as Record<string, BimElement>)[element.id] = shared;
  }
  return replacements ? { ...model, elements: { ...model.elements, ...replacements } } : model;
}

/** Counts what `projectModelForAudience` would withhold from `reader`. */
export function audienceWithheld(model: ModelState, reader: AudienceReader = {}): AudienceWithheld {
  let records = 0;
  let notes = 0;
  const recordsToCheck = isFrozenElements(model.elements)
    ? recordsOfKinds(model.elements, KNOWN_RECORD_KINDS)
    : elementValues(model.elements);
  for (const element of recordsToCheck) {
    const shared = filterPrivateNotesFor(element, reader.readerPartyId);
    if (shared === element) continue;
    const removed = noteCount(element) - noteCount(shared);
    if (removed > 0) {
      records += 1;
      notes += removed;
    }
  }
  return { records, notes };
}

/**
 * A new, independent model from the current public design only: revision 0,
 * no element history, no private notes. Grants, files, branches, history and
 * receipts live outside `ModelState` and never enter the fork.
 */
export function independentFork(source: ModelState, modelId: string): ModelState {
  const elements: Record<string, BimElement> = Object.create(null) as Record<string, BimElement>;
  for (const element of elementValues(source.elements)) {
    elements[element.id] = { ...filterPrivateNotesFor(element, null), version: 0, authoredRev: {} };
  }
  // Permission for unattended branch edits or automatic review submissions belongs to the original model alone.
  let settings: ModelState["settings"] = source.settings;
  if (settings.branchApprovals !== undefined && settings.branchApprovals !== DEFAULT_BRANCH_APPROVALS) {
    settings = { ...settings, branchApprovals: DEFAULT_BRANCH_APPROVALS };
  }
  if ((settings.branchReviewRules?.autoSubmitBranches.length ?? 0) > 0) {
    settings = { ...settings, branchReviewRules: DEFAULT_BRANCH_REVIEW_RULES };
  }
  return {
    modelId, revision: asRevision(0), elements, connections: source.connections, settings,
    ...(source.partialRead ? { partialRead: true as const } : {}),
  };
}

// A comparison names a changed field in "key", a merge conflict in "path".
// The values on either side need the same protection as the note itself.
function namesPrivateNote(field: unknown): boolean {
  return typeof field === "string" && field.split(/[.[\]]/).some(part => part === "privateNote" || part === "privateNotes");
}

const NOTE_SIDES = new Set(["base", "ours", "theirs", "before", "after"]);

/**
 * A `JSON.stringify`/`JSON.parse` replacer for data already serialized away
 * from `ModelState` (wire frames, changesets, history rows). Same rule as
 * `projectModelForAudience`, applied by field name at any depth.
 */
export function privateNoteFieldReplacer(reader: AudienceReader = {}): (key: string, value: unknown) => unknown {
  const party = reader.readerPartyId?.trim() || null;
  return (key, value) => {
    if (party === "*") return value;
    if (key === "privateNote") return undefined;
    if (value && typeof value === "object" &&
        (("key" in value && namesPrivateNote(value.key)) || ("path" in value && namesPrivateNote(value.path)))) {
      return Object.fromEntries(Object.entries(value).filter(([name]) => !NOTE_SIDES.has(name)));
    }
    if (key !== "privateNotes" || !Array.isArray(value)) return value;
    if (!party) return undefined;
    const kept = (value as readonly PartyPrivateNote[]).filter((n) => n && typeof n.partyId === "string" && n.partyId === party);
    return kept.length > 0 ? kept : undefined;
  };
}

/** Cheap pre-check for serialized data: false means there is nothing to redact. */
export function mayCarryPrivateNotes(serialized: string): boolean {
  return serialized.includes("privateNote");
}

/**
 * Apply the note policy to serialized model frames and script undo history.
 * Never send authority-only provenance, even to a reader allowed internal notes.
 * Canonical records in authored writes need a second pass through the same rule.
 */
export function withoutInternalNotesOnWire(data: string, includePrivateNotes = false): string {
  if (!mayCarryPrivateNotes(data)) return data;
  if (includePrivateNotes && !data.includes('"privateNoteOrigin"')) return data;
  const notes = privateNoteFieldReplacer({ readerPartyId: includePrivateNotes ? "*" : null });
  return JSON.stringify(JSON.parse(data) as unknown, (field, value: unknown): unknown => {
    if (field === "privateNoteOrigin") return undefined;
    if (includePrivateNotes) return value;
    const kept = notes(field, value);
    if (kept === undefined || field !== "authored" || !Array.isArray(kept)) return kept;
    // Graph changes also carry a canonical record encoded in AuthoredWrite.value.
    // The full fingerprint is useful to the sequencer, never to an outside reader.
    return kept.map((write: unknown) => {
      if (!write || typeof write !== "object" || !("value" in write) ||
        typeof write.value !== "string" || !mayCarryPrivateNotes(write.value)) return write;
      try {
        return { ...write, value: JSON.stringify(JSON.parse(write.value) as unknown, notes) };
      } catch {
        // Never keep a value that looks like a private record we could not parse.
        return { ...write, value: "[Internal data omitted]" };
      }
    });
  });
}
