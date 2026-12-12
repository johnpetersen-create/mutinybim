// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * Regression tests for issue #911:
 * Heat-pump / air-hydronic equipment supply airflow must root at the
 * equipment's supply_air duct port even when `flowDirection` and explicit
 * `role` are omitted on the port, while return_air ports keep rooting their
 * return network and the consumed condenser-water side stays a load.
 */
import {
  asElementId,
  connectorRoleOf,
  deriveRuns,
  NETWORK_COUPLING_POINT,
  type BimElement,
  type ElementId,
  type MepSystem,
  type NetworkCouplingDef,
  type PartInstance,
  type PartTypeDefinition,
  type PartTypeElement,
  type RunSegment,
} from "@permitzip/bim-kernel";
import {
  contribute,
  definePack,
  MECHANICAL_MANIFEST,
  PackSet,
  withPackSet,
} from "@permitzip/bim-kernel/packs";
import {
  AIR_HYDRONIC_COUPLING,
  MECHANICAL_NETWORK_COUPLINGS,
} from "../src/connections/couplings";

const LEVEL_1 = asElementId("lvl-1");

type PortLink = { readonly elementId: ElementId; readonly port: string };

function mechanicalPackSet(): PackSet {
  const pack = definePack(MECHANICAL_MANIFEST, [
    contribute(NETWORK_COUPLING_POINT, MECHANICAL_NETWORK_COUPLINGS),
  ]);
  return PackSet.create([pack]);
}

function makePartType(id: string, definition: PartTypeDefinition): PartTypeElement {
  return { id: asElementId(id), version: 1, authoredRev: {}, kind: "part_type", definition };
}

function makePart(id: string, typeId: string, mark: string, links?: Readonly<Record<string, PortLink>>): PartInstance {
  return {
    id: asElementId(id),
    version: 1,
    authoredRev: {},
    kind: "part",
    typeId: asElementId(typeId),
    levelId: LEVEL_1,
    position: { x: 0, y: 0 },
    offsetMm: 0,
    rotationDeg: 0,
    mark,
    values: {},
    ...(links ? { links } : {}),
  };
}

function makeSystem(id: string, name: string, systemKind: MepSystem["systemKind"]): MepSystem {
  return { id: asElementId(id), version: 1, authoredRev: {}, kind: "mep_system", name, domain: "duct", systemKind };
}

function makeDuct(id: string, systemId: string, start: PortLink, end: PortLink): RunSegment {
  return {
    id: asElementId(id),
    version: 1,
    authoredRev: {},
    kind: "run_segment",
    domain: "duct",
    systemId: asElementId(systemId),
    levelId: LEVEL_1,
    start: { x: 0, y: 0, z: 3000 },
    end: { x: 4000, y: 0, z: 3000 },
    size: { shape: "rect", width: 300, height: 200 },
    links: { start, end },
    branches: [],
    flow: 0,
  };
}

/** A water-source heat pump whose air ports carry no flowDirection or role (the #911 shape). */
function heatPumpDef(): PartTypeDefinition {
  return {
    familyName: "Water-Source Heat Pump",
    typeName: "WSHP-2T",
    category: "mechanical_equipment",
    typeParams: [],
    typeValues: {},
    instanceParams: [],
    connectors: [
      { id: "cws", label: "CWS", domain: "pipe", systemKind: "hydronic_supply", position: [0, 0, 200], direction: [-1, 0, 0], shape: "round", diameter: 25, flowDirection: "in" },
      { id: "cwr", label: "CWR", domain: "pipe", systemKind: "hydronic_return", position: [0, 100, 200], direction: [-1, 0, 0], shape: "round", diameter: 25, flowDirection: "out" },
      { id: "sa", label: "Supply Air", domain: "duct", systemKind: "supply_air", position: [500, 0, 300], direction: [1, 0, 0], shape: "rect", width: 300, height: 200 },
      { id: "ra", label: "Return Air", domain: "duct", systemKind: "return_air", position: [-500, 0, 300], direction: [-1, 0, 0], shape: "rect", width: 300, height: 200 },
    ],
    geometry: [{ kind: "box", center: [0, 0, 400], size: [1000, 600, 800] }],
    symbol: [{ kind: "rect", center: [0, 0], size: [1000, 600] }],
    tagFields: ["mark"],
    source: { kind: "builtin", libraryVersion: "1.0.0" },
  };
}

