// SPDX-License-Identifier: Apache-2.0
import type { RiggedBody } from "@permitzip/bim-geometry";
import { z } from "zod";
import { toHex } from "../authorship/canonical";
import { sha384Digest } from "../authorship/sha384";
import { readPictureFile } from "../picture-bytes";

/**
 * A surface from another program that bends with its bones, kept beside the
 * model as a mesh file is (`mesh-file.ts`: the same record, store and
 * loading) and drawn by a `skin` that names it. It isn't a closed solid, so
 * it is a format of its own, and nothing measures or exports it as one.
 *
 * File layout (little-endian), in the part's own frame, millimetres, z up:
 *
 *   bytes 0–7    "MBSKIN01" (ASCII)
 *   bytes 8–11   point count V (uint32)
 *   bytes 12–15  triangle count T (uint32)
 *   bytes 16–19  length J of the description (uint32), a multiple of 4
 *   then         J bytes of JSON: bones, materials, pictures, who made it (`headSchema`)
 *   then         V × 3 float32 places, V × 3 float32 normals, V × 2 float32 picture coordinates (up from the lower edge)
 *   then         V × 4 uint16 bones, V × 4 uint16 shares of 65,535
 *   then         T × 3 uint32 points, counter-clockwise from outside, in the order of its pieces
 *   then         each picture's own bytes
 */
export const SKIN_FILE_FORMAT = "mbskin";
const MAGIC = "MBSKIN01";
const HEADER_BYTES = 20;
const POINT_BYTES = 48;
/** Bones a point follows. */
const EACH = 4;
const FULL = 65_535;

/** Everyone who wears one draws it again, so it is far less than a still body may be. */
export const SKIN_FILE_LIMITS = { /** What a store keeps of any one file. */ bytes: 15_600_016, vertices: 120_000, triangles: 80_000, bones: 256, materials: 32, pictures: 16, moves: 12, poses: 16, headBytes: 200_000, extentMm: 300_000 } as const;

const at = z.number().int().min(0);
const text = (most: number) => z.string().trim().min(1).max(most);
const share = z.number().min(0).max(1);
const point = z.tuple([z.number(), z.number(), z.number()]);

/** Who made it and what they allow. Kept in the file, so it goes wherever the surface does. */
export const skinFileSourceSchema = z.object({
  title: text(200),
  author: text(200),
  /** An SPDX id where there is one, such as CC0-1.0 or CC-BY-4.0. */
  license: text(200),
  url: z.string().max(500).regex(/^https:\/\/\S+$/, "a link that starts with https://").optional(),
});
export type SkinFileSource = z.infer<typeof skinFileSourceSchema>;

