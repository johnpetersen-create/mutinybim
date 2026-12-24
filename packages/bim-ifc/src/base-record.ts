import {
  DEFAULT_GROUPS, DEFAULT_GROUP_ID, DEFAULT_PHASES, DEFAULT_PHASE_ID, IFC_IMPORT_KIND, ORGANIZATION_PARTITION, ORGANIZATION_SETTINGS_ID, asElementId, canonicalJson, elementValues, existingConditionsTest, ifcImportsOf, importFingerprint, importIdPrefix,
  importStoreyLevels, keptQuantitiesHold, keptSetsCurrent, keptSetsFingerprint, sha384Digest, type BimElement, type IfcImportRecord, type ImportSource, type ModelState, type OrganizationEntry,
} from "@permitzip/bim-kernel";
import { IfcBaseRefusal, type BasePlacement } from "./base-moves";

/**
 * What the import's own record (`ifc_import`) says, for the export onto the original file (`base-export.ts`): which
 * file it read, where the link sat, and what the model was like then. The file is imported again beside that, not
 * beside what the model is like now. The record is never taken over the file: when what nobody touched doesn't read
 * back that way (`RecordContradicted`), the export runs again as it does for a model without a record. What the record
 * shows was edited since still counts then: that compares the model with the record alone, so it can only stop an
 * export or name an edit, never let one through.
 */

type Elements = Readonly<Record<string, BimElement>>;
type Level = BimElement & { readonly kind: "level" };

/** The model or the file doesn't bear out what the import's record says. The message says what: "because ...". */
export class RecordContradicted extends Error {}

export interface Remembered {
  /** Where the link sat. Null: its records disagree. Without `at`: where the file has it. */
  readonly place: { readonly at?: BasePlacement } | null;
  /** What the model was like when it was imported, or why the record can't tell. */
  readonly then: ImportThen | string;
  /** What each record of this file says, whole or not, to tell what was edited since. */
  readonly facts: readonly ImportThen[];
}

const gone = (el: BimElement | undefined): boolean => !el || ("deleted" in el && el.deleted === true);
const isLevel = (el: BimElement): el is Level => el.kind === "level";

/** Two places the link can't be told apart at: numbers read off a screen and typed in again are rounded. */
const PLACE_MM = 0.5;
const PLACE_DEG = 1e-4;
export function samePlace(a: BasePlacement | undefined, b: BasePlacement | undefined): boolean {
  const [p, q] = [a, b].map((v) => v ?? { dx: 0, dy: 0, dz: 0, rotationDeg: 0 }) as [BasePlacement, BasePlacement];
  const turn = Math.abs((((p.rotationDeg - q.rotationDeg) % 360) + 540) % 360 - 180);
  return Math.max(Math.abs(p.dx - q.dx), Math.abs(p.dy - q.dy), Math.abs(p.dz - q.dz)) <= PLACE_MM && turn <= PLACE_DEG;
}

/** A place as `--base-placement` takes it. */
export const placeText = (p: BasePlacement | undefined): string =>
  [...[p?.dx, p?.dy, p?.dz].map((v) => Math.round((v ?? 0) * 1e6) / 1e9), p?.rotationDeg ?? 0].join(",");

/**
 * What the model's records say of the import whose ids start with `imported`; null when there is none. Refuses a file
 * that isn't the one that was read.
 */
export function rememberedImport(elements: Elements, imported: string, source: string, base: Uint8Array): Remembered | null {
  const records = ifcImportsOf(elements).filter((r) => importIdPrefix(r.id) === imported && r.provenance.source === source);
  // The digest is read on its own: a record that is damaged elsewhere still says which file it was.
  const digests = new Set(elementValues(elements).flatMap((el) => (isRecordOf(el, imported) ? digestOf(el) ?? [] : [])));
  const [record] = records;
  if (digests.size === 0) return null;
  const digest = sha384Digest(base);
  if (!digests.has(digest)) {
    throw new IfcBaseRefusal(`This isn't the file that was imported. The model remembers a file with the digest ${[...digests].join(" or ")}, and this one has ${digest}. A file that was only saved again is another file too. Give the file that was imported; --keep-original doesn't change this.${record ? "" : ` The import's record couldn't be used for anything else: ${UNREADABLE}.`} No file was written.`);
  }
  if (!record || !records.some((r) => r.file.digest === digest)) return { facts: [], place: null, then: UNREADABLE };
  const places = records.map((r) => r.file.placement);
  const facts = records.filter((r) => r.file.digest === digest).map((r) => new ImportThen(r, metBy(r) ?? [], elements));
  return {
    facts,
    place: places.every((p) => samePlace(p, places[0])) ? { ...(places[0] ? { at: places[0] } : {}) } : null,
    then: records.length === 1 ? importThen(record, elements) : `the model has ${records.length} records of this import`,
  };
}

/** Why a record can't be gone by at all. A version's id is random, so one of another version is as good as damaged. */
export const UNREADABLE = "it is damaged, or it is of another version of the linked model";

