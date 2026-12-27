// SPDX-License-Identifier: Apache-2.0
import { ImportBodyError, readGltf, readRiggedGltf } from "../src";
import { arm } from "../testing/glb";

const near = (list: ArrayLike<number>) => Array.from(list, (n) => Math.round(n * 1000) / 1000 + 0);

describe("a rigged file", () => {
  it("comes in as millimetres, z up and facing the front, with what each point follows", () => {
    const rig = readRiggedGltf(arm());
    expect(rig.bones).toEqual([{ name: "Root", parent: -1, at: [0, 0, 0] }, { name: "Upper", parent: 0, at: [0, 0, 1000] }]);
    // The file's left (+x) is the part's left (+y), and its front (+z) the part's (+x).
    expect(near(rig.positions)).toEqual([0, 0, 0, 0, 100, 0, 0, 0, 1000, 250, 0, 2000]);
    expect(near(rig.normals.slice(0, 3))).toEqual([1, 0, 0]);
    expect(near(rig.uvs)).toEqual([0, 1, 1, 1, 0, 0.75, 0, 0]);
    expect([...rig.boneIndex.slice(8, 12)]).toEqual([1, 0, 0, 0]);
    expect(near(rig.boneWeight.slice(8, 12))).toEqual([0.75, 0.25, 0, 0]);
    expect(rig.pieces).toEqual([{ material: 0, from: 0, count: 6 }]);
    expect(rig.materials).toEqual([{ name: "Cloth", color: "#ff8000", metalness: 0, roughness: 0.8, bothSides: true, picture: 0 }]);
    expect(rig.pictures.map((p) => [p.type, p.bytes.length])).toEqual([["image/png", 24]]);
    expect(rig.notes).toEqual([expect.stringContaining("normal maps")]);
  });

  it("stands as the file does when it's opened, not as it was bound", () => {
    // The upper bone turned a quarter about the file's z: what was above it points to the file's -x.
    const rig = readRiggedGltf(arm({ upper: { rotation: [0, 0, Math.SQRT1_2, Math.SQRT1_2] } }));
    expect(near(rig.positions.slice(9))).toEqual([250, -1000, 1000]);
  });

  it("reads only the skeletons its own scene draws", () => {
    const nodes = [{ children: [1] }, { name: "Root", children: [2] }, { name: "Upper", translation: [0, 1, 0] }, { mesh: 0, skin: 1 }, { name: "Someone else" }, { mesh: 0, skin: 0 }];
    const skins = [{ joints: [4] }, { joints: [1, 2], inverseBindMatrices: 5 }];
    const rig = readRiggedGltf(arm({ doc: { nodes, skins, scenes: [{ nodes: [0, 3] }, { nodes: [4, 5] }] } }));
    expect(rig.bones.map((b) => b.name)).toEqual(["Root", "Upper"]);
    expect(near(rig.positions)).toEqual([0, 0, 0, 0, 100, 0, 0, 0, 1000, 250, 0, 2000]);
    // Where it is drawn, a skeleton that isn't there is still refused.
    expect(() => readRiggedGltf(arm({ doc: { nodes, skins, scenes: [{ nodes: [0, 3, 5] }] } }))).toThrow(/bone 4 isn't in its scene/);
  });

  // The last point follows the upper bone alone, and faces up and to the file's left.
  it.each([
    ["stretched", [2, 1, 1], [0, 1, 2]],
    ["mirrored", [-1, 1, 1], [0, -1, 1]],
    ["very small", [2e-4, 1e-4, 1e-4], [0, 1, 2]],
    // Flat or gone, its triangles face nowhere: it keeps the nearest thing to the way it faced.
    ["flattened", [1, 1, 0], [0, 1, 1]],
    ["shrunk to nothing", [0, 0, 0], [0, 1, 1]],
  ])("faces square to its surface on a %s bone", (_, scale, want) => {
    const rig = readRiggedGltf(arm({ normals: [0, 0, 1, 0, 0, 1, 0, 0, 1, Math.SQRT1_2, Math.SQRT1_2, 0], upper: { scale } }));
    const long = Math.hypot(...want);
    expect(near(rig.normals.slice(9))).toEqual(near(want.map((n) => n / long)));
  });

  it("keeps the four strongest bones of a point and says so", () => {
    const five = [0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1];
    const rig = readRiggedGltf(arm({ joints: five, weights: [0.4, 0.1, 0.4, 0.1, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0] }));
    // Given twice, a bone counts once.
    expect(near(rig.boneWeight.slice(0, 4))).toEqual([0.8, 0.2, 0, 0]);
    expect([...rig.boneIndex.slice(0, 2)]).toEqual([0, 1]);
  });

  it("reads points that several materials share once", () => {
    const attributes = { POSITION: 0, NORMAL: 1, TEXCOORD_0: 2, JOINTS_0: 3, WEIGHTS_0: 4 };
    const rig = readRiggedGltf(arm({ doc: { materials: [{ name: "Cloth" }, { name: "Trim" }], meshes: [{ primitives: [0, 1].map((material) => ({ attributes, indices: 6, material })) }] } }));
    expect(rig.positions.length / 3).toBe(4);
    expect(rig.pieces).toEqual([{ material: 0, from: 0, count: 6 }, { material: 1, from: 6, count: 6 }]);
  });

  it("says what it left out", () => {
    const { notes } = readRiggedGltf(arm({ prim: { targets: [{}] }, doc: { animations: [{}, {}], cameras: [{}], materials: [{ alphaMode: "BLEND" }] } }));
    expect(notes.join("\n")).toMatch(/2 movements didn't come in.*PartBuilder.avatar/);
    expect(notes.join("\n")).toMatch(/face shapes/);
    expect(notes.join("\n")).toMatch(/1 see-through material came in solid/);
  });

  it.each([
    ["no skeleton", arm({ doc: { skins: [] } }), /no bones.*still body/],
    ["a surface that isn't bound", arm({ prim: { attributes: { POSITION: 0 } } }), /Bind its surface to its skeleton/],
    ["a bone that isn't there", arm({ joints: [0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 3, 0, 0, 0] }), /follows a bone it doesn't have/],
    ["a point that follows nothing", arm({ weights: new Array<number>(16).fill(0) }), /follows no bone/],
    ["a corner that isn't there", arm({ index: [0, 1, 9] }), /names corner 10/],
    ["a picture outside it", arm({ doc: { images: [{ uri: "https://example.com/a.png" }, { bufferView: 8 }] } }), /picture outside the file/],
    ["something that isn't a picture", arm({ doc: { images: [{ bufferView: 0 }, { bufferView: 8 }] } }), /isn't PNG or JPEG/],
    ["a list where a number belongs", arm({ upper: { translation: "up" } }), /nodes\.2\.translation/],
    ["a number that isn't one", arm({ upper: { translation: [0, null, 0] } }), /nodes\.2\.translation\.1/],
    ["a node before the first", arm({ doc: { scenes: [{ nodes: [-1] }] } }), /scenes\.0\.nodes\.0/],
    ["more nodes than anything has", arm({ doc: { nodes: Array.from({ length: 20_001 }, () => ({})) } }), /nodes: /],
    ["compression", arm({ doc: { extensionsRequired: ["KHR_draco_mesh_compression"] } }), /KHR_draco_mesh_compression/],
  ])("refuses %s in words", (_, file, message) => {
    expect(() => readRiggedGltf(file)).toThrow(ImportBodyError);
    expect(() => readRiggedGltf(file)).toThrow(message);
  });

  it("walks each node once, so a small file can't take forever", () => {
    const nodes = Array.from({ length: 40 }, (_, i) => (i < 39 ? { children: [i + 1, i + 1] } : { mesh: 0 }));
    const file = arm({ doc: { nodes, scenes: [{ nodes: [0] }], skins: [{ joints: [0] }] } });
    expect(() => readRiggedGltf(file)).toThrow(/hangs from more than one/);
    expect(() => readGltf(file, { mmPerUnit: 1000, upAxis: "y" })).toThrow(/hangs from more than one/);
  });
});
