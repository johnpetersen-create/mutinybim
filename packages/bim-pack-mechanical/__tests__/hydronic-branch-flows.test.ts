// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * The hydronic schematic prints each branch's own flow. The loops here are routed with commands, so every pipe
 * carries the flow the model derives: a main carries the sum of the coils beyond it.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import {
  asElementId,
  buildSheetSceneFor,
  DEFAULT_SETTINGS,
  executeCommand,
  sceneToSvg,
  sheetProof,
  withUpgradePolicy,
  type Command,
  type ModelState,
  type PartTypeDefinition,
} from "@permitzip/bim-kernel";
import { hydronicSchematicGraph, layoutHydronicSchematic } from "../src/diagrams/hydronic-schematic";

installFirstPartyAddOns();

const SUPPLY = { id: "sys-hws", kind: "heating_water_supply", name: "Heating water supply" } as const;
const RETURN = { id: "sys-hwr", kind: "heating_water_return", name: "Heating water return" } as const;
const PIPE = { shape: "pipe", nominalMm: 50.8, material: "steel" } as const;
/** Heights of the two mains, so neither crosses the other. */
const SUPPLY_Z = 1000;
const RETURN_Z = 1600;

type Facing = "east" | "west" | "south";
const DIRECTION: Record<Facing, [number, number, number]> = { east: [1, 0, 0], west: [-1, 0, 0], south: [0, -1, 0] };

/** A unit with one supply and one return port, both facing the same way. */
function unit(plant: boolean, facing: Facing, gpm?: number): PartTypeDefinition {
  const [dx, dy] = DIRECTION[facing];
  const port = (id: "supply" | "return", z: number): PartTypeDefinition["connectors"][number] => ({
    id,
    label: id,
    domain: "pipe",
    systemKind: id === "supply" ? SUPPLY.kind : RETURN.kind,
    position: [dx * 300, dy * 300, z],
    direction: DIRECTION[facing],
    shape: "round",
    diameter: 50.8,
    flowDirection: plant === (id === "supply") ? "out" : "in",
    ...(gpm === undefined ? {} : { flow: gpm }),
  });
  return {
    familyName: plant ? "Boiler" : "Heating coil",
    typeName: `${facing} ${gpm ?? "unscheduled"}`,
    category: "mechanical_equipment",
    typeParams: [],
    typeValues: {},
    instanceParams: [],
    connectors: [port("supply", SUPPLY_Z), port("return", RETURN_Z)],
    geometry: [{ kind: "box", center: [0, 0, 900], size: [600, 600, 1800] }],
    symbol: [{ kind: "rect", center: [0, 0], size: [600, 600] }],
    tagFields: ["mark"],
    source: { kind: "builtin", libraryVersion: "1.0.0" },
  };
}

interface Unit {
  readonly id: string;
  readonly x: number;
  /** On the main (0) or north of it, on a takeoff. */
  readonly y: number;
  readonly plant?: boolean;
  readonly gpm?: number;
}

