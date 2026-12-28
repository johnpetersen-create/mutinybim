import * as THREE from "three";
import { isMaterial, isMesh, isTexture } from "./scene-objects";
import { placeAsPart, placeInPart, type VisualAssetPlacement } from "./asset-place";
import { laidAtRealSize } from "./procedural-textures";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { DRACOLoader } from "three/examples/jsm/loaders/DRACOLoader.js";
import { KTX2Loader } from "three/examples/jsm/loaders/KTX2Loader.js";
import { isStoredFile, outsideAddress, readVisualFile, type PartVisualAsset } from "@permitzip/bim-kernel";
import { keptDigest, lookSource } from "./look-source";

/** Optional decoder base paths for Draco-compressed geometry and KTX2 Basis-Universal textures inside `.glb` assets. */
export interface VisualAssetDecoderConfig {
  readonly dracoDecoderPath?: string;
  readonly ktx2TranscoderPath?: string;
}

const DEFAULT_DRACO_DECODER_PATH = "https://www.gstatic.com/draco/versioned/decoders/1.5.7/";
const DEFAULT_KTX2_TRANSCODER_PATH = "https://unpkg.com/three@0.187.0/examples/jsm/libs/basis/";

/**
 * Pure glTF 2.0 binary (`.glb`) procedural mesh builder, base64 data-URI
 * encoder, and LRU-cached `VisualAssetManager` for mounting high-fidelity
 * visual meshes onto 3D building/equipment elements.
 *
 * `buildProceduralGlb` and `glbToDataUri` have zero DOM dependencies and work
 * identically in Node and browser runtimes.
 */

export interface ProceduralGlbMaterial {
  readonly name: string;
  readonly baseColorFactor: readonly [number, number, number, number];
  readonly metallicFactor: number;
  readonly roughnessFactor: number;
  readonly doubleSided?: boolean;
  /** The material the mesh wears in a Realistic view, by id. Written to the file as `extras.finish`. */
  readonly finish?: string;
}

/** The material an asset's mesh asks for by id, or undefined to keep the file's own look. */
export type FinishById = (materialId: string) => THREE.Material | undefined;

export interface ProceduralGlbMesh {
  readonly name: string;
  readonly positions: Float32Array;
  readonly normals: Float32Array;
  readonly uvs?: Float32Array;
  readonly indices: Uint32Array;
  readonly material: ProceduralGlbMaterial;
}

const GLB_MAGIC = 0x46546c67; // "glTF"
const GLB_VERSION = 2;
const GLB_CHUNK_JSON = 0x4e4f534a; // "JSON"
const GLB_CHUNK_BIN = 0x004e4942; // "BIN\0"

const GLTF_COMPONENT_UNSIGNED_INT = 5125;
const GLTF_COMPONENT_FLOAT = 5126;
const GLTF_TARGET_ARRAY_BUFFER = 34962;
const GLTF_TARGET_ELEMENT_ARRAY_BUFFER = 34963;

const MAX_CACHED_ASSETS = 48;

const SAFE_VISUAL_ASSET_URI_RE =
  /^(?:https:\/\/[^\s]+|\/[^\s]+|data:model\/(?:gltf-binary|gltf\+json);base64,[A-Za-z0-9+/=]+)$/;

const DATA_GLB_PREFIX = "data:model/gltf-binary;base64,";
const DATA_GLTF_PREFIX = "data:model/gltf+json;base64,";

