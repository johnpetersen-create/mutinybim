import {
  DEFAULT_GROUPS, DEFAULT_GROUP_ID, DEFAULT_PHASES, DEFAULT_PHASE_ID, IFC_IMPORT_KIND, IFC_SET_KIND, MESH_FILE_KIND, ORGANIZATION_PARTITION, ORGANIZATION_SETTINGS_ID, asElementId, canonicalJson, elementValues, ifcImportOf, importFingerprint, importIdPrefix,
  importStoreyLevels, keptQuantitiesHold, keptSetsFingerprint, projectLayerSetOf, projectMaterialOf, sha384Digest, withoutGroupPhasesAndStage, type BimElement, type IfcImportRecord, type ImportSource, type ModelState, type OrganizationEntry, type PlanImportOptions,
} from "@permitzip/bim-kernel";
import { IfcBaseRefusal, type BasePlacement } from "./base-moves";

/**
 * What the import's own record (`ifc_import`) says, for the export onto the original file (`base-export.ts`): which
 * file it read, where the link sat, and what the model was like then. The file is imported again beside that, not
 * beside what the model is like now. A record is never taken over the model and the file: when they don't bear it out
 * (`RecordContradicted`), the export runs as it does for a model without one.
 */

type Elements = Readonly<Record<string, BimElement>>;
type Level = BimElement & { readonly kind: "level" };

/** The model or the file doesn't bear out what the import's record says. The message says what. */
export class RecordContradicted extends Error {}

export interface Remembered {
  /** What the model was like when it was imported, or why the record can't be gone by. */
  readonly then: ImportThen | string;
  /** Where the link sat, as each record of this file has it. Undefined: where the file has it. */
  readonly places: ReadonlyArray<BasePlacement | undefined>;
}

const gone = (el: BimElement | undefined): boolean => !el || ("deleted" in el && el.deleted === true);
const isLevel = (el: BimElement | undefined): el is Level => el?.kind === "level" && !gone(el);

const NOWHERE_ELSE: BasePlacement = { dx: 0, dy: 0, dz: 0, rotationDeg: 0 };

/** Stored places are not rounded for display. Even a small difference can change which objects move. */
export function samePlace(a: BasePlacement = NOWHERE_ELSE, b: BasePlacement = NOWHERE_ELSE): boolean {
  return a.dx === b.dx && a.dy === b.dy && a.dz === b.dz && (a.rotationDeg - b.rotationDeg) % 360 === 0;
}

/** Only a place typed back in from a screen may be rounded. */
function nearPlace(a: BasePlacement, b: BasePlacement = NOWHERE_ELSE): boolean {
  const turn = Math.abs((((a.rotationDeg - b.rotationDeg) % 360) + 540) % 360 - 180);
  return Math.max(Math.abs(a.dx - b.dx), Math.abs(a.dy - b.dy), Math.abs(a.dz - b.dz)) <= 0.5 && turn <= 1e-4;
}

/** Resolve the typed choice to one stored place, never to an in-between transform. */
export function chosenPlace(places: Remembered["places"], asked: BasePlacement, kept: string): BasePlacement | undefined {
  const exact = places.filter((p) => samePlace(asked, p));
  const matches = exact.length ? exact : places.filter((p) => nearPlace(asked, p));
  const [place] = matches;
  if (!matches.length) throw new IfcBaseRefusal(`The import kept where the link sat: ${kept} (x, y, z in metres, then degrees). --base-placement says ${placeText(asked)}. Leave it out. No file was written.`);
  if (!matches.every((p) => samePlace(place, p))) throw new IfcBaseRefusal(`--base-placement matches more than one recorded place. Give one exactly: ${kept} (x, y, z in metres, then degrees). No file was written.`);
  return place;
}

/** A place as `--base-placement` takes it: metres, then degrees. */
export const placeText = (p: BasePlacement = NOWHERE_ELSE): string => [...[p.dx, p.dy, p.dz].map((v) => Math.round(v * 1e6) / 1e9), p.rotationDeg].join(",");

/**
 * What the model's records say of the import whose ids start with `imported`: null when it has none, "damaged" when
 * none of them can be read, which counts as none. Refuses a file that isn't the one that was read.
 */
