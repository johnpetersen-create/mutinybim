/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { serverProtocol } from "@permitzip/bim-sync";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { asRevision, DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import { danglingReferences, entityCounts, exportIfc4Architecture, readStep } from "@permitzip/bim-ifc";
import { runScript, sliceModel } from "@permitzip/bim-script";
import { ifc4EquipmentSheet, ifc4EquipmentStudy } from "../../bim-first-party/src/seed/showcase";
import example from "../../bim-script/examples/ifc-interchange-equipment";
import { describeScriptExports, scriptExportManifest } from "../src/scripts/deferred-export";
import { exportScriptRequests } from "../src/scripts/export-files";

beforeAll(() => { installFirstPartyAddOns(); });
const project = { id: "b4e0f1eb-b221-42a9-acf5-598c2db82581", name: "Equipment study" };
const options = { project, timeStamp: "2026-12-01T00:00:00" };

let model: ModelState;
let requests: Parameters<typeof exportScriptRequests>[1];

beforeAll(async () => {
  let m: ModelState = { modelId: "equipment", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const out = await runScript(example, { slice: sliceModel(m, example.manifest.reads, [], serverProtocol().features), values: {}, scriptHash: "equipment-example" });
  if (out.kind !== "edits" || !out.exports) throw new Error("Missing IFC request");
  for (const command of out.batches.flatMap((b) => b.commands)) {
    const result = withUpgradePolicy(() => true, () => executeCommand(m, command));
    if (!result.ok) throw new Error(result.error.message);
    m = result.model;
  }
  model = m;
  requests = out.exports;
});

const edit = (id: string, change: (el: BimElement) => BimElement): ModelState => {
  const el = model.elements[id];
  if (!el) throw new Error(`Missing ${id}`);
  return { ...model, elements: { ...model.elements, [id]: change(el) } };
};
const write = (m: ModelState) => exportIfc4Architecture({ model: m, ...options });

const labelled = (familyName: string, label: string) => edit("eq4.air-handler", (el) => el.kind === "part_type" ? {
  ...el, definition: { ...el.definition, familyName, connectors: el.definition.connectors.map((c) => ({ ...c, label })) },
} : el);

it("keeps both 255-character equipment labels without truncation", () => {
  const family = "F".repeat(255);
  const port = "P".repeat(255);
  const file = write(labelled(family, port)).text;
  expect(file).toContain(family);
  expect(file).toContain(port);
});

it("writes the air handler and diffuser with their types, ports, joints and system membership in IFC4", async () => {
  expect(requests).toMatchObject([{ target: "ifc", schema: "IFC4", scope: { kind: "model" } }]);
  // The approval card and manifest name the IFC4 profile, not only the default schema.
  expect(scriptExportManifest({ project_id: "local", model_id: "equipment" }, "edits", 0, requests).files[0]?.options).toEqual({ schema: "IFC4" });
  expect(describeScriptExports(requests)).toEqual([expect.stringContaining("(whole model, bounded IFC4 profile)")]);
  const files: string[] = [];
  await exportScriptRequests(model, requests, { ...options, persist: async ({ bytes }) => { files.push(new TextDecoder().decode(bytes)); } });
  const file = readStep(files[0]!);
  expect(file.schemas).toEqual(["IFC4"]);
  expect(danglingReferences(file)).toEqual([]);
  expect(entityCounts(file)).toMatchObject({
    IFCUNITARYEQUIPMENT: 1, IFCUNITARYEQUIPMENTTYPE: 1, IFCAIRTERMINAL: 1, IFCAIRTERMINALTYPE: 1,
    IFCDUCTSEGMENT: 1, IFCDISTRIBUTIONPORT: 4, IFCRELNESTS: 3, IFCRELCONNECTSPORTS: 2, IFCDISTRIBUTIONSYSTEM: 1,
  });
  // The supply system lists the duct and both pieces of equipment.
  const rows = [...file.entities.values()];
  const system = rows.find((row) => row.type === "IFCDISTRIBUTIONSYSTEM");
  const assign = rows.find((row) => row.type === "IFCRELASSIGNSTOGROUP" && row.args[6]?.kind === "ref" && file.entities.get(row.args[6].id) === system);
  const members = assign?.args[4];
  const memberTypes = members?.kind === "list" ? members.items.map((item) => item.kind === "ref" ? file.entities.get(item.id)?.type : null).sort() : [];
  expect(memberTypes).toEqual(["IFCAIRTERMINAL", "IFCDUCTSEGMENT", "IFCUNITARYEQUIPMENT"]);
});

it("refuses equipment outside the profile and writes no file", async () => {
  // Each entry: what is wrong, the model, and the reason the export gives.
  const refusals: Array<[string, ModelState, RegExp]> = [
    ["overlong family", labelled("F".repeat(256), "Outlet"), /family name exceeds/],
    ["overlong connector", labelled("Unit", "P".repeat(256)), /connector label exceeds/],
    ["no service joint", { ...model, elements: { ...model.elements, "eq4-open": { ...model.elements["eq4-ahu"]!, id: "eq4-open", links: {}, mark: "SPARE" } as BimElement } }, /no joint with a supported duct or pipe run/],
    ["invalid mount value", edit("eq4-diffuser", (el) => ({ ...el, mount: "wall_face" }) as unknown as BimElement), /freely placed equipment/],
    ["with instance values", edit("eq4-ahu", (el) => ({ ...el, values: { note: "x" } }) as BimElement), /freely placed equipment/],
    ["an electrical equipment type", edit("eq4.air-handler", (el) => el.kind === "part_type" ? { ...el, definition: { ...el.definition, category: "electrical_equipment" } } : el), /air terminals, mechanical equipment, pipe accessories and plumbing fixtures only/],
    ["a multi-primitive body", edit("eq4.diffuser", (el) => el.kind === "part_type" ? { ...el, definition: { ...el.definition, geometry: [...el.definition.geometry, ...el.definition.geometry] } } : el), /one fixed box, cylinder, extrusion or loaded modeled body/],
    ["a type schedule", edit("eq4.air-handler", (el) => el.kind === "part_type" ? { ...el, definition: { ...el.definition, scheduleKey: "weekday" } } : el), /operating schedule/],
    ["type performance data", edit("eq4.air-handler", (el) => el.kind === "part_type" ? { ...el, definition: { ...el.definition, curves: { fan: "supply-fan" } } } : el), /performance curves/],
    ["wall hosting", edit("eq4.diffuser", (el) => el.kind === "part_type" ? { ...el, definition: { ...el.definition, hosting: "wall_face" } } : el), /freely placed body/],
    ["an electrical connector", edit("eq4.diffuser", (el) => el.kind === "part_type" ? { ...el, definition: { ...el.definition, connectors: el.definition.connectors.map((c) => ({ ...c, voltage: 120 })) } } : el), /fixed supported duct or pipe opening/],
    ["an unused type", { ...model, elements: { ...model.elements, "eq4.spare": { ...model.elements["eq4.diffuser"]!, id: "eq4.spare" } as BimElement } }, /nothing in the model uses/],
    ["a one-sided joint", edit("eq4-supply-s1", (el) => el.kind === "run_segment" ? { ...el, links: { ...el.links, end: undefined } } : el), /reciprocal/],
  ];
  for (const [, bad, reason] of refusals) {
    expect(() => write(bad)).toThrow(reason);
    expect(() => write(bad)).toThrow(/No IFC4 file was written/);
  }
  const files: string[] = [];
  for (const [, bad, reason] of refusals) {
    await expect(exportScriptRequests(bad, requests, { ...options, persist: async ({ bytes }) => { files.push(new TextDecoder().decode(bytes)); } })).rejects.toThrow(reason);
  }
  expect(files).toEqual([]);
});

it("writes the Showcase G-943 study in IFC4 as its note says", () => {
  const study = withUpgradePolicy(() => true, ifc4EquipmentStudy);
  const file = readStep(write(study).text);
  expect(entityCounts(file)).toMatchObject({ IFCUNITARYEQUIPMENT: 1, IFCAIRTERMINAL: 1, IFCDUCTSEGMENT: 1, IFCDISTRIBUTIONPORT: 4, IFCRELCONNECTSPORTS: 2 });
  const note = JSON.stringify(ifc4EquipmentSheet(study));
  expect(note).toContain('AHU-943   |   IfcUnitaryEquipment + type \\"Supply out east\\"   |   supply port to g943-air-s1 (Supply air)');
  expect(note).toContain('D-943   |   IfcAirTerminal + type \\"Neck west\\"   |   neck port to g943-air-s1 (Supply air)');
});
