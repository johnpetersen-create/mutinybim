// SPDX-License-Identifier: Apache-2.0
import { asConnectionId, asElementId, asRevision, DEFAULT_SETTINGS, reconciliationDependencies, planReconciliationSelection, reconciliationBaselines, planReconciliation, reconciliationImpact, type BimElement, type ModelElementBase, type ModelState, type ReconcileChoice } from "../src";

function item(kind: string, id: string, fields: object): BimElement {
  return { kind, id: asElementId(id), version: 1, authoredRev: {}, ...fields } as BimElement;
}
function design(modelId: string, records: BimElement[], revision = 1): ModelState {
  return { modelId, revision: asRevision(revision), elements: Object.fromEntries(records.map(e => [e.id, e])), settings: DEFAULT_SETTINGS, connections: [] };
}
const adopt = (id: string): ReconcileChoice => ({ id, action: "adopt" });
const wall = (id: string, x = 0) => item("wall", id, { start: { x, y: 0 }, end: { x, y: 4000 } });
const local = design("destination", [wall("partition"), wall("other-building", 30000)]);
const source = design("source", [wall("survey", 50), item("opening", "access", { hostId: "survey", position: { x: 50, y: 500 } })]);

test("host must be resolved, a kept wall stays put and later replays are empty", () => {
  expect(planReconciliation(local, source, [adopt("access")]).missing).toContain("survey");
  const decisions: ReconcileChoice[] = [adopt("access"), { id: "survey", action: "keep" }];
  const plan = planReconciliation(local, source, decisions);
  expect(plan.writes.map(w => w.record)).toMatchObject([{ id: "partition", start: { x: 0 } }, { hostId: "partition" }]);
  const landed = design("destination", [local.elements["other-building"]!, ...plan.writes.map(w => w.record!)], 2);
  expect(planReconciliation(landed, source, decisions).writes).toHaveLength(0);
  const edited = design("destination", [{ ...landed.elements.partition!, start: { x: 99, y: 0 } } as BimElement], 3);
  expect(planReconciliation(edited, source, [adopt("survey")]).writes).toHaveLength(0);
  const next = design("source", [wall("survey", 300), item("column", "pier", { position: { x: 0, y: 850 } })], 2);
  const selective = planReconciliation(edited, next, [adopt("pier")]);
  expect(selective.rows[0]).toMatchObject({ target: "partition", state: "conflict" });
  expect(selective.writes.map(w => w.record?.kind)).toEqual(["column"]);
  expect(planReconciliation(edited, next, [adopt("survey")]).writes[0]?.record).toMatchObject({ id: "partition", start: { x: 300 } });
});

test("ambiguous geometry is never guessed and a same-id record is not ancestry", () => {
  const twins = design("other", [wall("survey"), wall("also")]);
  expect(planReconciliation(twins, source, []).rows[0]?.state).toBe("ambiguous");
  expect(() => planReconciliation(twins, source, [adopt("survey")])).toThrow("Resolve");
  expect(planReconciliation(twins, source, [{ ...adopt("survey"), target: "also" }]).writes[0]?.elementId).toBe("also");
  expect(() => planReconciliation(source, source, [])).toThrow("independent");
});

test("remaps services, runs, drawing owners, spaces and schedule references without replacing text", () => {
  const records = [
    item("part", "board", { feeds: ["circuit"] }),
    item("part", "fan", { served: { power: "circuit" }, links: {} }),
    item("service_link", "circuit", { source: { elementId: "board", positions: [2] }, members: [{ elementId: "fan", connector: "power" }], realizedBy: ["line"] }),
    item("space", "office", { number: "Suite-9" }),
    item("zone", "air", { spaceIds: ["office"] }),
    item("sheet", "paper", { name: "OWNER'S CONCEPT", number: "XX" }),
    item("view", "schedule", { props: { elementIds: ["fan", "board"] } }),
    item("viewport", "vp", { sheetId: "paper", viewId: "schedule" }),
    item("drawing_item", "note", { ownerId: "paper", text: "fan" }),
    item("mep_system", "supply", {}),
    item("run_segment", "line", { systemId: "supply", links: { end: { elementId: "elbow", port: "in" } } }),
    item("load_point", "load", { at: { elementId: "fan" } }),
    item("run_fitting", "elbow", { systemId: "supply", ports: [{ id: "in", link: { elementId: "line", port: "end" } }] }),
  ];
  const result = planReconciliation(local, design("work", records), records.map(r => adopt(r.id)));
  const placed = result.writes.map(w => w.record);
  expect(result.missing).toEqual([]);
  expect(result.problems).toEqual([]);
  expect(result.rows[5]?.caution).toContain("Reference drawing");
  expect(placed[2]).toMatchObject({ realizedBy: [placed[10]!.id] });
  expect(placed[10]).toMatchObject({ links: { end: { elementId: placed[12]!.id } } });
  expect(placed[12]).toMatchObject({ ports: [{ link: { elementId: placed[10]!.id } }] });
  expect(placed[2]).toMatchObject({ source: { elementId: placed[0]!.id }, members: [{ elementId: placed[1]!.id }] });
  expect(placed[1]).toMatchObject({ served: { power: placed[2]!.id } });
  expect(placed[4]).toMatchObject({ spaceIds: [placed[3]!.id] });
  expect(placed[7]).toMatchObject({ sheetId: placed[5]!.id, viewId: placed[6]!.id });
  expect(placed[8]).toMatchObject({ ownerId: placed[5]!.id, text: "fan" });
  expect(placed[10]).toMatchObject({ systemId: placed[9]!.id });
  expect(placed[11]).toMatchObject({ at: { elementId: placed[1]!.id } });
});

