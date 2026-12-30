/**
 * @jest-environment node
 *
 * Changing a placed part's type keeps the part: its place, its mark and its
 * feeder. The new type supplies the parameters and the single-line symbol.
 */
import { partTypeProtocolFeatures, commandSchema, withUpgradePolicy, applyChangeset, builtinPartTypes, canonicalJson, executeCommand, partTypeDefinitionSchema, planCommit, type BimElement, type Changeset, type Command, type CommandRequest, type LibraryEntry, type ModelState, type PartTypeDefinition } from "../src";
import { convertRevitType } from "../src/library/revit-convert";
import { createDemoModel } from "@permitzip/bim-pack-mechanical/seed";
import { electricalDiagramGraph } from "@permitzip/bim-pack-electrical";
import type { DiagramNode } from "../src/diagrams/graph";

function findNode(nodes: readonly DiagramNode[], id: string): DiagramNode | undefined {
  for (const node of nodes) {
    if (node.elementId === id) return node;
    const child = findNode(node.children, id);
    if (child) return child;
  }
  return undefined;
}

const NOW = () => "2026-10-19T00:00:00.000Z";

function libraryType(pred: (t: LibraryEntry) => boolean): LibraryEntry {
  const found = builtinPartTypes().find(pred);
  if (!found) throw new Error("starter library is missing a type");
  return found;
}

const DISCONNECT = libraryType((t) => t.id === "builtin:disconnect-fused-60-480@1");
const PANEL = libraryType((t) => t.id === "builtin:panelboard-225-mcb@3");
const TRANSFORMER = libraryType((t) => t.id === "builtin:transformer-75kva@2");
const DIFFUSER = libraryType((t) => t.definition.category === "air_terminal");

let counter = 0;
function request(base: number, command: Command): CommandRequest {
  counter += 1;
  return { idempotencyKey: `priya-${counter}-key`, baseRevision: base, actor: { id: "priya", name: "Priya", kind: "human" }, command, clientSessionId: "tab-priya" };
}

class Model {
  head: ModelState;
  readonly log: Changeset[] = [];
  constructor(start: ModelState) {
    this.head = start;
  }
  ok(command: Command): Changeset {
    const decision = planCommit(this.head, this.log.filter((cs) => cs.revision > this.head.revision), request(this.head.revision, command), NOW, this.log);
    if (!decision.ok) throw new Error(`expected ${command.type} to commit: ${decision.error.message}`);
    expect(canonicalJson(applyChangeset(this.head, decision.changeset))).toBe(canonicalJson(decision.model));
    this.head = decision.model;
    this.log.push(decision.changeset);
    return decision.changeset;
  }
  el(key: string): BimElement {
    const found = this.head.elements[key];
    if (!found) throw new Error(`missing ${key}`);
    return found;
  }
}

function placed(): Model {
  const m = new Model(createDemoModel());
  m.ok({ type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 });
  m.ok({ type: "place_part", partId: "t1", typeId: TRANSFORMER.id, partType: TRANSFORMER.definition, levelId: "lvl-1", position: { x: 0, y: 0 }, mark: "T-1", values: { panel_name: "T-1" } });
  m.ok({
    type: "place_part",
    partId: "p2",
    typeId: DISCONNECT.id,
    partType: { ...DISCONNECT.definition, typeValues: { ...DISCONNECT.definition.typeValues, voltage: 208 } },
    levelId: "lvl-1",
    position: { x: 2400, y: 1200 },
    rotationDeg: 90,
    mark: "P2",
    values: { panel_name: "P2", serves: "Lighting" },
  });
  m.ok({ type: "create_service_link", linkId: "feed-p2", sourceId: "t1", members: [{ elementId: "p2", connector: "line" }] });
  return m;
}

function withoutRevision({ version: _version, authoredRev: _authoredRev, ...values }: BimElement) {
  return values;
}

function modelValues(elements: ModelState["elements"]) {
  return Object.fromEntries(Object.entries(elements).map(([id, element]) => [id, withoutRevision(element)]));
}

