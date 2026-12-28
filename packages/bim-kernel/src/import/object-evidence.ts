import { elementValues, isLiveElement } from "../store";
import type { ModelState } from "../types";
import type { ImportObjectEvidenceRow, ImportProduct } from "./types";

/** Per outcome, so a long list of conversions can't crowd the other reasons out of a receipt. */
export const IMPORT_OBJECT_EVIDENCE_PER_OUTCOME = 60;

/** Bound text added to the report. Never truncate an identifier and present it as the original. */
export function evidenceText(text: string, limit: number): string {
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
}

/** Uses the identifier unchanged even for a nonstandard source. Very long identifiers are counted but not shown. */
export function recordImportObjectEvidence<T extends ImportObjectEvidenceRow>(rows: T[], identity: Pick<ImportProduct, "sourceId" | "entity" | "name" | "writtenEntity">, result: Omit<T, "sourceId" | "entity" | "name">): void {
  if (rows.length >= IMPORT_OBJECT_EVIDENCE_PER_OUTCOME || identity.sourceId.length > 128) return;
  rows.push({
    ...result,
    sourceId: identity.sourceId,
    entity: evidenceText(identity.writtenEntity ?? identity.entity, 120),
    name: identity.name === null ? null : evidenceText(identity.name, 120),
    ...("reason" in result && typeof result.reason === "string" ? { reason: evidenceText(result.reason, 360) } : {}),
  } as T);
}

/** A source id must identify one live record in this file version before the receipt can attribute its relationships. */
export function ambiguousImportSourceIds(elements: ModelState["elements"], version: string, duplicates?: readonly string[]): ReadonlySet<string> {
  const ambiguous = new Set(duplicates);
  const seen = new Set<string>();
  for (const element of elementValues(elements)) {
    if (!isLiveElement(element) || !("provenance" in element) || element.provenance?.source !== version) continue;
    const id = element.provenance.ifcGlobalId;
    if (!id) continue;
    if (seen.has(id)) ambiguous.add(id);
    else seen.add(id);
  }
  return ambiguous;
}
