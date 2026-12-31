/**
 * Reading the discipline registry of the pack set in force: labels, parents,
 * coverage, and whether a writer may store an id. One table per set
 * (`PackSet.memo`), so a lookup is a map read (`kernel.discipline.lookup`).
 *
 * Readers are tolerant: any registry-shaped id reads, and an id this set
 * doesn't know is labelled from its words. Writers are strict: an id must be
 * one of the six every peer stores, or a row this model's add-ons, packs or
 * firm library register (`disciplineWriteProblem`).
 */
import { z } from "zod";
import { editDistance } from "../edit-distance";
import { isRegistryIdShape, rawRegistryWords } from "../ids";
import { activePackSet } from "../packs/scope";
import { installedFirstPartyPacks, type PackSet } from "../packs/set";
import { CLASS_DISCIPLINES } from "../registry/types";
import { DISCIPLINE_POINT, NO_SUBTYPE, type DisciplineDef, type ImportedClass } from "./types";

/** The four class disciplines peers store behind `partition:class_disciplines` (round 5c). */
export const CLASS_DISCIPLINE_EXTRAS: readonly string[] = Object.freeze(["civil", "general_contracting", "documentation", "general"]);

/** The six disciplines every peer has stored since round 1: the ten class disciplines but the four extras. Always writable; their rows add labels and display only. */
export const FROZEN_DISCIPLINE_IDS: readonly string[] = Object.freeze(CLASS_DISCIPLINES.filter((d) => !CLASS_DISCIPLINE_EXTRAS.includes(d)));

const FROZEN: ReadonlySet<string> = new Set(FROZEN_DISCIPLINE_IDS);
const EXTRAS: ReadonlySet<string> = new Set(CLASS_DISCIPLINE_EXTRAS);

interface DisciplineTable {
  readonly rows: readonly DisciplineDef[];
  readonly byId: ReadonlyMap<string, DisciplineDef>;
  /** Ancestors nearest first, self excluded; a parent cycle or a missing parent stops the walk. */
  readonly ancestors: ReadonlyMap<string, readonly string[]>;
  readonly children: ReadonlyMap<string, readonly string[]>;
  /** The disciplines that name an IFC class, each with its rule. All names in upper case. */
  readonly importedClasses: ReadonlyMap<string, readonly { readonly id: string; readonly rule: ImportedClass }[]>;
}

/** IFC's own names for a class with a plain layout, which say nothing about whose it is. */
const LAYOUT_NAME = /(?:STANDARD|ELEMENTED)CASE$/;
const classKey = (entity: string): string => entity.toUpperCase().replace(LAYOUT_NAME, "");

const upper = z.string().transform((value) => value.toUpperCase());
const importedClassSchema = z.looseObject({
  entity: z.string().regex(/^ifc[a-z0-9]+$/i).transform(classKey),
  only: z.array(upper).optional(),
  except: z.array(upper).optional(),
  unknownSystem: z.literal(true).optional(),
});

/**
 * A discipline row's `importedClasses`, names in upper case, and what is wrong
 * with it. An add-on's list is outside data: a row that can't be read is left
 * out here and refused where the add-on is checked.
 */
export function readImportedClasses(stored: unknown): { readonly rules: readonly ImportedClass[]; readonly problems: readonly string[] } {
  if (stored === undefined) return { rules: [], problems: [] };
  if (!Array.isArray(stored)) return { rules: [], problems: ["importedClasses must be a list"] };
  const rules: ImportedClass[] = [];
  const problems: string[] = [];
  for (const [i, row] of stored.entries()) {
    const read = importedClassSchema.safeParse(row);
    if (read.success) rules.push(read.data);
    else problems.push(`importedClasses row ${i + 1} needs an entity, an IFC class name (IfcRailing), and only or except as lists of subtypes`);
  }
  return { rules, problems };
}

