import type { BimElement, ElementId } from "../types";
import { catalogEntryRow } from "./entry-point";
import { catalogKey } from "./key";
import { catalogEntryName } from "./model";

/**
 * Which of `among` name the catalog record `record`, by its type's own row: what `delete_catalog_entry` refuses over.
 * Give it the records in question, never a whole model. Empty for any other record, and for a type nothing names.
 */
export function catalogRecordUses(record: BimElement | null | undefined, among: Readonly<Record<string, BimElement>>): ElementId[] {
  if (record?.kind !== "service_catalog") return [];
  const references = catalogEntryRow(record.entry.type)?.references;
  // A row may look the record up to read a use of it.
  if (!references) return [];
  const elements = among[record.id] === record ? among : { ...among, [record.id]: record };
  return references.find(elements, catalogKey(catalogEntryName(record.entry))).map((use) => use.id);
}
