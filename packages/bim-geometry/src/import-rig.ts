// SPDX-License-Identifier: Apache-2.0
import { decodeDataUri, det3, mul, openGltf, placedNodes, type GltfDoc, type GltfFile, type GltfPrimitive, type Mat } from "./gltf-file";
import { ImportBodyError } from "./import-limits";
import type { RigBone, RiggedBody, RigMaterial, RigPicture, Vec3Tuple } from "./program";
import { readRigMoves, standingAs } from "./rig-moves";

/**
 * A surface that bends, from another program: the triangles of a glTF 2.0
 * file that follow its bones, with their colors and pictures. It comes in as
 * the file stands when it's opened, in millimetres, z up and facing +x, the
 * part's own frame. Its movements come as the positions they go through
 * (`rig-moves.ts`). Cameras, lights and anything the file holds for its own
 * program are left out, and `notes` says so.
 */
export const RIG_LIMITS = {
  /** Both are drawn again for everyone who wears it, so they are far less than a still body may have. */
  vertices: 120_000,
  triangles: 80_000,
  bones: 256,
  materials: 32,
  pictures: 16,
} as const;
/** Bones one point may follow, as drawn. A file with more keeps the strongest. */
export const BONES_EACH = 4;

/** Where the soft edge of a see-through picture is cut: low enough to keep the ends of hairs. */
const SOFT_CUT = 0.35;

const share = (v: unknown, or: number): number => (typeof v === "number" && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : or);
/** glTF colors are light, not screen, values. */
const hex = (v: unknown): string => {
  const c = share(v, 1);
  return Math.round(255 * (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055)).toString(16).padStart(2, "0");
};
const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

/** The file's axes (y up, facing +z) to the part's (z up, facing +x). */
const turned = (x: number, y: number, z: number): Vec3Tuple => [z, x, y];

function pictureType(bytes: Uint8Array): RigPicture["type"] | null {
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "image/png";
  return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff ? "image/jpeg" : null;
}

/** The materials in use and the pictures they need, each once. */
function materialsOf({ doc, bytes }: GltfFile, used: readonly number[]): { materials: RigMaterial[]; pictures: RigPicture[] } {
  const pictures: RigPicture[] = [];
  const known = new Map<number, number>();
  const picture = (texture: { index: number; texCoord?: number } | undefined, what: string): number | undefined => {
    if (!texture) return undefined;
    if ((texture.texCoord ?? 0) !== 0) throw new ImportBodyError(`${what} uses a second set of picture coordinates. Export it with one`);
    const source = doc.textures?.[texture.index]?.source;
    const image = source === undefined ? undefined : doc.images?.[source];
    if (source === undefined || !image) throw new ImportBodyError(`${what} names a picture that isn't in the file`);
    const had = known.get(source);
    if (had !== undefined) return had;
    if (image.bufferView === undefined && !image.uri?.startsWith("data:")) throw new ImportBodyError(`${what} names a picture outside the file. Export it as .glb with its pictures inside`);
    const data = image.bufferView === undefined ? decodeDataUri(image.uri ?? "") : bytes(image.bufferView, "picture");
    const type = pictureType(data);
    if (!type) throw new ImportBodyError(`${what} has a picture that isn't PNG or JPEG. Export it as one of those`);
    if (pictures.length >= RIG_LIMITS.pictures) throw new ImportBodyError(`The file uses more than ${RIG_LIMITS.pictures} pictures. Join them into fewer in the program it came from`);
    known.set(source, pictures.length);
    pictures.push({ type, bytes: data.slice() });
    return pictures.length - 1;
  };
  const materials = used.map((index): RigMaterial => {
    const m = index < 0 ? undefined : doc.materials?.[index];
    if (index >= 0 && !m) throw new ImportBodyError(`The file names material ${index}, which isn't there`);
    const name = typeof m?.name === "string" && m.name.trim() !== "" ? m.name.trim().slice(0, 80) : `Material ${index + 1}`;
    const { baseColorFactor = [], baseColorTexture, metallicFactor, roughnessFactor, metallicRoughnessTexture } = m?.pbrMetallicRoughness ?? {};
    const of = picture(baseColorTexture, name);
    const normal = picture(m?.normalTexture, name);
    const shine = picture(metallicRoughnessTexture, name);
    const mode = m?.alphaMode ?? "OPAQUE";
    const cutout = mode === "OPAQUE" || of === undefined ? undefined : mode === "MASK" ? Math.max(0.01, share(m?.alphaCutoff, 0.5)) : SOFT_CUT;
    const opacity = mode === "BLEND" ? Math.max(0.02, share(baseColorFactor[3], 1)) : 1;
    return {
      name, color: `#${hex(baseColorFactor[0])}${hex(baseColorFactor[1])}${hex(baseColorFactor[2])}`,
      metalness: share(metallicFactor, 1), roughness: share(roughnessFactor, 1), bothSides: m?.doubleSided === true,
      ...(of !== undefined ? { picture: of } : {}),
      ...(normal !== undefined ? { normal, normalScale: Math.min(4, Math.max(0, m?.normalTexture?.scale ?? 1)) } : {}),
      ...(shine !== undefined ? { shine } : {}),
      ...(cutout !== undefined ? { cutout } : {}),
      ...(opacity < 1 ? { opacity } : {}),
    };
  });
  return { materials, pictures };
}

