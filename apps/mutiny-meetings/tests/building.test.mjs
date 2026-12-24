import assert from "node:assert/strict";
import { test } from "node:test";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { inspectBuilding, LIMIT, receiveFile } from "../src/building.js";

// A single synthetic triangle in the format written by the Mutiny geometry exporter.
function triangle(edit = () => {}) {
  const bin = new ArrayBuffer(80);
  new Float32Array(bin, 0, 9).set([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  new Float32Array(bin, 36, 9).set([0, 0, 1, 0, 0, 1, 0, 0, 1]);
  new Uint16Array(bin, 72, 3).set([0, 1, 2]);
  const doc = {
    asset: { version: "2.0", generator: "MutinyBIM" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0, name: "Triangle", extras: { mutinybimId: "sample", kind: "wall" } }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1 }, indices: 2, material: 0, mode: 4 }] }],
    accessors: [
      { type: "VEC3", count: 3, bufferView: 0, componentType: 5126, min: [0, 0, 0], max: [1, 1, 0] },
      { type: "VEC3", count: 3, bufferView: 1, componentType: 5126 },
      { type: "SCALAR", count: 3, bufferView: 2, componentType: 5123 },
    ],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: 36, target: 34962 },
      { buffer: 0, byteOffset: 36, byteLength: 36, target: 34962 },
      { buffer: 0, byteOffset: 72, byteLength: 6, target: 34963 },
    ],
    buffers: [{ byteLength: bin.byteLength }],
    materials: [
      { pbrMetallicRoughness: { baseColorFactor: [1, 1, 1, 1], metallicFactor: 0, roughnessFactor: 0.8 } },
    ],
  };
  edit(doc, new DataView(bin));
  const json = new TextEncoder().encode(JSON.stringify(doc));
  const size = Math.ceil(json.length / 4) * 4;
  const bytes = new Uint8Array(28 + size + bin.byteLength);
  new Uint32Array(bytes.buffer, 0, 5).set([0x46546c67, 2, bytes.length, size, 0x4e4f534a]);
  bytes.fill(32, 20, 20 + size);
  bytes.set(json, 20);
  new Uint32Array(bytes.buffer, 20 + size, 2).set([bin.byteLength, 0x004e4942]);
  bytes.set(new Uint8Array(bin), 28 + size);
  return bytes.buffer;
}

test("accepts the flat geometry profile including emissive materials that Three can load", async () => {
  const file = triangle((doc) => {
    doc.extensionsUsed = ["KHR_materials_emissive_strength"];
    Object.assign(doc.materials[0], {
      emissiveFactor: [1, 1, 0],
      extensions: { KHR_materials_emissive_strength: { emissiveStrength: 2 } },
    });
  });
  const { scene } = await new GLTFLoader().parseAsync(inspectBuilding(file), "");
  assert.equal(scene.children[0].geometry.index.count, 3);
  assert.equal(scene.children[0].material.emissiveIntensity, 2);
});

test("refuses malformed chunks, external resources, codecs, hierarchies and invalid draws", () => {
  const file = triangle();
  assert.throws(() => inspectBuilding(file.slice(0, -1)));
  new DataView(file).setUint32(12, 0xffffffff, true);
  assert.throws(() => inspectBuilding(file));
  for (const edit of [
    (d) => (d.buffers[0].uri = "https://example.invalid/model.bin"),
    (d) => (d.images = [{ uri: "data:image/png;base64," }]),
    (d) => (d.materials[0].normalTexture = { index: 0 }),
    (d) => (d.bufferViews[0].extensions = { EXT_meshopt_compression: {} }),
    (d) => (d.nodes[0].children = [0]),
    (d) => d.scenes[0].nodes.push(0),
    (d) => d.meshes[0].primitives.push(d.meshes[0].primitives[0]),
    (d) => (d.meshes[0].primitives[0].material = 1),
    (d) => (d.accessors[0].count = 1_000_000),
    (d) => (d.accessors[1].sparse = { count: 200 }),
    (d) => (d.bufferViews[2].byteOffset = 64),
    (_, v) => v.setFloat32(0, NaN, true),
    (_, v) => v.setUint16(72, 3, true),
  ])
    assert.throws(() => inspectBuilding(triangle(edit)), /geometry-only/, String(edit));
});

function receive(parts, active = true) {
  const files = [];
  let failed = 0;
  const channel = {
    readyState: "open",
    send: (message) => assert.equal(message, "ready"),
    close() {
      this.readyState = "closed";
    },
  };
  receiveFile(
    channel,
    () => active,
    (bytes) => files.push(bytes),
    () => failed++,
  );
  for (const data of parts) channel.onmessage?.({ data });
  channel.onclose?.();
  assert.equal(channel.readyState, "closed");
  return { files, failed };
}

test("the receiver independently checks file size, exact byte count and contents before rendering", () => {
  const file = triangle();
  const size = String(file.byteLength);
  const invalid = triangle((d) => (d.buffers[0].uri = "https://example.invalid/model.bin"));
  assert.deepEqual(receive([size, file.slice(0, 10), file.slice(10), "done"]), { files: [file], failed: 0 });
  assert.deepEqual(receive([size], false), { files: [], failed: 0 });
  for (const parts of [
    [String(LIMIT + 4)],
    ["-1"],
    [size, new ArrayBuffer(0)],
    [size, file.slice(1), "done"],
    [size, file],
    [size, file, file],
    [String(invalid.byteLength), invalid, "done"],
  ])
    assert.deepEqual(receive(parts), { files: [], failed: 1 });
});
