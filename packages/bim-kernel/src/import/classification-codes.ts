import { CLASSIFICATION_CODE_MAX, CLASSIFICATION_SYSTEM_ID, CLASSIFICATION_SYSTEM_ID_MAX, takesClassification } from "../classification/commands";
import { classificationTable } from "../classification/registry";
import { storedClassification } from "../classification/resolve";
import type { ClassificationAssignment } from "../qto/types";
import type { BimElement, ElementId } from "../types";
import { shortHash } from "./short-hash";
import type { ImportClassificationLeftOut, ImportClassificationRef, ImportClassificationReport, ImportProduct } from "./types";

/**
 * Classification codes from an IFC file (#2145). Each converted element stores the codes the file ties to it, its own
 * first, then its type object's for every code list it doesn't code itself (`resolve.ts` reads them back the same
 * way). The types an import lands on are the model's own, so a type's codes are stored on each of its elements.
 *
 * A code is stored exactly as the file writes it, under a list named from the file's `IfcClassification`
 * (`importedClassificationSystem`). Nothing is guessed or looked up, and no title is stored. A code that can't be
 * stored is named in the report with the reason: it stays in the linked file.
 */

/** Codes left out that a report names one by one; the rest are counted. */
export const IMPORT_CLASSIFICATION_LEFT_OUT_NAMED = 20;
/** Code lists one report note names before "and N more". */
const LISTS_NAMED = 5;
/** Codes left out that one report note names before "and N more". */
const LEFT_OUT_IN_NOTE = 3;
/** Lists named from a file's own words go under this prefix. */
const IMPORTED_PREFIX = "ifc:";

/**
 * The code list id a file's `IfcClassification` name is stored under: the name itself when it is already a list id
 * (`firm:csi_2018`, as an export writes a list no add-on loads), the id of a loaded list whose name it is (`Firm cost
 * codes`), or else `ifc:` and the name in lower case with every other character run as one `_` (`MasterFormat 2018`
 * becomes `ifc:masterformat_2018`). Names that differ only in case or punctuation share a list.
 */
export function importedClassificationSystem(name: string): string {
  const written = name.trim();
  if (written.length <= CLASSIFICATION_SYSTEM_ID_MAX && CLASSIFICATION_SYSTEM_ID.test(written)) return written;
  const lower = written.toLowerCase();
  for (const def of classificationTable().systems) if (def.label.trim().toLowerCase() === lower) return def.id;
  const slug = written.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  if (slug === "") return `${IMPORTED_PREFIX}list_${shortHash(written)}`;
  const limit = CLASSIFICATION_SYSTEM_ID_MAX - IMPORTED_PREFIX.length;
  // Preserve differences after the length limit (e.g. a list's edition at the end of a long name).
  const suffix = slug.length > limit ? `_${shortHash(slug)}` : "";
  return `${IMPORTED_PREFIX}${slug.slice(0, limit - suffix.length)}${suffix}`;
}

function ifcGlobalIdOf(r: BimElement): string | undefined {
  if (!("provenance" in r)) return undefined;
  const id: unknown = r.provenance?.ifcGlobalId;
  return typeof id === "string" ? id : undefined;
}