function buildTable(set: PackSet): DisciplineTable {
  const rows = set.items(DISCIPLINE_POINT);
  const byId = new Map(rows.map((r) => [r.id, r] as const));
  const ancestors = new Map<string, readonly string[]>();
  const children = new Map<string, string[]>();
  for (const row of rows) {
    const chain: string[] = [];
    const seen = new Set([row.id]);
    let parent = row.parent;
    while (parent !== undefined && !seen.has(parent)) {
      chain.push(parent);
      seen.add(parent);
      parent = byId.get(parent)?.parent;
    }
    ancestors.set(row.id, Object.freeze(chain));
    if (row.parent !== undefined) {
      const list = children.get(row.parent) ?? [];
      list.push(row.id);
      children.set(row.parent, list);
    }
  }
  const importedClasses = new Map<string, { id: string; rule: ImportedClass }[]>();
  for (const row of rows) {
    for (const rule of readImportedClasses(row.importedClasses).rules) {
      const key = rule.entity;
      const named = importedClasses.get(key);
      if (named) named.push({ id: row.id, rule });
      else importedClasses.set(key, [{ id: row.id, rule }]);
    }
  }
  return { rows, byId, ancestors, children, importedClasses };
}

function table(set: PackSet = activePackSet()): DisciplineTable {
  return set.memo("kernel.discipline#table", () => buildTable(set));
}

/** Every registered discipline in the set in force: built-in rows, then add-ons and packs, then the firm's. */
export function listDisciplines(set?: PackSet): readonly DisciplineDef[] {
  return table(set).rows;
}

/** Where a registered discipline comes from, for listing (Settings › MutinyBIM library › Disciplines). */
export type DisciplineSource = { readonly kind: "builtin" } | { readonly kind: "addon"; readonly packId: string; readonly packName: string; readonly firstParty: boolean } | { readonly kind: "firm" };

export interface ListedDiscipline {
  readonly row: DisciplineDef;
  readonly source: DisciplineSource;
}

/** Every registered discipline with where it comes from, in registry order. */
export function listDisciplinesWithSource(set: PackSet = activePackSet()): readonly ListedDiscipline[] {
  return set.memo("kernel.discipline#listed", () => {
    const builtin = new Set((DISCIPLINE_POINT.builtins?.() ?? []).map((r) => r.id));
    const firm = new Set(set.firmItems(DISCIPLINE_POINT).map((r) => r.id));
    const owner = new Map<string, DisciplineSource>();
    for (const pack of [...installedFirstPartyPacks(), ...set.packs]) {
      for (const c of pack.contributions) {
        if (c.pointId !== DISCIPLINE_POINT.id || !c.idOf) continue;
        for (const item of c.items) owner.set(c.idOf(item), { kind: "addon", packId: pack.manifest.id, packName: pack.manifest.name, firstParty: pack.manifest.firstParty === true });
      }
    }
    return table(set).rows.map((row): ListedDiscipline => {
      if (builtin.has(row.id)) return { row, source: { kind: "builtin" } };
      if (firm.has(row.id)) return { row, source: { kind: "firm" } };
      return { row, source: owner.get(row.id) ?? { kind: "builtin" } };
    });
  });
}

/** The registered row for a stored id, or null when this set doesn't know it. */
export function disciplineDef(id: string, set?: PackSet): DisciplineDef | null {
  return table(set).byId.get(id) ?? null;
}

export function isRegisteredDiscipline(id: string, set?: PackSet): boolean {
  return table(set).byId.has(id);
}

/** A stored discipline in words: the registry's label, else the id's own words (`firm:site_work` → "Site work"). Never the raw id. */
export function disciplineLabel(id: string, set?: PackSet): string {
  return table(set).byId.get(id)?.label ?? rawRegistryWords(id);
}

/**
 * What people call this discipline's drawings: its label, said as drawings are
 * ("Structure" heads the "Structural" sheets). The sheet browser and a drawing
 * index both read it. A label that doesn't end that way is used as it is.
 */
export function disciplineOnDrawings(id: string, set?: PackSet): string {
  return disciplineLabel(id, set).replace(/(ect|uct)ure$/, "$1ural");
}

