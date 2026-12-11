/**
 * @jest-environment node
 *
 * Regression coverage for:
 * - #846: Per-connector role contract (`connectorRoleOf`, `connectorLoadOf`, `isSourceConnector`,
 *   equipment CW/inlet ports contributing load instead of being treated as system sources,
 *   explicit `role` override, VAV inlet/outlet, and `CONNECTOR_ROLE_FEATURE` write-gate).
 * - #844: Connector disposition contract (`connectorDispositions`, `openAsDesigned`,
 *   `openEndsOf`, `partOpenConnectors`, `runOpenEnds`, and `PARTS_CONNECTOR_DISPOSITIONS_FEATURE` write-gate).
 */
import {
  CONNECTOR_ROLE_FEATURE,
  DEFAULT_SETTINGS,
  PARTS_CONNECTOR_DISPOSITIONS_FEATURE,
  connectorLoadOf,
  connectorRoleOf,
  executeCommand,
  isSourceConnector,
  openEndsOf,
  partOpenConnectors,
  runOpenEnds,
  withUpgradePolicy,
  type Command,
  type ModelState,
  type PartInstance,
  type PartTypeDefinition,
} from "../src";

const IN = 25.4;

function emptyModel(): ModelState {
  const base: ModelState = {
    modelId: "test-wave2",
    revision: 0 as ModelState["revision"],
    elements: {},
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
  const r = executeCommand(base, { type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 });
  if (!r.ok) throw new Error(r.error.message);
  return r.model;
}

function run(model: ModelState, cmd: Command): ModelState {
  const r = withUpgradePolicy(() => true, () => executeCommand(model, cmd));
  if (!r.ok) throw new Error(`Expected ${cmd.type} to succeed: ${r.error.message}`);
  return r.model;
}

function makeEquipmentType(overrides: Partial<PartTypeDefinition> = {}): PartTypeDefinition {
  return {
    familyName: "Water-Source Heat Pump",
    typeName: "WSHP-5T",
    category: "mechanical_equipment",
    typeParams: [],
    typeValues: {},
    instanceParams: [],
    connectors: [
      {
        id: "supply",
        label: "Supply Air",
        domain: "duct",
        systemKind: "supply_air",
        position: [0, 0, 1000],
        direction: [0, 0, 1],
        shape: "rect",
        width: 20 * IN,
        height: 12 * IN,
        flowDirection: "out",
      },
      {
        id: "cw_in",
        label: "Cold Water Supply",
        domain: "pipe",
        systemKind: "domestic_cold_water",
        position: [-500, 0, 500],
        direction: [-1, 0, 0],
        shape: "round",
        diameter: 1 * IN,
        flowDirection: "in",
        flow: 18,
      },
      {
        id: "condensate",
        label: "Condensate Drain",
        domain: "pipe",
        systemKind: "condensate",
        position: [-500, 200, 100],
        direction: [-1, 0, 0],
        shape: "round",
        diameter: 0.75 * IN,
        flowDirection: "out",
      },
      {
        id: "relief",
        label: "Relief Vent",
        domain: "duct",
        systemKind: "exhaust_air",
        position: [500, 0, 1000],
        direction: [1, 0, 0],
        shape: "round",
        diameter: 8 * IN,
        openAsDesigned: true,
      },
    ],
    geometry: [{ kind: "box", center: [0, 0, 500], size: [1000, 800, 1000] }],
    symbol: [{ kind: "rect", center: [0, 0], size: [1000, 800] }],
    tagFields: ["mark"],
    source: { kind: "builtin", libraryVersion: "1" },
    ...overrides,
  };
}

describe("#846 per-connector role contract", () => {
  it("classifies mechanical equipment ports individually: supply=source, cw_in=load, condensate=load", () => {
    let m = emptyModel();
    m = run(m, {
      type: "place_part",
      partId: "wshp-1",
      typeId: "custom:wshp",
      partType: makeEquipmentType(),
      levelId: "lvl-1",
      position: { x: 5000, y: 0 },
      mark: "WSHP-1",
    });
    const part = m.elements["wshp-1"] as PartInstance;
    expect(connectorRoleOf(m.elements, part, "supply")).toBe("source");
    expect(isSourceConnector(m.elements, part, "supply")).toBe(true);
    expect(connectorRoleOf(m.elements, part, "cw_in")).toBe("load");
    expect(isSourceConnector(m.elements, part, "cw_in")).toBe(false);
    expect(connectorLoadOf(m.elements, part, "cw_in")).toEqual({ value: 18, known: true, role: "load" });
    expect(connectorRoleOf(m.elements, part, "condensate")).toBe("load");
    expect(connectorLoadOf(m.elements, part, "condensate")).toEqual({ value: 0, known: false, role: "load" });
  });

  it("propagates mechanical equipment CW inlet flow along the CW pipe run in deriveRuns", () => {
    let m = emptyModel();
    const cwSourceType: PartTypeDefinition = {
      familyName: "Domestic Water Booster",
      typeName: "Booster-1",
      category: "mechanical_equipment",
      typeParams: [],
      typeValues: {},
      instanceParams: [],
      connectors: [
        {
          id: "cw_out",
          label: "CW Discharge",
          domain: "pipe",
          systemKind: "domestic_cold_water",
          position: [0, 0, 500],
          direction: [1, 0, 0],
          shape: "round",
          diameter: 2 * IN,
          flowDirection: "out",
        },
      ],
      geometry: [{ kind: "box", center: [0, 0, 500], size: [600, 600, 1000] }],
      symbol: [{ kind: "rect", center: [0, 0], size: [600, 600] }],
      tagFields: ["mark"],
      source: { kind: "builtin", libraryVersion: "1" },
    };
    m = run(m, {
      type: "place_part",
      partId: "pump-1",
      typeId: "custom:cw-booster",
      partType: cwSourceType,
      levelId: "lvl-1",
      position: { x: 0, y: 0 },
      mark: "B-1",
    });
    m = run(m, {
      type: "place_part",
      partId: "wshp-1",
      typeId: "custom:wshp",
      partType: makeEquipmentType(),
      levelId: "lvl-1",
      position: { x: 5500, y: 0 },
      mark: "WSHP-1",
    });
    m = run(m, {
      type: "route_run",
      idPrefix: "cw",
      levelId: "lvl-1",
      domain: "pipe",
      size: { shape: "pipe", nominalMm: 25, material: "copper" },
      elevationMm: 500,
      system: { id: "sys-cw", kind: "domestic_cold_water", name: "CW-1" },
      from: { kind: "part", partId: "pump-1", connectorId: "cw_out" },
      to: { kind: "part", partId: "wshp-1", connectorId: "cw_in" },
      points: [
        { x: 0, y: 0 },
        { x: 5000, y: 0 },
      ],
    });
    const seg = m.elements["cw-s1"];
    expect(seg?.kind).toBe("run_segment");
    if (seg?.kind === "run_segment") {
      expect(seg.flow).toBe(18);
    }
  });

  it("honors explicit connector.role overrides and gates them on CONNECTOR_ROLE_FEATURE", () => {
    const m = emptyModel();
    const explicitType = makeEquipmentType({
      familyName: "Custom Booster",
      connectors: [
        {
          id: "inlet",
          label: "Inlet",
          domain: "pipe",
          systemKind: "domestic_cold_water",
          position: [-500, 0, 500],
          direction: [-1, 0, 0],
          shape: "round",
          diameter: 2 * IN,
          flowDirection: "in",
          role: "passthrough",
        },
        {
          id: "outlet",
          label: "Outlet",
          domain: "pipe",
          systemKind: "domestic_cold_water",
          position: [500, 0, 500],
          direction: [1, 0, 0],
          shape: "round",
          diameter: 2 * IN,
          flowDirection: "out",
          role: "passthrough",
        },
      ],
    });
    const placed = run(m, {
      type: "place_part",
      partId: "boost-1",
      typeId: "custom:boost",
      partType: explicitType,
      levelId: "lvl-1",
      position: { x: 0, y: 0 },
      mark: "B-1",
    });
    const part = placed.elements["boost-1"] as PartInstance;
    expect(connectorRoleOf(placed.elements, part, "inlet")).toBe("passthrough");
    expect(connectorRoleOf(placed.elements, part, "outlet")).toBe("passthrough");

    const refused = withUpgradePolicy(
      (feature) => feature !== CONNECTOR_ROLE_FEATURE,
      () =>
        executeCommand(m, {
          type: "place_part",
          partId: "boost-2",
          typeId: "custom:boost-2",
          partType: explicitType,
          levelId: "lvl-1",
          position: { x: 2000, y: 0 },
          mark: "B-2",
        }),
    );
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.error.message).toMatch(/connector roles/i);
  });
});

