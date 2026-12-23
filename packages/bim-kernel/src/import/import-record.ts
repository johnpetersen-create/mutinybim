import { z } from "zod";
import { sha384Digest } from "../authorship/sha384";
import { canonicalJson } from "../canonical";
import { DEFAULT_GROUP_ID, DEFAULT_PHASES, DEFAULT_PHASE_ID, organizationOf } from "../organization/model";
import { MESH_FILE_KIND } from "../part-model/mesh-file";
import { GLOBAL_PARTITION } from "../partition";
import { elementEntries, elementValues } from "../store";
import { asElementId, DEFAULT_SETTINGS, type BimElement, type ElementId, type ModelState } from "../types";
import type { ImportSource } from "./types";
import { IFC_SET_KIND, hostedCuts, keptSetsFingerprint } from "./kept-sets";

/**
 * What an IFC import knew when it ran, on one record per import (`ifc_import`): the file by its digest, where the
 * link sat, and what of the model the import went by. Written by the server after the import's last chunk
 * (bim-sync `landImportOnBranch`). Without it, writing a model back onto its file has to guess all of this.
 *
 * It is a note about the import, never part of it: failing to write it doesn't fail the import, a damaged one reads
 * as none, and no export writes or counts it.
 */

/** The record kind of a finished IFC import. */
export const IFC_IMPORT_KIND = "ifc_import";

/** What the history calls the change that adds the record. */
export const IFC_IMPORT_RECORD_LABEL = "IFC import record";

/** The most a record holds as JSON, bytes. Above it, lists are left out, the copies first, and `leftOut` names them. */
export const IFC_IMPORT_MAX_BYTES = 512 * 1024;

const text = z.string().min(1);
const number = z.number().finite();
const placementSchema = z.looseObject({ dx: number, dy: number, dz: number, rotationDeg: number });
const fileSchema = z.looseObject({
  digest: z.string().regex(/^sha384:[0-9a-f]{96}$/),
  schema: z.string(),
  /** Where the link sat, mm and degrees. Absent: where the file has it. */
  placement: placementSchema.optional(),
});
const pointSchema = z.looseObject({ x: number, y: number });

/** The file an import read, taken from the very bytes that were read, and where the link sat. */
export interface IfcImportFile {
  /** `sha384:<hex>` of the file. */
  readonly digest: string;
  /** Its schema as its header names it ("IFC4"), "" when it names none. */
  readonly schema: string;
  readonly placement?: { readonly dx: number; readonly dy: number; readonly dz: number; readonly rotationDeg: number };
}

/** An import's source with the file it was read from, as the hosts' readers hand it over. */
export type ReadImportSource = ImportSource & { readonly file?: IfcImportFile };

/** The lists that go first when a record would be too big, in the order they go. */
const LISTS = ["met", "made", "organization", "grids", "notLanded", "storeys"] as const;

const recordSchema = z.looseObject({
  id: text,
  kind: z.literal(IFC_IMPORT_KIND),
  label: z.string(),
  provenance: z.looseObject({ ifcReferenceId: z.string(), source: text }),
  file: fileSchema,
  phase: text.optional(),
  firstPhase: text.optional(),
  group: text.optional(),
  organization: z.record(z.string(), text).optional(),
  grids: z.record(z.string(), text).optional(),
  north: z.looseObject({ trueNorthDeg: number, basePoint: pointSchema, basePointShared: z.looseObject({}) }).optional(),
  packs: z.array(z.looseObject({ id: text, version: z.string() })).optional(),
  toleranceMm: number.optional(),
  meshFiles: z.boolean().optional(),
  slopeGroups: z.array(text).optional(),
  blocked: z.array(text).optional(),
  storeys: z.record(z.string(), text).optional(),
  met: z.array(z.looseObject({ id: text, kind: text })).optional(),
  made: z.record(z.string(), text).optional(),
  notLanded: z.array(text).optional(),
  leftOut: z.array(z.string()).optional(),
});

/** One IFC import, as its record keeps it. A field that isn't there had nothing to say, or its default. */
export interface IfcImportRecord {
  readonly id: string;
  readonly kind: typeof IFC_IMPORT_KIND;
  /** The linked model's name. */
  readonly label: string;
  readonly provenance: { readonly ifcReferenceId: string; readonly source: string };
  readonly file: IfcImportFile;
  /** The active phase, the first phase (what existing conditions are given) and the active group, when they weren't the defaults. */
  readonly phase?: string;
  readonly firstPhase?: string;
  readonly group?: string;
  /** The model's own phases, groups and their settings, and its grid lines: a fingerprint by record id. */
  readonly organization?: Readonly<Record<string, string>>;
  readonly grids?: Readonly<Record<string, string>>;
  readonly north?: { readonly trueNorthDeg: number; readonly basePoint: { readonly x: number; readonly y: number }; readonly basePointShared: object };
  readonly packs?: readonly { readonly id: string; readonly version: string }[];
  /** The model's connector tolerance, mm, when it wasn't the default. */
  readonly toleranceMm?: number;
  /** The host kept mesh files, so free-form objects could come in. */
  readonly meshFiles?: boolean;
  readonly slopeGroups?: readonly string[];
  /** Disciplines whose parts the server couldn't store. */
  readonly blocked?: readonly string[];
  /** The level each storey's objects went on, by the storey's GlobalId. */
  readonly storeys?: Readonly<Record<string, string>>;
  /** Copies of what the import met in the model: its levels, and the materials and layer sets it used or whose name it wanted. */
  readonly met?: readonly { readonly id: string; readonly kind: string }[];
  /** A fingerprint of each record the import made that carries no mark of its own, by id, without its partition. */
  readonly made?: Readonly<Record<string, string>>;
  /** Records the model refused. */
  readonly notLanded?: readonly string[];
  /** The fields above that were too big to keep. What they would say isn't known. */
  readonly leftOut?: readonly string[];
}

