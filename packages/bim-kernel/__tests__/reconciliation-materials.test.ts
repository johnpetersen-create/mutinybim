/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { asElementId, asRevision, DEFAULT_SETTINGS, planReconciliation, type BimElement, type ModelState } from "../src";
import { projectLayerSetRecordId, projectMaterialRecordId, projectMaterialEntrySchema } from "../src/materials/project";

const item = (kind: string, id: string, fields: object): BimElement =>
  ({ kind, id: asElementId(id), version: 1, authoredRev: {}, ...fields }) as BimElement;
const model = (modelId: string, records: BimElement[], revision = 1): ModelState => ({
  modelId, elements: Object.fromEntries(records.map(record => [record.id, record])),
  settings: DEFAULT_SETTINGS, connections: [], revision: asRevision(revision),
});
const adopt = (id: string) => ({ id, action: "adopt" as const });
const name = "project.lining";
const material = projectMaterialRecordId(name), layers = projectLayerSetRecordId(name);
const catalog = (id: string, entry: object) => item("service_catalog", id, { trade: "general", entry });
const entry = { type: "material", id: name, name: "Lining", color: "#556677" };
const lining = catalog(material, entry);
const set = catalog(layers, { type: "material_layer_set", id: name, name: "Lining", layers: [{ materialId: name, thicknessMm: 10 }] });
const local = model("design", []);

test("a material and set sharing the same bare name rebind typed slots without rewriting labels or provenance", () => {
  const wall = item("wall", "surface", { values: {
    "material.layer_set": name, "material.exterior_id": name.toUpperCase(), material_id: name, customId: name,
  } });
  const type = item("part_type", "fittings", { definition: {
    familyName: "Bracket", typeName: "Sample", typeValues: { "material.id": name, label: name },
    geometry: [{ kind: "box", material: name }, { kind: "box", material: "part.trim" }],
  } });
  const part = catalog(material, { ...entry, provenance: { source: { scope: "personal", itemId: "surface" } } });
  const plan = planReconciliation(local, model("survey", [type, set, wall, part]), [layers, "surface", material, "fittings"].map(adopt));
  expect(plan.missing).toEqual([]);
  const records = plan.writes.map(write => write.record!);
  const finishId = records[3]!.id.split(":")[2]!.toLowerCase();
  const setId = records[1]!.id.split(":")[2]!.toLowerCase();
  expect(finishId).not.toBe(setId);
  expect(records[3]).toMatchObject({ entry: { id: finishId, provenance: { source: { itemId: "surface" } } } });
  expect(records[1]).toMatchObject({ entry: { id: setId, layers: [{ materialId: finishId }] } });
  expect(records[2]).toMatchObject({ values: {
    "material.layer_set": setId, "material.exterior_id": finishId, material_id: finishId, customId: name,
  } });
  expect(records[0]).toMatchObject({ definition: { typeValues: { "material.id": finishId, label: name },
    geometry: [{ material: finishId }, { material: "part.trim" }] } });
});

test("immutable forks reuse the material namespace, local edits conflict and an occupied generated key refuses adoption", () => {
  const pin = { modelId: "survey", revision: 4 };
  const first = planReconciliation(local, model("copy", [lining], 0), [adopt(material)], pin);
  const target = first.writes[0]!.record!;
  if (target.kind !== "service_catalog" || target.entry.type !== "material") throw Error("Missing material");
  const fork = model("new-copy", [lining], 0);
  const next = { ...pin, revision: 5 };
  expect(planReconciliation(model("design", [target]), fork, [adopt(material)], next).writes).toEqual([]);
  const replaced = model("new-copy", [item("wall", material, {})], 0);
  expect(planReconciliation(model("design", [target]), replaced, [], next).rows[0]?.blocked).toBe(true);
  const occupied = model("design", [catalog(target.id, target.entry)]);
  expect(planReconciliation(occupied, fork, [], next).rows[0]?.blocked).toBe(true);
  expect(() => planReconciliation(occupied, fork, [adopt(material)], next)).toThrow(/resolve/i);
  const edited = model("design", [{ ...target, entry: { ...target.entry, color: "#555555" } }]);
  const updated = model("new-copy", [catalog(material, { ...entry, color: "#333333" })], 0);
  expect(planReconciliation(edited, updated, [], next).rows[0]).toMatchObject({ state: "conflict", target: target.id });
});

test("missing dependencies cannot borrow local definitions, unrelated or malformed catalog entries and file-backed materials stay blocked", () => {
  const picture = { kind: "picture", picture: { fileId: "sample", contentHash: "sha384:" + "a".repeat(96) }, x: 0, y: 0, width: 9, height: 9 };
  const painted = { ...entry, textures: { paint: { color: { width: 10, height: 10, marks: [picture] } } } };
  expect(projectMaterialEntrySchema.safeParse(painted).success).toBe(true);
  for (const candidate of [catalog(material, painted), catalog(material, { ...entry, color: "bad" }),
    catalog("wrong", entry), catalog("unrelated", { type: "load_policy", name: "Other" })]) {
    expect(planReconciliation(local, model("survey", [candidate]), []).rows[0]?.blocked).toBe(true);
  }
  const destination = model("design", [lining]);
  for (const records of [[set], [set, lining]]) {
    expect(planReconciliation(destination, model("survey", records), [adopt(layers)]).missing).toEqual([material]);
  }
});
