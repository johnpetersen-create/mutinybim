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
});
