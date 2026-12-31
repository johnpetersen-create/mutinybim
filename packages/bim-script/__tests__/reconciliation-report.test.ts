// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { asElementId, asRevision, DEFAULT_SETTINGS, planReconciliation, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import { reconciliationReport } from "../src/reconciliation-report";
import { reconciliationValuesSchema } from "../src/reconciliation";

const model = (modelId: string, records: BimElement[], revision = 1): ModelState => ({
  modelId, revision: asRevision(revision), connections: [], settings: DEFAULT_SETTINGS,
  elements: Object.fromEntries(records.map(record => [record.id, record])),
});
function item(kind: string, id: string, fields: object): BimElement {
  return { kind, id: asElementId(id), version: 1, authoredRev: {}, ...fields } as BimElement;
}
const wall = (id: string, x: number) => item("wall", id, { start: { x, y: 0 }, end: { x, y: 4000 } });
const filter = (values: object) => reconciliationValuesSchema.parse({ source: "survey", ...values });

test("conflicts require changes on both sides, while drawing cautions and one-sided edits stay distinct", () => {
  const source = model("survey", [wall("partition", 50)]);
  const keep = planReconciliation(model("design", [wall("local", 0)]), source, [{ id: "partition", action: "keep" }]);
  const kept = keep.writes[0]!.record!;
  const edited = model("design", [{ ...kept, start: { x: 100, y: 0 } } as BimElement,
    item("opening", "local-door", { hostId: "local" })], 2);
  const next = model("survey", [wall("partition", 200), item("sheet", "draft", { name: "Superseded layout" })], 2);
  const { rows } = planReconciliation(edited, next, []);
  expect(reconciliationReport(rows, filter({ focus: "conflicts", kind: "wall", query: "LOCAL-Door" }))).toMatchObject({
    total: 2, filteredTotal: 1, counts: { byFocus: { edits: 0, conflicts: 1, "reference-only": 1 } },
    filteredCounts: { distinctImpacts: 1 }, rows: [{ id: "partition", state: "conflict", impacts: ["local-door"] }],
  });
  expect(reconciliationReport(rows, filter({ focus: "reference-only" })).rows).toMatchObject([{ id: "draft" }]);
  const local = planReconciliation(edited, source, []);
  expect(reconciliationReport(local.rows, filter({ focus: "edits" })).rows).toMatchObject([{ state: "local edits" }]);
  const incoming = planReconciliation(model("design", [kept]), next, []);
  expect(reconciliationReport(incoming.rows, filter({ focus: "edits" })).rows).toMatchObject([{ state: "updated" }]);
});

test("paging filters first and counts distinct dependency IDs across every page without changing the plan", () => {
  const openings = Array.from({ length: 125 }, (_, i) =>
    item("opening", "door-" + String(i).padStart(3, "0"), { hostId: "partition" }));
  const plan = planReconciliation(model("design", []), model("survey", [wall("partition", 0), ...openings.reverse()]),
    [{ id: "door-003", action: "adopt" }]);
  const before = JSON.stringify(plan);
  const ids = [];
  for (const offset of [0, 50, 100]) {
    const result = reconciliationReport(plan.rows, filter({ focus: "dependencies", state: "new", limit: 50, offset }));
    expect(result).toMatchObject({
      total: 126, filteredTotal: 125, counts: { byState: { new: 126 }, byKind: { wall: 1, opening: 125 } },
      filteredCounts: { distinctDependencies: 1, byFocus: { dependencies: 125 }, byAction: { adopt: 1, defer: 124 } },
    });
    expect(result.next_offset).toBe(offset === 100 ? undefined : offset + 50);
    ids.push(...result.rows.map(row => row.id));
  }
  expect(ids).toEqual(openings.map(o => o.id).sort());
  expect(reconciliationReport(plan.rows, filter({ state: "conflict" }))).toMatchObject({ total: 126, filteredTotal: 0, rows: [] });
  expect(plan.missing).toEqual(["partition"]);
  expect(JSON.stringify(plan)).toBe(before);
});