const isRecordOf = (el: BimElement, imported: string): boolean => String(el.kind) === IFC_IMPORT_KIND && !gone(el) && importIdPrefix(el.id) === imported;

/** The file's digest as a record has it, whatever else is wrong with the record. */
function digestOf(record: BimElement): string | null {
  const digest: unknown = Reflect.get(Object(Reflect.get(record, "file")), "digest");
  return typeof digest === "string" && /^sha384:[0-9a-f]{96}$/.test(digest) ? digest : null;
}

/** Whether the model has a record of this import, readable or not. */
export const hasRecord = (elements: Elements, imported: string): boolean => elementValues(elements).some((el) => isRecordOf(el, imported));

/** What the import met, as records again. Null when a copy isn't what it should be. */
function metBy(record: IfcImportRecord): readonly BimElement[] | null {
  const out: BimElement[] = [];
  for (const copy of record.met ?? []) {
    const fine = copy.kind === "level"
      ? typeof Reflect.get(copy, "name") === "string" && Number.isFinite(Reflect.get(copy, "elevationMm"))
      : copy.kind === "service_catalog" && typeof Reflect.get(Object(Reflect.get(copy, "entry")), "id") === "string";
    if (!fine) return null;
    // The kernel copied it from a level or a catalog entry, and what the import and the comparison read of it is there.
    out.push({ ...copy, id: asElementId(copy.id), version: 0, authoredRev: {} } as BimElement);
  }
  return out;
}

const twice = (levels: readonly Level[]): boolean => new Set(levels.map((l) => l.name)).size < levels.length;

function importThen(record: IfcImportRecord, elements: Elements): ImportThen | string {
  const met = metBy(record);
  const held = Object.values(elements).filter((el) => isLevel(el) && !gone(el)).filter(isLevel);
  // A wall names its level only, so with two of one name nothing says which it stands on.
  if (!met) return "its copies of the model's levels and materials are damaged";
  if (record.leftOut) return `it was too big to keep whole (left out: ${record.leftOut.join(", ")})`;
  if (record.storeysUnknown) return "it doesn't know which level a storey of the file went on";
  if (twice(met.filter(isLevel))) return "two levels of the model had one name when the file was imported";
  if (twice(held)) return "two levels of the model have one name now";
  return new ImportThen(record, met, elements);
}

const organized = (id: string, entry: OrganizationEntry): BimElement => ({ id: asElementId(id), version: 0, authoredRev: {}, partition: ORGANIZATION_PARTITION, kind: "organization", entry });

/** The model as it was when the file was imported, as far as the import went by it, and what of it changed since. */
export class ImportThen {
  /** The model's own levels, materials and layer sets as they were. */
  readonly met: ReadonlyMap<string, BimElement>;
  /** The level each storey went on. */
  readonly storeys: Readonly<Record<string, string>>;

  constructor(readonly record: IfcImportRecord, met: readonly BimElement[], private readonly elements: Elements) {
    this.met = new Map(met.map((el) => [el.id, el]));
    this.storeys = record.storeys ?? {};
  }

  /**
   * Stand-ins that give what lands the phase and group it was given then. The model's own may be renamed or deleted
   * since, and only their ids matter here.
   */
  organization(): BimElement[] {
    const { phase, firstPhase, group } = this.record;
    if (phase === undefined && firstPhase === undefined && group === undefined) return [];
    const phases = new Map<string, number>([...(phase === undefined ? [] : [[phase, 2] as const]), ...(firstPhase === undefined ? [] : [[firstPhase, -1] as const])]);
    const known = new Set(DEFAULT_PHASES.map((p) => p.id));
    return [
      ...[...phases].filter(([id, order]) => order < 0 || !known.has(id)).map(([id, order]) => organized(id, { type: "phase", name: id, order })),
      ...(group === undefined || DEFAULT_GROUPS.some((g) => g.id === group) ? [] : [organized(group, { type: "group", name: group, color: "#000000", description: "", locked: false, defaultVisibility: "show", order: 9 })]),
      organized(ORGANIZATION_SETTINGS_ID, { type: "settings", activeGroupId: group ?? DEFAULT_GROUP_ID, activePhaseId: phase ?? DEFAULT_PHASE_ID }),
    ];
  }

  /** Whether the import of the file again puts each storey on the level the record says. */
  storeysHold(source: ImportSource, main: ModelState, sourceKey: string): boolean {
    const now = importStoreyLevels(source, { main, referenceId: this.record.provenance.ifcReferenceId, sourceKey });
    return canonicalJson(Object.fromEntries(now)) === canonicalJson(this.storeys);
  }

  /**
   * What the file gives, `again`, with the levels' names as they are in the model now. A renamed level is no edit of
   * what stands on it, so the app renews the marks of the untouched objects there. One that was moved first, or on a
   * level renamed by an older version, keeps the mark it landed with, and both fit.
   */
  withNamesNow(again: ModelState): ModelState {
    const names = new Map<string, string>();
    for (const el of Object.values(again.elements)) if (isLevel(el)) names.set(el.name, this.levelNow(el).name);
    return { ...again, elements: Object.fromEntries(Object.entries(again.elements).map(([id, el]) => [id, this.markedAsHeld(named(el, names), again.elements)])) };
  }