const BASE64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const BASE64_DECODE = new Int8Array(128).fill(-1);
for (let i = 0; i < BASE64_ALPHABET.length; i++) {
  BASE64_DECODE[BASE64_ALPHABET.charCodeAt(i)] = i;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  if (value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
}

function align4(byteLength: number): number {
  return (byteLength + 3) & ~3;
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
  readonly type: "SCALAR" | "VEC2" | "VEC3";
  readonly min?: readonly number[];
  readonly max?: readonly number[];
}

interface GltfMaterialJson {
  readonly name: string;
  readonly pbrMetallicRoughness: {
    readonly baseColorFactor: readonly [number, number, number, number];
    readonly metallicFactor: number;
    readonly roughnessFactor: number;
  };
  readonly doubleSided?: boolean;
  readonly alphaMode?: "OPAQUE" | "BLEND";
  readonly extras?: { readonly finish: string };
}

interface GltfPrimitiveJson {
  readonly attributes: Readonly<Record<string, number>>;
  readonly indices: number;
  readonly material: number;
  readonly mode: number;
}

interface GltfMeshJson {
  readonly name: string;
  readonly primitives: readonly [GltfPrimitiveJson];
}

interface GltfNodeJson {
  readonly name: string;
  readonly mesh: number;
}

interface BinSegment {
  readonly kind: "f32" | "u32";
  readonly data: Float32Array | Uint32Array;
  readonly byteOffset: number;
}

function computeVec3Bounds(data: Float32Array): {
  readonly min: readonly [number, number, number];
  readonly max: readonly [number, number, number];
} {
  const count = Math.floor(data.length / 3);
  if (count === 0) {
    return { min: [0, 0, 0], max: [0, 0, 0] };
  }
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < count; i++) {
    const x = data[i * 3] ?? 0;
    const y = data[i * 3 + 1] ?? 0;
    const z = data[i * 3 + 2] ?? 0;
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    if (z > maxZ) maxZ = z;
  }
  return {
    min: [minX, minY, minZ],
    max: [maxX, maxY, maxZ],
  };
}

function computeScalarUintBounds(data: Uint32Array): {
  readonly min: readonly [number];
  readonly max: readonly [number];
} {
  if (data.length === 0) {
    return { min: [0], max: [0] };
  }
  let minV = data[0] ?? 0;
  let maxV = minV;
  for (let i = 1; i < data.length; i++) {
    const v = data[i] ?? 0;
    if (v < minV) minV = v;
    if (v > maxV) maxV = v;
  }
  return { min: [minV], max: [maxV] };
}

/**
 * Deterministically serialize one or more indexed triangle meshes with PBR
 * metallic-roughness materials into a spec-compliant glTF 2.0 binary `.glb`
 * byte buffer. Pure, zero-DOM, works in both Node and browser environments.
 */
