/**
 * A character and its movements, as three.js reads them from FBX files, into
 * one glTF file that MutinyBIM imports: its bones, one surface that follows
 * them, its pictures, and each movement turned onto these bones.
 */
import * as THREE from "three";

export interface FigureMaterial {
  readonly name: string;
  /** PNG or JPEG files. */
  readonly color: Uint8Array;
  readonly normal?: Uint8Array | undefined;
  /** Green is roughness, blue is metal. */
  readonly roughness?: Uint8Array | undefined;
  /** Hair and lashes: there only where the picture covers. */
  readonly clear?: boolean | undefined;
}

export interface FigureClip {
  readonly name: string;
  /** What moves, with its first animation, in the same units as the figure. */
  readonly from: THREE.Object3D;
}

export interface FigureOptions {
  /** The material for each of the surface's own, by its name. */
  readonly material: (name: string) => FigureMaterial;
  readonly clips: readonly FigureClip[];
  /** Bones that keep still in every movement, such as those of a face. */
  readonly still?: RegExp | undefined;
  /** Joints of one leg from the hip down. How long it is says how far a movement made for someone else goes. */
  readonly leg: readonly string[];
  /** Meters to one unit. */
  readonly unit?: number;
  readonly copyright: string;
}

const POSITIONS_A_SECOND = 30;

interface Standing { readonly at: THREE.Vector3; readonly turned: THREE.Quaternion }

const byName = (root: THREE.Object3D) => {
  const bones = new Map<string, THREE.Object3D>();
  root.traverse((o) => { if (isBone(o) && !bones.has(o.name)) bones.set(o.name, o); });
  return bones;
};
const isBone = (o: THREE.Object3D): o is THREE.Bone => o instanceof THREE.Bone;
const isSkinned = (o: THREE.Object3D): o is THREE.SkinnedMesh => o instanceof THREE.SkinnedMesh;
const placeOf = (o: THREE.Object3D) => o.getWorldPosition(new THREE.Vector3());

/** The figure as a binary glTF file. */
export function figureToGlb(figure: THREE.Object3D, options: FigureOptions): Uint8Array {
  const { unit = 0.01 } = options;
  figure.updateMatrixWorld(true);
  const bones: THREE.Bone[] = [];
  const surfaces: THREE.SkinnedMesh[] = [];
  figure.traverse((o) => {
    if (isBone(o)) bones.push(o);
    if (isSkinned(o)) surfaces.push(o);
  });
  const [mesh] = surfaces;
  if (!mesh || surfaces.length > 1) throw new Error(`The figure needs one surface that follows its bones; this one has ${surfaces.length}.`);
  const placeIn = new Map<THREE.Object3D, number>(bones.map((bone, i) => [bone, i]));
  const parents = bones.map((bone) => {
    let up = bone.parent;
    while (up && !placeIn.has(up)) up = up.parent;
    return up ? placeIn.get(up) ?? -1 : -1;
  });
  const rest = bones.map((bone): Standing => {
    const at = new THREE.Vector3(), turned = new THREE.Quaternion(), scale = new THREE.Vector3();
    bone.matrixWorld.decompose(at, turned, scale);
    if (Math.abs(scale.x - 1) > 0.01) throw new Error(`The bone ${bone.name} makes what follows it larger or smaller, which a character file can't.`);
    return { at: at.multiplyScalar(unit), turned };
  });

  const file = new GlbFile();
  const { attributes, triangles } = surfaceOf(mesh, placeIn, unit);
  const shape = {
    POSITION: file.floats("VEC3", attributes.position), NORMAL: file.floats("VEC3", attributes.normal), TEXCOORD_0: file.floats("VEC2", attributes.uv),
    JOINTS_0: file.shorts("VEC4", attributes.joints), WEIGHTS_0: file.floats("VEC4", attributes.weights),
  };
  const materials = [mesh.material].flat().map((own) => file.material(options.material(own.name)));
  const primitives = triangles.flatMap((corners, material) => (corners.length > 0 ? [{ attributes: shape, indices: file.indices(corners), material }] : []));
  const animations = options.clips.map((clip) => file.animation(clip.name, movedLike(clip, options, bones, parents, rest, unit)));

  const nodes = bones.map((bone, i) => {
    const here = rest[i], up = rest[parents[i] ?? -1];
    if (!here) throw new Error("unreachable");
    const back = up?.turned.clone().invert();
    const children = parents.flatMap((p, k) => (p === i ? [k] : []));
    return {
      name: bone.name, translation: (up && back ? here.at.clone().sub(up.at).applyQuaternion(back) : here.at).toArray(), rotation: (back ? back.clone().multiply(here.turned) : here.turned).toArray(),
      ...(children.length > 0 ? { children } : {}),
    };
  });
  const one = new THREE.Vector3(1, 1, 1);
  const inverseBindMatrices = file.floats("MAT4", rest.flatMap(({ at, turned }) => new THREE.Matrix4().compose(at, turned, one).invert().toArray()));
  return file.bytes({
    asset: { version: "2.0", copyright: options.copyright }, scene: 0, scenes: [{ nodes: [...parents.flatMap((p, i) => (p < 0 ? [i] : [])), bones.length] }],
    nodes: [...nodes, { name: "Figure", mesh: 0, skin: 0 }], skins: [{ joints: bones.map((_, i) => i), inverseBindMatrices }], meshes: [{ primitives }], materials, animations,
  });
}

