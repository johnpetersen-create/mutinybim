import { sha384Digest } from "../authorship/sha384";
import { canonicalJson } from "../canonical";
import { DEFAULT_GROUP_ID, DEFAULT_PHASES, DEFAULT_PHASE_ID, organizationOf } from "../organization/model";
import { projectMaterialRecordId } from "../materials/project";
import { projectAssetRecordRefs } from "../materials/record-refs";
import { materialIn } from "../materials/registry";
import { activePackSet, withModelStatePacks } from "../packs/scope";
import { MESH_FILE_KIND } from "../part-model/mesh-file";
import { GLOBAL_PARTITION } from "../partition";
import { reviewPartition } from "../responsibility/context";
import { elementValues } from "../store";
import { asElementId, DEFAULT_SETTINGS, type BimElement, type Discipline, type ElementId, type ModelState } from "../types";
import { IFC_IMPORT_KIND, IFC_IMPORT_MAX_BYTES, importFileSchema, importFingerprint, type ReadImportSource } from "./import-record";
import { IFC_SET_KIND, keptSetsFingerprint } from "./kept-sets";
import { planIfcImport } from "./plan";
import { IFC_IMPORT_RULE_POINT, type ImportRuleContext } from "./rule-point";
import type { ImportProduct, ImportSource } from "./types";

/** Makes the record of an IFC import that has landed (`import-record.ts` says what it is and reads it). */

/** The lists that go first when a record would be too big, in the order they go. What a person chose goes last: nothing else says it. */
const LISTS = ["met", "made", "organization", "grids", "notLanded", "storeysUnknown", "storeys", "materialGroups", "sizeGroups", "slopeGroups"] as const;

const live = (el: BimElement): boolean => !("deleted" in el && el.deleted === true);

const entryOf = (el: BimElement): Readonly<Record<string, unknown>> =>
  el.kind === "service_catalog" ? { ...el.entry } : {};

/**
 * The records of the project materials and layer sets an imported record names. A column also shows the material its own
 * `material` text names (`resolveElementMaterial`), and an import writes the file's text there.
 */
export function importedAssetRefs(el: BimElement, elements: Readonly<Record<string, BimElement>>): readonly ElementId[] {
  const refs = projectAssetRecordRefs(el);
  const shown = el.kind === "column" ? materialIn(elements, el.material) : null;
  return shown ? [...refs, projectMaterialRecordId(shown.id)] : refs;
}

/**
 * The model's own materials and layer sets that the import went by, by record id: those its records name where a record
 * names one (`importedAssetRefs`), what those are made of, and those holding a name it wanted.
 */
function catalogMet(main: ModelState, imported: readonly BimElement[]): ReadonlySet<string> {
  const met = new Set<string>();
  const follow = (el: BimElement): void => {
    for (const id of importedAssetRefs(el, main.elements)) {
      const own = main.elements[id];
      if (own?.kind !== "service_catalog" || met.has(id)) continue;
      met.add(id);
      follow(own);
    }
  };
  // A material made here is named `<word>`, or `<word>_2` and on when the model had that one. A layer set may have the same id.
  const nameOf = (el: BimElement, stem: boolean): string => {
    const { type, id } = entryOf(el);
    return `${String(type)}:${stem ? String(id).replace(/_\d+$/, "") : String(id)}`;
  };
  const wanted = new Set<string>();
  for (const el of imported) {
    if (el.kind === "service_catalog") wanted.add(nameOf(el, true));
    follow(el);
  }
  if (wanted.size === 0) return met;
  for (const el of elementValues(main.elements)) {
    if (el.kind === "service_catalog" && (wanted.has(nameOf(el, false)) || wanted.has(nameOf(el, true)))) met.add(el.id);
  }
  return met;
}

/** A copy without its edit bookkeeping. */
function copyOf(el: BimElement): { readonly id: string; readonly kind: string } {
  const { version: _version, authoredRev: _authoredRev, ...rest } = el;
  return rest;
}

/** Stands for no object of the file: the planner hands a rule its storeys' levels only while converting something. */
const PROBE: ImportProduct = {
  sourceId: "storey-levels", entity: "IfcWall", predefinedType: null, objectType: null, name: null, longName: null, tag: null, storeyId: null,
  typeId: null, typeName: null, hostId: null, groupIds: [], geometry: { extrusions: [], bounds: null, unread: null }, overall: { width: null, height: null }, material: null, ports: [], properties: {},
};

