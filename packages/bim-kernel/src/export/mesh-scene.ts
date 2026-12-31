import { asCeiling } from "../ceilings/read";
import { rectangularBeamPrism, rolledBeamMesh } from "../elements/beam-prism";
import { columnSolidBlocks } from "../elements/column-prism";
import { beamSectionMesh, columnSectionHolePlan, columnSectionPlan, uprightSectionMesh } from "../elements/member-section";
import { BUILDING_ROLE } from "../drawing/solids";
import { componentBaseMm, flatFinishSkin, storedComponentHeightMm } from "../elements/component-box";
import { perp, srgbToLinear, sub, tiltedZ, unit, type Tilt } from "../geometry";
import { listWords } from "../graph/names";
import { hostSolidBlocks } from "../hosting/voids";
import { classSolidsOf, hasClassSolids, type ClassSolidPart } from "../kinds/class-solids-point";
import { kindRowOf } from "../kinds/rows";
import { loadPointPosition } from "../load-points/model";
import { instanceMaterial, materialIn, parseHexColor, resolveElementMaterialUvTransform } from "../materials/registry";
import { networkSurfaceName, elementSurfaceGroup, elementSurfaces, surfaceGroupOfClassPart, surfaceGroupOfShape, surfaceLook, shapeMaterial, type Surface, type SurfaceGroup, type SurfacePiece } from "../materials/surface";
import { isIdentityMaterialUvTransform, type MaterialDef, type MaterialUvTransform } from "../materials/contract";
import { isPartMaterialRef } from "../materials/part-materials";
import { partMaterialMeshes, partMesh, partModelReady } from "../part-model/engine";
import type { PhaseStanding } from "../organization/standing";
import { fileShapesLoaded } from "../part-model/bodies";
import { withModelPacks } from "../packs/scope";
import type { DetailLevel } from "../part-model/schema";
import { mountedPositions } from "../part-mount";
import { lyingMesh } from "../part-lying";
import { placedGeometry, placedIntakePrimitives } from "../part-placed";
import { partVisual } from "../part-visual";
import { localBounds, partToWorld, resolveGeometry, type ResolvedPrimitive } from "../parts";
import { cleanRing2, mergeHolesIntoRing, signedArea2, triangulatePolygon2 } from "../drawing/cap-triangles";
import { organizationStanding } from "../drawing/view-visibility";
import { visibleViewLevelElements } from "../drawing/views";
import { elementFloorMm } from "../view3d";
import { ceilingBody, slabBody, slabEdgeBodies, type EdgeThickeningBody } from "../drawing/layer-bodies";
import { geometryAt } from "../math/geometry-index";
import { wallBodyProfile } from "../placement/surface-bind";
import { columnVerticalSpan } from "../placement/top-tie";
import { activeClassRegistry } from "../registry";
import { tessellateSweptDisk } from "../math/swept-disk";
import type { KindSolidShape } from "../registry/kind-row-faces";
import { faceOpeningMesh } from "../routing/fittings/face-openings";
import { cutsStraightEnd, drawsLibraryBody, fittingBody, joinsOvalSaddle, loftRim, segmentRings, straightPiece, widthAxisFor, type Ring } from "../routing/fittings/geometry";
import { flexRings } from "../routing/flex";
import { add3, dot3, flatOvalSection, len3, p3, scale3, sub3, unit3 } from "../routing/geometry";
import { drawnWidth } from "../routing/pipe/geometry";
import { sizeHeight } from "../routing/rules";
import { isFaceConnection } from "../routing/topology";
import { serviceById } from "../services/registry";
import type { MepSystem, RunPoint, RunSize } from "../routing/types";
import { elementValues } from "../store";
import { levelOf } from "../fields/providers/level-room";
import { wholePlates, type UprightBlock } from "../placement/join-pieces";
import type { BimElement, ElementId, ModelState, PartInstance, PartTypeElement, Vec2 } from "../types";
import { firstCoarseFloat32Coordinate, UNIT_SCALE_FROM_MM } from "./mesh-coordinates";
import { meshIdSample, type MeshExclusion, type MeshSceneFacts } from "./mesh-manifest";
import type { ExportScope, ExportSkippedKind } from "./target-point";

/**
 * High-detail 3D mesh scene extraction for model, level, element, and part-type
 * exports (`glb`, `obj`, `stl`, and add-on 3D targets).
 *
 * World coordinates are millimetres, right-handed Z-up. Every node carries
 * outward-facing triangles with flat normals on planar faces and smooth or
 * angle-creased normals on curved surfaces, plus a resolved PBR material.
 */

export type ExportDetail = DetailLevel;
export type ExportUnit = "m" | "mm" | "in" | "ft";

export interface ExportMeshOptions {
  /** Tessellation detail: `"fine"` (default, 32 radial segments + fine solid meshes), `"medium"` (20), or `"coarse"` (12). */
  readonly detail?: ExportDetail;
  /**
   * Shift the exported scene so its horizontal center sits at `(0, 0)` and its
   * lowest point rests on `z = 0`. Defaults to `true` when exporting a single
   * element or part type, and `false` for multi-element, level, or full-model exports.
   */
  readonly centerAtOrigin?: boolean;
  /** Dihedral crease threshold in degrees for smoothing triangulated meshes (default 38°). */
  readonly creaseAngleDeg?: number;
  /**
   * Explicit floating-origin shift `[ox, oy, oz]` in mm subtracted in float64 before writing
   * `Float32Array` vertex buffers, preventing 32-bit float jitter at km-scale OSGB36/UTM coordinates.
   */
  readonly originShiftMm?: readonly [number, number, number];
  /**
   * When set and neither `centerAtOrigin` nor `originShiftMm` is given, automatically rebase
   * to the scene horizontal center (in float64) whenever `hypot(cx, cy) > autoRebaseThresholdMm`.
   */
  readonly autoRebaseThresholdMm?: number;
}

export interface ExportMaterial {
  readonly id: string;
  readonly name: string;
  /** Linear RGBA in [0, 1] per glTF 2.0 `baseColorFactor`. */
  readonly baseColorFactor: readonly [number, number, number, number];
  /** Original sRGB hex `#rrggbb`. */
  readonly hexColor: string;
  readonly metallicFactor: number;
  readonly roughnessFactor: number;
  readonly doubleSided: boolean;
  readonly alphaMode: "OPAQUE" | "BLEND";
  /**
   * Linear RGB self-illumination per glTF 2.0 `emissiveFactor`, each in [0, 1],
   * from the material's `emissive` hex. An `emissiveIntensity` below 1 is folded
   * in here. Absent for a material that gives off no light.
   */
  readonly emissiveFactor?: readonly [number, number, number];
  /**
   * The material's `emissiveIntensity` when it is above 1: the multiplier on
   * `emissiveFactor` that glTF's `KHR_materials_emissive_strength` carries.
   * Absent at 1 or below.
   */
  readonly emissiveStrength?: number;
  /** Optical properties of the resolved finish, used by presentation renders. */
  readonly ior?: number;
  readonly transmission?: number;
  /** The material id a Realistic view draws in its place, at its real size. Written to a glTF file as `extras.finish`. */
  readonly finish?: string;
  /** Opt-in repeatable scan. The albedo is a material key, never a request to load a file. */
  readonly scan?: {
    readonly albedo: string;
    readonly widthMm: number;
    readonly heightMm: number;
    readonly rotationDeg: number | null;
    readonly uv: MaterialUvTransform;
    readonly average: readonly [number, number, number];
  };
}

export interface ExportMaterialGroup {
  readonly materialIndex: number;
  readonly vertexStart: number;
  readonly vertexCount: number;
  readonly indexStart: number;
  readonly indexCount: number;
}

export interface ExportMeshNode {
  readonly id: string;
  readonly name: string;
  readonly kind: string;
  readonly materialIndex: number;
  /** Contiguous, disjoint ranges when surfaces of one element have different finishes. */
  readonly materialGroups?: readonly ExportMaterialGroup[];
  /** Vertex positions in millimetres (Z-up, right-handed), length = vertexCount * 3. */
  readonly positions: Float32Array | Float64Array;
  /** Unit vertex normals matching `positions`, length = vertexCount * 3. */
  readonly normals: Float32Array;
  /** Triangle vertex indices (counter-clockwise outward winding), length = triangleCount * 3. */
  readonly indices: Uint32Array;
}

export interface ExportSkippedCounts {
  /** Planned parts skipped on purpose (not yet placed as built geometry). */
  readonly planned: number;
  /** Physical or explicitly requested elements whose type or definition produced no 3D mesh. */
  readonly noGeometry: number;
  /** Add-on / extension elements skipped because no 3D geometry provider is registered for their kind. */
  readonly noProvider: number;
  /** Sorted unique element kinds counted under `noProvider`. */
  readonly noProviderKinds: readonly string[];
}

export interface ExportMeshScene {
  readonly nodes: readonly ExportMeshNode[];
  readonly materials: readonly ExportMaterial[];
  readonly warnings: readonly string[];
  readonly skipped: ExportSkippedCounts;
  readonly boundsMm: { readonly min: readonly [number, number, number]; readonly max: readonly [number, number, number] } | null;
  readonly triangleCount: number;
  readonly vertexCount: number;
  readonly centered: boolean;
}

export interface MeshSceneApproximation {
  readonly elementId: string;
  readonly kind: string;
  readonly why: string;
}

export interface CollectedExportMeshScene extends ExportMeshScene {
  readonly facts: MeshSceneFacts;
  readonly skippedKinds: readonly ExportSkippedKind[];
  readonly approximated: readonly MeshSceneApproximation[];
}

const DEFAULT_WALL_HEIGHT_MM = 10 * 304.8;
const RADIAL_SEGMENTS: Readonly<Record<ExportDetail, number>> = { fine: 32, medium: 20, coarse: 12 };

