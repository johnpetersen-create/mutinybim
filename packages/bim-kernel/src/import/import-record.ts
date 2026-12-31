import { z } from "zod";
import { elementEntries, elementValues } from "../store";
import type { BimElement, ModelState } from "../types";
import type { ImportSource } from "./types";
import { hostedCuts, keptSetsFingerprint } from "./kept-sets";

/**
 * What an IFC import knew when it ran, on one record per import (`ifc_import`): the file by its digest, where the
 * link sat, and what of the model the import went by. Made by `write-import-record.ts` and written by the server after
 * the import's last chunk (bim-sync `landImportOnBranch`). Without it, writing a model back onto its file has to guess all of this.
 *
 * It is a note about the import, never part of it: failing to write it doesn't fail the import, a damaged one reads
 * as none, and no export writes or counts it.
 */

/** The record kind of a finished IFC import. */
export const IFC_IMPORT_KIND = "ifc_import";

/** What the history calls the change that adds the record. */
export const IFC_IMPORT_RECORD_LABEL = "IFC import record";

/** The most a whole record is as JSON, bytes. Above it, lists are left out, the copies first, and `leftOut` names them. When that isn't enough, there is no record. */
export const IFC_IMPORT_MAX_BYTES = 512 * 1024;

const text = z.string().min(1);
const number = z.number().finite();
const placementSchema = z.looseObject({ dx: number, dy: number, dz: number, rotationDeg: number });
export const importFileSchema = z.looseObject({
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

const recordSchema = z.looseObject({
  id: text,
  kind: z.literal(IFC_IMPORT_KIND),
  label: z.string(),
  provenance: z.looseObject({ ifcReferenceId: z.string(), source: text }),
  file: importFileSchema,
  phase: text.optional(),
  firstPhase: text.optional(),
  group: text.optional(),
  organization: z.record(z.string(), text).optional(),
  grids: z.record(z.string(), text).optional(),
  north: z.looseObject({ trueNorthDeg: number, basePoint: pointSchema, basePointShared: z.looseObject({}) }).optional(),
  packs: z.array(z.looseObject({ id: text, version: z.string() })).optional(),
  toleranceMm: number.optional(),
  minStraightMm: number.nonnegative().optional(),
  tapEndClearanceMm: number.nonnegative().optional(),
  minTapSpacingMm: number.nonnegative().optional(),
  meshFiles: z.boolean().optional(),
  slopeGroups: z.array(text).optional(),
  sizeGroups: z.array(text).optional(),
  materialGroups: z.array(text).optional(),
  blocked: z.array(text).optional(),
  storeys: z.record(z.string(), text).optional(),
  storeysUnknown: z.array(text).optional(),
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
  /** Nondefault routing limits used to decide which runs and branches landed. */
  readonly minStraightMm?: number;
  readonly tapEndClearanceMm?: number;
  readonly minTapSpacingMm?: number;
  /** The host kept mesh files, so free-form objects could come in. */
  readonly meshFiles?: boolean;
  /**
   * What a person chose for this import, by the planner's group ids, sorted: the pipe slopes they reviewed, the pipe
   * sizes, and the products for pipe materials the model didn't know. Absent: nothing was chosen, unless `leftOut`
   * names the list.
   */
  readonly slopeGroups?: readonly string[];
  readonly sizeGroups?: readonly string[];
  readonly materialGroups?: readonly string[];
  /** Disciplines whose parts the server couldn't store. */
  readonly blocked?: readonly string[];
  /** The level each storey went on, by the storey's GlobalId. */
  readonly storeys?: Readonly<Record<string, string>>;
  /** Storeys whose level can't be told: the file gives two of them one GlobalId, or the level didn't land. */
  readonly storeysUnknown?: readonly string[];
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

/** The level a storey of the file went on. */
export interface IfcImportStorey {
  readonly ifcGlobalId: string;
  /** Null when `state` is "not known". */
  readonly levelId: string | null;
  /** The level's name now; null unless `state` is "here". */
  readonly levelName: string | null;
  /** "here": the level is in the model. "gone": it was deleted since. "not known": the import couldn't tell which level it was. */
  readonly state: "here" | "gone" | "not known";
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
  /** Null: not known, because the record had no room for the whole list (`leftOut`). */
  readonly storeys: readonly IfcImportStorey[] | null;
  /** How many objects imported under this import's key are still in the model: two imports of a file under one key both count them all. */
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
    storeys: i.leftOut?.some((list) => list === "storeys" || list === "storeysUnknown") ? null : [
      ...Object.entries(i.storeys ?? {}).map(([ifcGlobalId, levelId]): IfcImportStorey => {
        const level = elements[levelId];
        return level?.kind === "level" && live(level) ? { ifcGlobalId, levelId, levelName: level.name, state: "here" } : { ifcGlobalId, levelId, levelName: null, state: "gone" };
      }),
      ...(i.storeysUnknown ?? []).map((ifcGlobalId): IfcImportStorey => ({ ifcGlobalId, levelId: null, levelName: null, state: "not known" })),
    ],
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

/**
 * A record's fingerprint for `made`: without its partition, which importers write differently and a level's new name
 * changes. It holds the flow a run landed with, as records already saved do.
 */
export function importFingerprint(el: BimElement, elements: Readonly<Record<string, BimElement>>): string {
  return keptSetsFingerprint({ ...el, partition: undefined }, hostedCuts(elements, el.id), el.kind === "run_segment" ? el.flow : undefined);
}