const isImportRecord = (el: BimElement): boolean => String(el.kind) === IFC_IMPORT_KIND;
const live = (el: BimElement): boolean => !("deleted" in el && el.deleted === true);

/** The import `el` is the record of, or null: another kind, deleted, or damaged. */
export function ifcImportOf(el: BimElement | undefined): IfcImportRecord | null {
  if (!el || !isImportRecord(el) || !live(el)) return null;
  const read = recordSchema.safeParse(el);
  return read.success ? read.data : null;
}

/** The records of the IFC imports in a model, by id. */
export function ifcImportsOf(elements: Readonly<Record<string, BimElement>>): readonly IfcImportRecord[] {
  return elementValues(elements).flatMap((el) => ifcImportOf(el) ?? []).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** One IFC import of a model in plain facts, for a table or a script. */
export interface IfcImportSummary {
  readonly id: string;
  /** The linked model's name, and its id. */
  readonly label: string;
  readonly referenceId: string;
  /** `sha384:<hex>` of the file, and its schema ("" when its header names none). */
  readonly digest: string;
  readonly schema: string;
  /** Where the link sat, mm and degrees; null: where the file has it. */
  readonly placement: { readonly dx: number; readonly dy: number; readonly dz: number; readonly rotationDeg: number } | null;
  /** The level each storey's objects went on. `levelName` is its name now, null when it is gone. */
  readonly storeys: readonly { readonly ifcGlobalId: string; readonly levelId: string; readonly levelName: string | null }[];
  /** How many of the import's objects are still in the model. */
  readonly objects: number;
}

/** The IFC imports of a model, by id. */
export function ifcImportSummaries(elements: Readonly<Record<string, BimElement>>): readonly IfcImportSummary[] {
  const imports = ifcImportsOf(elements);
  if (imports.length === 0) return [];
  const objects = new Map<string | null, number>();
  for (const el of elementValues(elements)) {
    if (!live(el) || !("provenance" in el) || !el.provenance?.ifcGlobalId) continue;
    const from = importIdPrefix(el.id);
    objects.set(from, (objects.get(from) ?? 0) + 1);
  }
  return imports.map((i) => ({
    id: i.id, label: i.label, referenceId: i.provenance.ifcReferenceId, digest: i.file.digest, schema: i.file.schema, placement: i.file.placement ?? null,
    storeys: Object.entries(i.storeys ?? {}).map(([ifcGlobalId, levelId]) => {
      const level = elements[levelId];
      return { ifcGlobalId, levelId, levelName: level?.kind === "level" && live(level) ? level.name : null };
    }),
    objects: objects.get(importIdPrefix(i.id)) ?? 0,
  }));
}

/** The model without the records of its imports, as every IFC export reads it. */
export function withoutIfcImports(model: ModelState): ModelState {
  const records = elementValues(model.elements).filter(isImportRecord);
  if (records.length === 0) return model;
  const going = new Set<string>(records.map((el) => el.id));
  return { ...model, elements: Object.fromEntries(elementEntries(model.elements).filter(([id]) => !going.has(id))) };
}

/** What every id an import with this source key gives starts with, taken from one of them. */
export function importIdPrefix(id: string): string | null {
  return /^imp\.[^.]+\./.exec(id)?.[0] ?? null;
}

/** A record's fingerprint for `made`: without its partition, which importers write differently and a level's new name changes. */
export function importFingerprint(el: BimElement, elements: Readonly<Record<string, BimElement>>): string {
  return keptSetsFingerprint({ ...el, partition: undefined }, hostedCuts(elements, el.id));
}

const entryOf = (el: BimElement): Readonly<Record<string, unknown>> =>
  el.kind === "service_catalog" ? { ...el.entry } : {};

/** The model's own materials and layer sets that the import went by: those its records name, and those holding a name it wanted. */
function catalogMet(main: ModelState, imported: readonly BimElement[]): ReadonlySet<string> {
  const byEntry = new Map<string, BimElement>();
  for (const el of elementValues(main.elements)) {
    const id = entryOf(el).id;
    if (typeof id === "string") byEntry.set(id, el);
  }
  const met = new Set<string>();
  if (byEntry.size === 0) return met;
  const look = (v: unknown): void => {
    if (typeof v === "string") {
      const el = byEntry.get(v);
      if (!el || met.has(el.id)) return;
      met.add(el.id);
      look(entryOf(el));
    } else if (typeof v === "object" && v !== null) Object.values(v).forEach(look);
  };
  // A material made here is named `<word>`, or `<word>_2` and on when the model had that one.
  const stem = (id: string) => id.replace(/_\d+$/, "");
  const wanted = new Set<string>();
  for (const el of imported) {
    if (el.kind === "service_catalog") wanted.add(stem(String(entryOf(el).id)));
    look({ ...el, provenance: undefined });
  }
  for (const [id, el] of byEntry) if (wanted.has(id) || wanted.has(stem(id))) met.add(el.id);
  return met;
}

/** A copy without its edit bookkeeping. */
function copyOf(el: BimElement): { readonly id: string; readonly kind: string } {
  const { version: _version, authoredRev: _authoredRev, ...rest } = el;
  return rest;
}

/** The level each storey's objects stand on, as they landed: the one most of them name. */
function storeyLevels(source: ImportSource, imported: readonly BimElement[], levels: readonly BimElement[]): Record<string, string> {
  const storeyOf = new Map(source.products.map((p) => [p.sourceId, p.storeyId]));
  const byName = new Map<string, string>();
  for (const l of levels) if (l.kind === "level" && !byName.has(l.name)) byName.set(l.name, l.id);
  const votes = new Map<string, Map<string, number>>();
  for (const el of imported) {
    // A door goes by its wall.
    if (el.kind === "opening" || el.kind === "level") continue;
    const own = "provenance" in el ? el.provenance?.ifcGlobalId : undefined;
    const storey = own === undefined ? undefined : storeyOf.get(own);
    const at: unknown = Reflect.get(el, "levelId") ?? (el.partition ? byName.get(el.partition.level) : undefined);
    if (!storey || typeof at !== "string") continue;
    const tally = votes.get(storey) ?? new Map<string, number>();
    tally.set(at, (tally.get(at) ?? 0) + 1);
    votes.set(storey, tally);
  }
  const made = imported.flatMap((l) => (l.kind === "level" && l.source ? [[l.source.storeyId, l.id] as const] : []));
  const most = [...votes].map(([storey, tally]) => [storey, [...tally].reduce((a, b) => (b[1] > a[1] ? b : a))[0]] as const);
  return Object.fromEntries([...made, ...most]);
}

const some = <T extends object>(list: T): T | undefined => (Object.keys(list).length > 0 ? list : undefined);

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
  readonly reviewedPipeSlopeGroups?: readonly string[];
  readonly blockedPartDisciplines?: Iterable<string>;
  readonly maxBytes?: number;
}