export function buildProceduralGlb(meshes: ReadonlyArray<ProceduralGlbMesh>): Uint8Array {
  const bufferViews: GltfBufferViewJson[] = [];
  const accessors: GltfAccessorJson[] = [];
  const materials: GltfMaterialJson[] = [];
  const gltfMeshes: GltfMeshJson[] = [];
  const nodes: GltfNodeJson[] = [];
  const rootNodeIndices: number[] = [];
  const segments: BinSegment[] = [];

  let binCursor = 0;

  const appendF32View = (data: Float32Array): number => {
    const byteOffset = align4(binCursor);
    const byteLength = data.length * 4;
    segments.push({ kind: "f32", data, byteOffset });
    binCursor = byteOffset + byteLength;
    const viewIndex = bufferViews.length;
    bufferViews.push({
      buffer: 0,
      byteOffset,
      byteLength,
      target: GLTF_TARGET_ARRAY_BUFFER,
    });
    return viewIndex;
  };

  const appendU32View = (data: Uint32Array): number => {
    const byteOffset = align4(binCursor);
    const byteLength = data.length * 4;
    segments.push({ kind: "u32", data, byteOffset });
    binCursor = byteOffset + byteLength;
    const viewIndex = bufferViews.length;
    bufferViews.push({
      buffer: 0,
      byteOffset,
      byteLength,
      target: GLTF_TARGET_ELEMENT_ARRAY_BUFFER,
    });
    return viewIndex;
  };

  for (let i = 0; i < meshes.length; i++) {
    const mesh = meshes[i];
    if (!mesh) continue;

    const posView = appendF32View(mesh.positions);
    const posBounds = computeVec3Bounds(mesh.positions);
    const posAccessor = accessors.length;
    accessors.push({
      bufferView: posView,
      componentType: GLTF_COMPONENT_FLOAT,
      count: Math.floor(mesh.positions.length / 3),
      type: "VEC3",
      min: posBounds.min,
      max: posBounds.max,
    });

    const normView = appendF32View(mesh.normals);
    const normAccessor = accessors.length;
    accessors.push({
      bufferView: normView,
      componentType: GLTF_COMPONENT_FLOAT,
      count: Math.floor(mesh.normals.length / 3),
      type: "VEC3",
    });

    const attributes: Record<string, number> = {
      POSITION: posAccessor,
      NORMAL: normAccessor,
    };

    if (mesh.uvs && mesh.uvs.length >= 2) {
      const uvView = appendF32View(mesh.uvs);
      const uvAccessor = accessors.length;
      accessors.push({
        bufferView: uvView,
        componentType: GLTF_COMPONENT_FLOAT,
        count: Math.floor(mesh.uvs.length / 2),
        type: "VEC2",
      });
      attributes.TEXCOORD_0 = uvAccessor;
    }

    const idxView = appendU32View(mesh.indices);
    const idxBounds = computeScalarUintBounds(mesh.indices);
    const idxAccessor = accessors.length;
    accessors.push({
      bufferView: idxView,
      componentType: GLTF_COMPONENT_UNSIGNED_INT,
      count: mesh.indices.length,
      type: "SCALAR",
      min: idxBounds.min,
      max: idxBounds.max,
    });

    const m = mesh.material;
    const baseColorFactor: readonly [number, number, number, number] = [
      clamp01(m.baseColorFactor[0]),
      clamp01(m.baseColorFactor[1]),
      clamp01(m.baseColorFactor[2]),
      clamp01(m.baseColorFactor[3]),
    ];
    const materialIndex = materials.length;
    const matJson: GltfMaterialJson = {
      name: m.name,
      pbrMetallicRoughness: {
        baseColorFactor,
        metallicFactor: clamp01(m.metallicFactor),
        roughnessFactor: clamp01(m.roughnessFactor),
      },
      ...(m.doubleSided ? { doubleSided: true } : {}),
      ...(baseColorFactor[3] < 0.999 ? { alphaMode: "BLEND" as const } : {}),
      ...(m.finish ? { extras: { finish: m.finish } } : {}),
    };
    materials.push(matJson);

    const meshIndex = gltfMeshes.length;
    gltfMeshes.push({
      name: mesh.name,
      primitives: [
        {
          attributes,
          indices: idxAccessor,
          material: materialIndex,
          mode: 4, // TRIANGLES
        },
      ],
    });

    const nodeIndex = nodes.length;
    nodes.push({
      name: mesh.name,
      mesh: meshIndex,
    });
    rootNodeIndices.push(nodeIndex);
  }

  const binPaddedLength = align4(binCursor);

  const gltfDoc = {
    asset: {
      version: "2.0",
      generator: "MutinyBIM Procedural GLB Builder",
    },
    scene: 0,
    scenes: [{ nodes: rootNodeIndices }],
    nodes,
    meshes: gltfMeshes,
    materials,
    accessors,
    bufferViews,
    buffers: binPaddedLength > 0 ? [{ byteLength: binPaddedLength }] : [],
  };

  const jsonBytes = new TextEncoder().encode(JSON.stringify(gltfDoc));
  const jsonPaddedLength = align4(jsonBytes.length);

  // 12-byte GLB header + 8-byte JSON header + JSON bytes + 8-byte BIN header + BIN bytes.
  const totalLength = 12 + 8 + jsonPaddedLength + 8 + binPaddedLength;
  const out = new Uint8Array(totalLength);
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);

  // Header
  view.setUint32(0, GLB_MAGIC, true);
  view.setUint32(4, GLB_VERSION, true);
  view.setUint32(8, totalLength, true);

  // JSON chunk
  let offset = 12;
  view.setUint32(offset, jsonPaddedLength, true);
  view.setUint32(offset + 4, GLB_CHUNK_JSON, true);
  offset += 8;
  out.set(jsonBytes, offset);
  for (let i = jsonBytes.length; i < jsonPaddedLength; i++) {
    out[offset + i] = 0x20; // ASCII space padding per glTF 2.0 spec
  }
  offset += jsonPaddedLength;

  // BIN chunk (zero-padded by Uint8Array initialization)
  view.setUint32(offset, binPaddedLength, true);
  view.setUint32(offset + 4, GLB_CHUNK_BIN, true);
  offset += 8;

  for (const seg of segments) {
    let cursor = offset + seg.byteOffset;
    if (seg.kind === "f32") {
      const f32 = seg.data as Float32Array;
      for (let j = 0; j < f32.length; j++) {
        view.setFloat32(cursor, f32[j] ?? 0, true);
        cursor += 4;
      }
    } else {
      const u32 = seg.data as Uint32Array;
      for (let j = 0; j < u32.length; j++) {
        view.setUint32(cursor, u32[j] ?? 0, true);
        cursor += 4;
      }
    }
  }

  return out;
}