const cross3 = (a: RunPoint, b: RunPoint): RunPoint => p3(a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x);
const lift = (p: RunPoint, dz: number): RunPoint => p3(p.x, p.y, p.z + dz);

function radialSegmentsFor(detail: ExportDetail): number {
  return RADIAL_SEGMENTS[detail];
}

function hexToLinearRgb(hex: string): [number, number, number] {
  const n = parseHexColor(hex);
  if (n === null) return [0.68, 0.71, 0.75];
  const r = ((n >> 16) & 0xff) / 255;
  const g = ((n >> 8) & 0xff) / 255;
  const b = (n & 0xff) / 255;
  return [srgbToLinear(r), srgbToLinear(g), srgbToLinear(b)];
}

function clamp01(value: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.max(0, Math.min(1, value));
}

type ExportEmission = Pick<ExportMaterial, "emissiveFactor" | "emissiveStrength">;

/**
 * A material's light as glTF carries it, matching the 3D viewer
 * (`emissive` colour times `emissiveIntensity`, default 1): the colour in
 * linear RGB as `emissiveFactor`, an intensity below 1 folded into that
 * factor, and one above 1 kept as `emissiveStrength`. Nothing when the
 * material has no valid `emissive`, or no light (black, or intensity 0).
 */
function emissionOf(mat: Pick<MaterialDef, "emissive" | "emissiveIntensity">): ExportEmission {
  if (mat.emissive === undefined || parseHexColor(mat.emissive) === null) return {};
  const raw = mat.emissiveIntensity ?? 1;
  const intensity = Number.isFinite(raw) && raw > 0 ? raw : 0;
  const scale = Math.min(intensity, 1);
  const [r, g, b] = hexToLinearRgb(mat.emissive);
  const factor: [number, number, number] = [r * scale, g * scale, b * scale];
  if (Math.max(...factor) <= 0) return {};
  return { emissiveFactor: factor, ...(intensity > 1 ? { emissiveStrength: intensity } : {}) };
}

function levelElevation(model: ModelState, levelId: string | undefined): number {
  if (!levelId) return 0;
  const level = model.elements[levelId];
  return level?.kind === "level" ? level.elevationMm : 0;
}

function elementDisplayName(model: ModelState, el: BimElement): string {
  if (el.kind === "part") {
    const mark = el.mark.trim();
    const type = model.elements[el.typeId];
    const typeName = type?.kind === "part_type" ? type.definition.typeName.trim() : "";
    if (mark && typeName) return `${mark} (${typeName})`;
    return mark || typeName || el.id;
  }
  if (el.kind === "part_type") {
    return el.definition.typeName.trim() || el.definition.familyName.trim() || el.id;
  }
  if ("name" in el && typeof el.name === "string" && el.name.trim()) return el.name.trim();
  if ("mark" in el && typeof el.mark === "string" && el.mark.trim()) return el.mark.trim();
  if (el.kind === "wall" && el.wallType.trim()) return `${el.wallType.trim()} (${el.id})`;
  return `${el.kind}_${el.id}`;
}

// Grouped and ungrouped positions must retain world precision until the
// scene origin is known. The target decides whether to narrow them.
type WorldMeshNode = Omit<ExportMeshNode, "positions"> & { readonly positions: number[] | Float64Array };

/** What a piece of a body says of its own surface; `elementSurfaces` decides what it shows. */
type PieceRef = { readonly [K in keyof Pick<SurfacePiece, "group" | "materialId">]?: SurfacePiece[K] | undefined };

// Builders for non-drawable records never allocate a buffer.
const EMPTY_POSITIONS = new Float64Array(0);
const EMPTY_NORMALS = new Float32Array(0);
const EMPTY_INDICES = new Uint32Array(0);

/** Mutable triangle soup accumulator in millimetres (Z-up) with explicit per-vertex normals. */
class MeshBuilder {
  private pos = EMPTY_POSITIONS;
  private nrm = EMPTY_NORMALS;
  private idx = EMPTY_INDICES;
  private coords = 0;
  private count = 0;

  // Keep world positions in double precision until origin rebasing. A mesh
  // knows its corner count up front, incremental primitives grow geometrically.
  reserve(vertices: number, indices: number): void {
    if (this.coords + vertices * 3 > this.pos.length) {
      const length = Math.max(48, this.coords + vertices * 3, this.pos.length * 2);
      const pos = new Float64Array(length), nrm = new Float32Array(length);
      pos.set(this.pos);
      nrm.set(this.nrm);
      this.pos = pos;
      this.nrm = nrm;
    }
    if (this.count + indices > this.idx.length) {
      const idx = new Uint32Array(Math.max(24, this.count + indices, this.idx.length * 2));
      idx.set(this.idx);
      this.idx = idx;
    }
  }

  /** Keep triangles together by finish, even for non-adjacent features. */
  private surfaces?: Map<string, { readonly ref: PieceRef; readonly builder: MeshBuilder }>;

  constructor(readonly splitMaterials = false) {}

  /** What the body says it is, for triangles kept together. */
  group: SurfaceGroup | undefined;

  /** An envelope is always apart, so what is embedded in it still shows. */
  surface(ref: PieceRef): MeshBuilder {
    const envelope = ref.group === "translucent";
    if (!envelope) this.group ??= ref.group;
    if ((!ref.materialId && !ref.group) || !(envelope || this.splitMaterials)) return this;
    this.surfaces ??= new Map();
    const key = `${ref.group ?? ""}|${ref.materialId ?? ""}`;
    let surface = this.surfaces.get(key);
    if (!surface) {
      surface = { ref, builder: new MeshBuilder() };
      this.surfaces.set(key, surface);
    }
    return surface.builder;
  }

  addVertex(x: number, y: number, z: number, nx: number, ny: number, nz: number): number {
    const i = this.coords;
    if (i === this.pos.length) this.reserve(1, 0);
    this.pos[i] = x;
    this.pos[i + 1] = y;
    this.pos[i + 2] = z;
    this.nrm[i] = nx;
    this.nrm[i + 1] = ny;
    this.nrm[i + 2] = nz;
    this.coords += 3;
    return i / 3;
  }

  addTriangle(a: number, b: number, c: number): void {
    if (this.count === this.idx.length) this.reserve(0, 3);
    this.idx[this.count++] = a;
    this.idx[this.count++] = b;
    this.idx[this.count++] = c;
  }

  /** Index each planar cap separately. Duplicated bridge points share
   * vertices, while side faces keep their own normals at the crease. */
  capVertex(normal: RunPoint): (p: RunPoint) => number {
    const vertices = new Map<string, number>();
    return (p) => {
      const key = [p.x, p.y, p.z].join(",");
      const known = vertices.get(key);
      if (known !== undefined) return known;
      const i = this.addVertex(p.x, p.y, p.z, normal.x, normal.y, normal.z);
      vertices.set(key, i);
      return i;
    };
  }

  addFlatQuad(a: RunPoint, b: RunPoint, c: RunPoint, d: RunPoint): void {
    const ux = b.x - a.x;
    const uy = b.y - a.y;
    const uz = b.z - a.z;
    const vx = d.x - a.x;
    const vy = d.y - a.y;
    const vz = d.z - a.z;
    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    let len = Math.hypot(nx, ny, nz);
    if (len < 1e-9) {
      const ux2 = c.x - b.x;
      const uy2 = c.y - b.y;
      const uz2 = c.z - b.z;
      const vx2 = d.x - b.x;
      const vy2 = d.y - b.y;
      const vz2 = d.z - b.z;
      nx = uy2 * vz2 - uz2 * vy2;
      ny = uz2 * vx2 - ux2 * vz2;
      nz = ux2 * vy2 - uy2 * vx2;
      len = Math.hypot(nx, ny, nz);
      if (len < 1e-9) return;
    }
    nx /= len;
    ny /= len;
    nz /= len;
    const i0 = this.addVertex(a.x, a.y, a.z, nx, ny, nz);
    const i1 = this.addVertex(b.x, b.y, b.z, nx, ny, nz);
    const i2 = this.addVertex(c.x, c.y, c.z, nx, ny, nz);
    const i3 = this.addVertex(d.x, d.y, d.z, nx, ny, nz);
    this.addTriangle(i0, i1, i2);
    this.addTriangle(i0, i2, i3);
  }

  build(material: (ref: PieceRef) => number): Omit<WorldMeshNode, "id" | "name" | "kind"> | null {
    if (!this.surfaces?.size) {
      if (this.count < 3 || this.coords < 9) return null;
      return {
        materialIndex: material({ group: this.group }),
        positions: this.pos.subarray(0, this.coords),
        normals: this.nrm.subarray(0, this.coords),
        indices: this.idx.subarray(0, this.count),
      };
    }
    // Surfaces that resolve to one material (a lens naming its housing's own finish,
    // or a material that doesn't resolve) share one group: one primitive per material.
    const byMaterial = new Map<number, MeshBuilder[]>();
    let positionCount = 0, totalIndices = 0;
    const named = [...this.surfaces.values()];
    const isEnvelope = ({ ref }: { readonly ref: PieceRef }) => ref.group === "translucent";
    // An envelope comes after what is embedded in it.
    for (const { ref, builder: part } of [{ ref: this.splitMaterials ? {} : { group: this.group }, builder: this }, ...named.filter((s) => !isEnvelope(s)), ...named.filter(isEnvelope)]) {
      if (!part.count) continue;
      const key = material(ref);
      const group = byMaterial.get(key);
      if (group) group.push(part);
      else byMaterial.set(key, [part]);
      positionCount += part.coords;
      totalIndices += part.count;
    }
    if (!byMaterial.size) return null;
    const positions = new Float64Array(positionCount);
    const normals = new Float32Array(positionCount);
    const indices = new Uint32Array(totalIndices);
    let vertex = 0, index = 0;
    const materialGroups: ExportMaterialGroup[] = [];
    for (const [materialIndex, parts] of byMaterial) {
      const vertexStart = vertex, indexStart = index;
      for (const part of parts) {
        positions.set(part.pos.subarray(0, part.coords), vertex * 3);
        normals.set(part.nrm.subarray(0, part.coords), vertex * 3);
        for (let i = 0; i < part.count; i++) indices[index++] = vertex + (part.idx[i] as number);
        vertex += part.coords / 3;
      }
      materialGroups.push({ materialIndex, vertexStart, vertexCount: vertex - vertexStart, indexStart, indexCount: index - indexStart });
    }
    return { positions, normals, indices, materialIndex: geometryAt(materialGroups, 0).materialIndex,
      ...(materialGroups.length > 1 ? { materialGroups } : {}) };
  }
}

