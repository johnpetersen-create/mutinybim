/**
 * Access levels against the doors that carry a card reader (idea #371, first step). A script names its access levels,
 * each with the doors it lets a person through; the read lists the reader doors and flags each one that no level
 * names, so a handover can't leave a reader door with no one allowed through it.
 *
 * Nothing is saved: the levels are the script's own input. Whether a door has a reader comes from the opening
 * library's security type on the door (its "Reader" column): "Yes" is a reader door, "No" isn't, and anything else
 * (project-specific, TBD, a code the library doesn't hold) is listed as unclear rather than guessed. A door that names
 * no security type isn't a reader door here.
 */
import { elementsOfKind, type ModelState } from "@permitzip/bim-kernel";
import { doorOf, type Door } from "./door-facts";
import { LIBRARY_KEYS } from "./ids";
import { SECURITY_TYPES } from "./library/data";
import { libraryCode } from "./library/opening";

/** One access level as a script names it: who may pass, by the doors they may pass through. */
export interface AccessLevelInput {
  readonly name: string;
  /** Door element ids. */
  readonly doors: readonly string[];
}

export interface AccessDoor {
  readonly elementId: string;
  readonly mark: string;
  /** The door's security type code, as stored. */
  readonly securityType: string;
  /** The levels that name this door, in the order given. */
  readonly levels: readonly string[];
}

export interface UnclearDoor extends AccessDoor {
  /** What the library's reader column says, or why it can't be read. */
  readonly reader: string;
}

export interface AccessGaps {
  /** Doors whose security type has a card reader. */
  readonly readerDoors: readonly AccessDoor[];
  /** Reader doors that no access level names: each needs one. */
  readonly unnamed: readonly AccessDoor[];
  /** Doors whose security type doesn't say whether there's a reader: check them by hand. */
  readonly unclear: readonly UnclearDoor[];
  /** A level that names an element that isn't a reader door, in plain words. */
  readonly notes: readonly string[];
}

const SECURITY = new Map(SECURITY_TYPES.map((r) => [libraryCode(r.code), r]));

type ReaderState = { readonly s: "none_named" } | { readonly s: "reader" } | { readonly s: "no_reader" } | { readonly s: "unclear"; readonly reader: string };

/** Whether the door's security type has a card reader, from the library's reader column. */
function readerOf(door: Door): ReaderState {
  const raw = door.values?.[LIBRARY_KEYS.securityType];
  const code = libraryCode(raw);
  if (code === "") return { s: "none_named" };
  const row = SECURITY.get(code);
  if (!row) return { s: "unclear", reader: `${code} isn't a security type in the opening library` };
  const reader = row.reader.trim();
  if (/^yes\b/i.test(reader)) return { s: "reader" };
  if (/^no\b/i.test(reader)) return { s: "no_reader" };
  return { s: "unclear", reader: reader === "" ? "the library leaves it blank" : reader };
}

const byMark = (a: AccessDoor, b: AccessDoor) => a.mark.localeCompare(b.mark) || a.elementId.localeCompare(b.elementId);

/** The model's reader doors against the access levels given; reads only, never edits. */
export function accessGaps(model: ModelState, levels: readonly AccessLevelInput[]): AccessGaps {
  const namedBy = new Map<string, string[]>();
  for (const level of levels) {
    for (const id of new Set(level.doors)) {
      const names = namedBy.get(id);
      if (names) names.push(level.name);
      else namedBy.set(id, [level.name]);
    }
  }

  const readerDoors: AccessDoor[] = [];
  const unclear: UnclearDoor[] = [];
  const states = new Map<string, ReaderState>();
  for (const el of elementsOfKind(model.elements, "opening")) {
    const door = doorOf(el);
    if (!door) continue;
    const state = readerOf(door);
    states.set(door.id, state);
    const row: AccessDoor = { elementId: door.id, mark: door.mark.trim(), securityType: libraryCode(door.values?.[LIBRARY_KEYS.securityType]), levels: namedBy.get(door.id) ?? [] };
    if (state.s === "reader") readerDoors.push(row);
    else if (state.s === "unclear") unclear.push({ ...row, reader: state.reader });
  }

  const notes: string[] = [];
  for (const level of levels) {
    if (level.doors.length === 0) notes.push(`Access level "${level.name}" names no door.`);
    for (const id of new Set(level.doors)) {
      const el = model.elements[id];
      const state = states.get(id);
      if (!el) notes.push(`Access level "${level.name}" names ${id}, which isn't in the model this read was given.`);
      else if (!state) notes.push(`Access level "${level.name}" names ${id}, which isn't a door.`);
      else if (state.s === "none_named") notes.push(`Access level "${level.name}" names ${id}, which names no security type, so whether it has a reader isn't known.`);
      else if (state.s === "no_reader") notes.push(`Access level "${level.name}" names ${id}, whose security type has no card reader.`);
    }
  }

  readerDoors.sort(byMark);
  unclear.sort(byMark);
  return { readerDoors, unnamed: readerDoors.filter((d) => d.levels.length === 0), unclear, notes };
}