/** Pure, environment-agnostic base64 encoder safe for arbitrarily large buffers. */
function encodeBase64(bytes: Uint8Array): string {
  const len = bytes.length;
  const chunks: string[] = [];
  let i = 0;
  while (i + 2 < len) {
    const b0 = bytes[i] ?? 0;
    const b1 = bytes[i + 1] ?? 0;
    const b2 = bytes[i + 2] ?? 0;
    const triplet = (b0 << 16) | (b1 << 8) | b2;
    chunks.push(
      BASE64_ALPHABET[(triplet >>> 18) & 0x3f] ?? "",
      BASE64_ALPHABET[(triplet >>> 12) & 0x3f] ?? "",
      BASE64_ALPHABET[(triplet >>> 6) & 0x3f] ?? "",
      BASE64_ALPHABET[triplet & 0x3f] ?? "",
    );
    i += 3;
  }
  const rem = len - i;
  if (rem === 1) {
    const b0 = bytes[i] ?? 0;
    chunks.push(
      BASE64_ALPHABET[(b0 >>> 2) & 0x3f] ?? "",
      BASE64_ALPHABET[(b0 & 0x03) << 4] ?? "",
      "==",
    );
  } else if (rem === 2) {
    const b0 = bytes[i] ?? 0;
    const b1 = bytes[i + 1] ?? 0;
    const pair = (b0 << 8) | b1;
    chunks.push(
      BASE64_ALPHABET[(pair >>> 10) & 0x3f] ?? "",
      BASE64_ALPHABET[(pair >>> 4) & 0x3f] ?? "",
      BASE64_ALPHABET[(pair & 0x0f) << 2] ?? "",
      "=",
    );
  }
  return chunks.join("");
}

/** Pure, environment-agnostic base64 decoder returning a tightly sized ArrayBuffer. */
function decodeBase64ToArrayBuffer(base64: string): ArrayBuffer {
  const clean = base64.replace(/=+$/, "");
  const outLen = Math.floor((clean.length * 3) / 4);
  const bytes = new Uint8Array(outLen);
  let outIdx = 0;
  let buffer = 0;
  let bits = 0;
  for (let i = 0; i < clean.length; i++) {
    const character = clean.charCodeAt(i);
    const code = BASE64_DECODE[character];
    if (code === undefined || code < 0) continue;
    buffer = (buffer << 6) | code;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      if (outIdx < outLen) {
        bytes[outIdx] = (buffer >>> bits) & 0xff;
        outIdx += 1;
      }
    }
  }
  return bytes.buffer;
}

/**
 * Encode a binary `.glb` buffer as a `data:model/gltf-binary;base64,...` URI.
 * Works identically in Node and browser runtimes.
 */
export function glbToDataUri(bytes: Uint8Array): string {
  return `${DATA_GLB_PREFIX}${encodeBase64(bytes)}`;
}

const MATERIAL_TEXTURE_SLOTS = [
  "map",
  "normalMap",
  "roughnessMap",
  "metalnessMap",
  "aoMap",
  "emissiveMap",
  "bumpMap",
  "alphaMap",
  "lightMap",
  "envMap",
  "clearcoatMap",
  "clearcoatNormalMap",
  "clearcoatRoughnessMap",
  "sheenColorMap",
  "sheenRoughnessMap",
  "transmissionMap",
  "thicknessMap",
] as const;

