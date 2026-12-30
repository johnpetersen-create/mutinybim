/**
 * @jest-environment node
 *
 * Issue #1179: IPC Table 709.1 lists a 1.6 gpf gravity-tank (flush-tank) water
 * closet at 3 DFU for private use (dwelling units) and 4 DFU for public use.
 *
 * Verifies:
 * 1. Starter connection types and starter fixtures distinguish public (`WC-FT`,
 *    `builtin:plumbing-wc-flush-tank@1`: 4 DFU, 5 WSFU) and private (`WC-FT-PRIV`,
 *    `builtin:plumbing-wc-flush-tank-private@1`: 3 DFU, 2.2 WSFU) with identical
 *    physical rough-in sizes (1/2" CW, 3" waste, 2" vent).
 * 2. Both placing `builtin:plumbing-wc-flush-tank-private@1` and overriding
 *    `values.connection_type: "WC-FT-PRIV"` on `builtin:plumbing-wc-flush-tank@1`
 *    adopt `WC-FT-PRIV` automatically, populate the Plumbing Fixture Schedule
 *    with 3.0 DFU / 2.2 WSFU, and undo cleanly in one step.
 * 3. Drainage sizing (`sizePipeSystem`), DWV riser diagrams (`plumbingDiagramGraph`),
 *    load templates, water supply sizing (Table 604.5 3/8" minimum), vent layout
 *    (`fixtureClassOf`), `requiredFixturesOf`, and `serviceDemand` all agree on
 *    private (3 DFU) vs public (4 DFU) flush-tank water closets while enforcing
 *    the 3 in. minimum drain below every water closet (Table 710.1(1) note a / 704.2).
 */
import { builtinCalcRegistry, ipcEdition, requiredFixturesOf } from "@permitzip/bim-calc";
import {
  BUILTIN_LIBRARY_VERSION,
  catalogElementId,
  connectionTypeOf,
  evaluateScheduleV2,
  fieldProviderRegistry,
  partConnectionTypeLoad,
  starterConnectionType,
  type DiagramNode,
  type PartInstance,
} from "@permitzip/bim-kernel";
import { buildRowSet } from "@permitzip/bim-kernel/schedules";
import {
  PLUMBING_FIXTURE_SCHEDULE,
  PLUMBING_STARTER_CONNECTION_TYPES,
  plumbingDiagramGraph,
  plumbingStarterTypes,
  sizePipeSystem,
  type ServiceDemandReport,
} from "../src";
import { fixtureClassOf } from "../src/checks/vent-layout";
import { getPlumbingNodeMeta } from "../src/diagrams/plumbing-topology";
import { resolvePlumbingField } from "../src/fields/plumbing";
import { COPPER, CW, PVC, SAN } from "../../bim-kernel/__tests__/k15-fixtures";
import { FT, K15Model, starter } from "./p15-fixtures";

function fixtureScheduleRows(m: K15Model) {
  const def = PLUMBING_FIXTURE_SCHEDULE;
  const out = evaluateScheduleV2(
    buildRowSet(m.head, def, { viewId: "wc-1179", revision: m.head.revision, registry: fieldProviderRegistry() }),
    def,
  );
  const at = (heading: string) => out.headings.indexOf(heading);
  return { row: (mark: string) => out.rows.find((r) => r[at("MARK")] === mark), at };
}

function findDiagramNode(roots: readonly DiagramNode[], elementId: string): DiagramNode | null {
  for (const node of roots) {
    if (node.elementId === elementId) return node;
    const hit = findDiagramNode(node.children, elementId);
    if (hit) return hit;
  }
  return null;
}