function appendPrism(builder: MeshBuilder, rawOutline: readonly Vec2[], rawHoles: readonly (readonly Vec2[])[], z0: number, z1: number, tilt0?: Tilt, tilt1?: Tilt): void {
  let outer = cleanRing2(rawOutline);
  if (outer.length < 3) return;
  if (signedArea2(outer) < 0) outer = [...outer].reverse();
  const holes = rawHoles
    .map((h) => cleanRing2(h))
    .filter((h) => h.length >= 3)
    .map((h) => (signedArea2(h) > 0 ? [...h].reverse() : h));
  const merged = holes.length > 0 ? mergeHolesIntoRing(outer, holes) : outer;
  const tris = triangulatePolygon2(merged);
  if (tris.length === 0) return;

  const sides = holes.reduce((n, hole) => n + hole.length, outer.length);
  builder.reserve(merged.length * 2 + sides * 4, tris.length * 2 + sides * 6);

  // The plane gradient fixes one normal for every triangle on this cap.
  const top = builder.capVertex(unit3(p3(-(tilt1?.rise.x ?? 0), -(tilt1?.rise.y ?? 0), 1)));
  const bottom = builder.capVertex(unit3(p3(tilt0?.rise.x ?? 0, tilt0?.rise.y ?? 0, -1)));
  const hi = (p: Vec2) => top(p3(p.x, p.y, tiltedZ(z1, tilt1, p)));
  const lo = (p: Vec2) => bottom(p3(p.x, p.y, tiltedZ(z0, tilt0, p)));
  for (let i = 0; i < tris.length; i += 3) {
    const a = geometryAt(merged, geometryAt(tris, i)), b = geometryAt(merged, geometryAt(tris, i + 1)), c = geometryAt(merged, geometryAt(tris, i + 2));
    if (Math.abs((b.x-a.x)*(c.y-a.y) - (b.y-a.y)*(c.x-a.x)) < 1e-9) continue;
    builder.addTriangle(hi(a), hi(b), hi(c));
    builder.addTriangle(lo(a), lo(c), lo(b));
  }

  // Outer walls (outer is CCW, so going a -> b puts outward normal to the right)
  const addWallLoop = (ring: readonly Vec2[]) => {
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i] as Vec2;
      const b = ring[(i + 1) % ring.length] as Vec2;
      const a0 = p3(a.x, a.y, tiltedZ(z0, tilt0, a));
      const b0 = p3(b.x, b.y, tiltedZ(z0, tilt0, b));
      const b1 = p3(b.x, b.y, tiltedZ(z1, tilt1, b));
      const a1 = p3(a.x, a.y, tiltedZ(z1, tilt1, a));
      builder.addFlatQuad(a0, b0, b1, a1);
    }
  };
  addWallLoop(outer);
  // Holes are CW, so a -> b naturally puts outward normal pointing into the hole cavity!
  for (const h of holes) addWallLoop(h);
}

/** A turned-down edge: per slab edge, the band's two sides, ends and bottom (the top face is the slab's underside, already there). */
function appendEdgeThickening(builder: MeshBuilder, edge: EdgeThickeningBody): void {
  const at = (q: Vec2, z: number): RunPoint => p3(q.x, q.y, tiltedZ(z, edge.tilt, q));
  for (const seg of edge.segments) {
    const top = [seg.outerA, seg.outerB, seg.innerTopB, seg.innerTopA].map((q) => at(q, edge.underZ));
    const bot = [seg.outerA, seg.outerB, seg.innerBotB, seg.innerBotA].map((q) => at(q, edge.bottomZ));
    // The ring runs counter-clockwise with the slab on its left, so each side a -> b has its outward normal to the right.
    for (let i = 0; i < 4; i++) {
      const j = (i + 1) % 4;
      builder.addFlatQuad(bot[i] as RunPoint, bot[j] as RunPoint, top[j] as RunPoint, top[i] as RunPoint);
    }
    builder.addFlatQuad(bot[0] as RunPoint, bot[3] as RunPoint, bot[2] as RunPoint, bot[1] as RunPoint);
  }
}

function sizeRing(center: RunPoint, along: RunPoint, size: RunSize): Ring {
  const t = unit3(along);
  const wAxis = widthAxisFor(t, p3(1, 0, 0));
  let hAxis = unit3(cross3(t, wAxis));
  if (hAxis.z < 0 || (Math.abs(hAxis.z) < 1e-9 && hAxis.y < 0)) hAxis = scale3(hAxis, -1);
  const shape = size.shape === "rect" ? "rect" : size.shape === "oval" ? "oval" : "round";
  const w = drawnWidth(size);
  return { center, a: scale3(wAxis, w / 2), b: scale3(hAxis, (size.shape === "rect" || size.shape === "oval" ? sizeHeight(size) : w) / 2), shape };
}

/** A coped lip slides along the tube axis. Neither that displacement nor
 * the length of a flat side should tilt its shading normal. */
function loftNormal(r: Ring, point: RunPoint): RunPoint {
  const radial = sub3(point, r.center);
  if (r.shape !== "oval") return unit3(radial);
  const { wide, halfStraight } = flatOvalSection(len3(r.a), len3(r.b));
  const major = unit3(wide ? r.a : r.b);
  const minor = unit3(wide ? r.b : r.a);
  const d = dot3(radial, major);
  const end = d - Math.max(-halfStraight, Math.min(halfStraight, d));
  return unit3(add3(scale3(major, end), scale3(minor, dot3(radial, minor))));
}

function appendLoft(builder: MeshBuilder, r0: Ring, r1: Ring, radialSegments: number, cap0: boolean, cap1: boolean): void {
  const p0 = loftRim(r0, r1, radialSegments);
  const p1 = loftRim(r1, r0, radialSegments);
  const n = p0.length;
  if (n < 3 || p1.length !== n) return;
  const smooth = r0.shape !== "rect" && r1.shape !== "rect";
  const caps = Number(cap0) + Number(cap1);
  const needsCenter = (shape: Ring["shape"]) => shape === "oval" || (shape === "rect" && n > 4);
  const centeredCaps = Number(cap0 && needsCenter(r0.shape)) + Number(cap1 && needsCenter(r1.shape));
  builder.reserve(n * ((smooth ? 2 : 4) + caps) + centeredCaps, 6 * n + 3 * ((n - 2) * caps + 2 * centeredCaps));

  // Check ring winding relative to loft axis (center1 - center0) so outward normals always point away from the tube center.
  const axis = sub3(r1.center, r0.center);
  const v0 = sub3(p0[0] as RunPoint, r0.center);
  const v1 = sub3(p0[1] as RunPoint, r0.center);
  const ringDot = cross3(v0, v1);
  const flip = ringDot.x * axis.x + ringDot.y * axis.y + ringDot.z * axis.z < 0;
  const ring0 = flip ? [...p0].reverse() : p0;
  const ring1 = flip ? [...p1].reverse() : p1;

  if (smooth) {
    // The two rings are written in pairs, without interleaved vertices.
    let first = 0;
    for (let i = 0; i < n; i++) {
      const q0 = ring0[i] as RunPoint;
      const q1 = ring1[i] as RunPoint;
      const n0 = loftNormal(r0, q0);
      const n1 = loftNormal(r1, q1);
      const a = builder.addVertex(q0.x, q0.y, q0.z, n0.x, n0.y, n0.z);
      if (i === 0) first = a;
      builder.addVertex(q1.x, q1.y, q1.z, n1.x, n1.y, n1.z);
    }
    for (let i = 0; i < n; i++) {
      const next = (i + 1) % n;
      const a0 = first + 2 * i, b0 = first + 2 * next;
      const a1 = a0 + 1, b1 = b0 + 1;
      // At the crown a saddle can share a vertex with its tangent rim.
      if (!r0.saddle || len3(sub3(geometryAt(ring0, next), geometryAt(ring1, next))) > 1e-7) builder.addTriangle(a0, b0, b1);
      if (!r0.saddle || len3(sub3(geometryAt(ring0, i), geometryAt(ring1, i))) > 1e-7) builder.addTriangle(a0, b1, a1);
    }
  } else {
    for (let i = 0; i < n; i++) {
      const next = (i + 1) % n;
      builder.addFlatQuad(ring0[i] as RunPoint, ring0[next] as RunPoint, ring1[next] as RunPoint, ring1[i] as RunPoint);
    }
  }

  const cap = ({ center, shape }: Ring, rim: readonly RunPoint[], reverse: boolean) => {
    const a = sub3(geometryAt(rim, 0), center), b = sub3(geometryAt(rim, 1), center);
    const normal = reverse ? cross3(b, a) : cross3(a, b);
    if (Math.hypot(normal.x, normal.y, normal.z) < 1e-9) return;
    const vertex = builder.capVertex(unit3(normal));
    const ids = rim.map(vertex);
    if (reverse) ids.reverse();
    // Flat ovals and subdivided rectangles can have collinear rim samples. A fan from one
    // of those points would produce zero-area triangles on the same edge.
    if (needsCenter(shape)) {
      const middle = vertex(center);
      for (let i = 0; i < n; i++) builder.addTriangle(middle, geometryAt(ids, i), geometryAt(ids, (i + 1) % n));
      return;
    }
    // Round and rectangular caps need only n - 2 triangles.
    const hub = geometryAt(ids, 0);
    for (let i = 1; i + 1 < n; i++) builder.addTriangle(hub, geometryAt(ids, i), geometryAt(ids, i + 1));
  };
  if (cap0) cap(r0, ring0, true);
  if (cap1) cap(r1, ring1, false);
}

