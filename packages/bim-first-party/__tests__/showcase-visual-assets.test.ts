/**
 * @jest-environment node
 *
 * Validates all sculpted procedural glTF 2.0 binary (`.glb`) Showcase visual
 * assets and hero furniture `PartTypeDefinition` entries in
 * `packages/bim-first-party/src/seed/showcase-visual-assets.ts`.
 */
import { localBounds, partTypeDefinitionSchema, partTypeIssues, partVisualAssetSchema, resolveGeometry } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { showcaseCivilTypes } from "../src/seed/showcase-civil-parts";
import { SHOWCASE_PART_TYPES } from "../src/seed/showcase-parts";
import {
  hexToLinearRgba,
  ProceduralMeshBuilder,
  SHOWCASE_CAFE_ISLAND_VISUAL,
  SHOWCASE_COFFEE_TABLE,
  SHOWCASE_COFFEE_TABLE_VISUAL,
  SHOWCASE_CONF_TABLE_VISUAL,
  SHOWCASE_HERO_FURNITURE_TYPES,
  SHOWCASE_LOUNGE_ARMCHAIR,
  SHOWCASE_LOUNGE_ARMCHAIR_VISUAL,
  SHOWCASE_LOUNGE_SOFA,
  SHOWCASE_LOUNGE_SOFA_VISUAL,
  SHOWCASE_OLIVE_TREE,
  SHOWCASE_OLIVE_TREE_VISUAL,
  SHOWCASE_VISUAL_ASSET_BUILDERS,
  SHOWCASE_WORKTABLE_VISUAL,
} from "../src/seed/showcase-visual-assets";

installFirstPartyAddOns();

const GLB_MAGIC = 0x46546c67; // "glTF"
const GLB_CHUNK_JSON = 0x4e4f534a; // "JSON"
const GLB_CHUNK_BIN = 0x004e4942; // "BIN\0"
const DATA_GLB_PREFIX = "data:model/gltf-binary;base64,";
const MAX_GLB_BYTES = 40 * 1024;

interface ParsedGltfBufferView {
  readonly buffer: number;
  readonly byteOffset?: number;
  readonly byteLength: number;
  readonly target?: number;
}

interface ParsedGltfAccessor {
  readonly bufferView: number;
  readonly byteOffset?: number;
  readonly componentType: number;
  readonly count: number;
  readonly type: string;
  readonly min?: readonly number[];
  readonly max?: readonly number[];
}

interface ParsedGltfPrimitive {
  readonly attributes: Readonly<Record<string, number>>;
  readonly indices: number;
  readonly material: number;
  readonly mode?: number;
}

interface ParsedGltfMaterial {
  readonly name?: string;
  readonly extras?: { readonly finish?: string };
  readonly pbrMetallicRoughness?: {
    readonly baseColorFactor?: readonly number[];
    readonly metallicFactor?: number;
    readonly roughnessFactor?: number;
  };
  readonly emissiveFactor?: readonly number[];
}

interface ParsedGltfJson {
  readonly asset: { readonly version: string; readonly generator?: string };
  readonly scene?: number;
  readonly scenes?: ReadonlyArray<{ readonly nodes?: readonly number[] }>;
  readonly nodes?: ReadonlyArray<{ readonly name?: string; readonly mesh?: number }>;
  readonly meshes?: ReadonlyArray<{ readonly name?: string; readonly primitives: readonly ParsedGltfPrimitive[] }>;
  readonly materials?: readonly ParsedGltfMaterial[];
  readonly accessors?: readonly ParsedGltfAccessor[];
  readonly bufferViews?: readonly ParsedGltfBufferView[];
  readonly buffers?: ReadonlyArray<{ readonly byteLength: number }>;
}

interface DecodedGlb {
  readonly bytes: Uint8Array;
  readonly magic: number;
  readonly version: number;
  readonly declaredLength: number;
  readonly json: ParsedGltfJson;
  readonly bin: Uint8Array;
}

