// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * A unit whose return opens to the ceiling plenum has no return duct to trace. Its return airflow is the
 * total of the open-necked return grilles in the rooms it serves: 900 + 800 = 1,700 CFM here.
 */
import {
  asElementId, asRevision, DEFAULT_SETTINGS, executeCommand, partNode, withUpgradePolicy,
  type Command, type ModelState, type PartConnector, type PartTypeDefinition,
} from "@permitzip/bim-kernel";
import { RTU_GRAPHS } from "../src/automation/drawings";
import { exhaustByRoom, supplyReview, traceAirflow } from "../src/automation/airflow";
import { sequenceProgramOf } from "../src/sequence/program";

const port = (id: string, systemKind: string, flowDirection: "in" | "out", cfm: number): PartConnector => ({
  id, label: id, domain: "duct", systemKind, flowDirection, flow: cfm,
  position: [0, 0, 0], direction: [0, 0, 1], shape: "round", diameter: 300,
});

const type = (typeName: string, category: PartTypeDefinition["category"], connectors: PartConnector[]): PartTypeDefinition => ({
  familyName: "Synthetic", typeName, category, typeParams: [], typeValues: {}, instanceParams: [], geometry: [{ kind: "box", size: [300, 300, 300], center: [0, 0, 150] }], symbol: [{ kind: "circle", center: [0, 0], radius: 150 }], tagFields: [],
  source: { kind: "builtin", libraryVersion: "test" }, connectors,
});

const unit = type("Unit", "mechanical_equipment", [port("supply", "supply_air", "out", 2000), port("return", "return_air", "in", 1700)]);
const grille = (cfm: number) => type(`Grille ${cfm}`, "air_terminal", [port("neck", "return_air", "in", cfm)]);
// Room A contains the origin, where planned parts store their placeholder coordinates.
const rect = (x: number) => [{ x, y: -1000 }, { x: x + 8000, y: -1000 }, { x: x + 8000, y: 7000 }, { x, y: 7000 }];
const place = (partId: string, typeId: string, partType: PartTypeDefinition, x: number): Command =>
  ({ type: "place_part", partId, typeId, partType, levelId: "L1", position: { x, y: 4000 }, offsetMm: 2700, mark: partId });

function run(start: ModelState, commands: readonly Command[]): ModelState {
  return commands.reduce((model, command) => {
    const result = withUpgradePolicy(() => true, () => executeCommand(model, command));
    if (!result.ok) throw new Error(result.error.message);
    return result.model;
  }, start);
}