/**
 * Append a triangle mesh with area-weighted crease-split vertex normals:
 * edges sharper than `creaseAngleDeg` stay crisp (flat shading on box corners
 * and flanges), while smoother edges average normals (curved shells/fillets).
 */
function appendTriMeshWithCreaseNormals(
  builder: MeshBuilder,
  positions: Float32Array | Float64Array,
  indices: Uint32Array | readonly number[],
  creaseAngleDeg: number,
): void {
  const vertexCount = Math.floor(positions.length / 3);
  const triCount = Math.floor(indices.length / 3);
  if (vertexCount < 3 || triCount < 1) return;

  const cosThreshold = Math.cos((Math.max(0, Math.min(180, creaseAngleDeg)) * Math.PI) / 180);
  // Per-triangle unit normal and area weight
  const faceNx = new Float64Array(triCount);
  const faceNy = new Float64Array(triCount);
  const faceNz = new Float64Array(triCount);
  const faceArea = new Float64Array(triCount);

  // Compress incident faces into one ordered range per vertex. Fill the
  // ranges backwards so the weighted sums still follow source face order.
  const offsets = new Uint32Array(vertexCount + 1);

  for (let t = 0; t < triCount; t++) {
    const i0 = indices[t * 3] ?? 0;
    const i1 = indices[t * 3 + 1] ?? 0;
    const i2 = indices[t * 3 + 2] ?? 0;
    if (i0 >= vertexCount || i1 >= vertexCount || i2 >= vertexCount) continue;
    const ax = positions[i0 * 3] ?? 0;
    const ay = positions[i0 * 3 + 1] ?? 0;
    const az = positions[i0 * 3 + 2] ?? 0;
    const ux = (positions[i1 * 3] ?? 0) - ax;
    const uy = (positions[i1 * 3 + 1] ?? 0) - ay;
    const uz = (positions[i1 * 3 + 2] ?? 0) - az;
    const vx = (positions[i2 * 3] ?? 0) - ax;
    const vy = (positions[i2 * 3 + 1] ?? 0) - ay;
    const vz = (positions[i2 * 3 + 2] ?? 0) - az;
    const cx = uy * vz - uz * vy;
    const cy = uz * vx - ux * vz;
    const cz = ux * vy - uy * vx;
    const len = Math.hypot(cx, cy, cz);
    if (len < 1e-12) continue;
    faceNx[t] = cx / len;
    faceNy[t] = cy / len;
    faceNz[t] = cz / len;
    faceArea[t] = len * 0.5;
    offsets[i0] = (offsets[i0] ?? 0) + 1;
    offsets[i1] = (offsets[i1] ?? 0) + 1;
    offsets[i2] = (offsets[i2] ?? 0) + 1;
  }
  let corners = 0;
  for (let v = 0; v <= vertexCount; v++) {
    corners += offsets[v] ?? 0;
    offsets[v] = corners;
  }
  const incident = new Uint32Array(corners);
  for (let t = triCount - 1; t >= 0; t--) {
    if (!faceArea[t]) continue;
    for (let c = 0; c < 3; c++) {
      const v = indices[t * 3 + c] ?? 0;
      const start = (offsets[v] as number) - 1;
      offsets[v] = start;
      incident[start] = t;
    }
  }

  // A finely tessellated cap can have thousands of faces meeting at
  // one vertex. Bound every pairwise dot product from below using each
  // component's range. Only share a sum when every pair clears the crease.
  // A sharp or inconclusive fan still uses the exact per-corner test.
  const productFloor = (lo: number, hi: number) => Math.min(lo * lo, lo * hi, hi * hi);
  let fans: Map<number, RunPoint | null> | undefined;
  function smoothFan(vertex: number, start: number, end: number): RunPoint | null {
    fans ??= new Map();
    const known = fans.get(vertex);
    if (known !== undefined) return known;
    let x = 0, y = 0, z = 0;
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (let k = start; k < end; k++) {
      const face = incident[k] as number;
      const nx = faceNx[face] as number, ny = faceNy[face] as number, nz = faceNz[face] as number;
      const weight = faceArea[face] as number;
      minX = Math.min(minX, nx); maxX = Math.max(maxX, nx);
      minY = Math.min(minY, ny); maxY = Math.max(maxY, ny);
      minZ = Math.min(minZ, nz); maxZ = Math.max(maxZ, nz);
      x += nx * weight;
      y += ny * weight;
      z += nz * weight;
    }
    const floor = productFloor(minX, maxX) + productFloor(minY, maxY) + productFloor(minZ, maxZ);
    const sum = floor >= cosThreshold ? { x, y, z } : null;
    fans.set(vertex, sum);
    return sum;
  }

  builder.reserve(corners, corners);
  const cornerIndices: [number, number, number] = [0, 0, 0];

  for (let t = 0; t < triCount; t++) {
    const area = faceArea[t] ?? 0;
    if (area <= 0) continue;
    const fnx = faceNx[t] ?? 0;
    const fny = faceNy[t] ?? 0;
    const fnz = faceNz[t] ?? 1;
    for (let c = 0; c < 3; c++) {
      const vi = indices[t * 3 + c] ?? 0;
      const start = offsets[vi] as number, end = offsets[vi + 1] as number;
      const sum = end - start >= 32 ? smoothFan(vi, start, end) : null;
      let sx = sum?.x ?? 0, sy = sum?.y ?? 0, sz = sum?.z ?? 0;
      for (let k = sum ? end : start; k < end; k++) {
        const ot = incident[k] as number;
        const onx = faceNx[ot] ?? 0;
        const ony = faceNy[ot] ?? 0;
        const onz = faceNz[ot] ?? 0;
        const dot = fnx * onx + fny * ony + fnz * onz;
        if (dot >= cosThreshold) {
          const w = faceArea[ot] ?? 1;
          sx += onx * w;
          sy += ony * w;
          sz += onz * w;
        }
      }
      const slen = Math.hypot(sx, sy, sz);
      const nx = slen > 1e-12 ? sx / slen : fnx;
      const ny = slen > 1e-12 ? sy / slen : fny;
      const nz = slen > 1e-12 ? sz / slen : fnz;
      cornerIndices[c] = builder.addVertex(
        positions[vi * 3] ?? 0,
        positions[vi * 3 + 1] ?? 0,
        positions[vi * 3 + 2] ?? 0,
        nx,
        ny,
        nz,
      );
    }
    builder.addTriangle(cornerIndices[0], cornerIndices[1], cornerIndices[2]);
  }
}

function appendResolvedPrimitives(
  target: MeshBuilder,
  prims: readonly ResolvedPrimitive[],
  radialSegments: number,
  toWorld: (lx: number, ly: number, lz: number) => RunPoint,
): void {
  for (const prim of prims) {
    const builder = target.surface({ materialId: prim.material });
    if (prim.kind === "box") {
      const [cx, cy, cz] = prim.center;
      const [sx, sy, sz] = prim.size;
      if (sx <= 0 || sy <= 0 || sz <= 0) continue;
      const hx = sx / 2;
      const hy = sy / 2;
      const hz = sz / 2;
      const p00 = toWorld(cx - hx, cy - hy, cz - hz);
      const p10 = toWorld(cx + hx, cy - hy, cz - hz);
      const p11 = toWorld(cx + hx, cy + hy, cz - hz);
      const p01 = toWorld(cx - hx, cy + hy, cz - hz);
      const q00 = toWorld(cx - hx, cy - hy, cz + hz);
      const q10 = toWorld(cx + hx, cy - hy, cz + hz);
      const q11 = toWorld(cx + hx, cy + hy, cz + hz);
      const q01 = toWorld(cx - hx, cy + hy, cz + hz);
      // Bottom, Top, and 4 vertical faces (CCW outward)
      builder.addFlatQuad(p00, p01, p11, p10);
      builder.addFlatQuad(q00, q10, q11, q01);
      builder.addFlatQuad(p00, p10, q10, q00);
      builder.addFlatQuad(p10, p11, q11, q10);
      builder.addFlatQuad(p11, p01, q01, q11);
      builder.addFlatQuad(p01, p00, q00, q01);
    } else if (prim.kind === "cylinder") {
      if (prim.radius <= 0 || prim.height <= 0) continue;
      const [cx, cy, cz] = prim.center;
      const h = prim.height / 2;
      const ax = prim.axis === "x" ? 1 : 0;
      const ay = prim.axis === "y" ? 1 : 0;
      const az = prim.axis === "z" ? 1 : 0;
      const c0 = toWorld(cx - ax * h, cy - ay * h, cz - az * h);
      const c1 = toWorld(cx + ax * h, cy + ay * h, cz + az * h);
      const along = sub3(c1, c0);
      if (len3(along) < 1e-6) continue;
      const t = unit3(along);
      const wa = widthAxisFor(t, p3(1, 0, 0));
      const ha = unit3(cross3(t, wa));
      const r0: Ring = { center: c0, a: scale3(wa, prim.radius), b: scale3(ha, prim.radius), shape: "round" };
      const r1: Ring = { center: c1, a: scale3(wa, prim.radius), b: scale3(ha, prim.radius), shape: "round" };
      appendLoft(builder, r0, r1, radialSegments, true, true);
    } else if (prim.kind === "extrusion") {
      if (prim.profile.length < 3 || prim.height <= 0) continue;
      const worldOutline: Vec2[] = prim.profile.map((q) => {
        const w = toWorld(q.x, q.y, 0);
        return { x: w.x, y: w.y };
      });
      const zBase = toWorld(0, 0, prim.z).z;
      appendPrism(builder, worldOutline, [], zBase, zBase + prim.height);
    } else if (prim.kind === "lying_extrusion") {
      // Stood on its side: its cross-section pushed along x (its box if that can't be meshed), each face flat.
      const shape = lyingMesh(prim);
      const at = (i: number) => toWorld(shape.positions[i * 3] ?? NaN, shape.positions[i * 3 + 1] ?? NaN, shape.positions[i * 3 + 2] ?? NaN);
      for (let t = 0; t + 2 < shape.indices.length; t += 3) {
        const [a, b, c] = [at(geometryAt(shape.indices, t)), at(geometryAt(shape.indices, t + 1)), at(geometryAt(shape.indices, t + 2))];
        const n = cross3(sub3(b, a), sub3(c, a));
        const len = len3(n);
        if (len < 1e-12) continue;
        const [nx, ny, nz] = [n.x / len, n.y / len, n.z / len];
        builder.addTriangle(builder.addVertex(a.x, a.y, a.z, nx, ny, nz), builder.addVertex(b.x, b.y, b.z, nx, ny, nz), builder.addVertex(c.x, c.y, c.z, nx, ny, nz));
      }
    }
  }
}