type Skin = readonly { readonly bone: number; readonly move: Mat }[];

interface Bones {
  readonly bones: RigBone[];
  /** The node each one is. */
  readonly nodeOf: readonly number[];
  /** By the file's own number for it, each skin the scene draws with: what a point beside each of its joints is moved by, and which bone that is. */
  readonly skins: ReadonlyMap<number, Skin>;
}

/** Every node a skin in use follows, and where the file stands them. A file may hold other scenes, whose skeletons stay out. */
function bonesOf({ doc, read }: GltfFile, nodes: ReturnType<typeof placedNodes>, mm: number): Bones {
  const worn = new Set(nodes.flatMap(({ node }) => (node.mesh === undefined || node.skin === undefined ? [] : [node.skin])));
  const inUse = [...worn].flatMap((i) => { const skin = doc.skins?.[i]; return skin ? [[i, skin] as const] : []; });
  const wanted = new Set(inUse.flatMap(([, s]) => s.joints));
  if (!doc.skins?.some((s) => s.joints.length > 0)) throw new ImportBodyError("The file has no bones, so nothing in it can bend. Bring it in as a still body, or export it with its skeleton");
  if (wanted.size > RIG_LIMITS.bones) throw new ImportBodyError(`The file has ${count(wanted.size, "bone")}; at most ${RIG_LIMITS.bones}`);
  const place = new Map<number, number>();
  const parents = new Map(nodes.map((n) => [n.index, n.parent]));
  const at = new Map(nodes.map((n) => [n.index, n.at]));
  const bones = nodes.filter((n) => wanted.has(n.index)).map(({ index, node, at: m }, i): RigBone => {
    let above = parents.get(index) ?? -1;
    while (above !== -1 && !place.has(above)) above = parents.get(above) ?? -1;
    place.set(index, i);
    const spot = turned((m[12] ?? 0) * mm, (m[13] ?? 0) * mm, (m[14] ?? 0) * mm);
    return { name: typeof node.name === "string" && node.name !== "" ? node.name.slice(0, 120) : `Bone ${i + 1}`, parent: above === -1 ? -1 : (place.get(above) ?? -1), at: spot };
  });
  const skins = new Map(inUse.map(([number, { joints, inverseBindMatrices }]): [number, Skin] => {
    const back = inverseBindMatrices === undefined ? null : read(inverseBindMatrices, "MAT4", "bones");
    if (back && back.length < joints.length * 16) throw new ImportBodyError("The glTF's bones don't all say where they were bound");
    return [number, joints.map((joint, i) => {
      const [bone, m] = [place.get(joint), at.get(joint)];
      if (bone === undefined || !m) throw new ImportBodyError(`The glTF's bone ${joint} isn't in its scene`);
      return { bone, move: back ? mul(m, back.slice(i * 16, i * 16 + 16)) : m };
    })];
  }));
  return { bones, nodeOf: [...place.keys()], skins };
}

