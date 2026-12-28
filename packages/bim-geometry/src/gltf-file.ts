// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { IMPORT_LIMITS, ImportBodyError } from "./import-limits";

/** The most of anything a file may list: nodes, meshes, accessors, materials. */
const GLTF_LISTED = 20_000;

export type Mat = number[];

export const IDENTITY: Mat = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

export function mul(a: Mat, b: Mat): Mat {
  const out = new Array<number>(16).fill(0);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) out[c * 4 + r] = (out[c * 4 + r] ?? 0) + (a[k * 4 + r] ?? 0) * (b[c * 4 + k] ?? 0);
  return out;
}

export function finite(n: unknown, what: string): number {
  if (typeof n !== "number" || !Number.isFinite(n)) throw new ImportBodyError(`${what} isn't a number`);
  return n;
}

const at = z.number().int().min(0);
const list = <T extends z.ZodType>(of: T) => z.array(of).max(GLTF_LISTED);
const numbers = (length: number) => z.array(z.number()).length(length);

const accessorSchema = z.object({
  bufferView: at.optional(), byteOffset: at.optional(), componentType: at, count: at, type: z.string(), normalized: z.boolean().optional(), sparse: z.unknown().optional(),
});
const bufferViewSchema = z.object({ buffer: at, byteOffset: at.optional(), byteLength: at, byteStride: at.optional() });
const primitiveSchema = z.object({
  attributes: z.object({ POSITION: at.optional(), NORMAL: at.optional(), TEXCOORD_0: at.optional(), JOINTS_0: at.optional(), JOINTS_1: at.optional(), WEIGHTS_0: at.optional(), WEIGHTS_1: at.optional() }),
  indices: at.optional(), material: at.optional(), targets: list(z.unknown()).optional(), mode: at.optional(),
});
export type GltfPrimitive = z.infer<typeof primitiveSchema>;
const nodeSchema = z.object({
  name: z.string().optional(), mesh: at.optional(), skin: at.optional(), children: list(at).optional(),
  matrix: numbers(16).optional(), translation: numbers(3).optional(), rotation: numbers(4).optional(), scale: numbers(3).optional(),
});
export type GltfNode = z.infer<typeof nodeSchema>;
const textureRefSchema = z.object({ index: at, texCoord: at.optional() });
const materialSchema = z.object({
  name: z.string().optional(),
  pbrMetallicRoughness: z.object({ baseColorFactor: numbers(4).optional(), baseColorTexture: textureRefSchema.optional(), metallicFactor: z.number().optional(), roughnessFactor: z.number().optional(), metallicRoughnessTexture: textureRefSchema.optional() }).optional(),
  normalTexture: textureRefSchema.extend({ scale: z.number().optional() }).optional(), alphaMode: z.string().optional(), alphaCutoff: z.number().optional(), doubleSided: z.boolean().optional(),
});
/** What is read of a file's own description. Anything else in it is dropped here. */
const docSchema = z.object({
  asset: z.object({ version: z.string() }),
  extensionsRequired: list(z.string()).optional(),
  buffers: list(z.object({ uri: z.string().optional(), byteLength: at })).optional(),
  bufferViews: list(bufferViewSchema).optional(),
  accessors: list(accessorSchema).optional(),
  meshes: list(z.object({ primitives: list(primitiveSchema) })).optional(),
  nodes: list(nodeSchema).optional(),
  skins: list(z.object({ joints: list(at), inverseBindMatrices: at.optional() })).optional(),
  materials: list(materialSchema).optional(),
  textures: list(z.object({ source: at.optional() })).optional(),
  images: list(z.object({ uri: z.string().optional(), bufferView: at.optional() })).optional(),
  animations: list(z.object({
    name: z.string().optional(),
    channels: list(z.object({ sampler: at, target: z.object({ node: at.optional(), path: z.string() }) })),
    samplers: list(z.object({ input: at, output: at, interpolation: z.string().optional() })),
  })).optional(),
  cameras: list(z.unknown()).optional(),
  scenes: list(z.object({ nodes: list(at).optional() })).optional(),
  scene: at.optional(),
});
export type GltfDoc = z.infer<typeof docSchema>;

