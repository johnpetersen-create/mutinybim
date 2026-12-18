import { storedField } from "../kinds";
import { defineExtensionPoint } from "../packs/contract";
import { activePackSet } from "../packs/scope";
import type { BimElement } from "../types";

/**
 * Records that describe the site as found (a parcel, an easement, existing
 * ground) exist before any construction phase. A row names an element kind
 * and a stored field whose values mark such a record. A new record that
 * matches and names no phase is created in the model's first phase instead
 * of the active one (`stampNewElements`), so a view of any later phase still
 * draws it: inserting "Phase 1" after Existing no longer hides the parcel
 * boundary or the existing contours (#5). Data only: the kernel names no
 * trade; the add-on that owns the kind or value contributes the row.
 */
export interface ExistingConditionsRow {
  /** `<pack>.<name>`. */
  readonly id: string;
  /** In words ("Parcels and easements"). */
  readonly label: string;
  /** The element kind (`zone`, a pack kind). */
  readonly kind: string;
  /** The stored field read on that kind (`purpose`, `role`). */
  readonly field: string;
  /** Values of that field that mark existing conditions. */
  readonly values: readonly string[];
}

export const EXISTING_CONDITIONS_POINT = defineExtensionPoint<ExistingConditionsRow>({
  id: "kernel.existing_conditions",
  version: 1,
  label: "Existing conditions",
  idOf: (r) => r.id,
});

/** Problems with one row, for the pack conformance suite. */
export function existingConditionsRowProblems(row: ExistingConditionsRow): string[] {
  const out: string[] = [];
  if (!row.label.trim()) out.push(`existing-conditions row ${row.id} has no label`);
  if (!row.kind.trim()) out.push(`existing-conditions row ${row.id} names no element kind`);
  if (!row.field.trim()) out.push(`existing-conditions row ${row.id} names no field`);
  if (row.values.length === 0 || row.values.some((v) => !v.trim())) out.push(`existing-conditions row ${row.id} needs one or more values`);
  return out;
}

type Test = (el: BimElement) => boolean;
const tests = new WeakMap<readonly ExistingConditionsRow[], Test | null>();

/** Whether a record is existing conditions under the active add-ons; null when no add-on names any (the common case: nothing to check). */
export function existingConditionsTest(): Test | null {
  const rows = activePackSet().items(EXISTING_CONDITIONS_POINT);
  if (rows.length === 0) return null;
  const hit = tests.get(rows);
  if (hit !== undefined) return hit;
  const byKind = new Map<string, Array<{ readonly field: string; readonly values: ReadonlySet<string> }>>();
  for (const r of rows) {
    const list = byKind.get(r.kind) ?? [];
    list.push({ field: r.field, values: new Set(r.values) });
    byKind.set(r.kind, list);
  }
  const test: Test = (el) => {
    const list = byKind.get(el.kind);
    if (!list) return false;
    for (const { field, values } of list) {
      const v = storedField(el, field);
      if (typeof v === "string" && values.has(v)) return true;
    }
    return false;
  };
  tests.set(rows, test);
  return test;
}
