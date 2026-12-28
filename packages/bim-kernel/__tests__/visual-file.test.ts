/** A part's detailed look (a binary glTF) kept beside the model: its record, what loads when a model opens, and which files are taken in. */
import {
  DEFAULT_SETTINGS, MESH_FILE_KIND, MESH_FILE_MAX_BYTES, VISUAL_FILE_LIMITS, asRevision, drawingSetupOf, executeCommand, loadMeshFiles, meshFileDigestsIn, meshFileDigestsOf, meshFileId, meshFileIdsOf, meshFileInfoOf,
  meshFileNamed, meshFileOf, meshFileRecord, playCopy, readVisualFile, shapeFileDigestsIn, skinFileInfoOf, storedFileInfoOf, updatePlayCopy, visualFileIn, visualFileInfoOf, visualFileNamed,
  type BimElement, type Command, type ModelState, type PartTypeDefinition, type VisualFileInfo,
} from "../src/index";
import { glb as glbOf } from "../../bim-geometry/testing/glb";

const digest = (letter: string) => `sha384:${letter.repeat(96)}`;
const LOOK: VisualFileInfo = { digest: digest("a"), format: "glb", bytes: 900, triangles: 12 };
const solid = meshFileOf({ positions: Float64Array.from([0, 0, 0, 900, 0, 0, 0, 900, 0, 0, 0, 900]), indices: Uint32Array.from([0, 2, 1, 0, 1, 3, 1, 2, 3, 0, 3, 2]) }).info;
const LIBRARY = `/api/library/blobs/${"1".repeat(64)}.glb`;
const typeOf = (id: string, visualAsset?: PartTypeDefinition["visualAsset"]) => ({
  id, kind: "part_type", version: 1, authoredRev: {},
  definition: { familyName: id, typeName: id, category: "generic", typeParams: [], typeValues: {}, instanceParams: [], connectors: [], geometry: [], symbol: [], tagFields: [], source: { kind: "builtin", libraryVersion: "1" }, ...(visualAsset ? { visualAsset } : {}) },
}) as unknown as BimElement & { readonly definition: PartTypeDefinition };
const lamp = typeOf("lamp", { format: "glb", uri: LIBRARY, digest: LOOK.digest, scale: 2 });
const part = (id: string, typeId: string) => ({ id, kind: "part", version: 1, authoredRev: {}, typeId, position: { x: 0, y: 0 }, elevationMm: 0, rotationDeg: 0, values: {}, partition: { level: "Level 1", zone: "Z1", discipline: "general" } }) as unknown as BimElement;
const level = { id: "level-1", kind: "level", version: 1, authoredRev: {}, name: "Level 1", elevationMm: 0 } as unknown as BimElement;
const model = (...elements: BimElement[]): ModelState => ({ modelId: "m", revision: asRevision(1), elements: Object.fromEntries([level, ...elements].map((el) => [el.id, el])), connections: [], settings: DEFAULT_SETTINGS });
const record = (body: Record<string, unknown>, letter = "b") => ({ id: meshFileId(digest(letter)), kind: MESH_FILE_KIND, version: 1, authoredRev: {}, ...body }) as unknown as BimElement;

test.each([
  ["a format nobody knows yet", { mesh: { digest: digest("b"), format: "mbcloth", bytes: 1 } }],
  ["no format", { mesh: { digest: digest("b"), bytes: 1 } }],
  ["one nobody knows yet, where a look is kept", { file: { digest: digest("b"), format: "usdz", bytes: 1, triangles: 1 } }],
  ["a look kept as a shape", { mesh: { ...LOOK, digest: digest("b") } }],
  ["a look that isn't described", { file: { digest: digest("b"), format: "glb" } }],
])("a record of %s is unknown: nobody reads it as a solid, names its file or loads it", async (_what, body) => {
  const stored = record(body), state = model(stored);
  expect([storedFileInfoOf(stored), meshFileInfoOf(stored), skinFileInfoOf(stored), visualFileInfoOf(stored), meshFileNamed(state.elements, digest("b"))]).toEqual([null, null, null, null, null]);
  expect(meshFileDigestsOf(state.elements)).toEqual([]);
  const get = jest.fn(async () => null);
  expect(await loadMeshFiles(state, { get })).toEqual({ loaded: 0, missing: [] });
  expect(get).not.toHaveBeenCalled();
});

