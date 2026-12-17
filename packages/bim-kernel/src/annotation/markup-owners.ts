import { elementsOfKind } from "../store";
import type { ModelState } from "../types";
import type { MarkupStatus } from "./markups";

export interface OrphanedMarkup {
  readonly code: "orphaned_markup";
  readonly markupId: string;
  readonly ownerId: string;
  readonly status: MarkupStatus;
  readonly reason: "missing" | "deleted" | "not_sheet";
  readonly elementIds: readonly string[];
  readonly message: string;
}

/**
 * Advisory only. An incomplete inventory cannot distinguish an unloaded sheet
 * from a missing one. Use the kind index because old snapshots can lack document partitions.
 * Keep the original note and review history out of diagnostics and untouched.
 */
export function orphanedMarkups(model: ModelState, coverage: "whole-model" | "visible-slice"): readonly OrphanedMarkup[] {
  if (coverage !== "whole-model") return [];
  const out: OrphanedMarkup[] = [];
  for (const item of elementsOfKind(model.elements, "drawing_item")) {
    if (item.deleted || item.shape !== "markup") continue;
    const { ownerId } = item;
    const owner = model.elements[ownerId];
    if (owner?.kind === "sheet" && !owner.deleted) continue;
    const reason = !owner ? "missing" : owner.kind === "sheet" ? "deleted" : "not_sheet";
    const status = item.markup?.status ?? "open";
    const cause = reason === "not_sheet" ? "is not a sheet" : "is " + reason;
    out.push({
      code: "orphaned_markup", markupId: item.id, ownerId, status, reason, elementIds: [item.id, ownerId],
      message: `Review markup ${item.id} (${status}) cannot print because owner ${ownerId} ${cause}. Review the original sheet before issuing.`,
    });
  }
  return out;
}

/** Keep notices short even on large sets. Full details are available through validation. */
export function markupOwnerWarning(findings: readonly OrphanedMarkup[]): string {
  const first = findings[0];
  if (!first) return "";
  return first.message + (findings.length > 1 ? ` ${findings.length - 1} more omitted. Run markups.orphaned(ctx) for the full list.` : "");
}
