import { canonicalJson } from "../canonical";
import { filterPrivateNotesFor } from "../graph/record-bedrock";
import { isLiveElement } from "../store";
import type { BimElement } from "../types";

/**
 * What an option changed in chosen elements against the saved base it started
 * from (#2353). Pure: the caller reads both sides (a branch's saved revision
 * and its base's, or the model as it stands and an option worked on it) and
 * passes them in. Only element ids and the names of changed field groups come
 * out: never a field value, and private notes are left out before comparing.
 */

/** Field groups a change is reported under. A field this kernel does not name reads as `other`, never dropped. */
export const COMPARE_TO_BASE_CATEGORIES = ["geometry", "placement", "type", "parameters", "services", "other"] as const;
export type CompareToBaseCategory = (typeof COMPARE_TO_BASE_CATEGORIES)[number];

/** Most elements one comparison reviews. */
export const COMPARE_TO_BASE_MAX_ELEMENTS = 500;
/** Most interface groups one comparison checks. */
export const COMPARE_TO_BASE_MAX_INTERFACES = 12;

/** A named group of reviewed elements ("Receiving route": a room, a wall and a door). */
export interface CompareToBaseInterface {
  readonly id: string;
  readonly label: string;
  readonly elementIds: readonly string[];
}

/**
 * Why an element could not be compared. `unread`: a side did not return it.
 * `absent_both`: neither side has it (a wrong id or one removed before the base).
 * `kind_changed`: the id holds another kind of element on one side.
 */
export type CompareToBaseUnresolved = "unread" | "absent_both" | "kind_changed";

export interface CompareToBaseInterfaceResult {
  readonly id: string;
  readonly label: string;
  /** `unresolved` when any member could not be compared: never read as unchanged. */
  readonly state: "changed" | "unchanged" | "unresolved";
  /** Members added, removed or changed. */
  readonly changedIds: readonly string[];
  /** Members that could not be compared. */
  readonly unresolvedIds: readonly string[];
}

export interface CompareToBaseResult {
  readonly added: readonly string[];
  readonly removed: readonly string[];
  readonly changed: readonly { readonly id: string; readonly kind: string; readonly categories: readonly CompareToBaseCategory[] }[];
  readonly unchanged: readonly string[];
  readonly unresolved: readonly { readonly id: string; readonly reason: CompareToBaseUnresolved }[];
  readonly interfaces: readonly CompareToBaseInterfaceResult[];
}

const GROUPS: Readonly<Record<Exclude<CompareToBaseCategory, "other">, readonly string[]>> = {
  geometry: [
    "start", "end", "outline", "points", "path", "vertices", "position", "at", "thickness", "thicknessMm", "height", "heightMm", "width", "widthMm",
    "depth", "depthMm", "length", "lengthMm", "radius", "size", "bounds", "bodyProfile", "cuts", "profile", "rotationDeg", "rotation", "slope", "form",
    "areaSqM", "ceilingHeightMm", "slabToSlabMm", "clearances", "mount", "offsetMm", "baseOffsetMm", "topOffsetMm", "elevationMm", "flex",
    "insulation", "fittingType", "params", "portOffset", "basePoint", "basePointShared", "surveyPoint", "crs", "trueNorthDeg", "workingAngleDeg", "swing", "hand",
  ],
  placement: ["levelId", "placement", "partition", "hostId", "host", "parentId", "planeId", "positionId", "groupId", "offset", "phaseCreated", "phaseDemolished", "planned", "anchored"],
  type: ["typeId", "classId", "systemClass", "wallType", "openingType", "typeName", "category", "sectionName", "material", "definition", "forKinds"],
  parameters: ["values", "name", "number", "use", "occupants", "block", "mark", "label", "estimateCounting", "buildingStory", "lock"],
  services: ["service", "systemId", "domain", "links", "ports", "served", "feeds", "intakes", "branches", "members", "trade", "role", "source", "realizedBy", "adapter", "design"],
};
const GROUP_OF: ReadonlyMap<string, CompareToBaseCategory> = new Map(
  (Object.entries(GROUPS) as [CompareToBaseCategory, readonly string[]][]).flatMap(([group, names]) => names.map((name): [string, CompareToBaseCategory] => [name, group])),
);
/** Bookkeeping and notes: never compared. */
const SKIPPED = new Set(["id", "kind", "version", "authoredRev", "schemaVersion", "privateNote", "privateNotes", "privateNoteOrigin", "sourceNotice", "deleted"]);

/** The field groups that differ between two records of the same element, in `COMPARE_TO_BASE_CATEGORIES` order. */
export function changedCategories(before: BimElement, after: BimElement): CompareToBaseCategory[] {
  const a = filterPrivateNotesFor(before, null);
  const b = filterPrivateNotesFor(after, null);
  const found = new Set<CompareToBaseCategory>();
  for (const name of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (SKIPPED.has(name)) continue;
    const left: unknown = Object.hasOwn(a, name) ? Reflect.get(a, name) : undefined;
    const right: unknown = Object.hasOwn(b, name) ? Reflect.get(b, name) : undefined;
    if (canonicalJson(left ?? null) !== canonicalJson(right ?? null)) found.add(GROUP_OF.get(name) ?? "other");
  }
  return COMPARE_TO_BASE_CATEGORIES.filter((c) => found.has(c));
}

/** Elements by id as one side returned them: a record, `null` when that side has none, absent when it was not read. */
export type CompareToBaseSide = Readonly<Record<string, BimElement | null | undefined>>;

/**
 * Compare chosen elements between the base and one option. Every chosen id
 * lands in exactly one list; an interface with any member that could not be
 * compared is `unresolved`, not `unchanged`. The caller checks the selection
 * first (`compareToBaseSelectionProblem`).
 */
