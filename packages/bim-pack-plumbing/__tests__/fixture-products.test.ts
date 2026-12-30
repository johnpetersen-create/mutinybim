/** @jest-environment node */
import {
  builtinPartType, builtinPartTypes, materialOf, partTypeDefinitionSchema, partTypeImportReport, partTypeIssues,
  resolveConnectors, resolveGeometry, starterConnectionType,
} from "@permitzip/bim-kernel";
import { fixtureProducts } from "../src/library/fixture-products";
import { plumbingStarterTypes } from "../src/library/plumbing";

const products = fixtureProducts(plumbingStarterTypes("1.0.0"));
function fixture(model: string) {
  const entry = products.find(row => row.definition.typeValues.model_number === model);
  if (!entry) throw new Error("Missing fixture " + model);
  return entry.definition;
}

it("keeps the original types registered and resolves all manufacturer services and finishes", () => {
  const registered = new Set(builtinPartTypes().map(row => row.id));
  expect(new Set(products.map(row => row.id)).size).toBe(27);
  for (const { id, definition } of products) {
    const v = definition.typeValues;
    expect(registered.has(id)).toBe(true);
    expect(registered.has(String(v.reference_type))).toBe(true);
    expect(v.cut_sheet).toMatch(/^https:\/\//);
    if (v.default_connection_type) expect(starterConnectionType(String(v.default_connection_type))).toBeTruthy();
    partTypeDefinitionSchema.parse(definition);
    expect(partTypeIssues(definition)).toEqual([]);
    expect(partTypeImportReport(definition).problems).toEqual([]);
    for (const prim of resolveGeometry(definition)) expect(prim.material && materialOf(prim.material)).toBeTruthy();
    for (const port of resolveConnectors(definition)) if (port.domain === "pipe") expect(port.endType).toBeTruthy();
  }
});

it("coordinates drain and vent schedules with each offered outlet diameter", () => {
  const variable = products.filter(p => p.definition.typeValues.size_parameter);
  expect(variable.length).toBe(6);
  for (const { definition } of variable) {
    const v = definition.typeValues;
    const sizes = String(v.size_options_mm).split(",").map(Number);
    const ids = String(v.connection_types_by_size).split(",");
    const key = String(v.size_parameter);
    expect(ids[sizes.indexOf(Number(v[key]))]).toEqual(v.default_connection_type);
    sizes.forEach((mm, index) => {
      const id = ids[index]!;
      const def = { ...definition, typeValues: { ...v, [key]: mm, default_connection_type: id } };
      expect(partTypeIssues(def)).toEqual([]);
      expect(partTypeImportReport(def).problems).toEqual([]);
      expect(resolveConnectors(def)[0]?.diameter).toBeCloseTo(mm);
      const sizes = starterConnectionType(id)?.quantities?.sizes;
      expect(key === "vent_size" ? sizes?.v : sizes?.w).toBe(Math.round(mm / 25.4) + '"');
      if (mm !== v[key]) expect(resolveGeometry(def)).not.toEqual(resolveGeometry(definition));
    });
  }
});

it("distinguishes hot water, optional tempering, pumped discharge, signal and switched feeder ports", () => {
  const d = fixture("AM16-BAS");
  const byId = Object.fromEntries(resolveConnectors(d).map(port => [port.id, port]));
  expect(byId.hw).toMatchObject({ systemKind: "domestic_hot_water", flowDirection: "in" });
  expect(byId.cw).toMatchObject({ systemKind: "domestic_cold_water", openAsDesigned: true });
  expect(byId.w).toMatchObject({ systemKind: "indirect_waste", diameter: 15.875, flow: 18.5, flowDirection: "out" });
  expect(byId.power).toMatchObject({ role: "load", voltage: 208, poles: 3, flow: Math.round(208 * 52.5 * Math.sqrt(3)) });
  expect(byId.probe?.systemKind).toEqual("electrical.controls");
  for (const id of ["fan", "feeder", "rinsePower"]) expect(byId[id]).toMatchObject({ role: "source", voltage: 208 });
  expect(byId.detergent?.systemKind).toBe("plumbing_gas.detergent");
  expect(byId.rinse?.systemKind).toBe("plumbing_gas.rinse_agent");
  expect(starterConnectionType(String(d.typeValues.default_connection_type))).toMatchObject({ loadVa: byId.power?.flow, voltage: 208, poles: 3 });
});

it("retains separate basket outlets for each stainless sink bowl", () => {
  const ports = resolveConnectors(fixture("E3C16X20-2-18X"));
  expect(ports.filter(port => port.systemKind === "sanitary").map(port => port.id)).toEqual(["w", "w2", "w3"]);
});

it("moves the LR2522 bowl, faucet and rough-in points together with the countertop", () => {
  const sink = fixture("LR2522");
  const lowered = { ...sink, typeValues: { ...sink.typeValues, deck_height: 840 } };
  expect(lowered.typeValues).toMatchObject({ width: 635, depth: 22 * 25.4, height: 8.125 * 25.4 });
  expect(partTypeImportReport(lowered).problems).toEqual([]);
  expect(resolveGeometry(lowered)).not.toEqual(resolveGeometry(sink));
  const ports = Object.fromEntries(resolveConnectors(lowered).map(c => [c.id, c]));
  expect(ports.w).toMatchObject({ position: [0, -25.4, 840 - 8.125 * 25.4 - 56], flowDirection: "out" });
  expect(ports.cw).toMatchObject({ position: [101.6, 8.25 * 25.4, 720], flowDirection: "in" });
  expect(ports.hw).toMatchObject({ position: [-101.6, 8.25 * 25.4, 720], flowDirection: "in" });
});

it("measures the Highline rough-in from the finished wall and keeps the original ports readable", () => {
  // Kohler K-3999 specification, p. 3. The body is 756 mm deep with 19 mm behind the lid.
  const id = "builtin:plumbing-wc-flush-tank-kohler-k-3999@";
  const tank = fixture("K-3999");
  const ports = (def: typeof tank) => Object.fromEntries(resolveConnectors(def).map(c => [c.id, c.position]));
  const wall = 756 / 2 + 19;
  expect(ports(tank)).toMatchObject({ w: [0, wall - 305, 0], cw: [-114, wall, 127] });
  const geometry = resolveGeometry(tank);
  expect(geometry).toContainEqual(expect.objectContaining({ kind: "box", center: [0, 269, 776], size: [460, 218, 36] }));
  expect(geometry).toContainEqual(expect.objectContaining({ kind: "cylinder", center: [0, wall - 305, 13], radius: 50 }));
  expect(geometry).toContainEqual(expect.objectContaining({ kind: "cylinder", center: [-114, wall - 35, 127], axis: "y" }));
  expect(ports(builtinPartType(id + "1")!.definition)).toMatchObject({ w: [0, 73, 0], cw: [-114, 378, 127] });
  expect(builtinPartTypes().filter(row => row.id.startsWith(id)).map(row => row.id)).toEqual([id + "2"]);
});

it("offers the regular ZN415B 6 in top with three screws while keeping the original drain readable", () => {
  const id = "builtin:plumbing-floor-drain-zurn-z415b-nh@";
  const drain = fixture("Z415B NH");
  const old = builtinPartType(id + "1")!.definition;
  const screws = (def: typeof drain) => resolveGeometry(def).filter(g => g.kind === "cylinder" && g.radius === 4);
  expect(screws(old)).toHaveLength(2);
  expect(screws(drain)).toHaveLength(3);
  expect(builtinPartTypes().filter(row => row.id.startsWith(id)).map(row => row.id)).toEqual([id + "2"]);
  expect(drain.typeValues.reference_notes).toContain("FD28");
  expect(drain.typeValues.material_id).toBe("plumbing_gas.cast_iron_dwv");
  expect(resolveConnectors(drain)).toEqual(resolveConnectors(old));
  const strainer = resolveGeometry(drain).filter(g => g.material === "plumbing_gas.polished_nickel_bronze");
  expect(strainer).toHaveLength(2);
  expect(strainer).toContainEqual(expect.objectContaining({ kind: "cylinder", radius: 76 }));
  expect(resolveGeometry(old).filter(g => g.material === "plumbing_gas.stainless_304")).toHaveLength(2);
});
