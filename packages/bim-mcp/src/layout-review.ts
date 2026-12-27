// SPDX-License-Identifier: Apache-2.0
import { reviewLayouts, type LayoutReview, type ModelState } from "@permitzip/bim-kernel";

function difference(row: LayoutReview) {
  return Math.abs((row.actual ?? 0) - (row.expected ?? 0));
}

function changed(row: LayoutReview, previous: LayoutReview | undefined) {
  return (
    !previous ||
    row.state !== previous.state ||
    row.actual !== previous.actual ||
    row.expected !== previous.expected ||
    JSON.stringify(row.missingUses) !== JSON.stringify(previous.missingUses)
  );
}

function detail(row: LayoutReview) {
  return { ...row, uses: row.uses?.slice(0, 6), missingUses: row.missingUses?.slice(0, 6) };
}

/** Do not let older warnings bury a newly lost use in a large building. */
export function summarizeLayouts(rows: readonly LayoutReview[], before?: ReadonlyMap<string, LayoutReview>) {
  const warnings = rows
    .filter((row) => row.state !== "matches")
    .map((row) => ({ row, affected: !!before && changed(row, before.get(row.decisionId)) }))
    .sort((a, b) => Number(b.affected) - Number(a.affected) || difference(b.row) - difference(a.row));
  const matches = rows.filter((row) => row.state === "matches");
  const remaining = [...warnings.slice(12).map((w) => w.row), ...matches.slice(12)];
  return {
    coverage: rows.length ? "recorded_scopes_only" : "no_layout_record",
    hint: "Check current client feedback, prior issues and markups before designing. Flag differences and explain proposed exceptions. A missing review is not approval.",
    total: rows.length,
    warning_count: warnings.length,
    ...(before ? { changed_warning_count: warnings.filter((w) => w.affected).length } : {}),
    warnings: warnings.slice(0, 12).map(({ row, affected }) => ({
      ...detail(row),
      ...(affected ? { changed_in_preview: true } : {}),
    })),
    reviewed: matches.slice(0, 12).map(detail),
    ...(remaining.length
      ? {
          additional_scopes: remaining.slice(0, 40).map(({ decisionId, room, label, expected, actual, state }) => ({
            decisionId, room, label, expected, actual, state,
          })),
          more: "Read all applicable client.layout.v1 records with ctx.decisions.query. Only the first 40 additional scopes are listed.",
        }
      : {}),
  };
}

/** The same advisory applies before design and after direct script edits, including deletions. */
export function layoutBrief(model: ModelState, partial = false, before?: ModelState) {
  if (partial) return { coverage: "partial", hint: "Read the whole model before comparing client layouts." };
  const rows = [...reviewLayouts(model).values()];
  // An empty preview still needs to distinguish missing history from a match.
  // Leave general guidance and empty lists in the model summary.
  if (before && !rows.length) return { coverage: "no_layout_record" };
  return summarizeLayouts(rows, before ? reviewLayouts(before) : undefined);
}