/**
 * The level the import put each storey on, by the storey's id. The planner is asked, with the same storeys and the same
 * model: what landed can't say it when two levels share a name, since a wall carries only its level's name. A storey
 * whose id another one has too isn't in it, for then nothing says which of them an object was on.
 */
export function importStoreyLevels(source: ImportSource, input: { readonly main: ModelState; readonly referenceId: string; readonly sourceKey: string }): ReadonlyMap<string, string> {
  const out = new Map<string, string>();
  const [ids, twice] = [new Set<string>(), new Set<string>()];
  for (const { sourceId } of source.storeys) (ids.has(sourceId) ? twice : ids).add(sourceId);
  const convert = (_product: ImportProduct, ctx: ImportRuleContext) => {
    for (const id of ids) {
      const level = ctx.levelForStorey?.(id);
      if (level && !twice.has(id)) out.set(id, level.id);
    }
    return { ok: false as const, reason: "" };
  };
  withModelStatePacks(input.main, () => planIfcImport(
    { id: source.id, label: source.label, disciplines: source.disciplines, storeys: source.storeys, products: [PROBE], groups: [], unreadable: [] },
    { model: input.main, referenceId: input.referenceId, sourceKey: input.sourceKey, rules: activePackSet().items(IFC_IMPORT_RULE_POINT).map((rule) => ({ ...rule, convert })) },
  ));
  return out;
}

/**
 * The discipline the record merges with: one that what landed is reviewed under already. The global partition's own
 * when it is among them, else the first by name. By the merge, Main may hold that discipline's things already: the
 * record then asks for an approval the rest doesn't need.
 */
function recordDiscipline(present: readonly BimElement[]): Discipline {
  const among = new Set(present.map((el) => reviewPartition(el).discipline));
  return among.has(GLOBAL_PARTITION.discipline) ? GLOBAL_PARTITION.discipline : [...among].sort()[0] ?? GLOBAL_PARTITION.discipline;
}

const some = <T extends object>(list: T): T | undefined => (Object.keys(list).length > 0 ? list : undefined);

/** A person's choices in one order, each once, so the same import always gives the same record. */
const chosen = (groups: readonly string[] | undefined): readonly string[] => [...new Set(groups)].sort();

export interface IfcImportRecordInput {
  /** The model the import was planned against. */
  readonly main: ModelState;
  /** The branch as the import's last chunk left it. */
  readonly landed: ModelState;
  readonly source: ReadImportSource;
  readonly referenceId: string;
  readonly sourceKey: string;
  /** Every record of the plan. */
  readonly planned: readonly BimElement[];
  readonly meshFiles?: boolean;
  /** What a person chose for this import, as the planner was given it. */
  readonly reviewedPipeSlopeGroups?: readonly string[];
  readonly reviewedPipeSizeGroups?: readonly string[];
  readonly chosenPipeMaterialGroups?: readonly string[];
  readonly blockedPartDisciplines?: Iterable<string>;
  readonly maxBytes?: number;
}

/**
 * The record of an import that has landed, or null when the reader didn't say which file it read, or when it is too big
 * with every list left out. Its id holds a
 * digest of what it says: two branches that import one file alike add the same record, and two that differ add two,
 * so a record never stands in the way of a merge.
 */