const along = (m: Mat, x: number, y: number, z: number): Vec3Tuple => [
  (m[0] ?? 0) * x + (m[4] ?? 0) * y + (m[8] ?? 0) * z,
  (m[1] ?? 0) * x + (m[5] ?? 0) * y + (m[9] ?? 0) * z,
  (m[2] ?? 0) * x + (m[6] ?? 0) * y + (m[10] ?? 0) * z,
];

/**
 * Which way a surface faces once `m` has moved it, length 1. Its own facing
 * can't be moved as its points are: stretch a slope sideways and it gets
 * flatter, so it faces up more. It goes by the inverse transpose, here as the
 * cofactors, which need no division and still hold where `m` flattens it.
 * Where that says nothing, the surface has no area left, and it keeps the
 * nearest thing to the way it faced.
 */
function faced(m: Mat, x: number, y: number, z: number): Vec3Tuple {
  const [a = 0, b = 0, c = 0, , d = 0, e = 0, f = 0, , g = 0, h = 0, i = 0] = m;
  const way = det3(m) < 0 ? -1 : 1;
  const square: Vec3Tuple = [
    way * ((e * i - f * h) * x + (c * h - b * i) * y + (b * f - c * e) * z),
    way * ((f * g - d * i) * x + (a * i - c * g) * y + (c * d - a * f) * z),
    way * ((d * h - e * g) * x + (b * g - a * h) * y + (a * e - b * d) * z),
  ];
  for (const [nx, ny, nz] of [square, along(m, x, y, z), [x, y, z] as const]) {
    const long = Math.hypot(nx, ny, nz);
    if (long > 0) return [nx / long, ny / long, nz / long];
  }
  return [0, 0, 0];
}

interface PointList {
  /** Its first one's place among all of them. */
  readonly start: number;
  readonly points: number;
  /** Its bones turn it inside out, so its triangles go round the other way. */
  readonly mirrored: boolean;
}

