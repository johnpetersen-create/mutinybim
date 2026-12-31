/**
 * @jest-environment node
 *
 * Wave 3 Slice M1 regression tests:
 * - #871: Generalized inline accessory flow pass-through in `deriveRuns` / `connectorRoleOf`
 *   (duct/pipe accessories with directional, bidirectional, or unannotated ports, explicit
 *   `role: "passthrough"`, and isolation of non-accessory transforming equipment).
 * - #872: `part_type` edits (`save_part_types` and `set_parameters` with `scope: "type"`)
 *   seed run re-derivation in `deriveRest()` so connected runs refresh in the same commit
 *   and `isFullyDerived` stays true.
 * - #839: Pumped / lifted discharge routing on gravity systems (`route_run` + `connect_into`
 *   with explicit `pumped` flag and auto-detection, `flow.pumped: true` stamping, gravity
 *   check skipping on lifted runs while gravity rules remain active on the gravity main).
 */
import {
  DEFAULT_SETTINGS,
  PIPE_RUN_CHECK_POINT,
  asElementId,
  connectorLoadOf,
  connectorRoleOf,
  declaredConnectorDemand,
  executeCommand,
  insertPartOnRun,
  integrityPortsOf,
  isConnectIntoRefusal,
  isFullyDerived,
  isGravity,
  isPumpedDischargeConnector,
  isPumpedEndpoint,
  isPumpedSegment,
  isSource,
  partConnector,
  partNode,
  partOpenConnectors,
  planCommit,
  planConnectInto,
  portInfo,
  runNeighbours,
  runNodeConnected,
  slopeInPerFt,
  terminalFlowOf,
  validateModel,
  withUpgradePolicy,
  type BimElement,
  type Command,
  type ModelState,
  type PartInstance,
  type PartTypeDefinition,
  type PipeRunCheckDef,
  type RunSegment,
} from "../src";
import { partTypeSnapshots } from "./fixtures/part-type-snapshots";
import { partDisciplines } from "../src/connections/trades";
import { TrackedReader } from "../src/model";
import { carryCappedEnd } from "../src/routing/trim-capped-end";
import { PUMPED_SEGMENT_KEY } from "../src/connections/regimes";
import { PackSet, contribute, definePack, withPackSet } from "../src/packs";

const FT = 304.8;
const IN = 25.4;
const NOW = () => "2026-12-11T14:00:00.000Z";

const DUCT_20x12 = { shape: "rect" as const, width: 20 * IN, height: 12 * IN };
const PIPE_2_PVC = { shape: "pipe" as const, nominalMm: 2 * IN, material: "pvc" as const };
const PIPE_4_PVC = { shape: "pipe" as const, nominalMm: 4 * IN, material: "pvc" as const };
const PIPE_1_CU = { shape: "pipe" as const, nominalMm: 1 * IN, material: "copper" as const };

const SA_SYS = { id: "sys-sa", kind: "supply_air" as const, name: "Supply Air 1" };
const CW_SYS = { id: "sys-cw", kind: "domestic_cold_water" as const, name: "Domestic Cold Water 1" };
const SAN_SYS = { id: "sys-san", kind: "sanitary" as const, name: "Sanitary 1" };

let seq = 0;

