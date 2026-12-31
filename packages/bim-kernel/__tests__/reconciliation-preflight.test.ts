// SPDX-License-Identifier: Apache-2.0
import {
  asElementId, asRevision, DEFAULT_SETTINGS, planReconciliation, reconciliationImpact, reconciliationImpactScope,
  type BimElement, type ModelState, type ReconcileChoice,
} from "../src";

function model(modelId: string, records: BimElement[], revision = 1): ModelState {
  return { modelId, revision: asRevision(revision), connections: [], settings: DEFAULT_SETTINGS,
    elements: Object.fromEntries(records.map(record => [record.id, record])) };
}
function item(kind: string, id: string, fields: object): BimElement {
  return { kind, id: asElementId(id), version: 1, authoredRev: {}, ...fields } as BimElement;
}
const wall = (id: string, x: number) => item("wall", id, { start: { x, y: 0 }, end: { x, y: 3000 } });
const stub = (id: string, x: number) => item("run_segment", id, {
  start: { x: x + 250, y: 100 }, end: { x: x + 350, y: 200 }, links: {},
});

test("mapped preflight checks moved, disputed and missing objects before a selective engineering review", () => {
  const design = model("design", [wall("west", 0), wall("east", 20000), wall("retained", 40000), wall("unchanged", 60000)]);
  const survey = model("survey", [wall("a", 0), wall("b", 20000), wall("c", 40000), wall("d", 60000)]);
  const accepted = planReconciliation(design, survey, ["a", "b", "c", "d"].map(id => ({ id, action: "keep" })));
  const local = model("design", accepted.writes.map(write => {
    const record = write.record!;
    return record.id === "west" ? { ...record, ...wall("west", 5000) } as BimElement : record;
  }), 2);
  const source = model("survey", [wall("a", -5000), wall("b", 25000), wall("d", 60000), wall("new", 70000)], 2);
  const sibling = model("plumbing", [
    ...Object.values(design.elements), stub("branch-position", 0), stub("local-position", 5000), stub("incoming-position", -5000),
    stub("east-old", 20000), stub("east-new", 25000), stub("removed", 40000), stub("untouched", 60000), stub("addition", 70000),
    item("tag", "indirect", { targetId: "removed" }), item("tag", "direct", { targetId: "retained" }),
    item("tag", "source-id-collision", { targetId: "a" }),
  ]);
  const before = JSON.stringify([local, source, sibling]);
  function inspect(choices: ReconcileChoice[]) {
    const plan = planReconciliation(local, source, choices);
    const scope = reconciliationImpactScope(local, source, plan, choices);
    return { plan, scope, hits: reconciliationImpact(sibling, scope.changes).map(hit => hit.id).sort() };
  }
  const initial = inspect([]);
  expect(initial.plan.rows.map(row => row.state)).toEqual(["conflict", "updated", "accepted", "new"]);
  expect(initial.plan.writes).toEqual([]);
  expect(initial.plan.removed).toEqual(["retained"]);
  expect(initial.scope).toMatchObject({ kind: "mapped", objects: 3 });
  expect(initial.hits).toEqual(["branch-position", "local-position", "incoming-position", "east-old", "east-new",
    "removed", "direct", "indirect"].sort());
  const selected = inspect([{ id: "b", action: "adopt" }, { id: "a", action: "defer" }]);
  expect(selected.scope).toMatchObject({ kind: "adopted", objects: 1 });
  expect(selected.hits).toEqual(["east-new", "east-old"]);
  expect(inspect([{ id: "a", action: "keep" }]).hits).toEqual([]);
  expect(inspect([{ id: "b", action: "defer" }]).hits).toEqual([]);
  expect(JSON.stringify([local, source, sibling])).toBe(before);
});