const asPlaced = run({ modelId: "plenum-trace", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS }, [
  { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
  { type: "create_space", spaces: ["a", "b", "c"].map((id, i) => ({ spaceId: `sp-${id}`, levelId: "L1", number: `10${i + 1}`, name: `Room ${id}`, ceilingHeightMm: 2700, outline: rect(i * 10_000 - 1000) })) },
  place("rtu", "test:unit@1", unit, 4000),
  place("rg-a", "test:grille-900@1", grille(900), 4000),
  place("rg-b", "test:grille-800@1", grille(800), 14_000),
  // Not served by the unit, so its air is not this unit's.
  place("rg-c", "test:grille-500@1", grille(500), 24_000),
  { type: "create_zone", zoneId: "zone-1", name: "Zone 1", purpose: "thermal", spaceIds: ["sp-a", "sp-b"], servedBy: "rtu" },
]);
const open = run(asPlaced, [
  { type: "set_parameters", id: "rtu", scope: "instance", connectorDispositions: { return: { status: "open_as_designed", reason: "Open to the ceiling plenum" } } },
]);

function review(model: ModelState) {
  const part = model.elements[asElementId("rtu")];
  if (part?.kind !== "part") throw new Error("no unit");
  const trace = traceAirflow(model.elements, part, unit);
  return { ...supplyReview(model.elements, part, unit, trace), reads: trace.reads, returnAir: trace.returnAir };
}

describe("return airflow through a ceiling plenum", () => {
  it("omits a soft-deleted grille type but watches for its restoration", () => {
    const id = asElementId("test:grille-800@1");
    const deleted = { ...open.elements[id]!, deleted: true };
    const model = { ...open, elements: { ...open.elements, [id]: deleted } };
    const { returnCfm, grilles } = review(model);
    expect(returnCfm).toBeCloseTo(900, 6);
    expect(grilles.map(g => g.id)).toEqual(["rg-a"]);
    const flow = RTU_GRAPHS.find(g => g.kind === "mechanical.rtu_flow")!;
    expect(flow.build(model.elements, { roots: ["rtu"] }, { units: "imperial" }).reads).toContain(id);
    expect(sequenceProgramOf(model.elements, "rtu")?.airPath).toContain(id);
    expect(review(open).returnCfm).toBeCloseTo(1700, 6);
  });

  it("adds up the grilles in the rooms the unit serves, and watches them", () => {
    const { returnCfm, grilles, reads } = review(open);
    expect(returnCfm).toBeCloseTo(1700, 6);
    expect(grilles.map((g) => g.id).sort()).toEqual(["rg-a", "rg-b"]);
    for (const id of ["rg-a", "rg-b", "zone-1", "sp-a"]) expect(reads.has(asElementId(id))).toBe(true);
    expect(reads.has(asElementId("rg-c"))).toBe(false);
  });

  it("gives no total for a return port that is only unconnected", () => {
    expect(review(asPlaced).returnCfm).toBeNull();
  });

  it("watches no grilles when the unit serves no rooms", () => {
    const elements = { ...open.elements };
    delete elements["zone-1"];
    const { returnCfm, grilles, returnAir } = review({ ...open, elements });
    expect(returnCfm).toBeNull();
    expect(grilles).toEqual([]);
    expect(returnAir.placementReads).toEqual([]);
  });

  it("gives no total when a second unit serves one of the rooms", () => {
    const shared = run(open, [
      place("rtu-2", "test:unit@1", unit, 16_000),
      { type: "create_zone", zoneId: "zone-2", name: "Zone 2", purpose: "ventilation", spaceIds: ["sp-b"], servedBy: "rtu-2" },
    ]);
    expect(review(shared).returnCfm).toBeNull();
  });

  it("gives no total when a grille's airflow is not known", () => {
    const { flow: _flow, ...neck } = port("neck", "return_air", "in", 0);
    const unknown = run(open, [place("rg-d", "test:grille-open@1", type("Grille open", "air_terminal", [neck]), 6000)]);
    expect(review(unknown).returnCfm).toBeNull();
  });
});

describe("planned grilles in a model with a room at the origin", () => {
  it("removes a grille from the plenum return until it is placed again", () => {
    const planned = run(open, [{ type: "unplace_part", partId: "rg-b" }]);
    const { returnCfm, grilles, returnAir, reads } = review(planned);
    expect(returnCfm).toBeCloseTo(900, 6);
    expect(grilles.map(g => g.id)).toEqual(["rg-a"]);
    expect(reads.has(asElementId("rg-b"))).toBe(false);
    expect(returnAir.terminals.has(asElementId("rg-b"))).toBe(false);
    expect(returnAir.visited.has(partNode(asElementId("rg-b"), "neck"))).toBe(false);

    // Only the grille changes on placement. The graph made before that
    // edit must be able to trigger the drawing update.
    const flow = RTU_GRAPHS.find(g => g.kind === "mechanical.rtu_flow")!;
    const previous = flow.build(planned.elements, { roots: ["rtu"] }, { units: "imperial" });
    expect(previous.reads).not.toContain("rg-c");
    expect(previous.reads).not.toContain("test:grille-800@1");
    // A type-only restoration followed by placement must still wake the original drawing.
    const id = "test:grille-800@1";
    const deleted = { ...planned.elements[id]!, deleted: true };
    const beforeRestore = { ...planned.elements, [id]: deleted };
    const drawing = flow.build(beforeRestore, { roots: ["rtu"] }, { units: "imperial" });
    expect(sequenceProgramOf(beforeRestore, "rtu")?.airPath).not.toContain(id);
    const restored = withUpgradePolicy(() => true, () => executeCommand(planned,
      { type: "place_planned_part", partId: "rg-b", levelId: "L1", position: { x: 14000, y: 4000 } }));
    if (!restored.ok) throw new Error(restored.error.message);
    expect(restored.changedIds).toEqual(["rg-b"]);
    expect(restored.changedIds.filter(id => previous.reads.includes(id))).toEqual(["rg-b"]);
    expect(restored.changedIds.filter(id => drawing.reads.includes(id))).toEqual(["rg-b"]);
    expect(review(restored.model).returnCfm).toBeCloseTo(1700, 6);
  });

  it("reports loose exhaust grilles only in rooms where they are placed", () => {
    const exhaust = type("Exhaust", "air_terminal", [port("neck", "exhaust_air", "out", 200)]);
    const placed = run(open, [place("eg", "test:exhaust@1", exhaust, 14000)]);
    expect(exhaustByRoom(placed.elements).rooms.get(asElementId("sp-b"))?.uncounted).toHaveLength(1);
    const deleted = { ...placed.elements["test:exhaust@1"]!, deleted: true };
    const elements = { ...placed.elements, "test:exhaust@1": deleted };
    expect(exhaustByRoom(elements).rooms.size).toBe(0);
    const { reads, returnAir } = review({ ...placed, elements });
    expect(reads.has(asElementId("test:exhaust@1"))).toBe(false);
    expect(returnAir.placementReads).toEqual([]);
    const planned = run(placed, [{ type: "unplace_part", partId: "eg" }]);
    expect(exhaustByRoom(planned.elements).rooms.size).toBe(0);
    expect(review(planned).returnAir.placementReads).toEqual([]);
  });
});
