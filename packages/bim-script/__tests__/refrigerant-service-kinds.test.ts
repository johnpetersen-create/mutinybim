// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import {
  asRevision, hasThermalSide, DEFAULT_SETTINGS, drainSystemKinds, executeCommand, pipeFamilyOf, primaryQuantityKeyOf,
  readModelSnapshot, serviceById, serviceWriteRefusal, systemLineCode, systemRules, validateModel, withUpgradePolicy, type ModelState,
} from "@permitzip/bim-kernel";
import { hydronicPlantRoleFor, isHydronicPlantOutlet, hydronicSystems } from "@permitzip/bim-pack-mechanical";
import { pipeSizingService, pipeSystemReport } from "@permitzip/bim-pack-plumbing";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { parts, runScript, sliceModel } from "../src";
import { exportIfc, readIfcSource } from "@permitzip/bim-ifc";
import script from "../examples/refrigerant-service-kinds";

installFirstPartyAddOns();

const services = [
  { id: "mechanical.refrigerant_suction", label: "Refrigerant suction", lineCode: "RSU", objectType: "RefrigerantSuction", port: "suction", end: "end" },
  { id: "mechanical.refrigerant_liquid", label: "Refrigerant liquid", lineCode: "RLI", objectType: "RefrigerantLiquid", port: "liquid", end: "start" },
  { id: "mechanical.refrigerant_discharge", label: "Refrigerant discharge", lineCode: "RDI", objectType: "RefrigerantDischarge", port: "discharge", end: "start" },
];

it.each(services)("offers $label as a gated pipe service without a sizing method", ({ id, label, lineCode }) => {
  expect(parts.systemKinds("pipe")).toContainEqual({ id, label, lineCode, domain: "pipe", discipline: "mechanical" });
  expect(parts.systemKinds("duct").some(row => row.id === id)).toBe(false);
  expect(withUpgradePolicy(() => false, () => serviceWriteRefusal(id, "system", "Port"))).toMatch(/older version/);
  expect(serviceById(id)).toMatchObject({ asSystem: true, asLoad: false, quantities: [] });
  expect(serviceById(id)?.adapter).toBeUndefined();
  expect(serviceById(id)?.solver).toBeUndefined();
  expect(systemRules(id)).toMatchObject({ domain: "pipe", flowUnit: "" });
  expect(pipeFamilyOf(id)).toBeNull();
  expect(primaryQuantityKeyOf(id)).toBeNull();
  expect(pipeSizingService(id)).toEqual({ reason: expect.stringMatching(/no sizing method/i) });
  expect(drainSystemKinds().has(id)).toBe(false);
  expect(drainSystemKinds().has("condensate")).toBe(true);
});

it("keeps refrigerant roles on separate ports and systems after a reload", async () => {
  let model: ModelState = { modelId: "test", revision: asRevision(0), settings: DEFAULT_SETTINGS, connections: [], elements: {} };
  const output = await runScript(script, { slice: sliceModel(model, script.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: "sha256:refrigerant" });
  if (output.kind !== "edits") throw new Error(JSON.stringify(output));
  for (const batch of output.batches) {
    const result = withUpgradePolicy(() => true, () => executeCommand(model, batch));
    if (!result.ok) throw new Error(result.error.message);
    model = result.model;
  }
  const reopened = readModelSnapshot(JSON.stringify(model), "refrigerant test");
  expect(validateModel(reopened)).toEqual([]);
  const type = reopened.elements["example.refrigerant-unit"];
  if (type?.kind !== "part_type") throw new Error("Missing equipment");
  const unit = Object.values(reopened.elements).find(e => e.kind === "part");
  if (unit?.kind !== "part") throw new Error("Missing unit");
  expect(hasThermalSide(reopened.elements, unit)).toBe(true);
  for (const unavailable of [undefined, { ...type, deleted: true as const }]) {
    const elements = { ...reopened.elements };
    if (unavailable) elements[type.id] = unavailable;
    else delete elements[type.id];
    expect(hasThermalSide(elements, unit)).toBe(false);
    expect(hydronicPlantRoleFor(elements, unit, "liquid")).toBeNull();
    expect(isHydronicPlantOutlet(elements, unit, "liquid")).toBe(false);
  }
  for (const systemScope of ["refrigerant", "dx", "vrf"]) {
    expect(hydronicSystems(reopened.elements, { systemScope }).map(row => row.systemKind).sort()).toEqual(services.map(s => s.id).sort());
  }
  // All three services use USERDEFINED in IFC. Read the file back to check that
  // a downstream model can tell both the systems and their ports apart.
  const { text } = exportIfc({ model: reopened, project: { id: "8e4b2d17-3c6a-4f95-b0d1-5a7e9c2f4b31", name: "Refrigerant round trip" }, timeStamp: "2026-12-19T00:00:00" });
  const source = readIfcSource(text, { sourceId: "refrigerant", label: "Refrigerant", disciplines: ["mechanical"] });
  const portKinds = source.products.flatMap(product => product.ports.map(connector => connector.systemKind));
  for (const { id, lineCode, objectType, port, end } of services) {
    expect(source.groups.find(group => group.stated?.systemKind === id)).toMatchObject({ predefinedType: "USERDEFINED", objectType });
    expect(hydronicPlantRoleFor(reopened.elements, unit, port)).toBe(end === "start" ? "source" : "load");
    expect(isHydronicPlantOutlet(reopened.elements, unit, port)).toBe(end === "start");
    expect(portKinds).toContain(id);
    const systemId = "system-" + port;
    expect(systemLineCode(reopened.elements, systemId)).toBe(lineCode);
    expect(type.definition.connectors.find(c => c.id === port)?.systemKind).toBe(id);
    expect(reopened.elements[systemId]).toMatchObject({ kind: "mep_system", domain: "pipe", systemKind: id });
    expect(reopened.elements["sample-" + port + "-s1"]).toMatchObject({ systemId, links: { [end]: { port } } });
    expect(pipeSystemReport(reopened, systemId)?.kind).toBe("not_calculated");
  }
});