/** Its points where they stand at rest, in meters, each once, and the triangles of each material. */
function surfaceOf(mesh: THREE.SkinnedMesh, placeIn: ReadonlyMap<THREE.Object3D, number>, unit: number) {
  const { geometry, skeleton, bindMatrix } = mesh;
  const read = (name: string) => {
    const found = geometry.getAttribute(name);
    if (!found) throw new Error(`The figure's surface has no ${name}.`);
    return found;
  };
  const places = read("position"), normals = read("normal"), uvs = read("uv"), follows = read("skinIndex"), shares = read("skinWeight");
  const own = skeleton.bones.map((bone) => placeIn.get(bone) ?? 0);
  const moved = skeleton.bones.map((bone, i) => new THREE.Matrix4().multiplyMatrices(bone.matrixWorld, skeleton.boneInverses[i] ?? new THREE.Matrix4()).multiply(bindMatrix));
  const attributes = { position: [] as number[], normal: [] as number[], uv: [] as number[], joints: [] as number[], weights: [] as number[] };
  const seen = new Map<string, number>();
  const became = Array.from({ length: places.count }, (_, v) => {
    const from = new THREE.Vector3().fromBufferAttribute(places, v), facing = new THREE.Vector3().fromBufferAttribute(normals, v);
    const at = new THREE.Vector3(), normal = new THREE.Vector3();
    const joints: number[] = [], weights: number[] = [];
    const all = [0, 1, 2, 3].reduce((sum, k) => sum + shares.getComponent(v, k), 0);
    for (let k = 0; k < 4; k++) {
      const share = all > 0 ? shares.getComponent(v, k) / all : k === 0 ? 1 : 0;
      const bone = follows.getComponent(v, k), matrix = moved[bone];
      joints.push(share > 0 ? own[bone] ?? 0 : 0);
      weights.push(share);
      if (share === 0 || !matrix) continue;
      at.addScaledVector(from.clone().applyMatrix4(matrix), share);
      normal.addScaledVector(facing.clone().transformDirection(matrix), share);
    }
    at.multiplyScalar(unit);
    normal.normalize();
    const row = [...at.toArray(), ...normal.toArray(), uvs.getX(v), 1 - uvs.getY(v)];
    const key = [row.map((x) => Math.round(x * 1e5)), joints, weights.map((x) => Math.round(x * 1e3))].join("|");
    let place = seen.get(key);
    if (place === undefined) {
      place = seen.size;
      seen.set(key, place);
      attributes.position.push(...row.slice(0, 3));
      attributes.normal.push(...row.slice(3, 6));
      attributes.uv.push(...row.slice(6));
      attributes.joints.push(...joints);
      attributes.weights.push(...weights);
    }
    return place;
  });
  const triangles = [mesh.material].flat().map((): number[] => []);
  const count = geometry.index?.count ?? places.count;
  for (const { start, count: n, materialIndex = 0 } of geometry.groups.length > 0 ? geometry.groups : [{ start: 0, count, materialIndex: 0 }]) {
    for (let i = start; i < start + n; i++) triangles[materialIndex]?.push(became[geometry.index ? geometry.index.getX(i) : i] ?? 0);
  }
  return { attributes, triangles };
}