function terminalDef(familyName: string, connectorId: string, systemKind: "supply_air" | "return_air"): PartTypeDefinition {
  return {
    familyName,
    typeName: "T-1",
    category: "air_terminal",
    typeParams: [],
    typeValues: {},
    instanceParams: [],
    connectors: [
      { id: connectorId, label: connectorId, domain: "duct", systemKind, position: [0, 0, 0], direction: [0, 0, 1], shape: "round", diameter: 200, flow: 350, role: "load" },
    ],
    geometry: [{ kind: "box", center: [0, 0, 0], size: [600, 600, 100] }],
    symbol: [{ kind: "rect", center: [0, 0], size: [600, 600] }],
    tagFields: ["mark"],
    source: { kind: "builtin", libraryVersion: "1.0.0" },
  };
}

function buildModel(): Record<string, BimElement> {
  const elements: Record<string, BimElement> = {};
  const add = (el: BimElement) => {
    elements[el.id] = el;
  };
  add(makeSystem("sys-sa", "SA-1", "supply_air"));
  add(makeSystem("sys-ra", "RA-1", "return_air"));
  add(makePartType("pt-hp", heatPumpDef()));
  add(makePartType("pt-sd", terminalDef("Supply Diffuser", "in", "supply_air")));
  add(makePartType("pt-rg", terminalDef("Return Grille", "out", "return_air")));
  add(makePart("hp-1", "pt-hp", "HP-1", {
    sa: { elementId: asElementId("seg-sa"), port: "start" },
    ra: { elementId: asElementId("seg-ra"), port: "end" },
  }));
  add(makePart("sd-1", "pt-sd", "SD-1", { in: { elementId: asElementId("seg-sa"), port: "end" } }));
  add(makePart("rg-1", "pt-rg", "RG-1", { out: { elementId: asElementId("seg-ra"), port: "start" } }));
  add(makeDuct("seg-sa", "sys-sa", { elementId: asElementId("hp-1"), port: "sa" }, { elementId: asElementId("sd-1"), port: "in" }));
  add(makeDuct("seg-ra", "sys-ra", { elementId: asElementId("rg-1"), port: "out" }, { elementId: asElementId("hp-1"), port: "ra" }));
  return elements;
}

describe("Issue #911: air-hydronic heat-pump supply airflow direction", () => {
  it("treats an unmarked supply_air port as the coupling outlet and only the consumed water side as its inlet", () => {
    const elements = buildModel();
    const hp = elements["hp-1"] as PartInstance;
    expect(AIR_HYDRONIC_COUPLING.couples(elements, hp)).toBe(true);
    expect(AIR_HYDRONIC_COUPLING.isOutlet(elements, hp, "sa")).toBe(true);
    expect(AIR_HYDRONIC_COUPLING.isOutlet(elements, hp, "ra")).toBe(false);
    expect(AIR_HYDRONIC_COUPLING.isOutlet(elements, hp, "cws")).toBe(false);
    expect(AIR_HYDRONIC_COUPLING.roleFor?.(elements, hp, "sa")).toBe("source");
    expect(AIR_HYDRONIC_COUPLING.roleFor?.(elements, hp, "cws")).toBe("load");
    expect(AIR_HYDRONIC_COUPLING.roleFor?.(elements, hp, "ra")).toBeNull();
  });

  it("gives each heat-pump port the right network role under the mechanical pack", () => {
    const elements = buildModel();
    const hp = elements["hp-1"] as PartInstance;
    withPackSet(mechanicalPackSet(), () => {
      expect(connectorRoleOf(elements, hp, "sa")).toBe("source");
      expect(connectorRoleOf(elements, hp, "ra")).toBe("source");
      expect(connectorRoleOf(elements, hp, "cws")).toBe("load");
    });
  });

  it("carries the diffuser airflow on the supply duct and the grille airflow on the return duct", () => {
    const elements = buildModel();
    withPackSet(mechanicalPackSet(), () => {
      deriveRuns(elements, [asElementId("seg-sa"), asElementId("seg-ra")]);
    });
    expect((elements["seg-sa"] as RunSegment).flow).toBe(350);
    expect((elements["seg-ra"] as RunSegment).flow).toBe(350);
  });

  it("keeps the original contract for a coupling that declares no isInlet: every non-outlet port is a load", () => {
    const elements = buildModel();
    const hp = elements["hp-1"] as PartInstance;
    const legacy: NetworkCouplingDef = {
      id: "test.legacy_coupler",
      couples: (_els, part) => part.id === hp.id,
      isOutlet: (_els, _part, connectorId) => connectorId === "cwr",
    };
    const pack = definePack(MECHANICAL_MANIFEST, [contribute(NETWORK_COUPLING_POINT, [legacy])]);
    withPackSet(PackSet.create([pack]), () => {
      expect(connectorRoleOf(elements, hp, "cwr")).toBe("source");
      expect(connectorRoleOf(elements, hp, "sa")).toBe("load");
      expect(connectorRoleOf(elements, hp, "ra")).toBe("load");
    });
  });
});
