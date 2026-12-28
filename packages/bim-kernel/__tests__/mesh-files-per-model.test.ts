/**
 * @jest-environment node
 *
 * A server holds many people's models in one process, and any part type can name any digest. So a mesh file loaded for
 * one model is drawn, measured and exported in that model only: a model that merely names its digest is answered
 * exactly as if the file weren't there.
 */
import {
  DEFAULT_SETTINGS, asElementId, asRevision, executeCommand, importedBodiesEpoch, loadMeshFiles, meshFileBodies, meshFileLoaded, meshFileOf,
  buildSheetBaseScene, meshFilePartModel, meshFileRecord, partMesh, setOpenModel, withModelInForce,
  type Command, type ModelState, type PartInstance, type PartTypeDefinition, type PartTypeElement,
} from "../src";
import { elementSolid } from "../src/drawing/solids";
import { extractExportScene } from "../src/export/mesh-scene";
import { travelObstacles } from "../src/part-model/travel-obstacles";
import { withDefaultModelStatePacks, withModelPacks, withModelStatePacks, withPackSet, BUILTIN_PACK_SET } from "../src/packs";

/** A closed four-sided solid, `size` mm on its edges. */
const file = (size: number) => meshFileOf({ positions: Float64Array.from([0, 0, 0, size, 0, 0, 0, size, 0, 0, 0, size]), indices: Uint32Array.from([0, 2, 1, 0, 1, 3, 1, 2, 3, 0, 3, 2]) });
const priv = file(900);

