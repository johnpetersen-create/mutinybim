import { projectPiece } from "./showcase-fitout";
import {
  BUILTIN_LIBRARY_VERSION,
  type ParamDef,
  type PartTypeDefinition,
  type PartVisualAsset,
  type SymbolPrimitive,
} from "@permitzip/bim-kernel";

/**
 * Sculpted, multi-material procedural glTF 2.0 binary (`.glb`) visual assets
 * and hero furniture `PartTypeDefinition` entries for MutinyBIM's flagship
 * Showcase building.
 *
 * Coordinate contract:
 * - Procedural geometry is authored in kernel millimetres (right-handed Z-up:
 *   +X east/right, +Y north/front-facing, +Z up from floor `z = 0`), matching
 *   every part's parametric `geometry` primitives millimetre-for-millimetre.
 * - The pure-TypeScript GLB serializer transforms positions and normals into
 *   glTF 2.0 metres (right-handed Y-up) via `(x_mm, y_mm, z_mm) -> (x_m, z_m, -y_m)`,
 *   a proper rotation (`det = +1`) that preserves CCW outward triangle winding.
 * - Zero `three` or DOM dependencies: works identically in Node, workers, and browsers.
 */

// =============================================================================
// 1. Pure-TS glTF 2.0 Binary (.glb) Serializer & Base64 Data-URI Encoder
// =============================================================================

const GLB_MAGIC = 0x46546c67; // "glTF"
const GLB_VERSION = 2;
const GLB_CHUNK_JSON = 0x4e4f534a; // "JSON"
const GLB_CHUNK_BIN = 0x004e4942; // "BIN\0"

const GLTF_COMPONENT_UNSIGNED_SHORT = 5123;
const GLTF_COMPONENT_UNSIGNED_INT = 5125;
const GLTF_COMPONENT_FLOAT = 5126;
const GLTF_TARGET_ARRAY_BUFFER = 34962;
const GLTF_TARGET_ELEMENT_ARRAY_BUFFER = 34963;

const MM_TO_M = 0.001;
const DATA_GLB_PREFIX = "data:model/gltf-binary;base64,";
const BASE64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

export type Vec3 = readonly [number, number, number];
export type Vec2 = readonly [number, number];

export interface GlbPbrMaterial {
  readonly name: string;
  /** Linear RGBA `[r, g, b, a]` in `[0, 1]` per glTF 2.0 specification. */
  readonly baseColorFactor: readonly [number, number, number, number];
  readonly metallicFactor: number;
  readonly roughnessFactor: number;
  /** Optional linear RGB emissive factor `[r, g, b]` in `[0, 1]`. */
  readonly emissiveFactor?: readonly [number, number, number];
  readonly doubleSided?: boolean;
  readonly alphaMode?: "OPAQUE" | "BLEND";
  /** The material it wears in a Realistic view, by id. */
  readonly finish?: string;
}

export interface GlbMeshBucket {
  readonly material: GlbPbrMaterial;
  /** Interleaved kernel-space mm `(x, y, z)` vertex positions. */
  readonly positions: number[];
  /** Interleaved kernel-space unit `(nx, ny, nz)` vertex normals. */
  readonly normals: number[];
  /** Triangle vertex indices (CCW outward). */
  readonly indices: number[];
}

function clamp01(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
}

