// SPDX-License-Identifier: Apache-2.0
import type { planReconciliation } from "@permitzip/bim-kernel";
import type { reconciliationValuesSchema, ReconciliationRequest } from "./reconciliation";
import type { z } from "zod";

type Row = ReturnType<typeof planReconciliation>["rows"][number];
type Focus = NonNullable<ReconciliationRequest["focus"]>;
type Options = Pick<z.infer<typeof reconciliationValuesSchema>, "offset" | "limit" | "state" | "kind" | "query" | "focus">;

// A proposed match can differ before a baseline exists. Only a change on both sides of an
// accepted baseline is a conflict. Reference drawings can also carry such conflicts.
function hints(row: Row): Focus[] {
  const result: Focus[] = [];
  if (row.state === "conflict") result.push("conflicts");
  if (row.caution) result.push("reference-only");
  else if (row.state === "local edits" || row.state === "updated" ||
    (row.state === "match" && row.differences.length)) result.push("edits");
  if (row.dependencies.length) result.push("dependencies");
  if (row.impacts.length) result.push("impacts");
  if (row.blocked) result.push("blocked");
  return result;
}

function summarize(rows: readonly Row[]) {
  const states = new Map<string, number>(), kinds = new Map<string, number>();
  const actions = { keep: 0, adopt: 0, defer: 0 };
  const byFocus = { edits: 0, conflicts: 0, "reference-only": 0, dependencies: 0, impacts: 0, blocked: 0 };
  const dependencies = new Set<string>(), impacts = new Set<string>();
  for (const row of rows) {
    states.set(row.state, (states.get(row.state) ?? 0) + 1);
    kinds.set(row.kind, (kinds.get(row.kind) ?? 0) + 1);
    actions[row.action]++;
    for (const key of hints(row)) byFocus[key]++;
    for (const id of row.dependencies) dependencies.add(id);
    for (const id of row.impacts) impacts.add(id);
  }
  return { byState: Object.fromEntries(states), byKind: Object.fromEntries(kinds), byAction: actions, byFocus,
    distinctDependencies: dependencies.size, distinctImpacts: impacts.size };
}

/** Filter the report only. Keep the complete plan, problems and decisions for approval. */
export function reconciliationReport(all: readonly Row[], options: Options) {
  const { offset, limit, focus, state, kind } = options;
  const query = options.query?.toLowerCase();
  const matches = all.filter(row => (!state || state === row.state) && (!kind || kind === row.kind) &&
    (!focus || hints(row).includes(focus)) && (!query ||
      [row.id, row.label, row.target, row.kind, row.state, row.action, ...row.dependencies, ...row.impacts]
        .some(value => value?.toLowerCase().includes(query))));
  // Source IDs are unique. Order by code units, independent of locale and snapshot insertion order.
  matches.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const counts = summarize(all);
  return { total: all.length, filteredTotal: matches.length, counts,
    filteredCounts: matches.length === all.length ? counts : summarize(matches), offset,
    rows: matches.slice(offset, offset + limit).map(row => ({ ...row, hints: hints(row) })),
    ...(offset + limit < matches.length && { next_offset: offset + limit }) };
}
