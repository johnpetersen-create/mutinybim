import type { ImportClassificationRef } from "@permitzip/bim-kernel";
import { refs, str } from "./step-values";
import type { ReadEntity, StepFile, StepToken } from "../read";

/**
 * Classification codes the file ties to objects (#2145): every `IfcRelAssociatesClassification` whose classification
 * is an `IfcClassificationReference`, by the objects it names (occurrences and type objects alike), in file order.
 *
 * A code is the reference's Identification (IFC2X3: ItemReference), or its Name when the file gives no
 * identification. Its list is the `IfcClassification` the reference sits in, followed up through parent references,
 * named as the file writes it. Nothing is guessed: a reference with no code is skipped, one in no list keeps a null
 * list name for the planner to name in its report.
 */

/** Parent references followed up to the list, at most: a deeper (or looping) chain names no list. */
const MAX_DEPTH = 32;

/** The name of the `IfcClassification` a reference sits in, as written; null when the file names none. */
function listName(file: StepFile, reference: ReadEntity): string | null {
  let at: ReadEntity | undefined = reference;
  for (let depth = 0; at && depth < MAX_DEPTH; depth++) {
    const source: StepToken | undefined = at.args[3];
    const next: ReadEntity | undefined = source?.kind === "ref" ? file.entities.get(source.id) : undefined;
    if (!next) return null;
    // IfcClassification: Source, Edition, EditionDate, Name, ... (the same place in IFC2X3 and IFC4).
    if (next.type === "IFCCLASSIFICATION") return str(next.args[3])?.trim() || null;
    if (next.type !== "IFCCLASSIFICATIONREFERENCE") return null;
    at = next;
  }
  return null;
}

/** One code as the file writes it, or null when the reference holds none. */
function codeOf(file: StepFile, reference: ReadEntity): ImportClassificationRef | null {
  // IfcClassificationReference: Location, Identification (IFC2X3: ItemReference), Name, ReferencedSource, ...
  const code = (str(reference.args[1])?.trim() || str(reference.args[2])?.trim()) ?? "";
  if (code === "") return null;
  return { system: listName(file, reference), code };
}

/** Each object's codes (by STEP id), in the order the file ties them. */
export function classificationRefsByObject(file: StepFile, relations: readonly ReadEntity[]): Map<number, ImportClassificationRef[]> {
  const out = new Map<number, ImportClassificationRef[]>();
  const codes = new Map<number, ImportClassificationRef | null>();
  // Duplicate associations and separate references naming the same code count once, in file order.
  const seen = new Map<number, Set<ImportClassificationRef>>();
  const interned = new Map<string | null, Map<string, ImportClassificationRef>>();
  for (const rel of relations) {
    // IfcRelAssociatesClassification: GlobalId, OwnerHistory, Name, Description, RelatedObjects, RelatingClassification.
    const target = rel.args[5]?.kind === "ref" ? rel.args[5].id : undefined;
    if (target === undefined) continue;
    let code = codes.get(target);
    if (code === undefined) {
      const reference = file.entities.get(target);
      code = reference?.type === "IFCCLASSIFICATIONREFERENCE" ? codeOf(file, reference) : null;
      if (code) {
        let list = interned.get(code.system);
        if (!list) interned.set(code.system, (list = new Map<string, ImportClassificationRef>()));
        const existing = list.get(code.code);
        if (existing) code = existing;
        else list.set(code.code, code);
      }
      codes.set(target, code);
    }
    if (!code) continue;
    for (const object of refs(rel.args[4])) {
      const list = seen.get(object);
      if (!list) seen.set(object, new Set([code]));
      else list.add(code);
    }
  }
  for (const [id, list] of seen) out.set(id, [...list]);
  return out;
}
