// SPDX-License-Identifier: Apache-2.0
import { asConnectionId, asElementId, asRevision, DEFAULT_SETTINGS, independentFork, planReconciliation,
  reconciliationImpactScope, type BimElement, type ModelState, type ReconcileChoice } from "../src";

function design(modelId: string, revision: number, elements: BimElement[]): ModelState {
  return { modelId, revision: asRevision(revision), settings: DEFAULT_SETTINGS, connections: [],
    elements: Object.fromEntries(elements.map(el => [el.id, el])) };
}
function item(kind: string, id: string, fields: object): BimElement {
  return { kind, id: asElementId(id), version: 2, authoredRev: {}, ...fields } as BimElement;
}
const wall = (x = 0, id = "partition") => item("wall", id, { start: { x, y: 0 }, end: { x, y: 5000 } });
const opening = (offset: number) => item("opening", "window", { hostId: "partition", offset });
const base = design("study", 7, [wall(), opening(500), item("part", "pump", { mark: "A" })]);
const pin = { modelId: base.modelId, revision: base.revision, snapshot: independentFork(base, "design") };
const adopt = (id: string): ReconcileChoice => ({ id, action: "adopt" });

test("a verified destination fork detects both edits, removals and additions without accepting any mappings", () => {
  const local = design("design", 1, [wall(24000), opening(600), base.elements.pump!]);
  const upstream = design("study", 8, [wall(12000), opening(500), wall(24000, "new")]);
  const result = planReconciliation(local, upstream, [], undefined, pin);
  expect(result.rows).toMatchObject([
    { id: "partition", target: "partition", baseline: 7, state: "conflict", inherited: true },
    { id: "window", target: "window", baseline: 7, state: "local edits", inherited: true },
    { id: "new", target: undefined, state: "new" },
  ]);
  expect(result.removed).toEqual(["pump"]);
  expect(result.writes).toHaveLength(0);
  expect(reconciliationImpactScope(local, upstream, result, [])).toMatchObject({ kind: "mapped", objects: 2 });
  expect(() => planReconciliation(local, upstream, [{ ...adopt("new"), target: "partition" }], undefined, pin)).toThrow(/candidate/);
  expect(planReconciliation(local, upstream, []).rows[0]?.baseline).toBeUndefined();
});

test("a later owned snapshot uses the same base, preserves hosts and lets an explicit decision supersede r0", () => {
  const source = design("study", 9, [wall(), opening(900)]);
  const copy = independentFork(source, "later");
  const origin = { modelId: source.modelId, revision: source.revision };
  const result = planReconciliation(pin.snapshot, copy, [adopt("window")], origin, pin);
  expect(result.rows[0]).toMatchObject({ state: "accepted", inherited: true });
  expect(result.rows[1]).toMatchObject({ state: "updated", target: "window", baseline: 7 });
  expect(result.missing).toEqual([]);
  expect(result.writes).toMatchObject([{ elementId: "window", record: { hostId: "partition", offset: 900 } }]);
  const landed = design("design", 1, [wall(), result.writes[0]!.record!]);
  const replay = planReconciliation(landed, source, [adopt("window")], undefined, pin);
  expect(replay.rows[1]).toMatchObject({ state: "accepted", baseline: 9 });
  expect(replay.rows[1]).not.toHaveProperty("inherited");
  expect(replay.writes).toHaveLength(0);
});

test("deleted or repurposed targets never silently resurrect or match replacement geometry", () => {
  const local = design("design", 2, [wall(90, "other"), item("grid", "window", {})]);
  const upstream = design("study", 9, [wall(90), opening(800)]);
  const result = planReconciliation(local, upstream, [], undefined, pin);
  expect(result.rows).toMatchObject([{ state: "conflict", blocked: true }, { state: "conflict", blocked: true }]);
  expect(() => planReconciliation(local, upstream, [adopt("partition")], undefined, pin)).toThrow(/resolve/i);
  expect(() => planReconciliation(local, upstream, [], undefined, { ...pin, revision: 10 })).toThrow(/fork revision/);
  expect(() => planReconciliation(local, upstream, [], undefined, { ...pin, modelId: "other" })).toThrow(/fork revision/);
  expect(() => planReconciliation(local, upstream, [], undefined, { ...pin, snapshot: local })).toThrow(/fork revision/);
  expect(() => planReconciliation(local, upstream, [], undefined, { ...pin, snapshot: independentFork(base, "other") })).toThrow(/fork revision/);
});

test("a connection-only change on an inherited object needs human review", () => {
  const network = design("plant", 3, [item("part", "pump", {}), item("part", "boiler", {})]);
  const connected = { ...network, connections: [{ id: asConnectionId("service"),
    a: { elementId: asElementId("pump"), end: "out" }, b: { elementId: asElementId("boiler"), end: "in" } }] };
  const initial = { modelId: "plant", revision: 3, snapshot: independentFork(connected, "retained") };
  const source = { ...network, revision: asRevision(4) };
  const result = planReconciliation(initial.snapshot, source, [], undefined, initial);
  expect(result.rows[0]).toMatchObject({ blocked: true, state: "updated", warning: expect.stringContaining("connections") });
  expect(() => planReconciliation(initial.snapshot, source, [adopt("pump")], undefined, initial)).toThrow(/resolve/i);
});
