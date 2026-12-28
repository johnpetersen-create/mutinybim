/**
 * @jest-environment node
 *
 * A part's 3D file that is kept with its model: asked for by digest, checked here, and never fetched from an address
 * by someone who didn't choose what the model names.
 */
import { createHash } from "node:crypto";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import type { PartVisualAsset } from "@permitzip/bim-kernel";
import { glb } from "../../bim-geometry/testing/glb";
import { buildProceduralGlb, glbToDataUri, VisualAssetManager, type VisualFiles } from "../src/visual-assets";

const box = new THREE.BoxGeometry(1, 1, 1), list = (name: string) => new Float32Array(box.getAttribute(name).array);
const boxFile = (name: string) => buildProceduralGlb([{ name, positions: list("position"), normals: list("normal"), indices: new Uint32Array(box.index?.array ?? []), material: { name: "paint", baseColorFactor: [1, 1, 1, 1], metallicFactor: 0, roughnessFactor: 1 } }]);
const digestOf = (bytes: Uint8Array) => `sha384:${createHash("sha384").update(bytes).digest("hex")}`;
const lamp = boxFile("lamp"), vase = boxFile("vase");
const guest: PartVisualAsset = { format: "glb", uri: "stored:", digest: digestOf(lamp) };
const address = "/api/library/blobs/a.glb";

let warn: jest.SpyInstance, asked: jest.SpyInstance, loaded: jest.SpyInstance;
beforeEach(() => {
  warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
  asked = jest.spyOn(globalThis, "fetch").mockRejectedValue(new Error("offline"));
  loaded = jest.spyOn(GLTFLoader.prototype, "load").mockImplementation((_uri, _done, _progress, failed) => { failed?.(new Error("offline")); });
});
afterEach(() => { warn.mockRestore(); asked.mockRestore(); loaded.mockRestore(); });
const store = (...files: Uint8Array[]) => jest.fn(async (digest: string) => files.find((bytes) => digestOf(bytes) === digest) ?? null);
const manager = (files?: Omit<VisualFiles, "has"> & Partial<VisualFiles>) => new VisualAssetManager(undefined, undefined, files && { has: () => true, ...files });

test("it is loaded once by its digest, whatever address its type has", async () => {
  const read = store(lamp), files = manager({ read });
  const [a, b] = await Promise.all([files.file(guest), files.file({ ...guest, uri: address })]);
  expect(a?.getObjectByName("lamp")).toBeDefined();
  expect(b).toBe(a);
  expect(await files.file({ ...guest, scale: 3 })).toBe(a);
  expect(read.mock.calls).toEqual([[guest.digest]]);
  // A part that is drawn alone has it too.
  const root = new THREE.Group();
  files.mount(root, "lamp-1", guest, { position: [1, 0, 0], yawRad: 0 });
  expect(root.getObjectByName("lamp")).toBeDefined();
  expect([asked.mock.calls, loaded.mock.calls]).toEqual([[], []]);
});

test("several are read one after another", async () => {
  let going = 0, most = 0;
  const read = async (digest: string) => {
    most = Math.max(most, ++going);
    await new Promise((resolve) => setTimeout(resolve, 5));
    going -= 1;
    return [lamp, vase].find((bytes) => digestOf(bytes) === digest) ?? null;
  };
  const files = manager({ read });
  const got = await Promise.all([lamp, vase].map((bytes) => files.file({ ...guest, digest: digestOf(bytes) })));
  expect(got.map((scene) => scene !== null)).toEqual([true, true]);
  expect(most).toBe(1);
});

test("one the model keeps no file for is taken from its address by those who may, and by nobody else", async () => {
  const own = manager({ has: () => false, read: store() });
  await own.file({ ...guest, uri: address });
  expect(loaded.mock.calls.map(([uri]) => uri)).toEqual([address]);
  loaded.mockClear();
  for (const uri of [address, "https://example.com/a.glb", "stored:"]) {
    expect(await manager({ read: store(), keptOnly: true }).file({ ...guest, uri })).toBeNull();
    expect(await manager({ read: store(), keptOnly: true }).file({ format: "glb", uri })).toBeNull();
  }
  expect([asked.mock.calls, loaded.mock.calls]).toEqual([[], []]);
});