function decodeGlbDataUri(uri: string): DecodedGlb {
  expect(uri.startsWith(DATA_GLB_PREFIX)).toBe(true);
  const raw = Buffer.from(uri.slice(DATA_GLB_PREFIX.length), "base64");
  const bytes = new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
  expect(bytes.byteLength).toBeGreaterThanOrEqual(28);
  expect(bytes.byteLength % 4).toBe(0);

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = view.getUint32(0, true);
  const version = view.getUint32(4, true);
  const declaredLength = view.getUint32(8, true);

  const jsonLen = view.getUint32(12, true);
  const jsonType = view.getUint32(16, true);
  expect(jsonType).toBe(GLB_CHUNK_JSON);
  expect(jsonLen % 4).toBe(0);

  const jsonStart = 20;
  const jsonEnd = jsonStart + jsonLen;
  const jsonText = new TextDecoder().decode(bytes.subarray(jsonStart, jsonEnd)).trim();
  const json = JSON.parse(jsonText) as ParsedGltfJson;

  const binLen = view.getUint32(jsonEnd, true);
  const binType = view.getUint32(jsonEnd + 4, true);
  expect(binType).toBe(GLB_CHUNK_BIN);
  expect(binLen % 4).toBe(0);

  const binStart = jsonEnd + 8;
  expect(binStart + binLen).toBe(bytes.byteLength);
  const bin = bytes.subarray(binStart, binStart + binLen);

  return { bytes, magic, version, declaredLength, json, bin };
}

function inspectGlbGeometry(decoded: DecodedGlb): {
  readonly meshCount: number;
  readonly primitiveCount: number;
  readonly materialCount: number;
  readonly vertexCount: number;
  readonly triangleCount: number;
  readonly minY: number;
  readonly maxY: number;
} {
  const { json, bin } = decoded;
  const meshes = json.meshes ?? [];
  const materials = json.materials ?? [];
  const accessors = json.accessors ?? [];
  const bufferViews = json.bufferViews ?? [];
  const binView = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);

  let primitiveCount = 0;
  let vertexCount = 0;
  let triangleCount = 0;
  let minY = Infinity;
  let maxY = -Infinity;

  for (const mesh of meshes) {
    for (const prim of mesh.primitives) {
      primitiveCount += 1;
      expect(prim.material).toBeGreaterThanOrEqual(0);
      expect(prim.material).toBeLessThan(materials.length);

      const posAccIdx = prim.attributes.POSITION;
      const nrmAccIdx = prim.attributes.NORMAL;
      expect(posAccIdx).toBeDefined();
      expect(nrmAccIdx).toBeDefined();

      const posAcc = accessors[posAccIdx!]!;
      const nrmAcc = accessors[nrmAccIdx!]!;
      const idxAcc = accessors[prim.indices]!;

      expect(posAcc.type).toBe("VEC3");
      expect(posAcc.componentType).toBe(5126);
      expect(posAcc.count).toBeGreaterThanOrEqual(3);
      expect(posAcc.min).toHaveLength(3);
      expect(posAcc.max).toHaveLength(3);

      expect(nrmAcc.type).toBe("VEC3");
      expect(nrmAcc.componentType).toBe(5126);
      expect(nrmAcc.count).toBe(posAcc.count);

      expect(idxAcc.type).toBe("SCALAR");
      expect([5123, 5125]).toContain(idxAcc.componentType);
      expect(idxAcc.count).toBeGreaterThanOrEqual(3);
      expect(idxAcc.count % 3).toBe(0);

      // Verify every vertex position is finite and matches accessor bounds
      const posBv = bufferViews[posAcc.bufferView]!;
      const posOffset = (posBv.byteOffset ?? 0) + (posAcc.byteOffset ?? 0);
      expect(posOffset % 4).toBe(0);
      for (let i = 0; i < posAcc.count; i++) {
        const x = binView.getFloat32(posOffset + i * 12, true);
        const y = binView.getFloat32(posOffset + i * 12 + 4, true);
        const z = binView.getFloat32(posOffset + i * 12 + 8, true);
        expect(Number.isFinite(x)).toBe(true);
        expect(Number.isFinite(y)).toBe(true);
        expect(Number.isFinite(z)).toBe(true);
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }

      // Verify every vertex normal is finite and unit length
      const nrmBv = bufferViews[nrmAcc.bufferView]!;
      const nrmOffset = (nrmBv.byteOffset ?? 0) + (nrmAcc.byteOffset ?? 0);
      expect(nrmOffset % 4).toBe(0);
      for (let i = 0; i < nrmAcc.count; i++) {
        const nx = binView.getFloat32(nrmOffset + i * 12, true);
        const ny = binView.getFloat32(nrmOffset + i * 12 + 4, true);
        const nz = binView.getFloat32(nrmOffset + i * 12 + 8, true);
        expect(Number.isFinite(nx)).toBe(true);
        expect(Number.isFinite(ny)).toBe(true);
        expect(Number.isFinite(nz)).toBe(true);
        expect(Math.hypot(nx, ny, nz)).toBeCloseTo(1, 2);
      }

      // Verify every triangle index is within [0, posAcc.count)
      const idxBv = bufferViews[idxAcc.bufferView]!;
      const idxOffset = (idxBv.byteOffset ?? 0) + (idxAcc.byteOffset ?? 0);
      const isU16 = idxAcc.componentType === 5123;
      for (let i = 0; i < idxAcc.count; i++) {
        const vi = isU16 ? binView.getUint16(idxOffset + i * 2, true) : binView.getUint32(idxOffset + i * 4, true);
        expect(vi).toBeGreaterThanOrEqual(0);
        expect(vi).toBeLessThan(posAcc.count);
      }

      vertexCount += posAcc.count;
      triangleCount += idxAcc.count / 3;
    }
  }

  return {
    meshCount: meshes.length,
    primitiveCount,
    materialCount: materials.length,
    vertexCount,
    triangleCount,
    minY,
    maxY,
  };
}