describe("#844 unified open-ends & connector dispositions", () => {
  it("reports open part connectors + run ends, respects openAsDesigned and connectorDispositions, and gates writes", () => {
    let m = emptyModel();
    m = run(m, {
      type: "place_part",
      partId: "wshp-1",
      typeId: "custom:wshp",
      partType: makeEquipmentType(),
      levelId: "lvl-1",
      position: { x: 0, y: 0 },
      mark: "WSHP-1",
    });
    m = run(m, {
      type: "route_run",
      idPrefix: "sa",
      levelId: "lvl-1",
      domain: "duct",
      size: { shape: "rect", width: 20 * IN, height: 12 * IN },
      elevationMm: 3000,
      system: { id: "sys-sa", kind: "supply_air", name: "SA-1" },
      points: [
        { x: 3000, y: 0 },
        { x: 6000, y: 0 },
      ],
    });

    // `relief` has `openAsDesigned: true`, so only supply, cw_in, condensate are unintentional open part connectors.
    const partOpen = partOpenConnectors(m.elements, m.elements["wshp-1"] as PartInstance);
    expect(partOpen.map((o) => o.port).sort()).toEqual(["condensate", "cw_in", "supply"]);

    const withIntentional = partOpenConnectors(m.elements, m.elements["wshp-1"] as PartInstance, { includeIntentional: true });
    expect(withIntentional.find((o) => o.port === "relief")?.disposition).toEqual({ status: "open_as_designed", source: "part_type" });

    const seg = m.elements["sa-s1"];
    expect(seg?.kind).toBe("run_segment");
    if (seg?.kind === "run_segment") {
      expect(runOpenEnds(m.elements, seg).map((e) => e.port)).toEqual(["start", "end"]);
    }

    expect(openEndsOf(m.elements).map((o) => `${o.kind}:${o.elementId}:${o.port}`)).toEqual([
      "run_end:sa-s1:end",
      "run_end:sa-s1:start",
      "part_connector:wshp-1:condensate",
      "part_connector:wshp-1:cw_in",
      "part_connector:wshp-1:supply",
    ]);

    // Mark condensate as intentionally open via set_parameters
    m = run(m, {
      type: "set_parameters",
      id: "wshp-1",
      scope: "instance",
      connectorDispositions: { condensate: { status: "open_as_designed", reason: "indirect drain to floor sink" } },
    });
    expect(partOpenConnectors(m.elements, m.elements["wshp-1"] as PartInstance).map((o) => o.port).sort()).toEqual(["cw_in", "supply"]);
    const allNow = partOpenConnectors(m.elements, m.elements["wshp-1"] as PartInstance, { includeIntentional: true });
    expect(allNow.find((o) => o.port === "condensate")?.disposition).toEqual({
      status: "open_as_designed",
      source: "instance",
      reason: "indirect drain to floor sink",
    });

    // Clearing via null restores condensate to open
    m = run(m, {
      type: "set_parameters",
      id: "wshp-1",
      scope: "instance",
      connectorDispositions: { condensate: null },
    });
    expect(partOpenConnectors(m.elements, m.elements["wshp-1"] as PartInstance).map((o) => o.port).sort()).toEqual(["condensate", "cw_in", "supply"]);

    // Older peer without PARTS_CONNECTOR_DISPOSITIONS_FEATURE refuses disposition writes
    const refused = withUpgradePolicy(
      (feature) => feature !== PARTS_CONNECTOR_DISPOSITIONS_FEATURE,
      () =>
        executeCommand(m, {
          type: "set_parameters",
          id: "wshp-1",
          scope: "instance",
          connectorDispositions: { condensate: { status: "capped" } },
        }),
    );
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.error.message).toMatch(/connector dispositions/i);
  });
});