test("a page from before files were kept asks nobody for the look a guest gets now", async () => {
  // It has no store to read from, and what stands in for the address isn't one.
  expect(await manager().file(guest)).toBeNull();
  const root = new THREE.Group(), drawn = jest.fn();
  manager().mount(root, "lamp-1", guest, { position: [0, 0, 0], yawRad: 0 }, drawn);
  await new Promise((resolve) => setTimeout(resolve, 5));
  expect(drawn).not.toHaveBeenCalled();
  expect([asked.mock.calls, loaded.mock.calls]).toEqual([[], []]);
});

const outside = glb({ scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }], meshes: [{ primitives: [{ attributes: { POSITION: 0 }, material: 0 }] }],
  materials: [{ pbrMetallicRoughness: { baseColorTexture: { index: 0 } } }], textures: [{ source: 0 }], images: [{ uri: "https://example.com/wood.png" }] }, [["VEC3", 5126, [0, 0, 0, 1, 0, 0, 0, 1, 0]]]);

test("a kept file that is another one, or is drawn from an address, isn't drawn, and nothing is fetched", async () => {
  expect(await manager({ read: async () => vase }).file(guest)).toBeNull();
  expect(await manager({ read: store(outside) }).file({ ...guest, digest: digestOf(outside) })).toBeNull();
  expect(await manager({ read: async () => { throw new Error("offline"); } }).file(guest)).toBeNull();
  expect(warn.mock.calls.map(([, { why }]) => why)).toEqual([expect.stringMatching(/isn't the one its digest names/), expect.stringMatching(/drawn from another file/), "offline"]);
  expect([asked.mock.calls, loaded.mock.calls]).toEqual([[], []]);
});

test("a look written into its type is drawn for a guest as long as it holds everything", async () => {
  const files = manager({ read: store(), keptOnly: true });
  expect(await files.file({ format: "glb", uri: glbToDataUri(lamp) })).not.toBeNull();
  expect(await files.file({ format: "glb", uri: glbToDataUri(outside) })).toBeNull();
  const doc = { asset: { version: "2.0" }, scene: 0, scenes: [{ nodes: [] }], buffers: [{ byteLength: 4, uri: "https://example.com/a.bin" }] };
  expect(await files.file({ format: "gltf", uri: `data:model/gltf+json;base64,${Buffer.from(JSON.stringify(doc)).toString("base64")}` })).toBeNull();
  expect([asked.mock.calls, loaded.mock.calls]).toEqual([[], []]);
});

test("one that failed is asked for again the next time", async () => {
  let there = false;
  const files = manager({ read: async () => { if (!there) throw new Error("offline"); return lamp; } });
  expect(await files.file(guest)).toBeNull();
  there = true;
  expect(await files.file(guest)).not.toBeNull();
});

/** What is at each address, so a picture shows where it came from. */
const at = (files: Readonly<Record<string, Uint8Array>>) => loaded.mockImplementation((uri: string, done: (gltf: { scene: THREE.Group }) => void) => { const mesh = new THREE.Mesh(), scene = new THREE.Group().add(mesh); mesh.name = files[uri] === lamp ? "lamp" : "vase"; setTimeout(() => { done({ scene }); }, 1); });
const nameOf = (scene: THREE.Object3D | null) => ["lamp", "vase"].filter((name) => scene?.getObjectByName(name));

test("two addresses that claim one digest each show their own file, until the model has the one it names", async () => {
  let there = false;
  const read = store(lamp), files = manager({ has: () => there, read });
  const right = { ...guest, uri: "/right.glb" }, wrong = { ...guest, uri: "/wrong.glb" };
  at({ "/right.glb": lamp, "/wrong.glb": vase });
  // While both are on their way, and once they are here.
  for (let i = 0; i < 2; i++) expect((await Promise.all([files.file(wrong), files.file(right)])).map(nameOf)).toEqual([["vase"], ["lamp"]]);
  expect(loaded).toHaveBeenCalledTimes(2);
  expect(read).not.toHaveBeenCalled();
  there = true;
  const [a, b] = await Promise.all([files.file(wrong), files.file(right)]);
  expect([nameOf(a), b === a]).toEqual([["lamp"], true]);
  expect(read).toHaveBeenCalledTimes(1);
  // A part that is drawn alone, on the next redraw.
  const root = new THREE.Group();
  files.mount(root, "lamp-1", wrong, { position: [0, 0, 0], yawRad: 0 });
  expect(nameOf(root)).toEqual(["lamp"]);
  // It is gone again, as after an undo.
  there = false;
  expect(nameOf(await files.file(wrong))).toEqual(["vase"]);
  expect([loaded.mock.calls.length, read.mock.calls.length]).toEqual([2, 1]);
});