test("a shifted enclosure flags adjacent connected work on a sibling while the far wing stays outside the change", () => {
  const services = design("services", [
    wall("partition"), wall("other-building", 30000),
    item("part", "sink", { planned: { spaceHint: "bath" }, position: { x: 320, y: 400 } }),
    item("run_segment", "stub", { start: { x: 320, y: 400 }, end: { x: 3100, y: 400 }, links: {} }),
    item("part", "hanger", { supportedRunId: "stub" }),
    item("tag", "size", { targetId: "stub" }),
  ]);
  const before = JSON.stringify(services);
  const plan = planReconciliation(local, source, [adopt("survey")]);
  expect(plan.changes.map(el => el.id)).toEqual(["partition"]);
  expect(reconciliationImpact(services, plan.changes)).toEqual(expect.arrayContaining([
    { id: "stub", nearby: true }, { id: "hanger", nearby: false }, { id: "size", nearby: false },
  ]));
  expect(reconciliationImpact(services, plan.changes).some(x => x.id === "other-building")).toBe(false);
  expect(JSON.stringify(services)).toBe(before);
});

test("a source circuit cannot take a kept member that does not point back", () => {
  const incoming = design("wiring", [
    item("part", "panel", { feeds: ["wire"] }),
    item("part", "new", { position: { x: 400, y: 500 }, mark: "motor", served: { supply: "wire" } }),
    item("service_link", "wire", { source: { elementId: "panel", positions: [3] }, members: [{ elementId: "new", connector: "supply" }] }),
  ]);
  const receiving = design("local", [item("part", "original", { position: { x: 400, y: 500 }, mark: "motor" })]);
  const plan = planReconciliation(receiving, incoming, [adopt("panel"), adopt("wire"), { id: "new", action: "keep" }]);
  expect(plan.problems.join(" ")).toContain("motor");
});

test("different level names at one datum preserve bounded space references and floor penetrations", () => {
  const outline = [{ x: 0, y: 0 }, { x: 0, y: 4000 }, { x: 6800, y: 4000 }, { x: 6800, y: 0 }];
  const holes = [[{ x: 120, y: 180 }, { x: 130, y: 220 }, { x: 160, y: 180 }]];
  const base = design("office", [
    item("level", "storey", { name: "Ground", elevationMm: 0 }),
    item("slab", "floor", { levelId: "storey", outline, thickness: 280 }),
    wall("partition"), wall("remote", 40000),
  ]);
  const incoming = design("survey", [
    item("level", "datum", { name: "L1", elevationMm: 0 }),
    item("slab", "deck", { levelId: "datum", outline, thickness: 225, holes }),
    wall("divide", 10),
    item("space", "washroom", { number: "G7", bounds: { kind: "bounded", levelId: "datum", outline,
      seed: { x: 520, y: 500 }, boundary: [{ elementId: "divide", start: outline[0], end: outline[1] }] } }),
  ]);
  const result = planReconciliation(base, incoming, [{ id: "datum", action: "keep" }, adopt("deck"), adopt("divide"), adopt("washroom")]);
  expect(result.missing).toEqual([]);
  expect(result.changes).toMatchObject([
    { id: "floor", levelId: "storey", thickness: 225, holes }, { id: "partition" },
    { bounds: { levelId: "storey", boundary: [{ elementId: "partition" }] } },
  ]);
});

