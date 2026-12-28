// SPDX-License-Identifier: Apache-2.0
import { writeSkinFile, type SkinFile } from "@permitzip/bim-kernel";

/** The smallest character file there can be: one triangle on one bone, with a picture, as a server keeps it. */
export function smallCharacter(title = "Reed"): SkinFile {
  const picture = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 2, 0, 0, 0, 2]);
  const file = writeSkinFile({
    bones: [{ name: "Root", parent: -1, at: [0, 0, 0] }],
    positions: Float32Array.from([0, 0, 0, 0, 400, 0, 0, 0, 1700]), normals: Float32Array.from([1, 0, 0, 1, 0, 0, 1, 0, 0]), uvs: Float32Array.from([0, 0, 1, 0, 0, 1]),
    boneIndex: new Uint16Array(12), boneWeight: Float32Array.from([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]), indices: Uint32Array.from([0, 1, 2]),
    pieces: [{ material: 0, from: 0, count: 3 }], materials: [{ name: "Reed", color: "#336633", metalness: 0, roughness: 0.7, bothSides: true, picture: 0 }],
    pictures: [{ type: "image/png", bytes: picture }], moves: [], notes: [],
  }, { title, author: "The tests", license: "CC0-1.0" });
  if (typeof file === "string") throw new Error(file);
  return file;
}
