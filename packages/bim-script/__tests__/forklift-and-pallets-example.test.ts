/** @jest-environment node */
// The example's truck lifts the example's pallets by the check a walk asks, wherever it is told to stand.
import { asRevision, DEFAULT_SETTINGS, elementsOfKind, executeCommand, forkLoadOf, partTypeDefinitionSchema, partTypeIssues, setPartMeshProvider, withUpgradePolicy, type Command, type LoadPlace, type ModelState } from "@permitzip/bim-kernel";
import { MeshCache } from "@permitzip/bim-geometry";
import { openDrive } from "@permitzip/bim-moves";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { nodeManifoldEngine } from "../../bim-geometry/testing/node-manifold";
import example from "../examples/forklift-and-pallets";
import { runScript, searchReference, sliceModel } from "../src";
import { must } from "./support/record-part";

const EMPTY: ModelState = { modelId: "forklift", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
const apply = (model: ModelState, commands: readonly Command[]) => commands.reduce((at, command) => {
  const result = withUpgradePolicy(() => true, () => executeCommand(at, command));
  if (!result.ok) throw new Error(`${command.type}: ${result.error.message}`);
  return result.model;
}, model);
/** What a host fills in for whatever nobody says. */
const DEFAULTS = Object.fromEntries(Object.entries(example.manifest.parameters).flatMap(([name, p]) => ("default" in p && p.default !== undefined ? [[name, p.default]] : [])));
const run = async (model: ModelState, said: Record<string, string | number> = {}) => {
  const values = { ...DEFAULTS, ...said };
  const out = await runScript(example, { slice: sliceModel(model, example.manifest.reads, [], SERVER_FEATURES), values, scriptHash: "sha256:forklift" });
  if (out.kind !== "edits") throw new Error(JSON.stringify(out));
  return { report: out.report ?? [], model: apply(model, out.batches.flatMap((b) => ("commands" in b ? (b.commands as readonly Command[]) : [b as unknown as Command]))) };
};
const byMark = (model: ModelState, mark: string) => must(elementsOfKind(model.elements, "part").find((part) => part.mark === mark), mark);
/** Drive ahead until the carriage meets the pallet in the middle of the first row, then raise the forks 150. */
function lift(model: ModelState, pallet = "PAL-2") {
  const near = elementsOfKind(model.elements, "part").map((part) => part.id), target = byMark(model, pallet).id;
  const truck = byMark(model, "FL-1"), check = must(openDrive(model, truck.id), "drive"), forks = must(check.forks, "forks");
  const pose = (ahead: number) => ({ xMm: ahead, yMm: 0, headingDeg: 0 });
  const met = check.step(pose(0), pose(5000), {}, 0, near);
  const ahead = (met?.share ?? NaN) * 5000 - 0.01;
  const scene = { pose: pose(ahead), upMm: 0, nearIds: near, loads: new Map<string, LoadPlace>(), valuesAt: (share: number) => ({ lift: 150 * share }) };
  return { target, met, ahead, reads: forks.reads(target), under: forks.under(scene) };
}

beforeAll(async () => setPartMeshProvider(new MeshCache(await nodeManifoldEngine())));
afterAll(() => setPartMeshProvider(null));

it("makes parts with nothing wrong with them, on a floor of its own in an empty model", async () => {
  const { model, report } = await run(EMPTY);
  expect(report).toEqual([]);
  expect(elementsOfKind(model.elements, "slab")).toHaveLength(1);
  expect(elementsOfKind(model.elements, "part").map((part) => part.mark).sort()).toEqual(["FL-1", "PAL-1", "PAL-2", "PAL-3"]);
  for (const { definition } of elementsOfKind(model.elements, "part_type")) {
    expect(partTypeDefinitionSchema.safeParse(definition).success).toBe(true);
    expect(partTypeIssues(definition)).toEqual([]);
  }
}, 60_000);

it.each([90, 0, 215])("lifts the pallet ahead of it, facing %d", async (facing) => {
  const { model } = await run(EMPTY, { x: 3000, y: -2000, facing });
  const { target, met, ahead, reads, under } = lift(model);
  // The pallet's near face is 4,000 ahead and the front of the carriage 930.
  expect(met).toMatchObject({ obstacleId: target, piece: "Carriage" });
  expect(ahead).toBeCloseTo(4000 - 930, 0);
  expect(reads).toBe(true);
  expect(under).toMatchObject({ loadId: target, refused: null, place: { on: byMark(model, "FL-1").id } });
}, 60_000);

it("leaves a pallet that is too heavy", async () => {
  const { model } = await run(EMPTY, { kg: 2001 });
  expect(lift(model).under).toMatchObject({ refused: "heavy", place: null });
}, 60_000);

it("reuses matching types and keeps earlier pallets at their original mass", async () => {
  const first = await run(EMPTY, { pallets: 1 });
  const second = await run(first.model, { pallets: 1, x: 3000 });
  const { model } = await run(second.model, { pallets: 1, x: -3000, kg: 2001 });
  const types = elementsOfKind(model.elements, "part_type");
  expect(types).toHaveLength(3);
  const masses = ["PAL-1", "PAL-2", "PAL-3"].map((mark) => {
    const type = must(types.find((t) => t.id === byMark(model, mark).typeId), mark);
    return forkLoadOf(type.definition)?.massKg;
  });
  expect(masses).toEqual([450, 450, 2001]);
  expect(lift(model, "PAL-1").under?.refused).toBeNull();
}, 60_000);

it("reports a missing floor when a pallet stands over a slab opening", async () => {
  const outline = [{ x: 0, y: 0 }, { x: 10000, y: 0 }, { x: 10000, y: 10000 }, { x: 0, y: 10000 }];
  const hole = [{ x: 4000, y: 6500 }, { x: 4000, y: 8500 }, { x: 6000, y: 8500 }, { x: 6000, y: 6500 }];
  const model = apply(EMPTY, [
    { type: "create_level", levelId: "shop", name: "Shop", elevationMm: 0 },
    { type: "create_element", elementId: "floor", levelId: "shop", kind: "slab", placement: { kind: "area", outline, holes: [hole] }, size: { thicknessMm: 150 } },
  ]);
  const { report } = await run(model, { x: 5000, y: 3000, pallets: 1 });
  expect(report).toEqual([expect.objectContaining({ label: "No floor there", value: expect.stringContaining("1 of the 2 places are not on a floor of Shop") })]);
}, 60_000);

it("goes on the level it is told, beside what is there, and says when there is no floor", async () => {
  const floor = [{ x: 0, y: 0 }, { x: 20_000, y: 0 }, { x: 20_000, y: 20_000 }, { x: 0, y: 20_000 }];
  const building = apply(EMPTY, [
    { type: "create_level", levelId: "ground", name: "Ground", elevationMm: 0 },
    { type: "create_level", levelId: "shop", name: "Coffee shop", elevationMm: 4000 },
    { type: "create_element", elementId: "floor", levelId: "shop", kind: "slab", placement: { kind: "area", outline: floor }, size: { thicknessMm: 150 } },
  ]);
  const first = await run(building, { level: "coffee shop", x: 10_000, y: 3000, pallets: 6 });
  expect(first.report).toEqual([]);
  expect(elementsOfKind(first.model.elements, "slab")).toHaveLength(1);
  expect(new Set(elementsOfKind(first.model.elements, "part").map((part) => part.levelId))).toEqual(new Set(["shop"]));
  expect(lift(first.model).under?.refused).toBeNull();
  // The ground has no floor drawn, and the truck would not go far on it.
  expect((await run(building, { pallets: 1 })).report).toEqual([expect.objectContaining({ label: "No floor there", value: expect.stringContaining("2 of the 2 places are not on a floor of Ground") })]);
  await expect(run(building, { level: "Attic" })).rejects.toThrow('There is no level "Attic". This model has Ground, Coffee shop.');
}, 60_000);

it.each(["forklift that carries pallets", "pallet", "place a forklift on a level"])("is found for %s", (query) => {
  expect(searchReference(query, 5).map((hit) => hit.name)).toContain("forklift-and-pallets");
});