function appendKindSolidShape(builder: MeshBuilder, shape: KindSolidShape, radialSegments: number, creaseAngleDeg: number): void {
  if (shape.form === "prism") {
    appendPrism(builder, shape.outline, [], shape.z0, shape.z1);
    return;
  }
  if (shape.form === "prisms") {
    // A body divided round its openings (a roof) exports as its whole plates, with no walls inside it.
    const plates: readonly (UprightBlock & { readonly holes?: readonly (readonly Vec2[])[] })[] = shape.divided ? wholePlates(shape.blocks) : shape.blocks;
    for (const block of plates) {
      appendPrism(builder, block.outline, block.holes ?? [], block.z0, block.z1, block.tilt0, block.tilt1);
    }
    return;
  }
  if (shape.form === "mesh") {
    const pos = shape.positionsMm instanceof Float32Array || shape.positionsMm instanceof Float64Array ? shape.positionsMm : Float64Array.from(shape.positionsMm);
    const idx = shape.indices instanceof Uint32Array ? shape.indices : Uint32Array.from(shape.indices);
    appendTriMeshWithCreaseNormals(builder, pos, idx, creaseAngleDeg);
    return;
  }
  if (shape.form === "swept_disk") {
    const segs = shape.radialSegments ?? Math.max(8, Math.min(radialSegments, 16));
    const built = tessellateSweptDisk(shape.paths, { radialSegments: segs });
    if (built.positionsMm.length >= 9 && built.indices.length >= 3) {
      appendTriMeshWithCreaseNormals(builder, built.positionsMm, built.indices, creaseAngleDeg);
    }
    return;
  }
  const along = sub3(shape.b, shape.a);
  if (len3(along) < 1e-6) return;
  appendLoft(builder, sizeRing(shape.a, along, shape.size), sizeRing(shape.b, along, shape.size), radialSegments, true, true);
}

function appendClassSolidParts(builder: MeshBuilder, parts: readonly ClassSolidPart[], radialSegments: number, creaseAngleDeg: number): void {
  for (const part of parts) {
    appendKindSolidShape(builder.surface({ group: surfaceGroupOfClassPart(part), materialId: shapeMaterial(part.shape) ?? part.materialId }), part.shape, radialSegments, creaseAngleDeg);
  }
}

function appendPartInstance(
  builder: MeshBuilder,
  model: ModelState,
  el: PartInstance,
  detail: ExportDetail,
  radialSegments: number,
  creaseAngleDeg: number,
  warn: (msg: string) => void,
  approx: (elementId: string, kind: string, why: string) => void,
): void {
  if (el.planned !== undefined) return;
  const type = model.elements[el.typeId];
  if (type?.kind !== "part_type") {
    warn(`${el.id}: part type "${el.typeId}" was not found in the model.`);
    return;
  }
  const z = levelElevation(model, el.levelId) + el.offsetMm;
  const toWorld = (lx: number, ly: number, lz: number): RunPoint => {
    const w = partToWorld(el, { x: lx, y: ly });
    return p3(w.x, w.y, z + lz);
  };

  if (el.curbMm && el.curbMm > 0) {
    const b = localBounds(resolveGeometry(type.definition, el.values));
    const outline = [
      partToWorld(el, { x: b.min[0], y: b.min[1] }),
      partToWorld(el, { x: b.max[0], y: b.min[1] }),
      partToWorld(el, { x: b.max[0], y: b.max[1] }),
      partToWorld(el, { x: b.min[0], y: b.max[1] }),
    ];
    appendPrism(builder, outline, [], z + b.min[2] - el.curbMm, z + b.min[2]);
  }

  // A part that takes a shape from a file this host hasn't loaded is left out, never written as a box in its place.
  if (partModelReady(type.definition) && !fileShapesLoaded(type.definition.model?.features)) {
    warn(`${el.id}: the file of its shape isn't loaded here, so it is left out`);
    return;
  }
  const hasModeled = type.definition.model !== undefined;
  if (hasModeled && partModelReady(type.definition)) {
    const pieces = builder.splitMaterials
      ? partMaterialMeshes(type.definition, el.values, detail)
      : [{ mesh: partMesh(type.definition, el.values, detail), material: undefined }];
    for (const { mesh: local, material } of pieces) {
      const mounted = mountedPositions(local.positions, el.mount);
      const worldPos = new Float64Array(mounted.length);
      for (let i = 0; i < mounted.length; i += 3) {
        const w = partToWorld(el, { x: mounted[i] ?? 0, y: mounted[i + 1] ?? 0 });
        worldPos[i] = w.x;
        worldPos[i + 1] = w.y;
        worldPos[i + 2] = z + (mounted[i + 2] ?? 0);
      }
      appendTriMeshWithCreaseNormals(builder.surface({ materialId: material }), worldPos, local.indices, creaseAngleDeg);
    }
    appendResolvedPrimitives(builder, placedIntakePrimitives(type, el), radialSegments, toWorld);
    return;
  }

  if (hasModeled && !partModelReady(type.definition)) {
    const why = `${el.id}: the solid geometry engine is not loaded, so "${type.definition.typeName}" was exported from its simplified bounding geometry.`;
    warn(why);
    approx(el.id, "placeholder_body", why);
  }
  appendResolvedPrimitives(builder, placedGeometry(type, el), radialSegments, toWorld);
}

function appendPartTypeDefinition(
  builder: MeshBuilder,
  el: PartTypeElement,
  detail: ExportDetail,
  radialSegments: number,
  creaseAngleDeg: number,
  warn: (msg: string) => void,
  approx: (elementId: string, kind: string, why: string) => void,
): void {
  const toLocal = (lx: number, ly: number, lz: number): RunPoint => p3(lx, ly, lz);
  if (partModelReady(el.definition) && !fileShapesLoaded(el.definition.model?.features)) {
    warn(`${el.id}: the file of its shape isn't loaded here, so it is left out`);
    return;
  }
  if (el.definition.model !== undefined && partModelReady(el.definition)) {
    const pieces = builder.splitMaterials
      ? partMaterialMeshes(el.definition, el.definition.typeValues, detail)
      : [{ mesh: partMesh(el.definition, el.definition.typeValues, detail), material: undefined }];
    for (const { mesh, material } of pieces) {
      appendTriMeshWithCreaseNormals(builder.surface({ materialId: material }), mesh.positions, mesh.indices, creaseAngleDeg);
    }
    return;
  }
  if (el.definition.model !== undefined && !partModelReady(el.definition)) {
    const why = `${el.id}: the solid geometry engine is not loaded, so "${el.definition.typeName}" was exported from its simplified bounding geometry.`;
    warn(why);
    approx(el.id, "placeholder_body", why);
  }
  appendResolvedPrimitives(builder, resolveGeometry(el.definition, el.definition.typeValues), radialSegments, toLocal);
}

const GROUP_NAME: Readonly<Record<SurfaceGroup, string>> = {
  pipe: "Pipe default",
  wall: "Wall default",
  slab: "Slab default",
  structure: "Structure default",
  ground: "Ground default",
  riser: "Riser default",
  furnishing: "Part default",
  insulation: "Insulation default",
  mounting_plane: "Mounting plane default",
  filler: "Frame default",
  closure: "Door leaf default",
  translucent: "See-through envelope",
  glazing: "Glass",
};

/** Systems of one service share its color, so its material carries the service's name; a system with its own color carries its own. */
function systemColorName(system: MepSystem): string {
  const own = system.graphics?.colour ? system.name : serviceById(system.systemKind)?.label;
  return own || system.systemKind;
}