function baseModel(modelId = "wave3-m1"): ModelState {
  const empty: ModelState = {
    modelId,
    revision: 0 as ModelState["revision"],
    elements: {},
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
  return commit(empty, { type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 });
}

function commitDecision(model: ModelState, command: Command) {
  seq += 1;
  return withUpgradePolicy(
    () => true,
    () =>
      planCommit(
        model,
        [],
        {
          idempotencyKey: `wave3-m1-${seq}-key`,
          baseRevision: model.revision,
          actor: { id: "agent:test", name: "Test", kind: "agent" },
          command,
        },
        NOW,
      ),
  );
}

function commit(model: ModelState, command: Command): ModelState {
  const d = commitDecision(model, command);
  if (!d.ok) throw new Error(`Expected ${command.type} to commit: ${d.error.message}`);
  return d.model;
}

function seg(model: ModelState, id: string): RunSegment {
  const el = model.elements[id];
  if (el?.kind !== "run_segment") throw new Error(`Expected run_segment ${id}, got ${el?.kind ?? "missing"}`);
  return el;
}

function ahuType(): PartTypeDefinition {
  return {
    familyName: "Air Handler",
    typeName: "AHU-1",
    category: "mechanical_equipment",
    typeParams: [],
    typeValues: {},
    instanceParams: [],
    connectors: [
      {
        id: "supply",
        label: "Supply",
        domain: "duct",
        systemKind: "supply_air",
        position: [0, 0, 3000],
        direction: [1, 0, 0],
        shape: "rect",
        width: 20 * IN,
        height: 12 * IN,
        flowDirection: "out",
      },
    ],
    geometry: [{ kind: "box", center: [-300, 0, 3000], size: [600, 800, 600] }],
    symbol: [{ kind: "rect", center: [-300, 0], size: [600, 800] }],
    tagFields: ["mark"],
    source: { kind: "builtin", libraryVersion: "test" },
  };
}

function diffuserType(flowCfm = 450): PartTypeDefinition {
  return {
    familyName: "Supply Diffuser",
    typeName: "20x12",
    category: "air_terminal",
    typeParams: [],
    typeValues: {},
    instanceParams: [],
    connectors: [
      {
        id: "inlet",
        label: "Inlet",
        domain: "duct",
        systemKind: "supply_air",
        position: [0, 0, 3000],
        direction: [-1, 0, 0],
        shape: "rect",
        width: 20 * IN,
        height: 12 * IN,
        flow: flowCfm,
        flowDirection: "in",
      },
    ],
    geometry: [{ kind: "box", center: [150, 0, 3000], size: [300, 600, 400] }],
    symbol: [{ kind: "rect", center: [150, 0], size: [300, 600] }],
    tagFields: ["mark"],
    source: { kind: "builtin", libraryVersion: "test" },
  };
}

function damperType(opts: {
  readonly flowIn?: "in" | "out" | "bidirectional";
  readonly flowOut?: "in" | "out" | "bidirectional";
  readonly withActuatorPower?: boolean;
  readonly roleOut?: "source" | "load" | "passthrough";
} = {}): PartTypeDefinition {
  const connectors: PartTypeDefinition["connectors"][number][] = [
    {
      id: "in",
      label: "Inlet",
      domain: "duct",
      systemKind: "supply_air",
      position: [-100, 0, 0],
      direction: [-1, 0, 0],
      shape: "rect",
      width: 20 * IN,
      height: 12 * IN,
      ...(opts.flowIn ? { flowDirection: opts.flowIn } : {}),
    },
    {
      id: "out",
      label: "Outlet",
      domain: "duct",
      systemKind: "supply_air",
      position: [100, 0, 0],
      direction: [1, 0, 0],
      shape: "rect",
      width: 20 * IN,
      height: 12 * IN,
      ...(opts.flowOut ? { flowDirection: opts.flowOut } : {}),
      ...(opts.roleOut ? { role: opts.roleOut } : {}),
    },
  ];
  if (opts.withActuatorPower) {
    connectors.push({
      id: "power",
      label: "Actuator Power",
      domain: "electrical",
      systemKind: "power",
      position: [0, 300, 0],
      direction: [0, 1, 0],
      shape: "none",
      flow: 15,
      flowDirection: "in",
    });
  }
  return {
    familyName: "Inline Damper",
    typeName: "20x12",
    category: "duct_accessory",
    typeParams: [],
    typeValues: {},
    instanceParams: [],
    connectors,
    geometry: [{ kind: "box", center: [0, 0, 0], size: [200, 20 * IN, 12 * IN] }],
    symbol: [{ kind: "rect", center: [0, 0], size: [200, 20 * IN] }],
    tagFields: ["mark"],
    source: { kind: "builtin", libraryVersion: "test" },
  };
}

function buildDuctWithDamper(damperDef: PartTypeDefinition, unit = ahuType()): ModelState {
  let m = baseModel("wave3-871");
  m = commit(m, { type: "place_part", partId: "ahu-1", typeId: "pt-ahu", partType: unit, levelId: "lvl-1", position: { x: 0, y: 0 }, mark: "AHU-1" });
  m = commit(m, { type: "place_part", partId: "diff-1", typeId: "pt-diff", partType: diffuserType(450), levelId: "lvl-1", position: { x: 12 * FT, y: 0 }, mark: "SD-1" });
  m = commit(m, {
    type: "route_run",
    idPrefix: "sa",
    levelId: "lvl-1",
    domain: "duct",
    size: DUCT_20x12,
    elevationMm: 3000,
    system: SA_SYS,
    from: { kind: "part", partId: "ahu-1", connectorId: "supply" },
    to: { kind: "part", partId: "diff-1", connectorId: "inlet" },
    points: [],
  });
  expect(seg(m, "sa-s1").flow).toBe(450);

  const plan = insertPartOnRun(m, {
    runId: asElementId("sa-s1"),
    atMm: 6 * FT,
    partDefinitionId: "pt-damper",
    partType: damperDef,
    idPrefix: "dmp",
    mark: "FD-1",
  });
  if ("refused" in plan) throw new Error(`insertPartOnRun refused: ${plan.refused}`);
  for (const cmd of plan) m = commit(m, cmd);
  return m;
}

it("reads only available types along the route from a scheduled source through a damper to a terminal", () => {
  const unit = ahuType();
  const m = buildDuctWithDamper(damperType({ flowIn: "in", flowOut: "out" }), {
    ...unit, connectors: unit.connectors.map(c => ({ ...c, flow: 450 })),
  });
  const source = partTypeSnapshots(m, "ahu-1");
  const terminal = partTypeSnapshots(m, "diff-1");
  const damper = partTypeSnapshots(m, "dmp-part");
  const read = (model: ModelState) => terminalFlowOf(model.elements, source.part, "supply");
  expect(read(m)).toMatchObject({ scheduledFlow: 450, scheduledFrom: "connector", connectedFlow: 450, state: "matches" });
  for (const snapshot of [source.deleted, source.missing]) {
    expect(isSource(snapshot.elements, source.part)).toBe(false);
    expect(connectorRoleOf(snapshot.elements, source.part, "supply")).toBe("load");
    expect(read(snapshot)).toMatchObject({ scheduledFlow: null, scheduledFrom: "not_set", state: "unknown" });
    expect(terminalFlowOf(snapshot.elements, source.part, "supply", 500)).toMatchObject({ scheduledFlow: 500, scheduledFrom: "given" });
  }
  for (const { elements } of [terminal.deleted, terminal.missing]) {
    expect(declaredConnectorDemand(elements, terminal.part, "inlet")).toBeNull();
    expect(connectorLoadOf(elements, terminal.part, "inlet")).toEqual({ role: "load", value: 0, known: false });
    expect(runNodeConnected(elements, partNode(terminal.part.id, "inlet"))).toBe(false);
    expect(portInfo(elements, { elementId: terminal.part.id, port: "inlet" })).toBeNull();
    expect(integrityPortsOf(elements, terminal.part)).toEqual([]);
    expect(read({ ...m, elements })).toMatchObject({ connectedFlow: 0, unknownTerminals: 1, state: "unknown" });
  }
  for (const snapshot of [damper.deleted, damper.missing]) {
    expect(runNeighbours(snapshot.elements, partNode(damper.part.id, "in"))).toEqual(["sa-s1"]);
    // The join remains, but the missing damper definition cannot carry flow through to the diffuser.
    expect(read(snapshot)).toMatchObject({ state: "unknown", unknownTerminals: 1,
      terminals: [{ partId: damper.part.id, connector: "in", flow: null }] });
  }
  expect(runNodeConnected(terminal.restored.elements, partNode(terminal.part.id, "inlet"))).toBe(true);
  expect(integrityPortsOf(terminal.restored.elements, terminal.part)).toHaveLength(1);
  for (const snapshot of [source.restored, terminal.restored, damper.restored]) expect(read(snapshot)).toEqual(read(m));
});

it("refuses routing, load-point, resize, capped-end, and inline-part edits when a part type is soft-deleted", () => {
  const m = buildDuctWithDamper(damperType({ flowIn: "in", flowOut: "out" }));
  const source = partTypeSnapshots(m, "ahu-1");
  const terminal = partTypeSnapshots(m, "diff-1");
  const damper = partTypeSnapshots(m, "dmp-part");

  // insertPartOnRun refuses even when a replacement partType is passed alongside a deleted stored id.
  expect(
    insertPartOnRun(damper.deleted, {
      runId: asElementId("sa-s1"),
      atMm: 6 * FT,
      partDefinitionId: damper.part.typeId,
      partType: damperType({ flowIn: "in", flowOut: "out" }),
      idPrefix: "ins-del",
    }),
  ).toEqual({ refused: expect.stringMatching(/was deleted.*Restore/i) });

  // route_run from a part whose type is soft-deleted refuses with element_not_found + next step.
  const routeRes = executeCommand(source.deleted, {
    type: "route_run",
    idPrefix: "r-del",
    levelId: "lvl-1",
    domain: "duct",
    size: DUCT_20x12,
    elevationMm: 9 * FT,
    system: { id: "sys-sa", name: "SA", kind: "supply_air" },
    from: { kind: "part", partId: "ahu-1", connectorId: "supply" },
    points: [{ x: 6 * FT, y: 0 }],
  });
  expect(routeRes.ok).toBe(false);
  if (!routeRes.ok) {
    expect(routeRes.error.code).toBe("element_not_found");
    expect(routeRes.error.message).toMatch(/was deleted.*Restore/i);
  }

  // route_flex to a part whose type is soft-deleted refuses with element_not_found + next step.
  const openRun = terminal.deleted.elements["dmp-cut-s1"] as RunSegment;
  const openLinks = { ...openRun.links };
  delete openLinks.end;
  const flexModel: ModelState = {
    ...terminal.deleted,
    elements: { ...terminal.deleted.elements, [openRun.id]: { ...openRun, links: openLinks } },
  };
  const flexRes = executeCommand(flexModel, {
    type: "route_flex",
    segmentId: "fx-del",
    from: { elementId: "dmp-cut-s1", port: "end" },
    to: { partId: "diff-1", connectorId: "inlet" },
  });
  expect(flexRes.ok).toBe(false);
  if (!flexRes.ok) {
    expect(flexRes.error.code).toBe("element_not_found");
    expect(flexRes.error.message).toMatch(/was deleted.*Restore/i);
  }

  // attach_run_face on a part whose type is soft-deleted refuses before reading deleted connectors.
  const faceRes = executeCommand(terminal.deleted, {
    type: "attach_run_face",
    fittingId: "rf-del",
    segmentId: "sa-s1",
    partId: "diff-1",
    connectorId: "inlet",
    s: 3 * FT,
    face: "right",
  });
  expect(faceRes.ok).toBe(false);
  if (!faceRes.ok) {
    expect(faceRes.error.code).toBe("element_not_found");
    expect(faceRes.error.message).toMatch(/was deleted.*Restore/i);
  }

  // resize_stretch connected to a part whose type is soft-deleted refuses cleanly.
  const stretchRes = executeCommand(terminal.deleted, {
    type: "resize_stretch",
    idPrefix: "rs-del",
    segmentIds: ["dmp-cut-s1"],
    size: { shape: "rect", width: 24 * IN, height: 12 * IN },
  });
  expect(stretchRes.ok).toBe(false);
  if (!stretchRes.ok) {
    expect(stretchRes.error.code).toBe("element_not_found");
    expect(stretchRes.error.message).toMatch(/was deleted.*Restore/i);
  }

  // carryCappedEnd refuses when the inline part's type is soft-deleted.
  const segEl = damper.deleted.elements["sa-s1"] as RunSegment;
  expect(() =>
    carryCappedEnd(
      new TrackedReader(damper.deleted),
      { ...damper.deleted.elements },
      new Set(),
      segEl,
      "end",
      "missing-cap",
      { x: 0, y: 0, z: 0 },
    ),
  ).toThrow(/was deleted.*Restore/i);

  // load-point commands: anchor rejects soft-deleted connector and attach rejects soft-deleted type.
  const anchorRes = executeCommand(terminal.deleted, {
    type: "create_load",
    loads: [{ id: "lp-del", anchor: { kind: "part", partId: "diff-1", connector: "inlet" } }],
  });
  expect(anchorRes.ok).toBe(false);
  if (!anchorRes.ok) expect(anchorRes.error.code).toBe("invalid_value");

  const withLp = commit(m, { type: "create_load", loads: [{ id: "lp-1" }] });
  const lpDel = partTypeSnapshots(withLp, "diff-1").deleted;
  const attachRes = executeCommand(lpDel, { type: "attach_part_to_load_point", loadPointId: "lp-1", partId: "diff-1" });
  expect(attachRes.ok).toBe(false);
  if (!attachRes.ok) {
    expect(attachRes.error.code).toBe("element_not_found");
    expect(attachRes.error.message).toMatch(/was deleted.*Restore/i);
  }

  // partDisciplines matches missing-type behavior for soft-deleted types.
  expect(partDisciplines(terminal.deleted.elements, terminal.part)).toEqual(partDisciplines(terminal.missing.elements, terminal.part));
});

describe("#871 generalized inline accessory flow pass-through", () => {
  it("passes flow upstream through a directional duct_accessory damper (in/out)", () => {
    const m = buildDuctWithDamper(damperType({ flowIn: "in", flowOut: "out" }));
    expect(seg(m, "sa-s1").flow).toBe(450);
    expect(seg(m, "dmp-cut-s1").flow).toBe(450);
    const damper = m.elements["dmp-part"] as PartInstance;
    expect(connectorRoleOf(m.elements, damper, "in")).toBe("passthrough");
    expect(connectorRoleOf(m.elements, damper, "out")).toBe("passthrough");
  });

  it("passes flow upstream through bidirectional and unannotated duct_accessory dampers", () => {
    const bidir = buildDuctWithDamper(damperType({ flowIn: "bidirectional", flowOut: "bidirectional" }));
    expect(seg(bidir, "sa-s1").flow).toBe(450);
    expect(seg(bidir, "dmp-cut-s1").flow).toBe(450);

    const unannotated = buildDuctWithDamper(damperType({}));
    expect(seg(unannotated, "sa-s1").flow).toBe(450);
    expect(seg(unannotated, "dmp-cut-s1").flow).toBe(450);
  });

  it("keeps actuator power port isolated as a load on a motorized duct_accessory", () => {
    const m = buildDuctWithDamper(damperType({ flowIn: "in", flowOut: "out", withActuatorPower: true }));
    const damper = m.elements["dmp-part"] as PartInstance;
    expect(seg(m, "sa-s1").flow).toBe(450);
    expect(seg(m, "dmp-cut-s1").flow).toBe(450);
    expect(connectorRoleOf(m.elements, damper, "power")).toBe("load");
    expect(runNeighbours(m.elements, partNode("dmp-part", "in"))).not.toContain(partNode("dmp-part", "power"));
  });

  it("passes flow through unannotated pipe_accessory parts without joining different systems", () => {
    let m = baseModel("wave3-871-pipe");
    const srcType: PartTypeDefinition = {
      familyName: "Supply Header",
      typeName: "1 in",
      category: "mechanical_equipment",
      typeParams: [],
      typeValues: {},
      instanceParams: [],
      connectors: [
        { id: "out", label: "Outlet", domain: "pipe", systemKind: "domestic_cold_water", position: [0, 0, 1000], direction: [1, 0, 0], shape: "round", diameter: 1 * IN, flowDirection: "out" },
      ],
      geometry: [{ kind: "box", center: [-100, 0, 1000], size: [200, 200, 200] }],
      symbol: [{ kind: "rect", center: [-100, 0], size: [200, 200] }],
      tagFields: [],
      source: { kind: "builtin", libraryVersion: "test" },
    };
    const loadType: PartTypeDefinition = {
      familyName: "Water Terminal",
      typeName: "1 in",
      category: "plumbing_fixture",
      typeParams: [],
      typeValues: {},
      instanceParams: [],
      connectors: [
        { id: "in", label: "Inlet", domain: "pipe", systemKind: "domestic_cold_water", position: [0, 0, 1000], direction: [-1, 0, 0], shape: "round", diameter: 1 * IN, flow: 12, flowDirection: "in" },
      ],
      geometry: [{ kind: "box", center: [100, 0, 1000], size: [200, 200, 200] }],
      symbol: [{ kind: "rect", center: [100, 0], size: [200, 200] }],
      tagFields: [],
      source: { kind: "builtin", libraryVersion: "test" },
    };
    const valveType: PartTypeDefinition = {
      familyName: "Inline Valve",
      typeName: "1 in",
      category: "pipe_accessory",
      typeParams: [],
      typeValues: {},
      instanceParams: [],
      connectors: [
        { id: "a", label: "Port A", domain: "pipe", systemKind: "domestic_cold_water", position: [-75, 0, 0], direction: [-1, 0, 0], shape: "round", diameter: 1 * IN, flowDirection: "bidirectional" },
        { id: "b", label: "Port B", domain: "pipe", systemKind: "domestic_cold_water", position: [75, 0, 0], direction: [1, 0, 0], shape: "round", diameter: 1 * IN, flowDirection: "bidirectional" },
      ],
      geometry: [{ kind: "box", center: [0, 0, 0], size: [150, 80, 80] }],
      symbol: [{ kind: "rect", center: [0, 0], size: [150, 80] }],
      tagFields: [],
      source: { kind: "builtin", libraryVersion: "test" },
    };

    m = commit(m, { type: "place_part", partId: "hdr-1", typeId: "pt-hdr", partType: srcType, levelId: "lvl-1", position: { x: 0, y: 0 }, mark: "H-1" });
    m = commit(m, { type: "place_part", partId: "fix-1", typeId: "pt-fix", partType: loadType, levelId: "lvl-1", position: { x: 10 * FT, y: 0 }, mark: "F-1" });
    m = commit(m, {
      type: "route_run",
      idPrefix: "cw",
      levelId: "lvl-1",
      domain: "pipe",
      size: PIPE_1_CU,
      elevationMm: 1000,
      system: CW_SYS,
      from: { kind: "part", partId: "hdr-1", connectorId: "out" },
      to: { kind: "part", partId: "fix-1", connectorId: "in" },
      points: [],
    });
    const plan = insertPartOnRun(m, { runId: asElementId("cw-s1"), atMm: 5 * FT, partDefinitionId: "pt-vlv", partType: valveType, idPrefix: "vlv" });
    if ("refused" in plan) throw new Error(plan.refused);
    for (const cmd of plan) m = commit(m, cmd);
    expect(seg(m, "cw-s1").flow).toBe(12);
    expect(seg(m, "vlv-cut-s1").flow).toBe(12);
  });

  it("does not falsely merge transforming mechanical_equipment, but honors explicit role: 'passthrough' even when bidirectional", () => {
    let m = baseModel("wave3-871-equip");
    const vavType: PartTypeDefinition = {
      familyName: "Terminal Unit",
      typeName: "VAV-1",
      category: "mechanical_equipment",
      typeParams: [],
      typeValues: {},
      instanceParams: [],
      connectors: [
        { id: "inlet", label: "Primary In", domain: "duct", systemKind: "supply_air", position: [-200, 0, 0], direction: [-1, 0, 0], shape: "rect", width: 20 * IN, height: 12 * IN, flowDirection: "in" },
        { id: "outlet", label: "Discharge", domain: "duct", systemKind: "supply_air", position: [200, 0, 0], direction: [1, 0, 0], shape: "rect", width: 20 * IN, height: 12 * IN, flowDirection: "out" },
      ],
      geometry: [{ kind: "box", center: [0, 0, 0], size: [400, 600, 400] }],
      symbol: [{ kind: "rect", center: [0, 0], size: [400, 600] }],
      tagFields: [],
      source: { kind: "builtin", libraryVersion: "test" },
    };
    const explicitPassType: PartTypeDefinition = {
      ...vavType,
      familyName: "Acoustic Silencer",
      typeName: "SIL-1",
      connectors: [
        { id: "a", label: "Side A", domain: "duct", systemKind: "supply_air", position: [-200, 0, 0], direction: [-1, 0, 0], shape: "rect", width: 20 * IN, height: 12 * IN, flowDirection: "bidirectional", role: "passthrough" },
        { id: "b", label: "Side B", domain: "duct", systemKind: "supply_air", position: [200, 0, 0], direction: [1, 0, 0], shape: "rect", width: 20 * IN, height: 12 * IN, flowDirection: "bidirectional", role: "passthrough" },
      ],
    };

    m = commit(m, { type: "place_part", partId: "vav-1", typeId: "pt-vav", partType: vavType, levelId: "lvl-1", position: { x: 0, y: 0 }, mark: "VAV-1" });
    m = commit(m, { type: "place_part", partId: "sil-1", typeId: "pt-sil", partType: explicitPassType, levelId: "lvl-1", position: { x: 2000, y: 0 }, mark: "SIL-1" });

    expect(runNeighbours(m.elements, partNode("vav-1", "inlet"))).not.toContain(partNode("vav-1", "outlet"));
    expect(connectorRoleOf(m.elements, m.elements["vav-1"] as PartInstance, "inlet")).toBe("load");
    expect(connectorRoleOf(m.elements, m.elements["vav-1"] as PartInstance, "outlet")).toBe("source");

    expect(runNeighbours(m.elements, partNode("sil-1", "a"))).toContain(partNode("sil-1", "b"));
    expect(connectorRoleOf(m.elements, m.elements["sil-1"] as PartInstance, "a")).toBe("passthrough");
    expect(connectorRoleOf(m.elements, m.elements["sil-1"] as PartInstance, "b")).toBe("passthrough");

    // Explicit role: "load" on an accessory connector must never implicitly pass through.
    const blocked = buildDuctWithDamper(damperType({ flowIn: "in", flowOut: "out", roleOut: "load" }));
    expect(runNeighbours(blocked.elements, partNode("dmp-part", "in"))).not.toContain(partNode("dmp-part", "out"));
  });
});

describe("#872 part_type edits immediately re-derive connected runs", () => {
  it("recomputes connected run flows in the same commit when save_part_types changes connector design flow", () => {
    let m = baseModel("wave3-872-save");
    const ptDiff = diffuserType(300);
    m = commit(m, { type: "place_part", partId: "ahu-1", typeId: "pt-ahu", partType: ahuType(), levelId: "lvl-1", position: { x: 0, y: 0 }, mark: "AHU-1" });
    m = commit(m, { type: "place_part", partId: "diff-1", typeId: "pt-diff", partType: ptDiff, levelId: "lvl-1", position: { x: 10 * FT, y: 0 }, mark: "SD-1" });
    m = commit(m, { type: "place_part", partId: "ahu-2", typeId: "pt-ahu", levelId: "lvl-1", position: { x: 0, y: 10 * FT }, mark: "AHU-2" });
    m = commit(m, { type: "place_part", partId: "diff-2", typeId: "pt-diff", levelId: "lvl-1", position: { x: 10 * FT, y: 10 * FT }, mark: "SD-2" });

    m = commit(m, {
      type: "route_run",
      idPrefix: "sa1",
      levelId: "lvl-1",
      domain: "duct",
      size: DUCT_20x12,
      elevationMm: 3000,
      system: SA_SYS,
      from: { kind: "part", partId: "ahu-1", connectorId: "supply" },
      to: { kind: "part", partId: "diff-1", connectorId: "inlet" },
      points: [],
    });
    m = commit(m, {
      type: "route_run",
      idPrefix: "sa2",
      levelId: "lvl-1",
      domain: "duct",
      size: DUCT_20x12,
      elevationMm: 3000,
      system: { id: "sys-sa-2", kind: "supply_air", name: "Supply Air 2" },
      from: { kind: "part", partId: "ahu-2", connectorId: "supply" },
      to: { kind: "part", partId: "diff-2", connectorId: "inlet" },
      points: [],
    });
    expect(seg(m, "sa1-s1").flow).toBe(300);
    expect(seg(m, "sa2-s1").flow).toBe(300);
    expect(isFullyDerived(m)).toBe(true);

    const updatedDef = diffuserType(550);
    const decision = commitDecision(m, {
      type: "save_part_types",
      label: "Update diffuser flow to 550",
      types: [{ typeId: "pt-diff", definition: updatedDef }],
    });
    expect(decision.ok).toBe(true);
    if (!decision.ok) return;

    const after = decision.model;
    expect(seg(after, "sa1-s1").flow).toBe(550);
    expect(seg(after, "sa2-s1").flow).toBe(550);
    const writtenIds = decision.changeset.elements.map((e) => e.id);
    expect(writtenIds).toContain("sa1-s1");
    expect(writtenIds).toContain("sa2-s1");
    expect(isFullyDerived(after)).toBe(true);
  });

  it("recomputes connected run flows in the same commit when set_parameters(scope: 'type') updates typeValues", () => {
    let m = baseModel("wave3-872-type-param");
    const fixtureDef: PartTypeDefinition = {
      familyName: "Basin Fixture",
      typeName: "Standard",
      category: "plumbing_fixture",
      typeParams: [{ name: "fixture_units", label: "Fixture units", kind: "number", unit: "count", min: 0 }],
      typeValues: { fixture_units: 2 },
      instanceParams: [],
      connectors: [
        { id: "cw", label: "Cold water", domain: "pipe", systemKind: "domestic_cold_water", position: [0, 0, 1000], direction: [-1, 0, 0], shape: "round", diameter: 1 * IN, flowDirection: "in" },
      ],
      geometry: [{ kind: "box", center: [100, 0, 1000], size: [200, 200, 200] }],
      symbol: [{ kind: "rect", center: [100, 0], size: [200, 200] }],
      tagFields: [],
      source: { kind: "builtin", libraryVersion: "test" },
    };

    m = commit(m, { type: "place_part", partId: "fix-1", typeId: "pt-fix", partType: fixtureDef, levelId: "lvl-1", position: { x: 8 * FT, y: 0 }, mark: "F-1" });
    m = commit(m, {
      type: "route_run",
      idPrefix: "cw",
      levelId: "lvl-1",
      domain: "pipe",
      size: PIPE_1_CU,
      elevationMm: 1000,
      system: CW_SYS,
      to: { kind: "part", partId: "fix-1", connectorId: "cw" },
      points: [{ x: 0, y: 0 }],
    });
    expect(seg(m, "cw-s1").flow).toBe(2);

    const decision = commitDecision(m, {
      type: "set_parameters",
      id: "pt-fix",
      scope: "type",
      values: { fixture_units: 6 },
    });
    expect(decision.ok).toBe(true);
    if (!decision.ok) return;

    expect(seg(decision.model, "cw-s1").flow).toBe(6);
    expect(decision.changeset.elements.map((e) => e.id)).toContain("cw-s1");
    expect(isFullyDerived(decision.model)).toBe(true);
  });
});

// ------------------------------------------------------------------ #839 fixtures

/** Synthetic gravity check mirroring slope + turn validation on gravity systems. */
const TEST_GRAVITY_CHECK: PipeRunCheckDef = {
  id: "testgrav.gravity_check",
  segment(elements, s) {
    const sys = elements[s.systemId];
    if (sys?.kind !== "mep_system" || !isGravity(sys.systemKind)) return [];
    const plan = Math.hypot(s.end.x - s.start.x, s.end.y - s.start.y);
    if (plan < 1) return [];
    if (slopeInPerFt(s) < 0.125 - 1e-3) {
      return [{ code: "invalid_value", message: `Gravity segment ${s.id} is level and needs slope`, elementIds: [s.id] }];
    }
    return [];
  },
  fitting(elements, f) {
    const sys = elements[f.systemId];
    if (sys?.kind !== "mep_system" || !isGravity(sys.systemKind)) return [];
    if (f.fittingType === "elbow") {
      // Flag any elbow meeting a level horizontal segment (mimics drainage flow-direction refusal).
      for (const p of f.ports) {
        const s = p.link ? elements[p.link.elementId] : undefined;
        if (s?.kind === "run_segment" && Math.hypot(s.end.x - s.start.x, s.end.y - s.start.y) >= 1 && slopeInPerFt(s) < 0.05) {
          return [{ code: "profile_incompatible", message: `Gravity elbow ${f.id} meets a level segment`, elementIds: [f.id] }];
        }
      }
    }
    return [];
  },
};

const TEST_GRAVITY_PACK = definePack(
  { id: "testgrav", name: "Test gravity check", version: "1.0.0", kernel: "^1.5.0" },
  [contribute(PIPE_RUN_CHECK_POINT, [TEST_GRAVITY_CHECK])],
);
const TEST_GRAVITY_SET = PackSet.create([TEST_GRAVITY_PACK]);

function sumpPumpType(opts: {
  readonly id?: string;
  readonly dir?: readonly [number, number, number];
  readonly withPumpParam?: boolean;
  readonly withRoleParam?: boolean;
  readonly connectorRole?: "source" | "load" | "passthrough";
  readonly withGravityInlet?: boolean;
} = {}): PartTypeDefinition {
  const dir = opts.dir ?? [0, 0, 1];
  const connectors: PartTypeDefinition["connectors"][number][] = [
    {
      id: opts.id ?? "discharge",
      label: "Pump discharge",
      domain: "pipe",
      systemKind: "sanitary",
      position: [0, 0, 500],
      direction: [dir[0], dir[1], dir[2]],
      shape: "round",
      diameter: 2 * IN,
      flowDirection: "out",
      ...(opts.connectorRole ? { role: opts.connectorRole } : {}),
    },
  ];
  if (opts.withGravityInlet) {
    connectors.push({
      id: "in",
      label: "Basin inlet",
      domain: "pipe",
      systemKind: "sanitary",
      position: [-300, 0, 200],
      direction: [-1, 0, 0],
      shape: "round",
      diameter: 4 * IN,
      flowDirection: "in",
    });
  }
  const typeParams: PartTypeDefinition["typeParams"][number][] = [];
  const typeValues: Record<string, number | string | boolean> = {};
  if (opts.withPumpParam) {
    typeParams.push({ name: "pump_rated_gpm", label: "Rated flow", kind: "number", unit: "gpm", min: 0 });
    typeValues.pump_rated_gpm = 45;
  }
  if (opts.withRoleParam) {
    typeParams.push({ name: "drainage_role", label: "Drainage role", kind: "choice", choices: ["sewage_pump", "backwater_valve"] });
    typeValues.drainage_role = "sewage_pump";
  }
  return {
    familyName: "Lift Basin",
    typeName: "Duplex 2 in",
    category: "pipe_accessory",
    typeParams,
    typeValues,
    instanceParams: [],
    connectors,
    geometry: [{ kind: "cylinder", center: [0, 0, 250], radius: 300, height: 500, axis: "z" }],
    symbol: [{ kind: "circle", center: [0, 0], radius: 300 }],
    tagFields: ["mark"],
    source: { kind: "builtin", libraryVersion: "test" },
  };
}

function modelWithOverheadGravityMain(modelId = "wave3-839"): ModelState {
  let m = baseModel(modelId);
  // Sloped 4" overhead sanitary main along y = 10 ft, from x = 0 to x = 30 ft, falling east at 1/8"/ft.
  m = commit(m, {
    type: "route_run",
    idPrefix: "main",
    levelId: "lvl-1",
    domain: "pipe",
    size: PIPE_4_PVC,
    elevationMm: 10 * FT,
    slopeInPerFt: 0.125,
    flow: "with_points",
    system: SAN_SYS,
    points: [
      { x: 0, y: 10 * FT },
      { x: 30 * FT, y: 10 * FT },
    ],
  });
  return m;
}

describe("#839 pumped / lifted discharge routing on gravity systems", () => {
  it("cannot lift a discharge into a routed main from an unavailable pump type", () => {
    withPackSet(TEST_GRAVITY_SET, () => {
      const m = commit(modelWithOverheadGravityMain(), {
        type: "place_part", partId: "pump", typeId: "pt-pump", partType: sumpPumpType({ withPumpParam: true }),
        levelId: "lvl-1", position: { x: 10 * FT, y: 2 * FT }, mark: "SP",
      });
      const { part, missing, deleted, restored } = partTypeSnapshots(m, "pump");
      const request = { from: [{ elementId: part.id, port: "discharge" }], into: "main-s1", idPrefix: "lift" };
      const plan = (model: ModelState) => withUpgradePolicy(() => true, () => planConnectInto(model, request));
      for (const snapshot of [m, restored]) {
        expect(isPumpedDischargeConnector(snapshot.elements, part, "discharge")).toBe(true);
        expect(partOpenConnectors(snapshot.elements, part)).toHaveLength(1);
        expect(plan(snapshot).sources).toMatchObject([{ slope: null }]);
      }
      const removed = deleted.elements[part.typeId];
      if (removed?.kind !== "part_type") throw new Error("Missing pump type record");
      expect(partConnector(part, removed, "discharge")).toBeNull();
      for (const snapshot of [deleted, missing]) {
        expect(isPumpedDischargeConnector(snapshot.elements, part, "discharge")).toBe(false);
        expect(partOpenConnectors(snapshot.elements, part)).toEqual([]);
        expect(plan(snapshot)).toMatchObject({ sources: [{ refused: expect.stringMatching(/no part type/) }], commands: [] });
      }
    });
  });

  it("explicit pumped: true rises to an overhead gravity main, stamps flow.pumped, and skips gravity checks while gravity rules stay active on the main", () => {
    withPackSet(TEST_GRAVITY_SET, () => {
      let m = modelWithOverheadGravityMain("wave3-839-explicit");
      const mainSeg = seg(m, "main-s1");
      const midZ = (mainSeg.start.z + mainSeg.end.z) / 2;

      // Route a pumped discharge rising from z = 500 up to overhead main height and joining the main.
      m = commit(m, {
        type: "route_run",
        idPrefix: "fm",
        levelId: "lvl-1",
        domain: "pipe",
        size: PIPE_2_PVC,
        elevationMm: 500,
        system: SAN_SYS,
        pumped: true,
        to: { kind: "run_branch", segmentId: "main-s1" },
        points: [
          { x: 15 * FT, y: 2 * FT, elevationMm: midZ },
          { x: 15 * FT, y: 10 * FT },
        ],
      });

      const s1 = seg(m, "fm-s1");
      const s2 = seg(m, "fm-s2");
      expect(s1.values?.[PUMPED_SEGMENT_KEY]).toBe(true);
      expect(s2.values?.[PUMPED_SEGMENT_KEY]).toBe(true);
      expect(isPumpedSegment(s1)).toBe(true);
      expect(isPumpedSegment(s2)).toBe(true);
      // Level horizontal pumped segment stays level (not pitched downhill) and rises from 500 to midZ.
      expect(s1.end.z).toBeCloseTo(midZ, 1);
      expect(slopeInPerFt(s2)).toBeLessThan(0.01);
      // Overhead gravity main stays non-pumped and sloped.
      expect(isPumpedSegment(seg(m, "main-s1"))).toBe(false);
      expect(validateModel(m)).toEqual([]);

      // Normal gravity check still catches a non-pumped level segment on the same gravity system.
      const flatMain: BimElement = {
        ...seg(m, "main-s1"),
        end: { ...seg(m, "main-s1").end, z: seg(m, "main-s1").start.z },
      };
      const broken: ModelState = { ...m, elements: { ...m.elements, "main-s1": flatMain } };
      const issues = validateModel(broken);
      expect(issues.some((i) => i.elementIds.includes(asElementId("main-s1")) && /needs slope/.test(i.message))).toBe(true);
    });
  });

  it("auto-detects pumped discharge connectors (pump params, role param, upward out, explicit source role) while keeping gravity inlets and heat pumps non-pumped", () => {
    withPackSet(TEST_GRAVITY_SET, () => {
      let m = modelWithOverheadGravityMain("wave3-839-autodetect");
      const mainSeg = seg(m, "main-s1");
      const midZ = (mainSeg.start.z + mainSeg.end.z) / 2;

      // 1. Sump pump with pump_rated_gpm + upward discharge + gravity inlet
      m = commit(m, {
        type: "place_part",
        partId: "pump-1",
        typeId: "pt-pump-1",
        partType: sumpPumpType({ withPumpParam: true, withGravityInlet: true }),
        levelId: "lvl-1",
        position: { x: 15 * FT, y: 2 * FT },
        mark: "SP-1",
      });
      expect(isPumpedDischargeConnector(m.elements, m.elements["pump-1"] as PartInstance, "discharge")).toBe(true);
      expect(isPumpedDischargeConnector(m.elements, m.elements["pump-1"] as PartInstance, "in")).toBe(false);

      // Route WITHOUT passing `pumped` — auto-detected from pump-1.discharge!
      m = commit(m, {
        type: "route_run",
        idPrefix: "auto",
        levelId: "lvl-1",
        domain: "pipe",
        size: PIPE_2_PVC,
        elevationMm: midZ,
        system: SAN_SYS,
        from: { kind: "part", partId: "pump-1", connectorId: "discharge" },
        to: { kind: "run_branch", segmentId: "main-s1" },
        points: [{ x: 15 * FT, y: 10 * FT }],
      });
      expect(isPumpedSegment(seg(m, "auto-s1"))).toBe(true);
      expect(isPumpedSegment(seg(m, "auto-s2"))).toBe(true);
      expect(validateModel(m)).toEqual([]);

      // 2. Sideways pump with drainage_role: "sewage_pump"
      m = commit(m, {
        type: "place_part",
        partId: "pump-2",
        typeId: "pt-pump-2",
        partType: sumpPumpType({ dir: [0, 1, 0], withRoleParam: true }),
        levelId: "lvl-1",
        position: { x: 8 * FT, y: 2 * FT },
        mark: "EP-1",
      });
      expect(isPumpedDischargeConnector(m.elements, m.elements["pump-2"] as PartInstance, "discharge")).toBe(true);

      // 3. Explicit connector role: "source" on a gravity pipe
      m = commit(m, {
        type: "place_part",
        partId: "pump-3",
        typeId: "pt-pump-3",
        partType: sumpPumpType({ dir: [0, 1, 0], connectorRole: "source" }),
        levelId: "lvl-1",
        position: { x: 22 * FT, y: 2 * FT },
        mark: "LP-1",
      });
      expect(isPumpedDischargeConnector(m.elements, m.elements["pump-3"] as PartInstance, "discharge")).toBe(true);

      // 4. Gravity inlet on pump-1 stays gravity (not pumped): route downhill into pump-1.in!
      m = commit(m, {
        type: "route_run",
        idPrefix: "grav-in",
        levelId: "lvl-1",
        domain: "pipe",
        size: PIPE_4_PVC,
        elevationMm: 200,
        slopeInPerFt: 0.125,
        flow: "with_points",
        system: SAN_SYS,
        to: { kind: "part", partId: "pump-1", connectorId: "in" },
        points: [{ x: 5 * FT, y: 2 * FT }],
      });
      const gravIn = seg(m, "grav-in-s1");
      expect(isPumpedSegment(gravIn)).toBe(false);
      expect(slopeInPerFt(gravIn)).toBeCloseTo(0.125, 2);
      expect(validateModel(m)).toEqual([]);

      // 5. Heat pump condensate drain is NOT falsely detected as pumped!
      const hpDef: PartTypeDefinition = {
        familyName: "Water-Source Heat Pump",
        typeName: "WSHP-3T",
        category: "mechanical_equipment",
        typeParams: [],
        typeValues: {},
        instanceParams: [],
        connectors: [
          { id: "cond", label: "Condensate drain", domain: "pipe", systemKind: "condensate", position: [0, 0, 500], direction: [0, 0, -1], shape: "round", diameter: 1 * IN, flowDirection: "out" },
        ],
        geometry: [{ kind: "box", center: [0, 0, 750], size: [600, 600, 500] }],
        symbol: [{ kind: "rect", center: [0, 0], size: [600, 600] }],
        tagFields: [],
        source: { kind: "builtin", libraryVersion: "test" },
      };
      m = commit(m, { type: "place_part", partId: "hp-1", typeId: "pt-hp", partType: hpDef, levelId: "lvl-1", position: { x: 0, y: 0 }, mark: "HP-1" });
      expect(isPumpedDischargeConnector(m.elements, m.elements["hp-1"] as PartInstance, "cond")).toBe(false);

      // 6. Explicit pumped: false overrides auto-detection
      const forcedGravity = commitDecision(m, {
        type: "route_run",
        idPrefix: "not-pumped",
        levelId: "lvl-1",
        domain: "pipe",
        size: PIPE_2_PVC,
        elevationMm: 500,
        system: SAN_SYS,
        pumped: false,
        from: { kind: "part", partId: "pump-2", connectorId: "discharge" },
        points: [{ x: 8 * FT, y: 8 * FT }],
      });
      expect(forcedGravity.ok).toBe(true);
      if (forcedGravity.ok) {
        const s = seg(forcedGravity.model, "not-pumped-s1");
        expect(isPumpedSegment(s)).toBe(false);
        expect(slopeInPerFt(s)).toBeCloseTo(0.25, 2);
      }
    });
  });

  it("auto-inherits flow.pumped when continuing from a pumped run end and preserves it across offset_run", () => {
    withPackSet(TEST_GRAVITY_SET, () => {
      let m = baseModel("wave3-839-continue");
      m = commit(m, {
        type: "route_run",
        idPrefix: "p1",
        levelId: "lvl-1",
        domain: "pipe",
        size: PIPE_2_PVC,
        elevationMm: 3000,
        system: SAN_SYS,
        pumped: true,
        points: [
          { x: 0, y: 0 },
          { x: 10 * FT, y: 0 },
        ],
      });
      expect(isPumpedEndpoint(m.elements, { kind: "run_end", elementId: "p1-s1", port: "end" })).toBe(true);

      // Continue from p1-s1 end without specifying pumped — auto-inherits!
      m = commit(m, {
        type: "route_run",
        idPrefix: "p2",
        levelId: "lvl-1",
        domain: "pipe",
        size: PIPE_2_PVC,
        elevationMm: 3000,
        system: SAN_SYS,
        from: { kind: "run_end", elementId: "p1-s1", port: "end" },
        points: [{ x: 20 * FT, y: 0 }],
      });
      expect(isPumpedSegment(seg(m, "p2-s1"))).toBe(true);
      expect(validateModel(m)).toEqual([]);

      // offset_run preserves flow.pumped on newly created jog/tail segments
      m = commit(m, {
        type: "offset_run",
        segmentId: "p2-s1",
        atMm: 4 * FT,
        offset: { x: 0, y: 0, z: 2 * FT },
        style: "90",
        idPrefix: "jog",
      });
      const jogSegs = Object.values(m.elements).filter((e): e is RunSegment => e.kind === "run_segment" && e.id.startsWith("jog-"));
      expect(jogSegs.length).toBeGreaterThanOrEqual(2);
      for (const js of jogSegs) expect(isPumpedSegment(js)).toBe(true);
      expect(validateModel(m)).toEqual([]);
    });
  });

  it("connect_into lifts upward and sideways pump discharges into an overhead sloped gravity main with flow.pumped: true", () => {
    withPackSet(TEST_GRAVITY_SET, () => {
      let m = modelWithOverheadGravityMain("wave3-839-connect-into");

      // Upward-facing pump offset from overhead main
      m = commit(m, {
        type: "place_part",
        partId: "sp-up",
        typeId: "pt-sp-up",
        partType: sumpPumpType({ dir: [0, 0, 1], withPumpParam: true }),
        levelId: "lvl-1",
        position: { x: 10 * FT, y: 2 * FT },
        mark: "SP-UP",
      });
      // Sideways-facing pump facing overhead main
      m = commit(m, {
        type: "place_part",
        partId: "sp-side",
        typeId: "pt-sp-side",
        partType: sumpPumpType({ dir: [0, 1, 0], withRoleParam: true }),
        levelId: "lvl-1",
        position: { x: 20 * FT, y: 2 * FT },
        mark: "SP-SIDE",
      });

      const plan = withUpgradePolicy(
        () => true,
        () =>
          planConnectInto(m, {
            from: [
              { elementId: "sp-up", port: "discharge" },
              { elementId: "sp-side", port: "discharge" },
            ],
            into: "main-s1",
            idPrefix: "ci",
          }),
      );
      expect(plan.sources.filter(isConnectIntoRefusal)).toEqual([]);
      for (const ans of plan.sources) {
        if (!isConnectIntoRefusal(ans)) expect(ans.slope).toBeNull();
      }

      m = commit(m, {
        type: "connect_into",
        from: [
          { elementId: "sp-up", port: "discharge" },
          { elementId: "sp-side", port: "discharge" },
        ],
        into: "main-s1",
        idPrefix: "ci",
      });

      const liftedSegs = Object.values(m.elements).filter((e): e is RunSegment => e.kind === "run_segment" && e.id.startsWith("ci-"));
      expect(liftedSegs.length).toBeGreaterThanOrEqual(4);
      for (const ls of liftedSegs) {
        expect(ls.values?.[PUMPED_SEGMENT_KEY]).toBe(true);
      }
      expect(isPumpedSegment(seg(m, "main-s1"))).toBe(false);
      expect(validateModel(m)).toEqual([]);
    });
  });

  it("respects checkPumped: true opt-in on PIPE_RUN_CHECK_POINT", () => {
    const optInCheck: PipeRunCheckDef = {
      id: "testoptin.opt_in_pumped_check",
      checkPumped: true,
      segment(_elements, s) {
        return isPumpedSegment(s) ? [{ code: "invalid_value", message: `Checked pumped ${s.id}`, elementIds: [s.id] }] : [];
      },
    };
    const pack = definePack(
      { id: "testoptin", name: "Opt-in pumped check", version: "1.0.0", kernel: "^1.5.0" },
      [contribute(PIPE_RUN_CHECK_POINT, [optInCheck])],
    );
    withPackSet(PackSet.create([TEST_GRAVITY_PACK, pack]), () => {
      const m = baseModel("wave3-839-optin");
      const res = withUpgradePolicy(
        () => true,
        () =>
          executeCommand(m, {
            type: "route_run",
            idPrefix: "p",
            levelId: "lvl-1",
            domain: "pipe",
            size: PIPE_2_PVC,
            elevationMm: 3000,
            system: SAN_SYS,
            pumped: true,
            points: [
              { x: 0, y: 0 },
              { x: 10 * FT, y: 0 },
            ],
          }),
      );
      // executeCommand runs validateModel — optInCheck fires even though TEST_GRAVITY_CHECK is skipped!
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.error.message).toMatch(/Checked pumped p-s1/);
    });
  });
});
