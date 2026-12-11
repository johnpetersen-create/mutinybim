/**
 * @jest-environment node
 *
 * Regression coverage for #844 `inspectNetwork` `openConnectors`:
 * - Returns open connectors on placed parts with port, label, domain, systemKind, and disposition.
 * - Preserves intentional dispositions (`openAsDesigned` on the part type and instance `connectorDispositions`).
 * - Omits connected ports once routed to a run.
 * - Omits `openConnectors` on non-part elements (e.g. run segments).
 */
import {
  DEFAULT_SETTINGS,
  executeCommand,
  withUpgradePolicy,
  type Command,
  type ModelState,
  type PartTypeDefinition,
} from "@permitzip/bim-kernel";
import { inspectNetwork } from "../src";

const IN = 25.4;

function baseModel(): ModelState {
  const empty: ModelState = {
    modelId: "inspect-network-open-connectors",
    revision: 0 as ModelState["revision"],
    elements: {},
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
  const r = executeCommand(empty, { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
  if (!r.ok) throw new Error(r.error.message);
  return r.model;
}

function run(model: ModelState, cmd: Command): ModelState {
  const r = withUpgradePolicy(() => true, () => executeCommand(model, cmd));
  if (!r.ok) throw new Error(`Expected ${cmd.type} to succeed: ${r.error.message}`);
  return r.model;
}

function makeUnitType(): PartTypeDefinition {
  return {
    familyName: "Heat Pump",
    typeName: "HP-5T",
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
        position: [500, 0, 1000],
        direction: [1, 0, 0],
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
        position: [0, 500, 1200],
        direction: [0, 1, 0],
        shape: "rect",
        width: 12 * IN,
        height: 8 * IN,
        flowDirection: "out",
        openAsDesigned: true,
      },
    ],
    geometry: [{ kind: "box", size: [1000, 1000, 1400], center: [0, 0, 700] }],
    symbol: [{ kind: "rect", center: [0, 0], size: [1000, 1000] }],
    tagFields: ["mark", "type_name"],
    source: { kind: "script" },
  };
}

describe("#844 inspectNetwork openConnectors", () => {
  it("reports free ports, surfaces dispositions, omits connected ports, and omits openConnectors on non-parts", () => {
    let model = baseModel();
    model = run(model, {
      type: "place_part",
      partId: "hp-1",
      typeId: "custom:hp-5t",
      partType: makeUnitType(),
      levelId: "L1",
      position: { x: 0, y: 0 },
      mark: "HP-1",
    });

    // Initially all 4 connectors are open: 3 unintentional (disposition: null) + 1 part-type openAsDesigned.
    const initial = inspectNetwork(model, "hp-1");
    expect(initial).not.toBeNull();
    expect(initial?.openConnectors).toEqual([
      { port: "supply", label: "Supply Air", domain: "duct", systemKind: "supply_air", disposition: null },
      { port: "cw_in", label: "Cold Water Supply", domain: "pipe", systemKind: "domestic_cold_water", disposition: null },
      { port: "condensate", label: "Condensate Drain", domain: "pipe", systemKind: "condensate", disposition: null },
      {
        port: "relief",
        label: "Relief Vent",
        domain: "duct",
        systemKind: "exhaust_air",
        disposition: { status: "open_as_designed", source: "part_type" },
      },
    ]);

    // Mark condensate with an instance disposition.
    model = run(model, {
      type: "set_parameters",
      id: "hp-1",
      scope: "instance",
      connectorDispositions: {
        condensate: { status: "open_as_designed", reason: "indirect drain to floor sink" },
        cw_in: { status: "future", reason: "phase 2" },
      },
    });
    const disposed = inspectNetwork(model, "hp-1");
    expect(disposed?.openConnectors?.find((c) => c.port === "condensate")?.disposition).toEqual({
      status: "open_as_designed",
      source: "instance",
      reason: "indirect drain to floor sink",
    });
    expect(disposed?.openConnectors?.find((c) => c.port === "cw_in")?.disposition).toEqual({
      status: "future",
      source: "instance",
      reason: "phase 2",
    });

    // Connect supply to a duct run: supply disappears from openConnectors and run segment appears in connectedTo.
    model = run(model, {
      type: "route_run",
      idPrefix: "sa",
      levelId: "L1",
      domain: "duct",
      size: { shape: "rect", width: 20 * IN, height: 12 * IN },
      elevationMm: 1000,
      system: { id: "sys-sa", kind: "supply_air", name: "SA-1" },
      from: { kind: "part", partId: "hp-1", connectorId: "supply" },
      points: [{ x: 4000, y: 0 }],
    });
    const afterConnect = inspectNetwork(model, "hp-1");
    expect(afterConnect?.openConnectors?.map((c) => c.port)).toEqual(["cw_in", "condensate", "relief"]);
    expect(afterConnect?.connectedTo.some((row) => row.id === "sa-s1")).toBe(true);

    // Non-part element omits openConnectors completely.
    const segInspection = inspectNetwork(model, "sa-s1");
    expect(segInspection).not.toBeNull();
    expect(segInspection?.openConnectors).toBeUndefined();
    expect("openConnectors" in (segInspection ?? {})).toBe(false);
  });
});