/** A model with one part drawn from the private file. `named` also gives it the server's record for the file. */
function model(modelId: string, named: boolean): ModelState {
  const start = executeCommand({ modelId, revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS }, { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
  if (!start.ok) throw new Error(start.error.message);
  const base = { version: 1, partition: { discipline: "general", level: "Level 1" }, provenance: null };
  const definition = { typeName: "Thing", familyName: "Mesh", category: "generic_model", typeParams: [], typeValues: {}, instanceParams: [], geometry: [], symbol: [], connectors: [], tagFields: [], source: { kind: "ifc" }, model: meshFilePartModel(priv.info) };
  const record = meshFileRecord(priv.info);
  const type = { ...base, id: "t1", kind: "part_type", definition, source: "project" };
  const part = { ...base, id: "p1", kind: "part", typeId: "t1", mark: "P-1", values: {}, position: { x: 0, y: 0 }, rotationDeg: 0, offsetMm: 0, hostId: null };
  const elements = { ...start.model.elements, t1: type, p1: part, ...(named ? { [record.id]: record } : {}) } as unknown as ModelState["elements"];
  return { ...start.model, elements };
}
const owner = model("m-owner", true), other = model("m-other", false);
const definitionOf = (m: ModelState): PartTypeDefinition => (m.elements.t1 as PartTypeElement).definition;
const triangles = (m: ModelState) => extractExportScene(m, { kind: "model" }).triangleCount;
const solid = (m: ModelState) => elementSolid(m, m.elements.p1!, 0)?.mesh ?? null;

afterEach(() => meshFileBodies.clear());

it("a file loaded for one model is drawn and exported in it, and never in another model that names its digest", async () => {
  expect(await loadMeshFiles(owner, { get: async () => priv.bytes })).toEqual({ loaded: 1, missing: [] });
  expect(triangles(owner)).toBe(4);
  expect(solid(owner)).not.toBeNull();
  expect(triangles(other)).toBe(0);
  expect(solid(other)).toBeNull();
  // Also when the other model is read from inside the owner's (a linked model, a comparison), and the other way round.
  withModelPacks(owner.modelId, () => { expect(triangles(other)).toBe(0); expect(solid(other)).toBeNull(); });
  withModelPacks(other.modelId, () => { expect(triangles(owner)).toBe(4); expect(solid(owner)).not.toBeNull(); });
});

it("the other model's own load asks its own store, and is refused there", async () => {
  await loadMeshFiles(owner, { get: async () => priv.bytes });
  const asked: string[] = [];
  const answer = await loadMeshFiles(other, { get: async (digest) => { asked.push(digest); return null; } });
  expect(asked).toEqual([priv.info.digest]);
  expect(answer).toEqual({ loaded: 0, missing: [{ digest: priv.info.digest, why: "the store has no file with this digest" }] });
  expect(triangles(other)).toBe(0);
});

it("every model scope says which model is read; with none, a file kept for a model isn't found", () => {
  expect(meshFileBodies.add(owner.modelId, priv.info.digest, priv.bytes)).toBeNull();
  const def = definitionOf(owner);
  expect(meshFileLoaded(def)).toBe(false);
  expect(() => partMesh(def)).toThrow(/isn't loaded here/);
  const loaded = () => meshFileLoaded(def);
  for (const scope of [withModelStatePacks, withDefaultModelStatePacks]) {
    expect(scope(owner, loaded)).toBe(true);
    expect(scope(other, loaded)).toBe(false);
    expect(withPackSet(BUILTIN_PACK_SET, () => scope(owner, () => scope(other, loaded)))).toBe(false);
    expect(scope(owner, () => withPackSet(BUILTIN_PACK_SET, loaded))).toBe(true);
  }
  // A made-up state with no id (a legend's) is a piece of the model being read.
  expect(withModelInForce(owner.modelId, () => withModelInForce("", loaded))).toBe(true);
  expect(() => withModelInForce(owner.modelId, () => { throw new Error("stopped"); })).toThrow("stopped");
  expect(meshFileLoaded(def)).toBe(false);
  // An editor tab says which model it has open; a scope for another still wins.
  const closeOther = setOpenModel(other.modelId), close = setOpenModel(owner.modelId);
  // Closing the one opened before leaves the one open now.
  closeOther();
  expect(meshFileLoaded(def)).toBe(true);
  expect(withModelInForce(other.modelId, loaded)).toBe(false);
  close();
  expect(meshFileLoaded(def)).toBe(false);
});

it("a branch is part of its model, and a look-alike id isn't", () => {
  expect(meshFileBodies.add("m-owner", priv.info.digest, priv.bytes)).toBeNull();
  expect(meshFileBodies.has("m-owner~b1", priv.info.digest)).toBe(true);
  for (const id of ["m-other~m-owner", "m-owner~", "~m-owner", "m-owner~a~b", "M-OWNER", "", null]) expect(meshFileBodies.has(id, priv.info.digest)).toBe(false);
  expect(meshFileBodies.add("", priv.info.digest, priv.bytes)).toMatch(/which model/);
});

it("opening and closing a model ten times leaves nothing behind", async () => {
  for (let i = 0; i < 10; i++) {
    const close = meshFileBodies.open(owner.modelId);
    expect(await loadMeshFiles(owner, { get: async () => priv.bytes })).toEqual({ loaded: 1, missing: [] });
    expect(meshFileBodies.counts).toEqual({ files: 1, models: 1 });
    close();
    close();
    expect(meshFileBodies.counts).toEqual({ files: 0, models: 0 });
    expect(triangles(owner)).toBe(0);
  }
});

it("two people in one model, or a model and its branch: one copy, read once, kept until the last of them closes", async () => {
  const { digest } = priv.info;
  const branch = { ...owner, modelId: `${owner.modelId}~b1` };
  const closers = [owner.modelId, owner.modelId, branch.modelId].map((id) => meshFileBodies.open(id));
  // Both ask at once, before either has the file.
  await Promise.all([owner, branch].map((m) => loadMeshFiles(m, { get: async () => priv.bytes })));
  const read = meshFileBodies.exactMesh(owner.modelId, digest);
  expect(read).not.toBeNull();
  expect(meshFileBodies.exactMesh(branch.modelId, digest)).toBe(read);
  // Another model with the same file, and the file given again: still the one that was read first.
  meshFileBodies.add("m-second", digest, priv.bytes);
  expect(meshFileBodies.exactMesh("m-second", digest)).toBe(read);
  expect(meshFileBodies.counts).toEqual({ files: 1, models: 2 });
  closers[0]!();
  closers[2]!();
  expect(meshFileBodies.exactMesh(owner.modelId, digest)).toBe(read);
  closers[1]!();
  expect(meshFileBodies.exactMesh(owner.modelId, digest)).toBeNull();
  expect(meshFileBodies.exactMesh("m-second", digest)).toBe(read);
});

it("a file that ships with the product is every model's, and closing a model doesn't take it away", () => {
  const { digest } = priv.info;
  const close = meshFileBodies.open(owner.modelId);
  meshFileBodies.add(owner.modelId, digest, priv.bytes);
  expect(meshFileBodies.share(digest, priv.bytes)).toBeNull();
  close();
  expect(triangles(owner)).toBe(4);
  expect(triangles(other)).toBe(4);
  // Wrong bytes are refused for a digest already loaded, as for any other.
  expect(meshFileBodies.add("m-other", digest, file(700).bytes)).toMatch(/doesn't match/);
});

it("the key a drawing is kept under differs between a model that holds a file and one that doesn't", () => {
  meshFileBodies.add("m-owner", priv.info.digest, priv.bytes);
  const key = (id: string) => withModelInForce(id, importedBodiesEpoch);
  expect(key("m-owner")).not.toBe(key("m-other"));
  expect(key("m-owner")).toBe(key("m-owner~b1"));
  expect(key("m-other")).toBe(key("m-third"));
  // Another model with the very same file is still another model.
  meshFileBodies.add("m-other", priv.info.digest, priv.bytes);
  expect(key("m-other")).not.toBe(key("m-owner"));
});

it("the key is as short with 300 files as with one: the 3D view builds it for every part it draws", () => {
  const key = () => withModelInForce("m-owner", importedBodiesEpoch);
  const digits = (text: string) => text.replace(/\d+/g, "0");
  meshFileBodies.add("m-owner", priv.info.digest, priv.bytes);
  const one = key();
  for (let size = 1; size < 300; size++) {
    const { info, bytes } = file(size);
    expect(meshFileBodies.add("m-owner", info.digest, bytes)).toBeNull();
  }
  expect(meshFileBodies.counts).toEqual({ files: 300, models: 1 });
  // The same few numbers, each a counter, whatever is held; and asking again gives the same key.
  expect(digits(key())).toBe(digits(one));
  expect(key().length).toBeLessThan(24);
  expect(key()).toBe(key());
  expect(key()).not.toBe(one);
});

it.each([
  ["for its model", () => meshFileBodies.add("m-owner", priv.info.digest, priv.bytes)],
  // The first file here that every model has: none of them holds one of its own.
  ["for every model", () => meshFileBodies.share(priv.info.digest, priv.bytes)],
])("a sheet drawn before its file arrives %s is drawn again with the shape, and kept after that", (_, arrive) => {
  let m = owner;
  for (const command of [
    { type: "create_view", viewId: "v1", name: "Plan", viewType: "floor_plan", crop: { min: { x: -2000, y: -2000 }, max: { x: 3000, y: 3000 } }, props: { level: "Level 1", scale: 50 } },
    { type: "create_sheet", sheetId: "s1", number: "G-101", name: "Plan" },
    { type: "place_viewport", viewportId: "vp1", sheetId: "s1", viewId: "v1", center: { x: 300, y: 250 } },
  ] as Command[]) {
    const done = executeCommand(m, command);
    if (!done.ok) throw new Error(done.error.message);
    m = done.model;
  }
  const sheet = () => buildSheetBaseScene(m, "s1", { projectName: "Test" });
  const without = sheet();
  expect(sheet()).toBe(without);
  expect(arrive()).toBeNull();
  const drawn = sheet();
  expect(drawn.primitives.length).toBeGreaterThan(without.primitives.length);
  expect(sheet()).toBe(drawn);
});

it("a part whose file isn't loaded is in the way at the size its record says, and nowhere else", () => {
  const { min, max } = priv.info.bounds;
  const part = owner.elements.p1 as PartInstance;
  const near = (x: number) => travelObstacles(owner, { ...part, id: asElementId("mover") }, { min: [part.position.x + min[0] + x, part.position.y + min[1], min[2]], max: [part.position.x + max[0] + x, part.position.y + max[1], max[2]] });
  expect(near(0)).toEqual([{ id: "p1" }]);
  expect(near(5 * (max[0] - min[0]) + 5000)).toEqual([]);
});

it("a file for figures of no building leaves drawings made so far as they are, and is found only by name", () => {
  const close = meshFileBodies.open(owner.modelId), closeApart = meshFileBodies.open("figures", { apart: true });
  const before = importedBodiesEpoch();
  expect(meshFileBodies.add("figures", priv.info.digest, priv.bytes)).toBeNull();
  expect(importedBodiesEpoch()).toBe(before);
  const def = definitionOf(owner);
  expect(withModelInForce("figures", () => partMesh(def)?.indices.length)).toBe(12);
  expect(withModelInForce(owner.modelId, () => meshFileLoaded(def))).toBe(false);
  // The same file for a building does redraw it.
  expect(meshFileBodies.add(owner.modelId, priv.info.digest, priv.bytes)).toBeNull();
  expect(importedBodiesEpoch()).not.toBe(before);
  const after = importedBodiesEpoch();
  closeApart();
  expect(importedBodiesEpoch()).toBe(after);
  close();
});