export function compareElementsToBase(
  base: CompareToBaseSide,
  option: CompareToBaseSide,
  elementIds: readonly string[],
  interfaces: readonly CompareToBaseInterface[] = [],
): CompareToBaseResult {
  const added: string[] = [];
  const removed: string[] = [];
  const changed: { id: string; kind: string; categories: CompareToBaseCategory[] }[] = [];
  const unchanged: string[] = [];
  const unresolved: { id: string; reason: CompareToBaseUnresolved }[] = [];
  const state = new Map<string, "changed" | "unchanged" | "unresolved">();
  const read = (side: CompareToBaseSide, id: string) => {
    const record = Object.hasOwn(side, id) ? side[id] : undefined;
    // A tombstone establishes absence only for the requested element.
    if (record === undefined || (record !== null && record.id !== id)) return undefined;
    return isLiveElement(record) ? record : null;
  };
  for (const id of elementIds) {
    const a = read(base, id);
    const b = read(option, id);
    const unresolve = (reason: CompareToBaseUnresolved) => { unresolved.push({ id, reason }); state.set(id, "unresolved"); };
    if (a === undefined || b === undefined) unresolve("unread");
    else if (a === null && b === null) unresolve("absent_both");
    else if (a === null) { added.push(id); state.set(id, "changed"); }
    else if (b === null) { removed.push(id); state.set(id, "changed"); }
    else if (a.kind !== b.kind) unresolve("kind_changed");
    else {
      const categories = changedCategories(a, b);
      if (categories.length) { changed.push({ id, kind: b.kind, categories }); state.set(id, "changed"); }
      else { unchanged.push(id); state.set(id, "unchanged"); }
    }
  }
  return {
    added, removed, changed, unchanged, unresolved,
    interfaces: interfaces.map((group) => {
      const changedIds = group.elementIds.filter((id) => state.get(id) === "changed");
      const unresolvedIds = group.elementIds.filter((id) => (state.get(id) ?? "unresolved") === "unresolved");
      return { id: group.id, label: group.label, changedIds, unresolvedIds,
        state: unresolvedIds.length ? "unresolved" : changedIds.length ? "changed" : "unchanged" };
    }),
  };
}

/** A saved revision on one line of the model: `"main"` or a branch id, the saved version's id and its revision. */
export interface CompareToBasePin {
  readonly lineageId: string;
  readonly versionId: string;
  readonly revision: number;
}

/**
 * Why an option was not compared. `unavailable`: its branch could not be read
 * by this caller. `saved_head`: the saved version is not its branch's latest
 * revision (a rebase since then could have moved its base). `lineage`: it was
 * not branched straight from the base revision.
 */
export type CompareToBaseOptionRefusal = "unavailable" | "saved_head" | "lineage";

export type CompareToBaseOption =
  | { readonly id: string; readonly state: "not_comparable"; readonly reason: CompareToBaseOptionRefusal }
  | ({ readonly id: string; readonly state: "compared"; readonly saved: CompareToBasePin } & CompareToBaseResult);

export type CompareToBaseReview =
  /**
   * `selection`: the request itself is wrong. `base`: the saved base could not be read or verified.
   * `unavailable`: this host keeps no branches, so there is nothing to read.
   */
  | { readonly state: "not_reviewed"; readonly reason: "selection" | "base" | "unavailable"; readonly problem?: string }
  | { readonly state: "compared"; readonly purpose: "review_only"; readonly base: CompareToBasePin; readonly options: readonly CompareToBaseOption[] };

const groupId = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

/** The selection's problem in words, or null: one to 500 distinct ids, and named groups whose members were all chosen. */
export function compareToBaseSelectionProblem(elementIds: unknown, interfaces: unknown = []): string | null {
  if (!Array.isArray(elementIds) || elementIds.length < 1 || elementIds.length > COMPARE_TO_BASE_MAX_ELEMENTS) {
    return `Choose one to ${COMPARE_TO_BASE_MAX_ELEMENTS} element ids to review.`;
  }
  const chosen = new Set<string>();
  for (const id of elementIds) {
    if (typeof id !== "string" || !id.trim() || id.length > 200) return "Each element id is a non-empty string of at most 200 characters.";
    if (chosen.has(id)) return `Element ${id} is chosen twice.`;
    chosen.add(id);
  }
  if (!Array.isArray(interfaces) || interfaces.length > COMPARE_TO_BASE_MAX_INTERFACES) return `Name at most ${COMPARE_TO_BASE_MAX_INTERFACES} interface groups.`;
  const ids = new Set<string>();
  for (const group of interfaces as readonly Partial<CompareToBaseInterface>[]) {
    if (!group || typeof group.id !== "string" || !groupId.test(group.id)) return "Each interface group has an id: letters, digits, - and _, at most 64.";
    if (ids.has(group.id)) return `Interface group ${group.id} is named twice.`;
    ids.add(group.id);
    if (typeof group.label !== "string" || !group.label.trim() || group.label.length > 120) return `Interface group ${group.id} needs a label of at most 120 characters.`;
    if (!Array.isArray(group.elementIds) || group.elementIds.length < 1) return `Interface group ${group.id} lists no elements.`;
    if (new Set(group.elementIds).size !== group.elementIds.length) return `Interface group ${group.id} lists an element twice.`;
    const outside = group.elementIds.findIndex((id) => typeof id !== "string" || !chosen.has(id));
    if (outside >= 0) return `Interface group ${group.id} lists ${String(group.elementIds[outside])}, which is not among the elements chosen for review.`;
  }
  return null;
}
