/**
 * @jest-environment node
 *
 * WS-1 comprehensive tests (permitzip/mutinybim#205):
 *   1. Generic water-heater / equipment coupling (modeled parts + non-"water heater" couplers, no double-count with load_point)
 *   2. Multi-story static head & gravity outfall elevation (`runHeightMm`) + root-relative `water.elevation_psi` / `water.friction_psi`
 *   3. Built-in starter gas appliance MBH resolution (`partConnectionTypeLoad`)
 *   4. Gas `branch_length` (IFGC 402.4.2) & high-pressure (>= 1.5 psi / 2 psi, IFGC Eq. 4-2) drop
 *   5. DHWR recirculation solver & loop sizing (`domestic_hot_water_return`, heat loss/ΔT + explicit GPM, pump curve & buffer tank)
 *   6. Hydrant/service flow-test N^1.85 curve, inline device ΔP & EnergyPlus #190 Table:Lookup curves, main vs. branch Hunter notes
 *   7. Live gas sizing calc sheet: built-in IFGC fallback, `branch_length`, multi-segment / multi-zone summary
 *   8. Built-in IPC 912.3 wet-vent fallback & configurable per-size cleanout spacing (IPC 2021 default 100 ft, overridable)
 */
import {
  DEFAULT_SETTINGS,
  insertPartOnRun,
  planCommit,
  resolveConnectors,
  runNeighbours,
  validateModel,
  type Command,
  type ElementId,
  type ModelState,
  type PartInstance,
  type PartTypeDefinition,
  type RunSegment,
  type RunSize,
} from "@permitzip/bim-kernel";
import { placeCalcSheet, type CalcTable, type CalcTableSource } from "@permitzip/bim-kernel/calc-sheets";
import { builtinCalcRegistry, lowPressureCfh } from "@permitzip/bim-calc";
import {
  builtinIfgcGasTable,
  cleanoutSpacingForSizeFt,
  evaluateDevicePressureDrop,
  evaluateGasSizingSheet,
  evaluatePerformanceCurve,
  evaluatePumpCurve,
  flowTestSupplyPsi,
  gasInputOf,
  gasNetwork,
  gasSizingSpec,
  gasZoneSizingSummary,
  GAS_SIZING_TABLE_SLOT,
  GAS_SIZING_TEMPLATE_ID,
  IPC_912_3_WET_VENT_TABLE,
  pipeLoadWalk,
  pipeSizeCommandFrom,
  sizingBasis,
  pipeSystemReportOf,
  plumbingDiagramGraph,
  PLUMBING_SERVICE_ROWS,
  PLUMBING_SERVICE_SOLVERS,
  PLUMBING_SETTINGS_NAME,
  PLUMBING_STARTER_CONNECTION_TYPES,
  plumbingStarterTypes,
  proposeCleanouts,
  resolveWaterField,
  serviceSolverOf,
  WATER_PRESSURE_LOSS_TEMPLATE_ID,
  wetVentCheck,
  type GasSystemSizing,
  type PipeSystemSizing,
} from "../src";

const registry = builtinCalcRegistry();
function runSizeSystem(model: ModelState, systemId: string): PipeSystemSizing {
  const r = registry.run({ calc: "plumbing.size_system", inputs: { system_id: systemId }, model, state: "VA" });
  if (!r.ok) throw new Error(r.reason);
  return r.run.detail as PipeSystemSizing;
}
function runSizeGas(model: ModelState, systemId: string): GasSystemSizing {
  const r = registry.run({ calc: "plumbing.gas_system", inputs: { system_id: systemId }, model, state: "VA" });
  if (!r.ok) throw new Error(r.reason);
  return r.run.detail as GasSystemSizing;
}
function loadWalkOf(model: ModelState, systemId: string) {
  const sys = model.elements[systemId];
  if (sys?.kind !== "mep_system") throw new Error(`no system ${systemId}`);
  const seg = Object.values(model.elements).find((e): e is RunSegment => e.kind === "run_segment" && e.systemId === systemId);
  if (!seg) throw new Error(`no segment on ${systemId}`);
  return pipeLoadWalk(model.elements, sys, seg.id, sys.design?.pipe ?? {}, []);
}

const FT = 304.8;
const IN = 25.4;
const NOW = () => "2026-11-27T12:00:00.000Z";
const BUILTIN = { kind: "builtin", libraryVersion: "ws1-test" } as const;
const BOX = {
  geometry: [{ kind: "box" as const, center: [0, 0, 150] as [number, number, number], size: [300, 300, 300] as [number, number, number] }],
  symbol: [{ kind: "rect" as const, center: [0, 0] as [number, number], size: [300, 300] as [number, number] }],
};

