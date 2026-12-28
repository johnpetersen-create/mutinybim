/**
 * @jest-environment node
 *
 * A building's shapes can be worked out a little at a time before it is drawn.
 */
import { asElementId, loadMeshFiles, memoryMeshFileStore, meshFileOf, meshFilePartModel, setPartMeshProvider, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { DEFAULT_ELEVATIONS, modelSolids, solidsAhead } from "../src/native-geometry";

installFirstPartyAddOns();

/** Five posts on each of two levels, and how often their type's shape was read. */
function posts() {
  const m = twoLevels("solids-ahead");
  const core = { version: 1, authoredRev: {} };
  const read = { times: 0 };
  const definition = {
    familyName: "Post", typeName: "Post", category: "generic", typeParams: [], typeValues: {}, instanceParams: [], connectors: [], symbol: [], tagFields: ["mark"],
    source: { kind: "builtin", libraryVersion: "test" },
    get geometry() { read.times++; return [{ kind: "extrusion", profile: [[-50, -50], [50, -50], [0, 50]], z: 0, height: 900 }]; },
  };
  const type = { ...core, id: "post", kind: "part_type", definition };
  const parts = ["L1", "L2"].flatMap((levelId) => Array.from({ length: 5 }, (_, i) => ({ ...core, id: `${levelId}-${i}`, kind: "part", typeId: "post", levelId, partition: { level: levelId }, position: { x: i * 1000, y: 0 }, offsetMm: 0, rotationDeg: 0, mark: "", values: {} })));
  const model: ModelState = { ...m.head, elements: { ...m.head.elements, ...Object.fromEntries([type, ...parts].map((el) => [el.id, el as unknown as BimElement])) } };
  return { model, read };
}

it("does one element at least each time, and leaves nothing of them for the drawing", () => {
  const { model, read } = posts();
  const work = solidsAhead(model);
  let turns = 1;
  while (!work(() => false)) turns++;
  expect(turns).toBeGreaterThanOrEqual(10);
  const { times } = read;
  expect(times).toBeGreaterThan(0);
  expect(modelSolids(model).filter(({ shape }) => shape === "mesh")).toHaveLength(10);
  expect(read.times).toBe(times);
});

it("does only the levels that will be shown, and all at once when there is time", () => {
  const { model, read } = posts();
  expect(solidsAhead(model, DEFAULT_ELEVATIONS, new Set(["L1"]))(() => true)).toBe(true);
  const { times } = read;
  expect(modelSolids(model, DEFAULT_ELEVATIONS, new Set(["L1"])).filter(({ shape }) => shape === "mesh")).toHaveLength(5);
  expect(read.times).toBe(times);
  modelSolids(model);
  expect(read.times).toBeGreaterThan(times);
});

it("has nothing to do for an empty model", () => {
  expect(solidsAhead({ ...posts().model, elements: {} })(() => false)).toBe(true);
});

it("keeps the shapes a file that comes has nothing to do with, and draws the part that waited for it", async () => {
  const { model, read } = posts();
  const post = model.elements[asElementId("post")];
  if (post?.kind !== "part_type") throw new Error("no type");
  const { bytes, info } = meshFileOf({ positions: new Float64Array([0, 0, 0, 90, 0, 0, 0, 90, 0, 0, 0, 90]), indices: new Uint32Array([0, 2, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3]) });
  const type = { ...post, id: "from-file", definition: { ...post.definition, model: meshFilePartModel(info) } };
  const part = { ...model.elements[asElementId("L1-0")], id: "waits", typeId: "from-file" };
  const all: ModelState = { ...model, elements: { ...model.elements, ...Object.fromEntries([type, part].map((el) => [el.id, el as unknown as BimElement])) } };
  const of = (id: string) => modelSolids(all).filter(({ elementId }) => elementId === id);
  const [before] = of("L1-0"), { times } = read;
  expect(before).toBeDefined();
  expect(of("waits")).toHaveLength(0);
  const store = memoryMeshFileStore();
  await store.put(info.digest, bytes, all.modelId);
  expect(await loadMeshFiles(all, store)).toMatchObject({ loaded: 1 });
  expect(of("waits")).toHaveLength(1);
  expect(of("L1-0")[0]).toBe(before);
  expect(read.times).toBe(times);
});

it("starts again when the part engine comes half way", () => {
  const { model } = posts();
  const work = solidsAhead(model);
  let turns = 1;
  work(() => false);
  setPartMeshProvider({ get: () => { throw new Error("not asked"); }, pieces: () => { throw new Error("not asked"); } });
  try {
    while (!work(() => false)) turns++;
    expect(turns).toBeGreaterThan(10);
  } finally { setPartMeshProvider(null); }
});
