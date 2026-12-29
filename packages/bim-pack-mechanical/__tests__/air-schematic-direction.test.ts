// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type Command, type DiagramNode, type ModelState, type PartConnector, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { airSchematicGraph, layoutAirSchematic } from "../src/diagrams/air-schematic";

type Stream = "exhaust_air" | "outside_air" | "supply_air" | "return_air";

/** The unit is the tree root for both intake and delivery. An inline device forces two separate drawn runs. */
function routed(kind: Stream, port: string, flowDirection?: "in" | "out", paired = false) {
  let model: ModelState = { modelId: "air-arrows", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  function apply(command: Command) {
    const result = withUpgradePolicy(() => true, () => executeCommand(model, command));
    if (!result.ok) throw new Error(result.error.message);
    model = result.model;
  }
  function connector(id: string, facing: 1 | -1, extra: Partial<PartConnector>): PartConnector {
    return { id, label: id, domain: "duct", systemKind: kind, shape: "round", diameter: 200,
      position: [facing * 150, 0, 0], direction: [facing, 0, 0], ...extra };
  }
  function place(id: string, x: number, category: PartTypeDefinition["category"], connectors: PartConnector[]) {
    const typeId = "test." + id;
    const definition: PartTypeDefinition = {
      category, familyName: "Synthetic", typeName: id, connectors, typeParams: [], typeValues: {}, instanceParams: [],
      geometry: [{ kind: "box", center: [0, 0, 0], size: [300, 300, 300] }],
      symbol: [{ kind: "rect", center: [0, 0], size: [300, 300] }], tagFields: ["mark"],
      source: { kind: "builtin", libraryVersion: "test" },
    };
    apply({ type: "save_part_types", label: id, types: [{ typeId, definition }] });
    apply({ type: "place_part", partId: id, typeId, mark: id, levelId: "level", position: { x, y: 0 }, offsetMm: 3000 });
  }
  apply({ type: "create_level", levelId: "level", name: "Level", elevationMm: 0 });
  const ports = [connector(port, 1, { role: "source", flowDirection })];
  if (paired) ports.push(connector("inlet", -1, { role: "source", flowDirection: "in" }));
  place("fan", 0, "mechanical_equipment", ports);
  place("inline", 3000, "duct_accessory", [connector("west", -1, { role: "passthrough" }), connector("east", 1, { role: "passthrough" })]);
  place("terminal", 6000, "air_terminal", [connector("neck", -1, { role: "load", flow: 300 })]);
  const legs: [string, string, string, string][] = [["fan", port, "inline", "west"], ["inline", "east", "terminal", "neck"]];
  if (paired) {
    place("grille", -3000, "air_terminal", [connector("neck", 1, { role: "load", flow: 300 })]);
    legs.push(["fan", "inlet", "grille", "neck"]);
  }
  for (const [a, from, b, to] of legs) {
    apply({ type: "route_run", idPrefix: "run-" + b, levelId: "level", domain: "duct", size: { shape: "round", diameter: 200 },
      system: { id: "stream", kind, name: "Stream" }, insulation: null, points: [],
      from: { kind: "part", partId: a, connectorId: from }, to: { kind: "part", partId: b, connectorId: to } });
  }
  return airSchematicGraph(model.elements);
}

function directions(roots: readonly DiagramNode[], sheetIndex?: number) {
  const { items } = layoutAirSchematic(roots, sheetIndex ? { sheetCount: 2, sheetIndex } : {});
  return items.flatMap(item => {
    if (item.shape !== "polyline" || !item.nodeId?.startsWith("piece:") || item.points.length !== 3) return [];
    const [tail, tip] = item.points;
    return tail && tip ? [Math.sign(tip.x - tail.x)] : [];
  });
}

describe("air schematic flow arrows", () => {
  it.each<[Stream, string, "in" | "out" | undefined, number]>([
    ["exhaust_air", "inlet", "in", -1],
    ["exhaust_air", "out", "out", 1],
    ["exhaust_air", "custom", "out", 1],
    ["exhaust_air", "discharge", "in", -1],
    ["exhaust_air", "outlet", undefined, 1],
    ["exhaust_air", "out", undefined, 1],
    ["outside_air", "oa", "in", -1],
    ["outside_air", "oa", undefined, -1],
    ["outside_air", "oa", "out", 1],
    ["supply_air", "supply", undefined, 1],
    ["return_air", "return", undefined, -1],
  ])("%s root %s (%s) points every drawn run in direction %i", (kind, port, flow, expected) => {
    const { roots, reads } = routed(kind, port, flow);
    expect(roots).toHaveLength(1);
    expect(reads).toContain("test.fan");
    expect(directions(roots)).toEqual([expected, expected]);
    expect(roots[0]?.children[0]?.children[0]?.kind).toBe(kind === "exhaust_air" && expected === 1 ? "discharge" : "terminal");
  });

  it("shows opposite directions at one exhaust fan without counting its airflow twice", () => {
    const { roots } = routed("exhaust_air", "out", "out", true);
    expect(roots).toHaveLength(1);
    expect(directions(roots).sort()).toEqual([-1, 1, 1]);
    expect(roots[0]?.lines[1]?.text).toBe("EA 300 CFM");
  });

  it("preserves discharge direction on both sides of a sheet continuation", () => {
    const { roots } = routed("exhaust_air", "out", "out");
    for (const index of [1, 2]) {
      const arrows = directions(roots, index);
      expect(arrows).toContain(1);
      expect(arrows).not.toContain(-1);
    }
  });
});