/** Read a rigged glTF file (`.glb`, or `.gltf` with everything inside it). `mmPerUnit`: glTF is in metres, so 1000 unless its maker says otherwise. `moves`: the names of the movements to bring, or all of them. `stand`: the movement whose first position it stands in when nothing moves it, instead of as it was drawn. */
export function readRiggedGltf(file: Uint8Array, { mmPerUnit = 1000, moves: only, stand }: { readonly mmPerUnit?: number; readonly moves?: readonly string[]; readonly stand?: string } = {}): RiggedBody {
  if (!(mmPerUnit > 0) || !Number.isFinite(mmPerUnit)) throw new ImportBodyError("The file's scale must be a positive number (millimetres per file unit)");
  const opened = openGltf(file);
  const gltf = stand === undefined ? opened : standingAs(opened, stand);
  const { doc, read } = gltf;
  const nodes = placedNodes(doc);
  const { bones, nodeOf, skins } = bonesOf(gltf, nodes, mmPerUnit);
  const positions: number[] = [], normals: number[] = [], uvs: number[] = [], boneIndex: number[] = [], boneWeight: number[] = [];
  /** By material, so each is drawn in one go. */
  const drawn = new Map<number, number[]>();
  let still = 0, crowded = 0, shapes = 0;
  /** The points already read, by what names them: most programs keep one list for every material of a character. */
  const lists = new Map<string, PointList>();

  /** Put a piece's points with the rest, where its bones hold them when the file is opened. */
  const addPoints = ({ attributes: { NORMAL, TEXCOORD_0, JOINTS_0, WEIGHTS_0, JOINTS_1, WEIGHTS_1 } }: GltfPrimitive, p: readonly number[], index: readonly number[], skin: Skin): PointList => {
    const points = p.length / 3;
    const start = positions.length / 3;
    const n = NORMAL === undefined ? facing(p, index) : read(NORMAL, "VEC3", "normals");
    const uv = TEXCOORD_0 === undefined ? null : read(TEXCOORD_0, "VEC2", "picture coordinates");
    const pairs = [...(JOINTS_0 !== undefined && WEIGHTS_0 !== undefined ? [[JOINTS_0, WEIGHTS_0] as const] : []), ...(JOINTS_1 !== undefined && WEIGHTS_1 !== undefined ? [[JOINTS_1, WEIGHTS_1] as const] : [])];
    const sets = pairs.map(([j, w]) => ({ joints: read(j, "VEC4", "bones"), weights: read(w, "VEC4", "bone weights") }));
    if ([n.length / 3, ...(uv ? [uv.length / 2] : []), ...sets.flatMap((s) => [s.joints.length / 4, s.weights.length / 4])].some((l) => l < points)) throw new ImportBodyError("The glTF's points don't all say how they are drawn or what they follow");
    let mirrored = 0;
    for (let v = 0; v < points; v++) {
      const pulls = new Map<number, { weight: number; move: Mat }>();
      for (const { joints, weights } of sets) for (let k = 0; k < 4; k++) {
        const weight = weights[v * 4 + k] ?? 0;
        if (!(weight > 0)) continue;
        const joint = skin[joints[v * 4 + k] ?? -1];
        if (!joint) throw new ImportBodyError("The glTF has a point that follows a bone it doesn't have");
        pulls.set(joint.bone, { weight: weight + (pulls.get(joint.bone)?.weight ?? 0), move: joint.move });
      }
      if (pulls.size === 0) throw new ImportBodyError("The glTF has a point that follows no bone");
      const all = [...pulls].sort(([a, x], [b, y]) => y.weight - x.weight || a - b);
      if (all.length > BONES_EACH) crowded++;
      const kept = all.slice(0, BONES_EACH);
      const sum = kept.reduce((s, [, { weight }]) => s + weight, 0);
      const m = new Array<number>(16).fill(0);
      for (const [, { weight, move }] of kept) for (let k = 0; k < 16; k++) m[k] = (m[k] ?? 0) + ((move[k] ?? 0) * weight) / sum;
      const [x = 0, y = 0, z = 0] = along(m, p[v * 3] ?? 0, p[v * 3 + 1] ?? 0, p[v * 3 + 2] ?? 0).map((d, r) => d + (m[r + 12] ?? 0));
      positions.push(...turned(x * mmPerUnit, y * mmPerUnit, z * mmPerUnit));
      normals.push(...turned(...faced(m, n[v * 3] ?? 0, n[v * 3 + 1] ?? 0, n[v * 3 + 2] ?? 0)));
      // A glTF picture's coordinates start at its top.
      uvs.push(uv?.[v * 2] ?? 0, 1 - (uv?.[v * 2 + 1] ?? 0));
      for (let k = 0; k < BONES_EACH; k++) {
        boneIndex.push(kept[k]?.[0] ?? 0);
        boneWeight.push((kept[k]?.[1].weight ?? 0) / sum);
      }
      if (det3(m) < 0) mirrored++;
    }
    return { start, points, mirrored: mirrored > points / 2 };
  };

  const add = (prim: GltfPrimitive, number: number, skin: Skin) => {
    const { POSITION, NORMAL, TEXCOORD_0, JOINTS_0, WEIGHTS_0, JOINTS_1, WEIGHTS_1 } = prim.attributes;
    if ((prim.mode ?? 4) !== 4 || POSITION === undefined) return;
    if (JOINTS_0 === undefined || WEIGHTS_0 === undefined) { still++; return; }
    if (prim.targets?.length) shapes++;
    // Without normals of their own, points face the way this piece's triangles do.
    const key = JSON.stringify([number, POSITION, NORMAL ?? ["of", prim.indices], TEXCOORD_0, JOINTS_0, WEIGHTS_0, JOINTS_1, WEIGHTS_1]);
    const known = lists.get(key);
    const p = known ? null : read(POSITION, "VEC3", "positions");
    const points = known?.points ?? (p?.length ?? 0) / 3;
    if (!known && positions.length / 3 + points > RIG_LIMITS.vertices) throw new ImportBodyError(`The file has more than ${count(RIG_LIMITS.vertices, "corner")}. Simplify it in the program it came from`);
    const index = prim.indices === undefined ? Array.from({ length: points }, (_, i) => i) : read(prim.indices, "SCALAR", "indices");
    for (const v of index) if (!(v < points)) throw new ImportBodyError(`A triangle names corner ${v + 1}, which isn't in the file`);
    const list = known ?? (p ? addPoints(prim, p, index, skin) : { start: 0, points: 0, mirrored: false });
    lists.set(key, list);
    const { start, mirrored } = list;
    const material = prim.material ?? -1;
    const into = drawn.get(material) ?? [];
    drawn.set(material, into);
    for (let t = 0; t + 2 < index.length; t += 3) {
      const [a, b, c] = [start + (index[t] ?? 0), start + (index[t + 1] ?? 0), start + (index[t + 2] ?? 0)];
      if (mirrored) into.push(a, c, b);
      else into.push(a, b, c);
    }
    const total = [...drawn.values()].reduce((s, l) => s + l.length / 3, 0);
    if (total > RIG_LIMITS.triangles) throw new ImportBodyError(`The file has more than ${count(RIG_LIMITS.triangles, "triangle")}. Simplify it in the program it came from`);
  };

  for (const { node } of nodes) {
    if (node.mesh === undefined) continue;
    const mesh = doc.meshes?.[node.mesh];
    if (!mesh) throw new ImportBodyError(`The file names mesh ${node.mesh}, which isn't there`);
    if (node.skin === undefined) { still += mesh.primitives.length; continue; }
    const skin = skins.get(node.skin);
    if (!skin) throw new ImportBodyError(`The file names skeleton ${node.skin}, which isn't there`);
    for (const prim of mesh.primitives) add(prim, node.skin, skin);
  }
  if (drawn.size === 0) throw new ImportBodyError("Nothing the file draws follows its bones. Bind its surface to its skeleton, then export it again");

  const used = [...drawn.keys()];
  if (used.length > RIG_LIMITS.materials) throw new ImportBodyError(`The file wears ${count(used.length, "material")}; at most ${RIG_LIMITS.materials}. Join some in the program it came from`);
  const { materials, pictures } = materialsOf(gltf, used);
  const followed = new Set(boneIndex.filter((_, i) => (boneWeight[i] ?? 0) > 0));
  const moving = readRigMoves(gltf, nodes, bones.map(({ parent }, i) => ({ node: nodeOf[i] ?? -1, parent, points: followed.has(i) })), mmPerUnit, only);
  const indices: number[] = [];
  const pieces = [...drawn.values()].map((list, material) => {
    const from = indices.length;
    for (const v of list) indices.push(v);
    return { material, from, count: list.length };
  });
  const seen = materials.map((m, i): RigMaterial => {
    const list = [...drawn.values()][i] ?? [];
    return m.bothSides && drawnTwice(positions, list) ? { ...m, bothSides: false } : m;
  });
  return {
    bones, positions: Float32Array.from(positions), normals: Float32Array.from(normals), uvs: Float32Array.from(uvs), boneIndex: Uint16Array.from(boneIndex), boneWeight: Float32Array.from(boneWeight),
    indices: Uint32Array.from(indices), pieces, materials: seen, pictures, moves: moving.moves, notes: [...moving.notes, ...leftOut(doc, { still, crowded, shapes }, used)],
  };
}