/**
 * The record of an import that has landed, or null when the reader didn't say which file it read. Its id holds a
 * digest of what it says: two branches that import one file alike add the same record, and two that differ add two,
 * so a record never stands in the way of a merge.
 */
export function ifcImportRecord(input: IfcImportRecordInput): BimElement | null {
  const { main, landed, source } = input;
  const file = fileSchema.safeParse(source.file);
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
  const lists = {
    met: before.filter((el) => (el.kind === "level" && live(el)) || catalog.has(el.id)).map(copyOf),
    made: some(Object.fromEntries(unmarked.map((el) => [el.id, importFingerprint(el, landed.elements)]))),
    organization: own(before.filter((el) => el.kind === "organization")),
    grids: own(before.filter((el) => el.kind === "grid")),
    notLanded: input.planned.filter((r) => !landed.elements[r.id]).map((r) => r.id),
    storeys: some(storeyLevels(source, present, elementValues(landed.elements).filter((el) => el.kind === "level"))),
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
    meshFiles: input.meshFiles || undefined,
    slopeGroups: input.reviewedPipeSlopeGroups?.length ? [...input.reviewedPipeSlopeGroups] : undefined,
    blocked: blocked.length ? blocked : undefined,
  };
  const kept: Partial<Record<(typeof LISTS)[number], object>> = Object.fromEntries(Object.entries(lists).filter(([, v]) => v !== undefined && Object.keys(v).length > 0));
  const leftOut: string[] = [];
  const encode = () => new TextEncoder().encode(canonicalJson({ ...said, ...kept, ...(leftOut.length ? { leftOut } : {}) }));
  let bytes = encode();
  for (const list of LISTS) {
    if (bytes.byteLength <= (input.maxBytes ?? IFC_IMPORT_MAX_BYTES)) break;
    if (!kept[list]) continue;
    delete kept[list];
    leftOut.push(list);
    bytes = encode();
  }
  const id: ElementId = asElementId(`imp.${input.sourceKey}.import.${sha384Digest(bytes).slice("sha384:".length, "sha384:".length + 16)}`);
  const fields = Object.fromEntries(Object.entries(said).filter(([, v]) => v !== undefined));
  const record: object = { id, kind: IFC_IMPORT_KIND, version: 0, authoredRev: {}, partition: GLOBAL_PARTITION, ...fields, ...kept, ...(leftOut.length ? { leftOut } : {}) };
  // A record kind outside the element union (`kinds/records/rows.ts`), stored like the others there.
  return record as BimElement;
}
