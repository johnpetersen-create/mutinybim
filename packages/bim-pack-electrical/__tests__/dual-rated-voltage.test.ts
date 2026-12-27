/**
 * @jest-environment node
 *
 * Equipment nameplated 208/230 V (most residential split systems and air
 * handlers) is circuited from a 120/208 V panel or a 120/240 V one. A part
 * lists every rating: the connector value `electrical.rated_voltages`
 * ("208/230"), a `rated_voltages` parameter, or a text `voltage` parameter on
 * nameplate-only equipment. Found on a multifamily model where every 208/230 V
 * air handler was refused by its 120/208 V unit panel.
 */
import { PARTS_CONNECTOR_VALUES_FEATURE, resolveField, withUpgradePolicy, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { CONNECTED_LOAD_ONLY, ELECTRICAL_SCRIPT_READS, ElectricalLoadEngine, RATED_VOLTAGES_KEY, SUPPLY_FROM_HOST_KEY, electricalConnections, electricalConnectorOf, equipmentConnectionOf, loadRefusal, parseRatedVoltages, ratedVoltageOn, ratedVoltageText, voltageSystemFrom } from "@permitzip/bim-pack-electrical";
import { Building, distributionType } from "../../bim-kernel/__tests__/fixtures/electrical-building";

const builtin = { kind: "builtin", libraryVersion: "test" } as const;
const box = { geometry: [{ kind: "box" as const, center: [0, 0, 300] as [number, number, number], size: [600, 300, 600] as [number, number, number] }], symbol: [{ kind: "rect" as const, center: [0, 0] as [number, number], size: [600, 300] as [number, number] }] };

/** An air handler with a drawn 2-pole power connector, nameplate MCA 20 A. `rated` lists its voltages, if more than one. */
function airHandler(voltage: number, rated?: string): PartTypeDefinition {
  return {
    familyName: "Air handler",
    typeName: rated ? `${rated} V` : `${voltage} V`,
    category: "mechanical_equipment",
    typeParams: [{ name: "mca", label: "MCA", kind: "number", unit: "a" }, { name: "mocp", label: "MOCP", kind: "number", unit: "a" }],
    typeValues: { mca: 20, mocp: 30 },
    instanceParams: [],
    connectors: [{ id: "power", label: "Power", domain: "electrical", systemKind: "power", position: [0, 0, 300], direction: [0, 0, 1], shape: "none", voltage, poles: 2, ...(rated ? { values: { [RATED_VOLTAGES_KEY]: rated } } : {}) }],
    ...box,
    tagFields: ["mark"],
    source: builtin,
  };
}

/** A heat pump with no drawn connector: its nameplate `voltage` is text ("208/230"), circuited like a hardwired connection. */
const NAMEPLATE_HEAT_PUMP: PartTypeDefinition = {
  familyName: "Heat pump",
  typeName: "2 ton",
  category: "mechanical_equipment",
  typeParams: [{ name: "voltage", label: "Voltage", kind: "text" }, { name: "phase", label: "Phase", kind: "number", unit: "count" }, { name: "mca", label: "MCA", kind: "number", unit: "a" }, { name: "mop", label: "MOP", kind: "number", unit: "a" }],
  typeValues: { voltage: "208/230", phase: 1, mca: 15, mop: 20 },
  instanceParams: [],
  connectors: [],
  ...box,
  tagFields: ["mark"],
  source: builtin,
};

const PANELS = {
  lp208: distributionType("Panelboard", "125A 120/208V 1PH 3W", 208, "1", 24, 125, "125A MCB"),
  lp240: distributionType("Panelboard", "125A 120/240V 1PH 3W", 240, "1", 24, 125, "125A MCB"),
  hp480: distributionType("Panelboard", "225A 480Y/277V", 480, "3", 42, 225, "MLO"),
};

function building(): Building {
  const b = new Building();
  let x = 0;
  for (const [id, def] of Object.entries(PANELS)) {
    x += 2000;
    b.ok({ type: "place_part", partId: id, typeId: `type-${id}`, partType: def, levelId: "lvl-1", position: { x, y: 0 }, mark: id, values: { panel_name: id === "lp208" ? "LP-1A" : id === "lp240" ? "LP-2" : "HP-1" } });
  }
  return b;
}

/** Connector values are stored by a server that advertises them (every current one); an older one refuses them (write-gate). */
function place(b: Building, id: string, mark: string, def: PartTypeDefinition): void {
  withUpgradePolicy((f) => f === PARTS_CONNECTOR_VALUES_FEATURE, () => b.ok({ type: "place_part", partId: id, typeId: `type-${id}`, partType: def, levelId: "lvl-1", position: { x: 9000 + b.log.length * 1000, y: 4000 }, mark, values: {} }));
}

describe("dual-rated (208/230 V) equipment", () => {
  it("reads every rating from the text it is written in", () => {
    expect(parseRatedVoltages("24/48", "connector")).toEqual([24, 48]);
    expect(parseRatedVoltages("208/1/60")).toEqual([208]);
    expect(parseRatedVoltages("208/230")).toEqual([208, 230]);
    expect(parseRatedVoltages("208-230/1/60")).toEqual([208, 230]);
    expect(parseRatedVoltages("230 V")).toEqual([230]);
    expect(parseRatedVoltages(460)).toEqual([460]);
    expect(parseRatedVoltages("")).toEqual([]);
    expect(parseRatedVoltages("208 V / 230 VAC")).toEqual([208, 230]);
    expect(parseRatedVoltages("24/48")).toEqual([24, 48]);
    expect(parseRatedVoltages("208 – 230 V / 1 / 60 Hz")).toEqual([208, 230]);
    for (const unrelated of ["230 V only; not 208", "230 V, 208 W", "AH-208", "12080", "-208", "208/230/1/400", "208/230/3"]) {
      expect(parseRatedVoltages(unrelated)).toEqual([]);
    }
  });

  it("preserves three-phase suffixes and rejects conflicting pole or phase data", () => {
    const b = building();
    place(b, "hp3", "HP-3", { ...NAMEPLATE_HEAT_PUMP, typeValues: { voltage: "208/230/3/60", mca: 15, mop: 20 } });
    expect(equipmentConnectionOf(b.head.elements, "hp3")).toMatchObject({ poles: 3 });
    expect(b.refused({ type: "create_service_link", linkId: "bad-3", sourceId: "lp208", members: [{ elementId: "hp3" }] })).toMatch(/3-phase/);
    place(b, "hp4", "HP-4", { ...NAMEPLATE_HEAT_PUMP, typeValues: { ...NAMEPLATE_HEAT_PUMP.typeValues, voltage: "208-230V 3PH 60Hz" } });
    expect(equipmentConnectionOf(b.head.elements, "hp4")).toBeNull();
    place(b, "ah3", "AH-3", airHandler(230, "208/230/3/60"));
    expect(equipmentConnectionOf(b.head.elements, "ah3")).toMatchObject({ voltage: null, poles: null });
    expect(b.refused({ type: "create_service_link", linkId: "bad-ah", sourceId: "lp208", members: [{ elementId: "ah3" }] })).toMatch(/voltage/);
    place(b, "ah4", "AH-4", airHandler(230, "230 V only, not 208"));
    expect(b.refused({ type: "create_service_link", linkId: "bad-ah4", sourceId: "lp208", members: [{ elementId: "ah4" }] })).toMatch(/240 V/);
  });

  it("is served by 120/208 V and 120/240 V single-phase panels; a 230 V-only unit on 120/208 V is still refused", () => {
    const sys208 = voltageSystemFrom(208, 1)!;
    const sys240 = voltageSystemFrom(240, 1)!;
    const sys480 = voltageSystemFrom(480, 3)!;
    const dual = { connector: "power", voltage: 230, poles: 2, ratings: [208, 230] };
    const only230 = { connector: "power", voltage: 230, poles: 2 };
    expect(loadRefusal("1A-AH", dual, "LP-1A", sys208)).toBeNull();
    expect(loadRefusal("1A-AH", dual, "LP-2", sys240)).toBeNull();
    expect(loadRefusal("1A-AH", only230, "LP-1A", sys208)).toBe("1A-AH needs 240 V, 2 poles; LP-1A is 120/208 V 1-phase 3-wire, so it can't serve it");
    expect(loadRefusal("1A-AH", dual, "HP-1", sys480)).toBe("1A-AH needs 208/230 V, 2 poles; HP-1 is 277/480 V 3-phase 4-wire, so it can't serve it");
    // Control: a 208/230 V unit never lands on one pole at 120 V.
    expect(loadRefusal("1A-AH", { ...dual, poles: 1 }, "LP-1A", sys208)).toBe("1A-AH needs 208/230 V, 1 pole; LP-1A is 120/208 V 1-phase 3-wire, so it can't serve it");
    expect(ratedVoltageOn(dual, sys208)).toBe(208);
    expect(ratedVoltageOn(dual, sys240)).toBe(230);
    expect(ratedVoltageText(dual)).toBe("208/230");
    expect(ratedVoltageText(only230)).toBe("230");
  });

  it("is circuited with create_service_link from a 120/208 V panel, and carries its nameplate amps at 208 V", () => {
    const b = building();
    place(b, "ah1", "1A-AH", airHandler(230, "208/230"));
    place(b, "ah2", "1B-AH", airHandler(230));
    expect(electricalConnectorOf(b.head.elements, b.head.elements.ah1 as never, "power")).toEqual({ connector: "power", voltage: 230, poles: 2, ratings: [208, 230] });
    b.ok({ type: "create_service_link", linkId: "c-ah1", sourceId: "lp208", members: [{ elementId: "ah1" }] });
    expect(b.refused({ type: "create_service_link", linkId: "c-ah2", sourceId: "lp208", members: [{ elementId: "ah2" }] })).toBe("1B-AH needs 240 V, 2 poles; LP-1A is 120/208 V 1-phase 3-wire, so it can't serve it");
    const m = new ElectricalLoadEngine(CONNECTED_LOAD_ONLY).report(b.head, "lp208")?.links.find((l) => l.linkId === "c-ah1")?.members[0];
    expect(m?.from).toBe("mca");
    // 20 A MCA at the 208 V the panel supplies: 4,160 VA, so 20 A of line current on the 2-pole circuit (not 20 x 230 / 208).
    expect(m?.va).toBeCloseTo(20 * 208, 6);
    expect((m?.va ?? 0) / 208).toBeCloseTo(20, 6);
    expect(resolveField(b.head.elements, "ah1", "voltage_phase").text).toBe("208/230 V 1PH");
    expect(resolveField(b.head.elements, "ah2", "voltage_phase").text).toBe("230 V 1PH");
    b.valid();
  });

  it("uses the mounted device's actual panel voltage in tags, Properties and BIMScript", () => {
    const b = building();
    place(b, "host", "1A", airHandler(230, "208/230"));
    b.ok({ type: "create_service_link", linkId: "c-host", sourceId: "lp208", members: [{ elementId: "host" }] });
    withUpgradePolicy(() => true, () => b.ok({
      type: "place_part", partId: "unit", typeId: "type-host", levelId: "lvl-1", position: { x: 0, y: 0 },
      mark: "AH", values: { [SUPPLY_FROM_HOST_KEY]: true },
      host: { kind: "part", elementId: "host", at: { x: 0, y: 0 }, heightMm: 600 },
    }));
    expect(resolveField(b.head.elements, "unit", "load_va").value).toBe(4160);
    expect(electricalConnections(b.head.elements, "unit")[0]?.loadVa).toBe(4160);
    const read = ELECTRICAL_SCRIPT_READS.find((r) => r.id === "electrical.device_load")!;
    const scope = { complete: false, holdsAll: (kind: string) => kind !== "part" };
    expect(read.run(b.head, { partId: "unit" }, scope)).toEqual({ kind: "power_apparent", value: 4160 });
    const elements = { ...b.head.elements };
    delete elements.lp208;
    expect(read.run({ ...b.head, elements }, { partId: "unit" }, scope)).toEqual({ refused: expect.stringContaining("supplying panel") });
    delete elements.host;
    expect(read.run({ ...b.head, elements }, { partId: "unit" }, scope)).toEqual({ refused: expect.stringContaining("host") });
  });

  it("refuses a device read missing the supply instead of guessing 230 V", () => {
    const b = building();
    place(b, "ah1", "1A-AH", airHandler(230, "208/230"));
    b.ok({ type: "create_service_link", linkId: "c-ah1", sourceId: "lp208", members: [{ elementId: "ah1" }] });
    const read = ELECTRICAL_SCRIPT_READS.find((r) => r.id === "electrical.device_load")!;
    const scope = { complete: false, holdsAll: (kind: string) => kind !== "part" };
    const elements = { ...b.head.elements };
    delete elements.lp208;
    expect(read.run({ ...b.head, elements }, { partId: "ah1" }, scope)).toEqual({ refused: expect.stringContaining("supplying panel") });
    expect(read.run(b.head, { partId: "ah1" }, scope)).toEqual({ kind: "power_apparent", value: 4160 });
  });

  it("on a 120/240 V panel the same unit runs at 230 V", () => {
    const b = building();
    place(b, "ah1", "1A-AH", airHandler(230, "208/230"));
    b.ok({ type: "create_service_link", linkId: "c-ah1", sourceId: "lp240", members: [{ elementId: "ah1" }] });
    const m = new ElectricalLoadEngine(CONNECTED_LOAD_ONLY).report(b.head, "lp240")?.links[0]?.members[0];
    expect(m?.va).toBeCloseTo(20 * 230, 6);
    expect(b.refused({ type: "create_service_link", linkId: "c-ah1-hp", sourceId: "hp480", members: [{ elementId: "ah1" }] })).toMatch(/is already on/);
  });

  it("nameplate-only equipment reads a text voltage of '208/230'", () => {
    const b = building();
    place(b, "hp1", "HP-1A", NAMEPLATE_HEAT_PUMP);
    expect(b.refused({ type: "create_service_link", linkId: "c-hp-480", sourceId: "hp480", members: [{ elementId: "hp1" }] })).toBe("HP-1A needs 208/230 V, 2 poles; HP-1 is 277/480 V 3-phase 4-wire, so it can't serve it");
    b.ok({ type: "create_service_link", linkId: "c-hp1", sourceId: "lp208", members: [{ elementId: "hp1" }] });
    expect(equipmentConnectionOf(b.head.elements, "hp1")).toMatchObject({ connector: "power", voltage: 230, ratedVoltages: [208, 230], poles: 2 });
    const m = new ElectricalLoadEngine(CONNECTED_LOAD_ONLY).report(b.head, "lp208")?.links[0]?.members[0];
    expect(m?.va).toBeCloseTo(15 * 208, 6);
  });
});