/** The material of one piece of an element: the surface the 3D editor and printed drawings show there. */
function exportMaterialOf(model: ModelState, el: BimElement, surface: Surface, mat: MaterialDef | null, physicalFinishes: boolean): ExportMaterial {
  const look = surfaceLook(surface, mat, physicalFinishes);
  const tinted = !physicalFinishes && surface.tint !== undefined;
  const system = tinted && "systemId" in el && typeof el.systemId === "string" ? model.elements[el.systemId] : undefined;
  const hexColor = mat && !tinted ? mat.color : `#${look.color.toString(16).padStart(6, "0")}`;
  // Glass or an envelope makes a material see-through that isn't elsewhere, so it is listed apart.
  const apart = surface.group === "translucent" || look.opacity !== mat?.opacity;
  const base = mat ? `${apart ? `${surface.group}:` : ""}mat:${mat.id}` : `default:${surface.group}`;
  const alpha = clamp01(look.opacity ?? 1, 1);
  const map = physicalFinishes && alpha === 1 && !(mat?.transmission ?? 0) ? mat?.textures : undefined;
  const scan = map?.scan && map.albedo && map.tileWidthMm && map.tileHeightMm && !map.tufts && !map.paint?.color && !map.cutout
    ? { albedo: map.albedo, widthMm: map.tileWidthMm, heightMm: map.tileHeightMm, rotationDeg: map.rotationDeg ?? null,
        uv: resolveElementMaterialUvTransform(model, el), average: hexToLinearRgb(map.scanColor ?? hexColor) }
    : undefined;
  const groupLabel = Object.hasOwn(GROUP_NAME, surface.group) ? GROUP_NAME[surface.group] : networkSurfaceName(surface.group);
  return {
    id: !tinted ? base : `system:${hexColor}:${base}`,
    name: system?.kind === "mep_system" ? systemColorName(system) : (mat?.name ?? groupLabel ?? surface.group),
    hexColor,
    baseColorFactor: [...hexToLinearRgb(hexColor), alpha],
    metallicFactor: clamp01(look.metalness, 0),
    roughnessFactor: clamp01(look.roughness, 0.8),
    doubleSided: surface.group === "translucent",
    alphaMode: alpha < 0.99 ? "BLEND" : "OPAQUE",
    ...(mat ? emissionOf(mat) : {}),
    ...(mat?.transmission !== undefined ? { transmission: clamp01(mat.transmission, 0), ior: mat.ior ?? 1.5 } : {}),
    ...(scan ? { scan } : {}),
  };
}

const NON_GEOMETRIC_KERNEL_KINDS: ReadonlySet<string> = new Set([
  "level",
  "grid",
  "room",
  "space",
  "zone",
  "mounting_plane",
  "view",
  "view_template",
  "sheet",
  "sheet_set",
  "tag",
  "dimension",
  "viewport",
  "drawing_item",
  "drawing_underlay",
  "element_type",
  "mep_system",
  "organization",
  "site",
  "service_link",
  "service_catalog",
  "question",
  "determination",
  "rule",
  "requirement_state",
  "observation",
  "issued_artifact",
  "construction_stage",
  "riser_segment",
]);

type AppendOutcome = "handled" | "planned" | "bare_opening" | "non_geometric" | "no_provider";

function nonGeometricReason(kind: string): string {
  const nature = kindRowOf(kind)?.nature;
  if (nature === "document") return "Document record (not a 3D mesh).";
  if (nature === "record") return "Reference or governance record (not a 3D mesh).";
  if (nature === "intent") return "Spatial or datum record (no physical 3D mesh).";
  return "Non-geometric record (no 3D mesh body).";
}

function appendElementGeometry(
  builder: MeshBuilder,
  model: ModelState,
  el: BimElement,
  detail: ExportDetail,
  radialSegments: number,
  creaseAngleDeg: number,
  warn: (msg: string) => void,
  approx: (elementId: string, kind: string, why: string) => void,
  explicitlySelected: boolean,
  standing?: PhaseStanding,
): AppendOutcome {
  // Scope selection and geometry use the same placement, including the wall
  // of a hosted door or window. Cached partition labels can be stale.
  const floorMm = levelOf(model.elements, el)?.elevationMm ?? 0;

  if (el.kind === "part_type") {
    appendPartTypeDefinition(builder, el, detail, radialSegments, creaseAngleDeg, warn, approx);
    return "handled";
  }

  if (el.kind === "part" && el.planned !== undefined) {
    return "planned";
  }

  if (hasClassSolids()) {
    const byClass = classSolidsOf(el, { elements: model.elements, floorMm, ...(standing ? { standing } : {}) }, activeClassRegistry(), "check");
    if (byClass) {
      if (byClass.length > 0) appendClassSolidParts(builder, byClass, radialSegments, creaseAngleDeg);
      return "handled";
    }
  }

  const kindRow = kindRowOf(el.kind);
  const kindSolidFace = kindRow?.solid;
  if (kindSolidFace) {
    // A coarse overview may omit small details. An explicitly requested
    // object must still be present, even at a lower tessellation density.
    const shape = kindSolidFace(el, { elements: model.elements, floorMm, detail, ...(explicitlySelected ? { whole: true } : {}) });
    if (shape) appendKindSolidShape(builder.surface({ group: surfaceGroupOfShape(shape), materialId: shapeMaterial(shape) }), shape, radialSegments, creaseAngleDeg);
    return "handled";
  }

  switch (el.kind) {
    case "part":
      appendPartInstance(builder, model, el, detail, radialSegments, creaseAngleDeg, warn, approx);
      return "handled";
    case "wall": {
      const d = sub(el.end, el.start);
      if (Math.hypot(d.x, d.y) < 1e-6) return "handled";
      const n = perp(unit(d));
      const half = el.thickness / 2;
      const height = el.height > 0 ? el.height : DEFAULT_WALL_HEIGHT_MM;
      const profile = wallBodyProfile(el);
      const blocks = hostSolidBlocks(model.elements, el, height, profile, standing);
      if (blocks && blocks.length > 0) {
        for (const block of blocks) {
          appendPrism(builder, block.outline, [], floorMm + block.z0, floorMm + block.z1, block.tilt0, block.tilt1);
        }
      } else {
        const outline = [
          { x: el.start.x + n.x * half, y: el.start.y + n.y * half },
          { x: el.end.x + n.x * half, y: el.end.y + n.y * half },
          { x: el.end.x - n.x * half, y: el.end.y - n.y * half },
          { x: el.start.x - n.x * half, y: el.start.y - n.y * half },
        ];
        appendPrism(builder, outline, [], floorMm, floorMm + height);
      }
      return "handled";
    }
    case "slab": {
      // The same body printed 3D views draw (`layer-bodies.ts`).
      const body = slabBody(el, elementFloorMm(model, el));
      if (body) appendPrism(builder, body.outline, body.holes, body.z0, body.z1, body.tilt, body.tilt);
      // Its turned-down edges hang below the underside, so they share no volume with the body above.
      for (const edge of slabEdgeBodies(el, elementFloorMm(model, el))) appendEdgeThickening(builder, edge);
      return "handled";
    }
    case "ceiling": {
      const c = asCeiling(el);
      const body = c ? ceilingBody(c, levelElevation(model, c.levelId)) : null;
      if (body) appendPrism(builder, body.outline, body.holes, body.z0, body.z1, body.tilt, body.tilt);
      return "handled";
    }
    case "column": {
      const span = columnVerticalSpan(model.elements, el, floorMm, DEFAULT_WALL_HEIGHT_MM);
      // A column with its own section is that outline, upright over its span.
      const plan = columnSectionPlan(el);
      const own = plan ? uprightSectionMesh(plan, span.baseZMm, span.topZMm, columnSectionHolePlan(el)) : null;
      if (own) {
        appendKindSolidShape(builder, { form: "mesh", ...own, category: "structure", role: BUILDING_ROLE }, radialSegments, creaseAngleDeg);
        return "handled";
      }
      for (const b of columnSolidBlocks(model.elements, el, floorMm, DEFAULT_WALL_HEIGHT_MM)) {
        appendPrism(builder, b.outline, [], b.z0, b.z1, b.tilt0, b.tilt1);
      }
      return "handled";
    }
    case "beam": {
      // A beam with its own section is that outline swept along its line.
      const own = beamSectionMesh(el, floorMm) ?? rolledBeamMesh(el, { elements: model.elements, floorMm });
      if (own) {
        appendKindSolidShape(builder, { form: "mesh", ...own, category: "structure", role: BUILDING_ROLE }, radialSegments, creaseAngleDeg);
        return "handled";
      }
      const block = rectangularBeamPrism(el, { elements: model.elements, floorMm });
      if (block) appendPrism(builder, block.outline, [], block.z0, block.z1, block.tilt0, block.tilt1);
      return "handled";
    }
    case "run_segment": {
      const z = levelElevation(model, el.levelId);
      if (el.flex) {
        const rings = flexRings(el).map((r) => ({ ...r, center: lift(r.center, z) }));
        for (let i = 1; i < rings.length; i++) {
          const a = rings[i - 1];
          const b = rings[i];
          if (a && b) appendLoft(builder, a, b, radialSegments, i === 1, i === rings.length - 1);
        }
        return "handled";
      }
      const cut = faceOpeningMesh(model.elements, el, { radialSegments, floorMm: z });
      if (cut) {
        appendTriMeshWithCreaseNormals(builder, Float64Array.from(cut.positions), cut.indices, creaseAngleDeg);
        return "handled";
      }
      const a = lift(el.start, z);
      const b = lift(el.end, z);
      const along = sub3(b, a);
      if (len3(along) < 1e-6) return "handled";
      const fromLibrary = [el.links.start, el.links.end].some((l) => {
        const f = l ? model.elements[l.elementId] : undefined;
        return f?.kind === "run_fitting" && cutsStraightEnd(f);
      });
      const piece = fromLibrary ? straightPiece(model.elements, el) : null;
      if (piece && piece.lengthMm <= 0) return "handled";
      const s = piece ? lift(piece.start, z) : a;
      const e = piece ? lift(piece.end, z) : b;
      const rings = el.size.shape === "rect" || el.size.shape === "oval" || el.size.shape === "round" ? segmentRings(model.elements, el) : null;
      const end0 = rings ? { ...rings.start, center: s } : sizeRing(s, along, el.size);
      const end1 = rings ? { ...rings.end, center: e } : sizeRing(e, along, el.size);
      appendLoft(builder, end0, end1, radialSegments,
        !joinsOvalSaddle(model.elements, el, "start"), !joinsOvalSaddle(model.elements, el, "end"));
      return "handled";
    }
    case "run_fitting": {
      // The part supplies the body at the skin. Its link to the run axis has no physical length.
      if (isFaceConnection(model.elements, el)) return "non_geometric";
      const z = levelElevation(model, el.levelId);
      const center = lift(el.position, z);
      let wrote = false;
      if (drawsLibraryBody(el)) {
        const body = fittingBody(model.elements, el);
        for (const tube of body.tubes) {
          // Keep the sampled edge and the cylinder it meets in the same world frame.
          const rings = tube.rings.map((r) => ({
            ...r,
            center: lift(r.center, z),
            ...(r.saddle && { saddle: { ...r.saddle, origin: lift(r.saddle.origin, z) } }),
          }));
          for (let i = 0; i + 1 < rings.length; i++) {
            const r0 = rings[i];
            const r1 = rings[i + 1];
            if (r0 && r1) {
              // The matching host aperture is open at a coped oval collar.
              const openMouth = r0.shape === "oval" && r0.saddle !== undefined;
              appendLoft(builder, r0, r1, radialSegments, i === 0 && !openMouth, i + 2 === rings.length && !openMouth);
              wrote = true;
            }
          }
        }
      }
      if (!wrote) {
        let wroteLegs = false;
        for (const port of el.ports) {
          const p = lift(port.position, z);
          const along = sub3(center, p);
          if (len3(along) < 1) continue;
          appendLoft(builder, sizeRing(p, along, port.size), sizeRing(center, along, port.size), radialSegments, true, false);
          wroteLegs = true;
        }
        if (wroteLegs) {
          approx(el.id, "placeholder_body", `${el.id}: exported as port-to-center legs because no detailed body was available.`);
        }
      }
      return "handled";
    }
    case "load_point": {
      const at = loadPointPosition(model.elements, el);
      if (!at) return "handled";
      const z = levelElevation(model, at.levelId) + at.point.z;
      const r = 60;
      const outline = Array.from({ length: 8 }, (_, i) => ({
        x: at.point.x + r * Math.cos((i * Math.PI) / 4),
        y: at.point.y + r * Math.sin((i * Math.PI) / 4),
      }));
      appendPrism(builder, outline, [], z - r, z + r);
      approx(el.id, "placeholder_body", `${el.id}: exported as a 120 mm marker prism representing a point record.`);
      return "handled";
    }
    case "component": {
      const skin = flatFinishSkin(el, floorMm);
      if (skin) {
        appendPrism(builder, skin.outline, skin.holes, skin.z0, skin.z1);
        return "handled";
      }
      // A component height of its own, from its base; else 900 from the base plane.
      const explicitHeight = storedComponentHeightMm(el);
      const height = explicitHeight ?? 900;
      if (explicitHeight === undefined) {
        approx(el.id, "placeholder_body", `${el.id}: exported as a bounding box with default 900 mm height because no explicit height is stored.`);
      }
      const baseMm = floorMm + componentBaseMm(el);
      const hx = el.size.x / 2;
      const hy = el.size.y / 2;
      const rad = (el.rotationDeg * Math.PI) / 180;
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      const rot = (dx: number, dy: number): Vec2 => ({ x: el.position.x + dx * cos - dy * sin, y: el.position.y + dx * sin + dy * cos });
      appendPrism(builder, [rot(-hx, -hy), rot(hx, -hy), rot(hx, hy), rot(-hx, hy)], [], baseMm, baseMm + height);
      return "handled";
    }
    case "opening": {
      const hasFillType = "typeId" in el && typeof el.typeId === "string" && el.typeId.trim().length > 0;
      if (!hasFillType) return "bare_opening";
      return hasClassSolids() ? "handled" : "no_provider";
    }
    default: {
      if (NON_GEOMETRIC_KERNEL_KINDS.has(el.kind)) return "non_geometric";
      if (kindRow && kindRow.nature !== "physical") return "non_geometric";
      return "no_provider";
    }
  }
}