function emptyModel(id = "ws1"): ModelState {
  return { modelId: id, revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
}

function apply(m: ModelState, cmds: readonly Command[]): ModelState {
  let cur = m;
  for (const command of cmds) {
    const d = planCommit(
      cur,
      [],
      { idempotencyKey: `ws1-${cur.modelId}-${cur.revision}-${command.type}`, baseRevision: cur.revision, actor: { id: "eng", name: "Engineer", kind: "human" }, command },
      NOW,
      [],
    );
    if (!d.ok) throw new Error(`${command.type}: ${d.error.message}`);
    cur = d.model;
  }
  return cur;
}

const COPPER_3_4: RunSize = { shape: "pipe", nominalMm: 0.75 * IN, material: "copper", spec: "type_l" };
const COPPER_1_2: RunSize = { shape: "pipe", nominalMm: 0.5 * IN, material: "copper", spec: "type_l" };
const COPPER_1: RunSize = { shape: "pipe", nominalMm: 1 * IN, material: "copper", spec: "type_l" };
const STEEL_1: RunSize = { shape: "pipe", nominalMm: 1 * IN, material: "black_steel", spec: "sch40" };
const STEEL_3_4: RunSize = { shape: "pipe", nominalMm: 0.75 * IN, material: "black_steel", spec: "sch40" };

const WATER_SOURCE: PartTypeDefinition = {
  familyName: "Water service entry",
  typeName: "Street main",
  category: "mechanical_equipment",
  typeParams: [],
  typeValues: {},
  instanceParams: [],
  connectors: [{ id: "cw_out", label: "CW", domain: "pipe", systemKind: "domestic_cold_water", position: [0, 0, 0], direction: [1, 0, 0], shape: "round", diameter: 1 * IN, flowDirection: "out" }],
  ...BOX,
  tagFields: ["mark"],
  source: BUILTIN,
};

const GENERIC_HEAT_EXCHANGER: PartTypeDefinition = {
  familyName: "Plate heat exchanger",
  typeName: "Indirect domestic",
  category: "mechanical_equipment",
  typeParams: [],
  typeValues: {},
  instanceParams: [],
  connectors: [
    { id: "cold_in", label: "Cold in", domain: "pipe", systemKind: "domestic_cold_water", position: [-150, 0, 0], direction: [-1, 0, 0], shape: "round", diameter: 1 * IN, flowDirection: "in" },
    { id: "hot_out", label: "Hot out", domain: "pipe", systemKind: "domestic_hot_water", position: [150, 0, 0], direction: [1, 0, 0], shape: "round", diameter: 1 * IN, flowDirection: "out" },
  ],
  ...BOX,
  tagFields: ["mark"],
  source: BUILTIN,
};

const MODELED_FIXTURE: PartTypeDefinition = {
  familyName: "Commercial sink",
  typeName: "2-comp",
  category: "plumbing_fixture",
  typeParams: [],
  typeValues: {},
  instanceParams: [],
  connectors: [
    { id: "cw", label: "CW", domain: "pipe", systemKind: "domestic_cold_water", position: [-100, 0, 0], direction: [-1, 0, 0], shape: "round", diameter: 0.5 * IN, flowDirection: "in", flow: 1.5 },
    { id: "hw", label: "HW", domain: "pipe", systemKind: "domestic_hot_water", position: [-100, 0, 0], direction: [-1, 0, 0], shape: "round", diameter: 0.5 * IN, flowDirection: "in", flow: 2.5 },
  ],
  ...BOX,
  tagFields: ["mark"],
  source: BUILTIN,
};

const GAS_METER: PartTypeDefinition = {
  familyName: "Gas meter",
  typeName: "Utility",
  category: "mechanical_equipment",
  typeParams: [],
  typeValues: {},
  instanceParams: [],
  connectors: [{ id: "g", label: "Gas", domain: "pipe", systemKind: "natural_gas", position: [0, 0, 0], direction: [1, 0, 0], shape: "round", diameter: 1 * IN, flowDirection: "out" }],
  ...BOX,
  tagFields: ["mark"],
  source: BUILTIN,
};

const LINE_REGULATOR: PartTypeDefinition = {
  familyName: "Gas line regulator",
  typeName: "2 psi to 7 in wc",
  category: "pipe_accessory",
  typeParams: [
    { name: "role", label: "Role", kind: "text" },
    { name: "outlet_in_wc", label: "Outlet", kind: "number", unit: "none" },
    { name: "zone_drop_in_wc", label: "Drop", kind: "number", unit: "none" },
    { name: "vent", label: "Vent", kind: "text" },
  ],
  typeValues: { role: "line", outlet_in_wc: 7, zone_drop_in_wc: 0.5, vent: "vent_limiter" },
  instanceParams: [],
  connectors: [
    { id: "in", label: "In", domain: "pipe", systemKind: "natural_gas", position: [-100, 0, 0], direction: [-1, 0, 0], shape: "round", diameter: 1 * IN, flowDirection: "in" },
    { id: "out", label: "Out", domain: "pipe", systemKind: "natural_gas", position: [100, 0, 0], direction: [1, 0, 0], shape: "round", diameter: 1 * IN, flowDirection: "out" },
  ],
  ...BOX,
  tagFields: ["mark"],
  source: BUILTIN,
};

// ================================================================== 1. Generic water-heater / equipment coupling
describe("WS-1.1: Generic water-heater / equipment load coupling", () => {
  it.each(["RPZ", "Water meter"])("keeps the %s as the cold feed when a return check discharges downstream", (familyName) => {
    const cold = { id: "sys-cw", kind: "domestic_cold_water", name: "CW" };
    const back = { id: "sys-hwr", kind: "domestic_hot_water_return", name: "Return" };
    const device = (name: string, inlet: string): PartTypeDefinition => ({
      ...WATER_SOURCE, familyName: name, typeName: "Inline", category: "pipe_accessory",
      connectors: [
        { id: "in", label: "In", domain: "pipe", systemKind: inlet, position: [-150, 0, 0], direction: [-1, 0, 0], shape: "round", diameter: IN, flowDirection: "in" },
        { id: "out", label: "Out", domain: "pipe", systemKind: cold.kind, position: [150, 0, 0], direction: [1, 0, 0], shape: "round", diameter: IN, flowDirection: "out" },
      ],
    });
    const run = { type: "route_run", levelId: "L1", domain: "pipe", size: COPPER_1, elevationMm: 1000, system: cold } as const;
    const m = apply(emptyModel("return-check"), [
      { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
      { type: "place_part", partId: "entry", typeId: "service", partType: device(familyName, cold.kind), levelId: "L1", position: { x: 0, y: 0 }, offsetMm: 1000 },
      { type: "place_part", partId: "check", typeId: "valve", partType: device("Return check", back.kind), levelId: "L1", position: { x: 0, y: 5 * FT }, offsetMm: 1000 },
      { ...run, idPrefix: "street", from: { kind: "part", partId: "entry", connectorId: "in" }, points: [{ x: -5 * FT, y: 0 }] },
      { ...run, idPrefix: "supply", from: { kind: "part", partId: "entry", connectorId: "out" }, points: [{ x: 20 * FT, y: 0 }] },
      { ...run, idPrefix: "return", system: back, from: { kind: "part", partId: "check", connectorId: "in" }, points: [{ x: -5 * FT, y: 5 * FT }] },
      { ...run, idPrefix: "tie", from: { kind: "part", partId: "check", connectorId: "out" }, points: [{ x: 5 * FT, y: 5 * FT }, { x: 5 * FT, y: 0 }], to: { kind: "run_branch", segmentId: "supply-s1" } },
    ]);
    expect(loadWalkOf(m, cold.id).root).toBe("entry#out");
    expect(pipeSystemReportOf(m.elements, cold.id)?.rootId).toBe("entry");
    const graph = plumbingDiagramGraph(m.elements, { systemKinds: [cold.kind] });
    expect(graph.roots.map((node) => node.elementId)).toEqual(["entry"]);
  });

  it("carries modeled part hot-water WSFU across a non-'water heater' plate heat exchanger onto cold water", () => {
    const m = apply(emptyModel("ws1-couple"), [
      { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
      { type: "place_part", partId: "src", typeId: "t:src", partType: WATER_SOURCE, levelId: "L1", position: { x: 0, y: 0 }, offsetMm: 1000, mark: "WS-1" },
      { type: "place_part", partId: "hx", typeId: "t:hx", partType: GENERIC_HEAT_EXCHANGER, levelId: "L1", position: { x: 10 * FT, y: 0 }, offsetMm: 1000, mark: "HX-1" },
      { type: "place_part", partId: "sk1", typeId: "t:sk", partType: MODELED_FIXTURE, levelId: "L1", position: { x: 20 * FT, y: 0 }, offsetMm: 1000, mark: "SK-1" },
      { type: "place_part", partId: "sk2", typeId: "t:sk", partType: MODELED_FIXTURE, levelId: "L1", position: { x: 20 * FT, y: 5 * FT }, offsetMm: 1000, mark: "SK-2" },
      {
        type: "route_run",
        idPrefix: "cw",
        levelId: "L1",
        domain: "pipe",
        size: COPPER_1,
        elevationMm: 1000,
        system: { id: "sys-cw", kind: "domestic_cold_water", name: "CW" },
        points: [],
        from: { kind: "part", partId: "src", connectorId: "cw_out" },
        to: { kind: "part", partId: "hx", connectorId: "cold_in" },
      },
      {
        type: "route_run",
        idPrefix: "hw1",
        levelId: "L1",
        domain: "pipe",
        size: COPPER_3_4,
        elevationMm: 1000,
        system: { id: "sys-hw", kind: "domestic_hot_water", name: "HW" },
        points: [],
        from: { kind: "part", partId: "hx", connectorId: "hot_out" },
        to: { kind: "part", partId: "sk1", connectorId: "hw" },
      },
      {
        type: "route_run",
        idPrefix: "hw2",
        levelId: "L1",
        domain: "pipe",
        size: COPPER_3_4,
        elevationMm: 1000,
        system: { id: "sys-hw", kind: "domestic_hot_water", name: "HW" },
        points: [{ x: 15 * FT, y: 0 }, { x: 15 * FT, y: 5 * FT }],
        from: { kind: "run_branch", segmentId: "hw1-s1" as ElementId },
        to: { kind: "part", partId: "sk2", connectorId: "hw" },
      },
    ]);

    const cwWalk = loadWalkOf(m, "sys-cw");
    // Two modeled sinks × 2.5 WSFU hot each = 5 WSFU carried across HX-1 onto the CW header.
    expect(cwWalk.load.get(cwWalk.root)).toBeCloseTo(5, 3);
    const cwSeg = Object.values(m.elements).find((e): e is RunSegment => e.kind === "run_segment" && e.systemId === "sys-cw");
    expect(cwSeg).toBeDefined();
    expect(cwWalk.load.get(cwSeg!.id)).toBeCloseTo(5, 3);
  });

  it("does not double-count a modeled part when a load_point is attached to it", () => {
    const m = apply(emptyModel("ws1-nodbl"), [
      { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
      { type: "place_part", partId: "src", typeId: "t:src", partType: WATER_SOURCE, levelId: "L1", position: { x: 0, y: 0 }, offsetMm: 1000, mark: "WS-1" },
      { type: "place_part", partId: "hx", typeId: "t:hx", partType: GENERIC_HEAT_EXCHANGER, levelId: "L1", position: { x: 10 * FT, y: 0 }, offsetMm: 1000, mark: "HX-1" },
      { type: "place_part", partId: "sk1", typeId: "t:sk", partType: MODELED_FIXTURE, levelId: "L1", position: { x: 20 * FT, y: 0 }, offsetMm: 1000, mark: "SK-1" },
      {
        type: "route_run",
        idPrefix: "cw",
        levelId: "L1",
        domain: "pipe",
        size: COPPER_1,
        elevationMm: 1000,
        system: { id: "sys-cw", kind: "domestic_cold_water", name: "CW" },
        points: [],
        from: { kind: "part", partId: "src", connectorId: "cw_out" },
        to: { kind: "part", partId: "hx", connectorId: "cold_in" },
      },
      {
        type: "route_run",
        idPrefix: "hw1",
        levelId: "L1",
        domain: "pipe",
        size: COPPER_3_4,
        elevationMm: 1000,
        system: { id: "sys-hw", kind: "domestic_hot_water", name: "HW" },
        points: [],
        from: { kind: "part", partId: "hx", connectorId: "hot_out" },
        to: { kind: "part", partId: "sk1", connectorId: "hw" },
      },
      {
        type: "route_run",
        idPrefix: "hwstub",
        levelId: "L1",
        domain: "pipe",
        size: COPPER_1_2,
        elevationMm: 1000,
        system: { id: "sys-hw", kind: "domestic_hot_water", name: "HW" },
        points: [{ x: 15 * FT, y: 0 }, { x: 15 * FT, y: 2 * FT }],
        from: { kind: "run_branch", segmentId: "hw1-s1" as ElementId },
      },
      {
        type: "create_load_point",
        points: [{ hostId: "hwstub-s1", port: "end", values: { wsfu_hot: 3 }, mark: "LP-SK1" }],
      },
    ]);
    const lpId = Object.values(m.elements).find((e) => e.kind === "load_point")!.id;
    const mAttached = apply(m, [{ type: "attach_part_to_load_point", loadPointId: lpId, partId: "sk1" }]);

    const cwWalk = loadWalkOf(mAttached, "sys-cw");
    // Only the attached load_point's 3 WSFU should carry (not 3 + 2.5 = 5.5).
    expect(cwWalk.load.get(cwWalk.root)).toBeCloseTo(3, 3);
  });
});

// ================================================================== 2. Multi-story static head & gravity outfall elevation
describe("WS-1.2: Multi-story static head, root-relative water fields & outfall elevation", () => {
  it("uses level elevation (runHeightMm) for upper-floor static head and computes root-relative water.elevation_psi & water.friction_psi", () => {
    const m0 = apply(emptyModel("ws1-story"), [
      { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
      { type: "create_level", levelId: "L2", name: "Level 2", elevationMm: 12 * FT },
      // Buried street service at -4 ft on L1
      { type: "place_part", partId: "src", typeId: "t:src", partType: WATER_SOURCE, levelId: "L1", position: { x: 0, y: 0 }, offsetMm: -4 * FT, mark: "MTR" },
      // Horizontal + vertical riser on L1 up to absolute +14 ft (1 ft below L2's +15 ft horizontal run for the 90° elbow)
      {
        type: "route_run",
        idPrefix: "r1",
        levelId: "L1",
        domain: "pipe",
        size: COPPER_1,
        elevationMm: -4 * FT,
        system: { id: "sys-cw", kind: "domestic_cold_water", name: "CW" },
        points: [{ x: 10 * FT, y: 0, elevationMm: -4 * FT }, { x: 10 * FT, y: 0, elevationMm: 14 * FT }],
        from: { kind: "part", partId: "src", connectorId: "cw_out" },
      },
    ]);
    const riserTopSeg = Object.values(m0.elements).find((e): e is RunSegment => e.kind === "run_segment" && !e.links.end)!;
    const m1 = apply(m0, [
      // L2 horizontal pipe with level-local elevationMm = 3 ft (absolute = 12 + 3 = 15 ft)
      {
        type: "route_run",
        idPrefix: "r2",
        levelId: "L2",
        domain: "pipe",
        size: COPPER_3_4,
        elevationMm: 3 * FT,
        system: { id: "sys-cw", kind: "domestic_cold_water", name: "CW" },
        points: [{ x: 10 * FT, y: 0 }, { x: 30 * FT, y: 0 }],
        from: { kind: "run_end", elementId: riserTopSeg.id, port: "end" },
      },
    ]);
    const l2OpenSeg = Object.values(m1.elements).find((e): e is RunSegment => e.kind === "run_segment" && e.id.startsWith("r2") && !e.links.end)!;
    const m = apply(m1, [
      { type: "create_load_point", points: [{ hostId: l2OpenSeg.id, port: "end", values: { wsfu_cold: 10 }, mark: "F-L2" }] },
      { type: "set_system_design", systemId: "sys-cw", design: { pipe: { supplyPressurePsi: 60, fixedLossesPsi: 5, minFixturePressurePsi: 15 } } },
    ]);

    const report = pipeSystemReportOf(m.elements, "sys-cw");
    expect(report?.kind).toBe("water");
    if (report?.kind !== "water") return;
    // Root is at -4 ft, L2 fixture is at 12 + 3 = 15 ft -> Δz = 19 ft -> static head = 19 * 0.433 = 8.227 psi
    expect(report.rootElevationFt).toBeCloseTo(-4, 1);
    expect(report.critical?.elevationFt).toBeCloseTo(15, 1);

    const elevField = resolveWaterField(m.elements, "sys-cw", "water.elevation_psi");
    const fricField = resolveWaterField(m.elements, "sys-cw", "water.friction_psi");
    const resField = resolveWaterField(m.elements, "sys-cw", "water.residual_psi");
    expect(elevField?.value).toBeCloseTo(19 * 0.433, 1);
    expect(fricField?.value as number).toBeGreaterThan(0);
    // Energy balance: supply (60) - fixed (5) - elevation - friction === residual
    expect(60 - 5 - (elevField?.value as number) - (fricField?.value as number)).toBeCloseTo(resField?.value as number, 1);
  });

  it("says a balancing valve's loss is left out and passes nothing until it is known (#321)", () => {
    const build = (family: string | null): ModelState => {
      const m0 = apply(emptyModel("ws1-balancing"), [
        { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
        { type: "place_part", partId: "src", typeId: "t:src", partType: WATER_SOURCE, levelId: "L1", position: { x: 0, y: 0 }, offsetMm: 0, mark: "MTR" },
        { type: "route_run", idPrefix: "r1", levelId: "L1", domain: "pipe", size: COPPER_1, elevationMm: 0, system: { id: "sys-cw", kind: "domestic_cold_water", name: "CW" }, points: [{ x: 10 * FT, y: 0 }, { x: 40 * FT, y: 0 }], from: { kind: "part", partId: "src", connectorId: "cw_out" } },
      ]);
      const open = Object.values(m0.elements).find((e): e is RunSegment => e.kind === "run_segment" && !e.links.end);
      if (!open) throw new Error("the pipe has no open end");
      return apply(m0, [
        { type: "create_load_point", points: [{ hostId: open.id, port: "end", values: { wsfu_cold: 10 }, mark: "F-1" }] },
        { type: "set_system_design", systemId: "sys-cw", design: { pipe: { supplyPressurePsi: 60, fixedLossesPsi: 5, minFixturePressurePsi: 15 } } },
        ...(family ? [{ type: "place_run_accessory" as const, accessoryId: "cbv", segmentId: open.id, atMm: 5 * FT, family }] : []),
      ]);
    };
    const read = (family: string | null) => {
      const report = pipeSystemReportOf(build(family).elements, "sys-cw");
      if (report?.kind !== "water") throw new Error("no water report");
      return { pass: report.pass, omitted: report.warnings.filter((w) => w.elementId === "cbv" && /loss is omitted/.test(w.message)).length };
    };
    expect(read(null)).toEqual({ pass: true, omitted: 0 });
    expect(read("pipe.valve.ball")).toEqual({ pass: true, omitted: 0 });
    expect(read("pipe.valve.balancing")).toEqual({ pass: null, omitted: 1 });
  });

  it("computes negative static head (pressure gain) when source sits on an upper penthouse floor", () => {
    const m = apply(emptyModel("ws1-penthouse"), [
      { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
      { type: "create_level", levelId: "PH", name: "Penthouse", elevationMm: 30 * FT },
      { type: "place_part", partId: "src", typeId: "t:src", partType: WATER_SOURCE, levelId: "PH", position: { x: 0, y: 0 }, offsetMm: 0, mark: "TANK" },
      // Leave straight out +X from TANK's cw_out, then drop 27 ft down, then run east
      {
        type: "route_run",
        idPrefix: "dn",
        levelId: "PH",
        domain: "pipe",
        size: COPPER_1,
        elevationMm: 0,
        system: { id: "sys-cw", kind: "domestic_cold_water", name: "CW" },
        points: [
          { x: 5 * FT, y: 0, elevationMm: 0 },
          { x: 5 * FT, y: 0, elevationMm: -27 * FT },
          { x: 25 * FT, y: 0, elevationMm: -27 * FT },
        ],
        from: { kind: "part", partId: "src", connectorId: "cw_out" },
      },
      { type: "create_load_point", points: [{ hostId: "dn-s3", port: "end", values: { wsfu_cold: 8 }, mark: "F-L1" }] },
      { type: "set_system_design", systemId: "sys-cw", design: { pipe: { supplyPressurePsi: 30, fixedLossesPsi: 0, minFixturePressurePsi: 15 } } },
    ]);

    const elevField = resolveWaterField(m.elements, "sys-cw", "water.elevation_psi");
    const fricField = resolveWaterField(m.elements, "sys-cw", "water.friction_psi");
    const resField = resolveWaterField(m.elements, "sys-cw", "water.residual_psi");
    // Drop of 27 ft -> elevation_psi ≈ -11.69 psi (pressure gain)
    expect(elevField?.value as number).toBeCloseTo(-27 * 0.433, 1);
    expect(fricField?.value as number).toBeGreaterThan(0);
    expect(resField?.value as number).toBeGreaterThan(35);
  });

  it("picks the true lowest gravity outfall across multiple levels using absolute elevation", () => {
    const drainSize: RunSize = { shape: "pipe", nominalMm: 4 * IN, material: "pvc", spec: "sch40" };
    // Draw from L2 (+12.5 ft abs, local +0.5 ft) down the stack to L1 (+2 ft abs) and horizontally out to open outfall on L1
    const m0 = apply(emptyModel("ws1-drain-elev"), [
      { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
      { type: "create_level", levelId: "L2", name: "Level 2", elevationMm: 12 * FT },
      {
        type: "route_run",
        idPrefix: "d2",
        levelId: "L2",
        domain: "pipe",
        size: drainSize,
        elevationMm: 0.5 * FT,
        system: { id: "sys-san", kind: "sanitary", name: "Sanitary" },
        points: [
          { x: -10 * FT, y: 0, elevationMm: 0.5 * FT },
          { x: 0, y: 0, elevationMm: 0.5 * FT },
          { x: 0, y: 0, elevationMm: -8 * FT }, // drops to absolute +4 ft (L2 12 ft - 8 ft)
        ],
      },
    ]);
    const stackBottom = Object.values(m0.elements).find((e): e is RunSegment => e.kind === "run_segment" && !e.links.end)!;
    const m1 = apply(m0, [
      // L1 horizontal drain at local z = +2 ft (absolute +2 ft, higher LOCAL z than L2's +0.5 ft, but MUCH lower absolute elevation!)
      {
        type: "route_run",
        idPrefix: "d1",
        levelId: "L1",
        domain: "pipe",
        size: drainSize,
        elevationMm: 2 * FT,
        system: { id: "sys-san", kind: "sanitary", name: "Sanitary" },
        points: [{ x: 0, y: 0 }, { x: 20 * FT, y: 0 }],
        from: { kind: "run_end", elementId: stackBottom.id, port: "end" },
      },
    ]);
    const l2Start = Object.values(m1.elements).find((e): e is RunSegment => e.kind === "run_segment" && e.id === "d2-s1")!;
    const l1Outfall = Object.values(m1.elements).find((e): e is RunSegment => e.kind === "run_segment" && e.id.startsWith("d1") && !e.links.end)!;
    const m = apply(m1, [
      { type: "create_load_point", points: [{ hostId: l2Start.id, port: "start", values: { dfu: 6 }, mark: "WC-L2" }] },
    ]);

    const walk = loadWalkOf(m, "sys-san");
    // Outfall must be on L1 (abs +2 ft), NOT d2-s1 (local +0.5 ft on L2 = abs +12.5 ft).
    expect(walk.root).toBe(l1Outfall.id);
    expect(walk.load.get(l1Outfall.id)).toBeCloseTo(6, 3);
  });
});

// ================================================================== 3. Built-in starter gas appliance MBH resolution
describe("WS-1.3: Built-in starter gas appliance MBH resolution", () => {
  it("resolves starter gas appliances (WH-T, WH-GT, G-RANGE, G-FRYER, G-GRILL) via partConnectionTypeLoad", () => {
    const starterEntries = plumbingStarterTypes("ws1-test");
    const wantedIds = [
      "builtin:plumbing-water-heater-tank@1",
      "builtin:plumbing-water-heater-gas-tankless@1",
      "builtin:plumbing-gas-range@1",
      "builtin:plumbing-gas-fryer@1",
      "builtin:plumbing-gas-grill@1",
    ];
    const partsById = new Map(starterEntries.map((p) => [p.id, p]));
    const connCatalogCmds: Command[] = PLUMBING_STARTER_CONNECTION_TYPES.map((ct) => ({
      type: "save_catalog_entry",
      entry: ct,
    }));
    let m = apply(emptyModel("ws1-gas-starters"), [
      { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
      ...connCatalogCmds,
      { type: "place_part", partId: "gm", typeId: "t:gm", partType: GAS_METER, levelId: "L1", position: { x: 0, y: 0 }, offsetMm: 1000, mark: "GM-1" },
      {
        type: "route_run",
        idPrefix: "gmain",
        levelId: "L1",
        domain: "pipe",
        size: STEEL_1,
        elevationMm: 1000,
        system: { id: "sys-gas", kind: "natural_gas", name: "Gas" },
        points: [{ x: 40 * FT, y: 0 }],
        from: { kind: "part", partId: "gm", connectorId: "g" },
      },
      { type: "set_system_design", systemId: "sys-gas", design: { pipe: { gasType: "natural", inletPressureInWc: 7, allowableDropInWc: 0.5 } } },
    ]);

    let expectedTotal = 0;
    wantedIds.forEach((tid, idx) => {
      const def = partsById.get(tid);
      expect(def).toBeDefined();
      const resolvedConns = resolveConnectors(def!.definition, {});
      const gasConn = resolvedConns.find((c) => c.systemKind === "natural_gas");
      expect(gasConn).toBeDefined();
      const pid = `app-${idx}`;
      const xPos = (idx + 1) * 6 * FT;
      const [cx, cy, cz] = gasConn!.position;
      const [dx, dy, dz] = gasConn!.direction;
      const isVertical = Math.abs(dz) > 0.5;
      // Rotate horizontal connectors to point -Y (south toward the gas main at y=0).
      // For vertical connectors (e.g. downward-facing tankless WH bottom spud), elevate above the 1000mm main so the branch rises into it.
      const rotDeg = isVertical ? 0 : -90 - (Math.atan2(dy, dx) * 180) / Math.PI;
      const rad = (rotDeg * Math.PI) / 180;
      const rotX = cx * Math.cos(rad) - cy * Math.sin(rad);
      const branchX = xPos + rotX;
      const offsetMm = dz < -0.5 ? 1000 - cz + 350 : dz > 0.5 ? 1000 - cz - 350 : 1000 - cz;
      m = apply(m, [
        { type: "place_part", partId: pid, typeId: tid, partType: def!.definition, levelId: "L1", position: { x: xPos, y: 8 * FT }, offsetMm, rotationDeg: rotDeg, mark: `GA-${idx + 1}` },
        {
          type: "route_run",
          idPrefix: `gb${idx}`,
          levelId: "L1",
          domain: "pipe",
          size: STEEL_3_4,
          elevationMm: 1000,
          system: { id: "sys-gas", kind: "natural_gas", name: "Gas" },
          points: [{ x: branchX, y: 0 }, { x: branchX, y: 4 * FT }],
          from: { kind: "run_branch", segmentId: "gmain-s1" as ElementId },
          to: { kind: "part", partId: pid, connectorId: gasConn!.id },
        },
      ]);
      const pEl = m.elements[pid];
      expect(pEl?.kind).toBe("part");
      if (pEl?.kind === "part") {
        const res = gasInputOf(m.elements, pEl, gasConn!.id, {});
        expect(res.found).toBe(true);
        expect(res.mbh).toBeGreaterThan(0);
        expectedTotal += res.mbh;
      }
    });

    const net = gasNetwork(m, "sys-gas");
    expect(net).not.toBeNull();
    expect(net!.appliances).toHaveLength(5);
    expect(net!.totalMbh).toBeCloseTo(expectedTotal, 2);
    expect(net!.totalMbh).toBeGreaterThan(300);

    const sized = runSizeGas(m, "sys-gas");
    expect(sized.totalMbh).toBeCloseTo(expectedTotal, 2);
    expect(sized.equipment.length).toBeGreaterThanOrEqual(5);
    expect(sized.connections).toHaveLength(5);
    for (const c of sized.connections) expect(c.inputMbh).toBeGreaterThan(0);
  });
});

// ================================================================== 4. Gas branch_length & high-pressure (>= 1.5 psi / 2 psi) drop
describe("WS-1.4: Gas branch_length & high-pressure (>= 1.5 psi) drop equations", () => {
  function branchedGas(designPipe: Record<string, unknown>): ModelState {
    // Trunk 40 ft -> tee at 20 ft (or 40 ft) splits to short branch (10 ft, 100 MBH) and long branch (160 ft, 100 MBH)
    return apply(emptyModel("ws1-gas-bl"), [
      { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
      { type: "place_part", partId: "gm", typeId: "t:gm", partType: GAS_METER, levelId: "L1", position: { x: 0, y: 0 }, offsetMm: 1000, mark: "GM-1" },
      {
        type: "route_run",
        idPrefix: "main",
        levelId: "L1",
        domain: "pipe",
        size: STEEL_1,
        elevationMm: 1000,
        system: { id: "sys-gas", kind: "natural_gas", name: "Gas" },
        points: [{ x: 200 * FT, y: 0 }],
        from: { kind: "part", partId: "gm", connectorId: "g" },
      },
      // Branch off at x = 40 ft going north 10 ft
      {
        type: "route_run",
        idPrefix: "shortb",
        levelId: "L1",
        domain: "pipe",
        size: STEEL_3_4,
        elevationMm: 1000,
        system: { id: "sys-gas", kind: "natural_gas", name: "Gas" },
        points: [{ x: 40 * FT, y: 0 }, { x: 40 * FT, y: 10 * FT }],
        from: { kind: "run_branch", segmentId: "main-s1" as ElementId },
      },
      {
        type: "create_load_point",
        points: [
          { hostId: "shortb-s1", port: "end", values: { mbh: 100 }, mark: "A-SHORT" },
          { hostId: "main-s1", port: "end", values: { mbh: 100 }, mark: "A-LONG" },
        ],
      },
      { type: "set_system_design", systemId: "sys-gas", design: { pipe: designPipe } },
    ]);
  }

  it("uses developed branch length from source to farthest branch outlet in branch_length mode", () => {
    const mLongest = branchedGas({ gasType: "natural", inletPressureInWc: 7, allowableDropInWc: 0.5, gasSizing: "longest_run" });
    const mBranch = branchedGas({ gasType: "natural", inletPressureInWc: 7, allowableDropInWc: 0.5, gasSizing: "branch_length" });

    const repLongest = pipeSystemReportOf(mLongest.elements, "sys-gas");
    const repBranch = pipeSystemReportOf(mBranch.elements, "sys-gas");
    expect(repLongest?.kind).toBe("gas");
    expect(repBranch?.kind).toBe("gas");
    if (repLongest?.kind !== "gas" || repBranch?.kind !== "gas") return;

    const shortLongest = repLongest.segments.find((s) => s.elementId === "shortb-s1");
    const shortBranch = repBranch.segments.find((s) => s.elementId === "shortb-s1");
    expect(shortLongest && shortBranch).toBeTruthy();

    // Short branch has 50 ft developed length (40 + 10) vs 200 ft zone longest -> branch_length drop is ~1/4 of longest_length drop
    // and ~5x larger than single-segment 10 ft drop!
    expect(shortBranch!.designDropInWc).toBeLessThan(shortLongest!.designDropInWc * 0.4);
    expect(shortBranch!.designDropInWc).toBeGreaterThan(shortBranch!.dropInWc * 3);
  });

  it("uses IFGC 402.4 Eq. 4-2 high-pressure drop equation for 2 psi (>= 1.5 psi) zones", () => {
    const mLow = branchedGas({ gasType: "natural", inletPressureInWc: 7, allowableDropInWc: 0.5 });
    const mHigh = branchedGas({ gasType: "natural", inletPressureInWc: 55.36, allowableDropInWc: 27.68 }); // 2 psi inlet, 1 psi drop

    const repLow = pipeSystemReportOf(mLow.elements, "sys-gas");
    const repHigh = pipeSystemReportOf(mHigh.elements, "sys-gas");
    expect(repLow?.kind).toBe("gas");
    expect(repHigh?.kind).toBe("gas");
    if (repLow?.kind !== "gas" || repHigh?.kind !== "gas") return;

    expect(repLow.equation).not.toBe("ifgc_high_pressure");
    expect(repHigh.equation).toBe("ifgc_high_pressure");
    // At 2 psi, pressure drop for the same flow on 1" pipe is smaller than low-pressure Spitzglass
    const lowMain = repLow.segments.find((s) => s.elementId === "main-s1")!;
    const highMain = repHigh.segments.find((s) => s.elementId === "main-s1")!;
    expect(highMain.designDropInWc).toBeGreaterThan(0);
    expect(highMain.designDropInWc).toBeLessThan(lowMain.designDropInWc);
  });
});

// ================================================================== 5. DHWR recirculation solver & loop sizing
describe("WS-1.5: DHWR recirculation solver & loop sizing", () => {
  const RECIRC_PUMP = (headAt5GpmFt: number): PartTypeDefinition => ({
    familyName: "DHWR Recirculation Pump",
    typeName: "Inline Bronze",
    category: "mechanical_equipment",
    typeParams: [
      { name: "external_pump", label: "External", kind: "boolean" },
      { name: "rated_gpm", label: "Rated GPM", kind: "number", unit: "none" },
      { name: "rated_head_ft", label: "Rated Head", kind: "number", unit: "none" },
      { name: "pump_curve", label: "Pump Curve", kind: "text" },
    ],
    typeValues: {
      external_pump: true,
      rated_gpm: 5,
      rated_head_ft: headAt5GpmFt,
      pump_curve: JSON.stringify({
        kind: "table_lookup",
        independentVar: "flow_gpm",
        dependentVar: "head_ft",
        interpolation: "linear",
        points: [
          { x: 0, y: headAt5GpmFt + 2 },
          { x: 5, y: headAt5GpmFt },
          { x: 10, y: Math.max(0.5, headAt5GpmFt - 3) },
        ],
      }),
    },
    instanceParams: [],
    connectors: [
      { id: "in", label: "In", domain: "pipe", systemKind: "domestic_hot_water_return", position: [-100, 0, 0], direction: [-1, 0, 0], shape: "round", diameter: 0.75 * IN, flowDirection: "in" },
      { id: "out", label: "Out", domain: "pipe", systemKind: "domestic_hot_water_return", position: [100, 0, 0], direction: [1, 0, 0], shape: "round", diameter: 0.75 * IN, flowDirection: "out" },
    ],
    ...BOX,
    tagFields: ["mark"],
    source: BUILTIN,
  });

  const BUFFER_TANK: PartTypeDefinition = {
    familyName: "Domestic Hot Water Buffer Tank",
    typeName: "120 Gal",
    category: "mechanical_equipment",
    typeParams: [
      { name: "volume_gal", label: "Volume (gal)", kind: "number", unit: "none" },
      { name: "standby_loss_btuh", label: "Standby Loss (Btu/h)", kind: "number", unit: "none" },
    ],
    typeValues: { volume_gal: 120, standby_loss_btuh: 2500 },
    instanceParams: [],
    connectors: [
      { id: "ret_in", label: "Return In", domain: "pipe", systemKind: "domestic_hot_water_return", position: [-150, 0, 0], direction: [-1, 0, 0], shape: "round", diameter: 0.75 * IN, flowDirection: "in" },
    ],
    ...BOX,
    tagFields: ["mark"],
    source: BUILTIN,
  };

  function buildDhwr(pumpHeadFt: number, dhwrDesign: Record<string, unknown>, pump = RECIRC_PUMP(pumpHeadFt)): ModelState {
    return apply(emptyModel("ws1-dhwr"), [
      { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
      { type: "place_part", partId: "p1", typeId: "t:rpump", partType: pump, levelId: "L1", position: { x: 0, y: 0 }, offsetMm: 1000, mark: "RP-1" },
      { type: "place_part", partId: "bt1", typeId: "t:btank", partType: BUFFER_TANK, levelId: "L1", position: { x: 200 * FT, y: 0 }, offsetMm: 1000, mark: "BT-1" },
      {
        type: "route_run",
        idPrefix: "dhwr",
        levelId: "L1",
        domain: "pipe",
        size: COPPER_1_2, // Intentionally undersized 1/2" for 4.5 gpm at 3 ft/s
        elevationMm: 1000,
        system: { id: "sys-dhwr", kind: "domestic_hot_water_return", name: "DHWR" },
        points: [],
        from: { kind: "part", partId: "p1", connectorId: "out" },
        to: { kind: "part", partId: "bt1", connectorId: "ret_in" },
      },
      { type: "set_system_design", systemId: "sys-dhwr", design: { pipe: { waterTempF: 140 } } },
      { type: "save_catalog_entry", entry: { type: "plumbing_settings", name: PLUMBING_SETTINGS_NAME, sizingMode: "check", dhwrBySystem: { "sys-dhwr": dhwrDesign } } },
    ]);
  }

  function ratedLoop(rating: Record<string, number | string>, maxVelocityFps = 10) {
    const pump = { ...RECIRC_PUMP(25), typeValues: { external_pump: true, ...rating } };
    const model = buildDhwr(25, { designFlowGpm: 2, maxVelocityFps }, pump);
    const report = pipeSystemReportOf(model.elements, "sys-dhwr");
    if (report?.kind !== "water") throw Error("Expected a return pressure report");
    return { report, sizing: runSizeSystem(model, "sys-dhwr") };
  }

  it("withholds pump approval in both return calculations outside an inline device's curve", () => {
    const loop = buildDhwr(50, { designFlowGpm: 2, maxVelocityFps: 10 });
    const device: PartTypeDefinition = {
      ...RECIRC_PUMP(50),
      familyName: "Inline strainer",
      category: "pipe_accessory",
      connectors: RECIRC_PUMP(50).connectors.map(c => ({ ...c, diameter: 0.5 * IN, flowDirection: "bidirectional" as const })),
      typeParams: [{ name: "pressure_drop_curve", label: "Loss", kind: "text" }],
      typeValues: { pressure_drop_curve: "[[0,0],[1,1]]" },
    };
    const plan = insertPartOnRun(loop, { runId: "dhwr-s1" as ElementId, atMm: 50 * FT, partDefinitionId: "strainer", partType: device });
    if ("refused" in plan) throw Error(plan.refused);
    const model = apply(loop, plan);
    const report = pipeSystemReportOf(model.elements, "sys-dhwr");
    if (report?.kind !== "water") throw Error("Expected a return pressure report");
    expect(report.dhwr?.pump?.elementId).toBe("p1");
    expect(report.dhwr?.pump?.meetsDuty).toBeNull();
    expect(report.unverified).toContainEqual(expect.stringMatching(/outside.*pressure.drop curve/i));
    const sizing = runSizeSystem(model, "sys-dhwr");
    expect(sizing.dhwr?.pump?.meetsDuty).toBeNull();
    expect(sizing.dhwr?.incompleteHead).toBe(true);
    expect(sizing.findings).toContainEqual(expect.objectContaining({ code: "missing_device_loss" }));
  });

  it("names the resize after the recirculation flow it rests on, not the drainage tables", () => {
    const sizing = runSizeSystem(buildDhwr(12, { designFlowGpm: 4.5, maxVelocityFps: 3 }), "sys-dhwr");
    expect(sizing).toMatchObject({ service: "dhwr", totalLoad: 4.5 });
    expect(pipeSizeCommandFrom(sizing, false, "agent-key")).toMatchObject({ ok: true, command: { label: "Sized 1 pipe on DHWR from 4.5 gpm recirculation flow" } });
    // totalLoad has two decimals, so a flow this small would read as 0 gpm.
    const small = runSizeSystem(buildDhwr(6, { designFlowGpm: 0.004, maxVelocityFps: 3 }), "sys-dhwr");
    expect(sizingBasis(small)).toBe("0.004 gpm recirculation flow");
  });

  it("withholds a pump pass when no listed return size can meet the velocity limit", () => {
    const rating = { rated_gpm: 2, rated_head_ft: 30 };
    // At 2 gpm even the largest listed copper bore exceeds 0.001 ft/s.
    const { sizing } = ratedLoop(rating, 0.001);
    expect(sizing.findings).toContainEqual(expect.objectContaining({ code: "no_size_fits", severity: "error" }));
    const reason = sizing.findings.find((f) => f.code === "no_size_fits")?.message;
    expect(pipeSizeCommandFrom(sizing, false, "agent-key")).toEqual({ ok: false, message: reason });
    expect(sizing.dhwr?.pump?.meetsDuty).toBeNull();
    expect(ratedLoop({ ...rating, rated_gpm: 1 }, 0.001).sizing.dhwr?.pump?.meetsDuty).toBe(false);
    expect(ratedLoop(rating).sizing.dhwr?.pump?.meetsDuty).toBe(true);
  });

  it("marks the loop head incomplete if a saved return pipe product is unavailable", () => {
    const m = buildDhwr(25, { designFlowGpm: 2 });
    const seg = m.elements["dhwr-s1"];
    if (seg?.kind !== "run_segment" || seg.size.shape !== "pipe") throw Error("Expected a return pipe");
    const model = { ...m, elements: { ...m.elements, [seg.id]: { ...seg, size: { ...seg.size, spec: "unavailable.product" } } } };
    const result = registry.run({ calc: "plumbing.size_system", inputs: { system_id: "sys-dhwr" }, model, state: "VA" });
    if (!result.ok) throw Error(result.reason);
    const sizing = result.run.detail as PipeSystemSizing;
    expect(sizing.findings).toContainEqual(expect.objectContaining({ code: "no_size_fits", severity: "warning" }));
    expect(sizing.dhwr?.pump?.meetsDuty).toBeNull();
    expect(result.run.values.find(v => v.key === "loop_head_ft")?.label).toMatch(/incomplete/i);
    expect(result.run.steps.find(s => s.label === "Loop head & pump duty")?.detail).toMatch(/incomplete/i);
  });

  it("requires the pump curve to cover the design flow, including its endpoints", () => {
    const check = (lo: number, hi: number) => ratedLoop({
      pump_curve: JSON.stringify({ kind: "table_lookup", independent: [lo, hi], dependent: [35, 30], interpolation: "linear" }),
    });
    for (const { report, sizing } of [check(0, 1), check(3, 5)]) {
      expect(report.pass).toBeNull();
      expect(report.dhwr?.pump?.availableHeadAtDutyFt).toBeNull();
      expect(report.unverified).toContainEqual(expect.stringMatching(/curve covering 2 gpm/i));
      expect(sizing.dhwr?.pump?.meetsDuty).toBeNull();
      expect(sizing.findings).toContainEqual(expect.objectContaining({ code: "pump_duty_unknown" }));
    }
    expect(check(0, 2).report.pass).toBe(true);
    expect(check(2, 4).report.pass).toBe(true);
  });

  it("requires pump curves to map gpm to feet of head when the axes are declared", () => {
    const curve = (independentVar: string, dependentVar: string) => JSON.stringify({
      kind: "table_lookup", independentVar, dependentVar, independent: [0, 5], dependent: [80, 60],
    });
    for (const pump_curve of [curve("flow_gpm", "power_w"), curve("flow_lps", "head_ft")]) {
      const { report, sizing } = ratedLoop({ pump_curve });
      expect(report.pass).toBeNull();
      expect(report.dhwr?.pump?.availableHeadAtDutyFt).toBeNull();
      expect(sizing.dhwr?.pump?.meetsDuty).toBeNull();
      expect(sizing.findings).toContainEqual(expect.objectContaining({ code: "pump_duty_unknown" }));
      expect(ratedLoop({ pump_curve, rated_gpm: 1, rated_head_ft: 50 }).report.pass).toBe(false);
    }
    expect(ratedLoop({ pump_curve: curve("flow_gpm", "head_ft") }).report.dhwr?.pump?.availableHeadAtDutyFt).toBe(72);
  });

  it("withholds a pass for a connected pump with no curve or complete duty rating", () => {
    const incomplete: Record<string, number>[] = [{}, { rated_gpm: 5 }, { rated_head_ft: 30 }];
    for (const rating of incomplete) {
      const { report, sizing } = ratedLoop(rating);
      expect(report.dhwr?.pump?.meetsDuty).toBeNull();
      expect(report.pass).toBeNull();
      expect(report.unverified).toContainEqual(expect.stringMatching(/pump curve.*rated flow and head/i));
      expect(sizing.findings).toContainEqual(expect.objectContaining({ elementId: "p1", severity: "warning", code: "pump_duty_unknown" }));
    }
    expect(ratedLoop({}, 0.5).report.pass).toBe(false);
    expect(ratedLoop({ rated_gpm: 2, rated_head_ft: 30 }).report.pass).toBe(true);
  });

  it("compares the rated point with the required duty without claiming head at a higher flow", () => {
    const { report, sizing } = ratedLoop({ rated_gpm: 0.5, rated_head_ft: 500 });
    expect(report.pass).toBe(false);
    expect(sizing.dhwr?.pump?.meetsDuty).toBe(false);
    expect(report.dhwr?.pump?.availableHeadAtDutyFt).toBeNull();
    for (const message of [report.warnings.find(w => w.elementId === "p1")?.message, sizing.findings.find(f => f.code === "pump_undersized")?.message]) {
      expect(message).toMatch(/rated.*0\.5 gpm.*500 ft.*2 gpm/i);
      expect(message).not.toContain("delivers 500 ft at 2 gpm");
    }
  });

  it("withholds pump duty until the balancing loss is known and keeps known failures", () => {
    const loop = (headFt: number, maxVelocityFps = 8) => apply(buildDhwr(headFt, { designFlowGpm: 2, maxVelocityFps, fittingAllowancePct: 0 }), [
      { type: "place_run_accessory", accessoryId: "balance", segmentId: "dhwr-s1", atMm: 5 * FT, family: "pipe.valve.balancing" },
    ]);
    const check = (model: ModelState, expected: boolean | null) => {
      const report = pipeSystemReportOf(model.elements, "sys-dhwr");
      if (report?.kind !== "water") throw Error("Expected a return pressure report");
      expect(report.pass).toBe(expected);
      expect(report.dhwr?.pump?.meetsDuty).toBe(expected);
      const sizing = runSizeSystem(model, "sys-dhwr");
      expect(sizing.dhwr?.pump?.meetsDuty).toBe(expected);
      return sizing;
    };
    const base = loop(25);
    expect(check(base, null).findings).toContainEqual(expect.objectContaining({ elementId: "balance", severity: "warning" }));
    check(loop(0.5), false);
    const rated = (c: number, model = base) => apply(model, [
      { type: "set_fitting_coefficient", fittingId: "balance", role: "body", c, by: "QA", at: "2026-01-01T00:00:00Z" },
    ]);
    // At 2 gpm through a 0.545 in. bore, K=2 costs 0.10 psi. K=100 pushes the head above 26.2 ft.
    expect(check(rated(2), true).dhwr?.deviceLossPsi).toBeCloseTo(0.10, 2);
    expect(check(rated(100), false).dhwr?.deviceLossPsi).toBeCloseTo(5.01, 2);
    // A 2 ft/s limit forces the 0.785 in. bore. K loss at fixed flow scales with 1/D^4.
    const larger = runSizeSystem(rated(100, loop(25, 2)), "sys-dhwr");
    expect(larger.proposals[0]?.proposedIn).toBe(0.75);
    expect(larger.dhwr?.deviceLossPsi).toBeCloseTo(5.01 * (0.545 / 0.785) ** 4, 2);
    expect(larger.dhwr?.pump?.meetsDuty).toBe(true);
  });

  it("hosts a return tee on the hot supply without mixing their flow walks or opening other connections", () => {
    const hot = { id: "hw", kind: "domestic_hot_water", name: "Hot supply" } as const;
    const recirc = { id: "hwr", kind: "domestic_hot_water_return", name: "Return" } as const;
    const cold = { id: "cw", kind: "domestic_cold_water", name: "Cold supply" } as const;
    const pipe = { type: "route_run", levelId: "L1", domain: "pipe", elevationMm: 9 * FT, size: COPPER_3_4 } as const;
    const main = (system: typeof hot | typeof recirc | typeof cold) => apply(emptyModel(), [
      { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
      { ...pipe, idPrefix: "main", system, points: [{ x: 0, y: 0 }, { x: 20 * FT, y: 0 }] },
    ]);
    const branch = {
      ...pipe, idPrefix: "leg", system: recirc, size: COPPER_1_2, from: { kind: "run_branch", segmentId: "main-s1" },
      points: [{ x: 16 * FT, y: 0 }, { x: 16 * FT, y: 8 * FT }],
    } satisfies Command;
    const supply = main(hot);
    expect(() => apply(main(cold), [branch])).toThrow(/branch it on that system/);
    expect(() => apply(main(recirc), [{ ...branch, system: hot }])).toThrow(/branch it on that system/);
    expect(() => apply(supply, [{
      ...branch, from: { kind: "run_end", elementId: "main-s1", port: "end" }, turnAtStart: true, points: [{ x: 20 * FT, y: 8 * FT }],
    }])).toThrow(/continue it on that system/);

    const connected = apply(supply, [branch]);
    const e = connected.elements;
    expect(validateModel(connected)).toEqual([]);
    expect(e["main-s1"]).toMatchObject({ systemId: hot.id, branches: ["leg-f1"] });
    expect(e["leg-f1"]).toMatchObject({ systemId: recirc.id, host: { segmentId: "main-s1", s: 16 * FT } });
    expect(e["leg-s1"]).toMatchObject({ systemId: recirc.id });
    expect(runNeighbours(e, "main-s1")).toEqual([]);
    expect(runNeighbours(e, "leg-f1")).toEqual(["leg-s1"]);
    expect(runNeighbours(e, "main-s1", { acrossSystems: true })).toEqual(["leg-f1"]);
    expect(runNeighbours(e, "leg-f1", { acrossSystems: true })).toContain("main-s1");
  });

  it("registers solver 'dhwr_loop' on domestic_hot_water_return service", () => {
    const row = PLUMBING_SERVICE_ROWS.find((r) => r.id === "domestic_hot_water_return");
    expect(row).toBeDefined();
    expect(PLUMBING_SERVICE_SOLVERS.domestic_hot_water_return).toBe("dhwr_loop");
    expect(serviceSolverOf("domestic_hot_water_return")).toBe("dhwr_loop");
  });

  it("solves heat-loss / ΔT flow with buffer tank standby loss, sizes at <= 3 ft/s, and verifies pump duty", () => {
    // ~199 ft piping at 100 Btu/h·ft + 2,500 Btu/h buffer tank ≈ 22,400 Btu/h / (500 * 10°F) ≈ 4.48 gpm
    // At 3/4" copper (~19.2 ft head over 260 eq ft), a 25 ft head pump meets duty.
    const m = buildDhwr(25, { heatLossBtuhPerFt: 100, deltaTF: 10, maxVelocityFps: 3 });

    const rep = pipeSystemReportOf(m.elements, "sys-dhwr");
    expect(rep?.kind).toBe("water");
    if (rep?.kind !== "water") return;
    expect(rep.dhwr).toBeDefined();
    expect(rep.dhwr!.flowBasis).toBe("heat_loss_delta_t");
    expect(rep.dhwr!.totalHeatLossBtuh).toBeGreaterThan(22000);
    expect(rep.dhwr!.designFlowGpm).toBeCloseTo(4.48, 1);
    expect(rep.dhwr!.bufferTank?.volumeGal).toBe(120);
    expect(rep.dhwr!.bufferTank?.standbyLossBtuh).toBe(2500);
    expect(rep.dhwr!.pump?.external).toBe(true);
    expect(rep.dhwr!.pump?.hasCurve).toBe(true);

    const sizing = runSizeSystem(m, "sys-dhwr");
    expect(sizing.service).toBe("dhwr");
    expect(sizing.dhwr?.designFlowGpm).toBeCloseTo(4.48, 1);
    expect(sizing.dhwr?.pump?.meetsDuty).toBe(true);
    const prop = sizing.proposals[0];
    expect(prop).toBeDefined();
    expect(prop!.role).toBe("dhwr_return");
    expect(prop!.proposedIn).toBeGreaterThanOrEqual(0.75);
    expect(prop!.velocityFps!).toBeLessThanOrEqual(3 + 1e-6);
  });

  it("reports the same return velocity limit that the segment check and pipe sizing use", () => {
    const settings = {
      type: "plumbing_settings", name: PLUMBING_SETTINGS_NAME, sizingMode: "check",
      codeRules: { water: { maxDhwrVelocityFps: 1 } },
    } as const;
    const project = apply(buildDhwr(25, {}), [
      { type: "save_catalog_entry", entry: { ...settings, dhwrBySystem: { "sys-dhwr": { designFlowGpm: 2 } } } },
    ]);
    // 2 gpm in the drawn half-inch copper line is above 1 ft/s but below 4 ft/s.
    const check = (model: ModelState, limit: number, over: boolean) => {
      const report = pipeSystemReportOf(model.elements, "sys-dhwr");
      if (report?.kind !== "water") throw Error("Expected a return pressure report");
      expect(report.segments.map(s => s.overVelocity)).toEqual([over]);
      expect(runSizeSystem(model, "sys-dhwr").dhwr?.maxVelocityFps).toBe(limit);
      expect(report.dhwr?.maxVelocityFps).toBe(limit);
      if (over) {
        const warning = report.warnings.find(w => w.message.includes(`${limit} ft/s limit`));
        expect(warning).toBeDefined();
        expect(warning?.message).not.toContain("typical");
      }
    };
    check(project, 1, true);
    const system = apply(project, [
      { type: "set_system_design", systemId: "sys-dhwr", design: { pipe: { maxVelocityFps: 4 } } },
    ]);
    check(system, 4, false);
    check(apply(system, [
      { type: "save_catalog_entry", entry: { ...settings, dhwrBySystem: { "sys-dhwr": { designFlowGpm: 2, maxVelocityFps: 2 } } } },
    ]), 2, true);
  });

  it("charges a return shutoff for its pressure loss without adding another loop of flow", () => {
    const base = buildDhwr(25, { designFlowGpm: 2 });
    const valved = apply(base, [
      { type: "place_run_accessory", accessoryId: "shutoff", segmentId: "dhwr-s1", atMm: 50 * FT, family: "pipe.valve.ball" },
    ]);
    const before = pipeSystemReportOf(base.elements, "sys-dhwr");
    const after = pipeSystemReportOf(valved.elements, "sys-dhwr");
    if (before?.kind !== "water" || after?.kind !== "water") throw new Error("Expected return reports");
    expect(after.dhwr?.designFlowGpm).toBe(2);
    expect(after.segments.map((s) => s.gpm)).toEqual([2]);
    const barePipe = before.segments[0];
    const valvedPipe = after.segments[0];
    const valvePath = after.fittings.find((f) => f.elementId === "shutoff")?.paths[0];
    if (!barePipe || !valvedPipe || !valvePath) throw new Error("Expected both pipe segments and the shutoff path");
    expect(valvedPipe.frictionPsi).toBeCloseTo(barePipe.frictionPsi, 4);
    expect(valvePath.loss).toBeGreaterThan(0);
  });

  it("supports explicit GPM and flags pump_undersized when pump curve falls below loop head", () => {
    const m = buildDhwr(0.5, { designFlowGpm: 5, maxVelocityFps: 3 });
    const sizing = runSizeSystem(m, "sys-dhwr");
    expect(sizing.dhwr?.flowBasis).toBe("explicit_gpm");
    expect(sizing.dhwr?.designFlowGpm).toBe(5);
    expect(sizing.dhwr?.pump?.meetsDuty).toBe(false);
    expect(sizing.findings.some((f) => f.code === "pump_undersized")).toBe(true);
  });
});

// ================================================================== 6. Flow-test curve, inline device ΔP / pump curves (#190) & demand notes
describe("WS-1.6: Flow-test curve, inline device ΔP, EnergyPlus #190 curves & Hunter demand notes", () => {
  it("evaluates NFPA 291 / Hazen-Williams N^1.85 flow-test curve with elevation adjustment", () => {
    // 70 psi static, 50 psi residual @ 500 gpm; at 250 gpm -> 70 - 20 * (0.5)^1.85 = 64.45 psi; gauge at -5 ft vs root at +5 ft -> -10 * 0.433 = -4.33 psi
    const res = flowTestSupplyPsi({ staticPsi: 70, residualPsi: 50, testGpm: 500, elevationFt: -5 }, 250, 5);
    const expectedDrop = 20 * Math.pow(0.5, 1.85);
    expect(res.frictionDropAtDesignPsi).toBeCloseTo(expectedDrop, 2);
    expect(res.elevationAdjustPsi).toBeCloseTo(-4.33, 2);
    expect(res.availableAtDesignPsi).toBeCloseTo(70 - expectedDrop - 4.33, 2);
    expect(res.extrapolated).toBe(false);

    // Also works through plumbing.pressure_report code calc
    const calc = registry.run({
      calc: "plumbing.pressure_report",
      inputs: {
        supply: { kind: "flow_test", static_psi: 70, residual_psi: 50, test_gpm: 500, elevation_ft: -5, service_elevation_ft: 5 },
        highest_fixture_height_ft: 10,
        critical_fixture_psi: 15,
        design_gpm: 250,
      },
      state: "VA",
    });
    expect(calc.ok).toBe(true);
    if (!calc.ok) return;
    const supplyVal = calc.run.values.find((v) => v.key === "supply_psi")?.value;
    expect(supplyVal).toBeCloseTo(res.availableAtDesignPsi, 1);
  });

  it("requires the design flow for a hydrant curve and keeps an explicit zero", () => {
    const curve = { kind: "flow_test", static_psi: 70, residual_psi: 40, test_gpm: 1000 };
    const available = (supply: typeof curve | { kind: string; psi: number }, design_gpm?: number) => {
      const result = registry.run({
        calc: "plumbing.pressure_report",
        inputs: { supply, highest_fixture_height_ft: 0, critical_fixture_psi: 45, design_gpm },
        state: "VA",
      });
      return result.ok ? result.run.values.find((v) => v.key === "available_psi")?.value : result.reason;
    };
    expect(available(curve)).toMatch(/design_gpm/);
    expect(available({ ...curve, psi: 62 })).toMatch(/design_gpm/);
    expect(available(curve, 0)).toBe(25);
    expect(available({ kind: "flow_test", psi: 40 })).toBe(-5);
  });

  it("evaluates EnergyPlus #190 Table:Lookup and quadratic pump curves accurately", () => {
    const lookup = evaluatePerformanceCurve(
      {
        kind: "table_lookup",
        independentVar: "flow_gpm",
        dependentVar: "head_ft",
        interpolation: "linear",
        points: [
          { x: 0, y: 18 },
          { x: 10, y: 16 },
          { x: 20, y: 12 },
          { x: 30, y: 6 },
        ],
      },
      15,
    );
    expect(lookup.value).toBeCloseTo(14, 4);
    expect(lookup.extrapolated).toBe(false);

    const poly = evaluatePerformanceCurve(
      { kind: "quadratic", independentVar: "flow_gpm", dependentVar: "head_ft", coefficients: [20, -0.1, -0.02] },
      10,
    );
    // 20 - 1 - 2 = 17 ft
    expect(poly.value).toBeCloseTo(17, 4);

    // Part-level pump curve evaluation using JSON EnergyPlus parallel-array Table:Lookup
    const pumpDef: PartTypeDefinition = {
      familyName: "Booster Pump",
      typeName: "Test",
      category: "mechanical_equipment",
      typeParams: [{ name: "pump_curve", label: "Pump Curve", kind: "text" }],
      typeValues: {
        pump_curve: JSON.stringify({ kind: "table_lookup", independent: [0, 10, 20], dependent: [20, 15, 5], interpolation: "linear" }),
      },
      instanceParams: [],
      connectors: [],
      ...BOX,
      tagFields: ["mark"],
      source: BUILTIN,
    };
    const m = apply(emptyModel("ws1-pump-ev"), [
      { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
      { type: "place_part", partId: "bp1", typeId: "t:bp", partType: pumpDef, levelId: "L1", position: { x: 0, y: 0 }, offsetMm: 0, mark: "BP-1" },
    ]);
    const ev = evaluatePumpCurve(m.elements, m.elements.bp1 as PartInstance, 15, 9);
    expect(ev.availableHeadAtDutyFt).toBeCloseTo(10, 2);
    expect(ev.meetsDuty).toBe(true);
  });

  function meteredSupply(curve?: string, fixedLossPsi = 10) {
    const INLINE_RPZ: PartTypeDefinition = {
      familyName: "RPZ Backflow Preventer",
      typeName: "1 in",
      category: "pipe_accessory",
      typeParams: [{ name: "pressure_drop_psi", label: "Fixed ΔP (psi)", kind: "number", unit: "none" }],
      typeValues: { pressure_drop_psi: fixedLossPsi },
      instanceParams: [],
      connectors: [
        { id: "in", label: "In", domain: "pipe", systemKind: "domestic_cold_water", position: [-100, 0, 0], direction: [-1, 0, 0], shape: "round", diameter: 1 * IN, flowDirection: "in" },
        { id: "out", label: "Out", domain: "pipe", systemKind: "domestic_cold_water", position: [100, 0, 0], direction: [1, 0, 0], shape: "round", diameter: 1 * IN, flowDirection: "out" },
      ],
      ...BOX,
      tagFields: ["mark"],
      source: BUILTIN,
    };

    const INLINE_METER: PartTypeDefinition = {
      familyName: "Water Meter",
      typeName: "1 in",
      category: "pipe_accessory",
      typeParams: [{ name: "pressure_drop_curve", label: "ΔP Curve", kind: "text" }],
      typeValues: {
        pressure_drop_curve: curve ?? JSON.stringify({
          kind: "table_lookup",
          independentVar: "flow_gpm",
          dependentVar: "pressure_drop_psi",
          interpolation: "linear",
          points: [
            { x: 0, y: 0 },
            { x: 20, y: 2 },
            { x: 50, y: 6 },
            { x: 100, y: 15 },
          ],
        }),
      },
      instanceParams: [],
      connectors: [
        { id: "in", label: "In", domain: "pipe", systemKind: "domestic_cold_water", position: [-100, 0, 0], direction: [-1, 0, 0], shape: "round", diameter: 1 * IN, flowDirection: "in" },
        { id: "out", label: "Out", domain: "pipe", systemKind: "domestic_cold_water", position: [100, 0, 0], direction: [1, 0, 0], shape: "round", diameter: 1 * IN, flowDirection: "out" },
      ],
      ...BOX,
      tagFields: ["mark"],
      source: BUILTIN,
    };

    return apply(emptyModel("ws1-dev-dp"), [
      { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
      { type: "place_part", partId: "src", typeId: "t:src", partType: WATER_SOURCE, levelId: "L1", position: { x: 0, y: 0 }, offsetMm: 0, mark: "MAIN" },
      { type: "place_part", partId: "mtr", typeId: "t:mtr", partType: INLINE_METER, levelId: "L1", position: { x: 5 * FT, y: 0 }, offsetMm: 0, mark: "WM-1" },
      { type: "place_part", partId: "rpz", typeId: "t:rpz", partType: INLINE_RPZ, levelId: "L1", position: { x: 10 * FT, y: 0 }, offsetMm: 0, mark: "RPZ-1" },
      {
        type: "route_run",
        idPrefix: "s1",
        levelId: "L1",
        domain: "pipe",
        size: COPPER_1,
        elevationMm: 0,
        system: { id: "sys-cw", kind: "domestic_cold_water", name: "CW" },
        points: [],
        from: { kind: "part", partId: "src", connectorId: "cw_out" },
        to: { kind: "part", partId: "mtr", connectorId: "in" },
      },
      {
        type: "route_run",
        idPrefix: "s2",
        levelId: "L1",
        domain: "pipe",
        size: COPPER_1,
        elevationMm: 0,
        system: { id: "sys-cw", kind: "domestic_cold_water", name: "CW" },
        points: [],
        from: { kind: "part", partId: "mtr", connectorId: "out" },
        to: { kind: "part", partId: "rpz", connectorId: "in" },
      },
      {
        type: "route_run",
        idPrefix: "s3",
        levelId: "L1",
        domain: "pipe",
        size: COPPER_1,
        elevationMm: 0,
        system: { id: "sys-cw", kind: "domestic_cold_water", name: "CW" },
        points: [{ x: 40 * FT, y: 0 }],
        from: { kind: "part", partId: "rpz", connectorId: "out" },
      },
      {
        type: "route_run",
        idPrefix: "br",
        levelId: "L1",
        domain: "pipe",
        size: COPPER_1_2,
        elevationMm: 0,
        system: { id: "sys-cw", kind: "domestic_cold_water", name: "CW" },
        points: [{ x: 25 * FT, y: 0 }, { x: 25 * FT, y: 10 * FT }],
        from: { kind: "run_branch", segmentId: "s3-s1" as ElementId },
      },
      {
        type: "create_load_point",
        points: [
          { hostId: "s3-s1", port: "end", values: { wsfu_cold: 40 }, mark: "BLDG" },
          { hostId: "br-s1", port: "end", values: { wsfu_cold: 1 }, mark: "Lavatory" },
        ],
      },
      {
        type: "set_system_design",
        systemId: "sys-cw",
        design: {
          pipe: {
            minFixturePressurePsi: 15,
            demandCurve: "ashrae_a",
          },
        },
      },
      {
        type: "save_catalog_entry",
        entry: {
          type: "plumbing_settings",
          name: PLUMBING_SETTINGS_NAME,
          sizingMode: "check",
          flowTests: { "sys-cw": { staticPsi: 65, residualPsi: 45, testGpm: 300 } },
        },
      },
    ]);
  }

  it("withholds a pressure pass when a meter supplies head instead of pressure loss and has no fixed loss", () => {
    const m = meteredSupply(JSON.stringify({ kind: "quadratic", dependentVar: "head_ft", coefficients: [1, 0, 0] }));
    const meter = m.elements.mtr as PartInstance;
    expect(evaluateDevicePressureDrop(m.elements, meter, 3)).toBeNull();
    const report = pipeSystemReportOf(m.elements, "sys-cw");
    if (report?.kind !== "water") throw Error("Expected a supply pressure report");
    expect(report.pass).toBeNull();
    expect(report.unverified).toContainEqual(expect.stringMatching(/pressure.drop curve/i));
    expect(runSizeSystem(m, "sys-cw").findings).toContainEqual(expect.objectContaining({ elementId: "mtr", code: "missing_device_loss" }));
    expect(evaluateDevicePressureDrop(m.elements, { ...meter, values: { pressure_drop_psi: 2 } }, 3))
      .toMatchObject({ basis: "fixed", lossPsi: 2 });
  });

  it.each([
    ["negative fixed loss", undefined, -1, "rpz"],
    ["negative curve loss", "[[0,-1],[100,-1]]", 10, "mtr"],
    ["clamped table", "[[0,0],[1,1]]", 10, "mtr"],
    ["out-of-range polynomial", '{"kind":"quadratic","coefficients":[0,1,0],"maxX":1}', 10, "mtr"],
  ] as const)("withholds a water pressure verdict for %s", (_, curve, fixed, elementId) => {
    const m = meteredSupply(curve, fixed);
    const report = pipeSystemReportOf(m.elements, "sys-cw");
    if (report?.kind !== "water") throw Error("Expected a supply pressure report");
    expect(report.pass).toBeNull();
    expect(report.unverified).toContainEqual(expect.stringMatching(/pressure.drop curve/i));
    expect(runSizeSystem(m, "sys-cw").findings).toContainEqual(expect.objectContaining({ elementId, code: "missing_device_loss" }));
  });

  it("uses the fixed type loss outside the curve and accepts zero loss and the curve endpoint", () => {
    const m = meteredSupply(undefined, 0);
    const rpz = m.elements.rpz as PartInstance;
    const part = { ...rpz, values: { pressure_drop_curve: "[[0,0],[1,1]]" } };
    const meter = m.elements.mtr as PartInstance;
    expect(evaluateDevicePressureDrop(m.elements, meter, 101)).toMatchObject({ lossPsi: 15, extrapolated: true });
    expect(evaluateDevicePressureDrop(m.elements, part, 1)).toMatchObject({ basis: "curve", lossPsi: 1 });
    expect(evaluateDevicePressureDrop(m.elements, part, 2)).toMatchObject({ basis: "fixed", lossPsi: 0 });
    expect(pipeSystemReportOf(m.elements, "sys-cw")).toMatchObject({ kind: "water", pass: true });
  });

  it("applies inline device fixed ΔP (RPZ) and manufacturer curve (water meter), flow-test supply, and exposes main vs. branch Hunter notes", () => {
    const m = meteredSupply();
    const rep = pipeSystemReportOf(m.elements, "sys-cw");
    expect(rep?.kind).toBe("water");
    if (rep?.kind !== "water") return;
    expect(rep.flowTest).toBeDefined();
    expect(rep.supplyPsi).toBeCloseTo(rep.flowTest!.availableAtDesignPsi, 2);
    expect(rep.deviceLosses.length).toBe(2);
    expect(rep.criticalDeviceLossPsi).toBeGreaterThan(10); // 10 psi RPZ + meter curve drop > 0

    const devField = resolveWaterField(m.elements, "sys-cw", "water.device_losses_psi");
    expect(devField?.value as number).toBeGreaterThan(10);

    const sizing = runSizeSystem(m, "sys-cw");
    expect(sizing.flowTest).toBeDefined();
    expect(sizing.demandNotes?.some((n) => /Main-level Hunter demand/i.test(n))).toBe(true);
    expect(sizing.demandNotes?.some((n) => /Branch-level fixture demand/i.test(n))).toBe(true);
    expect(sizing.proposals.some((p) => p.demandBasis === "hunter_main")).toBe(true);
    expect(sizing.proposals.some((p) => p.demandBasis === "fixture_sum_branch")).toBe(true);

    // Water pressure loss calc sheet includes Hunter main-vs-branch, flow-test, and inline device citations
    const placed = placeCalcSheet(m, WATER_PRESSURE_LOSS_TEMPLATE_ID, { subjectId: "sys-cw" as ElementId }, { tables: { table: () => null }, limits: {} });
    expect("refused" in placed).toBe(false);
    if (!("refused" in placed)) {
      const sections = placed.spec.citations.map((c) => c.section);
      expect(sections.some((s) => /Hunter WSFU/i.test(s))).toBe(true);
      expect(sections.some((s) => /flow test/i.test(s))).toBe(true);
      expect(sections.some((s) => /Inline device/i.test(s))).toBe(true);
    }
  });
});

// ================================================================== 7. Live Gas Sizing Calc Sheet upgrade
describe("WS-1.7: Live Gas Sizing Calc Sheet (IFGC fallback, branch_length, multi-zone summary)", () => {
  function twoZoneGas(method: "longest_length" | "branch_length", farFt = 200): ModelState {
    // Zone 1 (2 psi): meter -> 50 ft trunk -> line regulator (2 psi -> 7 in wc)
    // Zone 2 (7 in wc): reg -> 150 ft run, with short branch (10 ft, 100 MBH) teeing off at 30 ft (t = 0.2)
    return apply(emptyModel(`ws1-gsheet-${method}`), [
      { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
      { type: "place_part", partId: "gm", typeId: "t:gm", partType: GAS_METER, levelId: "L1", position: { x: 0, y: 0 }, offsetMm: 1000, mark: "GM-1" },
      { type: "place_part", partId: "reg", typeId: "t:reg", partType: LINE_REGULATOR, levelId: "L1", position: { x: 50 * FT, y: 0 }, offsetMm: 1000, mark: "REG-1" },
      {
        type: "route_run",
        idPrefix: "hp",
        levelId: "L1",
        domain: "pipe",
        size: STEEL_3_4,
        elevationMm: 1000,
        system: { id: "sys-gas", kind: "natural_gas", name: "Gas" },
        points: [],
        from: { kind: "part", partId: "gm", connectorId: "g" },
        to: { kind: "part", partId: "reg", connectorId: "in" },
      },
      {
        type: "route_run",
        idPrefix: "lpmain",
        levelId: "L1",
        domain: "pipe",
        size: STEEL_1,
        elevationMm: 1000,
        system: { id: "sys-gas", kind: "natural_gas", name: "Gas" },
        points: [{ x: farFt * FT, y: 0 }],
        from: { kind: "part", partId: "reg", connectorId: "out" },
      },
      {
        type: "route_run",
        idPrefix: "lpshort",
        levelId: "L1",
        domain: "pipe",
        size: STEEL_3_4,
        elevationMm: 1000,
        system: { id: "sys-gas", kind: "natural_gas", name: "Gas" },
        points: [{ x: 80 * FT, y: 0 }, { x: 80 * FT, y: 10 * FT }],
        from: { kind: "run_branch", segmentId: "lpmain-s1" as ElementId },
      },
      {
        type: "create_load_point",
        points: [
          { hostId: "lpshort-s1", port: "end", values: { mbh: 100 }, mark: "LP-SHORT" },
          { hostId: "lpmain-s1", port: "end", values: { mbh: 200 }, mark: "LP-LONG" },
        ],
      },
      { type: "set_system_design", systemId: "sys-gas", design: { pipe: { gasType: "natural", inletPressureInWc: 55.36, allowableDropInWc: 27.68, gasSizing: method === "branch_length" ? "branch_length" : "longest_run" } } },
    ]);
  }

  it("evaluates out-of-the-box with built-in IFGC fallback when no firm table is uploaded, while deferring to firm tables", () => {
    const m = twoZoneGas("longest_length");
    const builtTable = builtinIfgcGasTable(m, "hp-s1" as ElementId);
    expect(builtTable).not.toBeNull();
    expect(builtTable!.citation?.section).toMatch(/IFGC 402\.4/);

    const evalFallback = evaluateGasSizingSheet(m, { subjectId: "hp-s1" as ElementId });
    expect("refused" in evalFallback).toBe(false);
    if ("refused" in evalFallback) return;
    expect(evalFallback.usedBuiltinTable).toBe(true);
    expect(evalFallback.evaluation.values.size).toBeGreaterThan(0);
    expect(evalFallback.evaluation.governing).toHaveLength(1);
    expect(evalFallback.meterNote).toContain("300 CFH");

    // Firm table still overrides the built-in fallback
    const custom: CalcTable = {
      id: "custom-firm",
      label: "Custom Firm Table",
      rowHeading: { label: "Length", unit: "ft" },
      columnHeading: { label: "Size", unit: "in" },
      rows: [200],
      columns: ["2"],
      values: [[9999]],
      citation: { section: "Firm custom" },
    };
    const customSrc: CalcTableSource = { table: (slot) => (slot === GAS_SIZING_TABLE_SLOT ? custom : null) };
    const evalFirm = evaluateGasSizingSheet(m, { subjectId: "hp-s1" as ElementId }, { tables: customSrc });
    expect("refused" in evalFirm).toBe(false);
    if ("refused" in evalFirm) return;
    expect(evalFirm.usedBuiltinTable).toBe(false);
    expect(evalFirm.evaluation.values.size).toBe(2);
  });

  it("gives a zone longer than 1,000 ft the capacity at its own length, not at 1,000 ft", () => {
    const zone2 = (farFt: number) => {
      const spec = gasSizingSpec(twoZoneGas("longest_length", farFt), { subjectId: "sys-gas" as ElementId });
      if ("refused" in spec) throw new Error(spec.refused);
      const row = spec.sections?.[0]?.rows[1] ?? [];
      return { length: parseFloat(row[1] ?? ""), cfh: parseFloat((row[3] ?? "").replace(/,/g, "")) };
    };
    const [near, far] = [zone2(1050), zone2(1550)];
    expect([near.length, far.length]).toEqual([expect.closeTo(1000, 0), expect.closeTo(1500, 0)]);
    const idIn = 1.049; // 1 in. Schedule 40
    expect(near.cfh).toBe(Math.floor(lowPressureCfh(idIn, 1000, 0.5, "natural")));
    expect(far.cfh).toBe(Math.floor(lowPressureCfh(idIn, far.length, 0.5, "natural")));
    expect(far.cfh).toBeLessThan(near.cfh);
  });

  it("switches input binding to gas.branch_length in branch_length mode and builds multi-zone summary", () => {
    const m = twoZoneGas("branch_length");
    const spec = gasSizingSpec(m, { subjectId: "lpshort-s1" as ElementId });
    expect("refused" in spec).toBe(false);
    if ("refused" in spec) return;
    const lenInput = spec.inputs.find((i) => i.key === "length");
    expect(lenInput?.bind).toEqual({ from: "field", subjectId: "lpshort-s1", path: "gas.branch_length" });

    // Multi-segment / multi-zone summary directly from the system id
    const summary = gasZoneSizingSummary(m, "sys-gas" as ElementId);
    expect("refused" in summary).toBe(false);
    if ("refused" in summary) return;
    expect(summary.method).toBe("branch_length");
    expect(summary.zones).toHaveLength(2);
    expect(summary.zones[0]!.highPressure).toBe(true);
    expect(summary.zones[1]!.highPressure).toBe(false);
    expect(summary.totalSegments).toBe(3);
    expect(summary.totalMbh).toBe(300);

    const shortRow = summary.zones[1]!.segments.find((s) => s.segmentId === "lpshort-s1");
    const longRow = summary.zones[1]!.segments.find((s) => s.segmentId === "lpmain-s1");
    expect(shortRow && longRow).toBeTruthy();
    // Short branch in zone 2 is ~30 + 10 = 40 ft; long branch is ~150 ft
    expect(shortRow!.sizingLengthFt).toBeLessThan(55);
    expect(longRow!.sizingLengthFt).toBeGreaterThan(140);
    expect(shortRow!.requiredSizeIn!).toBeLessThanOrEqual(longRow!.requiredSizeIn!);

    // Template also accepts system subject directly
    const sysSpec = gasSizingSpec(m, { subjectId: "sys-gas" as ElementId });
    expect("refused" in sysSpec).toBe(false);
    expect(GAS_SIZING_TEMPLATE_ID).toBe("gas_sizing");
  });
});

// ================================================================== 8. IPC 912.3 wet-vent fallback & per-size cleanout spacing
describe("WS-1.8: Built-in IPC 912.3 wet-vent fallback & configurable per-size cleanout spacing", () => {
  it("exposes IPC Table 912.3 (1.5\"=1, 2\"=4, 2.5\"=6, 3\"=12 DFU) as built-in wet-vent fallback", () => {
    expect(IPC_912_3_WET_VENT_TABLE.rows).toEqual([
      [1.5, 1],
      [2, 4],
      [2.5, 6],
      [3, 12],
    ]);
    const m = apply(emptyModel("ws1-wv"), [
      { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
      {
        type: "route_run",
        idPrefix: "wv",
        levelId: "L1",
        domain: "pipe",
        size: { shape: "pipe", nominalMm: 2 * IN, material: "pvc" },
        elevationMm: 2 * FT,
        system: { id: "sys-v", kind: "vent", name: "Vent" },
        points: [{ x: 0, y: 0 }, { x: 10 * FT, y: 0 }],
      },
      { type: "create_load", loads: [{ id: "ld-1", anchor: { kind: "run_end", hostId: "wv-s1", port: "end" }, values: { dfu: 5 }, mark: "B1" }] },
    ]);

    const finding = wetVentCheck(m, "wv-s1");
    expect(finding?.kind).toBe("too_small");
    if (finding?.kind === "too_small") {
      expect(finding.source).toBe("IPC Table 912.3");
      expect(finding.maxDfu).toBe(4);
      expect(finding.fix?.label).toBe('Make it 2.5"');
    }
  });

  it("uses 100 ft on IPC 2021 horizontal drains of all sizes, with options & project overrides", () => {
    expect(cleanoutSpacingForSizeFt(2)).toBe(100);
    expect(cleanoutSpacingForSizeFt(3)).toBe(100);
    expect(cleanoutSpacingForSizeFt(4)).toBe(100);
    expect(cleanoutSpacingForSizeFt(6)).toBe(100);
    expect(cleanoutSpacingForSizeFt(3, { spacingFt: 75 })).toBe(75);
    expect(cleanoutSpacingForSizeFt(3, { spacingBySize: [{ maxNominalIn: 3, spacingFt: 40 }, { maxNominalIn: 100, spacingFt: 80 }] })).toBe(40);

    const buildDrain = (nominalIn: number, lengthFt: number) =>
      apply(emptyModel(`ws1-co-${nominalIn}`), [
        { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
        {
          type: "route_run",
          idPrefix: "dr",
          levelId: "L1",
          domain: "pipe",
          size: { shape: "pipe", nominalMm: nominalIn * IN, material: "pvc", spec: "sch40" },
          elevationMm: 2 * FT,
          system: { id: "sys-san", kind: "sanitary", name: "Sanitary" },
          points: [{ x: 0, y: 0 }, { x: lengthFt * FT, y: 0 }],
        },
      ]);

    // 80 ft 3" drain is below the 100 ft threshold.
    const m3 = buildDrain(3, 80);
    const ans3 = proposeCleanouts(m3, { roomIds: ["dr-s1"] });
    expect("refused" in ans3).toBe(false);
    if (!("refused" in ans3)) {
      expect(ans3.ghosts.filter((g) => g.spot === "spacing")).toHaveLength(0);
    }

    // 80 ft 4" drain -> 100 ft spacing -> 0 spacing cleanouts
    const m4 = buildDrain(4, 80);
    const ans4 = proposeCleanouts(m4, { roomIds: ["dr-s1"] });
    expect("refused" in ans4).toBe(false);
    if (!("refused" in ans4)) {
      expect(ans4.ghosts.filter((g) => g.spot === "spacing")).toHaveLength(0);
    }

    // Project plumbing_settings override: 35 ft for <= 4" -> 80 ft 4" drain gets 2 spacing cleanouts (at 35 ft and 70 ft)
    const m4Custom = apply(m4, [
      {
        type: "save_catalog_entry",
        entry: {
          type: "plumbing_settings",
          name: PLUMBING_SETTINGS_NAME,
          sizingMode: "check",
          cleanoutSpacingBySize: [{ maxNominalIn: 4, spacingFt: 35 }, { maxNominalIn: 100, spacingFt: 100 }],
        },
      },
    ]);
    const ans4Custom = proposeCleanouts(m4Custom, { roomIds: ["dr-s1"] });
    expect("refused" in ans4Custom).toBe(false);
    if (!("refused" in ans4Custom)) {
      expect(ans4Custom.ghosts.filter((g) => g.spot === "spacing")).toHaveLength(2);
    }
  });
});
