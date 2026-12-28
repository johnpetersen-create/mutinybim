import type { SkinFileInfo } from "@permitzip/bim-kernel";
import type { SkinFileRead } from "./kit-parts";

/** What each file a script was given is, for `PartBuilder.skinFile`. */
export const readSkinFiles = new WeakMap<SkinFileRead, SkinFileInfo>();

/** A character's file as a script is given it. */
export function skinFileRead(fileId: string, info: SkinFileInfo): SkinFileRead {
  const file: SkinFileRead = {
    fileId, digest: info.digest, source: info.source, bounds: info.bounds, vertices: info.vertices, triangles: info.triangles,
    bones: info.bones.map(({ name, parent, at }) => ({ name, parent: info.bones[parent]?.name ?? null, at })),
    moves: (info.moves ?? []).map(({ name, seconds, travelMm }) => ({ name, seconds, travel: travelMm })),
    materials: info.materials.map(({ name, color, roughness, metalness, picture, normal, shine }) => ({ name, color, roughness, metalness, picture: picture !== undefined, normal: normal !== undefined, shine: shine !== undefined })),
  };
  readSkinFiles.set(file, info);
  return file;
}
