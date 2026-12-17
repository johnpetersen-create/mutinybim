/** @jest-environment node */
import { asElementId, withUpgradePolicy, type ModelState, type PartConnector, type PartTypeElement } from "@permitzip/bim-kernel";
import { exportIfc, importIfc } from "../src";
import { hostModel } from "./i9-fixtures";

const port: PartConnector = {
  id: "power", label: "Power", domain: "electrical", systemKind: "power", shape: "none", voltage: 230, poles: 2,
  position: [0, 0, 500], direction: [0, 0, 1],
};

function exportAndRead(connectors: PartConnector[]) {
  const base = hostModel();
  const type: PartTypeElement = {
    kind: "part_type", id: asElementId("air"), version: 1, authoredRev: {},
    definition: {
      familyName: "Air handler", typeName: "Two inputs", category: "mechanical_equipment",
      typeParams: [], typeValues: {}, instanceParams: [], tagFields: ["mark"], source: { kind: "builtin", libraryVersion: "1" },
      connectors,
      geometry: [{ kind: "box", center: [0, 0, 250], size: [500, 500, 500] }],
      symbol: [{ kind: "rect", center: [0, 0], size: [500, 500] }],
    },
  };
  const model: ModelState = { ...base, elements: { ...base.elements, air: type, unit: {
    id: asElementId("unit"), kind: "part", version: 1, authoredRev: {}, typeId: type.id, levelId: asElementId("L1"),
    mark: "AH1", position: { x: 0, y: 0 }, offsetMm: 0, rotationDeg: 0, values: {},
  } } };
  const { text } = exportIfc({ model, project: { id: "8e4b2d17-3c6a-4f95-b0d1-5a7e9c2f4b31", name: "Rating scope" }, timeStamp: "2026-12-10T00:00:00Z" });
  expect(text).not.toMatch(/firm.note|private note/);
  const read = (file: string) => withUpgradePolicy(() => true, () => importIfc(file, {
    model: base, referenceId: "ref", sourceKey: "rt", sourceId: "v1", label: "Rating scope", disciplines: ["mechanical", "electrical"],
  }).records.flatMap((r) => r.kind === "part_type" ? r.definition.connectors : []));
  return { text, read };
}

it("shares the standard voltage and poles without sharing a second rating or private connector values", () => {
  const { text, read } = exportAndRead([
    { ...port, values: { "electrical.rated_voltages": "208/230", "firm.note": "private note" } },
    { ...port, id: "aux", label: "Aux", position: [80, 0, 500] },
  ]);
  const ports = read(text);
  expect(ports.find((p) => p.label === "Power")).toMatchObject({ voltage: 230, poles: 2, values: { "electrical.rated_voltages": "208/230" } });
  expect(ports.find((p) => p.label === "Aux")).toMatchObject({ voltage: 230, poles: 2 });
  expect(ports.find((p) => p.label === "Aux")?.values).toBeUndefined();
  const unknown = read(text.replace("electrical.rated_voltages", "firm.note"));
  expect(unknown).toHaveLength(2);
  expect(unknown.every((p) => p.voltage === 230 && p.poles === 2 && !p.values)).toBe(true);
});

it("preserves the service when IFC classifications collide and display names mislead", () => {
  const { text, read } = exportAndRead([
    { ...port, label: "Battery Charger" },
    { ...port, id: "aux", label: "Auxiliary", position: [80, 0, 500], systemKind: "electrical.battery_dc" },
    { ...port, id: "control", label: "Monitoring", position: [160, 0, 500], systemKind: "electrical.controls" },
    { id: "inlet", label: "Intake", domain: "duct", systemKind: "mechanical.combustion_air", position: [-120, 0, 500], direction: [0, 0, 1], shape: "round", diameter: 80 },
  ]);
  const ports = read(text);
  expect(ports.find((p) => p.label === "Battery Charger")?.systemKind).toBe("power");
  expect(ports.find((p) => p.label === "Auxiliary")?.systemKind).toBe("electrical.battery_dc");
  expect(ports.find((p) => p.label === "Monitoring")?.systemKind).toBe("electrical.controls");
  expect(ports.find((p) => p.label === "Intake")?.systemKind).toBe("mechanical.combustion_air");
  // A contradictory declared kind cannot become a circuit just because the label is ambiguous.
  const conflicting = read(text.replace("'electrical.battery_dc'", "'lighting'"));
  expect(conflicting.find((p) => p.label === "Auxiliary")?.systemKind).toBe("other");
});