const boneSchema = z.object({
  name: z.string().min(1).max(120),
  /** The bone it hangs from, by its place in the list; always before it. -1: none. */
  parent: z.number().int().min(-1),
  /** Where it turns, every joint at 0. */
  at: point,
});
export type SkinFileBone = z.infer<typeof boneSchema>;
const materialSchema = z.object({
  name: text(80),
  color: z.string().regex(/^#[0-9a-f]{6}$/),
  metalness: share,
  roughness: share,
  bothSides: z.boolean(),
  /** The picture its colors are in, by its place in `pictures`. */
  picture: at.optional(),
  /** The picture of which way its surface faces, and how strongly (0 to 4). */
  normal: at.optional(),
  normalScale: z.number().min(0).max(4).optional(),
  /** The picture of what shines: green is roughness and blue is metal. */
  shine: at.optional(),
  /** Not there where its colors cover less than this. */
  cutout: z.number().gt(0).max(1).optional(),
  opacity: z.number().gt(0).max(1).optional(),
});
export type SkinFileMaterial = z.infer<typeof materialSchema>;
const moveSchema = z.object({
  name: text(80),
  seconds: z.number().positive(),
  /** For each position, the axis times the degrees about it, beside the bone it hangs from: x forward, y left, z up. */
  turns: z.array(z.object({ bone: at, by: z.array(z.number()).length(SKIN_FILE_LIMITS.poses * 3) })).max(SKIN_FILE_LIMITS.bones),
  /** The bone the rest hangs from, and how far from its place it is at each position. */
  center: at,
  shift: z.array(z.number()).length(SKIN_FILE_LIMITS.poses * 3),
  travelMm: z.number().min(0),
});
/** One of a file's own movements, as the positions its bones go through. */
export type SkinFileMove = z.infer<typeof moveSchema>;
const movesSchema = z.array(moveSchema).max(SKIN_FILE_LIMITS.moves).optional();
const pictureSchema = z.object({ digest: z.string(), type: z.enum(["image/png", "image/jpeg"]), width: at, height: at });
export type SkinFilePicture = z.infer<typeof pictureSchema>;

const bonesSchema = z.array(boneSchema).min(1).max(SKIN_FILE_LIMITS.bones);
const materialsSchema = z.array(materialSchema).min(1).max(SKIN_FILE_LIMITS.materials);
const headSchema = z.object({
  bones: bonesSchema,
  materials: materialsSchema,
  /** How many triangles wear each material, in turn. */
  pieces: z.array(at),
  /** How long each picture is. */
  pictures: z.array(at).max(SKIN_FILE_LIMITS.pictures),
  moves: movesSchema,
  source: skinFileSourceSchema,
});

/** What the model keeps about one: enough to choose bodies for its bones without the file. */
export const skinFileInfoSchema = z.object({
  digest: z.string(),
  format: z.literal(SKIN_FILE_FORMAT),
  bytes: at,
  vertices: at,
  triangles: at,
  unit: z.literal("mm"),
  bounds: z.object({ min: point, max: point }),
  bones: bonesSchema,
  materials: materialsSchema,
  pictures: z.array(pictureSchema).max(SKIN_FILE_LIMITS.pictures),
  moves: movesSchema,
  source: skinFileSourceSchema,
});
export type SkinFileInfo = z.infer<typeof skinFileInfoSchema>;

/** One of its pictures as a painted picture names it: the file it is in, and which it is there. */
export function skinPicture({ digest, pictures }: Pick<SkinFileInfo, "digest" | "pictures">, place: number): { readonly fileId: string; readonly contentHash: string } | null {
  const picture = pictures[place];
  return picture ? { fileId: `${digest}#${place}`, contentHash: picture.digest } : null;
}

/** One read back, checked. */
export interface SkinFile {
  readonly info: SkinFileInfo;
  /** The file itself, to pass on. */
  readonly bytes: Uint8Array;
  readonly positions: Float32Array;
  readonly normals: Float32Array;
  readonly uvs: Float32Array;
  /** Four for a point; its shares add up to 1. */
  readonly boneIndex: Uint16Array;
  readonly boneWeight: Float32Array;
  readonly indices: Uint32Array;
  /** Its triangles by material: `from` and `count` are places in `indices`. */
  readonly pieces: readonly { readonly material: number; readonly from: number; readonly count: number }[];
  /** Each of `info.pictures`' own bytes. */
  readonly pictures: readonly Uint8Array[];
}

/** A separate, checked file for geometry workers. Retain the rig, material boundaries
 * and attribution, without passing texture files, their references or movement clips.
 * A placed part supplies its own pose, so all bone weights must be preserved. */
export function skinGeometryFile(file: SkinFile): SkinFile | string {
  const { bones, materials, source } = file.info;
  return writeSkinFile({
    positions: file.positions, normals: file.normals, uvs: file.uvs, indices: file.indices,
    boneIndex: file.boneIndex, boneWeight: file.boneWeight, bones, pieces: file.pieces,
    materials: materials.map(({ name, color, metalness, roughness, bothSides, opacity }) =>
      ({ name, color, metalness, roughness, bothSides, ...(opacity === undefined ? {} : { opacity }) })),
    pictures: [], moves: [], notes: [],
  }, source);
}

/** Whether these bytes say they are one. */
export function isSkinFile(bytes: Uint8Array): boolean {
  return bytes.length >= HEADER_BYTES && [...MAGIC].every((c, i) => bytes[i] === c.charCodeAt(0));
}

/** The file of a surface read from another program (bim-geometry `readRiggedGltf`), or why it can't be kept. */
export function writeSkinFile(rig: RiggedBody, source: SkinFileSource): SkinFile | string {
  const head: z.infer<typeof headSchema> = {
    bones: rig.bones.map(({ name, parent, at: [x, y, z] }) => ({ name, parent, at: [x, y, z] })),
    materials: rig.pieces.map(({ material }) => {
      const m = rig.materials[material];
      if (!m) throw new Error(`The surface wears material ${material}, which it doesn't have`);
      return { ...m };
    }),
    pieces: rig.pieces.map((p) => p.count / 3),
    pictures: rig.pictures.map((p) => p.bytes.length),
    ...(rig.moves.length > 0 ? { moves: rig.moves.map((m) => ({ ...m, turns: m.turns.map(({ bone, by }) => ({ bone, by: [...by] })), shift: [...m.shift] })) } : {}),
    source,
  };
  const json = new TextEncoder().encode(JSON.stringify(head));
  const headBytes = Math.ceil(json.length / 4) * 4;
  const vertices = rig.positions.length / 3;
  const order = rig.pieces.flatMap((p) => [rig.indices.subarray(p.from, p.from + p.count)]);
  const corners = order.reduce((sum, list) => sum + list.length, 0);
  const pictureBytes = head.pictures.reduce((sum, n) => sum + n, 0);
  const bytes = new Uint8Array(HEADER_BYTES + headBytes + vertices * POINT_BYTES + corners * 4 + pictureBytes);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < MAGIC.length; i++) bytes[i] = MAGIC.charCodeAt(i);
  view.setUint32(8, vertices, true);
  view.setUint32(12, corners / 3, true);
  view.setUint32(16, headBytes, true);
  bytes.fill(32, HEADER_BYTES, HEADER_BYTES + headBytes).set(json, HEADER_BYTES);
  let to = HEADER_BYTES + headBytes;
  for (const list of [rig.positions, rig.normals, rig.uvs]) for (const v of list) { view.setFloat32(to, v, true); to += 4; }
  for (const v of rig.boneIndex) { view.setUint16(to, v, true); to += 2; }
  for (const v of rig.boneWeight) { view.setUint16(to, Math.round(v * FULL), true); to += 2; }
  for (const list of order) for (const v of list) { view.setUint32(to, v, true); to += 4; }
  for (const p of rig.pictures) { bytes.set(p.bytes, to); to += p.bytes.length; }
  // Read back as anyone will, so nothing is kept that can't be drawn.
  return readSkinFile(sha384Digest(bytes), bytes);
}