function selectElementsForScope(model: ModelState, scope: ExportScope, warn: (msg: string) => void, missing: (id: ElementId) => void): BimElement[] {
  if (scope.kind === "view") {
    const view = model.elements[scope.viewId];
    if (!view || view.kind !== "view" || view.deleted) {
      warn(`View "${scope.viewId}" was not found in the model.`);
      return [];
    }
    // Match the drawing's template, phase, category and individual visibility.
    // A hidden part type is never a stand-alone body in a placed view.
    return visibleViewLevelElements(model, view)
      .filter((el) => el.kind !== "part_type")
      .sort((a, b) => a.id.localeCompare(b.id));
  }
  if (scope.kind === "elements") {
    const seen = new Set<ElementId>();
    const out: BimElement[] = [];
    for (const id of [...scope.ids].sort()) {
      if (seen.has(id)) continue;
      seen.add(id);
      const el = model.elements[id];
      if (!el || ("deleted" in el && el.deleted)) {
        warn(`Element "${id}" was not found in the model.`);
        missing(id);
        continue;
      }
      out.push(el);
    }
    return out;
  }
  if (scope.kind === "level") {
    const levelEl = model.elements[scope.levelId];
    if (!levelEl || levelEl.kind !== "level") {
      warn(`Level "${scope.levelId}" was not found in the model.`);
      return [];
    }
    return elementValues(model.elements)
      .filter((el) => !("deleted" in el && el.deleted) && el.kind !== "part_type" && levelOf(model.elements, el)?.id === scope.levelId)
      .sort((a, b) => a.id.localeCompare(b.id));
  }
  return elementValues(model.elements)
    .filter((el) => !("deleted" in el && el.deleted) && el.kind !== "part_type")
    .sort((a, b) => a.id.localeCompare(b.id));
}

interface SceneOptions extends ExportMeshOptions {
  readonly separatePartMaterials?: boolean;
  /** Presentation mode uses the physical finish and scan instead of a drawing’s network tint. */
  readonly physicalFinishes?: boolean;
  readonly doublePrecision?: boolean;
  /** Unit of the serialized positions when the writer performs a second float32 conversion. */
  readonly float32Unit?: ExportUnit;
}

/**
 * Extract a deterministic, high-detail 3D mesh scene for `scope` in `model`.
 * Every position is in millimetres (right-handed Z-up) with outward normals.
 */
export function extractExportScene(model: ModelState, scope: ExportScope, options: SceneOptions = {}): CollectedExportMeshScene {
  return withModelPacks(model.modelId, () => extractExportSceneInScope(model, scope, options));
}

