/**
 * @jest-environment node
 */
import {
  asConnectionId,
  asElementId,
  asRevision,
  coordinationRecordsForSheet,
  DEFAULT_SETTINGS,
  elementCoordinationTrace,
  freezeElements,
  isValidOntologyExtension,
  matchOntologyAliases,
  ONTOLOGY_GRAPH_FORMAT,
  ONTOLOGY_NODE_TYPES,
  ONTOLOGY_PREDICATES,
  ONTOLOGY_SCHEMA_VERSION,
  ontologySchemaTable,
  parseOntologyGraphExport,
  planCommit,
  queryChangeImpact,
  queryOntologyGraph,
  readModelSnapshot,
  type Actor,
  type BimElement,
  type Changeset,
  type ModelState,
  type PartTypeDefinition,
} from "../src";

const ACTOR_HUMAN: Actor = { id: "user-ada", name: "Ada Reviewer", kind: "human", provider: "host" };
const ACTOR_AGENT: Actor = { id: "agent-coord", name: "Coord Assistant", kind: "agent", provider: "host" };

function emptyModel(modelId = "m-ontology-test"): ModelState {
  return {
    modelId,
    revision: asRevision(0),
    elements: freezeElements({}),
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
}

function makePartType(id: string, name: string, sensor = false): BimElement {
  const definition: PartTypeDefinition = {
    familyName: name,
    typeName: id,
    category: sensor ? "generic" : "mechanical_equipment",
    typeParams: [],
    typeValues: {},
    instanceParams: [],
    geometry: [{ kind: "box", center: [0, 0, 200], size: [600, 600, 400] }],
    symbol: [],
    tagFields: ["mark"],
    source: { kind: "builtin", libraryVersion: "1" },
    connectors: [
      { id: "in", label: "Inlet", domain: "duct", systemKind: "supply_air", role: "load", shape: "rect", width: 300, height: 200, position: [-300, 0, 200], direction: [-1, 0, 0] },
      { id: "out", label: "Outlet", domain: "duct", systemKind: "supply_air", role: "source", shape: "rect", width: 300, height: 200, position: [300, 0, 200], direction: [1, 0, 0] },
    ],
    ...(sensor ? { sections: [{ id: "temp", role: "sensor", name: "Temperature sensor" }] } : {}),
  };
  return {
    id: asElementId(id),
    kind: "part_type",
    version: 1,
    authoredRev: {},
    definition,
  };
}

function makeLevel(id: string, name = "Level 1", elevationMm = 0): BimElement {
  return { id: asElementId(id), kind: "level", version: 1, authoredRev: {}, name, elevationMm };
}

function makePart(
  id: string,
  typeId: string,
  levelId: string,
  mark: string,
  x: number,
  y: number,
  extra: Partial<Extract<BimElement, { kind: "part" }>> = {},
): BimElement {
  return {
    id: asElementId(id),
    kind: "part",
    version: 1,
    authoredRev: {},
    typeId: asElementId(typeId),
    levelId: asElementId(levelId),
    position: { x, y },
    offsetMm: 2200,
    rotationDeg: 0,
    mark,
    values: {},
    partition: { level: "L1", zone: "Z1", discipline: "mechanical" },
    ...extra,
  };
}

function makeVentilationRule(id: string, anchor: "space" | "zone", targetId: string, minCfm = 120): BimElement {
  return {
    id: asElementId(id),
    kind: "rule",
    version: 1,
    authoredRev: {},
    rule: {
      ruleId: `rule.${id}`,
      provider: "local",
      citation: { instrument: "ASHRAE 62.1", edition: "2022", section: "6.2.2" },
      title: "Ventilation requirement",
      summary: "Synthetic outdoor air ventilation rate requirement for ontology fixture.",
      discipline: "mechanical",
      applies: {},
      appliesAt: { anchors: [{ kind: anchor, id: targetId }] },
      reads: [],
      produces: [{ key: "mech.outside_air", anchor, value: String(minCfm), unit: "cfm", compare: "at_least" }],
      verification: { status: "verified" },
    },
  };
}

/** Diagram 1 fixture: AHU-1 -> feeds -> VAV-2 -> serves -> Zone East -> contains -> Room 101; Sensor T2 -> measures_at -> VAV-2; Ventilation requirement -> applies_to -> Room 101. */
function buildDiagram1Fixture(): ModelState {
  const elements: Record<string, BimElement> = {
    "lvl-1": makeLevel("lvl-1"),
    "pt-eq": makePartType("pt-eq", "Air Handling Equipment", false),
    "pt-sensor": makePartType("pt-sensor", "Discharge Temp Sensor", true),
    "ahu-1": makePart("ahu-1", "pt-eq", "lvl-1", "AHU-1", 0, 0),
    "vav-2": makePart("vav-2", "pt-eq", "lvl-1", "VAV-2", 4000, 0),
    "sensor-t2": makePart("sensor-t2", "pt-sensor", "lvl-1", "Sensor T2", 4200, 0, {
      values: { "sensor.measures_at": "vav-2" },
    }),
    "link-ahu-vav": {
      id: asElementId("link-ahu-vav"),
      kind: "service_link",
      version: 1,
      authoredRev: {},
      trade: "mechanical",
      role: "feeder",
      source: { elementId: asElementId("ahu-1"), port: "out", positions: [] },
      members: [{ elementId: asElementId("vav-2"), connector: "in" }],
      description: "AHU-1 feeds VAV-2",
    },
    "room-101": {
      id: asElementId("room-101"),
      kind: "space",
      version: 1,
      authoredRev: {},
      number: "101",
      name: "Room 101",
      levelId: asElementId("lvl-1"),
      bounds: { kind: "outline", outline: [{ x: 2000, y: 2000 }, { x: 8000, y: 2000 }, { x: 8000, y: 7000 }, { x: 2000, y: 7000 }] },
      origin: { kind: "drawn" },
    },
    "zone-east": {
      id: asElementId("zone-east"),
      kind: "zone",
      version: 1,
      authoredRev: {},
      name: "Zone East",
      purpose: "ventilation",
      spaceIds: [asElementId("room-101")],
      servedBy: asElementId("vav-2"),
    },
    "rule-vent-101": makeVentilationRule("rule-vent-101", "space", "room-101", 150),
  };
  return {
    modelId: "fixture-diagram-1",
    revision: asRevision(1),
    elements: freezeElements(elements),
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
}

/** Diagram 2 fixture: Wall -> hosts -> Opening <- passes_through <- Duct -> part_of -> Air system -> serves -> Zone <- applies_to <- Ventilation requirement; Question -> references -> Opening <- answers <- Decision -> cites -> Ventilation requirement; Sheet -> shows -> Duct; Actor -> performed -> Edit -> generated -> Revision -> includes -> Wall. */
function buildDiagram2Fixture(): { readonly model: ModelState; readonly changesets: readonly Changeset[] } {
  const wall: BimElement = {
    id: asElementId("wall-1"),
    kind: "wall",
    version: 1,
    authoredRev: {},
    start: { x: 0, y: 5000 },
    end: { x: 10000, y: 5000 },
    thickness: 200,
    height: 3600,
    wallType: "Interior Partition",
    partition: { level: "L1", zone: "Z1", discipline: "architecture" },
    provenance: { ifcGlobalId: "2O2Fr$t4X7Zf8NOew3FLOH" },
  };
  const opening: BimElement = {
    id: asElementId("opening-1"),
    kind: "opening",
    version: 1,
    authoredRev: {},
    openingType: "opening",
    mark: "OP-101",
    hostId: asElementId("wall-1"),
    offset: 5000,
    width: 800,
    height: 600,
    position: { x: 5000, y: 5000 },
    values: { "opening.sill_mm": 2000 },
    partition: { level: "L1", zone: "Z1", discipline: "architecture" },
  };
  const airSystem: BimElement = {
    id: asElementId("sys-air-1"),
    kind: "mep_system",
    version: 1,
    authoredRev: {},
    name: "Air System 1",
    systemKind: "supply_air",
    domain: "duct",
    partition: { level: "L1", zone: "Z1", discipline: "mechanical" },
  };
  const ductRun: BimElement = {
    id: asElementId("duct-1"),
    kind: "run_segment",
    version: 1,
    authoredRev: {},
    domain: "duct",
    systemId: asElementId("sys-air-1"),
    levelId: asElementId("lvl-1"),
    start: { x: 5000, y: 2000, z: 2300 },
    end: { x: 5000, y: 8000, z: 2300 },
    size: { shape: "rect", width: 400, height: 300 },
    links: {},
    branches: [],
    flow: 600,
    partition: { level: "L1", zone: "Z1", discipline: "mechanical" },
  };
  const room101: BimElement = {
    id: asElementId("room-101"),
    kind: "space",
    version: 1,
    authoredRev: {},
    number: "101",
    name: "Room 101",
    levelId: asElementId("lvl-1"),
    bounds: { kind: "outline", outline: [{ x: 0, y: 5000 }, { x: 10000, y: 5000 }, { x: 10000, y: 10000 }, { x: 0, y: 10000 }] },
    origin: { kind: "drawn" },
  };
  const zoneEast: BimElement = {
    id: asElementId("zone-east"),
    kind: "zone",
    version: 1,
    authoredRev: {},
    name: "Zone East",
    purpose: "ventilation",
    spaceIds: [asElementId("room-101")],
    servedBy: asElementId("sys-air-1"),
  };
  const ventRule = makeVentilationRule("rule-vent-zone", "zone", "zone-east", 600);
  const question: BimElement = {
    id: asElementId("q-op-101"),
    kind: "question",
    version: 1,
    authoredRev: {},
    type: "question",
    number: "Q-101",
    text: "Confirm framed opening OP-101 clearance for supply duct passage.",
    askOf: "architect",
    status: "answered",
    anchor: { elementIds: [asElementId("opening-1")] },
  };
  const decision: BimElement = {
    id: asElementId("det-op-101"),
    kind: "determination",
    version: 1,
    authoredRev: {},
    determination: {
      subject: { kind: "element", id: "opening-1" },
      key: "opening.duct_clearance",
      value: true,
      title: "Opening OP-101 duct clearance decision",
      inputs: [],
      reasoning: "Opening OP-101 sized 800x600 mm to clear 400x300 mm supply duct.",
      publicNote: "Approved synthetic clearance basis for OP-101.",
      decidedBy: "Ada Reviewer",
      confidence: "high",
      status: "recorded",
      links: [
        { relation: "resolves", target: { kind: "question", id: "q-op-101" } },
        { relation: "verifies", target: { kind: "rule", id: "rule-vent-zone" } },
      ],
    },
  };
  const viewM1: BimElement = {
    id: asElementId("view-m1"),
    kind: "view",
    version: 1,
    authoredRev: {},
    name: "L1 Mechanical Plan",
    viewType: "floor_plan",
    cropMin: { x: -2000, y: -2000 },
    cropMax: { x: 14000, y: 14000 },
    props: { level: "lvl-1", discipline: "mechanical", linkedElementIds: [asElementId("duct-1"), asElementId("opening-1")] },
  };
  const sheetM101: BimElement = {
    id: asElementId("sheet-m101"),
    kind: "sheet",
    version: 1,
    authoredRev: {},
    number: "M-101",
    title: "Level 1 Mechanical Plan",
    viewIds: [asElementId("view-m1")],
    props: { discipline: "mechanical" },
  };

  const elements: Record<string, BimElement> = {
    "lvl-1": makeLevel("lvl-1"),
    "wall-1": wall,
    "opening-1": opening,
    "sys-air-1": airSystem,
    "duct-1": ductRun,
    "room-101": room101,
    "zone-east": zoneEast,
    "rule-vent-zone": ventRule,
    "q-op-101": question,
    "det-op-101": decision,
    "view-m1": viewM1,
    "sheet-m101": sheetM101,
  };

  const model: ModelState = {
    modelId: "fixture-diagram-2",
    revision: asRevision(1),
    elements: freezeElements(elements),
    connections: [],
    settings: DEFAULT_SETTINGS,
  };

  const initialChangeset: Changeset = {
    revision: asRevision(1),
    baseRevision: 0,
    idempotencyKey: "edit-wall-initial-001",
    actor: ACTOR_AGENT,
    command: { type: "move_wall", wallId: asElementId("wall-1"), delta: { x: 0, y: 0 } },
    elements: [wall],
    readSet: { "wall-1": 1 },
    authored: [],
    intents: [],
    rebased: false,
    committedAt: "2026-12-30T12:00:00.000Z",
  };

  return { model, changesets: [initialChangeset] };
}

describe("Engineering ontology schema, graph queries, change impact and provenance (#1880)", () => {
  it("publishes the versioned ontology table with all 15 predicates, inverses, derivation rules, and Brick/DBO/PROV-O mappings", () => {
    const schema = ontologySchemaTable();
    expect(schema.schemaVersion).toBe(ONTOLOGY_SCHEMA_VERSION);
    expect(schema.exportFormat).toBe(ONTOLOGY_GRAPH_FORMAT);
    expect(schema.nodeTypes).toBe(ONTOLOGY_NODE_TYPES);
    expect(schema.predicates).toBe(ONTOLOGY_PREDICATES);
    expect(schema.predicates.map((p) => p.id)).toEqual([
      "feeds",
      "serves",
      "contains",
      "hosts",
      "passes_through",
      "part_of",
      "measures_at",
      "applies_to",
      "references",
      "answers",
      "cites",
      "shows",
      "performed",
      "generated",
      "includes",
    ]);
    for (const p of schema.predicates) {
      expect(p.direction).toBe("directed");
      expect(p.inverse.length).toBeGreaterThan(0);
      expect(p.domain.length).toBeGreaterThan(0);
      expect(p.range.length).toBeGreaterThan(0);
      expect(p.sourceFields.length).toBeGreaterThan(0);
      expect(["exact", "approximate", "unmapped"]).toContain(p.mappings.brick.fidelity);
      expect(["exact", "approximate", "unmapped"]).toContain(p.mappings.digitalBuildings.fidelity);
      expect(["exact", "approximate", "unmapped"]).toContain(p.mappings.provO.fidelity);
    }
    expect(isValidOntologyExtension("acoustics:attenuates")).toBe(true);
    expect(isValidOntologyExtension("bad name")).toBe(false);
  });

  it("Diagram 1 fixture proves forward and reverse traversal with recorded and derived edge provenance", () => {
    const model = buildDiagram1Fixture();

    const forward = queryOntologyGraph(model, { startIds: ["ahu-1"], direction: "forward" });
    expect(forward.format).toBe(ONTOLOGY_GRAPH_FORMAT);
    expect(forward.ontologyVersion).toBe(ONTOLOGY_SCHEMA_VERSION);
    expect(forward.nodes.map((n) => n.nativeId)).toEqual(expect.arrayContaining(["ahu-1", "vav-2", "zone-east", "room-101"]));
    expect(forward.edges).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ from: "element:ahu-1", predicate: "feeds", to: "element:vav-2", provenance: "recorded" }),
        expect.objectContaining({ from: "element:vav-2", predicate: "serves", to: "element:zone-east", provenance: "recorded" }),
        expect.objectContaining({ from: "element:zone-east", predicate: "contains", to: "element:room-101", provenance: "recorded" }),
      ]),
    );
    // Reverse-only nodes (`sensor-t2`, requirement) are not reached by forward-only traversal from AHU-1.
    expect(forward.nodes.map((n) => n.nativeId)).not.toContain("sensor-t2");

    const reverse = queryOntologyGraph(model, { startIds: ["room-101"], direction: "reverse" });
    expect(reverse.nodes.map((n) => n.nativeId)).toEqual(
      expect.arrayContaining(["room-101", "zone-east", "vav-2", "ahu-1", "sensor-t2"]),
    );
    expect(reverse.edges).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ from: "element:sensor-t2", predicate: "measures_at", to: "element:vav-2", provenance: "recorded" }),
        expect.objectContaining({ predicate: "applies_to", to: "element:room-101", provenance: "derived", rule: "requirements_graph_anchor" }),
      ]),
    );
    const reqNodes = reverse.nodes.filter((n) => n.type === "requirement");
    expect(reqNodes.length).toBeGreaterThan(0);
    expect(reqNodes.every((r) => r.reviewNote === "candidate_for_review")).toBe(true);
  });

  it("Diagram 2 fixture answers wall change impact, provenance, and matches elementCoordinationTrace and coordinationRecordsForSheet", () => {
    const { model, changesets } = buildDiagram2Fixture();
    const report = queryChangeImpact(model, {
      targetIds: ["wall-1"],
      branch: { id: "br-coord", name: "Coordination" },
      changesets,
    });

    expect(report.model).toEqual({
      modelId: "fixture-diagram-2",
      branchId: "br-coord",
      branchName: "Coordination",
      revision: 1,
    });
    expect(report.impact?.affectedOpenings.map((i) => i.nativeId)).toContain("opening-1");
    expect(report.impact?.affectedRuns.map((i) => i.nativeId)).toContain("duct-1");
    expect(report.impact?.affectedSystems.map((i) => i.nativeId)).toContain("sys-air-1");
    expect(report.impact?.affectedZones.map((i) => i.nativeId)).toContain("zone-east");
    expect(report.impact?.affectedSpaces.map((i) => i.nativeId)).toContain("room-101");
    expect(report.impact?.affectedQuestions.map((i) => i.nativeId)).toContain("q-op-101");
    expect(report.impact?.affectedDecisions.map((i) => i.nativeId)).toContain("det-op-101");
    expect(report.impact?.affectedSheets.map((i) => i.nativeId)).toContain("sheet-m101");
    expect(report.impact?.candidateRequirements.length).toBeGreaterThan(0);
    expect(report.impact?.candidateRequirements.every((r) => r.reviewNote === "candidate_for_review")).toBe(true);

    // Check explicit derived vs recorded provenance markings.
    expect(report.edges).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ from: "element:wall-1", predicate: "hosts", to: "element:opening-1", provenance: "recorded" }),
        expect.objectContaining({ from: "element:duct-1", predicate: "passes_through", to: "element:opening-1", provenance: "derived", rule: "exact_opening_void_intersection" }),
        expect.objectContaining({ from: "element:duct-1", predicate: "part_of", to: "element:sys-air-1", provenance: "recorded" }),
        expect.objectContaining({ from: "element:sys-air-1", predicate: "serves", to: "element:zone-east", provenance: "recorded" }),
        expect.objectContaining({ from: "element:q-op-101", predicate: "references", to: "element:opening-1", provenance: "recorded" }),
        expect.objectContaining({ from: "element:det-op-101", predicate: "answers", to: "element:q-op-101", provenance: "recorded" }),
        expect.objectContaining({ from: "element:det-op-101", predicate: "cites", provenance: "derived", rule: "decision_cites_rule_requirement" }),
        expect.objectContaining({ from: "element:sheet-m101", predicate: "shows", to: "element:duct-1", provenance: "derived", rule: "sheet_viewport_or_linked_detail" }),
        expect.objectContaining({ predicate: "performed", provenance: "recorded" }),
        expect.objectContaining({ predicate: "generated", provenance: "recorded" }),
        expect.objectContaining({ predicate: "includes", to: "element:wall-1", provenance: "recorded" }),
      ]),
    );
    // An agent/tool edit never proves human approval.
    const editNode = report.nodes.find((n) => n.type === "edit");
    expect(editNode?.humanApprovalProven).toBe(false);

    // Verify affected sheets and decisions against existing kernel queries (`elementCoordinationTrace` & `coordinationRecordsForSheet`).
    const reachableElemIds = ["wall-1", "opening-1", "duct-1"];
    const trace = elementCoordinationTrace(model, reachableElemIds);
    expect(report.impact?.affectedSheets.map((s) => s.nativeId).sort()).toEqual(
      trace.sheets.map((s) => s.sheetId).sort(),
    );
    expect(report.impact?.affectedQuestions.map((q) => q.nativeId).sort()).toEqual(
      trace.questions.map((q) => q.id).sort(),
    );
    expect(report.impact?.affectedDecisions.map((d) => d.nativeId).sort()).toEqual(
      trace.determinations.map((d) => d.id).sort(),
    );

    const sheetLinks = coordinationRecordsForSheet(model, "sheet-m101");
    expect(sheetLinks).not.toBeNull();
    expect(sheetLinks?.questions.map((q) => q.id)).toContain("q-op-101");
    expect(sheetLinks?.determinations.map((d) => d.id)).toContain("det-op-101");
  });

  it("resolves exact recorded aliases across two models and never guesses from display names", () => {
    const sharedIfc = "2O2Fr$t4X7Zf8NOew3FLOH";
    const modelA: ModelState = {
      ...emptyModel("model-arch"),
      elements: freezeElements({
        "lvl-1": makeLevel("lvl-1"),
        "w-arch-1": {
          id: asElementId("w-arch-1"),
          kind: "wall",
          version: 1,
          authoredRev: {},
          start: { x: 0, y: 0 },
          end: { x: 5000, y: 0 },
          thickness: 200,
          height: 3000,
          wallType: "Shared Wall Name",
          provenance: { ifcGlobalId: sharedIfc },
        },
        "w-name-only-a": {
          id: asElementId("w-name-only-a"),
          kind: "wall",
          version: 1,
          authoredRev: {},
          start: { x: 0, y: 4000 },
          end: { x: 5000, y: 4000 },
          thickness: 200,
          height: 3000,
          wallType: "Identical Display Name",
        },
      }),
    };
    const modelB: ModelState = {
      ...emptyModel("model-coord"),
      elements: freezeElements({
        "lvl-1": makeLevel("lvl-1"),
        "w-coord-99": {
          id: asElementId("w-coord-99"),
          kind: "wall",
          version: 1,
          authoredRev: {},
          start: { x: 0, y: 0 },
          end: { x: 5000, y: 0 },
          thickness: 200,
          height: 3000,
          wallType: "Different Local Name",
          provenance: {
            linkedCopy: { linkId: "arch-link", globalId: sharedIfc, version: "v1", fingerprint: "fp1" },
          },
        },
        "w-name-only-b": {
          id: asElementId("w-name-only-b"),
          kind: "wall",
          version: 1,
          authoredRev: {},
          start: { x: 0, y: 4000 },
          end: { x: 5000, y: 4000 },
          thickness: 200,
          height: 3000,
          wallType: "Identical Display Name",
        },
      }),
    };

    const gA = queryOntologyGraph(modelA, { startIds: [`ifc:${sharedIfc}`] });
    const gB = queryOntologyGraph(modelB, { startIds: [`ifc:${sharedIfc}`] });
    expect(gA.query.resolvedStartNodeIds).toEqual(["element:w-arch-1"]);
    expect(gB.query.resolvedStartNodeIds).toEqual(["element:w-coord-99"]);

    const fullA = queryOntologyGraph(modelA);
    const fullB = queryOntologyGraph(modelB);
    const matches = matchOntologyAliases(fullA, fullB);
    expect(matches).toEqual([
      {
        alias: `ifc:${sharedIfc}`,
        leftModelId: "model-arch",
        leftNodeId: "element:w-arch-1",
        leftNativeId: "w-arch-1",
        rightModelId: "model-coord",
        rightNodeId: "element:w-coord-99",
        rightNativeId: "w-coord-99",
      },
    ]);
  });

  it("handles disconnected equipment without proximity/name guessing, detects cycles, surfaces missing links, and marks unsupported predicates", () => {
    const model: ModelState = {
      modelId: "m-edge-cases",
      revision: asRevision(1),
      elements: freezeElements({
        "lvl-1": makeLevel("lvl-1"),
        "pt-eq": makePartType("pt-eq", "Unit", false),
        // Two disconnected units placed 10 mm apart with matching marks: must NOT guess feeds.
        "eq-lonely-1": makePart("eq-lonely-1", "pt-eq", "lvl-1", "AHU-1", 0, 0),
        "eq-lonely-2": makePart("eq-lonely-2", "pt-eq", "lvl-1", "AHU-1-SUB", 10, 0),
        // Cycle: eq-a -> eq-b -> eq-c -> eq-a.
        "eq-a": makePart("eq-a", "pt-eq", "lvl-1", "PUMP-A", 5000, 0),
        "eq-b": makePart("eq-b", "pt-eq", "lvl-1", "PUMP-B", 6000, 0),
        "eq-c": makePart("eq-c", "pt-eq", "lvl-1", "PUMP-C", 7000, 0),
        "sl-ab": {
          id: asElementId("sl-ab"), kind: "service_link", version: 1, authoredRev: {}, trade: "mechanical", role: "feeder",
          source: { elementId: asElementId("eq-a"), port: "out", positions: [] },
          members: [{ elementId: asElementId("eq-b"), connector: "in" }], description: "A->B",
        },
        "sl-bc": {
          id: asElementId("sl-bc"), kind: "service_link", version: 1, authoredRev: {}, trade: "mechanical", role: "feeder",
          source: { elementId: asElementId("eq-b"), port: "out", positions: [] },
          members: [{ elementId: asElementId("eq-c"), connector: "in" }], description: "B->C",
        },
        "sl-ca": {
          id: asElementId("sl-ca"), kind: "service_link", version: 1, authoredRev: {}, trade: "mechanical", role: "feeder",
          source: { elementId: asElementId("eq-c"), port: "out", positions: [] },
          members: [{ elementId: asElementId("eq-a"), connector: "in" }], description: "C->A",
        },
        // Missing links: wall with opening that no run crosses + zone with no spaces.
        "w-gap": {
          id: asElementId("w-gap"), kind: "wall", version: 1, authoredRev: {},
          start: { x: 0, y: 10000 }, end: { x: 5000, y: 10000 }, thickness: 200, height: 3000, wallType: "W",
        },
        "op-empty": {
          id: asElementId("op-empty"), kind: "opening", version: 1, authoredRev: {},
          openingType: "opening", mark: "OP-EMPTY", hostId: asElementId("w-gap"),
          offset: 2500, width: 600, height: 600, position: { x: 2500, y: 10000 }, values: { "opening.sill_mm": 1500 },
        },
        // Run parallel to wall (100 mm away, never crosses opening): must NOT emit passes_through!
        "sys-1": { id: asElementId("sys-1"), kind: "mep_system", version: 1, authoredRev: {}, name: "Sys 1", systemKind: "supply_air", domain: "duct" },
        "run-near": {
          id: asElementId("run-near"), kind: "run_segment", version: 1, authoredRev: {}, domain: "duct",
          systemId: asElementId("sys-1"), levelId: asElementId("lvl-1"),
          start: { x: 1000, y: 9850, z: 1800 }, end: { x: 4000, y: 9850, z: 1800 },
          size: { shape: "rect", width: 300, height: 200 }, links: {}, branches: [], flow: 0,
        },
      }),
      connections: [
        { id: asConnectionId("c-noop"), a: { elementId: asElementId("eq-lonely-1"), end: "host" }, b: { elementId: asElementId("eq-lonely-2"), end: "branch" } },
      ],
      settings: DEFAULT_SETTINGS,
    };

    const disconnected = queryChangeImpact(model, { targetIds: ["eq-lonely-1"] });
    expect(disconnected.edges).toEqual([]);
    expect(disconnected.impact?.disconnectedTargetIds).toEqual(["element:eq-lonely-1"]);
    expect(disconnected.impact?.missingLinks.some((m) => m.nodeId === "element:eq-lonely-1" && m.expectedPredicate === "feeds")).toBe(true);

    const cyclic = queryOntologyGraph(model, { startIds: ["eq-a"], direction: "forward", predicates: ["feeds"] });
    expect(cyclic.nodes.map((n) => n.nativeId).sort()).toEqual(["eq-a", "eq-b", "eq-c"]);
    expect(cyclic.coverage.cyclesDetected).toBeGreaterThanOrEqual(1);
    expect(cyclic.truncation.truncated).toBe(false);

    const gap = queryChangeImpact(model, { targetIds: ["w-gap"] });
    expect(gap.impact?.affectedRuns).toEqual([]);
    expect(gap.impact?.missingLinks.some((m) => m.nodeId === "element:op-empty" && m.expectedPredicate === "passes_through")).toBe(true);

    const unsupported = queryOntologyGraph(model, {
      startIds: ["w-gap"],
      predicates: ["hosts", "custom:near_to"],
    });
    expect(unsupported.coverage.unsupported).toEqual([
      expect.objectContaining({ predicate: "custom:near_to", status: "unsupported" }),
    ]);
  });

  it("tracks a wall edit followed by undo across geometry, passes_through impact, and changeset provenance", () => {
    const { model: rev1Model, changesets: baseHistory } = buildDiagram2Fixture();
    // Before move: duct-1 passes through opening-1 on wall-1 (y=5000).
    const before = queryChangeImpact(rev1Model, { targetIds: ["wall-1"], changesets: baseHistory });
    expect(before.impact?.affectedRuns.map((r) => r.nativeId)).toContain("duct-1");

    // Edit: move wall-1 north to y=9500 (past duct-1's end at y=8000), breaking passes_through.
    const moveRes = planCommit(
      rev1Model,
      [],
      {
        idempotencyKey: "move-wall-north-001",
        baseRevision: rev1Model.revision,
        actor: ACTOR_HUMAN,
        command: { type: "move_wall", wallId: asElementId("wall-1"), delta: { x: 0, y: 4500 } },
      },
      () => "2026-12-30T12:05:00.000Z",
    );
    expect(moveRes.ok).toBe(true);
    if (!moveRes.ok) return;

    const historyAfterMove = [...baseHistory, moveRes.changeset];
    const afterMove = queryChangeImpact(moveRes.model, { targetIds: ["wall-1"], changesets: historyAfterMove });
    // Moving wall-1 north to y=9500 breaks the exact geometric passes_through edge.
    expect(afterMove.edges.some((e) => e.predicate === "passes_through")).toBe(false);
    expect(afterMove.impact?.missingLinks.some((m) => m.nodeId === "element:opening-1" && m.expectedPredicate === "passes_through")).toBe(true);
    expect(afterMove.nodes.some((n) => n.type === "revision" && n.revision === moveRes.changeset.revision)).toBe(true);

    // Undo the wall edit: wall-1 returns to y=5000, restoring passes_through and 2-hop impact path.
    const undoRes = planCommit(
      moveRes.model,
      [],
      {
        idempotencyKey: "undo-wall-north-002",
        baseRevision: moveRes.model.revision,
        actor: ACTOR_HUMAN,
        command: { type: "undo", revision: moveRes.changeset.revision },
      },
      () => "2026-12-30T12:06:00.000Z",
      [moveRes.changeset],
    );
    expect(undoRes.ok).toBe(true);
    if (!undoRes.ok) return;

    const historyAfterUndo = [...historyAfterMove, undoRes.changeset];
    const afterUndo = queryChangeImpact(undoRes.model, { targetIds: ["wall-1"], changesets: historyAfterUndo });
    expect(afterUndo.edges.some((e) => e.predicate === "passes_through" && e.from === "element:duct-1" && e.to === "element:opening-1")).toBe(true);
    expect(afterUndo.impact?.affectedRuns.find((r) => r.nativeId === "duct-1")?.samplePath.length).toBe(2);
    expect(afterUndo.impact?.affectedSheets.map((s) => s.nativeId)).toContain("sheet-m101");
    expect(afterUndo.nodes.some((n) => n.type === "edit" && n.commandType === "undo")).toBe(true);
    expect(afterUndo.nodes.some((n) => n.type === "revision" && n.revision === undoRes.changeset.revision)).toBe(true);
  });

  it("enforces fail-closed visibility before traversal and never leaks restricted notes, IDs, relationships, counts, or cached data", () => {
    const { model: baseModel, changesets } = buildDiagram2Fixture();
    const secretLegacyNote = "SECRET_INTERNAL_QA_DO_NOT_LEAK_991";
    const firmBSecret = "FIRM_B_CONFIDENTIAL_PRICING_882";
    const restrictedDetId = "det-secret-internal";
    const restrictedQId = "q-secret-internal";

    const elementsWithSecrets = {
      ...baseModel.elements,
      "det-op-101": {
        ...(baseModel.elements["det-op-101"] as Extract<BimElement, { kind: "determination" }>),
        determination: {
          ...(baseModel.elements["det-op-101"] as Extract<BimElement, { kind: "determination" }>).determination,
          privateNote: secretLegacyNote,
          privateNotes: [
            { partyId: "firm-a", text: "FIRM_A_VISIBLE_NOTE" },
            { partyId: "firm-b", text: firmBSecret },
          ],
        },
      },
      [restrictedQId]: {
        id: asElementId(restrictedQId),
        kind: "question" as const,
        version: 1,
        authoredRev: {},
        type: "question",
        number: "Q-SECRET",
        text: "RESTRICTED_QUESTION_BODY_773",
        askOf: "internal",
        status: "open" as const,
        anchor: { elementIds: [asElementId("opening-1")] },
      },
      [restrictedDetId]: {
        id: asElementId(restrictedDetId),
        kind: "determination" as const,
        version: 1,
        authoredRev: {},
        determination: {
          subject: { kind: "element", id: "opening-1" },
          key: "internal.restricted_review",
          value: "hold",
          title: "RESTRICTED_DECISION_TITLE_664",
          inputs: [],
          reasoning: "RESTRICTED_REASONING_555",
          privateNote: secretLegacyNote,
          decidedBy: "Internal Counsel",
          confidence: "high",
          status: "recorded",
          links: [{ relation: "resolves", target: { kind: "question", id: restrictedQId } }],
        },
      },
    };
    const modelWithSecrets: ModelState = {
      ...baseModel,
      elements: freezeElements(elementsWithSecrets),
    };
    const secretChangeset: Changeset = {
      revision: asRevision(2),
      baseRevision: 1,
      idempotencyKey: "secret-det-edit-001",
      actor: { id: "user-secret", name: "Secret Reviewer", kind: "human" },
      command: { type: "move_wall", wallId: asElementId("wall-1"), delta: { x: 0, y: 0 } },
      elements: [elementsWithSecrets[restrictedDetId]!],
      readSet: {},
      authored: [],
      intents: [],
      rebased: false,
      committedAt: "2026-12-30T12:10:00.000Z",
    };

    // 1. Run as privileged admin FIRST to prove no cross-caller cache bleed.
    const privileged = queryChangeImpact(modelWithSecrets, {
      targetIds: ["wall-1"],
      changesets: [...changesets, secretChangeset],
      visibility: { readerPartyId: "*" },
    });
    expect(privileged.impact?.affectedDecisions.map((d) => d.nativeId)).toContain(restrictedDetId);

    // 2. Run as outside caller with restricted records excluded.
    const outside = queryChangeImpact(modelWithSecrets, {
      targetIds: ["wall-1"],
      changesets: [...changesets, secretChangeset],
      visibility: {
        readerPartyId: null,
        restrictedIds: [restrictedDetId, restrictedQId],
      },
    });
    const serialized = JSON.stringify(outside);
    expect(serialized).not.toContain(secretLegacyNote);
    expect(serialized).not.toContain(firmBSecret);
    expect(serialized).not.toContain("FIRM_A_VISIBLE_NOTE");
    expect(serialized).not.toContain(restrictedDetId);
    expect(serialized).not.toContain(restrictedQId);
    expect(serialized).not.toContain("RESTRICTED_QUESTION_BODY_773");
    expect(serialized).not.toContain("RESTRICTED_DECISION_TITLE_664");
    expect(serialized).not.toContain("Secret Reviewer");

    // 3. Counts and structure must match a clean baseline model that never had the restricted records.
    const cleanBaseline = queryChangeImpact(baseModel, {
      targetIds: ["wall-1"],
      changesets,
      visibility: { readerPartyId: null },
    });
    expect(outside.coverage.totalNodes).toBe(cleanBaseline.coverage.totalNodes);
    expect(outside.coverage.totalEdges).toBe(cleanBaseline.coverage.totalEdges);
    expect(outside.paths.length).toBe(cleanBaseline.paths.length);
  });

  it("supports independent consumer parsing (looseObject forward compatibility) and keeps existing model snapshots readable", () => {
    const { model, changesets } = buildDiagram2Fixture();
    const exported = queryChangeImpact(model, { targetIds: ["wall-1"], changesets });
    const wireJson = JSON.stringify({
      ...exported,
      futureProducerField: { note: "forward-compatible extension" },
      nodes: exported.nodes.map((n) => ({ ...n, futureNodeTag: "v2" })),
    });
    const parsed = parseOntologyGraphExport(JSON.parse(wireJson));
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.data.format).toBe(ONTOLOGY_GRAPH_FORMAT);
      expect(parsed.data.impact?.affectedSheets.map((s) => s.nativeId)).toContain("sheet-m101");
      expect((parsed.data as unknown as Record<string, unknown>).futureProducerField).toEqual({
        note: "forward-compatible extension",
      });
    }

    const bad = parseOntologyGraphExport({ format: "wrong/1" });
    expect(bad.ok).toBe(false);

    // Existing saved model files remain readable with zero schema migration required.
    const serializedModelText = JSON.stringify({
      modelId: model.modelId,
      revision: model.revision,
      elements: { ...model.elements },
      connections: [...model.connections],
      settings: model.settings,
    });
    const restored = readModelSnapshot(serializedModelText, "fixture-diagram-2.model.json");
    expect(restored.modelId).toBe(model.modelId);
    expect(restored.revision).toBe(model.revision);
    expect(restored.elements["wall-1"]?.kind).toBe("wall");
  });
});