/** The first and last units end both mains. Every other unit taps them, without splitting the pipe. */
function loop(units: readonly Unit[], drawing: readonly Command[] = []): ModelState {
  let model: ModelState = { modelId: "hydronic-branches", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const run = (command: Command) => {
    const result = withUpgradePolicy(() => true, () => executeCommand(model, command));
    if (!result.ok) throw new Error(`${command.type}: ${result.error.message}`);
    model = result.model;
  };
  const first = units[0];
  const last = units.at(-1);
  if (!first || !last) throw new Error("A loop needs two units");
  run({ type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 });
  for (const u of units) {
    const facing = u === first ? "east" : u === last ? "west" : "south";
    run({ type: "place_part", partId: u.id, typeId: `type-${u.id}`, partType: unit(u.plant === true, facing, u.gpm), levelId: "lvl-1", position: { x: u.x, y: u.y }, offsetMm: 0, mark: u.id });
  }
  for (const [system, port, elevationMm] of [[SUPPLY, "supply", SUPPLY_Z], [RETURN, "return", RETURN_Z]] as const) {
    const route = { type: "route_run", levelId: "lvl-1", domain: "pipe", size: PIPE, system, elevationMm } as const;
    run({ ...route, idPrefix: `${port}-main`, points: [], from: { kind: "part", partId: first.id, connectorId: port }, to: { kind: "part", partId: last.id, connectorId: port } });
    for (const u of units.slice(1, -1)) {
      run({ ...route, idPrefix: `${port}-${u.id}`, points: [{ x: u.x, y: 0 }], from: { kind: "run_branch", segmentId: `${port}-main-s1` }, to: { kind: "part", partId: u.id, connectorId: port } });
    }
  }
  for (const command of drawing) run(command);
  return model;
}

function apply(model: ModelState, command: Command): ModelState {
  const result = withUpgradePolicy(() => true, () => executeCommand(model, command));
  if (!result.ok) throw new Error(`${command.type}: ${result.error.message}`);
  return result.model;
}

/** The model with one unit's own type changed and its pipes left as they are. */
function withType(model: ModelState, id: string, change: (definition: PartTypeDefinition) => Partial<PartTypeDefinition>): ModelState {
  const type = model.elements[asElementId(`type-${id}`)];
  if (type?.kind !== "part_type") throw new Error(`Missing type of ${id}`);
  return { ...model, elements: { ...model.elements, [type.id]: { ...type, definition: { ...type.definition, ...change(type.definition) } } } };
}
type Port = PartTypeDefinition["connectors"][number];
/** Each port with the flow `flow` gives it, or none. */
const ports = (definition: PartTypeDefinition, flow: (port: Port) => Port["flow"]) => definition.connectors.map(({ flow: old, ...port }): Port => {
  const now = flow(old === undefined ? port : { ...port, flow: old });
  return now === undefined ? port : { ...port, flow: now };
});

/** The model with its schematic on a sheet. */
const sheeted = (model: ModelState): ModelState => ([
  { type: "create_view", viewId: "diagram", name: "Schematic", viewType: "detail", props: { discipline: "mechanical", diagram: { kind: "hydronic_schematic", hints: {} } } },
  { type: "create_sheet", sheetId: "sheet", number: "M-1", name: "Schematic", discipline: "mechanical", group: "Mechanical", sortOrder: 1 },
  { type: "place_viewport", viewportId: "vp", sheetId: "sheet", viewId: "diagram", center: { x: 440, y: 300 } },
] satisfies readonly Command[]).reduce(apply, model);

/** What each pipe path and each box prints, keyed "from > to" and by mark. */
function printed(model: ModelState) {
  const graph = hydronicSchematicGraph(model.elements);
  const edges: Record<string, string | undefined> = {};
  for (const e of graph.edges ?? []) edges[`${e.fromNodeId} > ${e.toNodeId}`] = e.load;
  return { edges, boxes: Object.fromEntries(graph.roots.map((r) => [r.name, r.lines[1]?.text])) };
}

const flowOf = (model: ModelState, id: string) => {
  const pipe = model.elements[asElementId(id)];
  if (pipe?.kind !== "run_segment") throw new Error(`Missing pipe ${id}`);
  return pipe.flow;
};

describe("hydronic schematic branch flows", () => {
  it("prints each coil's own flow on its supply, its return and its box, and the total on the boiler", () => {
    const model = loop([
      { id: "B-1", x: 0, y: 0, plant: true },
      { id: "C-1", x: 4000, y: 3000, gpm: 5 },
      { id: "C-2", x: 8000, y: 3000, gpm: 15 },
      { id: "C-3", x: 12000, y: 0, gpm: 30 },
    ]);
    // The unsplit main ends at C-3 but stores what it carries at the boiler.
    for (const port of ["supply", "return"]) {
      expect(flowOf(model, `${port}-main-s1`)).toBe(50);
      expect(flowOf(model, `${port}-C-1-s1`)).toBe(5);
    }
    expect(printed(model)).toEqual({
      edges: {
        "B-1 > C-1": "5 GPM", "B-1 > C-2": "15 GPM", "B-1 > C-3": "30 GPM",
        "C-1 > B-1": "5 GPM", "C-2 > B-1": "15 GPM", "C-3 > B-1": "30 GPM",
      },
      boxes: { "B-1": "50 GPM", "C-1": "5 GPM", "C-2": "15 GPM", "C-3": "30 GPM" },
    });
  });

  it("prints each end coil's own flow where the boiler joins the middle of the main", () => {
    const model = loop([
      { id: "C-1", x: 0, y: 0, gpm: 5 },
      { id: "B-1", x: 4000, y: 3000, plant: true },
      { id: "C-2", x: 12000, y: 0, gpm: 45 },
    ]);
    expect(printed(model)).toEqual({
      edges: { "B-1 > C-1": "5 GPM", "B-1 > C-2": "45 GPM", "C-1 > B-1": "5 GPM", "C-2 > B-1": "45 GPM" },
      boxes: { "B-1": "50 GPM", "C-1": "5 GPM", "C-2": "45 GPM" },
    });
  });

  it("prints each boiler's own share where boilers of different sizes join one main", () => {
    const model = loop([
      { id: "B-1", x: 0, y: 0, plant: true, gpm: 20 },
      { id: "B-2", x: 4000, y: 3000, plant: true, gpm: 30 },
      { id: "C-1", x: 12000, y: 0, gpm: 50 },
    ]);
    expect(printed(model)).toEqual({
      edges: { "B-1 > C-1": "20 GPM", "B-2 > C-1": "30 GPM", "C-1 > B-1": "20 GPM", "C-1 > B-2": "30 GPM" },
      boxes: { "B-1": "20 GPM", "B-2": "30 GPM", "C-1": "50 GPM" },
    });
  });

  // One coil can draw more than any boiler gives, and even matching totals fit more than one split.
  it.each([
    { name: "two coils", coils: [10, 40] },
    { name: "three coils", coils: [10, 15, 25] },
    { name: "coils that ask for more than the boilers give", coils: [5, 55] },
  ])("leaves the paths blank, not the boxes, where two boilers feed $name", ({ coils }) => {
    const model = loop([
      { id: "B-1", x: 0, y: 0, plant: true, gpm: 20 },
      { id: "B-2", x: 4000, y: 3000, plant: true, gpm: 30 },
      ...coils.map((gpm, i) => ({ id: `C-${i + 1}`, x: 8000 + 4000 * i, y: i === coils.length - 1 ? 0 : 3000, gpm })),
    ]);
    const { edges, boxes } = printed(model);
    expect(Object.keys(edges)).toHaveLength(4 * coils.length);
    expect(Object.values(edges).filter((load) => load !== undefined)).toEqual([]);
    expect(boxes).toEqual({ "B-1": "20 GPM", "B-2": "30 GPM", ...Object.fromEntries(coils.map((gpm, i) => [`C-${i + 1}`, `${gpm} GPM`])) });
  });

  it("prints one flow per unit and keeps every pipe label clear on a shared header", () => {
    const model = loop([
      { id: "B-1", x: 0, y: 0, plant: true, gpm: 20 },
      { id: "B-2", x: 4000, y: 3000, plant: true, gpm: 30 },
      { id: "C-1", x: 8000, y: 3000, gpm: 10 },
      { id: "C-2", x: 12000, y: 0, gpm: 40 },
    ], [
      { type: "create_view", viewId: "diagram", name: "Shared header", viewType: "detail", props: { discipline: "mechanical", diagram: { kind: "hydronic_schematic", hints: {} } } },
      { type: "create_sheet", sheetId: "sheet", number: "M-1", name: "Parallel boilers", discipline: "mechanical", group: "Mechanical", sortOrder: 1 },
      { type: "place_viewport", viewportId: "vp", sheetId: "sheet", viewId: "diagram", center: { x: 440, y: 300 } },
    ]);
    const svg = sceneToSvg(buildSheetSceneFor(model, "sheet", { projectName: "Shared header" })).replace(/\u00a0/g, " ");
    expect(svg.match(/\d+ GPM/g)?.sort()).toEqual(["10 GPM", "20 GPM", "30 GPM", "40 GPM"]);
    expect(sheetProof(model, "sheet").findings).toEqual([]);
    // All four supply paths stay between the two columns, clear of the equipment.
    const graph = hydronicSchematicGraph(model.elements);
    const { items } = layoutHydronicSchematic({ elements: model.elements, graph, roots: graph.roots, hints: {} });
    const supply = (graph.edges ?? []).filter((e) => e.kind === "flow");
    expect(supply).toHaveLength(4);
    const risers = supply.map((edge) => {
      const pipe = items.find((i) => i.shape === "polyline" && i.nodeId === "piece:" + edge.id);
      if (pipe?.shape !== "polyline") throw new Error("Missing supply pipe");
      const xs = pipe.points.map((point) => point.x);
      expect(Math.min(...xs)).toBe(xs[0]);
      expect(Math.max(...xs)).toBe(xs.at(-1));
      const label = items.find((i) => i.shape === "text" && i.nodeId === pipe.nodeId);
      if (label?.shape !== "text") throw new Error("Missing pipe size");
      return { left: xs[1]!, right: xs.at(-2)!, label };
    });
    for (const { label } of risers) {
      expect(label.at.x).toBeGreaterThan(Math.max(...risers.map((r) => r.left)));
      expect(label.at.x + label.widthMm).toBeLessThan(Math.min(...risers.map((r) => r.right)));
    }
  });

  it("withholds branch shares for a single coil when boiler schedules do not balance", () => {
    const model = loop([
      { id: "B-1", x: 0, y: 0, plant: true, gpm: 20 },
      { id: "B-2", x: 4000, y: 3000, plant: true, gpm: 30 },
      { id: "C-1", x: 12000, y: 0, gpm: 45 },
    ]);
    expect(printed(model)).toStrictEqual({
      boxes: { "B-1": "20 GPM", "B-2": "30 GPM", "C-1": "45 GPM" },
      edges: { "B-1 > C-1": undefined, "B-2 > C-1": undefined, "C-1 > B-1": undefined, "C-1 > B-2": undefined },
    });
  });

  it("does not infer a zero share for an unscheduled boiler when another matches the coil", () => {
    const model = loop([
      { id: "B-1", x: 0, y: 0, plant: true, gpm: 20 },
      { id: "B-2", x: 4000, y: 3000, plant: true },
      { id: "C-1", x: 12000, y: 0, gpm: 20 },
    ]);
    expect(printed(model)).toStrictEqual({
      boxes: { "B-1": "20 GPM", "B-2": undefined, "C-1": "20 GPM" },
      edges: { "B-1 > C-1": undefined, "B-2 > C-1": undefined, "C-1 > B-1": undefined, "C-1 > B-2": undefined },
    });
  });

  it("leaves a coil with no scheduled flow blank instead of printing the main's flow", () => {
    const model = loop([
      { id: "B-1", x: 0, y: 0, plant: true },
      { id: "C-1", x: 4000, y: 3000 },
      { id: "C-2", x: 12000, y: 0, gpm: 45 },
    ]);
    expect(printed(model)).toEqual({
      edges: { "B-1 > C-1": undefined, "B-1 > C-2": "45 GPM", "C-1 > B-1": undefined, "C-2 > B-1": "45 GPM" },
      boxes: { "B-1": "45 GPM", "C-1": undefined, "C-2": "45 GPM" },
    });
  });

  it("reads the coils' scheduled flows while the pipes carry none yet", () => {
    const model = loop([
      { id: "B-1", x: 0, y: 0, plant: true },
      { id: "C-1", x: 4000, y: 3000, gpm: 5 },
      { id: "C-2", x: 12000, y: 0, gpm: 45 },
    ]);
    const elements = Object.fromEntries(Object.entries(model.elements).map(([id, el]) => [id, el.kind === "run_segment" ? { ...el, flow: 0 } : el]));
    const { edges, boxes } = printed({ ...model, elements });
    expect(edges).toEqual({ "B-1 > C-1": "5 GPM", "B-1 > C-2": "45 GPM", "C-1 > B-1": "5 GPM", "C-2 > B-1": "45 GPM" });
    expect(boxes).toEqual({ "B-1": "50 GPM", "C-1": "5 GPM", "C-2": "45 GPM" });
  });

  describe("a formula that can't be worked out", () => {
    const BLANK = "blank";
    /** What prints, with a blank path told from a missing one and every line under a unit. */
    const shown = ({ elements }: ModelState) => {
      const { edges = [], roots } = hydronicSchematicGraph(elements);
      return {
        edges: Object.fromEntries(edges.map((e) => [`${e.fromNodeId} > ${e.toNodeId}`, e.load || BLANK])),
        boxes: Object.fromEntries(roots.map((r) => [r.name, r.lines.slice(1).map((l) => l.text).join(" / ")])),
      };
    };
    /** 100 / n, where n is 0, beside the type's own parameters. */
    const broken = (...names: string[]): Pick<PartTypeDefinition, "typeParams" | "typeValues"> => ({
      typeParams: [{ name: "n", label: "Count", kind: "number" }, ...names.map((name) => ({ name, label: name, kind: "number" as const, formula: "100 / n" }))],
      typeValues: { n: 0 },
    });
    const FAILS = { formula: "100 / n" };
    const AIR: Port = { id: "sa", label: "SA", domain: "duct", systemKind: "supply_air", position: [0, 300, 900], direction: [0, 1, 0], shape: "round", diameter: 200, flowDirection: "out" };
    const failingFlowAnd = (...names: string[]) => (d: PartTypeDefinition) => ({ ...broken(...names), connectors: ports(d, () => FAILS) });
    const failingFlow = failingFlowAnd();
    const boilerAndTwoCoils = () => loop([{ id: "B-1", x: 0, y: 0, plant: true }, { id: "C-1", x: 4000, y: 3000, gpm: 5 }, { id: "C-2", x: 12000, y: 0, gpm: 45 }]);
    /** Every path is still drawn, and none says how much: the pipes store 5 and 50 GPM. */
    const C1_FAILED = {
      edges: { "B-1 > C-1": BLANK, "B-1 > C-2": BLANK, "C-1 > B-1": BLANK, "C-2 > B-1": BLANK },
      boxes: { "B-1": "FLOW UNKNOWN", "C-1": "FIX FORMULA", "C-2": "FLOW UNKNOWN" },
    };

    it.each<{ name: string; change: (d: PartTypeDefinition) => Partial<PartTypeDefinition> }>([
      { name: "a port's flow", change: failingFlow },
      { name: "a parameter a port reads", change: (d) => ({ ...broken("rated"), connectors: ports(d, () => ({ param: "rated" })) }) },
      { name: "a port's size", change: (d) => ({ ...broken(), connectors: d.connectors.map((c) => ({ ...c, diameter: FAILS })) }) },
      { name: "an air handler's heating_gpm", change: (d) => ({ ...broken("heating_gpm"), connectors: [...ports(d, () => undefined), AIR] }) },
      { name: "a coil's gpm", change: (d) => ({ ...broken("gpm"), connectors: ports(d, () => undefined) }) },
    ])("draws every unit and path without a flow, and says which to check, when $name fails", ({ change }) => {
      expect(shown(withType(boilerAndTwoCoils(), "C-1", change))).toStrictEqual(C1_FAILED);
    });

    it("draws a unit the pipes reach, whatever its category", () => {
      expect(shown(withType(boilerAndTwoCoils(), "C-1", (d) => ({ ...failingFlow(d), category: "plumbing_fixture" })))).toStrictEqual(C1_FAILED);
    });

    it("withholds stored totals when the scheduled design flow fails, including on a hidden branch", () => {
      const normal = sheeted(boilerAndTwoCoils());
      const model = withType(normal, "C-1", d => ({ ...broken("design_gpm"), connectors: ports(d, () => undefined) }));
      expect(flowOf(model, "supply-main-s1")).toBe(50);
      const before = JSON.stringify(model);
      expect(shown(model)).toStrictEqual(C1_FAILED);
      const hidden = hydronicSchematicGraph(model.elements, { hidden: ["C-1"] });
      expect(hidden.roots.map(r => r.lines[1]?.text)).toStrictEqual(["FLOW UNKNOWN", "FLOW UNKNOWN"]);
      expect(hidden.reads).toContain("type-C-1");
      const svg = sceneToSvg(buildSheetSceneFor(model, "sheet", { projectName: "Stale total" }));
      expect(svg.replace(/\u00a0/g, " ")).toContain("FIX FORMULA");
      expect(svg).not.toContain("GPM");
      expect(sheetProof(model, "sheet").findings).toStrictEqual([]);
      expect(JSON.stringify(model)).toBe(before);
      const repaired = withType(model, "C-1", () => ({ typeValues: { n: 20 } }));
      expect(shown(repaired)).toStrictEqual(shown(normal));
    });

    it("withholds stored totals when the unit whose scheduled flow fails is left off as a control", () => {
      const model = withType(boilerAndTwoCoils(), "C-1", (d) => {
        const failing = broken("design_gpm");
        return { ...failing, typeParams: [...failing.typeParams, { name: "hydronic_role", label: "Role", kind: "text" as const }], typeValues: { ...failing.typeValues, hydronic_role: "controls" }, connectors: ports(d, (p) => p.flow) };
      });
      const graph = hydronicSchematicGraph(model.elements, { showControls: false });
      expect(graph.roots.map((r) => [r.name, r.lines[1]?.text])).toStrictEqual([["B-1", "FLOW UNKNOWN"], ["C-2", "FLOW UNKNOWN"]]);
      expect(graph.reads).toContain("type-C-1");
    });

    it.each(["gpm", "design_gpm", "heating_btuh"].flatMap((name) => [[name, []], [name, ["C-1"]]] as [string, string[]][]))("draws a unit whose stored pipes outlive its ports when %s fails (hidden: %j)", (name, hidden) => {
      const model = withType(boilerAndTwoCoils(), "C-1", () => ({ ...broken(name), connectors: [] }));
      const { roots } = hydronicSchematicGraph(model.elements, { hidden });
      const lines = Object.fromEntries(roots.map((r) => [r.name, r.lines[1]?.text]));
      // A rating the drawing never reads leaves the other units' flows alone.
      const others = name === "heating_btuh" && hidden.length ? { "B-1": "50 GPM", "C-2": "45 GPM" } : { "B-1": "FLOW UNKNOWN", "C-2": "FLOW UNKNOWN" };
      expect(lines).toEqual({ ...others, ...(hidden.length ? {} : { "C-1": name === "heating_btuh" ? "HEATING UNKNOWN" : "FIX FORMULA" }) });
    });

    it.each([
      ["domestic_cold_water", {}],
      ["chilled_water_supply", { systemKinds: [SUPPLY.kind, RETURN.kind] }],
    ])("draws past a damaged pipe of a %s system it leaves out", (systemKind, hints) => {
      const model = withType(boilerAndTwoCoils(), "C-1", failingFlow);
      const pipe = model.elements[asElementId("supply-main-s1")];
      const system = model.elements[asElementId(SUPPLY.id)];
      if (pipe?.kind !== "run_segment" || system?.kind !== "mep_system") throw new Error("Missing pipe");
      // Its start says a port, but not of what.
      const other = { ...pipe, id: asElementId("cw-s1"), systemId: asElementId("sys-cw"), links: { ...pipe.links, start: { port: "end" } } } as unknown as typeof pipe;
      const water = { ...system, id: asElementId("sys-cw"), systemKind } as typeof system;
      const { roots } = hydronicSchematicGraph({ ...model.elements, [water.id]: water, [other.id]: other }, hints);
      expect(Object.fromEntries(roots.map((r) => [r.name, r.lines[1]?.text]))).toStrictEqual(C1_FAILED.boxes);
    });

    it("draws when a pipe named after a unit's port reaches that unit, left off as a control", () => {
      const model = withType(boilerAndTwoCoils(), "C-1", () => ({
        ...broken("design_gpm"), typeParams: [...broken("design_gpm").typeParams, { name: "hydronic_role", label: "Role", kind: "text" as const }], typeValues: { n: 0, hydronic_role: "controls" }, connectors: [],
      }));
      const pipe = model.elements[asElementId("supply-main-s1")];
      if (pipe?.kind !== "run_segment") throw new Error("Missing pipe");
      const units = Object.fromEntries(Object.entries(model.elements).filter(([, el]) => el.kind !== "run_segment" && el.kind !== "run_fitting"));
      const named = { ...pipe, id: asElementId("C-1#supply-s1"), links: {} };
      expect(hydronicSchematicGraph({ ...units, [named.id]: named }, { showControls: false }).roots.map((r) => r.name)).toStrictEqual(["B-1", "C-2"]);
    });

    it("never gives a unit whose type is missing the values of a repaired one", () => {
      const model = withType(boilerAndTwoCoils(), "C-1", () => {
        const failing = broken("design_gpm");
        return { ...failing, typeParams: [...failing.typeParams, { name: "heating_btuh", label: "Heating", kind: "number" as const }], typeValues: { ...failing.typeValues, heating_btuh: 50000 } };
      });
      const lost = model.elements[asElementId("C-2")];
      if (lost?.kind !== "part") throw new Error("Missing unit");
      const { roots } = hydronicSchematicGraph({ ...model.elements, "C-2": { ...lost, typeId: asElementId("type-C-1:C-1") } });
      expect(roots.find((r) => r.name === "C-1")?.lines.map((l) => l.text).join()).toContain("50 MBH");
      expect(JSON.stringify(roots.find((r) => r.id === "C-2")?.lines)).not.toContain("MBH");
    });

    it("draws when several units without ports have a failed flow", () => {
      const lost = () => ({ ...broken("gpm"), connectors: [] });
      const model = withType(withType(boilerAndTwoCoils(), "C-1", lost), "C-2", lost);
      for (const hints of [{}, { hidden: [RETURN.id] }, { hidden: [SUPPLY.id, "C-2"] }]) {
        const { roots } = hydronicSchematicGraph(model.elements, hints);
        expect(roots.map((r) => r.name)).toContain("B-1");
        expect(JSON.stringify(roots)).not.toContain("GPM");
      }
    });

    it("keeps every path's service and pipe size", () => {
      const labels = (m: ModelState) => hydronicSchematicGraph(m.elements).edges?.map((e) => [e.id, e.label, e.kind]);
      expect(labels(boilerAndTwoCoils())?.[0]?.[1]).toMatch(/\d/);
      expect(labels(withType(boilerAndTwoCoils(), "C-1", failingFlow))).toStrictEqual(labels(boilerAndTwoCoils()));
    });

    it("keeps the ratings that work out and says which don't", () => {
      const model = withType(boilerAndTwoCoils(), "C-1", () => broken("cooling_tons", "heating_btuh", "head_ft", "motor_hp"));
      const rated = withType(model, "B-1", () => ({ typeParams: [{ name: "heating_btuh", label: "Heating", kind: "number" }], typeValues: { heating_btuh: 800_000 } }));
      expect(shown(rated).boxes).toStrictEqual({
        "B-1": "800 MBH / FLOW UNKNOWN",
        "C-1": "FLOW UNKNOWN / COOLING UNKNOWN / HEATING UNKNOWN / HEAD UNKNOWN / MOTOR HP UNKNOWN",
        "C-2": "FLOW UNKNOWN",
      });
      expect(shown(withType(model, "C-1", failingFlowAnd("head_ft"))).boxes["C-1"]).toBe("FIX FORMULA / HEAD UNKNOWN");
    });

    it("reads each part's own values where two share a type, and names only elements in the model", () => {
      const model = boilerAndTwoCoils();
      const [one, two] = ["C-1", "C-2"].map((id) => model.elements[asElementId(id)]);
      const type = model.elements[asElementId("type-C-2")];
      if (one?.kind !== "part" || two?.kind !== "part" || type?.kind !== "part_type") throw new Error("Missing coils");
      const shared = { ...type, definition: { ...type.definition, instanceParams: [{ name: "n", label: "Count", kind: "number" as const }], connectors: ports(type.definition, () => ({ formula: "90 / n" })) } };
      const elements = { ...model.elements, [type.id]: shared, [one.id]: { ...one, typeId: type.id, values: { n: 0 } }, [two.id]: { ...two, values: { n: 2 } } };
      expect(shown({ ...model, elements })).toStrictEqual(C1_FAILED);
      const { reads } = hydronicSchematicGraph(elements);
      expect(reads).toContain("type-C-2");
      expect(reads.filter((id) => !(id in elements))).toStrictEqual([]);
    });

    it("keeps a part whose id is the one a repaired type would get", () => {
      const model = apply(boilerAndTwoCoils(), { type: "place_part", partId: "type-C-1:C-1", typeId: "type-C-9", partType: unit(false, "east", 9), levelId: "lvl-1", position: { x: 0, y: 20000 }, offsetMm: 0, mark: "C-9" });
      expect(shown(withType(model, "C-1", failingFlow))).toStrictEqual({ ...C1_FAILED, boxes: { ...C1_FAILED.boxes, "C-9": "FLOW UNKNOWN" } });
    });

    it("depends on a hidden coil that stops the flows", () => {
      const damaged = withType(boilerAndTwoCoils(), "C-1", failingFlow);
      const graph = hydronicSchematicGraph(damaged.elements, { hidden: ["C-1"] });
      expect(graph.roots.map((r) => [r.name, r.lines[1]?.text])).toStrictEqual([["B-1", "FLOW UNKNOWN"], ["C-2", "FLOW UNKNOWN"]]);
      expect(graph.reads).toEqual(expect.arrayContaining(["C-1", "type-C-1"]));
    });

    it("gives no flow on a service link either", () => {
      const units: readonly Command[] = [
        { type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 },
        { type: "place_part", partId: "B-1", typeId: "type-B-1", partType: unit(true, "east", 80), levelId: "lvl-1", position: { x: 0, y: 0 }, offsetMm: 0, mark: "B-1" },
        { type: "place_part", partId: "C-1", typeId: "type-C-1", partType: unit(false, "west", 45), levelId: "lvl-1", position: { x: 9000, y: 0 }, offsetMm: 0, mark: "C-1" },
        { type: "create_service_link", linkId: "serves", adapter: "mechanical", sourceId: "B-1", sourcePort: "supply", members: [{ elementId: "C-1", connector: "supply" }], design: { mechanical: { flowGpm: 45 } } } as unknown as Command,
      ];
      const model = units.reduce(apply, { modelId: "linked", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS });
      expect(shown(model)).toStrictEqual({ edges: { "B-1 > C-1": "45 GPM" }, boxes: { "B-1": "80 GPM", "C-1": "45 GPM" } });
      expect(shown(withType(model, "C-1", failingFlow))).toStrictEqual({ edges: { "B-1 > C-1": BLANK }, boxes: { "B-1": "FLOW UNKNOWN", "C-1": "FIX FORMULA" } });
    });

    it("draws a controller whose voltage fails", () => {
      const controller: PartTypeDefinition = { ...unit(true, "east"), connectors: [{ id: "power", label: "Power", domain: "electrical", systemKind: "power", position: [0, 0, 0], direction: [0, 0, 1], shape: "round", diameter: 20, voltage: 120 } as Port] };
      const model = [
        { type: "place_part", partId: "DDC-1", typeId: "type-DDC-1", partType: controller, levelId: "lvl-1", position: { x: 0, y: 20000 }, offsetMm: 0, mark: "DDC-1" } as Command,
        { type: "create_service_link", linkId: "controls", adapter: "controls", sourceId: "DDC-1", sourcePort: "power", members: [{ elementId: "B-1", connector: "supply" }] } as unknown as Command,
      ].reduce(apply, boilerAndTwoCoils());
      const damaged = withType(model, "DDC-1", (d) => ({ ...broken(), connectors: d.connectors.map((c) => ({ ...c, voltage: FAILS })) }));
      expect(shown(damaged).boxes).toStrictEqual({ "B-1": "FLOW UNKNOWN", "C-1": "FLOW UNKNOWN", "C-2": "FLOW UNKNOWN", "DDC-1": "FIX FORMULA" });
    });

    it("doesn't ask for a second fix where a port only reads the failed rating", () => {
      const power = { id: "power", label: "Power", domain: "electrical", systemKind: "power", position: [0, 0, 0], direction: [0, 0, 1], shape: "round", diameter: 20, motorHp: { param: "motor_hp" } } as Port;
      const model = withType(boilerAndTwoCoils(), "C-1", (d) => ({ ...broken("motor_hp"), connectors: [...d.connectors, power] }));
      expect(shown(model).boxes["C-1"]).toBe("FLOW UNKNOWN / MOTOR HP UNKNOWN");
    });

    it("asks for a fix where the failed rating isn't the one that prints", () => {
      const model = withType(boilerAndTwoCoils(), "C-1", () => {
        const { typeParams, typeValues } = broken("capacity_btuh");
        return { typeParams: [...typeParams, { name: "heating_btuh", label: "Heating", kind: "number" }], typeValues: { ...typeValues, heating_btuh: 800_000 } };
      });
      expect(shown(withType(model, "C-2", failingFlow)).boxes["C-1"]).toBe("800 MBH / FIX FORMULA");
    });

    it("depends on a hidden system whose coil's formula fails", () => {
      const damaged = withType(boilerAndTwoCoils(), "C-1", failingFlow).elements;
      const systems = Object.values(damaged).filter((el) => el.kind === "mep_system").map((el) => el.id);
      const { reads } = hydronicSchematicGraph(damaged, { hidden: systems });
      const pipes = Object.values(damaged).filter((el) => el.kind === "run_segment").map((el) => el.id);
      expect(systems.length).toBeGreaterThan(0);
      // The sound units' types too.
      expect(reads).toEqual(expect.arrayContaining([...systems, ...pipes, "type-B-1", "type-C-1", "type-C-2"]));
    });

    it("draws a boiler section with no ports", () => {
      const section = { ...unit(true, "east"), ...broken("heating_btuh"), connectors: [], sections: [{ id: "burner", name: "Burner", role: "boiler", order: 0 }] } as PartTypeDefinition;
      const place: Command = { type: "place_part", partId: "B-9", typeId: "type-B-9", partType: section, levelId: "lvl-1", position: { x: 0, y: 20000 }, offsetMm: 0, mark: "B-9" };
      expect(shown(apply(boilerAndTwoCoils(), place)).boxes).toStrictEqual({ "B-1": "FLOW UNKNOWN", "C-1": "FLOW UNKNOWN", "C-2": "FLOW UNKNOWN", "B-9": "HEATING UNKNOWN" });
    });

    it("isn't recovered from where every formula it reads works out, and then leaves lights alone", () => {
      let evaluated = 0;
      const counted = { name: "width", label: "Width", kind: "number" as const, get formula() { evaluated += 1; return "n + 1"; } };
      const wide = { typeParams: [...broken().typeParams, counted], typeValues: { n: 1 } };
      const sound = withType(boilerAndTwoCoils(), "C-2", () => wide);
      const light: PartTypeDefinition = { ...unit(false, "east"), category: "lighting_fixture", connectors: [] };
      const lit = withType(apply(boilerAndTwoCoils(), { type: "place_part", partId: "L-1", typeId: "type-L-1", partType: light, levelId: "lvl-1", position: { x: 0, y: 20000 }, offsetMm: 0, mark: "L-1" }), "L-1", () => wide);
      evaluated = 0;
      expect(shown(sound)).toStrictEqual(shown(boilerAndTwoCoils()));
      expect(shown(withType(lit, "C-1", failingFlow))).toStrictEqual(C1_FAILED);
      expect(evaluated).toBe(0);
      shown(withType(sound, "C-1", failingFlow));
      expect(evaluated).toBeGreaterThan(0);
    });

    it("passes on any other error", () => {
      const model = boilerAndTwoCoils();
      // Once only, so a second build would hide it.
      let thrown = false;
      const elements = new Proxy(model.elements, { get: (all, id) => { if (id === "type-C-1" && !thrown) { thrown = true; throw new TypeError("Not a formula"); } return Reflect.get(all, id) as unknown; } });
      expect(() => hydronicSchematicGraph(elements)).toThrow("Not a formula");
    });

    it.each<{ name: string; failed: string[]; good: Record<string, number> }>([
      { name: "a failed motor_hp", failed: ["motor_hp"], good: { heating_btuh: 800_000, head_ft: 40 } },
      { name: "every rating failed", failed: ["cooling_tons", "heating_btuh", "head_ft", "motor_hp"], good: {} },
    ])("keeps the labels clear of the next column with $name", ({ failed, good }) => {
      const rated = (flowFails: boolean) => (d: PartTypeDefinition): Partial<PartTypeDefinition> => ({
        typeParams: [...broken(...failed).typeParams, ...Object.keys(good).map((name) => ({ name, label: name, kind: "number" as const }))], typeValues: { n: 0, ...good }, ...(flowFails ? { connectors: ports(d, () => FAILS) } : {}),
      });
      for (const flowFails of [false, true]) {
        const model = ["B-1", "C-1", "C-2"].reduce((m, id) => withType(m, id, rated(flowFails)), sheeted(boilerAndTwoCoils()));
        expect(sheetProof(model, "sheet").findings).toStrictEqual([]);
      }
    });

    it("prints on a sheet", () => {
      // The formula fails on a sheet that is already there: an edit works out every pipe again, and that stops at it.
      const damaged = withType(sheeted(boilerAndTwoCoils()), "C-1", failingFlow);
      const svg = sceneToSvg(buildSheetSceneFor(damaged, "sheet", { projectName: "Damaged" })).replace(/\u00a0/g, " ");
      expect(svg.match(/FIX FORMULA|FLOW UNKNOWN|\d+ GPM/g)?.sort()).toStrictEqual(["FIX FORMULA", "FLOW UNKNOWN", "FLOW UNKNOWN"]);
      expect(sheetProof(damaged, "sheet").findings).toStrictEqual([]);
    });
  });
});