test("a look has a record like any stored file, and isn't among the files that load when a model opens", async () => {
  const state = model(meshFileRecord(LOOK), meshFileRecord(solid), lamp);
  expect(storedFileInfoOf(state.elements[meshFileId(LOOK.digest)])).toEqual(LOOK);
  expect(visualFileNamed(state.elements, LOOK.digest)).toEqual(LOOK);
  expect(visualFileNamed(state.elements, solid.digest)).toBeNull();
  expect(meshFileDigestsOf(state.elements)).toEqual([solid.digest]);
  const asked: string[] = [];
  await loadMeshFiles(state, { get: async (d) => { asked.push(d); return null; } });
  expect(asked).toEqual([solid.digest]);
  // The type names it, so it is copied, kept and given to guests with it.
  expect(meshFileDigestsIn(lamp.definition)).toEqual([LOOK.digest]);
  expect(meshFileIdsOf(lamp.definition)).toEqual([meshFileId(LOOK.digest)]);
  expect(shapeFileDigestsIn(lamp.definition)).toEqual([]);
  expect(Object.keys(drawingSetupOf(state, "other").elements)).toContain(meshFileId(LOOK.digest));
});

test("a page or a server from before looks were kept reads nothing in the record", () => {
  // How they read one: whatever is under `mesh`, as a solid's file when it isn't a bending surface's.
  expect(Reflect.get(meshFileRecord(LOOK), "mesh")).toBeUndefined();
  expect(Reflect.get(meshFileRecord(solid), "mesh")).toEqual(solid);
});

test("only a look with a SHA-384 digest is kept beside the model, and a damaged one names none", () => {
  const of = (visualAsset: unknown) => visualFileIn({ visualAsset } as Pick<PartTypeDefinition, "visualAsset">);
  expect(of({ format: "glb", uri: LIBRARY, digest: LOOK.digest })).toBe(LOOK.digest);
  expect(of({ format: "glb", uri: "https://example.com/a.glb", digest: LOOK.digest })).toBe(LOOK.digest);
  for (const left of [undefined, null, {}, { format: "glb", uri: LIBRARY }, { format: "glb", uri: LIBRARY, digest: `sha256:${"a".repeat(64)}` }, { format: "glb", uri: "data:model/gltf-binary;base64,AA==", digest: LOOK.digest }]) expect(of(left)).toBeNull();
});

test("its record stays while a type names it, and an edit can't write one", () => {
  const ctx = { newId: () => "x" as never, actor: { id: "u", name: "U", kind: "human" as const } };
  const state = model(meshFileRecord(LOOK), lamp);
  const kept = executeCommand(state, { type: "delete_elements", ids: [meshFileId(LOOK.digest)], policy: "refuse" } as unknown as Command, ctx as never);
  expect(kept).toMatchObject({ ok: false, error: { code: "has_dependents", message: expect.stringMatching(/lamp/) } });
});

const lampPart = part("lamp-1", "lamp");
const copyOf = (...elements: BimElement[]) => {
  const copy = playCopy(model(...elements));
  const type = copy.model.elements.lamp as typeof lamp | undefined;
  return { copy, look: type?.definition.visualAsset, sent: JSON.stringify(copy.model) };
};

test("a guest gets a look by its digest when the model has its record, and never the address", () => {
  const { copy, look, sent } = copyOf(meshFileRecord(LOOK), lamp, lampPart);
  expect(look).toEqual({ format: "glb", uri: "stored:", digest: LOOK.digest, scale: 2 });
  expect([...copy.meshFiles]).toEqual([LOOK.digest]);
  expect(copy.leftOut.fileParts).toBe(0);
  expect(sent).not.toContain("/api/library");
  expect(sent).not.toContain("1".repeat(64));
});

test.each([
  ["a digest the model has no record of", [lamp]],
  ["a digest of a file that is something else", [typeOf("lamp", { format: "glb", uri: LIBRARY, digest: solid.digest }), meshFileRecord(solid)]],
  ["no digest", [typeOf("lamp", { format: "glb", uri: LIBRARY }), meshFileRecord(LOOK)]],
  ["an address outside", [typeOf("lamp", { format: "glb", uri: "https://example.com/a.glb" }), meshFileRecord(LOOK)]],
  ["a digest of another kind", [typeOf("lamp", { format: "glb", uri: LIBRARY, digest: `sha256:${"1".repeat(64)}` }), meshFileRecord(LOOK)]],
])("a guest gets the plain body for a look with %s, and may ask for nothing", (_what, elements) => {
  const { copy, look, sent } = copyOf(...elements, lampPart);
  expect(look).toBeUndefined();
  expect([...copy.meshFiles]).toEqual([]);
  expect(copy.leftOut.fileParts).toBe(1);
  expect(sent).not.toMatch(/api\/library|example\.com/);
});

