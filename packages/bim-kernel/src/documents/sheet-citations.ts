// SPDX-License-Identifier: Apache-2.0
import { sheetReferenceKey } from "../commands/views";
import { paramValue } from "../parts";
import { elementsOfKind, isLiveElement } from "../store";
import type { ModelState } from "../types";

/** Match a full suffix so a sheet ending in A does not swallow Appendix. */
function shadows(keys: Set<string>, tail: string): boolean {
  for (const key of keys) {
    if (tail.slice(0, key.length).toLowerCase() !== key) continue;
    if (/^(?:$|[\s,;:)]|[.!?](?=\s|$))/.test(tail.slice(key.length))) return true;
  }
  return false;
}

/** Only explicit citations in editable instance text. A bare number can be a mark or a size. */
export function sheetCitationUpdates(model: ModelState, sheetId: string, number: string) {
  const sheet = model.elements[sheetId];
  const updates: { id: string; values: Record<string, string> }[] = [];
  if (sheet?.kind !== "sheet" || sheet.deleted || sheet.number.trim() === number.trim()) return updates;
  const literal = sheet.number.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (!literal) return updates;
  const oldKey = sheetReferenceKey(sheet.number);
  const newKey = sheetReferenceKey(number);
  const oldSuffixes = new Set<string>();
  const newSuffixes = new Set<string>();
  for (const other of elementsOfKind(model.elements, "sheet")) {
    if (other.deleted || other.id === sheetId) continue;
    const key = sheetReferenceKey(other.number);
    if (key === oldKey) return updates;
    if (key.startsWith(oldKey)) oldSuffixes.add(key.slice(oldKey.length));
    if (key.length > newKey.length && key.startsWith(newKey)) newSuffixes.add(key.slice(newKey.length));
  }
  // A suffix, decimal or detail path may identify a different drawing.
  const citation = new RegExp(`(\\bsheet\\s+)${literal}(?=$|[\\s,;:)]|[.!?](?=\\s|$))|(\\bsee\\s+)${literal}(?=\\s+notes?\\b)`, "gi");
  for (const part of elementsOfKind(model.elements, "part")) {
    const type = model.elements[part.typeId];
    if (!isLiveElement(type) || type.kind !== "part_type") continue;
    const values: Record<string, string> = {};
    for (const param of type.definition.instanceParams) {
      if (param.kind !== "text" || param.formula) continue;
      const value = paramValue(type.definition, part.values, param.name);
      if (typeof value !== "string") continue;
      const next = value.replace(citation, (match: string, sheetPrefix: string | undefined, seePrefix: string, offset: number) => {
        const tail = value.slice(offset + match.length);
        if (shadows(oldSuffixes, tail)) return match;
        if (shadows(newSuffixes, tail)) {
          throw new Error("Renumbering would point a note at another live sheet. Clarify the citation first.");
        }
        return (sheetPrefix ?? seePrefix) + number.trim();
      });
      if (next !== value) values[param.name] = next;
    }
    if (Object.keys(values).length) updates.push({ id: part.id, values });
  }
  return updates.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}