function disposeMaterialWithTextures(
  material: THREE.Material,
  disposedTextures: Set<THREE.Texture>,
): void {
  for (const slot of MATERIAL_TEXTURE_SLOTS) {
    const tex: unknown = Reflect.get(material, slot);
    if (isTexture(tex) && !disposedTextures.has(tex)) {
      disposedTextures.add(tex);
      tex.dispose();
    }
  }
  material.dispose();
}

function disposeSceneResources(scene: THREE.Object3D): void {
  const disposedGeos = new Set<THREE.BufferGeometry>();
  const disposedMats = new Set<THREE.Material>();
  const disposedTextures = new Set<THREE.Texture>();

  scene.traverse((obj) => {
    if (isMesh(obj)) {
      if (!disposedGeos.has(obj.geometry)) {
        disposedGeos.add(obj.geometry);
        obj.geometry.dispose();
      }
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const mat of mats) {
        if (isMaterial(mat) && !disposedMats.has(mat)) {
          disposedMats.add(mat);
          disposeMaterialWithTextures(mat, disposedTextures);
        }
      }
    }
  });
}

/** Each file's shapes laid at real size, by the scale they are drawn at. A shape goes when the file's own does. */
const laidShapes = new WeakMap<THREE.BufferGeometry, Map<number, THREE.BufferGeometry>>();

function laidShape(geometry: THREE.BufferGeometry, scale: number): THREE.BufferGeometry {
  let byScale = laidShapes.get(geometry);
  if (!byScale) {
    const made = byScale = new Map<number, THREE.BufferGeometry>();
    laidShapes.set(geometry, made);
    geometry.addEventListener("dispose", () => {
      for (const shape of made.values()) shape.dispose();
      made.clear();
    });
  }
  let shape = byScale.get(scale);
  if (!shape) byScale.set(scale, shape = laidAtRealSize(geometry, scale));
  return shape;
}

type MeshMaterial = THREE.Mesh["material"];

/** What a mesh of a file is drawn with: its own look, the material it names, or one for the whole part. */
function dressed({ geometry, material }: THREE.Mesh, scale: number, override?: THREE.Material, finishById?: FinishById): [THREE.BufferGeometry, MeshMaterial] {
  if (override) return [geometry, override];
  const id: unknown = isMaterial(material) ? material.userData.finish : undefined;
  const finish = typeof id === "string" ? finishById?.(id) : undefined;
  return finish ? [laidShape(geometry, scale), finish] : [geometry, material];
}

/** One mesh of a file, for whoever draws many copies of it at once. */
export interface FileMesh {
  readonly triangles: number;
  /** Where it is in the file. */
  readonly place: THREE.Matrix4;
  /** Its shape and material on a part that is drawn at `scale`. The first time at a scale costs its triangles. */
  look(scale: number, override?: THREE.Material, finishById?: FinishById): [THREE.BufferGeometry, MeshMaterial];
}

/** The meshes of a file. Null for one that moves its own shape, which copies can't share. */
export function meshesOfFile(scene: THREE.Group): FileMesh[] | null {
  scene.updateMatrixWorld(true);
  const meshes: FileMesh[] = [];
  let bends = false;
  scene.traverse((mesh) => {
    if (!isMesh(mesh)) return;
    if ("isSkinnedMesh" in mesh || "isInstancedMesh" in mesh || mesh.morphTargetInfluences?.length) bends = true;
    const { geometry } = mesh;
    meshes.push({
      triangles: Math.floor((geometry.index ?? geometry.getAttribute("position")).count / 3), place: mesh.matrixWorld.clone(),
      look: (scale, override, finishById) => dressed(mesh, scale, override, finishById),
    });
  });
  return bends ? null : meshes;
}

