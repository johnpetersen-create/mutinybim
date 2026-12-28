import type { ExecuteOk } from "../command-core";
import type { BimElement, ElementId, ModelState } from "../types";
import type { PartTypeDefinition } from "../parts";
import { parseContentDigest } from "../authorship/canonical";
import { draftElements, elementsOfKind } from "../store";
import { MESH_FILE_KIND, meshFileDigestsIn, meshFileIdsOf, meshFileNamed, meshFileRecord, type StoredFileInfo } from "./mesh-file";
import { visualFileIn } from "./visual-file";

/**
 * Part types that come with a stored file the model doesn't have yet, such as one from a library. A script can name
 * any file but can't bring it in: only the server that decides the edit can (`refuseWrittenMeshFiles`). So the server
 * looks at which files an edit would bring (`filesToBring`), keeps the ones it offers beside the model, and hands
 * their descriptions to the edit (`CommandContext.storedFiles`), which then writes their records with everything else:
 * one save, one step to undo.
 */

const definitionOf = (value: unknown): PartTypeDefinition | null => {
  if (typeof value !== "object" || value === null) return null;
  const model: unknown = Reflect.get(value, "model"), look: unknown = Reflect.get(value, "visualAsset");
  const modeled = typeof model === "object" && model !== null && Array.isArray(Reflect.get(model, "features"));
  return modeled || (typeof look === "object" && look !== null) ? (value as PartTypeDefinition) : null;
};

/** The part types an edit carries: the one a placed part comes with, those a list saves, and those of each step of a batch. */
function* definitionsIn(command: object): Generator<PartTypeDefinition> {
  for (const value of Object.values(command) as unknown[]) {
    const own = definitionOf(value);
    if (own) yield own;
    if (typeof value !== "object" || value === null) continue;
    for (const item of Array.isArray(value) ? (value as unknown[]) : [value]) {
      if (typeof item !== "object" || item === null) continue;
      if (typeof Reflect.get(item, "type") === "string") yield* definitionsIn(item);
      else for (const key of ["definition", "partType"]) {
        const inside = definitionOf(Reflect.get(item, key));
        if (inside) yield inside;
      }
    }
  }
}

/** The stored files the part types in an edit are drawn from, by digest, each once. An edit that carries no part type costs next to nothing. */
export function filesNamedIn(command: object): readonly string[] {
  return [...new Set([...definitionsIn(command)].flatMap((def) => meshFileDigestsIn(def)))];
}

/**
 * Where the detailed looks in an edit say they come from, by the digest of the file. Whoever wrote the edit wrote it, so
 * a server may only take one as a name for something it keeps itself, and never fetch it. Two parts may give one digest
 * and different addresses, and only one of them be right.
 */
export function lookAddressesIn(command: object): ReadonlyMap<string, readonly string[]> {
  const named = new Map<string, string[]>();
  for (const def of definitionsIn(command)) {
    const digest = visualFileIn(def), uri = def.visualAsset?.uri;
    if (digest === null || uri === undefined) continue;
    const own = named.get(digest);
    if (!own) named.set(digest, [uri]);
    else if (!own.includes(uri)) own.push(uri);
  }
  return named;
}

/** Those of them the model has no record of. */
export function filesToBring(model: Pick<ModelState, "elements">, named: readonly string[]): readonly string[] {
  return named.filter((digest) => parseContentDigest(digest) !== null && meshFileNamed(model.elements, digest) === null);
}

/** The edit with a record for each file its part types name that the model lacks and the server has put beside it. */
export function withBroughtFiles(result: ExecuteOk, files: ReadonlyMap<string, StoredFileInfo>): ExecuteOk {
  const { model, changedIds } = result;
  const wanted = new Set(changedIds.flatMap((id) => {
    const el = model.elements[id];
    return el?.kind === "part_type" ? meshFileDigestsIn(el.definition) : [];
  }));
  const records = filesToBring(model, [...wanted]).flatMap((digest) => {
    const info = files.get(digest);
    return info ? [meshFileRecord(info)] : [];
  });
  if (records.length === 0) return result;
  const elements = draftElements(model.elements);
  const ids: ElementId[] = [];
  for (const record of records) {
    // A new record: nothing else in a model has an id made from a file's digest.
    elements[record.id] = record;
    ids.push(record.id);
  }
  return { ...result, model: { ...model, elements }, changedIds: [...changedIds, ...ids] };
}

/**
 * Which of these records, about to go, stay: a stored file's, while a part type left in the model is drawn from it. The
 * edit that brought a file may be undone, or discarded from a branch, after somebody made another type of it.
 */
export function fileRecordsStillNamed(before: ModelState["elements"], after: Readonly<Record<string, BimElement>>, going: Iterable<ElementId>): readonly ElementId[] {
  const files = new Set<ElementId>();
  for (const id of going) if (String(before[id]?.kind) === MESH_FILE_KIND) files.add(id);
  if (files.size === 0) return [];
  return [...new Set(elementsOfKind(after, "part_type").flatMap((type) => meshFileIdsOf(type.definition).filter((id) => files.has(id))))];
}