export function ifcImportRecord(input: IfcImportRecordInput): BimElement | null {
  const { main, landed, source } = input;
  const file = importFileSchema.safeParse(source.file);
  if (!file.success) return null;
  const present = input.planned.flatMap((r) => landed.elements[r.id] ?? []);
  const own = (list: readonly BimElement[]) => some(Object.fromEntries(list.filter(live).map((el) => [el.id, keptSetsFingerprint(el)])));
  const before = elementValues(main.elements);
  const org = organizationOf(main);
  const firstPhase = org.phases[0]?.id;
  const catalog = catalogMet(main, present);
  const site = before.find((el) => el.kind === "site" && live(el));
  const marked = (el: BimElement) => "provenance" in el && el.provenance?.ifcSetsOf !== undefined;
  // A shared property set's id and a mesh file's follow their content, so an edit to one shows without a fingerprint.
  const unmarked = present.filter((el) => !marked(el) && String(el.kind) !== IFC_SET_KIND && String(el.kind) !== MESH_FILE_KIND);
  // A level the import made and the model refused is no level the storey went on.
  const went = new Map([...importStoreyLevels(source, input)].filter(([, level]) => landed.elements[level]?.kind === "level"));
  const storeyIds = [...new Set(source.storeys.map((s) => s.sourceId))];
  const lists = {
    met: before.filter((el) => (el.kind === "level" && live(el)) || catalog.has(el.id)).map(copyOf),
    made: some(Object.fromEntries(unmarked.map((el) => [el.id, importFingerprint(el, landed.elements)]))),
    organization: own(before.filter((el) => el.kind === "organization")),
    grids: own(before.filter((el) => el.kind === "grid")),
    notLanded: input.planned.filter((r) => !landed.elements[r.id]).map((r) => r.id),
    storeys: some(Object.fromEntries(went)),
    storeysUnknown: storeyIds.filter((id) => !went.has(id)),
    materialGroups: chosen(input.chosenPipeMaterialGroups),
    sizeGroups: chosen(input.reviewedPipeSizeGroups),
    slopeGroups: chosen(input.reviewedPipeSlopeGroups),
  };
  const packs = main.settings.packs?.map((p) => ({ id: p.id, version: p.version }));
  const blocked = [...(input.blockedPartDisciplines ?? [])];
  const said = {
    label: source.label.slice(0, 200),
    provenance: { ifcReferenceId: input.referenceId, source: source.id },
    file: file.data,
    phase: org.activePhaseId === DEFAULT_PHASE_ID ? undefined : org.activePhaseId,
    firstPhase: firstPhase === DEFAULT_PHASES[0]?.id ? undefined : firstPhase,
    group: org.activeGroupId === DEFAULT_GROUP_ID ? undefined : org.activeGroupId,
    north: site?.kind === "site" ? { trueNorthDeg: site.trueNorthDeg, basePoint: site.basePoint, basePointShared: site.basePointShared } : undefined,
    packs: packs?.length ? packs : undefined,
    toleranceMm: main.settings.connectorToleranceMm === DEFAULT_SETTINGS.connectorToleranceMm ? undefined : main.settings.connectorToleranceMm,
    minStraightMm: main.settings.minStraightMm === DEFAULT_SETTINGS.minStraightMm ? undefined : main.settings.minStraightMm,
    tapEndClearanceMm: main.settings.tapEndClearanceMm === DEFAULT_SETTINGS.tapEndClearanceMm ? undefined : main.settings.tapEndClearanceMm,
    minTapSpacingMm: main.settings.minTapSpacingMm === DEFAULT_SETTINGS.minTapSpacingMm ? undefined : main.settings.minTapSpacingMm,
    meshFiles: input.meshFiles || undefined,
    blocked: blocked.length ? blocked : undefined,
  };
  const partition = { ...GLOBAL_PARTITION, discipline: recordDiscipline(present) };
  const all: Partial<Record<(typeof LISTS)[number], object>> = Object.fromEntries(Object.entries(lists).filter(([, v]) => v !== undefined && Object.keys(v).length > 0));
  const without = new Set<string>();
  const content = () => ({
    ...said, ...Object.fromEntries(Object.entries(all).filter(([list]) => !without.has(list))), ...(without.size > 0 ? { leftOut: LISTS.filter((list) => without.has(list)) } : {}),
  });
  const bytesOf = (value: object) => new TextEncoder().encode(canonicalJson(value));
  /** The whole record, as it is stored. Its id is worked out from the rest. */
  const record = (): object => {
    const fields = Object.fromEntries(Object.entries(content()).filter(([, v]) => v !== undefined));
    const id: ElementId = asElementId(`imp.${input.sourceKey}.import.${sha384Digest(bytesOf({ ...fields, partition })).slice("sha384:".length, "sha384:".length + 16)}`);
    return { id, kind: IFC_IMPORT_KIND, version: 0, authoredRev: {}, partition, ...fields };
  };
  const fits = () => bytesOf(record()).byteLength <= (input.maxBytes ?? IFC_IMPORT_MAX_BYTES);
  for (const list of LISTS) {
    if (fits()) break;
    if (all[list]) without.add(list);
  }
  // One that went before a bigger one may fit now that the bigger one is out.
  for (const list of [...without].reverse()) {
    without.delete(list);
    if (!fits()) without.add(list);
  }
  if (!fits()) return null;
  // A record kind outside the element union (`kinds/records/rows.ts`), stored like the others there.
  return record() as BimElement;
}
