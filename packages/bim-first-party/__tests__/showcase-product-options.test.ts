/** @jest-environment node */
import {
  builtinPartTypes, DEFAULT_SETTINGS, executeCommand, partTypeImportReport, partTypeIssues, resolveConnectors,
  resolveGeometry, starterConnectionType, withUpgradePolicy,
  type Command, type ModelState, type PartTypeDefinition, type SystemKind,
} from "@permitzip/bim-kernel";

const library = builtinPartTypes();
function selected(model: string, values: PartTypeDefinition["typeValues"] = {}) {
  const row = library.find(e => e.definition.typeValues.model_number === model);
  if (!row) throw new Error("Missing product " + model);
  const def = { ...row.definition, typeValues: { ...row.definition.typeValues, ...values } };
  expect(partTypeIssues(def)).toEqual([]);
  expect(partTypeImportReport(def).problems).toEqual([]);
  return {
    def, geometry: resolveGeometry(def),
    ports: Object.fromEntries(resolveConnectors(def).map(port => [port.id, port])),
  };
}

test("the 50FC cooling-only model retains air, control and condensate services without a burner", () => {
  const { ports, def } = selected("50FC-A06 · 5 ton · cooling only", { outdoor_cfm: 400, supply_cfm: 2000 });
  expect(def.typeValues).toMatchObject({ weight: 511, voltage: 460, mca: 13, mocp: 20, heating_btuh: 0 });
  expect(ports.outdoor_air).toMatchObject({ flow: 400, flowDirection: "in" });
  expect(ports.supply).toMatchObject({ flow: 2000, width: 307, height: 451 });
  expect(ports.return).toMatchObject({ width: 652, height: 277 });
  expect(ports.condensate?.diameter).toBeCloseTo(19.05);
  expect(ports.gas).toBeUndefined();
  expect(ports.flue).toBeUndefined();
  expect(selected("48FCDA06 · 5 ton · gas heat").ports.gas?.systemKind).toBe("natural_gas");
});

test("field curb adjustment moves the fan, while the passive hood has no motor", () => {
  const a = selected("G-080-VG", { curb_height: 250 });
  const b = selected("G-080-VG", { curb_height: 400 });
  expect(a.ports.inlet).toMatchObject({ width: 254, height: 254 });
  expect(b.ports.inlet?.position).toEqual(a.ports.inlet?.position);
  expect(b.ports.power!.position[2] - a.ports.power!.position[2]).toBe(150);
  expect(a.geometry).not.toEqual(b.geometry);
  const hood = selected("GRSR-8");
  expect(hood.ports.inlet?.width).toBe(203.2);
  expect(hood.ports.power).toBeUndefined();
  const cabinet = selected("CSP-A390", { airflow: 300 });
  expect(cabinet.ports.inlet).toMatchObject({ flow: 300, flowDirection: "in", width: 203.2 });
  expect(cabinet.ports.discharge).toMatchObject({ flow: 300, flowDirection: "out" });
});

test("the chiller supplies the perimeter coil and the CDU sides have opposite roles", () => {
  const chiller = selected("Ascend ACR 250 · 6V DFC1");
  expect(chiller.ports.outlet).toMatchObject({ flow: 600, flowDirection: "out", systemKind: "chilled_water_supply", diameter: 152.4 });
  expect(chiller.geometry.filter(g => g.kind === "cylinder" && g.radius === 476.5)).toHaveLength(12);
  const low = selected("CyberAir CFD-180-C", { stand: 450 });
  const high = selected("CyberAir CFD-180-C", { stand: 500 });
  expect(low.ports.chw_in).toMatchObject({ flow: 83, flowDirection: "in", systemKind: "chilled_water_supply" });
  expect(high.ports.return!.position[2] - low.ports.return!.position[2]).toBeCloseTo(50);
  expect(high.ports.condensate?.diameter).toBeCloseTo(28.575);
  const cdu = selected("CyberCool SCR14103 W · 2+1", { facility_mm: 127, technology_mm: 76.2 });
  expect(cdu.ports.facility_supply).toMatchObject({ flowDirection: "in", diameter: 127 });
  expect(cdu.ports.facility_return).toMatchObject({ flowDirection: "out", diameter: 127 });
  expect(cdu.ports.technology_supply).toMatchObject({ flowDirection: "out", diameter: 76.2 });
  expect(cdu.ports.technology_return).toMatchObject({ flowDirection: "in", diameter: 76.2 });
  expect(cdu.ports.power?.voltage).toBe(400);
});