function leftOut(doc: GltfDoc, { still, crowded, shapes }: { still: number; crowded: number; shapes: number }, used: readonly number[]): string[] {
  const wears = used.flatMap((i) => doc.materials?.[i] ?? []);
  const soft = wears.filter((m) => m.alphaMode === "BLEND" && m.pbrMetallicRoughness?.baseColorTexture !== undefined).length;
  const tinted = wears.filter(({ pbrMetallicRoughness: p }) => p?.baseColorTexture !== undefined && p.baseColorFactor?.slice(0, 3).some((v) => v < 0.98)).length;
  return [
    ...(shapes > 0 ? ["Its face shapes didn't come in, so a face moves only where it has bones"] : []),
    ...(still > 0 ? [`${count(still, "piece")} that ${still === 1 ? "follows" : "follow"} no bone didn't come in`] : []),
    ...(crowded > 0 ? [`${count(crowded, "point")} followed more than ${BONES_EACH} bones and ${crowded === 1 ? "keeps" : "keep"} the strongest ${BONES_EACH}`] : []),
    ...(soft > 0 ? [`${count(soft, "material")} with a soft see-through edge ${soft === 1 ? "has" : "have"} a clean one here`] : []),
    ...(tinted > 0 ? [`${count(tinted, "material")} ${tinted === 1 ? "tints its" : "tint their"} picture; the picture is shown as it is`] : []),
    ...(doc.cameras?.length ? ["Its cameras didn't come in"] : []),
  ];
}

