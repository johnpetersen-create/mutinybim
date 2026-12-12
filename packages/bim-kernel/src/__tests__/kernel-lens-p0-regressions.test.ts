// SPDX-License-Identifier: Apache-2.0
import {
  asElementId,
  asRevision,
  DEFAULT_SETTINGS,
  DIAGRAM_SCHEMATIC_HINTS_FEATURE,
  executeCommand,
  LINKS_DESIGN_FEATURE,
  MODEL_PERFORMANCE_DATA_FEATURE,
  organizationOf,
  partSectionLinksIssues,
  planAzimuthFromNormal,
  planAzimuthToTrueAzimuthDeg,
  sectionFlowConnectedConnectors,
  SERVES_PROVIDER,
  trueNorthInPlan,
  withUpgradePolicy,
  type Command,
  type ModelState,
  type PartTypeDefinition,
} from "../index";

function emptyModel(modelId: string): ModelState {
  return {
    modelId,
    revision: asRevision(0),
    elements: {},
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
}

function runAll(model: ModelState, cmds: readonly Command[]): ModelState {
  return withUpgradePolicy(
    () => true,
    () => {
      let m = model;
      for (const cmd of cmds) {
        const res = executeCommand(m, cmd, { actorId: "test", at: "2026-12-11T00:00:00Z" });
        if (res.ok === false) throw new Error(`Command ${cmd.type} failed: ${res.error.message}`);
        m = res.model;
      }
      return m;
    },
  );
}

describe("kernel-lens P0 regressions", () => {
  it("planAzimuthToTrueAzimuthDeg agrees with trueNorthInPlan (no sign inversion)", () => {
    for (const deg of [0, 15, 36.24, 90, 145, -20, -45]) {
      const tn = trueNorthInPlan({ trueNorthDeg: deg });
      const planAzOfTrueNorth = planAzimuthFromNormal(tn.x, tn.y);
      expect(planAzOfTrueNorth).not.toBeNull();
      const trueAz = planAzimuthToTrueAzimuthDeg(planAzOfTrueNorth!, deg);
      const err = Math.min(trueAz, 360 - trueAz);
      expect(err).toBeLessThan(1e-4);
    }
    expect(planAzimuthToTrueAzimuthDeg(0, 30)).toBe(330);
    expect(planAzimuthToTrueAzimuthDeg(30, 30)).toBe(0);
    expect(planAzimuthToTrueAzimuthDeg(180, 36.24)).toBeCloseTo(143.76, 4);
  });

  it("organization performance curves/schedules do not collide on punctuation-distinct keys and gate deletes", () => {
    const base = emptyModel("perf-collision");
    const curve = {
      kind: "quadratic" as const,
      independentVar: "plr",
      dependentVar: "eir",
      coefficients: [0.2, 0.3, 0.5] as [number, number, number],
      minX: 0.1,
      maxX: 1,
    };
    const m = runAll(base, [
      { type: "upsert_performance_curve", key: "firm:pump_head", name: "Colon Key", curve },
      { type: "upsert_performance_curve", key: "firm/pump_head", name: "Slash Key", curve },
    ]);
    const org = organizationOf(m);
    expect(org.performanceCurveByKey.get("firm:pump_head")?.entry.name).toBe("Colon Key");
    expect(org.performanceCurveByKey.get("firm/pump_head")?.entry.name).toBe("Slash Key");
    expect(org.performanceCurveByKey.size).toBe(2);

    const refused = withUpgradePolicy(
      (f) => f !== MODEL_PERFORMANCE_DATA_FEATURE,
      () => executeCommand(m, { type: "delete_performance_curve", key: "firm:pump_head" }, { actorId: "test", at: "2026-12-11T00:00:00Z" }),
    );
    expect(refused.ok).toBe(false);

    const m2 = runAll(m, [{ type: "delete_performance_curve", key: "firm:pump_head" }]);
    const org2 = organizationOf(m2);
    expect(org2.performanceCurveByKey.get("firm:pump_head")).toBeUndefined();
    expect(org2.performanceCurveByKey.get("firm/pump_head")?.entry.name).toBe("Slash Key");
  });

  it("logical service links enforce served collisions, support add_link_members, and do not leak into electrical fed_from", () => {
    const typeId = "test:equip@1";
    const equipDef: PartTypeDefinition = {
      familyName: "Test Equip",
      typeName: "Standard",
      category: "mechanical_equipment",
      typeParams: [],
      typeValues: {},
      instanceParams: [],
      connectors: [
        { id: "chw_out", label: "CHW Out", domain: "pipe", systemKind: "chilled_water_supply", flowDirection: "out", position: [0, 0, 0], direction: [1, 0, 0], shape: "round", diameter: 100 },
        { id: "chw_in", label: "CHW In", domain: "pipe", systemKind: "chilled_water_supply", flowDirection: "in", position: [0, 0, 0], direction: [-1, 0, 0], shape: "round", diameter: 100 },
      ],
      geometry: [{ kind: "box", center: [0, 0, 500], size: [1000, 1000, 1000] }],
      symbol: [{ kind: "rect", center: [0, 0], size: [1000, 1000] }],
      tagFields: ["mark"],
      source: { kind: "builtin", libraryVersion: "1.0.0" },
    };
    const m = runAll(emptyModel("logical-links"), [
      { type: "create_level", levelId: "L1", name: "L1", elevationMm: 0 },
      { type: "save_part_types", label: "save", types: [{ typeId, definition: equipDef }] },
      { type: "place_part", partId: "ch-1", typeId, levelId: "L1", position: { x: 0, y: 0 }, offsetMm: 0, rotationDeg: 0, mark: "CH-1" },
      { type: "place_part", partId: "ahu-1", typeId, levelId: "L1", position: { x: 3000, y: 0 }, offsetMm: 0, rotationDeg: 0, mark: "AHU-1" },
      { type: "place_part", partId: "ahu-2", typeId, levelId: "L1", position: { x: 6000, y: 0 }, offsetMm: 0, rotationDeg: 0, mark: "AHU-2" },
      {
        type: "create_service_link",
        linkId: "ml-1",
        adapter: "mechanical",
        sourceId: "ch-1",
        sourcePort: "chw_out",
        members: [{ elementId: "ahu-1", connector: "chw_in" }],
      },
    ]);

    const selfRes = withUpgradePolicy(
      () => true,
      () =>
        executeCommand(
          m,
          { type: "create_service_link", linkId: "ml-self", adapter: "mechanical", sourceId: "ch-1", members: [{ elementId: "ch-1", connector: "chw_in" }] },
          { actorId: "test", at: "2026-12-11T00:00:00Z" },
        ),
    );
    expect(selfRes.ok).toBe(false);

    const dupSlotRes = withUpgradePolicy(
      () => true,
      () =>
        executeCommand(
          m,
          { type: "create_service_link", linkId: "ml-dup", adapter: "mechanical", sourceId: "ch-1", members: [{ elementId: "ahu-1", connector: "chw_in" }] },
          { actorId: "test", at: "2026-12-11T00:00:00Z" },
        ),
    );
    expect(dupSlotRes.ok).toBe(false);

    const m2 = runAll(m, [
      { type: "add_link_members", linkId: "ml-1", members: [{ elementId: "ahu-2", connector: "chw_in" }] },
    ]);
    const link = m2.elements["ml-1"];
    expect(link?.kind).toBe("service_link");
    if (link?.kind === "service_link") {
      expect(link.members.map((x) => x.elementId)).toEqual([asElementId("ahu-1"), asElementId("ahu-2")]);
    }

    const ahu1 = m2.elements["ahu-1"]!;
    const fedFrom = SERVES_PROVIDER.resolvers?.fed_from?.(ahu1, { elements: m2.elements });
    expect(fedFrom).toEqual([]);

    const gated = withUpgradePolicy(
      (f) => f !== LINKS_DESIGN_FEATURE,
      () =>
        executeCommand(
          m2,
          { type: "create_service_link", linkId: "ml-old", adapter: "mechanical", sourceId: "ch-1", members: [] },
          { actorId: "test", at: "2026-12-11T00:00:00Z" },
        ),
    );
    expect(gated.ok).toBe(false);
  });

  it("sectionFlowConnectedConnectors isolates separate streams and validates unknown portIds", () => {
    const links = [
      { id: "l1", from: { kind: "connector" as const, connectorId: "oa" }, to: { kind: "section" as const, sectionId: "hx" }, stream: "supply" },
      { id: "l2", from: { kind: "section" as const, sectionId: "hx" }, to: { kind: "connector" as const, connectorId: "sa" }, stream: "supply" },
      { id: "l3", from: { kind: "connector" as const, connectorId: "ra" }, to: { kind: "section" as const, sectionId: "hx" }, stream: "exhaust" },
      { id: "l4", from: { kind: "section" as const, sectionId: "hx" }, to: { kind: "connector" as const, connectorId: "ea" }, stream: "exhaust" },
    ];
    expect(sectionFlowConnectedConnectors(links, "oa")).toEqual(["sa"]);
    expect(sectionFlowConnectedConnectors(links, "ra")).toEqual(["ea"]);

    const issues = partSectionLinksIssues(
      [{ id: "hx", name: "HX", role: "heat_recovery" }],
      [{ id: "bad", from: { kind: "section", sectionId: "hx", portId: "missing" }, to: { kind: "connector", connectorId: "oa" } }],
      new Set(["oa"]),
    );
    expect(issues.length).toBeGreaterThan(0);
  });

  it("gates DIAGRAM_SCHEMATIC_HINTS_FEATURE on view creation for older peers", () => {
    const base = emptyModel("diag-hints");
    const res = withUpgradePolicy(
      (f) => f !== DIAGRAM_SCHEMATIC_HINTS_FEATURE,
      () =>
        executeCommand(
          base,
          {
            type: "create_view",
            viewId: "v-hvac",
            name: "HVAC",
            viewType: "detail",
            props: { diagram: { kind: "hvac_system_schematic", hints: { showInternalSections: true } } },
          },
          { actorId: "test", at: "2026-12-11T00:00:00Z" },
        ),
    );
    expect(res.ok).toBe(false);
  });
});