interface Moved {
  readonly times: readonly number[];
  /** For each bone that moves, its turn beside its parent at each time. */
  readonly turns: ReadonlyMap<number, readonly THREE.Quaternion[]>;
  readonly center: number;
  readonly path: readonly THREE.Vector3[];
}

/** Each bone faces the way the movement's bone of that name faces, and the hips go as far as these legs would take them. */
function movedLike({ name, from }: FigureClip, { still, leg }: FigureOptions, bones: readonly THREE.Bone[], parents: readonly number[], rest: readonly Standing[], unit: number): Moved {
  const [animation] = from.animations;
  if (!animation) throw new Error(`The file for ${name} has no movement in it.`);
  const theirs = byName(from), ours = new Map(bones.map((bone) => [bone.name, bone]));
  const moving = bones.flatMap((bone, i) => (theirs.has(bone.name) && !still?.test(bone.name) ? [i] : []));
  const [center] = moving;
  if (center === undefined) throw new Error(`No bone of the movement ${name} has the name of one of the figure's.`);
  const legOf = (of: ReadonlyMap<string, THREE.Object3D>) => leg.slice(1).reduce((sum, joint, i) => {
    const a = of.get(leg[i] ?? ""), b = of.get(joint);
    if (!a || !b) throw new Error(`The leg ${leg.join(", ")} isn't in both the figure and the movement ${name}.`);
    return sum + placeOf(a).distanceTo(placeOf(b));
  }, 0);
  const mixer = new THREE.AnimationMixer(from);
  mixer.clipAction(animation).play();
  mixer.setTime(0);
  from.updateMatrixWorld(true);
  const reach = legOf(ours) / legOf(theirs);
  const turns = new Map(moving.map((i) => [i, [] as THREE.Quaternion[]]));
  const path: THREE.Vector3[] = [], times: number[] = [];
  const last = Math.round(animation.duration * POSITIONS_A_SECOND);
  for (let k = 0; k <= last; k++) {
    mixer.setTime(Math.min(animation.duration - 1e-5, k / POSITIONS_A_SECOND));
    from.updateMatrixWorld(true);
    times.push(k / POSITIONS_A_SECOND);
    const facing: THREE.Quaternion[] = [];
    bones.forEach((bone, i) => {
      const parent = parents[i] ?? -1, up = facing[parent], restHere = rest[i]?.turned ?? new THREE.Quaternion(), restUp = rest[parent]?.turned;
      const turned = turns.get(i);
      const theirBone = turned && theirs.get(bone.name);
      // One the movement says nothing about rides with its parent.
      const now = theirBone ? theirBone.getWorldQuaternion(new THREE.Quaternion()) : up && restUp ? up.clone().multiply(restUp.clone().invert()).multiply(restHere) : restHere.clone();
      facing.push(now);
      if (!turned) return;
      const beside = up ? up.clone().invert().multiply(now) : now.clone();
      const before = turned.at(-1);
      // The same turn can be written two ways. Keep to one, or what is between two would go the long way round.
      if (before && before.dot(beside) < 0) beside.set(-beside.x, -beside.y, -beside.z, -beside.w);
      turned.push(beside);
    });
    const hips = theirs.get(bones[center]?.name ?? "");
    if (hips) path.push(placeOf(hips).multiplyScalar(unit * reach));
  }
  return { times, turns, center, path };
}

const FLOAT = 5126, SHORT = 5123, INT = 5125;
const WIDTH = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 } as const;

