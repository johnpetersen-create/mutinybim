// SPDX-License-Identifier: Apache-2.0
import type { RiggedBody } from "@permitzip/bim-geometry";
import { meshFileId, partTypeDefinitionSchema, writeSkinFile, type PartTypeDefinition, type SkinFile } from "../../src";

/** A PNG's first bytes: enough to say it is one, 2 by 2. */
export const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 2, 0, 0, 0, 2]);
export const SOURCE = { title: "Reed", author: "The tests", license: "CC0-1.0" };

/** A square tube 1 m tall of `rows` rings, following three bones up it: root at the ground, knee half way up, tip near the top. */
export function tube(rows = 21, change: Partial<RiggedBody> = {}): RiggedBody {
  const positions: number[] = [], normals: number[] = [], uvs: number[] = [], boneIndex: number[] = [], boneWeight: number[] = [], indices: number[] = [];
  for (let r = 0; r < rows; r++) for (let j = 0; j <= 4; j++) {
    const [turn, up] = [(j % 4) * (Math.PI / 2), r / (rows - 1)];
    positions.push(Math.cos(turn) * 50, Math.sin(turn) * 50, up * 1000);
    normals.push(Math.cos(turn), Math.sin(turn), 0);
    uvs.push(j / 4, up);
    const above = up < 0.4 ? 0 : up > 0.6 ? 1 : (up - 0.4) / 0.2;
    boneIndex.push(up > 0.9 ? 2 : 1, 0, 0, 0);
    boneWeight.push(above, 1 - above, 0, 0);
    if (r > 0 && j > 0) indices.push((r - 1) * 5 + j - 1, (r - 1) * 5 + j, r * 5 + j, (r - 1) * 5 + j - 1, r * 5 + j, r * 5 + j - 1);
  }
  return {
    bones: [{ name: "Root", parent: -1, at: [0, 0, 0] }, { name: "Knee", parent: 0, at: [0, 0, 500] }, { name: "Tip", parent: 1, at: [0, 0, 900] }],
    positions: Float32Array.from(positions), normals: Float32Array.from(normals), uvs: Float32Array.from(uvs), boneIndex: Uint16Array.from(boneIndex), boneWeight: Float32Array.from(boneWeight), indices: Uint32Array.from(indices),
    pieces: [{ material: 0, from: 0, count: indices.length }], materials: [{ name: "Reed", color: "#336633", metalness: 0, roughness: 0.7, bothSides: false, picture: 0 }], pictures: [{ type: "image/png", bytes: PNG }], moves: [], notes: [], ...change,
  };
}
export const made = (rig = tube()): SkinFile => {
  const file = writeSkinFile(rig, SOURCE);
  if (typeof file === "string") throw new Error(file);
  return file;
};

const bend = { kind: "revolute", id: "bend", name: "Bend", parent: "ground", child: "top", axis: { at: { x: 0, y: 0, z: 500 }, along: "y" }, value: { formula: "bend" } };
export const reed = (file: SkinFile, surface: object = {}): PartTypeDefinition => partTypeDefinitionSchema.parse({
  familyName: "Reed", typeName: "1 m", category: "generic", typeParams: [], typeValues: {}, connectors: [], geometry: [], symbol: [], tagFields: ["mark"], source: { kind: "script" },
  instanceParams: [{ name: "bend", label: "Bend", kind: "angle", default: 0, min: 0, max: 90 }],
  model: {
    schema: 3, id: "reed", planDisplay: "model", referencePlanes: [], sketches: [], profiles: [], symbols: [], types: [], closures: [],
    features: [{ kind: "skin", id: "skin", name: "Reed", operation: "join", patches: [], surface: { fileId: meshFileId(file.info.digest), contentHash: file.info.digest, bones: ["ground", "top", "top"], materials: ["#445544"], ...surface } }],
    bodies: [{ id: "top", name: "Top", features: [] }], joints: [bend],
  },
});