function headOf(bytes: Uint8Array): z.infer<typeof headSchema> | string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    return "what it says of itself can't be read";
  }
  const head = headSchema.safeParse(parsed);
  if (head.success) return head.data;
  const [issue] = head.error.issues;
  return `what it says of itself isn't right (${issue?.path.join(".") || "all of it"}: ${issue?.message ?? "not as expected"})`;
}

/**
 * The digests of the pictures in a file, worked out away from the page (Web Crypto), for `readSkinFile`: they are
 * most of a file and most of the time it takes to read one. Null when there is no Web Crypto or the file is damaged.
 */
export async function skinPictureDigests(bytes: Uint8Array): Promise<readonly string[] | null> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle || !isSkinFile(bytes)) return null;
  const headBytes = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(16, true);
  if (headBytes > SKIN_FILE_LIMITS.headBytes || HEADER_BYTES + headBytes > bytes.length) return null;
  const head = headOf(bytes.subarray(HEADER_BYTES, HEADER_BYTES + headBytes));
  if (typeof head === "string") return null;
  let from = bytes.length - head.pictures.reduce((sum, n) => sum + n, 0);
  if (from < 0) return null;
  const out: string[] = [];
  for (const length of head.pictures) out.push(`sha384:${toHex(new Uint8Array(await subtle.digest("SHA-384", Uint8Array.from(bytes.subarray(from, (from += length))))))}`);
  return out;
}

