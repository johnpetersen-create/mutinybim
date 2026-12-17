/** @jest-environment node */
import {
  DEFAULT_SETTINGS, executeCommand, localBounds, materialOf, partTypeImportReport, partTypeDefinitionSchema,
  partTypeIssues, resolveConnectors, resolveGeometry, withUpgradePolicy, type Command, type ModelState,
} from "@permitzip/bim-kernel";
import { pumpProducts } from "../src/library/pump-products";
import { plumbingStarterTypes } from "../src/library/plumbing";

const entries = pumpProducts(plumbingStarterTypes("test"));
const product = (model: string) => {
  const match = entries.find(({ definition }) => definition.typeValues.model_number === model);
  if (!match) throw new Error("Missing " + model);
  return match.definition;
};

it("places each sourced pump or structure with registered materials and valid ports", () => {
  const initial: ModelState = { modelId: "pumps", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const level = executeCommand(initial, { type: "create_level", levelId: "L1", name: "Ground", elevationMm: 0 } as Command);
  if (!level.ok) throw new Error(level.error.message);
  expect(entries).toHaveLength(5);
  for (const { id, definition } of entries) {
    partTypeDefinitionSchema.parse(definition);
    expect(partTypeIssues(definition)).toEqual([]);
    expect(partTypeImportReport(definition).problems).toEqual([]);
    for (const primitive of definition.geometry) expect(materialOf(String(primitive.material))).toBeTruthy();
    const placed = withUpgradePolicy(() => true, () => executeCommand(level.model, {
      type: "place_part", partId: "part-1", typeId: id, partType: definition, levelId: "L1", position: { x: 0, y: 0 }, mark: "P-1",
    } as Command));
    if (!placed.ok) throw new Error(id + " " + placed.error.message);
    expect(placed.model.elements["part-1"]?.kind).toBe("part");
  }
});

it.each([
  ["VSPV-2060-2-D", 2, 7, 24],
  ["VSPV-6060-2-D", 2.5, 7.5, 26],
] as const)("locates both %s flanges and one package feeder", (model, bore, rise, spacing) => {
  const ports = resolveConnectors(product(model));
  const flanges = ports.filter(p => p.endType === "plumbing_gas.flanged");
  expect(flanges).toHaveLength(2);
  for (const p of flanges) {
    expect(p.position[2]).toBeCloseTo(25.4 * rise);
    expect(Math.abs(p.position[1])).toBeCloseTo(25.4 * spacing / 2);
    expect(p.diameter).toBeCloseTo(25.4 * bore);
  }
  expect(ports.filter(p => p.systemKind === "power")).toHaveLength(1);
  expect(ports.find(p => p.systemKind === "electrical.controls")?.openAsDesigned).toBe(true);
});

it("resizes the field inlet independently of the Series C pump discharge", () => {
  const d = product("C-2R.A-½-2-1A");
  for (const inlet_size of [50.8, 76.2, 101.6]) {
    const resized = { ...d, typeValues: { ...d.typeValues, inlet_size } };
    expect(partTypeIssues(resized)).toEqual([]);
    const ports = resolveConnectors(resized);
    expect(ports.find(p => p.id === "in")?.diameter).toBe(inlet_size);
    expect(ports.find(p => p.id === "out")).toMatchObject({ systemKind: "plumbing_gas.sump_discharge", diameter: 50.8 });
  }
});

it("raises the W-MH-1 rim without moving the pipe stubs", () => {
  const d = product("48 in MH · PBU / BST");
  const stack = (riser_height: number) => ({ ...d, typeValues: { ...d.typeValues, riser_height } });
  const min = stack(304.8);
  const max = stack(1219.2);
  expect(resolveConnectors(min)).toEqual(resolveConnectors(max));
  expect(localBounds(resolveGeometry(max)).max[2] - localBounds(resolveGeometry(min)).max[2]).toBeCloseTo(914.4);
});

it("keeps the DH152 vent open and each motor and alarm independent, with pump removal clearance", () => {
  const d = product("DH152-93 duplex grinder");
  const ports = resolveConnectors(d);
  expect(ports.find(p => p.systemKind === "vent")?.openAsDesigned).toBe(true);
  expect(ports.find(p => p.systemKind === "plumbing_gas.force_main")).toMatchObject({ diameter: 31.75, endType: "plumbing_gas.threaded" });
  expect(ports.filter(p => p.systemKind === "power" && p.voltage === 240 && p.motorHp === 1)).toHaveLength(2);
  expect(ports.filter(p => p.systemKind === "electrical.controls")).toHaveLength(2);
  expect(partTypeIssues({ ...d, typeValues: { ...d.typeValues, service_depth: 914 } })).not.toEqual([]);
});