function attachClonedAsset(
  holder: THREE.Group,
  prototypeScene: THREE.Group,
  elementId: string,
  asset: PartVisualAsset,
  overrideMaterial?: THREE.Material,
  finishById?: FinishById,
): void {
  const inner = new THREE.Group();
  inner.name = "visual-asset-frame";
  inner.userData.elementId = elementId;

  placeInPart(inner, asset);

  const clone = prototypeScene.clone(true);
  clone.traverse((obj) => {
    obj.userData.elementId = elementId;
    if (isMesh(obj)) {
      obj.castShadow = true;
      obj.receiveShadow = true;
      [obj.geometry, obj.material] = dressed(obj, inner.scale.x, overrideMaterial, finishById);
    }
  });

  inner.add(clone);
  holder.add(inner);
}

/** Where the files of detailed looks come from, as the host has it. */
export interface VisualFiles {
  /** Whether the model has a record of a file with this digest now. Asked often, so it only looks. */
  has(digest: string): boolean;
  /** That file, or null when it can't be had here. Checked before it is drawn. */
  read(digest: string): Promise<Uint8Array | null>;
  /** Never ask any address for one: only what is kept with the model, or written into it, is drawn. For someone who didn't choose what the model names. */
  readonly keptOnly?: boolean;
}

/**
 * Asynchronous glTF / GLB visual asset loader with an LRU scene cache (bounded
 * to 48 entries beside those being drawn, with full GPU geometry, material, and texture disposal) and
 * seamless element picking metadata stamping.
 */
export class VisualAssetManager {
  private readonly loader = new GLTFLoader();
  private dracoLoader: DRACOLoader | null = null;
  private ktx2Loader: KTX2Loader | null = null;
  private readonly cache = new Map<string, THREE.Group>();
  /** Both by where the file comes from (`lookSource`). */
  private readonly inflight = new Map<string, Promise<THREE.Group | "failed" | null>>();
  /** What stands on each file. A drawn file is not dropped: disposing it would only send it to the card again, and nothing would free it after that. */
  private readonly holders = new Map<string, Set<THREE.Group>>();
  private trimPending = false;
  private readonly maxEntries: number;
  private disposed = false;
  /** Kept files are read one at a time: each may be 15 MB, and a server gives one person only so many at once. */
  private reading: Promise<unknown> = Promise.resolve();

  constructor(maxEntries = MAX_CACHED_ASSETS, decoderConfig?: VisualAssetDecoderConfig, private readonly files?: VisualFiles) {
    this.maxEntries = Math.max(1, Math.floor(maxEntries));
    this.loader.setCrossOrigin("anonymous");
    if (decoderConfig) {
      this.configureDecoders(undefined, decoderConfig);
    }
  }

  /**
   * Attach Draco geometry and KTX2 Basis-Universal texture decoders to the
   * underlying `GLTFLoader`. Both decoders load lazily only when a `.glb`
   * declares `KHR_draco_mesh_compression` or `KHR_texture_basisu`, adding zero
   * runtime overhead to uncompressed or procedural assets.
   */
  configureDecoders(renderer?: THREE.WebGLRenderer, config?: VisualAssetDecoderConfig): void {
    if (this.disposed) return;
    const dracoPath = config?.dracoDecoderPath ?? DEFAULT_DRACO_DECODER_PATH;
    if (!this.dracoLoader) {
      try {
        const draco = new DRACOLoader();
        draco.setDecoderPath(dracoPath);
        this.loader.setDRACOLoader(draco);
        this.dracoLoader = draco;
      } catch {
        this.dracoLoader = null;
      }
    } else if (config?.dracoDecoderPath) {
      this.dracoLoader.setDecoderPath(config.dracoDecoderPath);
    }

    const ktx2Path = config?.ktx2TranscoderPath ?? DEFAULT_KTX2_TRANSCODER_PATH;
    if (renderer) {
      try {
        if (!this.ktx2Loader) {
          const ktx2 = new KTX2Loader();
          ktx2.setTranscoderPath(ktx2Path);
          ktx2.detectSupport(renderer);
          this.loader.setKTX2Loader(ktx2);
          this.ktx2Loader = ktx2;
        } else {
          if (config?.ktx2TranscoderPath) this.ktx2Loader.setTranscoderPath(config.ktx2TranscoderPath);
          this.ktx2Loader.detectSupport(renderer);
        }
      } catch {
        // Headless or software WebGL without compressed texture extensions simply skips KTX2.
      }
    }
  }

