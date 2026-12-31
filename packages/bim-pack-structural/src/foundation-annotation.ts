import { type BimElement, type ModelState } from "@permitzip/bim-kernel";
import { frameSupportsOf, sectionNameOf, type FrameFooting } from "./frame";
import { foundationCandidates, foundationPad } from "./load-path";

/**
 * Which footing a column stands on, and what the column's own key says.
 *
 * Which footing a column stands on:
 * 1. the footing the engineer named on the column (`struct.footing`, an element id), when it exists; else
 * 2. the unique supporting pad, directly or through a pedestal, by the load path’s bearing test, or
 * 3. no answer: "none" when nothing is under it, "ambiguous" when two or more footings qualify. Proximity alone
 *    is never enough, and an ambiguous column is left for a person to settle.
 *
 * The footing prints its own key off its own edge, so the column's key never repeats it.
 */

export type FootingChoice =
  | { readonly kind: "ok"; readonly footingId: string; readonly how: "named" | "geometry" }
  | { readonly kind: "none" }
  | { readonly kind: "ambiguous"; readonly candidateIds: readonly string[] }
  | { readonly kind: "named_missing"; readonly name: string };

const own = (el: BimElement, key: string): unknown => (el as { readonly values?: Readonly<Record<string, unknown>> }).values?.[key];
const textOf = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

/** The footings that could be under a column by the load path's own test. */
export function footingCandidates(model: Pick<ModelState, "elements">, columnId: string): readonly FrameFooting[] {
  const supports = frameSupportsOf(model);
  const col = supports.columnById.get(columnId);
  if (!col) return [];
  return foundationCandidates(supports.footings, col, model);
}

export function footingFor(model: Pick<ModelState, "elements">, column: BimElement): FootingChoice {
  const named = textOf(own(column, "struct.footing"));
  if (named) {
    const f = model.elements[named];
    return f?.kind === "component" && !("deleted" in f && f.deleted) && foundationPad(frameSupportsOf(model).footings, named) ? { kind: "ok", footingId: named, how: "named" } : { kind: "named_missing", name: named };
  }
  const found = footingCandidates(model, column.id);
  if (found.length === 1 && found[0]) return { kind: "ok", footingId: found[0].id, how: "geometry" };
  if (found.length > 1) return { kind: "ambiguous", candidateIds: found.map((f) => f.id) };
  return { kind: "none" };
}

/**
 * A column key's two lines: its section, then its base plate mark with any comment typed for it (`BP9 - 65 KSI`). The
 * comment is the column's grade note, then its foundation note; without a base plate the comment stands alone. A size
 * prints only when no mark was given: a marked plate has its size in the base plate schedule.
 */
export function columnKeyLines(elements: ModelState["elements"], column: BimElement): { readonly section: string; readonly plate: string } {
  const plate = textOf(own(column, "struct.base_plate")) || textOf(own(column, "struct.base_plate_size"));
  return { section: sectionNameOf(elements, column) ?? "", plate: [plate, textOf(own(column, "struct.grade_note")), textOf(own(column, "struct.base_note"))].filter(Boolean).join(" - ") };
}
