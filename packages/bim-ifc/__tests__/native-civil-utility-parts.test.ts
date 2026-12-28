/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { bindModelPacks } from "@permitzip/bim-pack";
import { syntheticSiteModel, CIVIL_SET } from "../../bim-pack-civil/__tests__/fixtures/synthetic-site";
import { DEFAULT_SETTINGS, asRevision, executeCommand, landImport, planIfcImport, resolveConnectors, resolveGeometry, withUpgradePolicy,
  type BimElement, type ImportProduct, type ModelState, type PartInstance, type PartTypeElement } from "@permitzip/bim-kernel";
import { exportIfc, importIfc, readIfcSource } from "../src";

const project = { id: "9d2c4b1a-7e6f-4a5b-9c8d-1e2f3a4b5c6d", name: "Synthetic utility" };
const input = { referenceId: "ref", sourceId: "native-civil", sourceKey: "native-civil", label: "Round trip", collectObjectEvidence: true,
  disciplines: ["architecture", "structure", "mechanical", "plumbing", "electrical", "civil", "fire"] as const };
const blank = (): ModelState => ({ modelId: "native-civil-read", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS });
bindModelPacks("native-civil-read", CIVIL_SET);
const site = syntheticSiteModel("native-civil-source");
const exported = exportIfc({ model: site, project, timeStamp: "2026-12-06T00:00:00" });
const source = readIfcSource(exported.text, input);
const ids = ["I1", "I2", "MH1", "OF1"] as const;
const sourceId = (id: string) => exported.report.globalIds[id]!;
const at = (records: readonly BimElement[], id: string) =>
  records.find((r) => "provenance" in r && r.provenance?.ifcGlobalId === sourceId(id));
const position = (r: PartInstance) => [r.position.x, r.position.y, r.offsetMm, ((r.rotationDeg % 360) + 360) % 360];
const connectors = (type: PartTypeElement, part: PartInstance) => resolveConnectors(type.definition, part.values).sort((a, b) => a.id.localeCompare(b.id));
const parts = (model: ModelState, id: string) => {
  const part = model.elements[id] as PartInstance;
  return { part, type: model.elements[part.typeId] as PartTypeElement };
};

test("lands four round storm structures with their cylinder, exact named class, and native pipe connections", () => {
  const result = importIfc(exported.text, { ...input, model: blank() });
  const landed = withUpgradePolicy(() => true, () => landImport(blank(), result.records, { retries: 40 }));
  const records = Object.values(landed.model.elements);
  for (const id of ids) {
    const expected = parts(site, id);
    const got = at(records, id);
    expect(got).toMatchObject({ kind: "part", classId: expected.part.classId, mark: expected.part.mark });
    const observed = parts(landed.model, got!.id);
    expect(position(observed.part)).toEqual(position(expected.part));
    expect(resolveGeometry(observed.type.definition, observed.part.values)).toEqual(resolveGeometry(expected.type.definition, expected.part.values));
    expect(observed.type.definition.source).toMatchObject({ kind: "ifc", boundingBoxGeometry: false });
    expect(observed.type.definition.category).toBe("pipe_accessory");
    const facts = (t: PartTypeElement, p: PartInstance) => connectors(t, p).map((c) => ({
      id: c.id, label: c.label, domain: c.domain, systemKind: c.systemKind, position: c.position, direction: c.direction,
      diameter: c.diameter === undefined ? undefined : Math.round(c.diameter * 1e6) / 1e6,
      flowDirection: t.definition.connectors.find((def) => def.id === c.id)?.flowDirection,
    }));
    expect(facts(observed.type, observed.part)).toEqual(facts(expected.type, expected.part));
  }
  for (const [a, end, b, reverse] of [["I1", "out", "MH1", "in_e"], ["I2", "out", "MH1", "in_n"], ["MH1", "out", "OF1", "in"]]) {
    const left = at(records, a!) as PartInstance, right = at(records, b!) as PartInstance;
    const pipe = landed.model.elements[left.links?.[end!]?.elementId ?? ""];
    expect(pipe?.kind).toBe("run_segment");
    expect(right.links?.[reverse!]?.elementId).toBe(pipe?.id);
    if (pipe?.kind === "run_segment") expect([pipe.links.start?.elementId, pipe.links.end?.elementId].sort()).toEqual([left.id, right.id].sort());
  }
  const inlet = at(records, "I1") as PartInstance;
  const rim = inlet.values?.["civil.rim_elevation"];
  if (typeof rim !== "number") throw new Error("Missing authored inlet rim");
  const edited = withUpgradePolicy(() => true, () => executeCommand(landed.model,
    { type: "set_element_values", elementIds: [inlet.id], values: { "civil.rim_elevation": rim + 10 } }));
  expect(edited.ok).toBe(true);
  if (!edited.ok) throw new Error(edited.error.message);
  expect(edited.model.elements[inlet.id]).toMatchObject({ classId: inlet.classId, links: inlet.links, values: { "civil.rim_elevation": rim + 10 } });
});

test("does not promote near-matching foreign files", () => {
  const foreign = exported.text.replaceAll("'MutinyBIM_Part'", "'ForeignPartInformation'");
  const compared = importIfc(foreign, { ...input, model: blank() });
  for (const id of ids) expect(at(compared.records, id)).toBeUndefined();
});

test.each([
  ["category disagrees", (p: ImportProduct): ImportProduct => ({ ...p, statedPart: { ...p.statedPart!, category: "generic" } })],
  ["class disagrees", (p: ImportProduct): ImportProduct => ({ ...p, statedPart: { ...p.statedPart!, classId: "civil.outfall" } })],
  ["body is obscured", (p: ImportProduct): ImportProduct => ({ ...p, geometry: { ...p.geometry, unread: "a boolean cut" } })],
  ["profile is tilted despite a vertical sweep", (p: ImportProduct): ImportProduct => ({
    ...p, geometry: { ...p.geometry, extrusions: p.geometry.extrusions.map((solid) => {
      const centre = solid.circle!.centre;
      return { ...solid, base: solid.base.map((point) => {
        const offset = (point.x - centre.x) * Math.SQRT1_2;
        return { ...point, x: centre.x + offset, z: centre.z + offset };
      }) };
    }) },
  })],
  ["port lacks measurement", (p: ImportProduct): ImportProduct => ({ ...p, ports: p.ports.map((x, i) => i ? x : { ...x, size: null }) })],
  ["port service disagrees", (p: ImportProduct): ImportProduct => ({ ...p, ports: p.ports.map((x, i) => i ? x : { ...x, statedConnector: { id: x.statedConnector!.id, systemKind: "invalid" } }) })],
  ["connector property conflicts", (p: ImportProduct): ImportProduct => ({ ...p, ports: p.ports.map((x, i) => i ? x : { ...x, systemKind: "different" }) })],
  ["port omitted", (p: ImportProduct): ImportProduct => ({ ...p, ports: p.ports.slice(1) })],
] as const)("leaves only the affected manhole linked when %s", (_label, damage) => {
  const id = "MH1";
  const broken = { ...source, products: source.products.map((p) => p.sourceId === sourceId(id) ? damage(p) : p) };
  const proposal = planIfcImport(broken, { ...input, model: blank() });
  expect(at(proposal.records, id)).toBeUndefined();
  expect(at(proposal.records, "I1")).toMatchObject({ kind: "part" });
});