  /** True when Draco mesh decompression is attached to the loader. */
  hasDracoDecoder(): boolean {
    return this.dracoLoader !== null;
  }

  /** True when KTX2 Basis-Universal texture transcoding is attached to the loader. */
  hasKtx2Decoder(): boolean {
    return this.ktx2Loader !== null;
  }

  /**
   * Mount a `PartVisualAsset` into `root` at `placement`, asynchronously
   * fetching or parsing the glTF/GLB asset if not already cached. Returns the
   * placement `THREE.Group` immediately; invokes `onLoaded` once child meshes
   * are attached.
   */
  mount(
    root: THREE.Group,
    elementId: string,
    asset: PartVisualAsset,
    placement: VisualAssetPlacement,
    onLoaded?: () => void,
    overrideMaterial?: THREE.Material,
    finishById?: FinishById,
  ): THREE.Group {
    const holder = new THREE.Group();
    holder.name = `visual-asset:${elementId}`;
    placeAsPart(holder, placement);
    holder.userData.elementId = elementId;
    root.add(holder);

    if (!this.mayLoad(asset)) return holder;

    let source = lookSource(asset, this.files);
    let attached: THREE.Group | null = null;
    let draw = 0;
    const use = (key: string): void => {
      if (source !== key) this.release(source, holder);
      source = key;
      const standing = this.holders.get(source) ?? new Set<THREE.Group>();
      standing.add(holder);
      this.holders.set(source, standing);
    };
    const add = (): void => {
      if (this.disposed) return;
      const current = ++draw;
      use(lookSource(asset, this.files));
      const show = (scene: THREE.Group | null): void => {
        if (this.disposed || current !== draw || !scene || scene === attached) return;
        holder.clear();
        attachClonedAsset(holder, scene, elementId, asset, overrideMaterial, finishById);
        attached = scene;
        onLoaded?.();
      };
      const cached = this.getCached(source);
      if (cached) show(cached);
      else {
        // A holder may be put back after its prototype has been evicted.
        if (attached) holder.clear();
        attached = null;
        void this.load(asset, (key) => {
          if (!this.disposed && current === draw) use(key);
        }).then(show);
      }
    };
    holder.addEventListener("removed", () => {
      draw++;
      this.release(source, holder);
    });
    holder.addEventListener("added", add);
    add();
    return holder;
  }

  /** The file of a look, loaded once however often it is asked for. Null when it can't be had. */
  file(asset: PartVisualAsset): Promise<THREE.Group | null> {
    if (!this.mayLoad(asset)) return Promise.resolve(null);
    return this.load(asset);
  }

  private mayLoad(asset: PartVisualAsset): boolean {
    return !this.disposed && (keptDigest(asset, this.files) !== null || SAFE_VISUAL_ASSET_URI_RE.test(asset.uri));
  }

  /** The kept file of a look, known to be the one its digest names and to hold everything it is drawn from. Null when none is kept. */
  private async keptFile(digest: string): Promise<ArrayBuffer | null> {
    const { files } = this;
    if (!files) return null;
    const read = this.reading.then(() => (this.disposed ? null : files.read(digest)));
    this.reading = read.catch(() => undefined);
    const bytes = await read;
    if (!bytes) return null;
    const why = await isStoredFile(digest, bytes) ? readVisualFile(digest, bytes) : "it isn't the one its digest names";
    if (typeof why === "string") throw new Error(`a kept 3D file can't be drawn: ${why}`);
    return bytes.slice().buffer;
  }

  /** Dispose all cached prototype scenes, decoder pools, and their GPU geometries, materials, and textures. */
  dispose(): void {
    this.disposed = true;
    this.inflight.clear();
    this.holders.clear();
    for (const scene of this.cache.values()) {
      disposeSceneResources(scene);
    }
    this.cache.clear();
    this.dracoLoader?.dispose();
    this.dracoLoader = null;
    this.ktx2Loader?.dispose();
    this.ktx2Loader = null;
  }