describe("showcase-visual-assets", () => {
  const allBuilders: ReadonlyArray<readonly [string, () => ReturnType<typeof SHOWCASE_WORKTABLE_VISUAL>, number]> = [
    ["SHOWCASE_WORKTABLE_VISUAL", SHOWCASE_WORKTABLE_VISUAL, 3],
    ["SHOWCASE_CAFE_ISLAND_VISUAL", SHOWCASE_CAFE_ISLAND_VISUAL, 3],
    ["SHOWCASE_CONF_TABLE_VISUAL", SHOWCASE_CONF_TABLE_VISUAL, 4],
    ["SHOWCASE_LOUNGE_SOFA_VISUAL", SHOWCASE_LOUNGE_SOFA_VISUAL, 3],
    ["SHOWCASE_LOUNGE_ARMCHAIR_VISUAL", SHOWCASE_LOUNGE_ARMCHAIR_VISUAL, 3],
    ["SHOWCASE_COFFEE_TABLE_VISUAL", SHOWCASE_COFFEE_TABLE_VISUAL, 3],
    ["SHOWCASE_OLIVE_TREE_VISUAL", SHOWCASE_OLIVE_TREE_VISUAL, 5],
  ];

  it("exposes all 7 memoized builders in SHOWCASE_VISUAL_ASSET_BUILDERS", () => {
    expect(Object.keys(SHOWCASE_VISUAL_ASSET_BUILDERS)).toHaveLength(7);
  });

  it.each(allBuilders)(
    "%s decodes to a compact, valid, multi-material glTF 2.0 binary (< 40 KB) with finite vertices & unit normals",
    (_name, buildAsset, minMaterials) => {
      const asset = buildAsset();
      expect(partVisualAssetSchema.parse(asset)).toEqual(asset);
      expect(asset.format).toBe("glb");

      const decoded = decodeGlbDataUri(asset.uri);
      expect(decoded.magic).toBe(GLB_MAGIC);
      expect(decoded.version).toBe(2);
      expect(decoded.declaredLength).toBe(decoded.bytes.byteLength);
      expect(decoded.bytes.byteLength).toBeGreaterThan(2048);
      expect(decoded.bytes.byteLength).toBeLessThan(MAX_GLB_BYTES);
      expect(decoded.json.asset.version).toBe("2.0");
      expect(decoded.json.buffers?.[0]?.byteLength).toBe(decoded.bin.byteLength);

      const stats = inspectGlbGeometry(decoded);
      expect(stats.meshCount).toBeGreaterThan(0);
      expect(stats.primitiveCount).toBeGreaterThanOrEqual(minMaterials);
      expect(stats.materialCount).toBeGreaterThanOrEqual(minMaterials);
      expect(stats.vertexCount).toBeGreaterThan(50);
      expect(stats.triangleCount).toBeGreaterThan(50);

      // Upright glTF Y-up metres sitting cleanly on/near the floor (y >= 0)
      expect(stats.minY).toBeGreaterThanOrEqual(-0.02);
      expect(stats.maxY).toBeGreaterThan(0.35);

      for (const mat of decoded.json.materials ?? []) {
        expect(typeof mat.name).toBe("string");
        expect((mat.name ?? "").length).toBeGreaterThan(0);
        const pbr = mat.pbrMetallicRoughness;
        expect(pbr).toBeDefined();
        expect(pbr?.baseColorFactor).toHaveLength(4);
        for (const c of pbr?.baseColorFactor ?? []) {
          expect(c).toBeGreaterThanOrEqual(0);
          expect(c).toBeLessThanOrEqual(1);
        }
        expect(pbr?.metallicFactor).toBeGreaterThanOrEqual(0);
        expect(pbr?.metallicFactor).toBeLessThanOrEqual(1);
        expect(pbr?.roughnessFactor).toBeGreaterThanOrEqual(0);
        expect(pbr?.roughnessFactor).toBeLessThanOrEqual(1);
      }
    },
  );

  it("memoizes every visual asset builder so repeated calls return the cached reference in O(1)", () => {
    for (const [, buildAsset] of allBuilders) {
      const first = buildAsset();
      const second = buildAsset();
      expect(second).toBe(first);
      expect(second.uri).toBe(first.uri);
    }
  });

  it("includes PBR emissive accents on architectural power grommets (worktable & conference table)", () => {
    for (const buildAsset of [SHOWCASE_WORKTABLE_VISUAL, SHOWCASE_CONF_TABLE_VISUAL]) {
      const decoded = decodeGlbDataUri(buildAsset().uri);
      const emissiveMats = (decoded.json.materials ?? []).filter(
        (m) => Array.isArray(m.emissiveFactor) && m.emissiveFactor.some((v) => v > 0),
      );
      expect(emissiveMats.length).toBeGreaterThanOrEqual(1);
    }
  });

  it("validates all 4 hero PartTypeDefinitions against partTypeDefinitionSchema and partTypeIssues", () => {
    expect(SHOWCASE_HERO_FURNITURE_TYPES).toEqual([
      SHOWCASE_LOUNGE_SOFA,
      SHOWCASE_LOUNGE_ARMCHAIR,
      SHOWCASE_COFFEE_TABLE,
      SHOWCASE_OLIVE_TREE,
    ]);

    const ids = new Set<string>();
    for (const entry of SHOWCASE_HERO_FURNITURE_TYPES) {
      expect(ids.has(entry.id)).toBe(false);
      ids.add(entry.id);

      const parsed = partTypeDefinitionSchema.parse(entry.definition);
      expect(partTypeIssues(parsed)).toEqual([]);

      // Multi-material parametric geometry for 2D plans, bounds, and clash detection
      expect(parsed.geometry.length).toBeGreaterThanOrEqual(4);
      const materials = new Set(parsed.geometry.map((p) => p.material).filter(Boolean));
      expect(materials.size).toBeGreaterThanOrEqual(2);

      // Architectural 2D plan symbol graphics
      expect(parsed.symbol.length).toBeGreaterThanOrEqual(4);

      // Attached memoized sculpted GLB visual asset
      expect(parsed.visualAsset).toBeDefined();
      expect(parsed.visualAsset?.format).toBe("glb");
      expect(parsed.visualAsset?.uri.startsWith(DATA_GLB_PREFIX)).toBe(true);
    }

    expect(SHOWCASE_LOUNGE_SOFA.definition.visualAsset?.uri).toBe(SHOWCASE_LOUNGE_SOFA_VISUAL().uri);
    expect(SHOWCASE_LOUNGE_ARMCHAIR.definition.visualAsset?.uri).toBe(SHOWCASE_LOUNGE_ARMCHAIR_VISUAL().uri);
    expect(SHOWCASE_COFFEE_TABLE.definition.visualAsset?.uri).toBe(SHOWCASE_COFFEE_TABLE_VISUAL().uri);
    expect(SHOWCASE_OLIVE_TREE.definition.visualAsset?.uri).toBe(SHOWCASE_OLIVE_TREE_VISUAL().uri);
  });

  // Someone who walks up to a part sees its file take the place of the body that the drawings and quantities show.
  const furnished = [...SHOWCASE_PART_TYPES.map(({ id, definition }) => [id, definition] as const), ...showcaseCivilTypes().map(({ typeId, definition }) => [typeId, definition] as const)]
    .filter(([, definition]) => definition.visualAsset);
  // A plant's body is a stem and drums, and its file has the leaves.
  const leafy = ({ geometry, visualAsset }: (typeof furnished)[number][1]) =>
    [...geometry.map((p) => p.material), ...(decodeGlbDataUri(visualAsset?.uri ?? "").json.materials ?? []).map((m) => m.extras?.finish)].some((id) => id?.includes("foliage"));

  it.each(furnished.filter(([, definition]) => !leafy(definition)))("%s has a file as large as its drawn body, in its main finish", (_id, definition) => {
    const { json } = decodeGlbDataUri(definition.visualAsset?.uri ?? "");
    const body = localBounds(resolveGeometry(definition));
    const spans = (json.meshes ?? []).flatMap(({ primitives }) => primitives.map((p) => json.accessors?.[p.attributes.POSITION ?? -1]));
    // The file has Y up and meters.
    const [x, y, z] = [0, 1, 2].map((axis) => [Math.min(...spans.map((a) => a?.min?.[axis] ?? NaN)) * 1000, Math.max(...spans.map((a) => a?.max?.[axis] ?? NaN)) * 1000]) as [number, number][];
    const file = { min: [x?.[0], -(z?.[1] ?? NaN), y?.[0]], max: [x?.[1], -(z?.[0] ?? NaN), y?.[1]] };
    for (const axis of [0, 1, 2] as const) {
      expect(Math.abs((file.min[axis] ?? NaN) - body.min[axis])).toBeLessThan(60);
      expect(Math.abs((file.max[axis] ?? NaN) - body.max[axis])).toBeLessThan(60);
    }
    expect((json.materials ?? []).map((m) => m.extras?.finish)).toContain(definition.typeValues.material_id);
  });

  it("converts sRGB hex colors to linear glTF RGBA accurately and builds valid custom procedural meshes", () => {
    expect(hexToLinearRgba("#ffffff")).toEqual([1, 1, 1, 1]);
    expect(hexToLinearRgba("#000000")).toEqual([0, 0, 0, 1]);
    const midGrey = hexToLinearRgba("#808080");
    expect(midGrey[0]).toBeGreaterThan(0.2);
    expect(midGrey[0]).toBeLessThan(0.23);

    const mat = {
      name: "test_mat",
      baseColorFactor: hexToLinearRgba("#c5a25b"),
      metallicFactor: 0.9,
      roughnessFactor: 0.25,
    } as const;
    const builder = new ProceduralMeshBuilder()
      .addBox(mat, 0, 0, 50, 100, 100, 100)
      .addChamferedBox(mat, 200, 0, 50, 120, 120, 100, 12, 1)
      .addRoundedCushion(mat, 400, 0, 80, 160, 160, 80, { roundness: 20, crownMm: 10, bevelSteps: 2, tiltDegX: 10 })
      .addLathe(mat, 600, 0, 0, [[60, 0], [80, 100], [50, 200]], { radialSegments: 12, fluteCount: 6, fluteDepthMm: 3 })
      .addTaperedCylinder(mat, [800, 0, 0], [820, 10, 250], 20, 10, 8, true)
      .addBeveledExtrusion(mat, [[-80, -40], [80, -40], [80, 40], [-80, 40]], 0, 40, 6)
      .addOrganicFoliageCluster(mat, 1000, 0, 300, 90, 85, 75, 2.5);

    const glb = builder.toGlb("test_primitives");
    const view = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
    expect(view.getUint32(0, true)).toBe(GLB_MAGIC);
    expect(view.getUint32(4, true)).toBe(2);
    expect(view.getUint32(8, true)).toBe(glb.byteLength);
  });
});