export function decodeDataUri(uri: string): Uint8Array {
  const m = /^data:[^;,]*;base64,([\s\S]*)$/.exec(uri);
  if (!m) throw new ImportBodyError("The glTF names a separate buffer file; export it as .glb or with embedded buffers");
  const b64 = m[1] ?? "";
  if ((b64.length * 3) / 4 > IMPORT_LIMITS.bytes) throw new ImportBodyError(`The file's data is more than ${IMPORT_LIMITS.bytes / 1048576} MB`);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function nodeMatrix(node: GltfNode): Mat {
  if (node.matrix) return node.matrix;
  const [tx, ty, tz] = node.translation ?? [0, 0, 0];
  const [qx, qy, qz, qw] = node.rotation ?? [0, 0, 0, 1];
  const [sx, sy, sz] = node.scale ?? [1, 1, 1];
  const [x, y, z, w] = [qx ?? 0, qy ?? 0, qz ?? 0, qw ?? 1];
  const r = [1 - 2 * (y * y + z * z), 2 * (x * y + z * w), 2 * (x * z - y * w), 2 * (x * y - z * w), 1 - 2 * (x * x + z * z), 2 * (y * z + x * w), 2 * (x * z + y * w), 2 * (y * z - x * w), 1 - 2 * (x * x + y * y)];
  const s = [sx ?? 1, sy ?? 1, sz ?? 1];
  return [
    (r[0] ?? 0) * (s[0] ?? 1), (r[1] ?? 0) * (s[0] ?? 1), (r[2] ?? 0) * (s[0] ?? 1), 0,
    (r[3] ?? 0) * (s[1] ?? 1), (r[4] ?? 0) * (s[1] ?? 1), (r[5] ?? 0) * (s[1] ?? 1), 0,
    (r[6] ?? 0) * (s[2] ?? 1), (r[7] ?? 0) * (s[2] ?? 1), (r[8] ?? 0) * (s[2] ?? 1), 0,
    tx ?? 0, ty ?? 0, tz ?? 0, 1,
  ];
}

const COMPONENT_BYTES: Readonly<Record<number, number>> = { 5121: 1, 5123: 2, 5125: 4, 5126: 4 };
/** What a whole number that stands for 0 to 1 is divided by. */
const FULL: Readonly<Record<number, number>> = { 5121: 255, 5123: 65535 };
const NUMBERS_IN = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 } as const;

/** How much a matrix grows a volume; below nothing where it mirrors. */
export const det3 = (m: Mat): number => (m[0] ?? 0) * ((m[5] ?? 0) * (m[10] ?? 0) - (m[9] ?? 0) * (m[6] ?? 0)) - (m[4] ?? 0) * ((m[1] ?? 0) * (m[10] ?? 0) - (m[9] ?? 0) * (m[2] ?? 0)) + (m[8] ?? 0) * ((m[1] ?? 0) * (m[6] ?? 0) - (m[5] ?? 0) * (m[2] ?? 0));

export interface GltfFile {
  readonly doc: GltfDoc;
  /** The numbers of an accessor, one after another. `what` names them where they can't be read. */
  read(index: number, want: keyof typeof NUMBERS_IN, what: string): number[];
  /** The bytes of a buffer view, not copied. */
  bytes(view: number, what: string): Uint8Array;
}