test("an identifier-shaped parameter is still text when a related wall has the same id", () => {
  const values = { externalId: "survey", spaceHint: "survey", "manufacturer.catalogId": "survey" };
  const from = design("source", [wall("survey", 50), item("opening", "access", { hostId: "survey", values })]);
  const plan = planReconciliation(local, from, [adopt("access"), { id: "survey", action: "keep" }]);
  expect(plan.writes.find(w => w.record?.kind === "opening")?.record).toMatchObject({ hostId: "partition", values });
  const free = design("source", [wall("survey", 50), item("part", "fan", { values })]);
  expect(planReconciliation(local, free, [adopt("fan")]).missing).toEqual([]);
});

test("automatic classification and recalculation do not turn the next update into a conflict", () => {
  const post = item("column", "post", { classId: "sample.post", classSource: "recognised", height: 3500 });
  const incoming = design("survey", [post]);
  const placed = planReconciliation(local, incoming, [adopt("post")]).writes[0]!.record!;
  const refreshed = item("column", placed.id, { ...placed, classId: "sample.new", schemaVersion: 2 });
  const landed = design("destination", [refreshed], 2);
  expect(planReconciliation(landed, incoming, []).rows[0]?.state).toBe("accepted");
  const update = design("survey", [item("column", "post", { ...post, height: 3600 })], 2);
  expect(planReconciliation(landed, update, []).rows[0]?.state).toBe("updated");
  const explicit = item("column", placed.id, { ...refreshed, classSource: undefined });
  expect(planReconciliation(design("destination", [explicit]), update, []).rows[0]?.state).toBe("conflict");
});

test("a raised parapet cannot win a plan match against a full-height wall", () => {
  const level = item("level", "base", { elevationMm: 0 });
  const placed = (id: string, offset: number, height: number) => item("wall", id, {
    ...wall(id), height, placement: { kind: "line", levelId: "base", startOffsetMm: offset, endOffsetMm: offset },
  });
  const survey = design("survey", [level, placed("front", 0, 4100)]);
  const raised = placed("parapet", 3600, 1200);
  const before = design("local", [level, raised]);
  expect(planReconciliation(before, survey, []).rows[1]).toMatchObject({ state: "ambiguous", candidates: ["parapet"] });
  expect(() => planReconciliation(before, survey, [adopt("front")])).toThrow(/Resolve or defer/);
  const segment = item("wall", "segment", { ...placed("segment", 0, 3900), start: { x: 0, y: 1500 }, end: { x: 0, y: 2500 } });
  const split = design("local", [level, raised, segment]);
  expect(planReconciliation(split, survey, []).rows[1]).toMatchObject({ state: "ambiguous", candidates: ["parapet", "segment"] });
  const both = design("local", [level, raised, segment, placed("facade", 25, 3950)]);
  expect(planReconciliation(both, survey, []).rows[1]?.target).toBe("facade");
  const reduced = design("survey", [wall("front")]);
  expect(planReconciliation(before, reduced, []).rows[0]?.state).toBe("ambiguous");
});

test("independent r0 copies of successive upstream revisions share accepted matches without sharing history", () => {
  const saved = design("copy-one", [wall("far", 5000)], 0);
  const pin = { modelId: "architect", revision: 12 };
  const first = planReconciliation(local, saved, [adopt("far")], pin);
  const created = first.writes[0]!.record!;
  const landed = design(local.modelId, [...Object.values(local.elements), created], 3);
  const repeat = design("copy-two", [wall("far", 5000)], 0);
  expect(planReconciliation(landed, repeat, [adopt("far")], pin).writes).toHaveLength(0);
  const updated = design("copy-three", [wall("far", 17000)], 0);
  const next = { ...pin, revision: 18 };
  const plan = planReconciliation(landed, updated, [adopt("far")], next);
  expect(plan.rows[0]).toMatchObject({ target: created.id, baseline: 12, state: "updated" });
  expect(plan.writes[0]?.elementId).toBe(created.id);
  const changed = design(local.modelId, [item("wall", created.id, { ...created, ...wall(created.id, 8000) })], 4);
  expect(planReconciliation(changed, updated, [], next).rows[0]?.state).toBe("conflict");
  expect(planReconciliation(landed, design("architect", [wall("far", 17000)], 18), []).rows[0]?.target).toBe(created.id);
  expect(planReconciliation(landed, updated, [], { ...pin, revision: 11 }).rows[0]?.blocked).toBe(true);
  expect(planReconciliation(landed, updated, []).rows[0]?.state).toBe("new");
  expect(() => planReconciliation(local, source, [], pin)).toThrow(/original fork/);
  expect(() => planReconciliation(local, saved, [], { ...pin, modelId: local.modelId })).toThrow(/independent/);
});