  private getCached(uri: string): THREE.Group | null {
    const existing = this.cache.get(uri);
    if (!existing) return null;
    // Touch LRU order.
    this.cache.delete(uri);
    this.cache.set(uri, existing);
    return existing;
  }

  private putCached(uri: string, scene: THREE.Group): void {
    if (this.disposed) {
      disposeSceneResources(scene);
      return;
    }
    const prev = this.cache.get(uri);
    if (prev && prev !== scene) {
      disposeSceneResources(prev);
    }
    this.cache.delete(uri);
    this.cache.set(uri, scene);

    this.trim(uri);
  }

  private release(source: string, holder: THREE.Group): void {
    const standing = this.holders.get(source);
    standing?.delete(holder);
    if (standing?.size === 0) this.holders.delete(source);
    if (this.trimPending || this.cache.size <= this.maxEntries) return;
    // A redraw removes the old holders before mounting the new ones, which may all be cache hits.
    this.trimPending = true;
    queueMicrotask(() => {
      this.trimPending = false;
      this.trim();
    });
  }

  private trim(keep?: string): void {
    for (const [oldest, evicted] of this.cache) {
      if (this.cache.size <= this.maxEntries) break;
      if (oldest === keep || this.holders.has(oldest)) continue;
      this.cache.delete(oldest);
      disposeSceneResources(evicted);
    }
  }

  /** The model's copy, or else what is at the address, for whoever may open it there. Null when neither can be had. */
  private async load(asset: PartVisualAsset, use?: (source: string) => void): Promise<THREE.Group | null> {
    const digest = keptDigest(asset, this.files);
    const kept = digest === null ? null : await this.once(digest, async () => {
      const file = await this.keptFile(digest);
      return file && this.parsed(file);
    });
    // A copy that is there and can't be drawn is no reason to ask an address.
    if (kept === null && digest !== null) use?.(asset.uri);
    const scene = kept ?? (this.disposed ? null : await this.once(asset.uri, () => this.fromAddress(asset.uri)));
    return this.disposed || scene === "failed" ? null : scene;
  }

  /** One file from one place, loaded once however many ask. */
  private once(source: string, read: () => Promise<THREE.Group | null>): Promise<THREE.Group | "failed" | null> {
    const cached = this.getCached(source);
    if (cached) return Promise.resolve(cached);
    const existing = this.inflight.get(source);
    if (existing) return existing;
    const promise = read().then((scene) => {
      if (scene) this.putCached(source, scene);
      return scene;
    }).catch((err: unknown) => {
      console.warn("[visual-assets] a part's 3D file could not be loaded, so its plain body shows", { file: source.slice(0, 160), why: err instanceof Error ? err.message : String(err) });
      return "failed" as const;
    }).finally(() => {
      this.inflight.delete(source);
    });
    this.inflight.set(source, promise);
    return promise;
  }

  private async fromAddress(uri: string): Promise<THREE.Group | null> {
    const { keptOnly = false } = this.files ?? {};
    if (uri.startsWith(DATA_GLB_PREFIX)) {
      const bytes = decodeBase64ToArrayBuffer(uri.slice(DATA_GLB_PREFIX.length));
      const why = keptOnly ? readVisualFile("", new Uint8Array(bytes)) : null;
      if (typeof why === "string") throw new Error(why);
      return this.parsed(bytes);
    }
    if (uri.startsWith(DATA_GLTF_PREFIX)) {
      const text = new TextDecoder().decode(decodeBase64ToArrayBuffer(uri.slice(DATA_GLTF_PREFIX.length)));
      if (keptOnly && outsideAddress(JSON.parse(text)) !== null) throw new Error("it is drawn from another file");
      return this.parsed(text);
    }
    if (keptOnly || !SAFE_VISUAL_ASSET_URI_RE.test(uri)) return null;
    return new Promise((resolve, reject) => { this.loader.load(uri, (gltf) => { resolve(gltf.scene); }, undefined, reject); });
  }

  private parsed(file: ArrayBuffer | string): Promise<THREE.Group> {
    return new Promise((resolve, reject) => { this.loader.parse(file, "", (gltf) => { resolve(gltf.scene); }, reject); });
  }
}
