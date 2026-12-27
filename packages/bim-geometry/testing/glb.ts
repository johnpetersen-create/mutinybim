// SPDX-License-Identifier: Apache-2.0
/** A .glb of this document, its one buffer made of these lists in order: `views[i]` is buffer view i and, for numbers, accessor i. */
export function glb(doc: Record<string, unknown>, views: readonly (readonly [type: string, component: 5121 | 5123 | 5126, values: readonly number[]] | Uint8Array)[]): Uint8Array {
  const per: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };
  const chunks = views.map((v) => (v instanceof Uint8Array ? v : new Uint8Array((v[1] === 5126 ? Float32Array : v[1] === 5123 ? Uint16Array : Uint8Array).from(v[2]).buffer)));
  const bufferViews: { buffer: 0; byteOffset: number; byteLength: number }[] = [];
  let long = 0;
  for (const c of chunks) { bufferViews.push({ buffer: 0, byteOffset: long, byteLength: c.length }); long += Math.ceil(c.length / 4) * 4; }
  const accessors = views.map((v, bufferView) => (v instanceof Uint8Array ? { componentType: 5121, count: 0, type: "SCALAR" } : { bufferView, componentType: v[1], count: v[2].length / (per[v[0]] ?? 1), type: v[0], ...(v[1] === 5121 && v[0] === "VEC4" && v[2].some((n) => n > 4) ? { normalized: true } : {}) }));
  const text = new TextEncoder().encode(JSON.stringify({ asset: { version: "2.0" }, buffers: [{ byteLength: long }], bufferViews, accessors, ...doc }));
  const json = Math.ceil(text.length / 4) * 4;
  const out = new Uint8Array(12 + 8 + json + 8 + long).fill(32, 20, 20 + json);
  const view = new DataView(out.buffer);
  [0x46546c67, 2, out.length, json, 0x4e4f534a].forEach((n, i) => view.setUint32(i * 4, n, true));
  out.set(text, 20);
  view.setUint32(20 + json, long, true);
  view.setUint32(24 + json, 0x004e4942, true);
  chunks.forEach((c, i) => out.set(c, 28 + json + (bufferViews[i]?.byteOffset ?? 0)));
  return out;
}

/** The first bytes of a PNG 2 by 2: enough to say it is one. */
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 2, 0, 0, 0, 2]);
const still = (x: number, y: number, z: number) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1];

/** A strip 2 m tall on two bones, the upper one hung 1 m up from the lower one, inside a group the file calls Armature. */
export const arm = (change: { doc?: Record<string, unknown>; joints?: readonly number[]; weights?: readonly number[]; normals?: readonly number[]; prim?: Record<string, unknown>; upper?: Record<string, unknown>; index?: readonly number[]; /** Views 9 and on. */ more?: Parameters<typeof glb>[1] } = {}) => glb({
  scene: 0, scenes: [{ nodes: [0, 3] }],
  nodes: [{ name: "Armature", children: [1] }, { name: "Root", children: [2] }, { name: "Upper", translation: [0, 1, 0], ...change.upper }, { mesh: 0, skin: 0 }],
  skins: [{ joints: [1, 2], inverseBindMatrices: 5 }],
  meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1, TEXCOORD_0: 2, JOINTS_0: 3, WEIGHTS_0: 4 }, indices: 6, material: 0, ...change.prim }] }],
  materials: [{ name: "Cloth", doubleSided: true, pbrMetallicRoughness: { metallicRoughnessTexture: { index: 1 }, baseColorFactor: [1, 0.2158605, 0, 1], metallicFactor: 0, roughnessFactor: 0.8, baseColorTexture: { index: 0 } }, normalTexture: { index: 1, scale: 0.5 } }],
  textures: [{ source: 0 }, { source: 1 }], images: [{ bufferView: 7, mimeType: "image/png" }, { bufferView: 8, mimeType: "image/png" }],
  ...change.doc,
}, [
  ["VEC3", 5126, [0, 0, 0, 0.1, 0, 0, 0, 1, 0, 0, 2, 0.25]],
  ["VEC3", 5126, change.normals ?? [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]],
  ["VEC2", 5126, [0, 0, 1, 0, 0, 0.25, 0, 1]],
  ["VEC4", 5121, change.joints ?? [0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 1, 0, 0, 0]],
  ["VEC4", 5126, change.weights ?? [1, 0, 0, 0, 1, 0, 0, 0, 0.25, 0.75, 0, 0, 1, 0, 0, 0]],
  ["MAT4", 5126, [...still(0, 0, 0), ...still(0, -1, 0)]],
  ["SCALAR", 5123, change.index ?? [0, 1, 2, 2, 1, 3]],
  PNG, PNG, ...(change.more ?? []),
]);