/** A drawing may name the discipline, its group, or a subject it publishes.
 * Preserve class names on older models that lack an add-on's display rows. */
export function isDrawingSubject(subject: string, set: PackSet = activePackSet()): boolean {
  const key = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase();
  const subjects = set.memo("kernel.discipline#drawingSubjects", () => {
    const names = new Set(CLASS_DISCIPLINES.map((id) => key(disciplineOnDrawings(id, set))));
    for (const row of listDisciplines(set)) {
      names.add(key(row.label));
      names.add(key(disciplineOnDrawings(row.id, set)));
      if (row.group) names.add(key(row.group.label));
      if (Array.isArray(row.drawingSubjects)) {
        for (const name of row.drawingSubjects) if (typeof name === "string" && name.trim()) names.add(key(name));
      }
    }
    return names;
  });
  return subjects.has(key(subject));
}

/** The disciplines a stored id is part of, nearest first (`fire_alarm` → [`fire_protection`]). Empty for an unknown id. */
export function disciplineAncestors(id: string, set?: PackSet): readonly string[] {
  return table(set).ancestors.get(id) ?? [];
}

/** The registered children of a discipline (direct only). */
export function disciplineChildren(id: string, set?: PackSet): readonly string[] {
  return table(set).children.get(id) ?? [];
}

/** Whether `scope` covers a stored discipline `id`: the same id, or one of its ancestors (a Fire protection filter covers fire alarm). */
export function disciplineCovers(scope: string, id: string, set?: PackSet): boolean {
  return scope === id || disciplineAncestors(id, set).includes(scope);
}

/** Whether a view's list of disciplines (`showReferenceDisciplines`, `referenceLabels`, `showInDisciplines`) takes in `id`: it lists `"all"`, the id itself or a parent. */
export function disciplineListCovers(list: readonly string[], id: string): boolean {
  return list.some((d) => d === "all" || disciplineCovers(d, id));
}

/** The class that only says "an object": nothing tells whose it is, so every discipline draws it as its own. */
const UNIDENTIFIED = "IFCBUILDINGELEMENTPROXY";

/**
 * The disciplines that draw an object of this IFC class and subtype as their
 * own (`DisciplineDef.importedClasses`), in registry order; `["all"]` for a
 * class that only says "an object". Empty for a class no discipline here names.
 */
export function importedClassDisciplines(entity: string, subtype: string | null, set?: PackSet): readonly string[] {
  return classKey(entity) === UNIDENTIFIED ? ["all"] : disciplinesNaming(entity, subtype, false, set);
}

/** The services a row says it also looks for in a linked file. An add-on's list is outside data, so what can't be read is left out. */
export const linkedServicesOf = ({ linkedServices }: DisciplineDef): readonly string[] => (Array.isArray(linkedServices) ? linkedServices.filter((id) => typeof id === "string") : []);

/** The disciplines that also look for this service's systems in a linked file (`DisciplineDef.linkedServices`). */
export const disciplinesLookingFor = (service: string): readonly string[] => listDisciplines().filter((row) => linkedServicesOf(row).includes(service)).map(({ id }) => id);

/** The disciplines whose own work wiring is: those that draw cables. */
export const wiringDisciplines = (set?: PackSet): readonly string[] => importedClassDisciplines("IfcCableSegment", null, set);

/** The disciplines an object of this class may also be when its system isn't known (`ImportedClass.unknownSystem`). */
export function unknownSystemDisciplines(entity: string, subtype: string | null, set?: PackSet): readonly string[] {
  return disciplinesNaming(entity, subtype, true, set);
}

function disciplinesNaming(entity: string, subtype: string | null, unknownSystem: boolean, set?: PackSet): readonly string[] {
  const own = subtype?.toUpperCase() ?? NO_SUBTYPE;
  return (table(set).importedClasses.get(classKey(entity)) ?? [])
    .filter(({ rule }) => (rule.unknownSystem ?? false) === unknownSystem && (rule.only?.includes(own) ?? true) && !rule.except?.includes(own)).map(({ id }) => id);
}