describe("set_part_type", () => {
  it("turns a fused disconnect into a main-breaker panelboard and keeps the part", () => {
    const m = placed();
    const before = m.el("p2");
    if (before.kind !== "part") throw new Error("p2 is not a part");
    expect(findNode(electricalDiagramGraph(m.head.elements).roots, "p2")?.kind).toBe("fused_disconnect");
    m.ok({ type: "set_part_type", partIds: ["p2"], typeId: PANEL.id, partType: PANEL.definition, label: "Change P2 to a panelboard" });
    const part = m.el("p2");
    if (part.kind !== "part") throw new Error("p2 is not a part");
    expect(part.typeId).toBe(PANEL.id);
    expect(part.position).toEqual(before.position);
    expect(part.rotationDeg).toBe(90);
    expect(part.mark).toBe("P2");
    expect(part.values.panel_name).toBe("P2");
    expect(part.values.serves).toBeUndefined();
    expect(part.served).toEqual({ feeder: "feed-p2" });
    const link = m.el("feed-p2");
    if (link.kind !== "service_link") throw new Error("feed is not a service link");
    expect(link.members).toEqual([{ elementId: "p2", connector: "feeder" }]);
    expect(link.source.elementId).toBe("t1");
    const node = findNode(electricalDiagramGraph(m.head.elements).roots, "p2");
    expect(node?.kind).toBe("panelboard");
    expect(node?.mainBreaker).toBe(true);
    expect(node?.lines.map((line) => line.text).join(" ")).toMatch(/225A BUS/);
    expect(node?.lines.map((line) => line.text).join(" ")).toMatch(/MCB/);
  });

  it("names the values the new type doesn't take, and says nothing when it takes them all", () => {
    const m = placed();
    const summaryOf = (typeId: string, partType?: LibraryEntry["definition"]) => {
      const done = executeCommand(m.head, { type: "set_part_type", partIds: ["p2"], typeId, ...(partType ? { partType } : {}) });
      if (!done.ok) throw new Error(done.error.message);
      return done.summary;
    };
    // P2 has a panel name, which a panelboard takes, and says what it serves, which it doesn't.
    expect(summaryOf(PANEL.id, PANEL.definition)).toEqual([
      `Changed P2 to ${PANEL.definition.familyName}, ${PANEL.definition.typeName}`,
      "Left out, as the new type doesn't take them: Serves",
    ]);
    expect(summaryOf("disconnect-208", { ...DISCONNECT.definition, typeName: "Another disconnect" })).toEqual([`Changed P2 to ${DISCONNECT.definition.familyName}, Another disconnect`]);
  });

  it("names a value the old type held without declaring it by its label too, once for all parts", () => {
    const m = new Model(createDemoModel());
    m.ok({ type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 });
    const valve = (typeName: string, connectors: PartTypeDefinition["connectors"], instanceParams: PartTypeDefinition["instanceParams"]): PartTypeDefinition => partTypeDefinitionSchema.parse({
      category: "pipe_accessory", familyName: "Valve", typeName, connectors, instanceParams, typeParams: [], typeValues: {}, tagFields: [],
      geometry: [{ kind: "box", center: [0, 0, 50], size: [100, 100, 100] }], symbol: [{ kind: "rect", center: [0, 0], size: [200, 100] }], source: { kind: "builtin", libraryVersion: "test" },
    });
    const powered = valve("Motorized", [{ id: "power", label: "Power", domain: "electrical", systemKind: "power", position: [0, 0, 100], direction: [0, 0, 1], shape: "none" }], [
      { name: "minimum_open", label: "Minimum open", kind: "number" },
      { name: "fails_open", label: "Fails open", kind: "boolean" },
      { name: "note_a", label: "Note", kind: "text" },
      { name: "note_b", label: "Note", kind: "text" },
      { name: "service_tag", label: "   ", kind: "text" },
      { name: "remark", label: "Remark", kind: "text" },
    ]);
    for (const [partId, x] of [["v1", 0], ["v2", 1200]] as const) {
      m.ok({ type: "place_part", partId, typeId: "motorized", partType: powered, levelId: "lvl-1", position: { x, y: 3000 }, mark: partId.toUpperCase(),
        values: { connection_type: "E.05", minimum_open: 0, fails_open: false, note_a: "a", note_b: "b", service_tag: "A-1" } });
    }
    const done = executeCommand(m.head, { type: "set_part_type", partIds: ["v1", "v2"], typeId: "passive", partType: valve("Passive", [], []) });
    if (!done.ok) throw new Error(done.error.message);
    const [, line, ...more] = done.summary ?? [];
    expect(more).toEqual([]);
    expect(line).toMatch(/^Left out, as the new type doesn't take them: /);
    expect(line?.split(": ")[1]?.split(", ").sort()).toEqual(["Connection type", "Fails open", "Minimum open", "Note", "service_tag"]);
  });

  it("refuses a type from another category, and a type the part already is", () => {
    const m = placed();
    m.ok({ type: "set_part_type", partIds: ["p2"], typeId: PANEL.id, partType: PANEL.definition });
    expect(() => m.ok({ type: "set_part_type", partIds: ["p2"], typeId: PANEL.id })).toThrow(/already/);
    expect(() => m.ok({ type: "set_part_type", partIds: ["p2"], typeId: DIFFUSER.id, partType: DIFFUSER.definition })).toThrow(/same category/);
  });

  it("undoes a change that brought in a new type: the part goes back and the new type goes away", () => {
    const m = placed();
    const before = m.head.elements;
    expect(m.head.elements[PANEL.id]).toBeUndefined();
    const change = m.ok({ type: "set_part_type", partIds: ["p2"], typeId: PANEL.id, partType: PANEL.definition });
    expect(m.el(PANEL.id).kind).toBe("part_type");
    m.ok({ type: "undo", revision: change.revision });
    expect(m.head.elements[PANEL.id]).toBeUndefined();
    expect(modelValues(m.head.elements)).toEqual(modelValues(before));
    const was = (id: string) => {
      const element = before[id];
      if (!element) throw new Error(`${id} was not on the model before the change`);
      return element;
    };
    expect(m.el("p2").version).toBeGreaterThan(was("p2").version);
    expect(m.el("feed-p2").version).toBeGreaterThan(was("feed-p2").version);
    for (const [id, element] of Object.entries(before)) {
      if (id !== "p2" && id !== "feed-p2") expect(m.el(id)).toEqual(element);
    }
  });

  it("keeps a type that existed before the change", () => {
    const m = placed();
    m.ok({ type: "place_part", partId: "other-panel", typeId: PANEL.id, partType: PANEL.definition,
      levelId: "lvl-1", position: { x: 4200, y: 1200 }, mark: "P3" });
    const before = m.head.elements;
    const change = m.ok({ type: "set_part_type", partIds: ["p2"], typeId: PANEL.id });
    m.ok({ type: "undo", revision: change.revision });
    expect(modelValues(m.head.elements)).toEqual(modelValues(before));
    expect(m.el(PANEL.id)).toEqual(before[PANEL.id]);
    expect(m.el("other-panel")).toEqual(before["other-panel"]);
  });

  it("refuses to remove an introduced type an unrelated part now uses", () => {
    const m = placed();
    const change = m.ok({ type: "set_part_type", partIds: ["p2"], typeId: PANEL.id, partType: PANEL.definition });
    m.ok({ type: "place_part", partId: "other-panel", typeId: PANEL.id,
      levelId: "lvl-1", position: { x: 4200, y: 1200 }, mark: "P3" });
    const before = canonicalJson(m.head);
    const decision = planCommit(m.head, [], request(m.head.revision, { type: "undo", revision: change.revision }), NOW, m.log);
    expect(decision).toMatchObject({ ok: false, error: {
      code: "undo_refused", elementIds: ["other-panel"], message: expect.stringMatching(/1 other part now uses/),
    } });
    expect(canonicalJson(m.head)).toBe(before);
  });
});

describe("changing type with logical service links", () => {
  const valve: PartTypeDefinition = {
    familyName: "Inline valve", typeName: "First", category: "pipe_accessory",
    typeParams: [], typeValues: {}, instanceParams: [], tagFields: ["mark"],
    source: { kind: "builtin", libraryVersion: "1" },
    geometry: [{ kind: "box", center: [0, 0, 0], size: [500, 200, 200] }],
    symbol: [{ kind: "rect", center: [0, 0], size: [500, 200] }],
    connectors: [-1, 1].map((sign) => ({
      id: sign < 0 ? "in" : "out", label: sign < 0 ? "Inlet" : "Outlet",
      domain: "pipe", systemKind: "chilled_water_supply", shape: "round", diameter: 50.8, role: "passthrough",
      position: [sign * 250, 0, 0], direction: [sign, 0, 0], flowDirection: sign < 0 ? "in" : "out",
    })),
  };
  function connected(definition = valve) {
    const m = placed();
    m.ok({ type: "place_part", partId: "v", typeId: "valve", partType: definition, levelId: "lvl-1", position: { x: 0, y: 3000 }, offsetMm: 1500, mark: "V" });
    for (const [id, sign, source, connector] of [["in", -1, "p2", "controls"], ["out", 1, "t1", "controls_2"]] as const) {
      m.ok({ type: "route_run", idPrefix: id, levelId: "lvl-1", domain: "pipe", size: { shape: "pipe", nominalMm: 50.8, material: "steel" },
        system: { id: "water", name: "Water", kind: "chilled_water_supply" }, elevationMm: 1500,
        points: [{ x: 250 * sign, y: 3000 }, { x: 1500 * sign, y: 3000 }], from: { kind: "part", partId: "v", connectorId: id } });
      m.ok({ type: "create_service_link", adapter: "controls", role: "control_signal",
        linkId: "signal-" + id, sourceId: source, sourcePort: "controls", members: [{ elementId: "v", connector }] });
    }
    return m;
  }
  it.each(["out", "renamed"])("keeps logical members and both routed ends with outlet %s", (outlet) => withUpgradePolicy(() => true, () => {
    const m = connected();
    const before = m.head.elements;
    const connectors = valve.connectors.map(c => c.id === "out" ? { ...c, id: outlet } : c);
    const change = m.ok({ type: "set_part_type", partIds: ["v"], typeId: "new", partType: { ...valve, typeName: "Second", connectors } });
    expect(m.el("v")).toMatchObject({ typeId: "new", served: { controls: "signal-in", controls_2: "signal-out" },
      links: { in: { elementId: "in-s1" }, [outlet]: { elementId: "out-s1" } } });
    expect(m.el("out-s1")).toMatchObject({ links: { start: { elementId: "v", port: outlet } } });
    for (const id of ["signal-in", "signal-out", "p2", "t1"]) expect(m.el(id)).toEqual(before[id]);
    m.ok({ type: "undo", revision: change.revision });
    expect(modelValues(m.head.elements)).toEqual(modelValues(before));
  }));
  it.each(["rename", "remove"])("can %s an unused pipe connector named like a logical member", (action) => withUpgradePolicy(() => true, () => {
    const outlet = valve.connectors[1];
    if (!outlet) throw new Error("Expected the valve outlet");
    const spare: typeof outlet = { ...outlet, id: "controls", label: "Spare", position: [0, 100, 0], direction: [0, 1, 0] };
    const m = connected({ ...valve, connectors: [...valve.connectors, spare] });
    const before = m.head.elements;
    const connectors = action === "remove" ? valve.connectors : [...valve.connectors, { ...spare, id: "aux" }];
    const change = m.ok({ type: "set_part_type", partIds: ["v"], typeId: "new", partType: { ...valve, typeName: "Second", connectors } });
    expect(m.el("v")).toMatchObject({ typeId: "new", served: { controls: "signal-in", controls_2: "signal-out" } });
    for (const id of ["signal-in", "signal-out", "in-s1", "out-s1"]) expect(m.el(id)).toEqual(before[id]);
    m.ok({ type: "undo", revision: change.revision });
    expect(modelValues(m.head.elements)).toEqual(modelValues(before));
  }));
  it.each(["renamed", "controls"])("keeps signal and pipe keys independent when the new pipe port is %s", (outlet) => withUpgradePolicy(() => true, () => {
    const m = connected();
    // Logical adapter keys can match the old or new physical port. Their back-pointers live in different maps.
    m.ok({ type: "create_service_link", adapter: "controls", role: "control_signal", linkId: "extra-signal",
      sourceId: "p2", sourcePort: "other", members: [{ elementId: "v", connector: "out" }] });
    const before = m.head.elements;
    const connectors = valve.connectors.map(c => c.id === "out" ? { ...c, id: outlet } : c);
    const change = m.ok({ type: "set_part_type", partIds: ["v"], typeId: "new", partType: { ...valve, typeName: "Second", connectors } });
    expect(m.el("v")).toMatchObject({ served: { controls: "signal-in", controls_2: "signal-out", out: "extra-signal" },
      links: { in: { elementId: "in-s1" }, [outlet]: { elementId: "out-s1" } } });
    expect(m.el("extra-signal")).toEqual(before["extra-signal"]);
    expect(m.el("out-s1")).toMatchObject({ links: { start: { elementId: "v", port: outlet } } });
    m.ok({ type: "undo", revision: change.revision });
    expect(modelValues(m.head.elements)).toEqual(modelValues(before));
  }));
  it.each([false, true])("still refuses a missing physical outlet without disturbing any link (shared name: %s)", (shared) => withUpgradePolicy(() => true, () => {
    const m = connected();
    if (shared) m.ok({ type: "create_service_link", adapter: "controls", role: "control_signal", linkId: "extra-signal",
      sourceId: "p2", sourcePort: "other", members: [{ elementId: "v", connector: "out" }] });
    const before = canonicalJson(m.head);
    const partType = { ...valve, typeName: "Capped", connectors: valve.connectors.slice(0, 1) };
    expect(() => m.ok({ type: "set_part_type", partIds: ["v"], typeId: "cap", partType })).toThrow(/Outlet.*no pipe connector/);
    expect(canonicalJson(m.head)).toBe(before);
  }));
  it("refuses a real service remap onto an occupied logical service key", () => withUpgradePolicy(() => true, () => {
    const m = placed();
    m.ok({ type: "create_service_link", adapter: "controls", role: "control_signal", linkId: "signal",
      sourceId: "t1", sourcePort: "controls", members: [{ elementId: "p2", connector: "feeder" }] });
    const before = canonicalJson(m.head);
    expect(() => m.ok({ type: "set_part_type", partIds: ["p2"], typeId: PANEL.id, partType: PANEL.definition })).toThrow(/logical connection at feeder/);
    expect(canonicalJson(m.head)).toBe(before);
  }));
  it("keeps the source's logical output while retargeting its real feeder", () => withUpgradePolicy(() => true, () => {
    const m = connected();
    const signal = m.el("signal-in");
    m.ok({ type: "set_part_type", partIds: ["p2"], typeId: PANEL.id, partType: PANEL.definition });
    expect(m.el("signal-in")).toEqual(signal);
    expect(m.el("feed-p2")).toMatchObject({ members: [{ elementId: "p2", connector: "feeder" }] });
  }));
});

describe("connector capacity across type changes and import", () => {
  function connectedPanel() {
    const m = placed();
    m.ok({ type: "set_part_type", partIds: ["p2"], typeId: PANEL.id, partType: PANEL.definition });
    return m;
  }

  function cabinet(count: number) {
    const definition = PANEL.definition;
    const entries = Array.from({ length: count - definition.connectors.length }, (_, i) => ({
      id: "entry" + i, label: "Entry " + i, domain: "electrical", systemKind: "power",
      position: [(i % 12 - 5.5) * 35, (Math.floor(i / 12) - 3.5) * 15, 0],
      direction: [0, 0, -1], shape: "round", diameter: 12, role: "passthrough",
    } as const));
    return { type: "set_part_type", partIds: ["p2"], typeId: "wide", partType: {
      ...definition, connectors: [...definition.connectors, ...entries],
    } };
  }

  it("accepts a 96-port type, keeps the service link and rejects a 97th port", () => {
    const m = connectedPanel();
    withUpgradePolicy((feature) => feature === "parts:extended_connectors", () => m.ok(commandSchema.parse(cabinet(96))));
    const t = m.el("wide");
    expect(t.kind === "part_type" && t.definition.connectors.length).toBe(96);
    expect(m.el("feed-p2")).toMatchObject({ members: [{ elementId: "p2", connector: "feeder" }] });
    expect(commandSchema.safeParse(cabinet(97)).success).toBe(false);
  });

  it("keeps legacy IFC boxes readable and negotiates measured IFC types before saving", () => {
    const m = connectedPanel();
    const feature = "parts:ifc_measured_geometry_1";
    const edit = (boundingBoxGeometry: boolean, reads: boolean) => {
      const definition: PartTypeDefinition = { ...PANEL.definition,
        source: { kind: "ifc", typeName: "Measured", entity: "IfcElectricDistributionBoard", boundingBoxGeometry } };
      expect(partTypeProtocolFeatures(definition).includes(feature)).toBe(!boundingBoxGeometry);
      return withUpgradePolicy((f) => f !== feature || reads, () => planCommit(m.head, [], request(m.head.revision,
        { type: "set_part_type", partIds: ["p2"], typeId: "from-ifc", partType: definition }), NOW));
    };
    expect(edit(true, false).ok).toBe(true);
    const blocked = edit(false, false);
    expect(blocked.ok ? "" : blocked.error.message).toContain("measured IFC");
    expect(edit(false, true).ok).toBe(true);
  });

  it("retains the 24-port write limit on older connections", () => {
    const m = connectedPanel();
    const edit = (n: number) => withUpgradePolicy((feature) => feature !== "parts:extended_connectors",
      () => planCommit(m.head, [], request(m.head.revision, commandSchema.parse(cabinet(n))), NOW));
    expect(edit(24).ok).toBe(true);
    const refused = edit(25);
    expect(refused.ok ? "" : refused.error.message).toContain("24 connectors");
    expect(m.head.elements.wide).toBeUndefined();
  });

  it("accepts 256 solids, refuses a 257th and keeps older connections at 64", () => {
    const solids = (n: number) => ({ type: "set_part_type", partIds: ["p2"], typeId: "many", partType: {
      ...PANEL.definition, geometry: Array.from({ length: n }, (_, i) => ({ kind: "box", center: [0, 0, i * 10 + 5], size: [10, 10, 10] })),
    } });
    const m = connectedPanel();
    const edit = (n: number, extended: boolean) => withUpgradePolicy((feature) => extended || feature !== "parts:extended_geometry",
      () => planCommit(m.head, [], request(m.head.revision, commandSchema.parse(solids(n))), NOW));
    expect(edit(256, true).ok).toBe(true);
    expect(commandSchema.safeParse(solids(257)).success).toBe(false);
    expect(edit(64, false).ok).toBe(true);
    const refused = edit(65, false);
    expect(refused.ok ? "" : refused.error.message).toContain("64 simple solids");
  });

  it("retains a dense pipe manifold on Revit import and reports overflow", () => {
    const converted = convertRevitType({ id: 1, family: "Manifold", category: "Pipe Accessories", typeName: "Test", parameters: [] }, {
      point: [0, 0, 0], connectors: Array.from({ length: 97 }, (_, i) => ({
        domain: "Piping", shape: "Round", radius: 0.05, origin: [i / 4, 0, 0], direction: [0, 0, 1],
      })),
    });
    if (!converted.ok) throw new Error("Manifold import refused");
    expect(converted.definition.connectors).toHaveLength(96);
    expect(converted.definition.connectors.at(-1)?.id).toBe("c96");
    expect(converted.warnings.join(" ")).toContain("96 connectors");
  });
});