test.each([18, 24])("Gold Series %i kW agrees with the electrical connection schedule", kw => {
  const { def, ports } = selected("DRE-52-" + kw);
  expect(ports.cw?.position[2]).toBeCloseTo(5.25 * 25.4);
  expect(ports.cw?.diameter).toBe(31.75);
  expect(ports.hw?.direction).toEqual([0, 0, 1]);
  expect(ports.tp_relief?.flowDirection).toBe("out");
  expect(ports.power).toMatchObject({ flow: kw * 1000, voltage: 480, poles: 3 });
  expect(starterConnectionType(String(def.typeValues.default_connection_type))).toMatchObject({ loadVa: kw * 1000, voltage: 480, poles: 3 });
});

test.each([["39228", 38.1], ["39016", 50.8]] as const)("the Sure-Vent %s keeps its nominal inlet as the riser grows", (sku, mm) => {
  const a = selected("Sure-Vent " + sku, { riser: 120 });
  const b = selected("Sure-Vent " + sku, { riser: 250 });
  expect(a.geometry).not.toEqual(b.geometry);
  expect(a.ports.vent_in?.diameter).toBeCloseTo(mm);
  expect(b.ports.vent_in).toMatchObject({ flowDirection: "out", position: [0, 0, 0], systemKind: "vent" });
});

test("P302H shares the two smaller NPT bodies and leaves the spring vent independent", () => {
  const a = selected("P302H · 1.25–1.5 in NPT", { connection_size: 38.1 });
  expect(a.ports.in).toMatchObject({ systemKind: "natural_gas", diameter: 38.1, direction: [0, 0, -1] });
  expect(a.ports.out!.position[2]).toBeCloseTo(4.5 * 25.4);
  expect(a.ports.vent).toMatchObject({ diameter: 25.4, systemKind: "plumbing_gas.regulator_vent" });
  const b = selected("P302H · 2 in NPT");
  expect(b.ports.out!.position[2]).toBeCloseTo(6.13 * 25.4);
  expect(b.ports.out!.diameter).toBeCloseTo(50.8);
  expect(b.ports.vent).toMatchObject({ diameter: 25.4, systemKind: "plumbing_gas.regulator_vent" });
});

test("a regulator spring vent cannot connect to a drainage vent or a supply gas run", () => {
  const { def, ports } = selected("P302H · 2 in NPT");
  const run = (m: ModelState, cmd: Command) => withUpgradePolicy(() => true, () => executeCommand(m, cmd));
  const level = run({
    modelId: "regulator-test", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS,
  }, { type: "create_level", levelId: "floor", name: "Floor", elevationMm: 0 });
  if (!level.ok) throw new Error(level.error.message);
  const placed = run(level.model, {
    type: "place_part", partId: "regulator", typeId: "regulator-type", partType: def, levelId: "floor",
    position: { x: 0, y: 0 }, offsetMm: 0, rotationDeg: 0, mark: "GR", values: {},
  });
  if (!placed.ok) throw new Error(placed.error.message);
  const [x, y, elevationMm] = ports.vent!.position;
  const route = (kind: SystemKind) => run(placed.model, {
    type: "route_run", idPrefix: "pipe", levelId: "floor", domain: "pipe",
    size: { shape: "pipe", nominalMm: 25.4, material: "black_steel", spec: "sch40" },
    elevationMm, system: { id: "run-system", name: kind, kind },
    from: { kind: "part", partId: "regulator", connectorId: "vent" }, points: [{ x, y: y + 1200 }],
  });
  for (const kind of ["vent", "natural_gas"]) {
    const result = route(kind);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("profile_incompatible");
  }
  expect(route("plumbing_gas.regulator_vent").ok).toBe(true);
});
