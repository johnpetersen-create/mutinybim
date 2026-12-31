/**
 * @jest-environment node
 *
 * `equipment-air-clearance-missing`: equipment that takes in outdoor air or
 * rejects heat, whose type keeps no space clear for that air. A closed screen
 * 2 in. off an outdoor air hood passed every check, because the clearance
 * check only measures zones a type declares and this one declared a single
 * service zone on another side.
 */
import { readModelSnapshot, DEFAULT_SETTINGS, PART_TYPE_POINT, planCommit, withUpgradePolicy, type ClearanceZone, type Command, type ModelState, type PartConnector, type PartInstance, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { PackSet, contribute, definePack, withPackSet } from "@permitzip/bim-kernel/packs";
import { DEFAULT_LINT_CONFIG, LintEngine } from "@permitzip/bim-lint";
import { unitAirPath } from "@permitzip/bim-pack-thermal";
import { mechanicalStarterTypes } from "../src/library/mechanical";
import { EQUIPMENT_AIR_CLEARANCE_RULE_ID as RULE } from "../src/lint/equipment-air-clearance";

const IN = 25.4;
const FT = 304.8;

let k = 0;
function run(model: ModelState, ...commands: Command[]): ModelState {
  return withUpgradePolicy(() => true, () => commands.reduce((m, command) => {
    const d = planCommit(m, [], { idempotencyKey: `eac-${++k}`, baseRevision: m.revision, actor: { id: "avery", name: "Avery", kind: "human" }, command }, () => "2026-12-26T00:00:00.000Z");
    if (!d.ok) throw new Error(`${command.type}: ${d.error.message}`);
    return d.model;
  }, model));
}
const roof = (): ModelState => run(
  { modelId: "eac", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS },
  { type: "create_level", levelId: "roof", name: "Roof", elevationMm: 12 * FT },
);
function engineOf(m: ModelState): LintEngine {
  const engine = new LintEngine();
  engine.build(m);
  return engine;
}
const CLEARANCE_RULES = [RULE, "clearance-intrusion"];
const check = (m: ModelState) => engineOf(m).check({ config: DEFAULT_LINT_CONFIG, onlyRules: CLEARANCE_RULES }).map((f) => [f.rule, f.severity, [...f.elementIds].sort(), f.message]);
const notChecked = (m: ModelState) => engineOf(m).availability(DEFAULT_LINT_CONFIG).find((r) => r.rule === RULE)?.notChecked;

const zone = (id: string, face: ClearanceZone["face"], depthIn = 36, purpose = "mechanical.airflow"): ClearanceZone => ({ id, name: id, purpose, face, depth: depthIn * IN });
const SERVICE = zone("service", "right", 36, "service_access");
const equipment = (familyName: string, rest: Pick<PartTypeDefinition, "geometry" | "connectors"> & Partial<PartTypeDefinition>): PartTypeDefinition => ({
  familyName, typeName: "Synthetic", category: "mechanical_equipment", typeParams: [], typeValues: {}, instanceParams: [],
  symbol: [{ kind: "rect", center: [0, 0], size: [30 * IN, 30 * IN], fill: "mask", pen: "medium" }], tagFields: ["mark"], source: { kind: "builtin", libraryVersion: "test" }, ...rest,
});
const air = (id: string, systemKind: PartConnector["systemKind"], flowDirection: "in" | "out", rest: Partial<PartConnector> = {}): PartConnector => ({
  id, label: id, domain: "duct", systemKind, flowDirection, position: [0, 0, 0], direction: [0, 0, -1], shape: "rect", width: 26 * IN, height: 8 * IN, endType: "mechanical.flanged", ...rest,
});
/** The hood hangs off the front (+X) end and opens downward, as most do. */
const HOOD = air("oa", "outside_air", "in", { position: [43.5 * IN, 0, 18 * IN], width: 10 * IN, height: 34 * IN, openAsDesigned: true, endType: "mechanical.atmosphere" });
const DUCTS = [air("sa", "supply_air", "out", { position: [-18 * IN, 0, 0] }), air("ra", "return_air", "in", { position: [15 * IN, 0, 0] })];
const CABINET: PartTypeDefinition["geometry"] = [
  { kind: "box", center: [0, 0, 21 * IN], size: [75 * IN, 47 * IN, 42 * IN] },
  { kind: "box", center: [43.5 * IN, 0, 27 * IN], size: [12 * IN, 36 * IN, 18 * IN] },
];
const AIR_PATH = unitAirPath({ fan: "draw_through", economizer: true, connectors: { supply: "sa", return: "ra", outdoor: "oa" } });
const rooftopUnit = (clearances: ClearanceZone[], rest: Partial<PartTypeDefinition> = {}) => equipment("Packaged rooftop unit", { geometry: CABINET, connectors: [...DUCTS, HOOD], clearances, ...AIR_PATH, ...rest });

const line = (id: string, bore: number, flowDirection: "in" | "out", position: [number, number, number] = [-15 * IN, 0, 14 * IN]): PartConnector => ({
  id, label: id, domain: "pipe", systemKind: "refrigerant", shape: "round", diameter: bore * IN, position, direction: [-1, 0, 0], flowDirection,
});
/** Vapor comes back in the larger line and liquid leaves in the smaller: the unit condenses it. */
const LINES_OUT = [line("suction", 0.625, "in"), line("liquid", 0.375, "out")];
const condensingUnit = (clearances: ClearanceZone[], connectors = LINES_OUT, rest: Partial<PartTypeDefinition> = {}) =>
  equipment("Condensing unit", { geometry: [{ kind: "box", center: [0, 0, 15 * IN], size: [30 * IN, 30 * IN, 30 * IN] }], connectors, clearances, ...rest });

const place = (id: string, type: PartTypeDefinition, xFt: number, rest: Partial<PartInstance> = {}): Command =>
  ({ type: "place_part", partId: id, typeId: `t-${id}`, partType: type, levelId: "roof", position: { x: xFt * FT, y: 0 }, mark: id.toUpperCase(), ...rest } as Command);
/** A closed ring of slatted panels with no gate, `gapIn` off the hood and well clear of the service side. */
function screen(gapIn: number): Command[] {
  const [x0, x1, y0, y1] = [-20 * FT, (49.5 + gapIn + 1) * IN, -12 * FT, 12 * FT];
  const ring = [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];
  return ring.map((start, i) => ({ type: "create_element", kind: "wall", elementId: `screen-${i + 1}`, levelId: "roof", placement: { kind: "line", start, end: ring[(i + 1) % 4]! }, size: { thicknessMm: 2 * IN, heightMm: 6 * FT } }));
}

describe(RULE, () => {
  it("reports the unit whose hood stands 2 in. from a closed screen, where the clearance check has nothing to measure", () => {
    const m = run(roof(), place("rtu-1", rooftopUnit([SERVICE]), 0), place("cu-1", condensingUnit([]), -12), ...screen(2));
    expect(check(m)).toEqual([
      [RULE, "warning", ["cu-1"], "CU-1 declares no clearance where its condenser air enters and leaves, so that space isn't checked"],
      [RULE, "warning", ["rtu-1"], "RTU-1 declares no clearance at its outdoor air intake (front) or where its condenser air enters and leaves, so that space isn't checked"],
    ]);
  });

  it("control: with the zones declared, the clearance check names the screen, and a screen set back passes both", () => {
    const rtu = rooftopUnit([SERVICE, zone("hood", "front"), zone("coil", "back"), zone("fan", "top", 72)]);
    const cu = condensingUnit([zone("coil", "back", 12), zone("fan", "top", 60)]);
    const close = check(run(roof(), place("rtu-1", rtu, 0), place("cu-1", cu, -12), ...screen(2)));
    expect(close.map(([rule, , ids]) => [rule, ids])).toEqual([["clearance-intrusion", ["rtu-1", "screen-2"]]]);
    expect(check(run(roof(), place("rtu-1", rtu, 0), place("cu-1", cu, -12), ...screen(48)))).toEqual([]);
  });

  it("clears when a placed part adds the zones its type lacks, and not when it switches them off", () => {
    let m = run(roof(), place("cu-1", condensingUnit([]), 0));
    const whole = (id: string, face: ClearanceZone["face"]) => ({ name: id, purpose: "mechanical.airflow", face, depth: 900 });
    m = run(m, { type: "set_part_clearances", id: "cu-1", scope: "instance", overrides: { coil: whole("coil", "back"), fan: whole("fan", "top") } });
    expect(check(m)).toEqual([]);
    const off = run(roof(), place("cu-2", condensingUnit([zone("coil", "back"), zone("fan", "top")]), 0), { type: "set_part_clearances", id: "cu-2", scope: "instance", overrides: { fan: { off: true } } });
    expect(check(off).map(([rule]) => rule)).toEqual([RULE]);
  });

  it("asks for the intake's own face: a zone on another side, one that misses the opening or one that only keeps out foreign systems is not enough", () => {
    const names = (z: ClearanceZone) => check(run(roof(), place("rtu-1", rooftopUnit([zone("coil", "back"), zone("fan", "top"), z]), 0))).map(([, , , message]) => message);
    const missing = ["RTU-1 declares no clearance at its outdoor air intake (front), so that space isn't checked"];
    expect(names(SERVICE)).toEqual(missing);
    expect(names({ ...zone("hood", "front"), width: 6 * IN, offset: 20 * IN })).toEqual(missing);
    expect(names({ ...zone("hood", "front"), excludes: "foreign_systems" })).toEqual(missing);
    expect(names(zone("hood", "front"))).toEqual([]);
  });

  it("measures the zone's height against the intake's: a clear strip below a high louver is not enough", () => {
    // The louver's middle is 1,500 mm up the front of a 2,000 mm cabinet.
    const louver = air("oa", "outside_air", "in", { position: [400, 0, 1500], direction: [1, 0, 0], width: 600, height: 400, openAsDesigned: true, endType: "mechanical.atmosphere" });
    const unit = (front: Partial<ClearanceZone>) => equipment("Tall unit", { geometry: [{ kind: "box", center: [0, 0, 1000], size: [800, 800, 2000] }], connectors: [louver], clearances: [{ ...zone("louver", "front"), ...front }] });
    const found = (front: Partial<ClearanceZone>, offsetMm: number) => check(run(roof(), place("oau-1", unit(front), 0, { offsetMm }))).map(([, , , message]) => message);
    const missing = ["OAU-1 declares no clearance at its outdoor air intake (front), so that space isn't checked"];
    for (const raisedMm of [0, 600]) {
      expect(found({ height: 500 }, raisedMm)).toEqual(missing);
      expect(found({ height: 2000 }, raisedMm)).toEqual([]);
      expect(found({}, raisedMm)).toEqual([]);
    }
    // Measured from the roof, 1,800 mm reaches the louver of a unit on the roof and not of one raised 600 mm.
    expect(found({ height: 1800, fromFloor: true }, 0)).toEqual([]);
    expect(found({ height: 1800, fromFloor: true }, 600)).toEqual(missing);
  });

  it.each([
    ["on_side", "top", [0, 0, 1], [0, 0, 30 * IN], "back"],
    ["turned_over", "left", [0, 1, 0], [0, 15 * IN, 20 * IN], "right"],
  ] as const)("reads a unit placed %s as it stands: its %s intake and the zone there turn together", (mount, face, direction, position, placedFace) => {
    const intake = air("oa", "outside_air", "in", { position: [...position], direction: [...direction], width: 10 * IN, height: 10 * IN, openAsDesigned: true, endType: "mechanical.atmosphere" });
    const unit = (clearances: ClearanceZone[]) => equipment("Outdoor air unit", { geometry: [{ kind: "box", center: [0, 0, 15 * IN], size: [30 * IN, 30 * IN, 30 * IN] }], connectors: [intake], clearances });
    const placed = (clearances: ClearanceZone[]) => check(run(roof(), place("oau-1", unit(clearances), 0, { mount, rotationDeg: 30, offsetMm: 40 * IN })));
    expect(placed([zone("intake", face)])).toEqual([]);
    // Drawn on the side the intake is on once placed, the zone turns away from it.
    for (const clearances of [[], [zone("elsewhere", placedFace)]]) {
      expect(placed(clearances)).toEqual([[RULE, "warning", ["oau-1"], `OAU-1 declares no clearance at its outdoor air intake (${placedFace}), so that space isn't checked`]]);
    }
  });

  it("takes any three clear sides beside the intake for the condenser when none is called airflow", () => {
    const plain = (face: ClearanceZone["face"]) => zone(face, face, 36, "service_access");
    const found = (...faces: ClearanceZone["face"][]) => check(run(roof(), place("cu-1", condensingUnit(faces.map(plain)), 0))).length;
    expect(found("right", "back")).toBe(1);
    expect(found("right", "back", "top")).toBe(0);
  });

  it("passes the library's detailed rooftop units and reports the generic one, which declares no zones", () => {
    const units = mechanicalStarterTypes("test").filter((e) => e.definition.connectors.some((c) => c.systemKind === "outside_air" && c.flowDirection === "in") && /roof/i.test(e.definition.familyName));
    expect(units.length).toBeGreaterThan(2);
    const m = run(roof(), ...units.map((u, i) => place(`u-${i}`, u.definition, 20 * i)));
    const generic = units.findIndex((u) => u.id === "builtin:rtu-5-ton@3");
    expect(check(m).map(([rule, , ids]) => [rule, ids])).toEqual([[RULE, [`u-${generic}`]]]);
  });

  describe("no false alarms", () => {
    it("says nothing about ducted, indoor and passive equipment, and doesn't count it as unchecked", () => {
      const fan = mechanicalStarterTypes("test").find((e) => e.id === "builtin:inline-fan-10@1")!.definition;
      const splitAirHandler = rooftopUnit([], { connectors: [...DUCTS, line("suction", 0.875, "out"), line("liquid", 0.375, "in")], ...unitAirPath({ fan: "draw_through", economizer: false, connectors: { supply: "sa", return: "ra" } }) });
      const wallHead = condensingUnit([], [line("suction", 0.5, "out"), line("liquid", 0.25, "in")]);
      let m = run(roof(), place("ef-1", fan, 0), place("ahu-1", splitAirHandler, 20), place("fc-1", wallHead, 40), place("doas-1", rooftopUnit([], { sections: undefined, sectionLinks: undefined, schematic: undefined, connectors: [...DUCTS, air("oa", "outside_air", "in", { position: [37.5 * IN, 0, 30 * IN], direction: [1, 0, 0], endType: "mechanical.flanged" })] }), 60));
      // Its outdoor air is ducted to it, so nothing at the unit has to stay open.
      m = run(m, { type: "route_run", idPrefix: "oa", levelId: "roof", domain: "duct", size: { shape: "rect", width: 26 * IN, height: 8 * IN }, elevationMm: 30 * IN, system: { id: "sys-oa", kind: "outside_air", name: "Outdoor air" }, from: { kind: "part", partId: "doas-1", connectorId: "oa" }, points: [{ x: 75 * FT, y: 0 }] } as Command);
      expect(check(m)).toEqual([]);
      expect(notChecked(m)).toBeUndefined();
    });

    it("counts hung and undecided equipment as not checked, never as a finding or a pass", () => {
      const hung = { typeParams: [{ name: "mounting", label: "Mounting", kind: "text" as const }], typeValues: { mounting: "wall bracket" } };
      const m = run(
        roof(),
        place("cu-wall", condensingUnit([], LINES_OUT, hung), 0),
        place("erv-ceiling", rooftopUnit([], { hosting: "ceiling" }), 20),
        place("erv-rods", rooftopUnit([], { hosting: "suspended" }), 100),
        place("erv-plenum", rooftopUnit([], { hosting: "ceiling_space" }), 120),
        // Same line sizes both ways: nothing says which end condenses.
        place("vrf-1", condensingUnit([], [line("a", 0.375, "in"), line("b", 0.375, "out")]), 40),
        // Outdoor air that is neither ducted nor marked open.
        place("rtu-2", rooftopUnit([zone("coil", "back"), zone("fan", "top")], { connectors: [...DUCTS, { ...HOOD, openAsDesigned: undefined, endType: "mechanical.flanged" }] }), 60),
        // A box that says nothing about its air or heat.
        place("hp-1", condensingUnit([], []), 80),
      );
      expect(check(m)).toEqual([]);
      expect(notChecked(m)).toMatchObject({ count: 7, elementIds: expect.arrayContaining(["cu-wall", "erv-ceiling", "erv-rods", "erv-plenum", "vrf-1", "rtu-2", "hp-1"]) });
      expect(notChecked(m)?.message).toMatch(/^not checked for air clearance: 7 pieces of equipment/);
    });

    it("counts a saved copy as hung once the library says its type hangs from the ceiling", () => {
      const saved = rooftopUnit([]);
      const id = "zz:hung-unit@1";
      const library = PackSet.create([definePack({ id: "zz", name: "Test pack", version: "1.0.0", kernel: "^1.0.0" }, [
        contribute(PART_TYPE_POINT, [{ entry: { id, definition: { ...saved, hosting: "ceiling" } } }]),
      ])]);
      const m = run(roof(), { ...place("erv-1", saved, 0), typeId: id } as Command);
      expect(check(m)).toHaveLength(1);
      expect(withPackSet(library, () => check(m))).toEqual([]);
      expect(withPackSet(library, () => notChecked(m))).toMatchObject({ count: 1, elementIds: ["erv-1"] });
    });
  });
});

it("retains the saved REF condenser's clearance result with named lines", () => {
  const named = LINES_OUT.map(c => ({ ...c, systemKind: "mechanical.refrigerant_" + c.id }));
  for (const zones of [[], [zone("coil", "back"), zone("fan", "top")]]) {
    const old = readModelSnapshot(JSON.stringify(run(roof(), place("cu", condensingUnit(zones), 0))), "legacy REF");
    expect(check(old)).toHaveLength(zones.length ? 0 : 1);
    expect(check(run(roof(), place("cu", condensingUnit(zones, named), 0)))).toEqual(check(old));
  }
});

it("reads a declared condenser section the same way with REF or named lines, and stays unsure beside another loop", () => {
  const sections: PartTypeDefinition["sections"] = [{ id: "cond", role: "condenser", name: "Condenser" }];
  // Both lines run "out", so only the declared section can say that the unit rejects heat.
  const result = (kinds: string[]) => check(run(roof(), place("cu", condensingUnit([], kinds.map((systemKind, i) => ({ ...line("p" + i, 0.5, "out", [-15 * IN, i * 6 * IN, 14 * IN]), systemKind })), { sections }), 0)));
  const ref = result(["refrigerant", "refrigerant"]);
  expect(ref).toHaveLength(1);
  for (const role of ["suction", "liquid", "discharge"]) expect(result(["mechanical.refrigerant_" + role, "refrigerant"])).toEqual(ref);
  expect(result(["mechanical.refrigerant_liquid", "hydronic_supply"])).toEqual([]);
});