export function rememberedImport(elements: Elements, imported: string, source: string, base: Uint8Array): Remembered | "damaged" | null {
  const all = elementValues(elements).filter((el) => String(el.kind) === IFC_IMPORT_KIND && !gone(el) && importIdPrefix(el.id) === imported);
  if (all.length === 0) return null;
  const records = all.flatMap((el) => {
    const record = ifcImportOf(el);
    const met = record && metBy(record);
    return record && met && record.provenance.source === source ? [{ record, met }] : [];
  });
  if (records.length === 0) return "damaged";
  const digest = sha384Digest(base);
  const ofThis = records.filter(({ record }) => record.file.digest === digest);
  const [first] = ofThis;
  if (!first) {
    const digests = [...new Set(records.map(({ record }) => record.file.digest))];
    throw new IfcBaseRefusal(`This isn't the file that was imported: that one has the digest ${digests.join(" or ")}, and this one has ${digest}. A file that another program opened and saved again is another file too, even with nothing changed in it. Give the file that was imported, or export without --base, which writes a new file. --keep-original doesn't change this. No file was written.`);
  }
  return {
    places: ofThis.map(({ record }) => record.file.placement),
    then: all.length > 1 ? `the model has ${all.length} records of this import` : importThen(first.record, first.met, elements),
  };
}

/** What the import met, as records again. Null when a copy isn't what it should be: the record is damaged. */
function metBy(record: IfcImportRecord): readonly BimElement[] | null {
  const out: BimElement[] = [];
  const seen = new Set<string>();
  for (const copy of record.met ?? []) {
    // A model has one record per id. Otherwise the order of the copies decides whether an edit is hidden.
    if (seen.has(copy.id)) return null;
    seen.add(copy.id);
    const el = { ...copy, id: asElementId(copy.id), version: 0, authoredRev: {} } as BimElement;
    if (el.kind === "level") {
      if (typeof el.name !== "string" || !Number.isFinite(el.elevationMm)) return null;
    } else if (el.kind === "service_catalog") {
      // Use the kernel's stored-asset readers, which check the record id and tolerate newer fields.
      const id: unknown = Reflect.get(Object(el.entry), "id");
      const own = { [el.id]: el };
      if (typeof id !== "string" || (!projectMaterialOf(own, id) && !projectLayerSetOf(own, id))) return null;
    } else return null;
    out.push(el);
  }
  return out;
}

const twice = (levels: readonly Level[]): boolean => new Set(levels.map((l) => l.name)).size < levels.length;

/** Lists the export can't do without. Without another one, what it would say is compared as for a model without a record. */
const NEEDED = ["met", "storeys", "storeysUnknown"];