/** Whether most triangles have another in the same place facing back: strands of hair are often drawn so, and a second back would flicker through the first. */
function drawnTwice(p: readonly number[], index: readonly number[]): boolean {
  const spot = (v: number) => [0, 1, 2].map((k) => Math.round((p[v * 3 + k] ?? 0) * 10)).join();
  /** A triangle by its corners' places, from the same one whichever way it goes round. */
  const key = (a: string, b: string, c: string) => (a < b && a < c ? [a, b, c] : b < c ? [b, c, a] : [c, a, b]).join("|");
  const all = new Set<string>();
  const faces: (readonly [string, string, string])[] = [];
  for (let t = 0; t + 2 < index.length; t += 3) {
    const face = [spot(index[t] ?? 0), spot(index[t + 1] ?? 0), spot(index[t + 2] ?? 0)] as const;
    faces.push(face);
    all.add(key(...face));
  }
  return faces.filter(([a, b, c]) => all.has(key(a, c, b))).length > faces.length / 2;
}

/** Which way each corner faces where the file doesn't say, from the triangles round it. */
function facing(p: readonly number[], index: readonly number[]): number[] {
  const out = new Array<number>(p.length).fill(0);
  for (let t = 0; t + 2 < index.length; t += 3) {
    const [a, b, c] = [(index[t] ?? 0) * 3, (index[t + 1] ?? 0) * 3, (index[t + 2] ?? 0) * 3];
    const [ux, uy, uz, vx, vy, vz] = [(p[b] ?? 0) - (p[a] ?? 0), (p[b + 1] ?? 0) - (p[a + 1] ?? 0), (p[b + 2] ?? 0) - (p[a + 2] ?? 0), (p[c] ?? 0) - (p[a] ?? 0), (p[c + 1] ?? 0) - (p[a + 1] ?? 0), (p[c + 2] ?? 0) - (p[a + 2] ?? 0)];
    const n = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
    for (const v of [a, b, c]) for (let k = 0; k < 3; k++) out[v + k] = (out[v + k] ?? 0) + (n[k] ?? 0);
  }
  return out;
}
