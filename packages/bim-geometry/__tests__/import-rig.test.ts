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
    expect(rig.materials).toEqual([{ name: "Cloth", color: "#ff8000", metalness: 0, roughness: 0.8, bothSides: true, picture: 0, normal: 1, normalScale: 0.5, shine: 1 }]);
    expect(rig.pictures.map((p) => [p.type, p.bytes.length])).toEqual([["image/png", 24], ["image/png", 24]]);
    expect(rig.notes).toEqual(["1 material tints its picture; the picture is shown as it is"]);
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

  it.each([
    ["cut where its picture is clear", { alphaMode: "MASK", alphaCutoff: 0.4, pbrMetallicRoughness: { baseColorTexture: { index: 0 } } }, { cutout: 0.4 }],
    ["cut low on a soft edge, so the ends of hairs stay", { alphaMode: "BLEND", pbrMetallicRoughness: { baseColorTexture: { index: 0 } } }, { cutout: 0.35 }],
    ["seen through all over", { alphaMode: "BLEND", pbrMetallicRoughness: { baseColorFactor: [1, 1, 1, 0.3] } }, { opacity: 0.3 }],
  ])("reads a material %s", (_, material, want) => {
    const [read] = readRiggedGltf(arm({ doc: { materials: [material] } })).materials;
    expect({ cutout: read?.cutout, opacity: read?.opacity }).toEqual({ cutout: undefined, opacity: undefined, ...want });
  });

  it("says what it left out", () => {
    const { notes } = readRiggedGltf(arm({ prim: { targets: [{}] }, doc: { animations: [{ name: "Blink", channels: [], samplers: [] }], cameras: [{}], materials: [{ alphaMode: "BLEND", pbrMetallicRoughness: { baseColorTexture: { index: 0 }, baseColorFactor: [0.5, 1, 1, 1] } }] } }));
    expect(notes.join("\n")).toMatch(/movement Blink didn't come in/);
    expect(notes.join("\n")).toMatch(/face shapes/);
    expect(notes.join("\n")).toMatch(/1 material with a soft see-through edge has a clean one here/);
    expect(notes.join("\n")).toMatch(/1 material tints its picture/);
  });

  /** The upper bone turns a quarter about the file's front and back, while the lower one goes a metre forward or slides back under it. */
  const moving = (name: string, along: number, times: readonly number[] = [0, 1, 2]) => arm({
    doc: { animations: [{ name, channels: [{ sampler: 0, target: { node: 2, path: "rotation" } }, { sampler: 1, target: { node: 1, path: "translation" } }, { sampler: 1, target: { node: 0, path: "weights" } }], samplers: [{ input: 9, output: 10 }, { input: 9, output: 11 }] }] },
    more: [["SCALAR", 5126, times], ["VEC4", 5126, [0, 0, 0, 1, 0, 0, Math.SQRT1_2, Math.SQRT1_2, 0, 0, 0, 1]], ["VEC3", 5126, [0, 0, 0, 0, 0.1, along / 2, 0, 0, along]]],
  });

  it("brings its movements as the positions its bones go through", () => {
    const { moves: [walk], notes } = readRiggedGltf(moving("Walk", 1));
    expect(notes).toEqual(["1 material tints its picture; the picture is shown as it is"]);
    expect(walk).toMatchObject({ name: "Walk", seconds: 2, center: 0, travelMm: 1000 });
    // Only the bone that turns beside the one it hangs from, about the part's forward axis.
    expect(walk?.turns.map((t) => t.bone)).toEqual([1]);
    const by = walk?.turns[0]?.by ?? [];
    expect(by).toHaveLength(48);
    expect([0, 4, 8, 12].map((p) => by.slice(p * 3, p * 3 + 3))).toEqual([[0, 0, 0], [45, 0, 0], [90, 0, 0], [45, 0, 0]]);
    // It rises 100 mm half way, and the metre it covers is the ground's, not the figure's.
    expect(walk?.shift.slice(8 * 3, 8 * 3 + 3)).toEqual([0, 0, 100]);
    expect(readRiggedGltf(moving("Walk", 1), { moves: [] }).moves).toEqual([]);
    expect(() => readRiggedGltf(moving("Walk", 1), { moves: ["Run"] })).toThrow(/no movement "Run".*are Walk/);
    expect(() => readRiggedGltf(moving("Walk", 1, [0, 2, 1]))).toThrow(/keys that don't match/);
  });

  it.each([
    // It leaves at 4 m/s upwards and comes back at 4 m/s down, between two keys in the same place. The bone below leaves and comes back turning.
    ["CUBICSPLINE", 1000, 2 * Math.atan(0.5) * 180 / Math.PI], ["LINEAR", 0, 0], ["STEP", 0, 0],
  ])("follows a movement's %s keys", (interpolation, rise, turn) => {
    const cubic = interpolation === "CUBICSPLINE";
    const keys = (at: readonly number[], out: readonly number[]) => (cubic ? [...at.map(() => 0), ...at, ...out, ...out.map((v) => -v), ...at, ...at.map(() => 0)] : [...at, ...at]);
    const { moves: [hop] } = readRiggedGltf(arm({
      doc: { animations: [{ name: "Hop", channels: [{ sampler: 0, target: { node: 1, path: "translation" } }, { sampler: 1, target: { node: 2, path: "rotation" } }], samplers: [{ input: 9, output: 10, interpolation }, { input: 9, output: 11, interpolation }] }] },
      more: [["SCALAR", 5126, [0, 1]], ["VEC3", 5126, keys([0, 0, 0], [0, 4, 0])], ["VEC4", 5126, keys([0, 0, 0, 1], [0, 0, 2, 0])]],
    }));
    expect(hop?.shift.slice(8 * 3, 8 * 3 + 3)).toEqual([0, 0, rise]);
    const by = hop?.turns[0]?.by.slice(8 * 3, 8 * 3 + 3) ?? [0, 0, 0];
    expect(Math.hypot(...by)).toBeCloseTo(turn, 1);
  });

  it("uses elapsed seconds for the tangents and rejects ambiguous movement keys", () => {
    const movement = (interpolation: string, times: number[], values: number[], repeat = false) => {
      const channel = { sampler: 0, target: { node: 1, path: "translation" } };
      return arm({
        doc: { animations: [{ name: "Rise", channels: repeat ? [channel, channel] : [channel], samplers: [{ input: 9, output: 10, interpolation }] }] },
        more: [["SCALAR", 5126, times], ["VEC3", 5126, values]],
      });
    };
    const still = [0, 0, 0];
    // +4 and −4 m/s over two seconds give 2 m of rise at the midpoint.
    const cubic = [...still, ...still, 0, 4, 0, 0, -4, 0, ...still, ...still];
    expect(readRiggedGltf(movement("CUBICSPLINE", [0, 2], cubic)).moves[0]?.shift[8 * 3 + 2]).toBe(2000);
    const pair = [...still, ...still];
    for (const invalid of [
      movement("BEZIER", [0, 1], pair),
      movement("LINEAR", [0, 0], pair),
      movement("LINEAR", [-1, 1], pair),
      movement("LINEAR", [0, 1], [...pair, ...still]),
      movement("LINEAR", [0, 1], pair, true),
    ]) expect(() => readRiggedGltf(invalid)).toThrow(/movement Rise/);
  });

  it.each([1, -1])("turns a bone as far each moment as the last between two keys, whichever sign its turn is written with (%s)", (sign) => {
    const { moves: [swing] } = readRiggedGltf(arm({
      doc: { animations: [{ name: "Swing", channels: [{ sampler: 0, target: { node: 2, path: "rotation" } }], samplers: [{ input: 9, output: 10 }] }] },
      more: [["SCALAR", 5126, [0, 1]], ["VEC4", 5126, [0, 0, 0, 1, 0, 0, sign * Math.sqrt(3) / 2, sign / 2]]],
    }));
    const by = swing?.turns[0]?.by ?? [];
    expect([0, 4, 8, 12].map((p) => Math.hypot(...by.slice(p * 3, p * 3 + 3)))).toEqual([0, 30, 60, 90].map((deg) => expect.closeTo(deg, 1)));
  });

  it("doesn't give a second back to what the file already draws from both sides", () => {
    const thin = { doc: { materials: [{ name: "Hair", doubleSided: true }] } };
    const once = readRiggedGltf(arm(thin));
    expect(once.materials[0]?.bothSides).toBe(true);
    const [a = 0, b = 0, c = 0] = [...once.indices];
    const twice = arm({ doc: { ...thin.doc, meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1, TEXCOORD_0: 2, JOINTS_0: 3, WEIGHTS_0: 4 }, indices: 9, material: 0 }] }] }, more: [["SCALAR", 5123, [a, b, c, a, c, b]]] });
    expect(readRiggedGltf(twice).materials[0]?.bothSides).toBe(false);
  });

  it("stands as one of its movements begins when asked, not as it was drawn", () => {
    // The movement starts with the upper bone already turned a quarter.
    const turned = [0, 0, Math.SQRT1_2, Math.SQRT1_2];
    const file = arm({ doc: { animations: [{ name: "Rest", channels: [{ sampler: 0, target: { node: 2, path: "rotation" } }], samplers: [{ input: 9, output: 10 }] }] }, more: [["SCALAR", 5126, [0, 1]], ["VEC4", 5126, [...turned, ...turned]]] });
    const standing = readRiggedGltf(file, { stand: "Rest" });
    expect([...standing.positions]).toEqual([...readRiggedGltf(arm({ upper: { rotation: turned } })).positions]);
    expect([...standing.positions]).not.toEqual([...readRiggedGltf(file).positions]);
    // Nothing is left for its joints to do.
    expect(standing.moves[0]?.turns ?? []).toEqual([]);
    expect(() => readRiggedGltf(file, { stand: "Run" })).toThrow(/no movement "Run" to stand as.*are Rest/);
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