describe("Issue #1179: private (3 DFU) vs public (4 DFU) flush-tank water closet", () => {
  it("ships distinct WC-FT (public, 4 DFU) and WC-FT-PRIV (private, 3 DFU) starter connection types and parts", () => {
    const pub = starterConnectionType("WC-FT");
    const priv = starterConnectionType("WC-FT-PRIV");

    expect(pub).toMatchObject({
      designator: "WC-FT",
      trade: "plumbing",
      description: "Water closet, flush tank, public",
      comments: "Starter values, verify for permit work",
      quantities: { wsfu_cold: 5, wsfu_total: 5, dfu: 4, sizes: { cw: '1/2"', w: '3"', v: '2"' } },
    });
    expect(priv).toMatchObject({
      designator: "WC-FT-PRIV",
      trade: "plumbing",
      description: "Water closet, flush tank, private",
      comments: "Starter values, verify for permit work",
      quantities: { wsfu_cold: 2.2, wsfu_total: 2.2, dfu: 3, sizes: { cw: '1/2"', w: '3"', v: '2"' } },
    });

    const starters = plumbingStarterTypes(BUILTIN_LIBRARY_VERSION);
    const pubPart = starters.find((e) => e.id === "builtin:plumbing-wc-flush-tank@1");
    const privPart = starters.find((e) => e.id === "builtin:plumbing-wc-flush-tank-private@1");
    expect(pubPart?.definition.typeValues.default_connection_type).toBe("WC-FT");
    expect(privPart?.definition.typeValues.default_connection_type).toBe("WC-FT-PRIV");
    expect(privPart?.definition.familyName).toBe("Water closet, flush tank");
    expect(privPart?.definition.typeName).toBe("Floor mounted, private");
    expect(privPart?.definition.connectors.map((c) => c.id)).toEqual(["cw", "w", "v"]);
    expect(PLUMBING_STARTER_CONNECTION_TYPES.map((t) => t.designator)).toEqual(
      expect.arrayContaining(["WC-FT", "WC-FT-PRIV"]),
    );
  });

  it("adopts WC-FT-PRIV on placement (dedicated part or connection_type override), populates 3 DFU / 2.2 WSFU in schedules, and undoes cleanly", () => {
    const m = new K15Model();
    const privWcType = starter("wc-flush-tank-private");
    const pubWcType = starter("wc-flush-tank");

    // 1. Place dedicated private starter WC
    m.place("wc-priv-1", privWcType, 4 * FT, 3 * FT, 0, "WC-P1");
    expect(connectionTypeOf(m.head.elements, "WC-FT-PRIV")?.quantities?.dfu).toBe(3);

    const wcPriv = m.head.elements["wc-priv-1"] as PartInstance;
    expect(resolvePlumbingField(m.head.elements, "wc-priv-1", "load.dfu")?.value).toBe(3);
    expect(resolvePlumbingField(m.head.elements, "wc-priv-1", "load.wsfu_total")?.value).toBe(2.2);
    expect(resolvePlumbingField(m.head.elements, "wc-priv-1", "connection_type.mark")?.value).toBe("WC-FT-PRIV");
    expect(partConnectionTypeLoad(m.head.elements, wcPriv, "sanitary")).toBe(3);
    expect(partConnectionTypeLoad(m.head.elements, wcPriv, "domestic_cold_water")).toBe(2.2);

    // 2. Undo removes both part and auto-adopted WC-FT-PRIV catalog record
    m.ok({ type: "undo", revision: m.log[m.log.length - 1]?.revision ?? 0 });
    expect(m.head.elements["wc-priv-1"]).toBeUndefined();
    expect(m.head.elements[catalogElementId("connection_type", "WC-FT-PRIV")]).toBeUndefined();

    // 3. Re-place private WC + public WC + public WC overridden via values.connection_type
    // (Include a water heater so the Plumbing Fixture Schedule's heater_kind filter resolves.)
    m.place("wh-1", starter("water-heater-tank"), 30 * FT, 10 * FT, 0, "WH-1");
    m.place("wc-priv-1", privWcType, 4 * FT, 3 * FT, 0, "WC-P1");
    m.place("wc-pub-1", pubWcType, 10 * FT, 3 * FT, 0, "WC-C1");
    m.ok({
      type: "place_part",
      partId: "wc-override-1",
      typeId: pubWcType.id,
      levelId: "lvl-1",
      position: { x: 16 * FT, y: 3 * FT },
      rotationDeg: 0,
      mark: "WC-P2",
      values: { connection_type: "WC-FT-PRIV" },
    });

    const { row, at } = fixtureScheduleRows(m);
    expect([row("WC-P1")?.[at("CONN. TYPE")], row("WC-P1")?.[at("DFU")], row("WC-P1")?.[at("TOTAL WSFU")]]).toEqual([
      "WC-FT-PRIV",
      "3.0 DFU",
      "2.2 WSFU",
    ]);
    expect([row("WC-P2")?.[at("CONN. TYPE")], row("WC-P2")?.[at("DFU")], row("WC-P2")?.[at("TOTAL WSFU")]]).toEqual([
      "WC-FT-PRIV",
      "3.0 DFU",
      "2.2 WSFU",
    ]);
    expect([row("WC-C1")?.[at("CONN. TYPE")], row("WC-C1")?.[at("DFU")], row("WC-C1")?.[at("TOTAL WSFU")]]).toEqual([
      "WC-FT",
      "4.0 DFU",
      "5.0 WSFU",
    ]);
  });

  it("counts 3 DFU per private WC (4 DFU bathroom group with LAV) in drainage sizing & riser diagrams while keeping 3 in. WC minimum", () => {
    const buildBathroom = (wcSlug: "wc-flush-tank-private" | "wc-flush-tank") => {
      const m = new K15Model();
      // Sloped 1/4 in/ft 3" sanitary drain serving the bathroom group
      m.ok({
        type: "route_run",
        idPrefix: "san",
        levelId: "lvl-1",
        domain: "pipe",
        size: PVC(3),
        elevationMm: -2 * FT,
        system: SAN,
        points: [
          { x: 0, y: 0 },
          { x: 20 * FT, y: 0 },
        ],
      });
      m.place("wc-1", starter(wcSlug), 4 * FT, 2 * FT, 0, "WC-1");
      m.place("lav-1", starter("lavatory"), 8 * FT, 2 * FT, 0, "L-1");
      m.ok({
        type: "connect_into",
        idPrefix: "conn",
        from: [
          { elementId: "wc-1", port: "w" },
          { elementId: "lav-1", port: "w" },
        ],
        into: "san-s1",
      });
      return m;
    };

    const privModel = buildBathroom("wc-flush-tank-private");
    const pubModel = buildBathroom("wc-flush-tank");

    // Drainage sizing: private WC (3) + LAV (1) = 4 DFU; public WC (4) + LAV (1) = 5 DFU
    const ipc2021 = ipcEdition("2021");
    const privSized = sizePipeSystem(privModel.head, SAN.id, ipc2021);
    const pubSized = sizePipeSystem(pubModel.head, SAN.id, ipc2021);
    if (!privSized.ok) throw new Error(privSized.reason);
    if (!pubSized.ok) throw new Error(pubSized.reason);

    expect(privSized.sizing.totalLoad).toBe(4);
    expect(pubSized.sizing.totalLoad).toBe(5);

    // Both must enforce the 3 in. minimum below a water closet (Table 710.1(1) note a / 704.2)
    const privOutfall = privSized.sizing.proposals.find((p) => p.carries.startsWith("4 DFU"));
    const pubOutfall = pubSized.sizing.proposals.find((p) => p.carries.startsWith("5 DFU"));
    expect(privOutfall?.belowWaterCloset).toBe(true);
    expect(privOutfall?.proposedIn).toBe(3);
    expect(pubOutfall?.belowWaterCloset).toBe(true);
    expect(pubOutfall?.proposedIn).toBe(3);

    // DWV riser / isometric graph: classifies WC-FT-PRIV as water_closet with 3 DFU load
    const privGraph = plumbingDiagramGraph(privModel.head.elements, { systemKinds: ["sanitary"] });
    const privWcNode = findDiagramNode(privGraph.roots, "wc-1");
    expect(privWcNode).not.toBeNull();
    expect(getPlumbingNodeMeta(privWcNode!)).toMatchObject({ fixtureClass: "water_closet", connectionType: "WC-FT-PRIV" });
    expect(privWcNode?.lines.map((l) => l.text).join(" ")).toContain("3 DFU");

    const pubGraph = plumbingDiagramGraph(pubModel.head.elements, { systemKinds: ["sanitary"] });
    const pubWcNode = findDiagramNode(pubGraph.roots, "wc-1");
    expect(pubWcNode).not.toBeNull();
    expect(getPlumbingNodeMeta(pubWcNode!)).toMatchObject({ fixtureClass: "water_closet", connectionType: "WC-FT" });
    expect(pubWcNode?.lines.map((l) => l.text).join(" ")).toContain("4 DFU");
  });

  it("supports WC-FT-PRIV in load points, load templates, Table 604.5 water supply sizing, vent layout, requiredFixtures, and serviceDemand", () => {
    const m = new K15Model();
    m.ok({
      type: "route_run",
      idPrefix: "san",
      levelId: "lvl-1",
      domain: "pipe",
      size: PVC(3),
      elevationMm: -2 * FT,
      system: SAN,
      points: [
        { x: 0, y: 0 },
        { x: 16 * FT, y: 0 },
      ],
    });
    m.ok({
      type: "route_run",
      idPrefix: "cw",
      levelId: "lvl-1",
      domain: "pipe",
      size: COPPER(0.5),
      elevationMm: 3 * FT,
      system: CW,
      points: [
        { x: 0, y: 4 * FT },
        { x: 10 * FT, y: 4 * FT },
      ],
    });

    // Load points naming WC-FT-PRIV on sanitary and cold water
    m.ok({
      type: "create_load_point",
      points: [
        { hostId: "san-s1", port: "start", connectionType: "WC-FT-PRIV", mark: "UNIT-WC-W" },
        { hostId: "cw-s1", port: "end", connectionType: "WC-FT-PRIV", mark: "UNIT-WC-CW" },
      ],
    });

    const ipc2021 = ipcEdition("2021");
    const sanSized = sizePipeSystem(m.head, SAN.id, ipc2021);
    if (!sanSized.ok) throw new Error(sanSized.reason);
    expect(sanSized.sizing.totalLoad).toBe(3);
    expect(sanSized.sizing.proposals[0]?.belowWaterCloset).toBe(true);
    expect(sanSized.sizing.proposals[0]?.proposedIn).toBe(3);

    // Water supply sizing still resolves IPC Table 604.5 3/8" minimum for WC-FT-PRIV
    m.ok({
      type: "save_catalog_entry",
      entry: { type: "plumbing_settings", name: "Project", sizingMode: "check", demandCurve: "ashrae_a" },
    });
    const cwSized = sizePipeSystem(m.head, CW.id, ipc2021);
    if (!cwSized.ok) throw new Error(cwSized.reason);
    expect(cwSized.sizing.totalLoad).toBe(2.2);
    expect(cwSized.sizing.proposals[0]?.proposedIn).toBeLessThanOrEqual(0.5);

    // Placed private WC + overridden public WC both classify as water_closet for venting & requiredFixtures
    m.place("wc-priv", starter("wc-flush-tank-private"), 2 * FT, 2 * FT, 0, "WC-P1");
    const pubType = starter("wc-flush-tank");
    m.ok({
      type: "place_part",
      partId: "wc-over",
      typeId: pubType.id,
      partType: pubType.definition,
      levelId: "lvl-1",
      position: { x: 6 * FT, y: 2 * FT },
      rotationDeg: 0,
      mark: "WC-P2",
      values: { connection_type: "WC-FT-PRIV" },
    });

    expect(fixtureClassOf(m.head.elements, m.head.elements["wc-priv"] as PartInstance)).toBe("water_closet");
    expect(fixtureClassOf(m.head.elements, m.head.elements["wc-over"] as PartInstance)).toBe("water_closet");

    const req = requiredFixturesOf(m.head, {
      occupantLoad: 10,
      occupantLoadSource: "Synthetic dwelling unit check",
      table: { source: "Synthetic test table", rows: [{ fromOccupants: 0, required: { wc: 2 } }] },
    });
    expect(req.status).toBe("meets");
    expect(req.groups[0]).toMatchObject({
      group: "wc",
      required: 2,
      modelled: 2,
      designators: ["WC-FT", "WC-FT-PRIV", "WC-FV"],
      status: "meets",
    });

    // serviceDemand resolves WC-FT-PRIV at 2.2 WSFU vs WC-FT at 5 WSFU
    const demandRun = builtinCalcRegistry().run({
      calc: "plumbing.service_demand",
      inputs: {
        unit_mix: { "1BR": 1 },
        unit_types: { "1BR": { fixtures: { "WC-FT-PRIV": 1 } } },
        amenities: [{ kind: "clubhouse", fixtures: { "WC-FT": 1 } }],
      },
      model: m.head,
    });
    if (!demandRun.ok) throw new Error(demandRun.reason);
    const demand = demandRun.run.detail as ServiceDemandReport;
    expect(demand.water.totalWsfu).toBeCloseTo(7.2, 5);
  });
});