function srgbChannelToLinear(channel: number): number {
  const c = clamp01(channel);
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

/** Convert an sRGB `#rrggbb` hex string into glTF 2.0 linear RGBA `[r, g, b, a]`. */
export function hexToLinearRgba(hex: string, alpha = 1): readonly [number, number, number, number] {
  const clean = hex.startsWith("#") ? hex.slice(1) : hex;
  const parsed = Number.parseInt(clean, 16);
  const r = ((parsed >> 16) & 0xff) / 255;
  const g = ((parsed >> 8) & 0xff) / 255;
  const b = (parsed & 0xff) / 255;
  return [
    Number(srgbChannelToLinear(r).toFixed(4)),
    Number(srgbChannelToLinear(g).toFixed(4)),
    Number(srgbChannelToLinear(b).toFixed(4)),
    clamp01(alpha),
  ];
}

function pad4(n: number): number {
  return (n + 3) & ~3;
}

/** Pure-TS RFC 4648 base64 encoder with zero DOM or Node `Buffer` dependency. */
export function encodeBase64(bytes: Uint8Array): string {
  const len = bytes.byteLength;
  const chunks: string[] = [];
  for (let i = 0; i < len; i += 3) {
    const b0 = bytes[i] ?? 0;
    const has1 = i + 1 < len;
    const has2 = i + 2 < len;
    const b1 = has1 ? (bytes[i + 1] ?? 0) : 0;
    const b2 = has2 ? (bytes[i + 2] ?? 0) : 0;
    const triple = (b0 << 16) | (b1 << 8) | b2;
    chunks.push(
      BASE64_ALPHABET.charAt((triple >> 18) & 0x3f),
      BASE64_ALPHABET.charAt((triple >> 12) & 0x3f),
      has1 ? BASE64_ALPHABET.charAt((triple >> 6) & 0x3f) : "=",
      has2 ? BASE64_ALPHABET.charAt(triple & 0x3f) : "=",
    );
  }
  return chunks.join("");
}

/** Wrap raw `.glb` bytes in a `SAFE_VISUAL_ASSET_URI_RE`-compliant data URI. */
export function glbBytesToDataUri(bytes: Uint8Array): string {
  return `${DATA_GLB_PREFIX}${encodeBase64(bytes)}`;
}

interface GltfBufferViewJson {
  readonly buffer: number;
  readonly byteOffset: number;
  readonly byteLength: number;
  readonly target: number;
}

interface GltfAccessorJson {
  readonly bufferView: number;
  readonly componentType: number;
  readonly count: number;
  readonly type: "SCALAR" | "VEC3";
  readonly min?: readonly number[];
  readonly max?: readonly number[];
}

interface GltfPrimitiveJson {
  readonly attributes: { readonly POSITION: number; readonly NORMAL: number };
  readonly indices: number;
  readonly material: number;
  readonly mode: number;
}

interface GltfMaterialJson {
  readonly name: string;
  readonly pbrMetallicRoughness: {
    readonly baseColorFactor: readonly [number, number, number, number];
    readonly metallicFactor: number;
    readonly roughnessFactor: number;
  };
  readonly emissiveFactor?: readonly [number, number, number];
  readonly doubleSided?: boolean;
  readonly alphaMode?: "OPAQUE" | "BLEND";
  readonly extras?: { readonly finish: string };
}

/**
 * Serialize multi-material kernel-space mesh buckets into a spec-compliant
 * glTF 2.0 binary (`.glb`) buffer with aligned JSON & BIN chunks, finite
 * Y-up metre POSITION + NORMAL attributes, and named PBR materials.
 */
export function buildMultiMaterialGlb(assetName: string, buckets: readonly GlbMeshBucket[]): Uint8Array {
  const binParts: Uint8Array[] = [];
  let binOffset = 0;

  const appendBin = (bytes: Uint8Array): { byteOffset: number; byteLength: number } => {
    const byteOffset = binOffset;
    const byteLength = bytes.byteLength;
    binParts.push(bytes);
    const padded = pad4(byteLength);
    if (padded > byteLength) {
      binParts.push(new Uint8Array(padded - byteLength));
    }
    binOffset += padded;
    return { byteOffset, byteLength };
  };

  const bufferViews: GltfBufferViewJson[] = [];
  const accessors: GltfAccessorJson[] = [];
  const primitives: GltfPrimitiveJson[] = [];
  const materials: GltfMaterialJson[] = [];

  for (const bucket of buckets) {
    const vCount = Math.floor(bucket.positions.length / 3);
    const iCount = bucket.indices.length;
    if (vCount < 3 || iCount < 3) continue;

    // 1. Positions: kernel mm Z-up -> glTF metres Y-up (x_m, z_m, -y_m)
    const posBuf = new ArrayBuffer(vCount * 12);
    const posView = new DataView(posBuf);
    let minX = Infinity;
    let minY = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let maxZ = -Infinity;

    for (let i = 0; i < vCount; i++) {
      const kx = bucket.positions[i * 3] ?? 0;
      const ky = bucket.positions[i * 3 + 1] ?? 0;
      const kz = bucket.positions[i * 3 + 2] ?? 0;
      const gx = Number.isFinite(kx) ? kx * MM_TO_M : 0;
      const gy = Number.isFinite(kz) ? kz * MM_TO_M : 0;
      const gz = Number.isFinite(ky) ? -ky * MM_TO_M : 0;
      posView.setFloat32(i * 12, gx, true);
      posView.setFloat32(i * 12 + 4, gy, true);
      posView.setFloat32(i * 12 + 8, gz, true);
      if (gx < minX) minX = gx;
      if (gy < minY) minY = gy;
      if (gz < minZ) minZ = gz;
      if (gx > maxX) maxX = gx;
      if (gy > maxY) maxY = gy;
      if (gz > maxZ) maxZ = gz;
    }

    const posSpan = appendBin(new Uint8Array(posBuf));
    const posBv = bufferViews.length;
    bufferViews.push({
      buffer: 0,
      byteOffset: posSpan.byteOffset,
      byteLength: posSpan.byteLength,
      target: GLTF_TARGET_ARRAY_BUFFER,
    });
    const posAcc = accessors.length;
    accessors.push({
      bufferView: posBv,
      componentType: GLTF_COMPONENT_FLOAT,
      count: vCount,
      type: "VEC3",
      min: [minX, minY, minZ],
      max: [maxX, maxY, maxZ],
    });

    // 2. Normals: kernel Z-up -> glTF Y-up (nx, nz, -ny), re-normalized
    const nrmBuf = new ArrayBuffer(vCount * 12);
    const nrmView = new DataView(nrmBuf);
    for (let i = 0; i < vCount; i++) {
      const knx = bucket.normals[i * 3] ?? 0;
      const kny = bucket.normals[i * 3 + 1] ?? 0;
      const knz = bucket.normals[i * 3 + 2] ?? 1;
      const gnx = Number.isFinite(knx) ? knx : 0;
      const gny = Number.isFinite(knz) ? knz : 1;
      const gnz = Number.isFinite(kny) ? -kny : 0;
      const invLen = Math.hypot(gnx, gny, gnz) > 1e-8 ? 1 / Math.hypot(gnx, gny, gnz) : 1;
      nrmView.setFloat32(i * 12, gnx * invLen, true);
      nrmView.setFloat32(i * 12 + 4, gny * invLen, true);
      nrmView.setFloat32(i * 12 + 8, gnz * invLen, true);
    }

    const nrmSpan = appendBin(new Uint8Array(nrmBuf));
    const nrmBv = bufferViews.length;
    bufferViews.push({
      buffer: 0,
      byteOffset: nrmSpan.byteOffset,
      byteLength: nrmSpan.byteLength,
      target: GLTF_TARGET_ARRAY_BUFFER,
    });
    const nrmAcc = accessors.length;
    accessors.push({
      bufferView: nrmBv,
      componentType: GLTF_COMPONENT_FLOAT,
      count: vCount,
      type: "VEC3",
    });

    // 3. Indices: UNSIGNED_SHORT when <= 65534 vertices (halves index bytes)
    const useUint16 = vCount <= 65534;
    const idxBuf = new ArrayBuffer(iCount * (useUint16 ? 2 : 4));
    const idxView = new DataView(idxBuf);
    let minIdx = Infinity;
    let maxIdx = 0;
    if (useUint16) {
      for (let i = 0; i < iCount; i++) {
        const idx = bucket.indices[i] ?? 0;
        idxView.setUint16(i * 2, idx, true);
        if (idx < minIdx) minIdx = idx;
        if (idx > maxIdx) maxIdx = idx;
      }
    } else {
      for (let i = 0; i < iCount; i++) {
        const idx = bucket.indices[i] ?? 0;
        idxView.setUint32(i * 4, idx, true);
        if (idx < minIdx) minIdx = idx;
        if (idx > maxIdx) maxIdx = idx;
      }
    }

    const idxSpan = appendBin(new Uint8Array(idxBuf));
    const idxBv = bufferViews.length;
    bufferViews.push({
      buffer: 0,
      byteOffset: idxSpan.byteOffset,
      byteLength: idxSpan.byteLength,
      target: GLTF_TARGET_ELEMENT_ARRAY_BUFFER,
    });
    const idxAcc = accessors.length;
    accessors.push({
      bufferView: idxBv,
      componentType: useUint16 ? GLTF_COMPONENT_UNSIGNED_SHORT : GLTF_COMPONENT_UNSIGNED_INT,
      count: iCount,
      type: "SCALAR",
      min: [minIdx === Infinity ? 0 : minIdx],
      max: [maxIdx],
    });

    const mat = bucket.material;
    const matIdx = materials.length;
    materials.push({
      name: mat.name,
      ...(mat.finish ? { extras: { finish: mat.finish } } : {}),
      pbrMetallicRoughness: {
        baseColorFactor: [
          clamp01(mat.baseColorFactor[0]),
          clamp01(mat.baseColorFactor[1]),
          clamp01(mat.baseColorFactor[2]),
          clamp01(mat.baseColorFactor[3]),
        ],
        metallicFactor: clamp01(mat.metallicFactor),
        roughnessFactor: clamp01(mat.roughnessFactor),
      },
      ...(mat.emissiveFactor
        ? {
            emissiveFactor: [
              clamp01(mat.emissiveFactor[0]),
              clamp01(mat.emissiveFactor[1]),
              clamp01(mat.emissiveFactor[2]),
            ] as const,
          }
        : {}),
      ...(mat.doubleSided ? { doubleSided: true } : {}),
      ...(mat.alphaMode === "BLEND" ? { alphaMode: "BLEND" as const } : {}),
    });

    primitives.push({
      attributes: { POSITION: posAcc, NORMAL: nrmAcc },
      indices: idxAcc,
      material: matIdx,
      mode: 4, // TRIANGLES
    });
  }

  const gltf: Record<string, unknown> = {
    asset: {
      version: "2.0",
      generator: "MutinyBIM Showcase Procedural Assets",
    },
    scene: 0,
    scenes: [{ name: assetName, nodes: [0] }],
    nodes: [{ name: assetName, mesh: 0 }],
    meshes: [{ name: assetName, primitives }],
    materials,
    accessors,
    bufferViews,
    buffers: [{ byteLength: binOffset }],
  };

  const jsonBytes = new TextEncoder().encode(JSON.stringify(gltf));
  const jsonPadded = pad4(jsonBytes.byteLength);
  const totalLength = 12 + 8 + jsonPadded + 8 + binOffset;

  const out = new Uint8Array(totalLength);
  const header = new DataView(out.buffer);

  // 12-byte GLB header
  header.setUint32(0, GLB_MAGIC, true);
  header.setUint32(4, GLB_VERSION, true);
  header.setUint32(8, totalLength, true);

  // Chunk 0: JSON (space-padded to 4-byte boundary)
  header.setUint32(12, jsonPadded, true);
  header.setUint32(16, GLB_CHUNK_JSON, true);
  out.set(jsonBytes, 20);
  for (let i = jsonBytes.byteLength; i < jsonPadded; i++) {
    out[20 + i] = 0x20;
  }

  // Chunk 1: BIN (zero-padded to 4-byte boundary)
  const binStart = 20 + jsonPadded;
  header.setUint32(binStart, binOffset, true);
  header.setUint32(binStart + 4, GLB_CHUNK_BIN, true);
  let cursor = binStart + 8;
  for (const part of binParts) {
    out.set(part, cursor);
    cursor += part.byteLength;
  }

  return out;
}

// =============================================================================
// 2. Pure-TS Procedural Sculpting Primitives (Kernel mm, Z-up)
// =============================================================================

function normalize3(x: number, y: number, z: number): Vec3 {
  const len = Math.hypot(x, y, z);
  if (len < 1e-8) return [0, 0, 1];
  return [x / len, y / len, z / len];
}

function cross3(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

type Triangle<T> = readonly [T, T, T];

/** Two triangles for each step between a lower and an upper row of matching vertices. A ring also joins its last vertex to its first. */
function trianglesBetween<T extends number | object>(lower: readonly T[], upper: readonly T[], ring: boolean): Triangle<T>[] {
  const triangles: Triangle<T>[] = [];
  const steps = ring ? lower.length : lower.length - 1;
  for (let i = 0; i < steps; i++) {
    const next = (i + 1) % lower.length;
    const v00 = lower[i], v10 = lower[next], v11 = upper[next], v01 = upper[i];
    if (v00 === undefined || v10 === undefined || v11 === undefined || v01 === undefined) throw new Error("Two rows of a mesh need the same number of vertices.");
    triangles.push([v00, v10, v11], [v00, v11, v01]);
  }
  return triangles;
}

/** A flat cap: one triangle from `centre` to each step round `ring`, turning the way the ring does, or against it. */
function capTriangles(centre: number, ring: readonly number[], turn: "with_ring" | "against_ring"): Triangle<number>[] {
  return ring.flatMap((from, i) => {
    const to = ring[(i + 1) % ring.length];
    if (to === undefined) return [];
    return [turn === "with_ring" ? [centre, from, to] : [centre, to, from]];
  });
}

/** One welded corner of a cushion, before it is tilted and placed. */
interface CushionVertex {
  readonly index: number;
  readonly at: Vec3;
  readonly normal: Vec3;
  /** Sum of the area-weighted normals of the triangles round it. */
  readonly faceSum: [number, number, number];
}

export interface LatheOptions {
  readonly radialSegments?: number;
  readonly fluteCount?: number;
  readonly fluteDepthMm?: number;
  readonly scaleX?: number;
  readonly scaleY?: number;
  readonly capBottom?: boolean;
  readonly capTop?: boolean;
}

export interface CushionOptions {
  readonly roundness?: number;
  readonly crownMm?: number;
  readonly bevelSteps?: 1 | 2;
  /** Local rotation around X axis in degrees (positive pitches top toward -Y). */
  readonly tiltDegX?: number;
}

/**
 * Multi-material procedural mesh builder operating in kernel millimetres (Z-up).
 * Accumulates geometry by material bucket so each material emits one tight glTF primitive.
 */
export class ProceduralMeshBuilder {
  private readonly buckets = new Map<string, GlbMeshBucket>();

  private bucketFor(material: GlbPbrMaterial): GlbMeshBucket {
    let bucket = this.buckets.get(material.name);
    if (!bucket) {
      bucket = { material, positions: [], normals: [], indices: [] };
      this.buckets.set(material.name, bucket);
    }
    return bucket;
  }

  private pushVertex(bucket: GlbMeshBucket, x: number, y: number, z: number, nx: number, ny: number, nz: number): number {
    const idx = bucket.positions.length / 3;
    bucket.positions.push(x, y, z);
    bucket.normals.push(nx, ny, nz);
    return idx;
  }

  private pushTriangles(bucket: GlbMeshBucket, triangles: readonly Triangle<number>[]): void {
    for (const [a, b, c] of triangles) bucket.indices.push(a, b, c);
  }

  /** Crisp 24-vertex flat-shaded box (compact for rails, trims, grommets, plinths). */
  addBox(material: GlbPbrMaterial, cx: number, cy: number, cz: number, sx: number, sy: number, sz: number): this {
    const b = this.bucketFor(material);
    const hx = sx / 2;
    const hy = sy / 2;
    const hz = sz / 2;
    const faces: ReadonlyArray<{ readonly n: Vec3; readonly corners: readonly [Vec3, Vec3, Vec3, Vec3] }> = [
      // +Z top
      { n: [0, 0, 1], corners: [[-hx, -hy, hz], [hx, -hy, hz], [hx, hy, hz], [-hx, hy, hz]] },
      // -Z bottom
      { n: [0, 0, -1], corners: [[-hx, hy, -hz], [hx, hy, -hz], [hx, -hy, -hz], [-hx, -hy, -hz]] },
      // +Y north
      { n: [0, 1, 0], corners: [[hx, hy, -hz], [-hx, hy, -hz], [-hx, hy, hz], [hx, hy, hz]] },
      // -Y south
      { n: [0, -1, 0], corners: [[-hx, -hy, -hz], [hx, -hy, -hz], [hx, -hy, hz], [-hx, -hy, hz]] },
      // +X east
      { n: [1, 0, 0], corners: [[hx, -hy, -hz], [hx, hy, -hz], [hx, hy, hz], [hx, -hy, hz]] },
      // -X west
      { n: [-1, 0, 0], corners: [[-hx, hy, -hz], [-hx, -hy, -hz], [-hx, -hy, hz], [-hx, hy, hz]] },
    ];
    for (const face of faces) {
      const [nx, ny, nz] = face.n;
      const base = b.positions.length / 3;
      for (const [dx, dy, dz] of face.corners) {
        this.pushVertex(b, cx + dx, cy + dy, cz + dz, nx, ny, nz);
      }
      b.indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
    }
    return this;
  }

  /**
   * Sculpted chamfered/beveled box with watertight welded corners and smooth
   * analytical bevel normals. `bevelSteps = 1` produces crisp architectural
   * chamfers (56 vertices); `bevelSteps = 2` produces softly rounded edges (152 vertices).
   */
  addChamferedBox(
    material: GlbPbrMaterial,
    cx: number,
    cy: number,
    cz: number,
    sx: number,
    sy: number,
    sz: number,
    bevelMm: number,
    bevelSteps: 1 | 2 = 1,
  ): this {
    return this.addRoundedCushion(material, cx, cy, cz, sx, sy, sz, {
      roundness: bevelMm,
      crownMm: 0,
      bevelSteps,
      tiltDegX: 0,
    });
  }

  /**
   * Sculpted rounded cushion / pillow mesh with optional top/front crown puff
   * and backrest pitch rotation (`tiltDegX`). Welds shared seam vertices and
   * computes smooth continuous normals with zero cracks.
   */
  addRoundedCushion(
    material: GlbPbrMaterial,
    cx: number,
    cy: number,
    cz: number,
    sx: number,
    sy: number,
    sz: number,
    options: CushionOptions = {},
  ): this {
    const hx = sx / 2;
    const hy = sy / 2;
    const hz = sz / 2;
    const bevel = clamp(options.roundness ?? Math.min(hx, hy, hz) * 0.3, 0, Math.min(hx, hy, hz) * 0.48);
    if (bevel < 0.5) {
      return this.addBox(material, cx, cy, cz, sx, sy, sz);
    }

    const crown = options.crownMm ?? 0;
    const steps = options.bevelSteps ?? 1;
    const tiltRad = ((options.tiltDegX ?? 0) * Math.PI) / 180;
    const cosT = Math.cos(tiltRad);
    const sinT = Math.sin(tiltRad);

    const ix = hx - bevel;
    const iy = hy - bevel;
    const iz = hz - bevel;

    const axisStops = (half: number, inner: number): number[] => {
      if (steps === 1) return [-half, -inner, inner, half];
      const mid = inner + (half - inner) * 0.55;
      return [-half, -mid, -inner, inner, mid, half];
    };

    const xs = axisStops(hx, ix);
    const ys = axisStops(hy, iy);
    const zs = axisStops(hz, iz);

    // 6 faces oriented so uAxis x vAxis points outward
    const faceSpecs: ReadonlyArray<{
      readonly uVals: readonly number[];
      readonly vVals: readonly number[];
      readonly evalPt: (u: number, v: number) => Vec3;
    }> = [
      { uVals: xs, vVals: ys, evalPt: (u, v) => [u, v, hz] }, // +Z
      { uVals: xs, vVals: [...ys].reverse(), evalPt: (u, v) => [u, v, -hz] }, // -Z
      { uVals: [...xs].reverse(), vVals: zs, evalPt: (u, v) => [u, hy, v] }, // +Y
      { uVals: xs, vVals: zs, evalPt: (u, v) => [u, -hy, v] }, // -Y
      { uVals: ys, vVals: zs, evalPt: (u, v) => [hx, u, v] }, // +X
      { uVals: [...ys].reverse(), vVals: zs, evalPt: (u, v) => [-hx, u, v] }, // -X
    ];

    const vertices: CushionVertex[] = [];
    const triangles: Triangle<CushionVertex>[] = [];
    const weldMap = new Map<string, CushionVertex>();

    const getOrAddVertex = (px: number, py: number, pz: number): CushionVertex => {
      const clx = clamp(px, -ix, ix);
      const cly = clamp(py, -iy, iy);
      const clz = clamp(pz, -iz, iz);
      const [nx, ny, nz] = normalize3(px - clx, py - cly, pz - clz);
      let rx = clx + nx * bevel;
      let ry = cly + ny * bevel;
      let rz = clz + nz * bevel;

      if (crown > 0) {
        const uNorm = clamp(rx / hx, -1, 1);
        const vNorm = clamp(ry / hy, -1, 1);
        const wNorm = clamp(rz / hz, -1, 1);
        const domeXY = (1 - uNorm * uNorm) * (1 - vNorm * vNorm);
        const domeXZ = (1 - uNorm * uNorm) * (1 - wNorm * wNorm);
        if (wNorm > 0) rz += crown * domeXY * wNorm;
        else rz -= crown * 0.25 * domeXY * -wNorm;
        if (vNorm > 0) ry += crown * 0.45 * domeXZ * vNorm;
      }

      const key = `${Math.round(rx * 20)}:${Math.round(ry * 20)}:${Math.round(rz * 20)}`;
      const existing = weldMap.get(key);
      if (existing !== undefined) return existing;

      const vertex: CushionVertex = { index: vertices.length, at: [rx, ry, rz], normal: [nx, ny, nz], faceSum: [0, 0, 0] };
      weldMap.set(key, vertex);
      vertices.push(vertex);
      return vertex;
    };

    for (const spec of faceSpecs) {
      let below: CushionVertex[] | undefined;
      for (const v of spec.vVals) {
        const row = spec.uVals.map((u) => getOrAddVertex(...spec.evalPt(u, v)));
        if (below) triangles.push(...trianglesBetween(below, row, false));
        below = row;
      }
    }

    // Recompute smooth area-weighted normals when crown deformation is active
    if (crown > 0) {
      for (const triangle of triangles) {
        const [p0, p1, p2] = triangle;
        const [ax, ay, az] = p0.at;
        const bx = p1.at[0] - ax;
        const by = p1.at[1] - ay;
        const bz = p1.at[2] - az;
        const ex = p2.at[0] - ax;
        const ey = p2.at[1] - ay;
        const ez = p2.at[2] - az;
        const fnx = by * ez - bz * ey;
        const fny = bz * ex - bx * ez;
        const fnz = bx * ey - by * ex;
        for (const { faceSum } of triangle) {
          faceSum[0] += fnx;
          faceSum[1] += fny;
          faceSum[2] += fnz;
        }
      }
    }

    // Emit rotated & translated into destination bucket
    const b = this.bucketFor(material);
    const base = b.positions.length / 3;
    for (const { at: [lx, ly, lz], normal, faceSum } of vertices) {
      const ry = ly * cosT - lz * sinT;
      const rz = ly * sinT + lz * cosT;

      const [lnx, lny, lnz] = crown > 0 ? normalize3(...faceSum) : normal;
      const rny = lny * cosT - lnz * sinT;
      const rnz = lny * sinT + lnz * cosT;

      this.pushVertex(b, cx + lx, cy + ry, cz + rz, lnx, rny, rnz);
    }
    this.pushTriangles(b, triangles.map(([v0, v1, v2]) => [base + v0.index, base + v1.index, base + v2.index]));
    return this;
  }

  /**
   * Smooth revolved/lathed solid around a vertical Z axis (`profile` = `[radiusMm, zOffsetMm][]`).
   * Supports optional architectural fluting (`fluteCount`, `fluteDepthMm`) and elliptical XY stretch.
   */
  addLathe(
    material: GlbPbrMaterial,
    cx: number,
    cy: number,
    zBase: number,
    profile: readonly Vec2[],
    options: LatheOptions = {},
  ): this {
    if (profile.length < 2) return this;
    const [first] = profile;
    const last = profile[profile.length - 1];
    if (!first || !last) throw new Error("A lathe profile needs its first and last points.");
    const b = this.bucketFor(material);
    const seg = Math.max(6, Math.round(options.radialSegments ?? 18));
    const fluteCount = options.fluteCount ?? 0;
    const fluteDepth = options.fluteDepthMm ?? 0;
    const sx = options.scaleX ?? 1;
    const sy = options.scaleY ?? 1;
    const capBottom = options.capBottom ?? true;
    const capTop = options.capTop ?? true;

    let below: number[] | undefined;

    for (const [j, point] of profile.entries()) {
      const [rCur, zCur] = point;
      const prev = profile[j - 1] ?? point;
      const next = profile[j + 1] ?? point;
      const dr = next[0] - prev[0];
      const dz = next[1] - prev[1];
      const [nrBase, , nzBase] = normalize3(dz, 0, -dr);
      const ring: number[] = [];

      for (let i = 0; i < seg; i++) {
        const theta = (2 * Math.PI * i) / seg;
        const cosT = Math.cos(theta);
        const sinT = Math.sin(theta);
        const fluteWave = fluteCount > 0 && fluteDepth > 0 && rCur > 1e-3 ? Math.cos(theta * fluteCount) : 0;
        const r = Math.max(0, rCur + fluteDepth * fluteWave);
        const x = cx + r * cosT * sx;
        const y = cy + r * sinT * sy;
        const z = zBase + zCur;

        // Outward normal adjusted for elliptical scale (inverse transpose) and fluting slope
        const nxRaw = (nrBase * cosT) / Math.max(sx, 0.05);
        const nyRaw = (nrBase * sinT) / Math.max(sy, 0.05);
        const [nx, ny, nz] = normalize3(nxRaw, nyRaw, nzBase);
        ring.push(this.pushVertex(b, x, y, z, nx, ny, nz));
      }
      if (below) this.pushTriangles(b, trianglesBetween(below, ring, true));
      below = ring;
    }

    if (capBottom && first[0] > 1e-3) {
      const zBot = zBase + first[1];
      const cIdx = this.pushVertex(b, cx, cy, zBot, 0, 0, -1);
      const capRing: number[] = [];
      for (let i = 0; i < seg; i++) {
        const theta = (2 * Math.PI * i) / seg;
        const fluteWave = fluteCount > 0 && fluteDepth > 0 ? Math.cos(theta * fluteCount) : 0;
        const r = Math.max(0, first[0] + fluteDepth * fluteWave);
        capRing.push(this.pushVertex(b, cx + r * Math.cos(theta) * sx, cy + r * Math.sin(theta) * sy, zBot, 0, 0, -1));
      }
      this.pushTriangles(b, capTriangles(cIdx, capRing, "against_ring"));
    }

    if (capTop && last[0] > 1e-3) {
      const zTop = zBase + last[1];
      const cIdx = this.pushVertex(b, cx, cy, zTop, 0, 0, 1);
      const capRing: number[] = [];
      for (let i = 0; i < seg; i++) {
        const theta = (2 * Math.PI * i) / seg;
        const fluteWave = fluteCount > 0 && fluteDepth > 0 ? Math.cos(theta * fluteCount) : 0;
        const r = Math.max(0, last[0] + fluteDepth * fluteWave);
        capRing.push(this.pushVertex(b, cx + r * Math.cos(theta) * sx, cy + r * Math.sin(theta) * sy, zTop, 0, 0, 1));
      }
      this.pushTriangles(b, capTriangles(cIdx, capRing, "with_ring"));
    }

    return this;
  }

  /**
   * Smooth cylindrical or tapered rod/leg/trunk/branch between arbitrary 3D endpoints
   * `p0` and `p1` with radii `r0` and `r1`.
   */
  addTaperedCylinder(
    material: GlbPbrMaterial,
    p0: Vec3,
    p1: Vec3,
    r0: number,
    r1: number,
    radialSegments = 8,
    capped = true,
  ): this {
    const dx = p1[0] - p0[0];
    const dy = p1[1] - p0[1];
    const dz = p1[2] - p0[2];
    const len = Math.hypot(dx, dy, dz);
    if (len < 1e-3) return this;

    const b = this.bucketFor(material);
    const seg = Math.max(5, Math.round(radialSegments));
    const axis: Vec3 = [dx / len, dy / len, dz / len];
    const ref: Vec3 = Math.abs(axis[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
    const uRaw = cross3(ref, axis);
    const u = normalize3(uRaw[0], uRaw[1], uRaw[2]);
    const vRaw = cross3(axis, u);
    const v = normalize3(vRaw[0], vRaw[1], vRaw[2]);
    // Now (u, v, axis) is a right-handed orthonormal frame: u x v = axis

    const slope = (r0 - r1) / len;
    const normScale = 1 / Math.hypot(1, slope);
    const ring0: number[] = [];
    const ring1: number[] = [];

    for (let i = 0; i < seg; i++) {
      const theta = (2 * Math.PI * i) / seg;
      const cosT = Math.cos(theta);
      const sinT = Math.sin(theta);
      const rx = u[0] * cosT + v[0] * sinT;
      const ry = u[1] * cosT + v[1] * sinT;
      const rz = u[2] * cosT + v[2] * sinT;
      const nx = (rx + axis[0] * slope) * normScale;
      const ny = (ry + axis[1] * slope) * normScale;
      const nz = (rz + axis[2] * slope) * normScale;

      ring0.push(this.pushVertex(b, p0[0] + rx * r0, p0[1] + ry * r0, p0[2] + rz * r0, nx, ny, nz));
      ring1.push(this.pushVertex(b, p1[0] + rx * r1, p1[1] + ry * r1, p1[2] + rz * r1, nx, ny, nz));
    }

    this.pushTriangles(b, trianglesBetween(ring0, ring1, true));

    if (capped && r0 > 1e-3) {
      const c0 = this.pushVertex(b, p0[0], p0[1], p0[2], -axis[0], -axis[1], -axis[2]);
      const cap0: number[] = [];
      for (let i = 0; i < seg; i++) {
        const theta = (2 * Math.PI * i) / seg;
        const cosT = Math.cos(theta);
        const sinT = Math.sin(theta);
        const rx = u[0] * cosT + v[0] * sinT;
        const ry = u[1] * cosT + v[1] * sinT;
        const rz = u[2] * cosT + v[2] * sinT;
        cap0.push(this.pushVertex(b, p0[0] + rx * r0, p0[1] + ry * r0, p0[2] + rz * r0, -axis[0], -axis[1], -axis[2]));
      }
      this.pushTriangles(b, capTriangles(c0, cap0, "against_ring"));
    }

    if (capped && r1 > 1e-3) {
      const c1 = this.pushVertex(b, p1[0], p1[1], p1[2], axis[0], axis[1], axis[2]);
      const cap1: number[] = [];
      for (let i = 0; i < seg; i++) {
        const theta = (2 * Math.PI * i) / seg;
        const cosT = Math.cos(theta);
        const sinT = Math.sin(theta);
        const rx = u[0] * cosT + v[0] * sinT;
        const ry = u[1] * cosT + v[1] * sinT;
        const rz = u[2] * cosT + v[2] * sinT;
        cap1.push(this.pushVertex(b, p1[0] + rx * r1, p1[1] + ry * r1, p1[2] + rz * r1, axis[0], axis[1], axis[2]));
      }
      this.pushTriangles(b, capTriangles(c1, cap1, "with_ring"));
    }

    return this;
  }

  /**
   * Extrude a convex CCW 2D polygon from `zBottom` to `zTop` with smooth top & bottom
   * architectural edge chamfers (e.g. boat-shaped walnut conference tabletop).
   */
  addBeveledExtrusion(
    material: GlbPbrMaterial,
    profile2d: readonly Vec2[],
    zBottom: number,
    zTop: number,
    bevelMm: number,
  ): this {
    const n = profile2d.length;
    if (n < 3 || zTop <= zBottom) return this;
    const [first] = profile2d;
    const last = profile2d[n - 1];
    if (!first || !last) throw new Error("An extruded outline needs its first and last corners.");
    const b = this.bucketFor(material);
    const bv = clamp(bevelMm, 0, (zTop - zBottom) * 0.42);

    let cx = 0;
    let cy = 0;
    for (const [x, y] of profile2d) {
      cx += x;
      cy += y;
    }
    cx /= n;
    cy /= n;

    // Inset polygon toward centroid by bevelMm for upper/lower chamfer ledges
    const insetOf = ([x, y]: Vec2): Vec2 => {
      const vx = x - cx;
      const vy = y - cy;
      const dist = Math.hypot(vx, vy);
      if (dist <= bv + 1) return [cx, cy] as const;
      const scale = (dist - bv) / dist;
      return [cx + vx * scale, cy + vy * scale] as const;
    };

    // Smooth vertex radial normals in XY
    const xyNormalAt = (pCur: Vec2, i: number): Vec2 => {
      const pPrev = profile2d[i - 1] ?? last;
      const pNext = profile2d[i + 1] ?? first;
      const e0x = pCur[0] - pPrev[0];
      const e0y = pCur[1] - pPrev[1];
      const e1x = pNext[0] - pCur[0];
      const e1y = pNext[1] - pCur[1];
      const l0 = Math.hypot(e0x, e0y) || 1;
      const l1 = Math.hypot(e1x, e1y) || 1;
      // Right-hand outward normal of CCW edge (ex, ey) is (ey, -ex)
      const nx = e0y / l0 + e1y / l1;
      const ny = -e0x / l0 - e1x / l1;
      const nl = Math.hypot(nx, ny) || 1;
      return [nx / nl, ny / nl] as const;
    };

    const invSqrt2 = Math.SQRT1_2;
    const rBotIn: number[] = [];
    const rBotOut: number[] = [];
    const rTopOut: number[] = [];
    const rTopIn: number[] = [];

    const inset: Vec2[] = [];

    for (const [i, corner] of profile2d.entries()) {
      const [ox, oy] = corner;
      const insetCorner = insetOf(corner);
      const [ix, iy] = insetCorner;
      const [nx, ny] = xyNormalAt(corner, i);
      inset.push(insetCorner);
      rBotIn.push(this.pushVertex(b, ix, iy, zBottom, nx * invSqrt2, ny * invSqrt2, -invSqrt2));
      rBotOut.push(this.pushVertex(b, ox, oy, zBottom + bv, nx, ny, 0));
      rTopOut.push(this.pushVertex(b, ox, oy, zTop - bv, nx, ny, 0));
      rTopIn.push(this.pushVertex(b, ix, iy, zTop, nx * invSqrt2, ny * invSqrt2, invSqrt2));
    }

    this.pushTriangles(b, trianglesBetween(rBotIn, rBotOut, true));
    this.pushTriangles(b, trianglesBetween(rBotOut, rTopOut, true));
    this.pushTriangles(b, trianglesBetween(rTopOut, rTopIn, true));

    // Flat top & bottom caps (separate vertices for crisp vertical normals)
    const cTop = this.pushVertex(b, cx, cy, zTop, 0, 0, 1);
    const capTop: number[] = inset.map(([ix, iy]) => this.pushVertex(b, ix, iy, zTop, 0, 0, 1));
    this.pushTriangles(b, capTriangles(cTop, capTop, "with_ring"));

    const cBot = this.pushVertex(b, cx, cy, zBottom, 0, 0, -1);
    const capBot: number[] = inset.map(([ix, iy]) => this.pushVertex(b, ix, iy, zBottom, 0, 0, -1));
    this.pushTriangles(b, capTriangles(cBot, capBot, "against_ring"));

    return this;
  }

  /**
   * Sculpted organic foliage cluster built from a subdivided geodesic icosphere
   * with deterministic botanical displacement and smooth area-weighted normals.
   */
  addOrganicFoliageCluster(
    material: GlbPbrMaterial,
    cx: number,
    cy: number,
    cz: number,
    rx: number,
    ry: number,
    rz: number,
    seed: number,
  ): this {
    const phi = (1 + Math.sqrt(5)) / 2;
    const verts: Vec3[] = [
      [-1, phi, 0],
      [1, phi, 0],
      [-1, -phi, 0],
      [1, -phi, 0],
      [0, -1, phi],
      [0, 1, phi],
      [0, -1, -phi],
      [0, 1, -phi],
      [phi, 0, -1],
      [phi, 0, 1],
      [-phi, 0, -1],
      [-phi, 0, 1],
    ].map(([x, y, z]) => normalize3(x ?? 0, y ?? 0, z ?? 0));

    const baseFaces: ReadonlyArray<readonly [number, number, number]> = [
      [0, 11, 5],
      [0, 5, 1],
      [0, 1, 7],
      [0, 7, 10],
      [0, 10, 11],
      [1, 5, 9],
      [5, 11, 4],
      [11, 10, 2],
      [10, 7, 6],
      [7, 1, 8],
      [3, 9, 4],
      [3, 4, 2],
      [3, 2, 6],
      [3, 6, 8],
      [3, 8, 9],
      [4, 9, 5],
      [2, 4, 11],
      [6, 2, 10],
      [8, 6, 7],
      [9, 8, 1],
    ];

    // 1-level geodesic midpoint subdivision (42 vertices, 80 triangles)
    const midpointCache = new Map<string, number>();
    const midpoint = (a: number, bIdx: number): number => {
      const key = a < bIdx ? `${a}:${bIdx}` : `${bIdx}:${a}`;
      const cached = midpointCache.get(key);
      if (cached !== undefined) return cached;
      const va = verts[a];
      const vb = verts[bIdx];
      if (!va || !vb) throw new Error(`The foliage mesh has no edge from corner ${a} to ${bIdx}.`);
      const idx = verts.length;
      verts.push(normalize3(va[0] + vb[0], va[1] + vb[1], va[2] + vb[2]));
      midpointCache.set(key, idx);
      return idx;
    };

    const faces: Array<[number, number, number]> = [];
    for (const [i0, i1, i2] of baseFaces) {
      const m01 = midpoint(i0, i1);
      const m12 = midpoint(i1, i2);
      const m20 = midpoint(i2, i0);
      faces.push([i0, m01, m20], [i1, m12, m01], [i2, m20, m12], [m01, m12, m20]);
    }

    // Apply deterministic organic botanical lobe displacement
    const displaced: Vec3[] = verts.map(([ux, uy, uz]) => {
      const lobe =
        1 +
        0.15 * Math.sin(ux * 4.3 + seed) * Math.cos(uy * 4.7 - seed * 0.7) +
        0.1 * Math.cos(uz * 5.1 + seed * 1.3) +
        0.06 * Math.sin((ux + uy - uz) * 3.7 + seed * 2.1);
      return [cx + ux * rx * lobe, cy + uy * ry * lobe, cz + uz * rz * lobe] as const;
    });

    // Enforce outward CCW winding and accumulate smooth area-weighted normals
    const accum = new Float64Array(displaced.length * 3);
    for (const f of faces) {
      const p0 = displaced[f[0]];
      const p1 = displaced[f[1]];
      const p2 = displaced[f[2]];
      if (!p0 || !p1 || !p2) throw new Error(`The foliage mesh has no triangle ${f.join(", ")}.`);
      const e1: Vec3 = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]];
      const e2: Vec3 = [p2[0] - p0[0], p2[1] - p0[1], p2[2] - p0[2]];
      let fn = cross3(e1, e2);
      const outDot =
        fn[0] * (p0[0] + p1[0] + p2[0] - 3 * cx) +
        fn[1] * (p0[1] + p1[1] + p2[1] - 3 * cy) +
        fn[2] * (p0[2] + p1[2] + p2[2] - 3 * cz);
      if (outDot < 0) {
        const tmp = f[1];
        f[1] = f[2];
        f[2] = tmp;
        fn = [-fn[0], -fn[1], -fn[2]];
      }
      for (const vi of f) {
        accum[vi * 3] = (accum[vi * 3] ?? 0) + fn[0];
        accum[vi * 3 + 1] = (accum[vi * 3 + 1] ?? 0) + fn[1];
        accum[vi * 3 + 2] = (accum[vi * 3 + 2] ?? 0) + fn[2];
      }
    }

    const b = this.bucketFor(material);
    const base = b.positions.length / 3;
    let i = 0;
    for (const [px, py, pz] of displaced) {
      const [nx, ny, nz] = normalize3(accum[i * 3] ?? 0, accum[i * 3 + 1] ?? 0, accum[i * 3 + 2] ?? 1);
      this.pushVertex(b, px, py, pz, nx, ny, nz);
      i++;
    }
    for (const [i0, i1, i2] of faces) {
      b.indices.push(base + i0, base + i1, base + i2);
    }
    return this;
  }

  /** Serialize all accumulated material buckets into a `.glb` buffer. */
  toGlb(assetName: string): Uint8Array {
    return buildMultiMaterialGlb(assetName, Array.from(this.buckets.values()));
  }
}

// =============================================================================
// 3. Architectural Showcase PBR Material Palette (Linear glTF 2.0 Factors)
// =============================================================================

const MAT_OAK_NATURAL: GlbPbrMaterial = {
  name: "oak_natural",
  finish: "architecture.wood_oak",
  baseColorFactor: hexToLinearRgba("#c5a176"),
  metallicFactor: 0,
  roughnessFactor: 0.46,
};

const MAT_WALNUT_AMERICAN: GlbPbrMaterial = {
  name: "walnut_american",
  finish: "architecture.walnut_wood",
  baseColorFactor: hexToLinearRgba("#5c402c"),
  metallicFactor: 0,
  roughnessFactor: 0.44,
};

const MAT_MATTE_STEEL: GlbPbrMaterial = {
  name: "steel_architectural_matte",
  baseColorFactor: hexToLinearRgba("#272a30"),
  metallicFactor: 0.84,
  roughnessFactor: 0.44,
};

const MAT_CARRARA_MARBLE: GlbPbrMaterial = {
  name: "marble_carrara_honed",
  baseColorFactor: hexToLinearRgba("#eeece6"),
  metallicFactor: 0.02,
  roughnessFactor: 0.22,
};

const MAT_BRUSHED_BRASS: GlbPbrMaterial = {
  name: "brass_brushed_satin",
  baseColorFactor: hexToLinearRgba("#c5a25b"),
  metallicFactor: 0.92,
  roughnessFactor: 0.26,
};

const MAT_DARK_BRONZE: GlbPbrMaterial = {
  name: "bronze_architectural_dark",
  baseColorFactor: hexToLinearRgba("#4a382b"),
  metallicFactor: 0.78,
  roughnessFactor: 0.36,
};

const MAT_GROMMET_STATUS: GlbPbrMaterial = {
  name: "power_grommet_indicator",
  baseColorFactor: hexToLinearRgba("#22252a"),
  metallicFactor: 0.35,
  roughnessFactor: 0.3,
  emissiveFactor: [0.22, 0.14, 0.04],
};

const MAT_BOUCLE_IVORY: GlbPbrMaterial = {
  name: "fabric_boucle_ivory",
  finish: "architecture.fabric_boucle",
  baseColorFactor: hexToLinearRgba("#dfd7c9"),
  metallicFactor: 0,
  roughnessFactor: 0.92,
};

const MAT_LEATHER_COGNAC: GlbPbrMaterial = {
  name: "leather_cognac_saddle",
  finish: "architecture.leather_cognac",
  baseColorFactor: hexToLinearRgba("#8b522e"),
  metallicFactor: 0.02,
  roughnessFactor: 0.5,
};

const MAT_PLASTER_WARM: GlbPbrMaterial = {
  name: "plaster_warm_terracotta",
  baseColorFactor: hexToLinearRgba("#dfd4c4"),
  metallicFactor: 0,
  roughnessFactor: 0.86,
};

const MAT_SOIL_DARK: GlbPbrMaterial = {
  name: "soil_organic_loam",
  baseColorFactor: hexToLinearRgba("#3b2d22"),
  metallicFactor: 0,
  roughnessFactor: 0.95,
};

const MAT_OLIVE_BARK: GlbPbrMaterial = {
  name: "wood_olive_bark",
  baseColorFactor: hexToLinearRgba("#6b5948"),
  metallicFactor: 0,
  roughnessFactor: 0.82,
};

const MAT_OLIVE_FOLIAGE_DEEP: GlbPbrMaterial = {
  name: "foliage_olive_deep",
  baseColorFactor: hexToLinearRgba("#4d6241"),
  metallicFactor: 0,
  roughnessFactor: 0.82,
};

const MAT_OLIVE_FOLIAGE_SAGE: GlbPbrMaterial = {
  name: "foliage_olive_sage",
  baseColorFactor: hexToLinearRgba("#6c805d"),
  metallicFactor: 0,
  roughnessFactor: 0.78,
};

// =============================================================================
// 4. Sculpted Showcase Hero Asset Builders (Memoized in O(1))
// =============================================================================

function createMemoizedVisualAsset(assetName: string, populate: (m: ProceduralMeshBuilder) => void): () => PartVisualAsset {
  let cached: PartVisualAsset | null = null;
  return (): PartVisualAsset => {
    if (cached !== null) return cached;
    const builder = new ProceduralMeshBuilder();
    populate(builder);
    cached = {
      format: "glb",
      uri: glbBytesToDataUri(builder.toGlb(assetName)),
    };
    return cached;
  };
}

/**
 * 1. Studio Worktable (8'-0" × 3'-0" × 30" H):
 * Beveled architectural oak slab top, dark matte steel portal legs & central
 * crossbar stretcher, machined brass leveling glides, and inlaid cable grommet.
 */
export const SHOWCASE_WORKTABLE_VISUAL: () => PartVisualAsset = createMemoizedVisualAsset("showcase_worktable", (m) => {
  // Beveled oak slab tabletop (2438 × 914 × 42 mm at z = 718..760 mm)
  m.addChamferedBox(MAT_OAK_NATURAL, 0, 0, 739, 2438, 914, 42, 8, 1);

  // 4 subtly splayed matte-steel architectural legs + brass leveling glides
  const legCorners: readonly Vec2[] = [
    [-1120, -370],
    [1120, -370],
    [-1120, 370],
    [1120, 370],
  ];
  for (const [lx, ly] of legCorners) {
    const sx = lx < 0 ? -1 : 1;
    const sy = ly < 0 ? -1 : 1;
    m.addTaperedCylinder(MAT_BRUSHED_BRASS, [lx + sx * 18, ly + sy * 14, 0], [lx + sx * 16, ly + sy * 12, 18], 22, 20, 6, true);
    m.addTaperedCylinder(MAT_MATTE_STEEL, [lx + sx * 16, ly + sy * 12, 18], [lx, ly, 718], 20, 28, 8, true);
  }

  // End portal crossbars (lower tie + upper mounting beam)
  for (const endX of [-1120, 1120]) {
    m.addBox(MAT_MATTE_STEEL, endX, 0, 215, 36, 756, 36);
    m.addBox(MAT_MATTE_STEEL, endX, 0, 696, 44, 740, 44);
  }
  // Longitudinal steel crossbar stretcher + under-top apron rails
  m.addBox(MAT_MATTE_STEEL, 0, 0, 215, 2220, 38, 38);
  m.addBox(MAT_MATTE_STEEL, 0, -360, 696, 2200, 32, 44);
  m.addBox(MAT_MATTE_STEEL, 0, 360, 696, 2200, 32, 44);

  // Flush architectural steel cable pass-through grommet centered on tabletop
  m.addBox(MAT_MATTE_STEEL, 0, 0, 759, 440, 76, 6);
  m.addBox(MAT_GROMMET_STATUS, 0, 0, 761, 380, 38, 4);
});

/**
 * 2. Café Break Island (6'-6" × 2'-6" × 36" H):
 * Waterfall honed Carrara marble top & end slabs, fluted American walnut
 * cabinet body, brushed-brass recessed toe-kick plinth, and 3 tucked stools.
 */
export const SHOWCASE_CAFE_ISLAND_VISUAL: () => PartVisualAsset = createMemoizedVisualAsset("showcase_cafe_island", (m) => {
  // Honed Carrara marble beveled top slab (1981 × 762 × 44 mm at z = 870..914 mm)
  m.addChamferedBox(MAT_CARRARA_MARBLE, 0, 0, 892, 1981, 762, 44, 6, 1);
  // Left & right waterfall marble side slabs descending to floor (z = 0..874 mm)
  m.addBox(MAT_CARRARA_MARBLE, -968.5, 0, 437, 44, 758, 874);
  m.addBox(MAT_CARRARA_MARBLE, 968.5, 0, 437, 44, 758, 874);

  // Warm walnut recessed cabinet body (z = 100..870 mm, y = -350..+200 mm)
  m.addBox(MAT_WALNUT_AMERICAN, 0, -75, 485, 1892, 550, 770);
  // Architectural vertical walnut flutes along guest-facing (+Y) apron
  for (let i = -4; i <= 4; i++) {
    const fx = i * 204;
    m.addTaperedCylinder(MAT_WALNUT_AMERICAN, [fx, 200, 112], [fx, 200, 858], 18, 18, 6, false);
  }

  // Brushed-brass recessed plinth & under-counter reveal strip
  m.addBox(MAT_BRUSHED_BRASS, 0, -75, 50, 1820, 490, 100);
  m.addBox(MAT_BRUSHED_BRASS, 0, 202, 864, 1892, 16, 14);

  // 3 tucked counter stools along the +Y cantilevered seating overhang
  const stoolSeatProfile: readonly Vec2[] = [
    [125, 0],
    [164, 14],
    [168, 36],
    [142, 48],
  ];
  const footrestProfile: readonly Vec2[] = [
    [138, 0],
    [146, 0],
    [146, 12],
    [138, 12],
    [138, 0],
  ];
  for (const sx of [-540, 0, 540]) {
    const sy = 310;
    // Sculpted cognac-leather round cushion seat (z = 615..663 mm)
    m.addLathe(MAT_LEATHER_COGNAC, sx, sy, 615, stoolSeatProfile, { radialSegments: 10 });
    // 4 splayed slender matte-steel legs (z = 0..622 mm)
    for (let k = 0; k < 4; k++) {
      const ang = (Math.PI / 4) + (k * Math.PI) / 2;
      const cosA = Math.cos(ang);
      const sinA = Math.sin(ang);
      m.addTaperedCylinder(
        MAT_MATTE_STEEL,
        [sx + cosA * 172, sy + sinA * 172, 0],
        [sx + cosA * 108, sy + sinA * 108, 622],
        11,
        13,
        5,
        false,
      );
    }
    // Circular brushed-brass footrest ring (z = 215 mm)
    m.addLathe(MAT_BRUSHED_BRASS, sx, sy, 215, footrestProfile, { radialSegments: 10, capBottom: false, capTop: false });
  }
});

/**
 * 3. Architectural Conference Table (10'-0" × 4'-0" × 30" H):
 * Boat-shaped chamfered American walnut slab top, twin sculpted fluted oval
 * brushed-brass & bronze architectural pedestals, and inlaid cable grommet.
 */
export const SHOWCASE_CONF_TABLE_VISUAL: () => PartVisualAsset = createMemoizedVisualAsset("showcase_conf_table", (m) => {
  // 16-point convex boat/tonneau walnut slab profile (3048 × 1219 mm)
  const boatProfile: Vec2[] = [];
  const segs = 16;
  const rx = 1524;
  const ryCenter = 609.5;
  for (let i = 0; i < segs; i++) {
    const theta = (2 * Math.PI * i) / segs;
    const cosT = Math.cos(theta);
    const sinT = Math.sin(theta);
    // Superellipse exponent ~0.82 gives graceful architectural boat-shaped ends
    const px = Math.sign(cosT) * Math.pow(Math.abs(cosT), 0.78) * rx;
    const py = Math.sign(sinT) * Math.pow(Math.abs(sinT), 0.86) * ryCenter;
    boatProfile.push([px, py]);
  }
  m.addBeveledExtrusion(MAT_WALNUT_AMERICAN, boatProfile, 712, 760, 10);

  // Twin sculpted fluted oval architectural brass pedestals (x = ±920 mm, z = 0..712 mm)
  const pedestalProfile: readonly Vec2[] = [
    [355, 0],
    [355, 34],
    [310, 68],
    [290, 380],
    [318, 678],
    [340, 712],
  ];
  for (const px of [-920, 920]) {
    m.addLathe(MAT_BRUSHED_BRASS, px, 0, 0, pedestalProfile, {
      radialSegments: 16,
      fluteCount: 16,
      fluteDepthMm: 5,
      scaleX: 0.36,
      scaleY: 1,
    });
  }

  // Dark bronze under-top structural spine beam connecting both pedestals
  m.addBox(MAT_DARK_BRONZE, 0, 0, 672, 1840, 130, 80);

  // Inlaid brushed-brass & charcoal recessed power/AV conference grommet
  m.addBox(MAT_BRUSHED_BRASS, 0, 0, 759, 980, 140, 6);
  m.addBox(MAT_DARK_BRONZE, 0, 0, 761, 932, 104, 4);
  m.addBox(MAT_GROMMET_STATUS, 0, 0, 762.5, 180, 16, 2);
});

/**
 * 4. Architectural 3-Seat Lounge Sofa (7'-6" × 37" × 31.5" H):
 * Warm cream bouclé rounded seat & angled back cushions, cylindrical bolster
 * armrests, upholstered architectural shell, walnut plinth & splayed tapered legs.
 */
export const SHOWCASE_LOUNGE_SOFA_VISUAL: () => PartVisualAsset = createMemoizedVisualAsset("showcase_lounge_sofa", (m) => {
  // Walnut under-frame plinth rail (z = 165..220 mm)
  m.addBox(MAT_WALNUT_AMERICAN, 0, -10, 192.5, 2220, 850, 55);

  // 4 splayed tapered walnut legs + brushed-brass floor ferrules (z = 0..165 mm)
  const legPos: readonly Vec2[] = [
    [-1020, -370],
    [1020, -370],
    [-1020, 355],
    [1020, 355],
  ];
  for (const [lx, ly] of legPos) {
    const sx = lx < 0 ? -1 : 1;
    const sy = ly < 0 ? -1 : 1;
    m.addTaperedCylinder(MAT_BRUSHED_BRASS, [lx + sx * 24, ly + sy * 20, 0], [lx + sx * 19, ly + sy * 16, 30], 17, 19, 6, true);
    m.addTaperedCylinder(MAT_WALNUT_AMERICAN, [lx + sx * 19, ly + sy * 16, 30], [lx, ly, 168], 19, 28, 6, false);
  }

  // Bouclé upholstered rear shell + sculpted side armrests (back at -Y, facing +Y)
  m.addBox(MAT_BOUCLE_IVORY, 0, -405, 485, 2260, 125, 530);
  m.addChamferedBox(MAT_BOUCLE_IVORY, -1058, 5, 420, 165, 920, 400, 28, 1);
  m.addChamferedBox(MAT_BOUCLE_IVORY, 1058, 5, 420, 165, 920, 400, 28, 1);

  // 3 plush rounded bouclé seat cushions (z = 220..432 mm)
  for (const cx of [-645, 0, 645]) {
    m.addRoundedCushion(MAT_BOUCLE_IVORY, cx, 75, 326, 638, 760, 212, {
      roundness: 44,
      crownMm: 22,
      bevelSteps: 1,
    });
  }

  // 3 plush gently reclined bouclé back cushions (z = 420..792 mm)
  for (const cx of [-645, 0, 645]) {
    m.addRoundedCushion(MAT_BOUCLE_IVORY, cx, -262, 600, 632, 185, 385, {
      roundness: 42,
      crownMm: 20,
      bevelSteps: 1,
      tiltDegX: 11,
    });
  }

  // 2 cylindrical bouclé bolster pillows tucked along the left & right arms
  for (const bx of [-912, 912]) {
    m.addTaperedCylinder(MAT_BOUCLE_IVORY, [bx, -195, 505], [bx, 315, 505], 76, 76, 8, true);
  }
});

/**
 * 5. Sculpted Accent Lounge Armchair (31" × 33" × 31" H):
 * Full-grain cognac-leather sculpted seat & angled backrest cushions cradled
 * in a continuous American walnut sled frame with brushed-brass joinery pins.
 */
export const SHOWCASE_LOUNGE_ARMCHAIR_VISUAL: () => PartVisualAsset = createMemoizedVisualAsset("showcase_lounge_armchair", (m) => {
  // Continuous sculpted walnut sled frames on left & right (x = ±352 mm)
  for (const sx of [-352, 352]) {
    // Floor sled runner
    m.addTaperedCylinder(MAT_WALNUT_AMERICAN, [sx, -350, 22], [sx, 330, 22], 22, 22, 6, true);
    // Front angled leg rising into sculptural armrest
    m.addTaperedCylinder(MAT_WALNUT_AMERICAN, [sx, 320, 22], [sx, 350, 585], 21, 24, 6, true);
    // Rear angled leg rising to meet back of armrest
    m.addTaperedCylinder(MAT_WALNUT_AMERICAN, [sx, -340, 22], [sx, -295, 560], 21, 23, 6, true);
    // Gently sloped sculptural walnut armrest bar
    m.addTaperedCylinder(MAT_WALNUT_AMERICAN, [sx, -310, 558], [sx, 365, 592], 24, 26, 6, true);
    // Brushed-brass joinery pin accents on outer armrest joints
    const side = sx < 0 ? -1 : 1;
    m.addTaperedCylinder(MAT_BRUSHED_BRASS, [sx + side * 14, 345, 588], [sx + side * 29, 345, 588], 10, 10, 6, true);
    m.addTaperedCylinder(MAT_BRUSHED_BRASS, [sx + side * 14, -295, 558], [sx + side * 29, -295, 558], 10, 10, 6, true);
  }

  // Under-seat walnut cross-stretchers (front higher than back for lounge pitch)
  m.addBox(MAT_WALNUT_AMERICAN, 0, 220, 286, 690, 48, 36);
  m.addBox(MAT_WALNUT_AMERICAN, 0, -210, 250, 690, 48, 36);

  // Sculpted full-grain cognac-leather seat cushion (silky bevelSteps=2)
  m.addRoundedCushion(MAT_LEATHER_COGNAC, 0, 55, 362, 650, 640, 152, {
    roundness: 44,
    crownMm: 22,
    bevelSteps: 2,
    tiltDegX: 6,
  });

  // Sculpted full-grain cognac-leather reclined backrest cushion
  m.addRoundedCushion(MAT_LEATHER_COGNAC, 0, -238, 578, 646, 152, 412, {
    roundness: 44,
    crownMm: 20,
    bevelSteps: 2,
    tiltDegX: 16,
  });
});

/**
 * 6. Architectural Circular Coffee Table (42" Ø × 15.4" H):
 * Low beveled honed Carrara marble top slab poised over a brushed-brass
 * drum collar, 3 sculptural tapered tripod columns, dark bronze core, and floor ring.
 */
export const SHOWCASE_COFFEE_TABLE_VISUAL: () => PartVisualAsset = createMemoizedVisualAsset("showcase_coffee_table", (m) => {
  // Honed Carrara marble bullnose/chamfered circular slab (r = 533.5 mm, z = 354..390 mm)
  const marbleProfile: readonly Vec2[] = [
    [514, 0],
    [531, 10],
    [533.5, 24],
    [526, 36],
  ];
  m.addLathe(MAT_CARRARA_MARBLE, 0, 0, 354, marbleProfile, { radialSegments: 24 });

  // Brushed-brass recessed upper drum collar under marble slab (z = 316..354 mm)
  const collarProfile: readonly Vec2[] = [
    [248, 0],
    [260, 12],
    [260, 38],
  ];
  m.addLathe(MAT_BRUSHED_BRASS, 0, 0, 316, collarProfile, { radialSegments: 18, capTop: false });

  // Brushed-brass lower architectural floor ring (r = 352 mm, z = 0..24 mm)
  const baseRingProfile: readonly Vec2[] = [
    [324, 0],
    [352, 0],
    [352, 24],
    [324, 24],
    [324, 0],
  ];
  m.addLathe(MAT_BRUSHED_BRASS, 0, 0, 0, baseRingProfile, { radialSegments: 20, capBottom: false, capTop: false });

  // 3 sculptural tapered brushed-brass tripod struts at 120° intervals
  for (let i = 0; i < 3; i++) {
    const ang = (i * 2 * Math.PI) / 3 + Math.PI / 6;
    const cosA = Math.cos(ang);
    const sinA = Math.sin(ang);
    m.addTaperedCylinder(
      MAT_BRUSHED_BRASS,
      [cosA * 336, sinA * 336, 18],
      [cosA * 215, sinA * 215, 330],
      28,
      20,
      8,
      true,
    );
  }

  // Central recessed dark-bronze architectural drum core (z = 0..324 mm)
  m.addLathe(
    MAT_DARK_BRONZE,
    0,
    0,
    0,
    [
      [118, 0],
      [104, 160],
      [114, 324],
    ],
    { radialSegments: 14, capTop: false },
  );
});

/**
 * 7. Architectural Potted Olive Tree (22" planter Ø, 7'-6" overall H):
 * Fluted warm plaster architectural planter with rolled rim, dark organic soil
 * mound, multi-branch sinuous wooden trunk, and 7 layered organic olive-green
 * & silvery-sage foliage clusters.
 */
export const SHOWCASE_OLIVE_TREE_VISUAL: () => PartVisualAsset = createMemoizedVisualAsset("showcase_olive_tree", (m) => {
  // Fluted warm plaster planter urn (r = 210..280 mm, z = 0..560 mm)
  const planterProfile: readonly Vec2[] = [
    [206, 0],
    [244, 150],
    [276, 440],
    [282, 542],
    [264, 560],
    [242, 548],
    [238, 495],
  ];
  m.addLathe(MAT_PLASTER_WARM, 0, 0, 0, planterProfile, {
    radialSegments: 24,
    fluteCount: 24,
    fluteDepthMm: 5,
    capBottom: true,
    capTop: false,
  });

  // Dark organic soil dome nestled inside rim (z = 492..526 mm)
  m.addLathe(
    MAT_SOIL_DARK,
    0,
    0,
    492,
    [
      [244, 0],
      [180, 22],
      [80, 34],
    ],
    { radialSegments: 12, capBottom: false, capTop: true },
  );

  // Sinuous multi-segment olive trunk & forked woody branches
  m.addTaperedCylinder(MAT_OLIVE_BARK, [0, 0, 505], [22, -16, 860], 46, 36, 6, false);
  m.addTaperedCylinder(MAT_OLIVE_BARK, [22, -16, 845], [-14, 12, 1180], 36, 28, 6, false);

  const primaryBranches: ReadonlyArray<readonly [Vec3, Vec3, number, number]> = [
    [[-10, 8, 1130], [-240, 150, 1560], 24, 13],
    [[-8, 10, 1150], [250, -130, 1610], 23, 13],
    [[-12, 6, 1160], [-140, -230, 1640], 22, 12],
    [[-14, 12, 1165], [120, 210, 1740], 21, 11],
  ];
  for (const [p0, p1, r0, r1] of primaryBranches) {
    m.addTaperedCylinder(MAT_OLIVE_BARK, p0, p1, r0, r1, 6, false);
  }

  const twigs: ReadonlyArray<readonly [Vec3, Vec3, number, number]> = [
    [[-150, 95, 1390], [-360, 40, 1730], 14, 7],
    [[145, -75, 1430], [340, 90, 1810], 14, 7],
    [[45, 115, 1490], [-30, 35, 1980], 15, 8],
  ];
  for (const [p0, p1, r0, r1] of twigs) {
    m.addTaperedCylinder(MAT_OLIVE_BARK, p0, p1, r0, r1, 5, false);
  }

  // Layered organic olive-green mid-canopy clusters
  m.addOrganicFoliageCluster(MAT_OLIVE_FOLIAGE_DEEP, -295, 145, 1645, 290, 260, 220, 1.1);
  m.addOrganicFoliageCluster(MAT_OLIVE_FOLIAGE_DEEP, 285, -135, 1685, 280, 255, 215, 2.4);
  m.addOrganicFoliageCluster(MAT_OLIVE_FOLIAGE_DEEP, -155, -265, 1720, 270, 250, 215, 3.7);
  m.addOrganicFoliageCluster(MAT_OLIVE_FOLIAGE_DEEP, 70, 235, 1785, 265, 255, 220, 4.9);

  // Airy silvery-sage upper sun-lit crown clusters
  m.addOrganicFoliageCluster(MAT_OLIVE_FOLIAGE_SAGE, -12, 18, 2035, 335, 310, 245, 6.2);
  m.addOrganicFoliageCluster(MAT_OLIVE_FOLIAGE_SAGE, -270, -45, 1880, 245, 230, 195, 7.5);
  m.addOrganicFoliageCluster(MAT_OLIVE_FOLIAGE_SAGE, 245, 130, 1905, 250, 235, 195, 8.8);
});

/** Registry of all 7 memoized Showcase visual asset builders. */
export const SHOWCASE_VISUAL_ASSET_BUILDERS = {
  worktable: SHOWCASE_WORKTABLE_VISUAL,
  cafeIsland: SHOWCASE_CAFE_ISLAND_VISUAL,
  confTable: SHOWCASE_CONF_TABLE_VISUAL,
  loungeSofa: SHOWCASE_LOUNGE_SOFA_VISUAL,
  loungeArmchair: SHOWCASE_LOUNGE_ARMCHAIR_VISUAL,
  coffeeTable: SHOWCASE_COFFEE_TABLE_VISUAL,
  oliveTree: SHOWCASE_OLIVE_TREE_VISUAL,
} as const;

export type ShowcaseVisualAssetKey = keyof typeof SHOWCASE_VISUAL_ASSET_BUILDERS;

// =============================================================================
// 5. Ready-to-Place Showcase Hero Furniture PartTypeDefinitions
// =============================================================================

const txt = (name: string, label: string): ParamDef => ({ name, label, kind: "text" });
const src = () => ({ kind: "builtin" as const, libraryVersion: BUILTIN_LIBRARY_VERSION });

function roundedRect2d(cx: number, cy: number, w: number, h: number, r: number, pen: "thin" | "medium" = "thin"): SymbolPrimitive[] {
  const hw = w / 2;
  const hh = h / 2;
  const cr = Math.min(r, hw, hh);
  return [
    { kind: "line", from: [cx - hw + cr, cy - hh], to: [cx + hw - cr, cy - hh], pen },
    { kind: "line", from: [cx + hw, cy - hh + cr], to: [cx + hw, cy + hh - cr], pen },
    { kind: "line", from: [cx + hw - cr, cy + hh], to: [cx - hw + cr, cy + hh], pen },
    { kind: "line", from: [cx - hw, cy + hh - cr], to: [cx - hw, cy - hh + cr], pen },
    { kind: "arc", center: [cx + hw - cr, cy - hh + cr], radius: cr, startDeg: 270, sweepDeg: 90, pen },
    { kind: "arc", center: [cx + hw - cr, cy + hh - cr], radius: cr, startDeg: 0, sweepDeg: 90, pen },
    { kind: "arc", center: [cx - hw + cr, cy + hh - cr], radius: cr, startDeg: 90, sweepDeg: 90, pen },
    { kind: "arc", center: [cx - hw + cr, cy - hh + cr], radius: cr, startDeg: 180, sweepDeg: 90, pen },
  ];
}

/** 7'-6" × 37" Architectural 3-Seat Bouclé Lounge Sofa with Walnut Legs & Sculpted GLB Visual. */
export const SHOWCASE_LOUNGE_SOFA: { readonly id: string; readonly definition: PartTypeDefinition } = {
  id: "showcase:lounge-sofa-boucle@1",
  definition: {
    familyName: "Furniture, lounge sofa",
    typeName: "7'-6\" 3-Seat Ivory Bouclé Lounge Sofa",
    category: "generic",
    description: "Architectural 3-seat lounge sofa with rounded ivory bouclé cushions, bolster armrests, and splayed walnut legs.",
    ...projectPiece("architecture.fabric_boucle", 760, "Bouclé upholstery over a walnut frame with four turned legs."),
    instanceParams: [txt("room", "Room")],
    connectors: [],
    geometry: [
      // Walnut plinth & 4 corner legs (z = 0..220 mm)
      { kind: "box", center: [0, -10, 192.5], size: [2220, 850, 55], material: "architecture.walnut_wood" },
      { kind: "cylinder", center: [-1020, -370, 84], radius: 24, height: 168, axis: "z", material: "architecture.walnut_wood" },
      { kind: "cylinder", center: [1020, -370, 84], radius: 24, height: 168, axis: "z", material: "architecture.walnut_wood" },
      { kind: "cylinder", center: [-1020, 355, 84], radius: 24, height: 168, axis: "z", material: "architecture.walnut_wood" },
      { kind: "cylinder", center: [1020, 355, 84], radius: 24, height: 168, axis: "z", material: "architecture.walnut_wood" },
      // Upholstered bouclé seat deck, backrest, and arms (z = 220..800 mm)
      { kind: "box", center: [0, 75, 326], size: [1940, 760, 212], material: "architecture.fabric_boucle" },
      { kind: "box", center: [0, -330, 510], size: [2260, 270, 580], material: "architecture.fabric_boucle" },
      { kind: "box", center: [-1058, 5, 420], size: [165, 920, 400], material: "architecture.fabric_boucle" },
      { kind: "box", center: [1058, 5, 420], size: [165, 920, 400], material: "architecture.fabric_boucle" },
    ],
    symbol: [
      ...roundedRect2d(0, 0, 2286, 940, 65, "thin"),
      // Backrest & inner armrest lines
      { kind: "line", from: [-975, -240], to: [975, -240], pen: "thin" },
      { kind: "line", from: [-975, -240], to: [-975, 470], pen: "thin" },
      { kind: "line", from: [975, -240], to: [975, 470], pen: "thin" },
      // 3-seat cushion division seams
      { kind: "line", from: [-325, -240], to: [-325, 470], pen: "thin" },
      { kind: "line", from: [325, -240], to: [325, 470], pen: "thin" },
    ],
    tagFields: [],
    source: src(),
    visualAsset: SHOWCASE_LOUNGE_SOFA_VISUAL(),
  },
};

/** 31" × 33" Sculpted Cognac-Leather Accent Lounge Armchair with Walnut Sled Frame. */
export const SHOWCASE_LOUNGE_ARMCHAIR: { readonly id: string; readonly definition: PartTypeDefinition } = {
  id: "showcase:lounge-armchair-cognac@1",
  definition: {
    familyName: "Furniture, lounge armchair",
    typeName: "31\" Cognac Leather & Walnut Sled Armchair",
    category: "generic",
    description: "Sculpted full-grain cognac saddle-leather accent lounge chair in a continuous American walnut sled frame.",
    ...projectPiece("architecture.leather_cognac", 760, "Cognac leather upholstery with walnut sled supports."),
    instanceParams: [txt("room", "Room")],
    connectors: [],
    geometry: [
      // Walnut sled frames & cross-rails
      { kind: "box", center: [-352, 0, 305], size: [48, 720, 610], material: "architecture.walnut_wood" },
      { kind: "box", center: [352, 0, 305], size: [48, 720, 610], material: "architecture.walnut_wood" },
      { kind: "box", center: [0, 5, 268], size: [656, 480, 38], material: "architecture.walnut_wood" },
      // Full-grain cognac-leather seat & backrest cushions
      { kind: "box", center: [0, 55, 362], size: [650, 640, 152], material: "architecture.leather_cognac" },
      { kind: "box", center: [0, -238, 578], size: [646, 170, 412], material: "architecture.leather_cognac" },
    ],
    symbol: [
      ...roundedRect2d(0, 0, 780, 840, 55, "thin"),
      // Left & right walnut sled arms + backrest tuck
      { kind: "line", from: [-325, -420], to: [-325, 420], pen: "thin" },
      { kind: "line", from: [325, -420], to: [325, 420], pen: "thin" },
      { kind: "line", from: [-325, -180], to: [325, -180], pen: "thin" },
    ],
    tagFields: [],
    source: src(),
    visualAsset: SHOWCASE_LOUNGE_ARMCHAIR_VISUAL(),
  },
};

/** 42" Ø Low Circular Carrara Marble Coffee Table on Brushed-Brass Tripod Base. */
export const SHOWCASE_COFFEE_TABLE: { readonly id: string; readonly definition: PartTypeDefinition } = {
  id: "showcase:coffee-table-marble@1",
  definition: {
    familyName: "Furniture, coffee table",
    typeName: "42\" Ø Carrara Marble & Brushed Brass Coffee Table",
    category: "generic",
    description: "Low circular honed Carrara marble coffee table poised on a brushed-brass tripod and drum base.",
    ...projectPiece("architecture.marble_carrara", 457, "1067 mm marble disc on a brushed brass pedestal."),
    instanceParams: [txt("room", "Room")],
    connectors: [],
    geometry: [
      // Honed Carrara marble circular slab (Ø 1067 mm, z = 354..390 mm)
      { kind: "cylinder", center: [0, 0, 372], radius: 533.5, height: 36, axis: "z", material: "architecture.marble_carrara" },
      // Brushed-brass collar, tripod envelope, and lower floor ring
      { kind: "cylinder", center: [0, 0, 335], radius: 260, height: 38, axis: "z", material: "architecture.brass_brushed" },
      { kind: "cylinder", center: [0, 0, 170], radius: 240, height: 292, axis: "z", material: "architecture.brass_brushed" },
      { kind: "cylinder", center: [0, 0, 12], radius: 352, height: 24, axis: "z", material: "architecture.brass_brushed" },
    ],
    symbol: [
      { kind: "circle", center: [0, 0], radius: 533.5, pen: "thin" },
      { kind: "circle", center: [0, 0], radius: 352, pen: "thin" },
      // 3 radial brass tripod base indicators at 120°
      { kind: "line", from: [0, 0], to: [305, 176], pen: "thin" },
      { kind: "line", from: [0, 0], to: [-305, 176], pen: "thin" },
      { kind: "line", from: [0, 0], to: [0, -352], pen: "thin" },
    ],
    tagFields: [],
    source: src(),
    visualAsset: SHOWCASE_COFFEE_TABLE_VISUAL(),
  },
};

/** 7'-6" Architectural Potted Olive Tree in Fluted Warm Plaster Planter. */
export const SHOWCASE_OLIVE_TREE: { readonly id: string; readonly definition: PartTypeDefinition } = {
  id: "showcase:olive-tree-planter@1",
  definition: {
    familyName: "Planting, architectural olive tree",
    typeName: "7'-6\" Potted Olive Tree in Fluted Plaster Planter",
    category: "generic",
    description: "Architectural indoor olive tree in a fluted warm plaster planter with organic soil bed, multi-branch trunk, and layered canopy.",
    ...projectPiece("architecture.plaster_warm", 457, "Plaster planter with a brass rim and mulch. Hand watering, no irrigation connection."),
    instanceParams: [txt("room", "Room")],
    connectors: [],
    geometry: [
      // Fluted warm plaster planter (z = 0..560 mm) — solid floor footprint for clash & navigation
      { kind: "cylinder", center: [0, 0, 280], radius: 280, height: 560, axis: "z", material: "architecture.plaster_warm" },
      // Brushed-brass recessed planter collar ring (z = 540..570 mm)
      { kind: "cylinder", center: [0, 0, 555], radius: 286, height: 30, axis: "z", material: "architecture.brass_brushed" },
      // Soil bed & slender wooden trunk (full organic dappled-light canopy renders via visualAsset GLB)
      { kind: "cylinder", center: [0, 0, 515], radius: 235, height: 30, axis: "z", material: "civil.mulch_bed" },
      { kind: "cylinder", center: [0, 0, 860], radius: 36, height: 680, axis: "z", material: "architecture.walnut_wood" },
    ],
    symbol: [
      // Architectural botanical canopy crown + inner planter circle + trunk crosshair
      { kind: "circle", center: [0, 0], radius: 580, pen: "thin" },
      { kind: "circle", center: [0, 0], radius: 280, pen: "thin" },
      { kind: "arc", center: [-260, 140], radius: 240, startDeg: 100, sweepDeg: 155, pen: "thin" },
      { kind: "arc", center: [260, -120], radius: 240, startDeg: 285, sweepDeg: 155, pen: "thin" },
      { kind: "line", from: [-60, 0], to: [60, 0], pen: "thin" },
      { kind: "line", from: [0, -60], to: [0, 60], pen: "thin" },
    ],
    tagFields: [],
    source: src(),
    visualAsset: SHOWCASE_OLIVE_TREE_VISUAL(),
  },
};

/** All 4 ready-to-place Showcase hero furniture & planting part type entries. */
export const SHOWCASE_HERO_FURNITURE_TYPES = [
  SHOWCASE_LOUNGE_SOFA,
  SHOWCASE_LOUNGE_ARMCHAIR,
  SHOWCASE_COFFEE_TABLE,
  SHOWCASE_OLIVE_TREE,
] as const;