  private markedAsHeld(made: BimElement, again: Elements): BimElement {
    const held = this.elements[made.id];
    const mark = held && "provenance" in held ? held.provenance?.ifcSetsOf : undefined;
    if (!mark || !("provenance" in made) || !made.provenance?.ifcSetsOf || made.provenance.ifcSetsOf === mark) return made;
    const other: BimElement = { ...made, provenance: { ...made.provenance, ifcSetsOf: mark } };
    return keptQuantitiesHold(other, again) ? other : made;
  }

  /** A level with the name it has now, and whether it counts as a storey; as it is when it isn't in the model any more. */
  levelNow(level: Level): Level {
    const held = this.elements[level.id];
    return held && isLevel(held) && !gone(held) ? { ...level, name: held.name, buildingStory: held.buildingStory } : level;
  }

  /**
   * Whether a record of the model is as the import left it: by its own mark, or by the fingerprint the record kept
   * of one that has none. `made` is what the file gives for it now, when it still gives it. `elements` is the model.
   */
  unedited(el: BimElement, made: BimElement | undefined, elements: Elements, levels: ReadonlyMap<string, string>): boolean {
    if (!("provenance" in el) || el.provenance?.ifcSetsOf === undefined) return this.asMade(el, elements);
    // The import marks an object before it gives it a phase and a group, so those are looked at apart.
    const given = made ?? this.given(el);
    if (el.phaseCreated !== given.phaseCreated || el.groupId !== given.groupId) return false;
    const bare: BimElement = { ...el, phaseCreated: undefined, groupId: undefined };
    return [el, bare, named(bare, levels)].some((as) => keptSetsCurrent(as, elements));
  }

  /** Whether the record kept a fingerprint of `el`, and it fits. */
  asMade(el: BimElement, elements: Elements): boolean {
    const was = this.record.made?.[el.id];
    return was !== undefined && was === importFingerprint(el, elements);
  }

  /**
   * Whether the import made a level at this height, mm. The record holds only a fingerprint, so a height can be tried
   * but not read. `made` is the level as the file gives it now; a new name is no other height.
   */
  madeAtHeight(level: Level, elevationMm: number, made: Level | undefined, elements: Elements): boolean {
    const at: Level = { ...level, elevationMm };
    const named = [made?.name, level.source?.storeyName].flatMap((name) => (name === undefined ? [] : [{ ...at, name, buildingStory: made ? made.buildingStory : at.buildingStory }]));
    return [at, ...named].some((as) => this.asMade(as, elements));
  }

  /** The phase and group a record was given when it landed. */
  private given(el: BimElement): { readonly phaseCreated?: string; readonly groupId?: string } {
    const { phase, firstPhase = DEFAULT_PHASES[0]?.id, group } = this.record;
    const asFound = firstPhase !== (phase ?? DEFAULT_PHASE_ID) && existingConditionsTest()?.({ ...el, phaseCreated: undefined });
    const createdIn = asFound ? firstPhase : phase;
    return { ...(createdIn === undefined || createdIn === DEFAULT_PHASE_ID ? {} : { phaseCreated: createdIn }), ...(group === undefined ? {} : { groupId: group }) };
  }

  /** The names the model's levels have now, each with the one it had then. `then` are the levels as the file's import has them. */
  namesThen(then: readonly BimElement[]): ReadonlyMap<string, string> {
    return new Map(then.filter(isLevel).map((l) => [this.levelNow(l).name, l.name]));
  }

  /** Whether a phase, a group, a grid line or the true north was in the model like this before the import. */
  isOlder(el: BimElement): boolean {
    const { organization, grids, north } = this.record;
    if (el.kind === "organization") return organization?.[el.id] === keptSetsFingerprint(el);
    if (el.kind === "grid") return grids?.[el.id] === keptSetsFingerprint(el);
    return el.kind === "site" && north !== undefined && el.trueNorthDeg === north.trueNorthDeg && canonicalJson([el.basePoint, el.basePointShared]) === canonicalJson([north.basePoint, north.basePointShared]);
  }

  /** Whether it was there before the import and is otherwise now. */
  isChangedSince(el: BimElement): boolean {
    const { organization, grids, north } = this.record;
    return !this.isOlder(el) && (organization?.[el.id] !== undefined || grids?.[el.id] !== undefined || (el.kind === "site" && north !== undefined));
  }
}

/** `el` on the level of the new name, when its level's name has one. */
function named(el: BimElement, names: ReadonlyMap<string, string>): BimElement {
  const name = el.partition ? names.get(el.partition.level) : undefined;
  return el.partition && name !== undefined && name !== el.partition.level ? { ...el, partition: { ...el.partition, level: name } } : el;
}