function importThen(record: IfcImportRecord, met: readonly BimElement[], elements: Elements): ImportThen | string {
  const missing = NEEDED.filter((list) => record.leftOut?.includes(list));
  if (missing.length > 0) return `it was too big to keep whole (left out: ${missing.join(", ")})`;
  if (record.storeysUnknown) return "it doesn't know which level a storey of the file went on";
  // A wall names its level only, so with two of one name nothing says which it stands on.
  if (twice(met.filter(isLevel))) return "two levels of the model had one name when the file was imported";
  if (twice(elementValues(elements).filter(isLevel))) return "two levels of the model have one name now";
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

  /** What the import was told besides the model. */
  options(): Partial<PlanImportOptions> {
    const { provenance, slopeGroups, sizeGroups, materialGroups, blocked, meshFiles } = this.record;
    return {
      referenceId: provenance.ifcReferenceId,
      ...(slopeGroups ? { reviewedPipeSlopeGroups: slopeGroups } : {}),
      ...(sizeGroups ? { reviewedPipeSizeGroups: sizeGroups } : {}),
      ...(materialGroups ? { chosenPipeMaterialGroups: materialGroups } : {}),
      ...(blocked ? { blockedPartDisciplines: new Map(blocked.map((id) => [id, "the server couldn't save it when the file was imported"])) } : {}),
      ...(meshFiles ? { meshFiles } : {}),
    };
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
   * what stands on it, so the app renews the marks of the untouched objects there. One that was moved first keeps the
   * mark it landed with, and both fit.
   */
  withNamesNow(again: ModelState): ModelState {
    const names = new Map(elementValues(again.elements).filter(isLevel).map((el) => [el.name, this.levelNow(el).name]));
    return { ...again, elements: Object.fromEntries(Object.entries(again.elements).map(([id, el]) => [id, this.markedAsHeld(onLevelNamed(el, names), again.elements)])) };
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
    return isLevel(held) ? { ...level, name: held.name, buildingStory: held.buildingStory } : level;
  }

  /** Whether the import made `el` without a mark, and the record or its id can tell an edit to it. */
  knows(el: BimElement): boolean {
    return this.record.made?.[el.id] !== undefined || (el.id.startsWith("imp.") && [IFC_SET_KIND, MESH_FILE_KIND].includes(String(el.kind)));
  }

  /** Whether the record kept a fingerprint of `el`, and it fits: all of it but its partition, provenance and notes. */
  asMade(el: BimElement, elements: Elements): boolean {
    const was = this.record.made?.[el.id];
    return was !== undefined && was === importFingerprint(el, elements);
  }

  /** Whether `el` is in the group and phase that were active at the import, and in no other phase or stage. */
  assignedThen(el: BimElement): boolean {
    return el.phaseCreated === this.record.phase && el.groupId === this.record.group && el.phaseDemolished === undefined && Reflect.get(el, "constructionStageId") === undefined;
  }

  /** `el` in the group and phase that were active at the import, and in no other phase or stage. */
  asAssigned(el: BimElement): BimElement {
    const { group, phase } = this.record;
    return { ...withoutGroupPhasesAndStage(el), ...(group === undefined ? {} : { groupId: group }), ...(phase === undefined ? {} : { phaseCreated: phase }) } as BimElement;
  }

  /** What the record knows of a phase, a group, a grid line or the true north: null when it can't tell. */
  before(el: BimElement): "same" | "changed" | "added" | null {
    const { organization, grids, north, leftOut } = this.record;
    if (el.kind === "site") {
      if (!north) return "added";
      return el.trueNorthDeg === north.trueNorthDeg && canonicalJson([el.basePoint, el.basePointShared]) === canonicalJson([north.basePoint, north.basePointShared]) ? "same" : "changed";
    }
    if (el.kind !== "organization" && el.kind !== "grid") return null;
    if (leftOut?.includes(el.kind === "grid" ? "grids" : "organization")) return null;
    const was = (el.kind === "grid" ? grids : organization)?.[el.id];
    return was === undefined ? "added" : was === keptSetsFingerprint(el) ? "same" : "changed";
  }

  /** Whether the model has the add-ons it had then. */
  samePacks(model: ModelState): boolean {
    const list = (packs: readonly { readonly id: string; readonly version: string }[] = []) => canonicalJson(packs.map((p) => `${p.id} ${p.version}`).sort());
    return list(this.record.packs) === list(model.settings.packs);
  }

  /** The model's own levels that are otherwise than at the import, how, and whether that takes along what stands on them. */
  levelsEdited(): ReadonlyArray<{ readonly id: string; readonly object: string; readonly how: string; readonly moves: boolean }> {
    return [...this.met.values()].filter(isLevel).flatMap((was) => {
      const now = this.elements[was.id];
      if (!isLevel(now)) return [{ id: was.id, object: `level "${was.name}"`, how: "deleted since the import", moves: true }];
      const raised = now.elevationMm !== was.elevationMm;
      const how = [
        ...(raised ? [`${now.elevationMm > was.elevationMm ? "raised" : "lowered"} since the import, from ${was.elevationMm} to ${now.elevationMm} mm`] : []),
        ...(now.name === was.name ? [] : [`renamed since the import, from "${was.name}"`]),
        ...((now.buildingStory ?? true) === (was.buildingStory ?? true) ? [] : [now.buildingStory === false ? "no longer a building storey" : "made a building storey"]),
      ];
      return how.length === 0 ? [] : [{ id: was.id, object: `level "${now.name}"`, how: how.join(", "), moves: raised }];
    });
  }
}

/** `el` on the level of the new name, when its level's name has one. */
function onLevelNamed(el: BimElement, names: ReadonlyMap<string, string>): BimElement {
  const name = el.partition ? names.get(el.partition.level) : undefined;
  return el.partition && name !== undefined && name !== el.partition.level ? { ...el, partition: { ...el.partition, level: name } } : el;
}