/** Open a glTF 2.0 file: JSON with embedded (data:) buffers, or binary GLB. Nothing in it can reach outside it. */
export function openGltf(file: Uint8Array): GltfFile {
  if (file.byteLength > IMPORT_LIMITS.bytes) throw new ImportBodyError(`The file is ${Math.round(file.byteLength / 1048576)} MB; at most ${IMPORT_LIMITS.bytes / 1048576} MB`);
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
  let docText: string;
  let glbBin: Uint8Array | null = null;
  if (file.byteLength >= 12 && view.getUint32(0, true) === 0x46546c67) {
    if (view.getUint32(4, true) !== 2) throw new ImportBodyError("The .glb isn't glTF version 2");
    let off = 12;
    docText = "";
    while (off + 8 <= file.byteLength) {
      const len = view.getUint32(off, true);
      const type = view.getUint32(off + 4, true);
      if (off + 8 + len > file.byteLength) throw new ImportBodyError("The .glb is cut short");
      const chunk = file.subarray(off + 8, off + 8 + len);
      if (type === 0x4e4f534a) docText = new TextDecoder().decode(chunk);
      else if (type === 0x004e4942) glbBin = chunk;
      off += 8 + len;
    }
  } else docText = new TextDecoder().decode(file);
  let parsed: unknown;
  try {
    parsed = JSON.parse(docText);
  } catch (err) {
    throw new ImportBodyError(`The file isn't glTF: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (typeof parsed !== "object" || parsed === null || !("asset" in parsed)) throw new ImportBodyError("The file isn't glTF (no asset block)");
  const checked = docSchema.safeParse(parsed);
  if (!checked.success) {
    const [issue] = checked.error.issues;
    throw new ImportBodyError(`The glTF can't be read: ${issue?.path.join(".") || "the file"}: ${issue?.message ?? "it isn't as glTF 2.0 describes"}`);
  }
  const doc = checked.data;
  if (!doc.asset.version.startsWith("2")) throw new ImportBodyError("Only glTF version 2 is read");
  if (doc.extensionsRequired && doc.extensionsRequired.length > 0) throw new ImportBodyError(`The file needs ${doc.extensionsRequired.join(", ")} to read; export it without compression`);
  const buffers = (doc.buffers ?? []).map((b, i) => {
    if (b.uri === undefined) {
      if (i !== 0 || !glbBin) throw new ImportBodyError("A glTF buffer has no data");
      return glbBin;
    }
    return decodeDataUri(b.uri);
  });
  const read: GltfFile["read"] = (index, want, what) => {
    const acc = doc.accessors?.[index];
    if (!acc) throw new ImportBodyError(`The file names accessor ${index}, which isn't there`);
    if (acc.sparse) throw new ImportBodyError("Sparse glTF data isn't read; export without it");
    if (acc.type !== want) throw new ImportBodyError(`A glTF accessor is ${acc.type}, expected ${want}`);
    const size = COMPONENT_BYTES[acc.componentType];
    if (!size) throw new ImportBodyError(`A glTF accessor's number type ${acc.componentType} isn't read`);
    if ((want === "VEC3" || want === "MAT4") && acc.componentType !== 5126) throw new ImportBodyError(`glTF ${what} must be 32-bit floats`);
    const per = NUMBERS_IN[want];
    const full = acc.normalized ? (FULL[acc.componentType] ?? 1) : 1;
    if (acc.count * per > IMPORT_LIMITS.vertices * Math.max(3, per)) throw new ImportBodyError("A glTF accessor is larger than a part body may be");
    if (acc.bufferView === undefined) return new Array<number>(acc.count * per).fill(0);
    const bv = doc.bufferViews?.[acc.bufferView];
    const buf = bv ? buffers[bv.buffer] : undefined;
    if (!bv || !buf) throw new ImportBodyError("A glTF accessor points at data that isn't there");
    const stride = bv.byteStride ?? size * per;
    const base = (bv.byteOffset ?? 0) + (acc.byteOffset ?? 0);
    const last = base + stride * Math.max(0, acc.count - 1) + size * per;
    if (!(stride > 0) || !(base >= 0) || (acc.count > 0 && (last > (bv.byteOffset ?? 0) + bv.byteLength || last > buf.byteLength))) throw new ImportBodyError("A glTF accessor runs past the end of its data");
    const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    const out = new Array<number>(acc.count * per);
    for (let i = 0; i < acc.count; i++) {
      for (let c = 0; c < per; c++) {
        const at = base + i * stride + c * size;
        const v = acc.componentType === 5126 ? dv.getFloat32(at, true) : acc.componentType === 5125 ? dv.getUint32(at, true) : acc.componentType === 5123 ? dv.getUint16(at, true) : dv.getUint8(at);
        out[i * per + c] = finite(v, "A glTF value") / full;
      }
    }
    return out;
  };
  const bytes: GltfFile["bytes"] = (index, what) => {
    const bv = doc.bufferViews?.[index];
    const buf = bv ? buffers[bv.buffer] : undefined;
    const from = bv?.byteOffset ?? 0;
    if (!bv || !buf || !(from >= 0) || !(bv.byteLength > 0) || from + bv.byteLength > buf.byteLength) throw new ImportBodyError(`The glTF's ${what} points at data that isn't there`);
    return buf.subarray(from, from + bv.byteLength);
  };
  return { doc, read, bytes };
}

export interface PlacedNode {
  readonly index: number;
  readonly node: GltfNode;
  /** The node it hangs from, -1 at the top. */
  readonly parent: number;
  /** Where it stands in the file's own frame. */
  readonly at: Mat;
}

/** Every node of the file's own scene, each after the one it hangs from. */
export function placedNodes(doc: GltfDoc): PlacedNode[] {
  const out: PlacedNode[] = [];
  const seen = new Set<number>();
  const visit = (index: number, parent: number, from: Mat, depth: number) => {
    if (depth > 64) throw new ImportBodyError("The glTF's nodes nest more than 64 deep");
    const node = doc.nodes?.[index];
    if (!node) throw new ImportBodyError(`The file names node ${index}, which isn't there`);
    // A tree, by the glTF rules. A few nodes that share children would otherwise be walked without end.
    if (seen.has(index)) throw new ImportBodyError(`The glTF's node ${index} hangs from more than one other`);
    seen.add(index);
    const at = mul(from, nodeMatrix(node));
    out.push({ index, node, parent, at });
    for (const child of node.children ?? []) visit(child, index, at, depth + 1);
  };
  const scene = doc.scenes?.[doc.scene ?? 0];
  const hung = new Set((doc.nodes ?? []).flatMap((n) => n.children ?? []));
  for (const top of scene?.nodes ?? (doc.nodes ?? []).flatMap((_, i) => (hung.has(i) ? [] : [i]))) visit(top, -1, IDENTITY, 0);
  return out;
}
