// SPDX-License-Identifier: Apache-2.0
/**
 * What a view's Show only (`ViewProps.showOnlyDisciplines`) leaves out. The one
 * test every view asks: printed, live, picking and a guest's copy.
 */
import { activeCategoryRegistry, type CategoryRegistry } from "../categories/registry";
import { datumRow } from "../datums/point";
import { mayBeDisciplines } from "../disciplines/ifc-object";
import { disciplineListCovers } from "../disciplines/registry";
import type { ViewProps } from "../documents";
import { kindRowOf } from "../kinds/rows";
import { activePackSet } from "../packs/scope";
import { partitionOf } from "../partition";
import { packSetReadsRecorded, type PackSet } from "../packs/set";
import { kindNatureOf } from "../registry/element-kind-point";
import { readonlyElementValues } from "../store";
import { storedField } from "../stored-record";
import type { BimElement, ModelState } from "../types";
import { GUEST_VIEW, guestShowOnly, hidesUnidentified, showOnlyOf } from "./show-only-setting";
import { UNPLACED, isFromIfc, linkedObjectDisciplines, shownDisciplinesOf } from "./shown-disciplines";

export { guestShowOnly, hidesUnidentified, showOnlyOf };

type Elements = ModelState["elements"];
const COUNTED_AT_ONCE = 500;
type LinkedObject = Parameters<typeof linkedObjectDisciplines>[0];

const EVERY: readonly string[] = Object.freeze(["all"]);

/** Whose work something is, one shared record for all that are the same disciplines'. */
interface Owners {
  readonly disciplines: readonly string[];
  /** Read from a file, which names a discipline and never a part of it. False where someone filed it. */
  readonly read: boolean;
  /** Every discipline's because nothing says whose it is, not because it is everyone's. */
  readonly unidentified: boolean;
}

/** What a file draws that is nobody's work: it is everyone's, as our own grids and notes are. */
const EVERYONES = /^IFC(?:GRID|ANNOTATION|OPENING|VIRTUALELEMENT)/i;

interface Known {
  readonly set: PackSet;
  readonly categories: CategoryRegistry;
  readonly type: BimElement | undefined;
  readonly system: BimElement | undefined;
  readonly owners: Owners;
}
/** By record, with all else its answer follows from. An edit replaces a record, so only what it changed is worked out again. */
const known = new WeakMap<BimElement, Known>();

function recordAt(elements: Elements, el: BimElement, field: "typeId" | "systemId"): BimElement | undefined {
  const id = storedField(el, field);
  return typeof id === "string" ? elements[id] : undefined;
}

/** Levels, grids, notes and records are everyone's. */
function ownersOf(elements: Elements, el: BimElement): Owners {
  const set = activePackSet(), categories = activeCategoryRegistry(), type = recordAt(elements, el, "typeId"), system = recordAt(elements, el, "systemId");
  const had = known.get(el);
  if (had && had.set === set && !packSetReadsRecorded() && had.categories === categories && had.type === type && had.system === system) return had.owners;
  const row = kindRowOf(el.kind);
  const owners = (row && kindNatureOf(row) !== "physical") || datumRow(el.kind) ? shared(EVERY, false, true) : shared(shownDisciplinesOf(elements, el), isFromIfc(elements, el));
  known.set(el, { set, categories, type, system, owners });
  return owners;
}

const linkedOwners = (el: LinkedObject): Owners => shared(linkedObjectDisciplines(el), true, EVERYONES.test(el.ifcClass));

function shared(disciplines: readonly string[], read: boolean, everyones = false): Owners {
  const all = activePackSet().memo("kernel.show_only#owners", () => new Map<string, Owners>());
  const key = `${read}|${everyones}|${disciplines.join("|")}`, own = all.get(key) ?? { disciplines, read, unidentified: !everyones && disciplines.includes("all") };
  all.set(key, own);
  return own;
}

interface Answers {
  readonly set: PackSet;
  readonly byOwners: Map<Owners, boolean>;
}
const answersOf = new WeakMap<readonly string[], Answers>();

/** Whether a list names any of the owners' disciplines: itself, its parent or, for what a file only told the parent of, its child. */
function names(only: readonly string[], owners: Owners): boolean {
  const set = activePackSet(), last = answersOf.get(only);
  const byOwners = last && last.set === set && !packSetReadsRecorded() ? last.byOwners : new Map<Owners, boolean>();
  if (byOwners !== last?.byOwners) answersOf.set(only, { set, byOwners });
  let found = byOwners.get(owners);
  if (found === undefined) {
    const own = owners.disciplines.filter((id) => id !== "all");
    found = owners.read ? only.some((wanted) => mayBeDisciplines(wanted, own)) : own.some((id) => disciplineListCovers(only, id));
    byOwners.set(owners, found);
  }
  return found;
}

/** Whether a view's Show only names a discipline of this element's. False for one that is everyone's, which shows without being named. */
export function showOnlyNames(props: ViewProps | undefined, elements: Elements, el: BimElement): boolean {
  const only = showOnlyOf(props);
  return only !== null && names(only, ownersOf(elements, el));
}

const leftOut = (props: ViewProps | undefined, only: readonly string[], owners: Owners): boolean =>
  owners.unidentified ? hidesUnidentified(props) : !owners.disciplines.includes("all") && !names(only, owners);

/** Whether a view leaves an element out because its Show only names none of the element's disciplines, or because nothing says whose it is and the view hides those. */
export function leftOutByShowOnly(elements: Elements, props: ViewProps | undefined, el: BimElement): boolean {
  const only = showOnlyOf(props);
  if (only === null) return false;
  if (only[0]?.startsWith(GUEST_VIEW)) {
    const said = storedField(el, "leftOutOf"); // A record can be damaged, and one bad one must not stop a view.
    return Array.isArray(said) && said.includes(only[0]);
  }
  return leftOut(props, only, ownersOf(elements, el));
}

/** The same for an object of a linked model. */
export function linkedLeftOutByShowOnly(props: ViewProps | undefined, el: LinkedObject): boolean {
  const only = showOnlyOf(props);
  return only !== null && leftOut(props, only, linkedOwners(el));
}

/** Whether nothing says whose work an element is. One of several known disciplines is not such a one, nor is a level or a note. */
export const isUnidentified = (elements: Elements, el: BimElement): boolean => ownersOf(elements, el).unidentified;
/** The same for an object of a linked model. */
export const linkedUnidentified = (el: LinkedObject): boolean => linkedOwners(el).unidentified;

/**
 * How many of the model's own objects nothing says whose they are. It stops every few hundred, so that whoever counts can
 * let a person's work go first. All of those are stored under no discipline, so nothing else is asked.
 */
export function* unidentifiedCount(elements: Elements): Generator<void, number, void> {
  let found = 0, left = COUNTED_AT_ONCE;
  for (const el of readonlyElementValues(elements)) {
    if (left-- === 0) {
      yield;
      left = COUNTED_AT_ONCE - 1;
    }
    if (storedField(el, "deleted") !== true && !(el.kind === "part" && el.planned) && partitionOf(el).discipline === UNPLACED && isUnidentified(elements, el)) found++;
  }
  return found;
}
