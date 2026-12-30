/**
 * @jest-environment node
 */
import {
  DEFAULT_SETTINGS,
  builtinPartType,
  executeCommand,
  withUpgradePolicy,
  type Command,
  type ModelState,
  type PartTypeDefinition,
  type Revision,
} from "@permitzip/bim-kernel";
import { secondaryBond } from "../src/diagrams/transformer";
import {
  CONNECTED_LOAD_ONLY,
  ElectricalLoadEngine,
  SUPPLY_STANDARD_NAME,
  disconnectStarter,
  distributionOf,
  electricalConnectorOf,
  loadRefusal,
  nominalVoltage,
  parseVoltageSystem,
  planServiceLayout,
  serviceSystemsFor,
  supplyStandardOf,
  transformerCandidates,
  voltageSystemFrom,
} from "../src";

function emptyModel(): ModelState {
  return { modelId: "network-400-230v-test", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
}

function runCmd(model: ModelState, command: Command) {
  return withUpgradePolicy(() => true, () => executeCommand(model, command));
}

function must(model: ModelState, command: Command): ModelState {
  const res = runCmd(model, command);
  if (!res.ok) throw new Error(`Expected ok for ${command.type}, got ${res.error.code}: ${res.error.message}`);
  return res.model;
}

describe("400/230 V three-phase networks (#2727)", () => {
  it("preserves North American defaults while mapping 380/220, 400/230, and 415/240 V under iec_400_230", () => {
    // North American default unchanged
    expect(nominalVoltage(230)).toBe(240);
    expect(nominalVoltage(400)).toBeNull();
    expect(parseVoltageSystem("400Y/230V 3PH 4W")).toBeNull();
    expect(voltageSystemFrom(400, 3)).toBeNull();
    expect(serviceSystemsFor("north_american")).toEqual(["208Y/120", "480Y/277", "120/240"]);

    // IEC 400/230 V standard
    expect(nominalVoltage(220, "iec_400_230")).toBe(230);
    expect(nominalVoltage(230, "iec_400_230")).toBe(230);
    expect(nominalVoltage(240, "iec_400_230")).toBe(230);
    expect(nominalVoltage(380, "iec_400_230")).toBe(400);
    expect(nominalVoltage(400, "iec_400_230")).toBe(400);
    expect(nominalVoltage(415, "iec_400_230")).toBe(400);
    expect(nominalVoltage(120, "iec_400_230")).toBeNull();
    expect(nominalVoltage(480, "iec_400_230")).toBeNull();

    const expected = { lineToLine: 400, lineToNeutral: 230, phases: 3, wires: 4 } as const;
    expect(parseVoltageSystem("400Y/230V 3PH 4W", "iec_400_230")).toEqual(expected);
    expect(parseVoltageSystem("380/220V 3PH 4W", "iec_400_230")).toEqual(expected);
    expect(parseVoltageSystem("415/240V 3PH 4W", "iec_400_230")).toEqual(expected);
    expect(voltageSystemFrom(400, 3, undefined, "iec_400_230")).toEqual(expected);
    expect(voltageSystemFrom(400, 3, 3, "iec_400_230")).toEqual({ lineToLine: 400, lineToNeutral: null, phases: 3, wires: 3 });
    expect(voltageSystemFrom(230, 1, undefined, "iec_400_230")).toEqual({ lineToLine: 230, lineToNeutral: 230, phases: 1, wires: 2 });
    expect(serviceSystemsFor("iec_400_230")).toEqual(["400Y/230"]);

    // 230 V 1-pole goes on L-N; 400 V 3-pole goes on 3 phases; 120 V / 480 V refused
    expect(loadRefusal("Socket", { connector: "power", voltage: 230, poles: 1 }, "DB-1", expected, "iec_400_230")).toBeNull();
    expect(loadRefusal("Motor", { connector: "power", voltage: 400, poles: 3 }, "DB-1", expected, "iec_400_230")).toBeNull();
    expect(loadRefusal("US Outlet", { connector: "power", voltage: 120, poles: 1 }, "DB-1", expected, "iec_400_230")).toMatch(/not a standard system voltage/i);
    expect(loadRefusal("US Motor", { connector: "power", voltage: 480, poles: 3 }, "DB-1", expected, "iec_400_230")).toMatch(/not a standard system voltage/i);
  });

  it("never infers an IEC neutral from incompatible voltage or conductor counts", () => {
    expect(parseVoltageSystem("400Y/120V 3PH 4W", "iec_400_230")).toBeNull();
    expect(parseVoltageSystem("400V 3PH 2W", "iec_400_230")).toBeNull();
    for (const label of ["400V 3PH 5W", "400V 3PH 14W", "400Y/24V", "24/400Y", "400Y/400V"]) {
      expect(parseVoltageSystem(label, "iec_400_230")).toBeNull();
    }
    expect(parseVoltageSystem("230/400Y 3PH 4W", "iec_400_230")).toEqual(voltageSystemFrom(400, 3, 4, "iec_400_230"));
    const delta = parseVoltageSystem("400V 3PH 3W", "iec_400_230");
    if (!delta) throw new Error("Missing three-wire system");
    expect(loadRefusal("Socket", { connector: "power", voltage: 230, poles: 1 }, "DB", delta)).toMatch(/no neutral/);
  });

  it.each([undefined, "400Y/230"] as const)("uses the IEC system for transformer secondary %s and flags the wye for verification", (system) => {
    let model = must(emptyModel(), { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
    model = must(model, {
      type: "save_catalog_entry",
      entry: { type: "electrical_supply_standard", name: SUPPLY_STANDARD_NAME, standard: "iec_400_230" },
    });
    const plan = planServiceLayout(model, {
      levelId: "L1", origin: { x: 0, y: 0 }, system: "400Y/230", serviceA: 400,
      meter: true, mainDisconnect: true, distribution: { name: "MDB" },
      equipment: [
        { kind: "transformer", name: "T", fedFrom: "MDB", kva: 75, breakerA: 125, system },
        { kind: "panel", name: "P", fedFrom: "T", busA: 80 },
      ],
    });
    if (!plan.ok) throw new Error(plan.reason);
    model = must(model, plan.command);
    const item = plan.items.find((i) => i.name === "T");
    const transformer = item && model.elements[item.partId];
    if (transformer?.kind !== "part") throw new Error("Missing transformer");
    const type = model.elements[transformer.typeId];
    if (type?.kind !== "part_type") throw new Error("Missing transformer type");
    const info = distributionOf(model.elements, transformer);
    expect(info).toMatchObject({
      supply: { lineToLine: 400 },
      system: { lineToLine: 400, lineToNeutral: 230, phases: 3, wires: 4 },
    });
    const prompt = { ground: false, label: "VERIFY BOND LOCATION" };
    expect(secondaryBond(transformer, type, info)).toEqual(prompt);
    const namedBond = (secondary_system: string) => secondaryBond({ ...transformer, values: { secondary_system } }, null, info);
    expect(namedBond("380Y/220V")).toEqual(prompt);
    expect(namedBond("415Y/240V")).toEqual(prompt);
    expect(namedBond("400Y/120V")).toBeNull();
    expect(namedBond("400V 3PH 3W")).toBeNull();
  });

  it("recognizes starter 400Y/230 V panelboard, circuits 230 V 1P & 400 V 3P loads, selects 400 V disconnect, and plans 400Y/230 service layout", () => {
    let model = emptyModel();
    model = must(model, { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
    expect(supplyStandardOf(model.elements)).toBe("north_american");

    // Refused on North American model before switching supply standard
    const refusedPlan = planServiceLayout(model, {
      levelId: "L1",
      origin: { x: 0, y: 0 },
      serviceA: 250,
      system: "400Y/230",
      meter: false,
      mainDisconnect: false,
      distribution: { name: "MDB", circuits: 36 },
      equipment: [],
    });
    expect(refusedPlan.ok).toBe(false);

    // Switch project supply standard to iec_400_230
    model = must(model, {
      type: "save_catalog_entry",
      entry: { type: "electrical_supply_standard", name: SUPPLY_STANDARD_NAME, standard: "iec_400_230" },
    });
    expect(supplyStandardOf(model.elements)).toBe("iec_400_230");

    // Place the starter 400Y/230 V panelboard
    const panelType = builtinPartType("builtin:panelboard-250-400-mcb@1");
    expect(panelType).toBeDefined();
    model = must(model, {
      type: "place_part",
      partId: "db-1",
      typeId: panelType!.id,
      partType: panelType!.definition,
      levelId: "L1",
      position: { x: 0, y: 0 },
      offsetMm: 1200,
      mark: "DB-1",
    });

    const dist = distributionOf(model.elements, model.elements["db-1"] as Extract<ModelState["elements"][string], { kind: "part" }>);
    expect(dist).not.toBeNull();
    expect(dist?.system).toEqual({ lineToLine: 400, lineToNeutral: 230, phases: 3, wires: 4 });
    expect(dist?.spaces).toBe(36);
    expect(dist?.busA).toBe(250);

    // Place a 230 V 1-pole device and a 400 V 3-pole motor (nameplate-only mechanical equipment too)
    const socketDef: PartTypeDefinition = {
      familyName: "Socket outlet",
      typeName: "230V 1P+N",
      category: "electrical_device",
      typeParams: [],
      typeValues: {},
      instanceParams: [],
      connectors: [{ id: "power", label: "Power", domain: "electrical", systemKind: "power", shape: "none", position: [0, 0, 0], direction: [0, 0, 1], voltage: 230, poles: 1, flow: 1800 }],
      geometry: [{ kind: "box", center: [0, 0, 0], size: [80, 50, 80] }],
      symbol: [{ kind: "rect", center: [0, 0], size: [80, 50] }],
      tagFields: [],
      source: { kind: "builtin", libraryVersion: "1" },
    };
    const equipDef: PartTypeDefinition = {
      familyName: "Process pump",
      typeName: "400V 3P",
      category: "mechanical_equipment",
      typeParams: [
        { name: "voltage", label: "Voltage", kind: "number", unit: "v" },
        { name: "phases", label: "Phases", kind: "number" },
        { name: "load_va", label: "Load", kind: "number", unit: "va" },
      ],
      typeValues: { voltage: 400, phases: 3, load_va: 6000 },
      instanceParams: [],
      connectors: [],
      geometry: [{ kind: "box", center: [0, 0, 300], size: [500, 400, 600] }],
      symbol: [{ kind: "rect", center: [0, 0], size: [500, 400] }],
      tagFields: [],
      source: { kind: "builtin", libraryVersion: "1" },
    };
    model = must(model, { type: "place_part", partId: "sock-1", typeId: "test:sock-230@1", partType: socketDef, levelId: "L1", position: { x: 2000, y: 0 }, offsetMm: 300, mark: "S-1" });
    model = must(model, { type: "place_part", partId: "pump-1", typeId: "test:pump-400@1", partType: equipDef, levelId: "L1", position: { x: 4000, y: 0 }, offsetMm: 0, mark: "P-1" });

    // Nameplate-only 400 V 3P equipment gets 3 poles automatically
    const pumpDemand = electricalConnectorOf(model.elements, model.elements["pump-1"] as Extract<ModelState["elements"][string], { kind: "part" }>, "power");
    expect(pumpDemand).toMatchObject({ voltage: 400, poles: 3 });

    // Circuit both from DB-1
    model = must(model, {
      type: "create_service_link",
      linkId: "ckt-1",
      sourceId: "db-1",
      positions: [1],
      members: [{ elementId: "sock-1", connector: "power" }],
      electrical: { ratingA: 16 },
    });
    model = must(model, {
      type: "create_service_link",
      linkId: "ckt-2",
      sourceId: "db-1",
      positions: [2, 4, 6],
      members: [{ elementId: "pump-1", connector: "power" }],
      electrical: { ratingA: 20 },
    });

    // Disconnect starter picks a 400 V switch for DB-1
    const disc = disconnectStarter(model.elements, "db-1", 30, false);
    expect(disc).toEqual({ typeId: "builtin:disconnect-nf-30-400@1" });

    // The circuit report must not survive a supply-only edit that invalidates this panel.
    const engine = new ElectricalLoadEngine(CONNECTED_LOAD_ONLY);
    expect(engine.report(model, "db-1")?.connectedVa).toBe(7800);
    const changed = must(model, {
      type: "save_catalog_entry",
      entry: { type: "electrical_supply_standard", name: SUPPLY_STANDARD_NAME, standard: "north_american" },
    });
    expect(distributionOf(changed.elements, changed.elements["db-1"] as Extract<ModelState["elements"][string], { kind: "part" }>)).toBeNull();
    expect(engine.report(changed, "db-1")).toBeNull();
    expect(engine.report(model, "db-1")?.connectedVa).toBe(7800);

    // Plan and apply a 400Y/230 V service layout
    const plan = planServiceLayout(model, {
      levelId: "L1",
      origin: { x: 8000, y: 0 },
      serviceA: 400,
      system: "400Y/230",
      meter: false,
      mainDisconnect: false,
      distribution: { name: "MDB-EU", circuits: 36 },
      equipment: [
        { kind: "panel", name: "DB-2", fedFrom: "MDB-EU", busA: 160, mains: "MCB", circuits: 24 },
        { kind: "transformer", name: "TX-EU", fedFrom: "MDB-EU", kva: 75, breakerA: 125 },
      ],
    });
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    model = must(model, plan.command);
    const mdbId = plan.items.find((i) => i.name === "MDB-EU")?.partId;
    const mdb = mdbId ? model.elements[mdbId] : undefined;
    expect(mdb).toBeDefined();
    const mdbDist = distributionOf(model.elements, mdb as Extract<ModelState["elements"][string], { kind: "part" }>);
    expect(mdbDist?.system).toEqual({ lineToLine: 400, lineToNeutral: 230, phases: 3, wires: 4 });

    // DB-1 has the 7.8 kVA load above. Compare the new transformer type without moving any load.
    const id = plan.items.find((i) => i.name === "TX-EU")?.partId;
    const tx = id && model.elements[id];
    const report = engine.report(model, "db-1");
    if (!report || !mdbId || !tx || tx.kind !== "part") throw new Error("Missing IEC comparison equipment");
    expect(distributionOf(model.elements, tx)?.system).toEqual(mdbDist?.system);
    const expected = {
      typeId: tx.typeId, kva: 75, secondary: "400/230 V 3-phase 4-wire", result: "matches",
      checks: { secondary: "matches", primary: "matches", load: "matches" },
    };
    expect(transformerCandidates(model, "db-1", report, { sourceId: mdbId, typeIds: [tx.typeId] })).toMatchObject({ candidates: [expected] });
    expect(transformerCandidates(model, "db-1", report, { sourceId: mdbId })).toMatchObject({ candidates: [expected] });
  });
});
