import {
  IFC_IMPORT_RULE_POINT,
  activeClassRegistry,
  importSourceOf,
  landImport,
  meshFileBodies,
  planIfcImport,
  withUpgradePolicy,
  type ModelState,
} from "@permitzip/bim-kernel";
import { activePackSet, withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { exportIfc } from "./export";
import { isIfcGuid } from "./guid";
import { IFC_ASPECTS, IFC_ID_KINDS, ifcCensus, type IfcAspect, type IfcCensusObject, type IfcIdKind } from "./ifc-census";
import { readIfcSource } from "./import";
import { defaultDisciplines, newModel } from "./import-score";
import { specificEntityOf } from "./import/legacy-entities";

/**
 * Round-trip score: read an IFC file, import it into a new model, export that model, and compare the export with the
 * original, object by object, by GlobalId. A sibling of the import score (`import-score.ts`, how a file comes in) and
 * the export score (`export-score.ts`, how our own models go out): this one says what of an outside file is lost.
 *
 * Each object of the original is one of:
 * - present: an object with its GlobalId is in the export;
 * - folded: it isn't, but the import made it part of one record with other objects, and that record is in the export
 *   (a stair's flights in the stair). Its own id and properties are gone, so it is not counted as present;
 * - missing: neither, with the reason (it stayed on the linked model, the model refused it, it has a new GlobalId, ...).
 *
 * Both files are read from their STEP text (`ifc-census.ts`), so the importer is not graded by itself. What hangs on
 * an object is judged per object ("had a set of this name, still has one"). Entity counts are only shown: a set shared
 * by fifty walls may come out as fifty, and more is then not better.
 *
 * Present does NOT mean unchanged: position, shape, property values and which colour are not compared.
 */

export const IFC_ROUND_TRIP_SCORE_FORMAT = "mutinybim-ifc-round-trip-score/1";

/** What a round-trip score doesn't prove. Kept in the score and shown with it. */
export const IFC_ROUND_TRIP_NOT_COMPARED =
  "\"In the export\" means an object with the same GlobalId was found. Its position, its shape and its property values were not compared, nor were its PredefinedType, ObjectType and Tag. A type and a colour only count as \"had one, still has one\": which type or which colour is not compared.";

export type IfcRoundTripStatus = "present" | "folded" | "missing";
/** Why an object isn't in the export: it stayed linked, the model refused it on landing, it landed but wasn't written, it was written with a new GlobalId, or the import never mentions it. */
export type IfcRoundTripCause = "linked" | "refused" | "not_written" | "new_id" | "not_mentioned";
/** same: the same entity, or IFC4X3's name for it. more_specific: the kind of it its type names, or any kind when no type names one. different: anything else (a proxy, for one). */
export type IfcRoundTripClass = "same" | "more_specific" | "different";

export interface IfcRoundTripObject {
  readonly stepId: number;
  readonly globalId: string;
  readonly entity: string;
  readonly name: string | null;
  readonly status: IfcRoundTripStatus;
  /** Missing: why. */
  readonly cause?: IfcRoundTripCause;
  readonly reason?: string;
  /** Folded: the exported object it is part of. */
  readonly into?: { readonly globalId: string; readonly entity: string };
  /** Present: what it is in the export. */
  readonly exportedAs?: string;
  readonly classIs?: IfcRoundTripClass;
  /** The original gives it, its type or a part of it a 3D body. */
  readonly hadBody: boolean;
  /** Present: the export does too. For one with a body of its own, a part it already had doesn't count; a new part does (a roof written as a whole drawn by its slab). */
  readonly hasBody?: boolean;
  /** How many of each thing hung on it in the original. */
  readonly had: Readonly<Partial<Record<IfcAspect, number>>>;
  /** Present: the names of those it no longer has. An object that isn't present has lost them all, and doesn't list them. */
  readonly lost?: Readonly<Partial<Record<IfcAspect, readonly string[]>>>;
}

export interface IfcRoundTripId {
  readonly kind: IfcIdKind;
  readonly globalId: string;
  readonly entity: string;
  readonly name: string | null;
  readonly kept: boolean;
}

export interface IfcAspectTally {
  /** Objects that had any, and those of them that still have every one. */
  readonly objects: number;
  readonly objectsKept: number;
  /** The things themselves, counted once per object that has them. */
  readonly items: number;
  readonly itemsKept: number;
}

export interface IfcRoundTripCounts {
  readonly objects: number;
  readonly present: number;
  readonly folded: number;
  readonly missing: number;
  readonly missingBecause: Readonly<Record<IfcRoundTripCause, number>>;
  readonly classes: Readonly<Record<IfcRoundTripClass, number>>;
  /** Present objects that had a body and have none in the export. */
  readonly bodyLost: number;
  readonly ids: Readonly<Record<IfcIdKind, { readonly inFile: number; readonly kept: number }>>;
  readonly aspects: Readonly<Record<IfcAspect, IfcAspectTally>>;
}

export interface IfcRoundTripScore {
  readonly format: typeof IFC_ROUND_TRIP_SCORE_FORMAT;
  readonly file: { readonly name: string; readonly digest?: string; readonly schema: string };
  readonly exported: {
    readonly schema: string;
    /** Objects in the export whose GlobalId is on no object of the original. */
    readonly added: number;
    readonly warningCount: number;
    /** The first warnings the export gave. */
    readonly warnings: readonly string[];
  };
  /** Mesh files the import kept and the export read. off: the import had nowhere to keep them, as in the hosted app. */
  readonly meshFiles: { readonly mode: "on" | "off"; readonly loaded: number; readonly notLoaded: readonly string[] };
  readonly counts: IfcRoundTripCounts;
  /** Entities in each file. Shown, not judged. */
  readonly entities: Readonly<Record<string, { readonly before: number; readonly after: number }>>;
  readonly reasons: readonly { readonly reason: string; readonly count: number }[];
  readonly objects: readonly IfcRoundTripObject[];
  readonly ids: readonly IfcRoundTripId[];
  readonly notes: readonly string[];
  readonly notCompared: string;
}

/** What an exporter hands the score: the file, and the GlobalId each record got. */
export interface RoundTripExport {
  readonly text: string;
  readonly globalIds: Readonly<Record<string, string>>;
  readonly warnings: readonly string[];
}

export interface ScoreIfcRoundTripOptions {
  readonly fileName: string;
  /** A digest of the file's bytes ("sha384:<hex>"), so two runs can be checked to read the same file. */
  readonly digest?: string;
  readonly disciplines?: readonly string[];
  /** The model to import into; default: a new model with one level, Level 1 at 0, as the app makes one. */
  readonly host?: ModelState;
  /** False: import with nowhere to keep mesh files, as the hosted app does. Default true. */
  readonly meshFiles?: boolean;
  /** Load a mesh file for the export; answers why not, or null. Default: this process's `meshFileBodies`. */
  readonly loadMeshFile?: (digest: string, bytes: Uint8Array, modelId: string) => string | null;
  /** Write the landed model as IFC, given the original file's text too. Default: `exportIfc`. */
  readonly exportModel?: (model: ModelState, originalText: string) => RoundTripExport;
}

const WARNINGS_KEPT = 50;

/** Fixed names and time, so the same file and code give the same export. */
function exportAsApp(model: ModelState): RoundTripExport {
  const { text, report } = exportIfc({ model, fileName: "import-score.ifc", project: { id: "round-trip-score", name: "Round trip" }, timeStamp: "2026-01-01T00:00:00Z" });
  return { text, globalIds: report.globalIds, warnings: report.warnings };
}

/** IFC2X3's general furniture, and what IFC4 calls its kinds. */
const FURNITURE = new Set(["IfcFurniture", "IfcSystemFurnitureElement"]);

function classOf(was: IfcCensusObject, now: string): IfcRoundTripClass {
  if (now === was.entity) return "same";
  if (now === was.readAs) return "more_specific";
  // Its type says what it is, and this isn't it.
  if (was.readAs !== was.entity) return "different";
  if (specificEntityOf(was.entity, `${now}Type`) === now) return "more_specific";
  return was.entity === "IfcFurnishingElement" && FURNITURE.has(now) ? "more_specific" : "different";
}

const words = (e: Readonly<Record<string, number>>): string => Object.entries(e).map(([k, n]) => `${n} ${k}`).join(", ");

export interface RoundTripResult {
  readonly score: IfcRoundTripScore;
  /** The exported file. */
  readonly exportedText: string;
}

/** Take `text`, an IFC file, through import and export, and score what is left of it. */
export function scoreIfcRoundTrip(text: string, opts: ScoreIfcRoundTripOptions): RoundTripResult {
  const original = ifcCensus(text);
  const host = opts.host ?? newModel();
  const keepsMeshes = opts.meshFiles !== false;
  const unreadable = new Map<number, string>();
  const { plan, landed, read } = withUpgradePolicy(() => true, () => {
    const source = readIfcSource(text, {
      sourceId: "round-trip-score", label: opts.fileName, disciplines: opts.disciplines ?? defaultDisciplines(),
      onUnreadable: (id, _entity, reason) => unreadable.set(id, reason),
    });
    const { registry, rules } = withModelStatePacks(host, () => ({ registry: activeClassRegistry(), rules: activePackSet().items(IFC_IMPORT_RULE_POINT) }));
    const plan = planIfcImport(source, { model: host, referenceId: "round-trip-score", sourceKey: "score", registry, rules, collectLinkedReasons: true, ...(keepsMeshes ? { meshFiles: true } : {}) });
    return { plan, landed: landImport(host, plan.records), read: new Set(source.products.map((p) => p.sourceId)) };
  });
  const setAside = new Map<string, string>([...landed.dropped, ...landed.dependents].map((x) => [x.id, x.reason]));

  // A score must neither borrow another model's loaded triangles nor leave a
  // copy in an open editor. Give temporary files their own model for this export.
  const model = plan.meshFiles?.size ? { ...landed.model, modelId: globalThis.crypto.randomUUID() } : landed.model;
  const close = plan.meshFiles?.size ? meshFileBodies.open(model.modelId) : undefined;
  let loaded = 0;
  const notLoaded: string[] = [];
  let out: RoundTripExport;
  try {
    for (const [digest, bytes] of plan.meshFiles ?? []) {
      const why = opts.loadMeshFile
        ? opts.loadMeshFile(digest, bytes, model.modelId)
        : meshFileBodies.add(model.modelId, digest, bytes);
      if (why === null) loaded++;
      else notLoaded.push(`${digest.slice(0, 19)}…: ${why}`);
    }
    out = withUpgradePolicy(() => true, () => (opts.exportModel ?? exportAsApp)(model, text));
  } finally {
    close?.();
  }
  const exported = ifcCensus(out.text);

  const inExport = new Map<string, IfcCensusObject[]>();
  for (const o of exported.objects) inExport.set(o.globalId, [...(inExport.get(o.globalId) ?? []), o]);
  const originalIds = new Set(original.objects.map((o) => o.globalId));
  const taken = new Map<string, number>();
  const missingBecause = (o: IfcCensusObject): { readonly cause: IfcRoundTripCause; readonly reason: string } => {
    const unread = unreadable.get(o.stepId);
    if (unread !== undefined) return { cause: "linked", reason: `not read: ${unread}` };
    const recordId = plan.converted.get(o.globalId);
    if (recordId !== undefined && !landed.model.elements[recordId]) return { cause: "refused", reason: `the model refused it on landing: ${setAside.get(recordId) ?? "something it needs was refused"}` };
    if (recordId !== undefined) return { cause: "not_written", reason: "it became a native object, but the export has no object for it" };
    if (!read.has(o.globalId)) return { cause: "not_mentioned", reason: "the import never mentions it" };
    return { cause: "linked", reason: plan.linked?.get(o.globalId) ?? "the import gave no reason for it" };
  };

  const objects = original.objects.map((o): IfcRoundTripObject => {
    const had: Partial<Record<IfcAspect, number>> = {};
    for (const aspect of IFC_ASPECTS) {
      const n = o.facts[aspect]?.size;
      if (n) had[aspect] = n;
    }
    const base = { stepId: o.stepId, globalId: o.globalId, entity: o.entity, name: o.name, hadBody: o.body, had };
    // A GlobalId used twice in the original is present as many times as the export has it, no more.
    const nth = taken.get(o.globalId) ?? 0;
    const now = inExport.get(o.globalId)?.[nth];
    if (now) {
      taken.set(o.globalId, nth + 1);
      const lost: Partial<Record<IfcAspect, readonly string[]>> = {};
      for (const aspect of IFC_ASPECTS) {
        const gone = [...(o.facts[aspect] ?? [])].filter((k) => !now.facts[aspect]?.has(k)).sort();
        if (gone.length > 0) lost[aspect] = gone;
      }
      return { ...base, status: "present", exportedAs: now.entity, classIs: classOf(o, now.entity), hasBody: o.ownBody ? now.ownBody || now.bodyParts.some((id) => !originalIds.has(id)) : now.body, lost };
    }
    const recordId = plan.converted.get(o.globalId);
    const wholeId = recordId !== undefined && landed.model.elements[recordId] ? out.globalIds[recordId] : undefined;
    const whole = wholeId === undefined || wholeId === o.globalId ? undefined : inExport.get(wholeId)?.[0];
    // The record's own source object, written with another id, isn't part of anything: it is there, but can't be followed by its id.
    const record = recordId === undefined ? undefined : landed.model.elements[recordId];
    const source = record ? importSourceOf(record)?.globalId : undefined;
    if (whole && (source === undefined || source === o.globalId)) return { ...base, status: "missing", cause: "new_id", reason: "it is in the export, but under a new GlobalId" };
    if (whole) return { ...base, status: "folded", into: { globalId: whole.globalId, entity: whole.entity } };
    return { ...base, status: "missing", ...missingBecause(o) };
  });

  // As with objects, an id used twice is kept as many times as the export has it, no more.
  const idsLeft = new Map<string, number>();
  for (const i of exported.ids) idsLeft.set(`${i.kind} ${i.globalId}`, (idsLeft.get(`${i.kind} ${i.globalId}`) ?? 0) + 1);
  const ids = original.ids.map((i): IfcRoundTripId => {
    const key = `${i.kind} ${i.globalId}`;
    const left = idsLeft.get(key) ?? 0;
    if (left > 0) idsLeft.set(key, left - 1);
    return { kind: i.kind, globalId: i.globalId, entity: i.entity, name: i.name, kept: left > 0 };
  });

  const reasons = new Map<string, number>();
  for (const o of objects) if (o.reason) reasons.set(o.reason, (reasons.get(o.reason) ?? 0) + 1);
  const notes: string[] = [];
  const untraced = Object.values(original.withoutId).reduce((a, b) => a + b, 0);
  if (untraced > 0) notes.push(`${untraced} ${untraced === 1 ? "object has" : "objects have"} no valid GlobalId and can't be followed, so ${untraced === 1 ? "it is" : "they are"} in none of these numbers: ${words(original.withoutId)}.`);
  const unplaced = Object.values(original.unplaced).reduce((a, b) => a + b, 0);
  if (unplaced > 0) notes.push(`${unplaced} ${unplaced === 1 ? "object has" : "objects have"} no placement and ${unplaced === 1 ? "is" : "are"} of a class that is only counted when placed, so ${unplaced === 1 ? "it is" : "they are"} in none of these numbers: ${words(original.unplaced)}.`);
  if (Object.keys(original.idsWithoutId).length > 0) notes.push(`Without a valid GlobalId, so not in the ids: ${words(original.idsWithoutId)}.`);
  const uses = new Map<string, number>();
  for (const o of objects) uses.set(o.globalId, (uses.get(o.globalId) ?? 0) + 1);
  const twice = [...uses.values()].filter((n) => n > 1).length;
  if (twice > 0) notes.push(`${twice} GlobalId${twice === 1 ? " is" : "s are"} used by more than one object. If the export has fewer of them, which one is left can't be told.`);
  if (notLoaded.length > 0) notes.push(`${notLoaded.length} mesh ${notLoaded.length === 1 ? "file was" : "files were"} not loaded, so objects shaped by ${notLoaded.length === 1 ? "it" : "them"} have no body in the export.`);
  if (!keepsMeshes) notes.push("Imported with nowhere to keep mesh files, as the hosted app does: objects that need one stay linked.");

  return {
    exportedText: out.text,
    score: {
      format: IFC_ROUND_TRIP_SCORE_FORMAT,
      file: { name: opts.fileName, ...(opts.digest ? { digest: opts.digest } : {}), schema: original.schema },
      exported: { schema: exported.schema, added: exported.objects.filter((o) => !originalIds.has(o.globalId)).length, warningCount: out.warnings.length, warnings: out.warnings.slice(0, WARNINGS_KEPT) },
      meshFiles: { mode: keepsMeshes ? "on" : "off", loaded, notLoaded },
      counts: roundTripCounts(objects, ids),
      entities: Object.fromEntries(Object.entries(original.counts).map(([k, before]) => [k, { before, after: exported.counts[k] ?? 0 }])),
      reasons: [...reasons].map(([reason, count]) => ({ reason, count })).sort((a, b) => b.count - a.count || a.reason.localeCompare(b.reason)),
      objects,
      ids,
      notes,
      notCompared: IFC_ROUND_TRIP_NOT_COMPARED,
    },
  };
}

function roundTripCounts(objects: readonly IfcRoundTripObject[], ids: readonly IfcRoundTripId[]): IfcRoundTripCounts {
  const count = (is: (o: IfcRoundTripObject) => boolean) => objects.reduce((n, o) => n + Number(is(o)), 0);
  const tally = (aspect: IfcAspect): IfcAspectTally => {
    let having = 0, whole = 0, items = 0, itemsKept = 0;
    for (const o of objects) {
      const had = o.had[aspect] ?? 0;
      if (had === 0) continue;
      const left = o.status === "present" ? had - (o.lost?.[aspect]?.length ?? 0) : 0;
      having++;
      items += had;
      itemsKept += left;
      if (left === had) whole++;
    }
    return { objects: having, objectsKept: whole, items, itemsKept };
  };
  const because = (cause: IfcRoundTripCause) => count((o) => o.cause === cause);
  const classes = (is: IfcRoundTripClass) => count((o) => o.classIs === is);
  const kept = (kind: IfcIdKind) => {
    const all = ids.filter((i) => i.kind === kind);
    return { inFile: all.length, kept: all.filter((i) => i.kept).length };
  };
  return {
    objects: objects.length,
    present: count((o) => o.status === "present"),
    folded: count((o) => o.status === "folded"),
    missing: count((o) => o.status === "missing"),
    missingBecause: { linked: because("linked"), refused: because("refused"), not_written: because("not_written"), new_id: because("new_id"), not_mentioned: because("not_mentioned") },
    classes: { same: classes("same"), more_specific: classes("more_specific"), different: classes("different") },
    bodyLost: count((o) => o.status === "present" && o.hadBody && o.hasBody === false),
    ids: { project: kept("project"), site: kept("site"), building: kept("building"), storey: kept("storey"), type: kept("type") },
    aspects: {
      names: tally("names"), types: tally("types"),
      propertySets: tally("propertySets"), properties: tally("properties"), quantitySets: tally("quantitySets"), quantities: tally("quantities"),
      materials: tally("materials"), classifications: tally("classifications"), groups: tally("groups"), layers: tally("layers"),
      colours: tally("colours"), openings: tally("openings"), roomBoundaries: tally("roomBoundaries"),
    },
  };
}

const record = (v: unknown): Readonly<Record<string, unknown>> | null => (typeof v === "object" && v !== null && !Array.isArray(v) ? Object.fromEntries(Object.entries(v)) : null);
const oneOf = (v: unknown, all: readonly string[]): boolean => typeof v === "string" && all.includes(v);
const CAUSES: readonly string[] = ["linked", "refused", "not_written", "new_id", "not_mentioned"];
const CLASSES: readonly string[] = ["same", "more_specific", "different"];

function isRow(v: unknown): v is IfcRoundTripObject {
  const o = record(v);
  const had = record(o?.had);
  if (!o || !had || !Number.isSafeInteger(o.stepId) || !isIfcGuid(o.globalId) || typeof o.entity !== "string" || typeof o.hadBody !== "boolean") return false;
  if (!Object.entries(had).every(([k, n]) => oneOf(k, IFC_ASPECTS) && Number.isSafeInteger(n) && Number(n) > 0)) return false;
  if (o.status === "present") {
    const lost = record(o.lost);
    return lost !== null && oneOf(o.classIs, CLASSES) && typeof o.exportedAs === "string" && typeof o.hasBody === "boolean" && o.cause === undefined
      && Object.entries(lost).every(([k, names]) => Array.isArray(names) && names.length > 0 && names.length <= Number(had[k] ?? 0) && new Set(names).size === names.length && names.every((n) => typeof n === "string"));
  }
  if (o.classIs !== undefined || o.lost !== undefined) return false;
  if (o.status === "folded") return o.cause === undefined && isIfcGuid(record(o.into)?.globalId) && typeof record(o.into)?.entity === "string";
  return o.status === "missing" && oneOf(o.cause, CAUSES);
}

const isId = (v: unknown): v is IfcRoundTripId => {
  const i = record(v);
  return i !== null && oneOf(i.kind, IFC_ID_KINDS) && isIfcGuid(i.globalId) && typeof i.entity === "string" && typeof i.kept === "boolean";
};

/** `a` and `b` hold the same numbers, whatever order their keys are in. */
function sameNumbers(a: unknown, b: unknown): boolean {
  const x = record(a), y = record(b);
  if (!x || !y) return a === b;
  const keys = Object.keys(x);
  return keys.length === Object.keys(y).length && keys.every((k) => sameNumbers(x[k], y[k]));
}

/** A saved score fit to compare with: every row is read and the totals are counted again, so a cut file, or an edit to one of them alone, is refused. An edit that changes rows and totals to match is not noticed. */
export function isIfcRoundTripScore(value: unknown): value is IfcRoundTripScore {
  const s = record(value);
  const file = record(s?.file), exported = record(s?.exported), meshFiles = record(s?.meshFiles);
  if (!s || s.format !== IFC_ROUND_TRIP_SCORE_FORMAT || !file || typeof file.name !== "string" || typeof file.schema !== "string"
    || (file.digest !== undefined && (typeof file.digest !== "string" || !/^sha384:[0-9a-f]{96}$/.test(file.digest)))
    || typeof exported?.schema !== "string" || !oneOf(meshFiles?.mode, ["on", "off"])) return false;
  const { objects, ids } = s;
  if (!Array.isArray(objects) || !Array.isArray(ids)) return false;
  if (!objects.every(isRow) || !ids.every(isId) || new Set(objects.map((o) => o.stepId)).size !== objects.length) return false;
  return sameNumbers(s.counts, roundTripCounts(objects, ids));
}

export interface IfcRoundTripChange {
  /** What the number is, in words ("objects in the export", "materials kept on their objects"). */
  readonly count: string;
  readonly before: number;
  readonly after: number;
}

export interface IfcRoundTripObjectChange {
  readonly globalId: string;
  readonly entity: string;
  readonly name: string | null;
  /** What happened to it, in words. */
  readonly change: string;
  /** It is now part of another object that is in the export: a better import can do this, so it may be no loss. */
  readonly nowFolded?: true;
}

export interface IfcRoundTripComparison {
  readonly worse: readonly IfcRoundTripChange[];
  readonly better: readonly IfcRoundTripChange[];
  readonly objectsWorse: readonly IfcRoundTripObjectChange[];
  readonly idsWorse: readonly IfcRoundTripObjectChange[];
  /** Why the runs can't be compared. Empty when they can; nothing else is filled in when they can't. */
  readonly mismatch: readonly string[];
}

export const IFC_ASPECT_WORDS: Readonly<Record<IfcAspect, string>> = {
  names: "names", types: "types", propertySets: "property sets", properties: "properties", quantitySets: "quantity sets", quantities: "quantities", materials: "materials",
  classifications: "classifications", groups: "groups", layers: "layers", colours: "colours", openings: "openings", roomBoundaries: "room boundaries",
};

/** The judged numbers, all better when higher. Missing, causes, classes and bodies are judged object by object instead: an object back in the export without a body is not a step back. */
function judged(c: IfcRoundTripCounts): readonly (readonly [string, number])[] {
  return [
    ["objects in the export", c.present],
    ["objects in the export or folded", c.present + c.folded],
    ...IFC_ID_KINDS.map((k) => [`${k} ids kept`, c.ids[k].kept] as const),
    ...IFC_ASPECTS.flatMap((a) => [
      [`objects with all their ${IFC_ASPECT_WORDS[a]}`, c.aspects[a].objectsKept] as const,
      [`${IFC_ASPECT_WORDS[a]} kept on their objects`, c.aspects[a].itemsKept] as const,
    ]),
  ];
}

const CLASS_RANK: Readonly<Record<IfcRoundTripClass, number>> = { more_specific: 2, same: 1, different: 0 };
const RANK: Readonly<Record<IfcRoundTripStatus, number>> = { present: 2, folded: 1, missing: 0 };
const NAMES_SHOWN = 3;

/** What got worse for one object, in words, or null. */
function objectWorse(was: IfcRoundTripObject, now: IfcRoundTripObject): string | null {
  if (RANK[now.status] < RANK[was.status]) {
    const from = was.status === "present" ? "in the export" : `folded into ${was.into?.entity} ${was.into?.globalId}`;
    return now.status === "folded"
      ? `${from} -> folded into ${now.into?.entity} ${now.into?.globalId}, which is in the export`
      : `${from} -> missing (${now.reason ?? now.cause})`;
  }
  if (was.status !== "present" || now.status !== "present") return null;
  const parts: string[] = [];
  if (was.hasBody && !now.hasBody) parts.push("lost its body");
  if (was.classIs && now.classIs && CLASS_RANK[now.classIs] < CLASS_RANK[was.classIs]) parts.push(`class ${was.exportedAs} -> ${now.exportedAs}`);
  for (const aspect of IFC_ASPECTS) {
    const before = new Set(was.lost?.[aspect]);
    const gone = (now.lost?.[aspect] ?? []).filter((n) => !before.has(n));
    if (gone.length === 0) continue;
    if (aspect === "names") parts.push(`lost its name: ${gone.join(", ")}`);
    else if (aspect === "types") parts.push("lost its type");
    else parts.push(`lost ${IFC_ASPECT_WORDS[aspect]}: ${gone.slice(0, NAMES_SHOWN).join(", ")}${gone.length > NAMES_SHOWN ? ` and ${gone.length - NAMES_SHOWN} more` : ""}`);
  }
  return parts.length > 0 ? parts.join("; ") : null;
}

/** Compare two scores of the same file: what got worse, what got better. The file versions are not judged. */
export function compareIfcRoundTripScores(before: IfcRoundTripScore, after: IfcRoundTripScore): IfcRoundTripComparison {
  const mismatch: string[] = [];
  if (!before.file.digest || !after.file.digest) mismatch.push("A file digest is missing. Score both files with their byte digests before comparing.");
  else if (before.file.digest !== after.file.digest) mismatch.push(`The runs read different files (${before.file.name}, ${after.file.name}).`);
  if (before.meshFiles.mode !== after.meshFiles.mode) mismatch.push("One run kept mesh files and the other didn't. Score both the same way.");
  const earlier = new Map(before.objects.map((o) => [`${o.globalId}#${o.stepId}`, o]));
  const same = before.objects.length === after.objects.length && after.objects.every((o) => earlier.has(`${o.globalId}#${o.stepId}`))
    && before.ids.length === after.ids.length && after.ids.every((i, n) => i.globalId === before.ids[n]?.globalId && i.kind === before.ids[n]?.kind);
  if (mismatch.length === 0 && !same) mismatch.push("The runs scored different sets of objects or ids.");
  if (mismatch.length > 0) return { mismatch, worse: [], better: [], objectsWorse: [], idsWorse: [] };

  const worse: IfcRoundTripChange[] = [];
  const better: IfcRoundTripChange[] = [];
  const old = new Map(judged(before.counts));
  for (const [count, now] of judged(after.counts)) {
    const was = old.get(count);
    if (was !== undefined && was !== now) (now > was ? better : worse).push({ count, before: was, after: now });
  }
  const objectsWorse: IfcRoundTripObjectChange[] = [];
  for (const o of after.objects) {
    const was = earlier.get(`${o.globalId}#${o.stepId}`);
    const change = was ? objectWorse(was, o) : null;
    if (change) objectsWorse.push({ globalId: o.globalId, entity: o.entity, name: o.name, change, ...(o.status === "folded" ? { nowFolded: true as const } : {}) });
  }
  const idsWorse = after.ids.flatMap((i, n) => (before.ids[n]?.kept && !i.kept ? [{ globalId: i.globalId, entity: i.entity, name: i.name, change: "its id is no longer kept" }] : []));
  return { worse, better, objectsWorse, idsWorse, mismatch };
}