test("selective acceptance on Main reports a range only for accessible sources", () => {
  const first = planReconciliation(local, source, [{ id: "survey", action: "keep" }]);
  const part = design(local.modelId, [first.writes[0]!.record!], 2);
  const later = planReconciliation(part, { ...source, revision: asRevision(4) }, [adopt("access")]);
  const final = design(local.modelId, [...Object.values(part.elements), later.writes[0]!.record!], 3);
  expect(reconciliationBaselines(final, ["source"]).get("source")).toEqual({ earliest: 1, latest: 4, objects: 2 });
  expect(reconciliationBaselines(final, ["unrelated"]).size).toBe(0);
  expect(reconciliationBaselines(local, ["source"]).size).toBe(0);
});

test("expansion respects explicit decisions and leaves ambiguous or updated dependencies unresolved", () => {
  const request = { choices: [adopt("access")], includeDependencies: true };
  const expand = (destination: ModelState, choices = request.choices) =>
    planReconciliationSelection(destination, source, { ...request, choices });
  expect(expand(local)).toMatchObject({ missing: [], rows: [{ action: "keep" }, { action: "adopt" }] });
  expect(expand(local, [...request.choices, { id: "survey", action: "defer" }]).missing).toContain("survey");
  expect(expand(design("other", [wall("one"), wall("two")])).missing).toContain("survey");
  const old = planReconciliation(local, design("source", [wall("survey", 60)], 0), [adopt("survey")]);
  expect(expand(design("destination", [old.writes[0]!.record!])).missing).toContain("survey");
  const row = (id: string, ...dependencies: string[]) => ({ id, dependencies, state: "new", blocked: false });
  expect(reconciliationDependencies([row("a", "b"), row("b", "a", "c"), row("c", "d"), { ...row("d"), blocked: true }],
    [adopt("a")])).toEqual([adopt("a"), adopt("b"), adopt("c")]);
});

test("a connection-only change cannot pass as an unchanged accepted run", () => {
  const segments = ["a", "b"].map((id, i) => item("run_segment", id, {
    links: {}, start: { x: i * 1000, y: 0, z: 0 }, end: { x: (i + 1) * 1000, y: 0, z: 0 },
  }));
  const link = { id: asConnectionId("joint"), a: { elementId: asElementId("a"), end: "end" },
    b: { elementId: asElementId("b"), end: "start" } };
  const connected = { ...design("supplier", segments), connections: [link] };
  const first = planReconciliation(design("design", []), connected, [adopt("a"), adopt("b")]);
  expect(first.add).toHaveLength(1);
  const landed = { ...design("design", first.writes.map(w => w.record!)), connections: first.add };
  const reversed = { ...connected, connections: [{ ...link, a: link.b, b: link.a }] };
  expect(planReconciliation(landed, reversed, []).rows.map(r => r.state)).toEqual(["accepted", "accepted"]);
  const detached = design("supplier", segments, 2);
  expect(planReconciliation(landed, detached, []).rows[0]).toMatchObject({ state: "updated", blocked: true, warning: expect.stringContaining("connections") });
  const keep: ReconcileChoice[] = [{ id: "a", action: "keep" }, { id: "b", action: "keep" }];
  expect(() => planReconciliation(landed, detached, [adopt("a")])).toThrow("Resolve");
  const resolved = planReconciliation(landed, detached, keep);
  expect(resolved.add).toEqual([]);
  const kept = { ...design("design", resolved.writes.map(w => w.record!)), connections: landed.connections };
  expect(planReconciliation(kept, detached, []).rows.map(r => r.state)).toEqual(["accepted", "accepted"]);
  const legacy = { ...design("design", first.writes.map(({ record }) => {
    const row = record as BimElement & Pick<ModelElementBase, "reconciliation">;
    return { ...row, reconciliation: row.reconciliation?.map(({ incoming, local, object, source, revision }) =>
      ({ incoming, local, object, source, revision })) };
  })), connections: landed.connections };
  expect(planReconciliation(legacy, connected, []).rows[0]).toMatchObject({ state: "match", keepOnly: true,
    warning: expect.stringContaining("unknown") });
  expect(planReconciliation(legacy, connected, keep).writes).toHaveLength(2);
  expect(planReconciliation({ ...landed, connections: [] }, connected, []).rows[0]).toMatchObject({ state: "local edits" });
  expect(planReconciliation({ ...landed, connections: [] }, detached, []).rows[0]).toMatchObject({ state: "conflict", blocked: true });
});
