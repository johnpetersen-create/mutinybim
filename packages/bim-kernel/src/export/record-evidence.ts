/** The optional IFC report stays small even when the file contains a large model. */
export const MAX_EXPORT_RECORD_EVIDENCE_IDS = 32;

export function exportRecordEvidenceIds(value: unknown): readonly string[] {
  const ids: readonly unknown[] = Array.isArray(value) ? value : [];
  const message = "IFC record evidence needs 1 to 32 exact record IDs, at most 200 characters each.";
  if (!ids.length || ids.length > MAX_EXPORT_RECORD_EVIDENCE_IDS) throw new Error(message);
  const unique = new Set<string>();
  for (const id of ids) {
    if (typeof id !== "string" || !id || id.length > 200 || id.trim() !== id) throw new Error(message);
    unique.add(id);
  }
  return [...unique];
}

export type ExportRecordEvidenceRow =
  | { readonly id: string; readonly state: "checked"; readonly globalId: string }
  | { readonly id: string; readonly state: "not_checked" | "not_found" | "not_read" | "unsupported"; readonly reason: string };

/** Evidence of a record's own output identifier, not schema, geometry, property or relationship fidelity. */
export interface ExportRecordEvidence {
  readonly modelId: string;
  readonly revision: number;
  /** One row per requested ID, in request order. Records not named are not reported. */
  readonly rows: readonly ExportRecordEvidenceRow[];
}