/** One read back from its bytes, which are already known to match `digest`, or why it can't be used. Every number is checked: it is data from outside. `known` is what `skinPictureDigests` made of the same bytes. */
export function readSkinFile(digest: string, bytes: Uint8Array, known: readonly string[] | null = null): SkinFile | string {
  if (!isSkinFile(bytes)) return "it isn't a surface file (MBSKIN01)";
  if (bytes.length > SKIN_FILE_LIMITS.bytes) return `it comes to ${Math.ceil(bytes.length / 1e6)} MB with its pictures; at most ${Math.floor(SKIN_FILE_LIMITS.bytes / 1e6)}. Save its pictures as JPEG, or make them smaller`;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const [vertices, triangles, headBytes] = [view.getUint32(8, true), view.getUint32(12, true), view.getUint32(16, true)];
  const { vertices: mostVertices, triangles: mostTriangles, headBytes: mostHead, extentMm } = SKIN_FILE_LIMITS;
  if (vertices > mostVertices || triangles > mostTriangles) return `it has ${vertices} points and ${triangles} triangles; at most ${mostVertices} and ${mostTriangles}`;
  if (vertices === 0 || triangles === 0) return "it has nothing to draw";
  if (headBytes > mostHead || HEADER_BYTES + headBytes > bytes.length) return "what it says of itself is too long";
  const head = headOf(bytes.subarray(HEADER_BYTES, HEADER_BYTES + headBytes));
  if (typeof head === "string") return head;
  const { bones, materials, source } = head;
  const pictureBytes = head.pictures.reduce((sum, n) => sum + n, 0);
  if (bytes.length !== HEADER_BYTES + headBytes + vertices * POINT_BYTES + triangles * 12 + pictureBytes) return "its length doesn't match the counts in it";
  if (bones.some((b, i) => b.parent >= i)) return "a bone hangs from one listed after it";
  if (head.pieces.length !== materials.length || head.pieces.reduce((sum, n) => sum + n, 0) !== triangles) return "its triangles don't all have a material";
  if (materials.some((m) => [m.picture, m.normal, m.shine].some((p) => p !== undefined && p >= head.pictures.length))) return "a material names a picture it doesn't have";

  let from = HEADER_BYTES + headBytes;
  const floats = (count: number): Float32Array | null => {
    const out = new Float32Array(count);
    let sound = true;
    for (let i = 0; i < count; i++, from += 4) sound = Number.isFinite((out[i] = view.getFloat32(from, true))) && sound;
    return sound ? out : null;
  };
  const [positions, normals, uvs] = [floats(vertices * 3), floats(vertices * 3), floats(vertices * 2)];
  if (!positions || !normals || !uvs) return "it has a point that isn't a number";
  const boneIndex = new Uint16Array(vertices * EACH);
  for (let i = 0; i < boneIndex.length; i++, from += 2) if ((boneIndex[i] = view.getUint16(from, true)) >= bones.length) return "a point follows a bone it doesn't have";
  const boneWeight = new Float32Array(vertices * EACH);
  for (let v = 0; v < vertices; v++) {
    let sum = 0;
    for (let k = 0; k < EACH; k++) sum += view.getUint16(from + k * 2, true);
    if (sum === 0) return "a point follows no bone";
    for (let k = 0; k < EACH; k++, from += 2) boneWeight[v * EACH + k] = view.getUint16(from, true) / sum;
  }
  const indices = new Uint32Array(triangles * 3);
  for (let i = 0; i < indices.length; i++, from += 4) if ((indices[i] = view.getUint32(from, true)) >= vertices) return `triangle ${Math.floor(i / 3) + 1} names a point that isn't in it`;
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i++) {
    const [axis, value] = [i % 3, positions[i] ?? 0];
    min[axis] = Math.min(min[axis] ?? 0, value);
    max[axis] = Math.max(max[axis] ?? 0, value);
  }
  if (min.some((low, axis) => (max[axis] ?? 0) - low > extentMm)) return `it is more than ${extentMm / 1000} m across`;

  const infos: SkinFilePicture[] = [];
  const pictures: Uint8Array[] = [];
  for (const [i, length] of head.pictures.entries()) {
    const picture = bytes.subarray(from, (from += length));
    const file = readPictureFile(picture);
    if ("problem" in file) return `its picture ${i + 1} can't be used: ${file.problem}`;
    if (file.mime === "image/webp") return `its picture ${i + 1} isn't PNG or JPEG`;
    pictures.push(picture);
    infos.push({ digest: known?.[i] ?? sha384Digest(picture), type: file.mime, width: file.widthPx, height: file.heightPx });
  }
  let start = 0;
  const pieces = head.pieces.map((count, material) => ({ material, from: start, count: (start += count * 3, count * 3) }));
  return {
    info: { digest, format: SKIN_FILE_FORMAT, bytes: bytes.length, vertices, triangles, unit: "mm", bounds: { min, max }, bones, materials, pictures: infos, ...(head.moves ? { moves: head.moves } : {}), source },
    bytes, positions, normals, uvs, boneIndex, boneWeight, indices, pieces, pictures,
  };
}