test("a guest who is there gets the look when its record comes, and loses it when it goes", () => {
  const plain = playCopy(model(lamp, lampPart));
  const came = updatePlayCopy(plain, model(lamp, lampPart, meshFileRecord(LOOK)), [meshFileId(LOOK.digest)]);
  expect(came?.change.put).toMatchObject([{ id: "lamp", definition: { visualAsset: { uri: "stored:", digest: LOOK.digest } } }]);
  expect([...came!.copy.meshFiles]).toEqual([LOOK.digest]);
  const went = updatePlayCopy(came!.copy, model(lamp, lampPart), [meshFileId(LOOK.digest)]);
  expect(went?.copy.meshFiles.size).toBe(0);
  expect(went?.copy.leftOut.fileParts).toBe(1);
});

/** A triangle with a picture in it. `change` is made to its description. */
function glb(change: (doc: Record<string, any>) => void = () => undefined): Uint8Array {
  const doc: Record<string, any> = {
    asset: { version: "2.0" }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }], accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: "VEC3" }],
    bufferViews: [{ buffer: 0, byteLength: 36 }], buffers: [{ byteLength: 36 }], images: [{ bufferView: 0, mimeType: "image/png" }],
  };
  change(doc);
  return glbOf(doc, [new Uint8Array(36)]);
}

test("a file that holds everything it is drawn from is taken, with its size and triangles", () => {
  expect(VISUAL_FILE_LIMITS.bytes).toBe(MESH_FILE_MAX_BYTES);
  const file = glb((doc) => { doc.nodes = [{ mesh: 0, children: [1] }, { mesh: 0 }]; doc.images.push({ uri: "data:image/png;base64,AA==" }); doc.extras = { uri: "https://example.com/made-by" }; });
  expect(readVisualFile(LOOK.digest, file)).toEqual({ digest: LOOK.digest, format: "glb", bytes: file.length, triangles: 2 });
});

test.each<[string, (doc: Record<string, any>) => void, RegExp]>([
  ["its data", (doc) => { doc.buffers[0].uri = "https://example.com/a.bin"; }, /another file \(https:\/\/example\.com\/a\.bin\)/],
  ["a picture", (doc) => { doc.images[0] = { uri: "wood.png" }; }, /another file \(wood\.png\)/],
  ["a picture whose name is written another way", (doc) => { doc.images[0] = { uri: "\u0068ttps://example.com/a.png" }; }, /another file/],
  ["an extension", (doc) => { doc.extensions = { KHR_audio: { audio: [{ uri: "/api/models/x/export" }] } }; }, /another file/],
  ["an extension inside a material", (doc) => { doc.materials = [{ extensions: { VENDOR_look: { deep: [{ href: "//example.com/a" }] } } }]; }, /another file/],
])("a file that takes %s from an address is refused", (_what, change, why) => {
  expect(readVisualFile(LOOK.digest, glb(change))).toMatch(why);
});

test.each<[string, () => Uint8Array, RegExp]>([
  ["another file", () => new TextEncoder().encode("<!doctype html><p>not a model</p>"), /isn't a binary glTF/],
  ["one that is cut short", () => glb().slice(0, -8), /cut short/],
  ["one that is too big", () => { const big = new Uint8Array(VISUAL_FILE_LIMITS.bytes + 4); big.set(glb()); return big; }, /15\.6 MB; at most 15\.6/],
  ["one whose description is too long", () => glb((doc) => { doc.extras = "x".repeat(VISUAL_FILE_LIMITS.jsonBytes); }), /description of itself is 4\.0 MB/],
  ["one that names data it lacks", () => glb((doc) => { doc.buffers[0].byteLength = 99; }), /data it doesn't have/],
  ["one with a picture that isn't there", () => glb((doc) => { doc.images[0] = {}; }), /pictures isn't in it/],
  ["one with nothing to draw", () => glb((doc) => { doc.scenes = []; }), /nothing to draw/],
  ["one that draws its mesh over and over", () => glb((doc) => { doc.accessors[0].count = 300_000; doc.nodes = Array.from({ length: 30 }, () => ({ mesh: 0 })); doc.scenes[0].nodes = doc.nodes.map((_: unknown, i: number) => i); }), /3\.0 million triangles; at most 2 million/],
  ["one that lists points without end", () => glb((doc) => { doc.accessors.push({ componentType: 5126, count: 4_000_000_000, type: "VEC3" }); }), /more points than can be drawn/],
  ["one whose parts go round", () => glb((doc) => { doc.nodes[0].children = [0]; }), /hang together/],
  ["one that isn't described as a glTF", () => glb((doc) => { doc.meshes = "many"; }), /isn't right \(meshes/],
])("%s is refused in words", (_what, make, why) => {
  expect(readVisualFile(LOOK.digest, make())).toMatch(why);
});