function counted(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

export interface ImportedClassification {
  readonly report: ImportClassificationReport;
  /** Sentences for the report's notes. */
  readonly notes: readonly string[];
}

/**
 * Store each converted product's codes on the record it became, in `records` (replaced in place). Null when no product
 * carries a code. `blocked`: the destination can't store codes yet, said in words; every code is left out with it.
 */
export function storeImportedClassification(input: {
  readonly records: BimElement[];
  readonly products: readonly ImportProduct[];
  readonly converted: ReadonlyMap<string, ElementId>;
  readonly sharedIds: ReadonlySet<string>;
  readonly blocked?: string;
}): ImportedClassification | null {
  const coded = input.products.filter((p) => (p.classifications?.own.length ?? 0) + (p.classifications?.type.length ?? 0) > 0);
  if (coded.length === 0) return null;
  const at = new Map<string, number>();
  input.records.forEach((r, i) => at.set(r.id, i));
  const leftOutCodes: ImportClassificationLeftOut[] = [];
  let leftOut = 0;
  const leave = (sourceId: string, ref: ImportClassificationRef, reason: string) => {
    leftOut++;
    if (leftOutCodes.length < IMPORT_CLASSIFICATION_LEFT_OUT_NAMED) leftOutCodes.push({ sourceId, list: ref.system, code: ref.code, reason });
  };
  const lists = new Map<string, { name: string; system: string; codes: number }>();
  const systemIds = new Map<string, string>();
  let stored = 0;
  let elements = 0;
  for (const product of coded) {
    const own = product.classifications?.own ?? [];
    const type = product.classifications?.type ?? [];
    const all = (reason: string) => {
      for (const ref of [...own, ...type]) leave(product.sourceId, ref, reason);
    };
    if (input.blocked) {
      all(input.blocked);
      continue;
    }
    const id = input.converted.get(product.sourceId);
    const index = id === undefined || input.sharedIds.has(product.sourceId) ? undefined : at.get(id);
    const record = index === undefined ? undefined : input.records[index];
    if (index === undefined || !record) {
      all("it stays in the linked model");
      continue;
    }
    if (ifcGlobalIdOf(record) !== product.sourceId) {
      all(`it came in as part of ${record.id}`);
      continue;
    }
    if (!takesClassification(record)) {
      all(`a ${record.kind.replace(/_/g, " ")} doesn't take a code`);
      continue;
    }
    const kept = storedClassification(record);
    const chosen = new Map<string, { code: string; from: "own" | "type"; name: string }>();
    for (const c of kept) chosen.set(c.system, { code: c.code, from: "own", name: c.system });
    const take = (ref: ImportClassificationRef, from: "own" | "type") => {
      if (ref.system === null) return leave(product.sourceId, ref, "the file names no code list for it");
      if (ref.code.length > CLASSIFICATION_CODE_MAX) return leave(product.sourceId, ref, `it is longer than ${CLASSIFICATION_CODE_MAX} characters`);
      let system = systemIds.get(ref.system);
      if (system === undefined) {
        system = importedClassificationSystem(ref.system);
        systemIds.set(ref.system, system);
      }
      const have = chosen.get(system);
      if (!have) return void chosen.set(system, { code: ref.code, from, name: ref.system });
      if (have.code === ref.code) return;
      if (have.from === "own" && from === "type") return leave(product.sourceId, ref, `its own code ${have.code} in that list wins over its type's`);
      return leave(product.sourceId, ref, `it already has ${have.code} in that list, and an element keeps one code a list`);
    };
    for (const ref of own) take(ref, "own");
    for (const ref of type) take(ref, "type");
    const added = [...chosen].filter(([system]) => !kept.some((c) => c.system === system));
    if (added.length === 0) continue;
    const codes: ClassificationAssignment[] = [...kept, ...added.map(([system, c]) => ({ system, code: c.code }))];
    input.records[index] = { ...record, classification: codes } as BimElement;
    stored += added.length;
    elements++;
    for (const [system, c] of added) {
      const key = `${system}\u0000${c.name}`;
      const list = lists.get(key);
      if (list) list.codes++;
      else lists.set(key, { name: c.name, system, codes: 1 });
    }
  }
  const listed = [...lists.values()].sort((a, b) => (a.system < b.system ? -1 : a.system > b.system ? 1 : a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const notes: string[] = [];
  if (stored > 0) {
    const named = listed.slice(0, LISTS_NAMED).map((l) => (l.name === l.system ? l.system : `"${l.name}" as ${l.system}`));
    const more = listed.length > LISTS_NAMED ? `, and ${listed.length - LISTS_NAMED} more` : "";
    notes.push(`Stored ${counted(stored, "classification code", "classification codes")} on ${counted(elements, "element", "elements")}, in ${named.join(", ")}${more}.`);
  }
  if (leftOut > 0) {
    const named = leftOutCodes.slice(0, LEFT_OUT_IN_NOTE).map((c) => `${c.code} on ${c.sourceId} (${c.reason})`);
    const more = leftOut > named.length ? `, and ${leftOut - named.length} more` : "";
    notes.push(`Left ${counted(leftOut, "classification code", "classification codes")} in the linked file: ${named.join("; ")}${more}.`);
  }
  return { report: { stored, elements, lists: listed, leftOut, leftOutCodes }, notes };
}