/** The protocol feature a writer needs the peers to advertise before storing `id`; null for the six frozen ids. */
export function disciplineWriteFeature(id: string): "partition:class_disciplines" | "disciplines:registry" | null {
  if (FROZEN.has(id)) return null;
  return EXTRAS.has(id) ? "partition:class_disciplines" : "disciplines:registry";
}

/** Every id a writer may store on this model: the six frozen ids, then the registered rows, in registry order. */
export function writableDisciplineIds(set?: PackSet): readonly string[] {
  return [...new Set([...FROZEN_DISCIPLINE_IDS, ...table(set).rows.map((r) => r.id)])];
}

function commonPrefix(a: string, b: string): number {
  let n = 0;
  while (n < a.length && n < b.length && a[n] === b[n]) n++;
  return n;
}

/**
 * Writable discipline ids that look like `id`, closest first (at most three),
 * for a refusal. Matches other case or spacing, a different ending,
 * a short form or a typo. Never used to store anything: a writer still
 * refuses the unknown id and names these instead.
 */
export function nearDisciplineIds(id: string, set?: PackSet): readonly string[] {
  const want = id.trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (!want) return [];
  const t = table(set);
  const scored: { id: string; score: number; order: number }[] = [];
  writableDisciplineIds(set).forEach((candidate, order) => {
    if (candidate === id) return;
    const label = t.byId.get(candidate)?.label.trim().toLowerCase().replace(/[\s-]+/g, "_");
    const tail = candidate.split(/[.:]/).pop() ?? candidate;
    let best = Infinity;
    for (const key of new Set([candidate, tail, ...(label ? [label] : [])])) {
      if (key === want) {
        best = 0;
        break;
      }
      const d = editDistance(want, key, { adjacentSwaps: true });
      const shorter = Math.min(want.length, key.length);
      const prefix = commonPrefix(want, key);
      const sameStem = shorter >= 4 && (key.startsWith(want) || want.startsWith(key) || prefix >= Math.max(4, shorter - 3));
      if (d <= Math.max(1, Math.floor(want.length / 4)) || sameStem) best = Math.min(best, d);
    }
    if (best < Infinity) scored.push({ id: candidate, score: best, order });
  });
  return scored
    .sort((a, b) => a.score - b.score || a.order - b.order)
    .slice(0, 3)
    .map((s) => s.id);
}

/** " Did you mean "structure"?" or "", for the end of a refusal. */
function didYouMean(id: string, set?: PackSet): string {
  const near = nearDisciplineIds(id, set);
  return near.length === 0 ? "" : ` Did you mean ${near.map((n) => `"${n}"`).join(" or ")}?`;
}

/** List ids the current model accepts at the end of a refusal. */
function writableList(set?: PackSet): string {
  return ` Disciplines here: ${writableDisciplineIds(set).join(", ")}`;
}

/**
 * Why a writer may not store `id` on this model, in plain words, or null when
 * it may. The six frozen ids always pass; any other id must be registered in
 * the set in force. A refusal names where the discipline would come from; a
 * plain id this model doesn't know also names the closest ids and lists the
 * ones it may store. The kernel never stores a near match in its place.
 */
export function disciplineWriteProblem(id: string, set?: PackSet): string | null {
  if (FROZEN.has(id) || isRegisteredDiscipline(id, set)) return null;
  if (!isRegistryIdShape(id)) return `"${id}" isn't a discipline id (lower case letters, digits, _ . :).${didYouMean(id, set)}${writableList(set)}`;
  const words = rawRegistryWords(id);
  if (id.startsWith("firm:")) return `${words} isn't a discipline in this model's firm library. Add it in Settings › MutinyBIM library › Disciplines first`;
  const dot = id.indexOf(".");
  if (dot > 0) return `${words} comes from the ${id.slice(0, dot)} add-on, which this model doesn't use. Turn that add-on on for this model first`;
  return `${words} ("${id}") isn't a discipline this model knows.${didYouMean(id, set)}${writableList(set)}`;
}
