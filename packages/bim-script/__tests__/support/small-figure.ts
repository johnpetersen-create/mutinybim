import { writeSkinFile, type SkinFile } from "@permitzip/bim-kernel";
import { FIGURE_LIST_FORMAT, type FigureList, type OfferedFigure } from "@permitzip/bim-library";

const SOURCE = { title: "Reed", author: "The tests", license: "CC0-1.0" } as const;

/** The smallest character file there can be, made here: one triangle on one bone, `tall` mm high. */
export function smallFigure(tall = 1700): SkinFile {
  const file = writeSkinFile({
    bones: [{ name: "Root", parent: -1, at: [0, 0, 0] }],
    positions: Float32Array.from([0, 0, 0, 0, 400, 0, 0, 0, tall]), normals: Float32Array.from([1, 0, 0, 1, 0, 0, 1, 0, 0]), uvs: new Float32Array(6),
    boneIndex: new Uint16Array(12), boneWeight: Float32Array.from([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]), indices: Uint32Array.from([0, 1, 2]),
    pieces: [{ material: 0, from: 0, count: 3 }], materials: [{ name: "Reed", color: "#336633", metalness: 0, roughness: 0.7, bothSides: true }],
    pictures: [], moves: [], notes: [],
  }, SOURCE);
  if (typeof file === "string") throw new Error(file);
  return file;
}

/** How a list offers it. */
export const offered = (id: string, { info, bytes }: SkinFile): OfferedFigure => ({ id, name: `Someone called ${id}`, digest: info.digest, bytes: bytes.length, source: SOURCE, motions: {} });
export const listOf = (...figures: OfferedFigure[]): FigureList => ({ format: FIGURE_LIST_FORMAT, version: 1, figures });