function extractExportSceneInScope(model: ModelState, scope: ExportScope, options: SceneOptions = {}): CollectedExportMeshScene {
  const detail: ExportDetail = options.detail === "coarse" || options.detail === "medium" ? options.detail : "fine";
  const radialSegments = radialSegmentsFor(detail);
  const creaseAngleDeg = typeof options.creaseAngleDeg === "number" && Number.isFinite(options.creaseAngleDeg) ? options.creaseAngleDeg : 38;

  const warnings: string[] = [];
  const warn = (msg: string) => {
    warnings.push(msg);
  };
  const approximatedList: MeshSceneApproximation[] = [];
  const approximatedSeen = new Set<string>();
  const approx = (elementId: string, kind: string, why: string) => {
    const key = `${elementId}|${kind}`;
    if (approximatedSeen.has(key)) return;
    approximatedSeen.add(key);
    approximatedList.push({ elementId, kind, why });
  };
  const skippedByKey = new Map<string, { kind: string; label: string; count: number; reason: string }>();
  const recordSkip = (kind: string, reason: string, label?: string) => {
    const key = `${kind}|${reason}`;
    const existing = skippedByKey.get(key);
    if (existing) {
      existing.count += 1;
    } else {
      skippedByKey.set(key, { kind, label: label ?? kindRowOf(kind)?.label ?? kind, count: 1, reason });
    }
  };

  const excluded = new Map<MeshExclusion, ReturnType<typeof meshIdSample>>();
  const exclude = (reason: MeshExclusion, id: ElementId): void => {
    let sample = excluded.get(reason);
    if (!sample) {
      sample = meshIdSample();
      excluded.set(reason, sample);
    }
    sample.add(id);
  };
  const selected = selectElementsForScope(model, scope, warn, (id) => {
    exclude("missing", id);
    recordSkip("missing", "Element id was not found in the model.", "Missing element");
  });
  const materialMap = new Map<string, number>();
  const materials: ExportMaterial[] = [];

  let omitsPaint = false;
  let currentElementOmitsPaint = false;
  /** Types the 3D view shows with a detailed model, by id. The mesh has only their own geometry. */
  const detailedTypes = new Map<ElementId, PartTypeElement>();
  const checkedDetailedTypes = new Set<ElementId>();
  const materialIndexesOf = (el: BimElement): ((ref: PieceRef) => number) => {
    let surfaceOf: ReturnType<typeof elementSurfaces> | undefined;
    return (ref) => {
      surfaceOf ??= elementSurfaces(model, el);
      // A piece naming a material the model doesn't have shows the element's own.
      const materialId = ref.materialId && (isPartMaterialRef(ref.materialId) || materialIn(model.elements, ref.materialId)) ? ref.materialId : undefined;
      const surface = surfaceOf({ group: ref.group ?? elementSurfaceGroup(model, el) ?? "structure", ...(materialId ? { materialId } : {}) });
      const mat = surface.finish ?? (surface.materialId ? materialIn(model.elements, surface.materialId) : null);
      if (mat?.textures?.paint?.color) {
        omitsPaint = true;
        currentElementOmitsPaint = true;
      }
      const material = exportMaterialOf(model, el, surface, mat, options.physicalFinishes === true);
      // Material indices normally group by material. Preserve per-element course and grain overrides.
      const uv = material.scan?.uv;
      const key = uv && !isIdentityMaterialUvTransform(uv) ? JSON.stringify([material.id, uv]) : material.id;
      let index = materialMap.get(key);
      if (index === undefined) {
        index = materials.push(material) - 1;
        materialMap.set(key, index);
      }
      return index;
    };
  };

  const nodes: WorldMeshNode[] = [];
  const included = meshIdSample();
  let typeDefinitions = 0;
  let skippedPlanned = 0;
  let skippedNoGeometry = 0;
  let skippedNoProvider = 0;
  const noProviderKindSet = new Set<string>();
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;

  const view = scope.kind === "view" ? model.elements[scope.viewId] : undefined;
  const standing = view?.kind === "view" ? organizationStanding(model, view) : undefined;
  for (const el of selected) {
    const oneFinish = (el.kind === "part" || el.kind === "part_type") && instanceMaterial(model, el) !== null;
    const split = options.separatePartMaterials === true && !oneFinish;
    const builder = new MeshBuilder(split);
    const pendingApprox: MeshSceneApproximation[] = [];
    const collectApprox = (elementId: string, kind: string, why: string) => {
      pendingApprox.push({ elementId, kind, why });
    };
    const outcome = appendElementGeometry(builder, model, el, detail, radialSegments, creaseAngleDeg, warn, collectApprox, scope.kind === "elements", standing);
    currentElementOmitsPaint = false;
    const built = builder.build(materialIndexesOf(el));
    if (!built) {
      if (outcome === "planned") {
        skippedPlanned += 1;
        exclude("planned", el.id);
        recordSkip(el.kind, "Planned record: not placed as built geometry yet.");
      } else if (outcome === "no_provider") {
        skippedNoProvider += 1;
        noProviderKindSet.add(el.kind);
        exclude("no-provider", el.id);
        recordSkip(el.kind, "No 3D geometry provider is registered for this element kind.");
      } else if (outcome === "handled") {
        skippedNoGeometry += 1;
        exclude("no-geometry", el.id);
        recordSkip(el.kind, "No 3D mesh geometry was produced for this record.");
      } else if (outcome === "non_geometric") {
        recordSkip(el.kind, nonGeometricReason(el.kind));
        if (scope.kind === "elements") {
          skippedNoGeometry += 1;
          exclude("non-physical", el.id);
        }
      } else if (scope.kind === "elements") {
        // An element the caller explicitly named produced no 3D mesh.
        skippedNoGeometry += 1;
        exclude("void-only", el.id);
        recordSkip(el.kind, "Void-only record: cuts its host geometry and has no standalone 3D mesh.");
      }
      continue;
    }
    for (const item of pendingApprox) approx(item.elementId, item.kind, item.why);
    if (currentElementOmitsPaint) {
      approx(el.id, "surface_artwork_omitted", `${el.id}: surface artwork is omitted from mesh exports.`);
    }
    included.add(el.id);
    if (el.kind === "part_type") typeDefinitions += 1;
    const type = el.kind === "part" ? model.elements[el.typeId] : el;
    if (type?.kind === "part_type") {
      const uprightForParam = Boolean(type.definition.visualAsset) || !(el.kind === "part" && el.mount === "on_side");
      let hasDetailed = detailedTypes.has(type.id);
      if (!hasDetailed && uprightForParam && !checkedDetailedTypes.has(type.id)) {
        hasDetailed = Boolean(partVisual(type.definition, el.kind === "part" ? el : { values: {} }));
        if (hasDetailed) detailedTypes.set(type.id, type);
        else checkedDetailedTypes.add(type.id);
      }
      if (hasDetailed && uprightForParam) {
        approx(
          el.id,
          "detailed_model_omitted",
          `${el.id}: exported using its simpler shape; the detailed 3D model on "${elementDisplayName(model, type)}" is omitted from mesh exports.`,
        );
      }
    }
    for (let i = 0; i < built.positions.length; i += 3) {
      const x = built.positions[i] ?? 0;
      const y = built.positions[i + 1] ?? 0;
      const z = built.positions[i + 2] ?? 0;
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (z < minZ) minZ = z;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
      if (z > maxZ) maxZ = z;
    }
    nodes.push({
      id: el.id,
      name: elementDisplayName(model, el),
      kind: el.kind,
      ...built,
    });
  }

  const noProviderKinds = [...noProviderKindSet].sort();
  if (skippedNoProvider > 0) {
    warn(
      `Skipped ${skippedNoProvider} element${skippedNoProvider === 1 ? "" : "s"} (${noProviderKinds.join(", ")}) because no 3D geometry provider is registered for ${noProviderKinds.length === 1 ? "that kind" : "those kinds"} (install/enable the add-on to include them).`,
    );
  }

  const skipped: ExportSkippedCounts = {
    planned: skippedPlanned,
    noGeometry: skippedNoGeometry,
    noProvider: skippedNoProvider,
    noProviderKinds,
  };

  const hasPartType = selected.some((el) => el.kind === "part_type");
  const shouldCenter =
    options.centerAtOrigin !== undefined
      ? options.centerAtOrigin
      : scope.kind === "elements" && (nodes.length === 1 || hasPartType);

  let boundsMm: ExportMeshScene["boundsMm"] =
    nodes.length > 0 && Number.isFinite(minX)
      ? { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] }
      : null;

  let originMm: MeshSceneFacts["originMm"] = boundsMm ? [0, 0, 0] : null;
  let rebased = false;
  if (boundsMm) {
    let shift: readonly [number, number, number] | null = null;
    if (options.originShiftMm) {
      shift = options.originShiftMm;
    } else if (shouldCenter) {
      shift = [(boundsMm.min[0] + boundsMm.max[0]) / 2, (boundsMm.min[1] + boundsMm.max[1]) / 2, boundsMm.min[2]];
    } else if (options.centerAtOrigin === undefined && options.autoRebaseThresholdMm !== undefined && options.autoRebaseThresholdMm > 0) {
      const cx = (boundsMm.min[0] + boundsMm.max[0]) / 2;
      const cy = (boundsMm.min[1] + boundsMm.max[1]) / 2;
      if (Math.hypot(cx, cy) > options.autoRebaseThresholdMm) {
        shift = [cx, cy, boundsMm.min[2]];
      }
    }
    if (shift) {
      const [ox, oy, oz] = shift;
      originMm = [ox, oy, oz];
      rebased = true;
      boundsMm = {
        min: [boundsMm.min[0] - ox, boundsMm.min[1] - oy, boundsMm.min[2] - oz],
        max: [boundsMm.max[0] - ox, boundsMm.max[1] - oy, boundsMm.max[2] - oz],
      };
    }
  }
  if (omitsPaint) warn("This mesh leaves out surface artwork. Check the 3D view for painted lettering, logos and other details.");
  if (detailedTypes.size > 0) {
    // Types can share a name. Each gets one of its own, so none drops out of the list or its count.
    let named = [...detailedTypes.values()].map((type) => ({ type, name: elementDisplayName(model, type) }));
    for (let pass = 0; new Set(named.map(({ name }) => name)).size < named.length; pass++) {
      const uses = new Map<string, number>();
      for (const { name } of named) uses.set(name, (uses.get(name) ?? 0) + 1);
      // First the family's name, then the type's id. A name someone typed can match either, so it repeats until none do.
      named = named.map(({ type, name }) => ({ type, name: uses.get(name) === 1 ? name : pass === 0 ? `${type.definition.familyName} ${type.definition.typeName}`.trim() : `${name} (${type.id})` }));
    }
    const names = named.map(({ name }) => name).sort((a, b) => a.localeCompare(b));
    warn(`This mesh leaves out the detailed 3D model attached to ${listWords(names, 5)}. Each part has its own simpler shape instead. Check the 3D view for the full detail.`);
  }
  const [ox, oy, oz] = originMm ?? [0, 0, 0];
  // Account for both the scene in mm and the converted writer coordinates.
  const scale = UNIT_SCALE_FROM_MM[options.float32Unit ?? "mm"];
  const limitMm = Math.min(firstCoarseFloat32Coordinate(1), firstCoarseFloat32Coordinate(scale) / scale);
  if (!options.doublePrecision && boundsMm && [...boundsMm.min, ...boundsMm.max].some(n => Math.abs(n) >= limitMm)) {
    warn("Large coordinates can lose millimetre detail in single-precision geometry. Set originShiftMm or centerAtOrigin and retain the mesh origin for placement.");
  }
  // Keep georeferenced coordinates in doubles for writers that can encode them (OBJ, CAD).
  const Positions = options.doublePrecision ? Float64Array : Float32Array;
  const finalNodes: ExportMeshNode[] = nodes.map(node => {
    const src = node.positions;
    if (!rebased) return { ...node, positions: new Positions(src) };
    const positions = new Positions(src.length);
    for (let i = 0; i < src.length; i += 3) {
      // A coordinate an add-on's body left out is NaN here, as it is in a scene that isn't centred.
      positions[i] = (src[i] ?? NaN) - ox;
      positions[i + 1] = (src[i + 1] ?? NaN) - oy;
      positions[i + 2] = (src[i + 2] ?? NaN) - oz;
    }
    return { ...node, positions };
  });

  let triangleCount = 0;
  let vertexCount = 0;
  for (const node of finalNodes) {
    triangleCount += node.indices.length / 3;
    vertexCount += node.positions.length / 3;
  }

  const skippedKinds: ExportSkippedKind[] = [...skippedByKey.values()].sort(
    (a, b) => b.count - a.count || a.kind.localeCompare(b.kind) || a.reason.localeCompare(b.reason),
  );
  const approximated = [...approximatedList].sort(
    (a, b) => a.elementId.localeCompare(b.elementId) || a.kind.localeCompare(b.kind),
  );

  return {
    nodes: finalNodes,
    materials,
    warnings,
    skipped,
    boundsMm,
    triangleCount,
    vertexCount,
    centered: rebased,
    skippedKinds,
    approximated,
    facts: {
      detail,
      centered: rebased,
      originMm,
      sourceFrame: nodes.length === 0 ? "empty" : typeDefinitions === 0 ? "model" : typeDefinitions === nodes.length ? "part-type-local" : "mixed",
      included: included.read(),
      excluded: [...excluded].sort(([a], [b]) => a.localeCompare(b)).map(([reason, sample]) => ({ reason, ...sample.read() })),
    },
  };
}
