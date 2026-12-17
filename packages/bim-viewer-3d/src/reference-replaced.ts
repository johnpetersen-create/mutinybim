import { elementEntries, type ModelState } from "@permitzip/bim-kernel";

/**
 * Linked elements the open model already has its own element for. A
 * conversion ("Propose changes") lands each linked element as an element of
 * ours that remembers where it came from: `provenance.ifcGlobalId` with
 * `provenance.source`, the linked model version it was read from. While that
 * element is in the model, the linked model's copy is drawn under it, so the
 * viewer hides the copy: nothing shows twice.
 *
 * Only what is in the model now counts. Delete the converted element and the
 * linked one shows again; undo the delete and it hides again. A model without
 * converted elements (Main before a merge, any other branch) shows the whole
 * linked model.
 *
 * Matched by GlobalId in every linked model, because a GlobalId names one
 * object and stays the same across the file's versions: a new version keeps
 * hiding what was converted from the old one.
 */
export function replacedGlobalIds(model: ModelState): ReadonlySet<string> {
  const ids = new Set<string>();
  for (const [, el] of elementEntries(model.elements)) {
    if ("deleted" in el && el.deleted) continue;
    const provenance: unknown = Reflect.get(el, "provenance");
    if (typeof provenance !== "object" || provenance === null) continue;
    const globalId: unknown = Reflect.get(provenance, "ifcGlobalId");
    const source: unknown = Reflect.get(provenance, "source");
    if (typeof globalId === "string" && globalId !== "" && typeof source === "string" && source !== "") ids.add(globalId);
  }
  return ids;
}

export function sameIdSet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a === b) return true;
  if (a.size !== b.size) return false;
  for (const id of a) if (!b.has(id)) return false;
  return true;
}