/** Collects the numbers and pictures of one file. */
class GlbFile {
  private readonly chunks: Uint8Array[] = [];
  private length = 0;
  private readonly bufferViews: object[] = [];
  private readonly accessors: object[] = [];
  private readonly images: object[] = [];

  private view(bytes: Uint8Array): number {
    this.bufferViews.push({ buffer: 0, byteOffset: this.length, byteLength: bytes.length });
    const room = Math.ceil(bytes.length / 4) * 4;
    const chunk = new Uint8Array(room);
    chunk.set(bytes);
    this.chunks.push(chunk);
    this.length += room;
    return this.bufferViews.length - 1;
  }

  private numbers(type: keyof typeof WIDTH, array: Float32Array | Uint16Array | Uint32Array, componentType: number): number {
    const width = WIDTH[type];
    const min = Array.from({ length: width }, () => Infinity), max = min.map(() => -Infinity);
    array.forEach((v, i) => { min[i % width] = Math.min(min[i % width] ?? v, v); max[i % width] = Math.max(max[i % width] ?? v, v); });
    this.accessors.push({ bufferView: this.view(new Uint8Array(array.buffer)), componentType, count: array.length / width, type, ...(type === "MAT4" ? {} : { min, max }) });
    return this.accessors.length - 1;
  }

  floats(type: keyof typeof WIDTH, from: readonly number[]): number { return this.numbers(type, Float32Array.from(from), FLOAT); }
  shorts(type: keyof typeof WIDTH, from: readonly number[]): number { return this.numbers(type, Uint16Array.from(from), SHORT); }
  indices(from: readonly number[]): number { return this.numbers("SCALAR", Uint32Array.from(from), INT); }

  private picture(bytes: Uint8Array): { readonly index: number } {
    this.images.push({ bufferView: this.view(bytes), mimeType: bytes[0] === 0x89 ? "image/png" : "image/jpeg" });
    return { index: this.images.length - 1 };
  }

  material({ name, color, normal, roughness, clear }: FigureMaterial): object {
    return {
      name, ...(clear ? { doubleSided: true, alphaMode: "BLEND" } : {}),
      pbrMetallicRoughness: { baseColorTexture: this.picture(color), metallicFactor: 0, roughnessFactor: 1, ...(roughness ? { metallicRoughnessTexture: this.picture(roughness) } : {}) },
      ...(normal ? { normalTexture: this.picture(normal) } : {}),
    };
  }

  animation(name: string, { times, turns, center, path }: Moved): object {
    const input = this.floats("SCALAR", times);
    const steps = [
      ...[...turns].map(([node, turned]) => ({ target: { node, path: "rotation" }, output: this.floats("VEC4", turned.flatMap((q) => q.toArray())) })),
      { target: { node: center, path: "translation" }, output: this.floats("VEC3", path.flatMap((p) => p.toArray())) },
    ];
    return { name, samplers: steps.map(({ output }) => ({ input, output, interpolation: "LINEAR" })), channels: steps.map(({ target }, sampler) => ({ sampler, target })) };
  }

  bytes(rest: object): Uint8Array {
    const text = JSON.stringify({ ...rest, images: this.images, textures: this.images.map((_, source) => ({ source })), accessors: this.accessors, bufferViews: this.bufferViews, buffers: [{ byteLength: this.length }] });
    const json = Buffer.from(text), padded = Buffer.concat([json, Buffer.alloc((4 - (json.length % 4)) % 4, 32)]);
    const chunk = (length: number, type: string) => { const out = Buffer.alloc(8); out.writeUInt32LE(length, 0); out.write(type, 4, "latin1"); return out; };
    const head = Buffer.alloc(12);
    head.write("glTF", 0, "latin1");
    head.writeUInt32LE(2, 4);
    head.writeUInt32LE(28 + padded.length + this.length, 8);
    return new Uint8Array(Buffer.concat([head, chunk(padded.length, "JSON"), padded, chunk(this.length, "BIN\0"), ...this.chunks]));
  }
}
