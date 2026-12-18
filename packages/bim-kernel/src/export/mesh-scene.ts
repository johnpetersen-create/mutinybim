import { asCeiling, ceilingReference, ceilingSlope } from "../ceilings/read";
import { rectangularBeamPrism } from "../elements/beam-prism";
import { componentBaseMm, storedComponentHeightMm } from "../elements/component-box";
import { perp, sub, tiltedZ, unit, type Tilt } from "../geometry";
import { hostSolidBlocks } from "../hosting/voids";
import { classSolidsOf, hasClassSolids, type ClassSolidPart } from "../kinds/class-solids-point";
import { kindRowOf } from "../kinds/rows";
import { loadPointPosition } from "../load-points/model";
import { materialOf, parseHexColor, resolveElementMaterial } from "../materials/registry";
import { partGeometryReady, partMesh } from "../part-model/engine";
import type { DetailLevel } from "../part-model/schema";
import { mountedPositions } from "../part-mount";
import { lyingMesh } from "../part-lying";
import { placedGeometry, placedIntakePrimitives } from "../part-placed";
import { localBounds, partToWorld, resolveGeometry, type ResolvedPrimitive } from "../parts";
import { slabTop } from "../placement/slab-top";
import { wallBodyProfile } from "../placement/surface-bind";
import { columnVerticalSpan } from "../placement/top-tie";
import { activeClassRegistry } from "../registry";
import type { KindSolidShape } from "../registry/kind-row-faces";
import { fittingBody, ringPoint, segmentRings, straightPiece, widthAxisFor, type Ring } from "../routing/fittings/geometry";
import { flexRings } from "../routing/flex";
import { len3, p3, scale3, sub3, unit3 } from "../routing/geometry";
import { drawnWidth } from "../routing/pipe/geometry";
import { sizeHeight } from "../routing/rules";
import type { RunPoint, RunSize } from "../routing/types";
import { serviceById } from "../services/registry";
import { elementValues } from "../store";
import type { BimElement, ElementId, ModelState, PartInstance, PartTypeElement, Vec2 } from "../types";
import { meshIdSample, type MeshExclusion, type MeshSceneFacts } from "./mesh-manifest";
import type { ExportScope } from "./target-point";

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
}

export interface ExportMeshNode {
  readonly id: string;
  readonly name: string;
  readonly kind: string;
  readonly materialIndex: number;
  /** Vertex positions in millimetres (Z-up, right-handed), length = vertexCount * 3. */
  readonly positions: Float32Array;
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

export interface CollectedExportMeshScene extends ExportMeshScene {
  readonly facts: MeshSceneFacts;
}

const DEFAULT_WALL_HEIGHT_MM = 10 * 304.8;
const CEILING_THICKNESS_MM = 20;
const RADIAL_SEGMENTS: Readonly<Record<ExportDetail, number>> = { fine: 32, medium: 20, coarse: 12 };

const cross3 = (a: RunPoint, b: RunPoint): RunPoint => p3(a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x);
const lift = (p: RunPoint, dz: number): RunPoint => p3(p.x, p.y, p.z + dz);

function radialSegmentsFor(detail: ExportDetail): number {
  return RADIAL_SEGMENTS[detail];
}

function srgbToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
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

function levelElevation(model: ModelState, levelId: string | undefined): number {
  if (!levelId) return 0;
  const level = model.elements[levelId];
  return level?.kind === "level" ? level.elevationMm : 0;
}

function elementLevelId(model: ModelState, el: BimElement): string | null {
  if ("levelId" in el && typeof el.levelId === "string") return el.levelId;
  const levelName = el.partition?.level;
  if (!levelName) return null;
  for (const cand of elementValues(model.elements)) {
    if (cand.kind === "level" && cand.name === levelName) return cand.id;
  }
  return null;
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

/** Mutable triangle soup accumulator in millimetres (Z-up) with explicit per-vertex normals. */
class MeshBuilder {
  readonly pos: number[] = [];
  readonly nrm: number[] = [];
  readonly idx: number[] = [];

  addVertex(x: number, y: number, z: number, nx: number, ny: number, nz: number): number {
    const i = this.pos.length / 3;
    this.pos.push(x, y, z);
    this.nrm.push(nx, ny, nz);
    return i;
  }

  addTriangle(a: number, b: number, c: number): void {
    this.idx.push(a, b, c);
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
    this.idx.push(i0, i1, i2, i0, i2, i3);
  }

  build(): { positions: Float32Array; normals: Float32Array; indices: Uint32Array } | null {
    if (this.idx.length < 3 || this.pos.length < 9) return null;
    return {
      positions: Float32Array.from(this.pos),
      normals: Float32Array.from(this.nrm),
      indices: Uint32Array.from(this.idx),
    };
  }
}

function signedArea2(points: readonly Vec2[]): number {
  let s = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i] as Vec2;
    const b = points[(i + 1) % points.length] as Vec2;
    s += a.x * b.y - b.x * a.y;
  }
  return s / 2;
}

const cross2 = (o: Vec2, a: Vec2, b: Vec2): number => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);

function cleanRing2(points: readonly Vec2[]): Vec2[] {
  const out: Vec2[] = [];
  for (const p of points) {
    const last = out[out.length - 1];
    if (!last || Math.hypot(p.x - last.x, p.y - last.y) > 1e-6) out.push(p);
  }
  const first = out[0];
  const last = out[out.length - 1];
  if (out.length > 1 && first && last && Math.hypot(first.x - last.x, first.y - last.y) <= 1e-6) out.pop();
  return out;
}

function inTriangle2(p: Vec2, a: Vec2, b: Vec2, c: Vec2): boolean {
  return cross2(a, b, p) >= -1e-9 && cross2(b, c, p) >= -1e-9 && cross2(c, a, p) >= -1e-9;
}

/** Merge interior holes into an outer CCW ring via visible bridge edges (Eberly method). */
function mergeHolesIntoRing(outerRaw: readonly Vec2[], holesRaw: readonly (readonly Vec2[])[]): Vec2[] {
  let outer = cleanRing2(outerRaw);
  if (outer.length < 3) return [];
  if (signedArea2(outer) < 0) outer = [...outer].reverse();

  const holes: Vec2[][] = [];
  for (const raw of holesRaw) {
    let h = cleanRing2(raw);
    if (h.length < 3) continue;
    if (signedArea2(h) > 0) h = [...h].reverse(); // CW hole
    holes.push(h);
  }
  if (holes.length === 0) return outer;

  // Sort holes by rightmost X descending so each bridge only crosses previously unprocessed holes' exteriors.
  const ranked = holes
    .map((h) => {
      let maxIdx = 0;
      for (let i = 1; i < h.length; i++) {
        if ((h[i] as Vec2).x > (h[maxIdx] as Vec2).x) maxIdx = i;
      }
      return { h, maxIdx, maxX: (h[maxIdx] as Vec2).x };
    })
    .sort((a, b) => b.maxX - a.maxX);

  for (const { h, maxIdx } of ranked) {
    const m = h[maxIdx] as Vec2;
    // Shoot ray +X from m to find closest intersection with outer ring edges.
    let bestT = Infinity;
    let bestEdge = -1;
    let bestPt: Vec2 | null = null;
    for (let i = 0; i < outer.length; i++) {
      const a = outer[i] as Vec2;
      const b = outer[(i + 1) % outer.length] as Vec2;
      if ((a.y <= m.y && b.y > m.y) || (b.y <= m.y && a.y > m.y)) {
        const t = (m.y - a.y) / (b.y - a.y);
        const ix = a.x + t * (b.x - a.x);
        if (ix >= m.x - 1e-9 && ix - m.x < bestT) {
          bestT = ix - m.x;
          bestEdge = i;
          bestPt = { x: ix, y: m.y };
        }
      }
    }
    if (bestEdge < 0 || !bestPt) continue;
    const e0 = outer[bestEdge] as Vec2;
    const e1 = outer[(bestEdge + 1) % outer.length] as Vec2;
    let bridgeIdx = e0.x >= e1.x ? bestEdge : (bestEdge + 1) % outer.length;
    const p = outer[bridgeIdx] as Vec2;
    // Check if any reflex vertex lies inside triangle (m, bestPt, p); if so pick the one minimizing angle to +X.
    let bestAngle = Infinity;
    let bestDist = Infinity;
    for (let i = 0; i < outer.length; i++) {
      if (i === bridgeIdx) continue;
      const q = outer[i] as Vec2;
      if (q.x < m.x - 1e-9) continue;
      const inside = inTriangle2(q, m, bestPt, p) || inTriangle2(q, m, p, bestPt);
      if (!inside) continue;
      const dx = q.x - m.x;
      const dy = q.y - m.y;
      const dist = Math.hypot(dx, dy);
      if (dist < 1e-9) continue;
      const ang = Math.abs(Math.atan2(dy, dx));
      if (ang < bestAngle - 1e-9 || (Math.abs(ang - bestAngle) <= 1e-9 && dist < bestDist)) {
        bestAngle = ang;
        bestDist = dist;
        bridgeIdx = i;
      }
    }
    // Splice hole loop at bridgeIdx: outer[0..bridgeIdx], h[maxIdx..], h[..maxIdx], outer[bridgeIdx..]
    const rotatedHole: Vec2[] = [];
    for (let k = 0; k < h.length; k++) rotatedHole.push(h[(maxIdx + k) % h.length] as Vec2);
    rotatedHole.push(h[maxIdx] as Vec2);
    outer = [
      ...outer.slice(0, bridgeIdx + 1),
      ...rotatedHole,
      outer[bridgeIdx] as Vec2,
      ...outer.slice(bridgeIdx + 1),
    ];
  }
  return outer;
}

function triangulatePolygon2(points: readonly Vec2[]): number[] {
  const n = points.length;
  if (n < 3) return [];
  const ccw = signedArea2(points) >= 0;
  const ring = Array.from({ length: n }, (_, i) => (ccw ? i : n - 1 - i));
  const at = (i: number) => points[ring[i] as number] as Vec2;
  const out: number[] = [];
  let guard = n * n;
  while (ring.length > 3 && guard-- > 0) {
    let clipped = false;
    for (let i = 0; i < ring.length; i++) {
      const ia = (i + ring.length - 1) % ring.length;
      const ic = (i + 1) % ring.length;
      const a = at(ia);
      const b = at(i);
      const c = at(ic);
      if (cross2(a, b, c) <= 1e-9) continue;
      let blocked = false;
      for (let j = 0; j < ring.length && !blocked; j++) {
        if (j === ia || j === i || j === ic) continue;
        const q = at(j);
        if ((Math.abs(q.x - a.x) < 1e-9 && Math.abs(q.y - a.y) < 1e-9) || (Math.abs(q.x - b.x) < 1e-9 && Math.abs(q.y - b.y) < 1e-9) || (Math.abs(q.x - c.x) < 1e-9 && Math.abs(q.y - c.y) < 1e-9)) continue;
        blocked = inTriangle2(q, a, b, c);
      }
      if (blocked) continue;
      out.push(ring[ia] as number, ring[i] as number, ring[ic] as number);
      ring.splice(i, 1);
      clipped = true;
      break;
    }
    if (!clipped) break;
  }
  if (ring.length === 3) {
    out.push(ring[0] as number, ring[1] as number, ring[2] as number);
    return out;
  }
  for (let i = 1; i + 1 < ring.length; i++) out.push(ring[0] as number, ring[i] as number, ring[i + 1] as number);
  return out;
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

  // The plane gradient fixes one normal for every triangle on this cap.
  const top = builder.capVertex(unit3(p3(-(tilt1?.rise.x ?? 0), -(tilt1?.rise.y ?? 0), 1)));
  const bottom = builder.capVertex(unit3(p3(tilt0?.rise.x ?? 0, tilt0?.rise.y ?? 0, -1)));
  const hi = (p: Vec2) => top(p3(p.x, p.y, tiltedZ(z1, tilt1, p)));
  const lo = (p: Vec2) => bottom(p3(p.x, p.y, tiltedZ(z0, tilt0, p)));
  for (let i = 0; i < tris.length; i += 3) {
    const a = merged[tris[i]!]!, b = merged[tris[i + 1]!]!, c = merged[tris[i + 2]!]!;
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

function ringOutline(r: Ring, radialSegments: number): RunPoint[] {
  if (r.shape === "rect") return [0, 1, 2, 3].map((k) => ringPoint(r, Math.PI / 4 + (k * Math.PI) / 2));
  const out: RunPoint[] = [];
  for (let i = 0; i < radialSegments; i++) out.push(ringPoint(r, (2 * Math.PI * i) / radialSegments));
  return out;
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

function appendLoft(builder: MeshBuilder, r0: Ring, r1: Ring, radialSegments: number, cap0: boolean, cap1: boolean): void {
  const p0 = ringOutline(r0, radialSegments);
  const p1 = ringOutline(r1, radialSegments);
  const n = p0.length;
  if (n < 3 || p1.length !== n) return;
  const smooth = r0.shape !== "rect";

  // Check ring winding relative to loft axis (center1 - center0) so outward normals always point away from the tube center.
  const axis = sub3(r1.center, r0.center);
  const v0 = sub3(p0[0] as RunPoint, r0.center);
  const v1 = sub3(p0[1] as RunPoint, r0.center);
  const ringDot = cross3(v0, v1);
  const flip = ringDot.x * axis.x + ringDot.y * axis.y + ringDot.z * axis.z < 0;
  const ring0 = flip ? [...p0].reverse() : p0;
  const ring1 = flip ? [...p1].reverse() : p1;

  if (smooth) {
    const idx0: number[] = [];
    const idx1: number[] = [];
    for (let i = 0; i < n; i++) {
      const q0 = ring0[i] as RunPoint;
      const q1 = ring1[i] as RunPoint;
      const n0 = unit3(sub3(q0, r0.center));
      const n1 = unit3(sub3(q1, r1.center));
      idx0.push(builder.addVertex(q0.x, q0.y, q0.z, n0.x, n0.y, n0.z));
      idx1.push(builder.addVertex(q1.x, q1.y, q1.z, n1.x, n1.y, n1.z));
    }
    for (let i = 0; i < n; i++) {
      const next = (i + 1) % n;
      const a0 = idx0[i] as number;
      const b0 = idx0[next] as number;
      const b1 = idx1[next] as number;
      const a1 = idx1[i] as number;
      builder.addTriangle(a0, b0, b1);
      builder.addTriangle(a0, b1, a1);
    }
  } else {
    for (let i = 0; i < n; i++) {
      const next = (i + 1) % n;
      builder.addFlatQuad(ring0[i] as RunPoint, ring0[next] as RunPoint, ring1[next] as RunPoint, ring1[i] as RunPoint);
    }
  }

  const cap = ({ center, shape }: Ring, rim: readonly RunPoint[], reverse: boolean) => {
    const a = sub3(rim[0]!, center), b = sub3(rim[1]!, center);
    const normal = reverse ? cross3(b, a) : cross3(a, b);
    if (Math.hypot(normal.x, normal.y, normal.z) < 1e-9) return;
    const vertex = builder.capVertex(unit3(normal));
    const ids = rim.map(vertex);
    if (reverse) ids.reverse();
    // Flat ovals can have several collinear rim samples. A fan from one
    // of those points would produce zero-area triangles on the same edge.
    if (shape === "oval") {
      const middle = vertex(center);
      for (let i = 0; i < n; i++) builder.addTriangle(middle, ids[i]!, ids[(i + 1) % n]!);
      return;
    }
    // Round and rectangular caps need only n - 2 triangles.
    for (let i = 1; i + 1 < n; i++) builder.addTriangle(ids[0]!, ids[i]!, ids[i + 1]!);
  };
  if (cap0) cap(r0, ring0, true);
  if (cap1) cap(r1, ring1, false);
}

/**
 * Append a triangle mesh with angle-weighted crease-split vertex normals:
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

  // Adjacency: vertex index -> list of incident triangle indices
  const incident: number[][] = Array.from({ length: vertexCount }, () => []);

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
    (incident[i0] as number[]).push(t);
    (incident[i1] as number[]).push(t);
    (incident[i2] as number[]).push(t);
  }

  for (let t = 0; t < triCount; t++) {
    const area = faceArea[t] ?? 0;
    if (area <= 0) continue;
    const fnx = faceNx[t] ?? 0;
    const fny = faceNy[t] ?? 0;
    const fnz = faceNz[t] ?? 1;
    const cornerIndices: [number, number, number] = [0, 0, 0];
    for (let c = 0; c < 3; c++) {
      const vi = indices[t * 3 + c] ?? 0;
      let sx = 0;
      let sy = 0;
      let sz = 0;
      const adj = incident[vi] ?? [];
      for (let k = 0; k < adj.length; k++) {
        const ot = adj[k] as number;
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
  builder: MeshBuilder,
  prims: readonly ResolvedPrimitive[],
  radialSegments: number,
  toWorld: (lx: number, ly: number, lz: number) => RunPoint,
): void {
  for (const prim of prims) {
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
      const at = (i: number) => toWorld(shape.positions[i * 3]!, shape.positions[i * 3 + 1]!, shape.positions[i * 3 + 2]!);
      for (let t = 0; t + 2 < shape.indices.length; t += 3) {
        const [a, b, c] = [at(shape.indices[t]!), at(shape.indices[t + 1]!), at(shape.indices[t + 2]!)];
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
    for (const block of shape.blocks) {
      appendPrism(builder, block.outline, [], block.z0, block.z1, block.tilt0, block.tilt1);
    }
    return;
  }
  if (shape.form === "mesh") {
    const pos = shape.positionsMm instanceof Float32Array || shape.positionsMm instanceof Float64Array ? shape.positionsMm : Float64Array.from(shape.positionsMm);
    const idx = shape.indices instanceof Uint32Array ? shape.indices : Uint32Array.from(shape.indices);
    appendTriMeshWithCreaseNormals(builder, pos, idx, creaseAngleDeg);
    return;
  }
  const along = sub3(shape.b, shape.a);
  if (len3(along) < 1e-6) return;
  appendLoft(builder, sizeRing(shape.a, along, shape.size), sizeRing(shape.b, along, shape.size), radialSegments, true, true);
}

function appendClassSolidParts(builder: MeshBuilder, parts: readonly ClassSolidPart[], radialSegments: number, creaseAngleDeg: number): void {
  for (const part of parts) {
    appendKindSolidShape(builder, part.shape, radialSegments, creaseAngleDeg);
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

  const hasModeled = type.definition.model !== undefined;
  if (hasModeled && partGeometryReady()) {
    const local = partMesh(type.definition, el.values, detail);
    const mounted = mountedPositions(local.positions, el.mount);
    const worldPos = new Float64Array(mounted.length);
    for (let i = 0; i < mounted.length; i += 3) {
      const w = partToWorld(el, { x: mounted[i] ?? 0, y: mounted[i + 1] ?? 0 });
      worldPos[i] = w.x;
      worldPos[i + 1] = w.y;
      worldPos[i + 2] = z + (mounted[i + 2] ?? 0);
    }
    appendTriMeshWithCreaseNormals(builder, worldPos, local.indices, creaseAngleDeg);
    appendResolvedPrimitives(builder, placedIntakePrimitives(type, el), radialSegments, toWorld);
    return;
  }

  if (hasModeled && !partGeometryReady()) {
    warn(`${el.id}: the solid geometry engine is not loaded, so "${type.definition.typeName}" was exported from its simplified bounding geometry.`);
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
): void {
  const toLocal = (lx: number, ly: number, lz: number): RunPoint => p3(lx, ly, lz);
  if (el.definition.model !== undefined && partGeometryReady()) {
    const local = partMesh(el.definition, el.definition.typeValues, detail);
    appendTriMeshWithCreaseNormals(builder, local.positions, local.indices, creaseAngleDeg);
    return;
  }
  if (el.definition.model !== undefined && !partGeometryReady()) {
    warn(`${el.id}: the solid geometry engine is not loaded, so "${el.definition.typeName}" was exported from its simplified bounding geometry.`);
  }
  appendResolvedPrimitives(builder, resolveGeometry(el.definition, el.definition.typeValues), radialSegments, toLocal);
}

function defaultMaterialHexForElement(model: ModelState, el: BimElement): { hex: string; name: string; roughness: number; metallic: number } {
  if ("systemId" in el && typeof el.systemId === "string") {
    const sys = model.elements[el.systemId];
    if (sys?.kind === "mep_system") {
      if (sys.graphics?.colour && parseHexColor(sys.graphics.colour) !== null) {
        return { hex: sys.graphics.colour, name: sys.name || sys.systemKind, roughness: 0.45, metallic: 0.25 };
      }
      const svc = serviceById(sys.systemKind);
      if (svc?.graphics?.colour && parseHexColor(svc.graphics.colour) !== null) {
        return { hex: svc.graphics.colour, name: svc.label || sys.systemKind, roughness: 0.45, metallic: 0.25 };
      }
    }
  }
  switch (el.kind) {
    case "wall":
      return { hex: "#e2e5e8", name: "Wall default", roughness: 0.85, metallic: 0 };
    case "slab":
      return { hex: "#bfc5cc", name: "Slab default", roughness: 0.88, metallic: 0 };
    case "ceiling":
      return { hex: "#f1f3f5", name: "Ceiling default", roughness: 0.9, metallic: 0 };
    case "column":
    case "beam":
      return { hex: "#8e96a0", name: "Member default", roughness: 0.55, metallic: 0.35 };
    case "run_segment":
    case "run_fitting":
      return { hex: "#7b8a97", name: "Run default", roughness: 0.42, metallic: 0.45 };
    case "part":
    case "part_type":
      return { hex: "#c8d0d8", name: "Part default", roughness: 0.55, metallic: 0.2 };
    default:
      return { hex: "#cfd5dc", name: "Default surface", roughness: 0.78, metallic: 0 };
  }
}

function resolveMaterialForExport(model: ModelState, el: BimElement): Omit<ExportMaterial, "id"> & { key: string } {
  const mat = resolveElementMaterial(model, el);
  if (mat) {
    const alpha = clamp01(mat.opacity ?? 1, 1);
    const [r, g, b] = hexToLinearRgb(mat.color);
    return {
      key: `mat:${mat.id}`,
      name: mat.name,
      hexColor: mat.color,
      baseColorFactor: [r, g, b, alpha],
      metallicFactor: clamp01(mat.metalness ?? 0, 0),
      roughnessFactor: clamp01(mat.roughness ?? 0.8, 0.8),
      doubleSided: false,
      alphaMode: alpha < 0.99 ? "BLEND" : "OPAQUE",
    };
  }

  // Check part_type feature material fallback when typeValues has no explicit material_id.
  const partType = el.kind === "part_type" ? el : el.kind === "part" ? model.elements[el.typeId] : undefined;
  if (partType?.kind === "part_type") {
    const typeMatId = partType.definition.typeValues["material_id"];
    if (typeof typeMatId === "string") {
      const resolved = materialOf(typeMatId);
      if (resolved) {
        const alpha = clamp01(resolved.opacity ?? 1, 1);
        const [r, g, b] = hexToLinearRgb(resolved.color);
        return {
          key: `mat:${resolved.id}`,
          name: resolved.name,
          hexColor: resolved.color,
          baseColorFactor: [r, g, b, alpha],
          metallicFactor: clamp01(resolved.metalness ?? 0, 0),
          roughnessFactor: clamp01(resolved.roughness ?? 0.8, 0.8),
          doubleSided: false,
          alphaMode: alpha < 0.99 ? "BLEND" : "OPAQUE",
        };
      }
    }
    const defModel = partType.definition.model;
    if (defModel && "features" in defModel && Array.isArray(defModel.features)) {
      for (const f of defModel.features) {
        if (f && typeof f === "object" && "material" in f && typeof f.material === "string") {
          const resolved = materialOf(f.material);
          if (resolved) {
            const alpha = clamp01(resolved.opacity ?? 1, 1);
            const [r, g, b] = hexToLinearRgb(resolved.color);
            return {
              key: `mat:${resolved.id}`,
              name: resolved.name,
              hexColor: resolved.color,
              baseColorFactor: [r, g, b, alpha],
              metallicFactor: clamp01(resolved.metalness ?? 0, 0),
              roughnessFactor: clamp01(resolved.roughness ?? 0.8, 0.8),
              doubleSided: false,
              alphaMode: alpha < 0.99 ? "BLEND" : "OPAQUE",
            };
          }
        }
      }
    }
  }

  const fallback = defaultMaterialHexForElement(model, el);
  const [r, g, b] = hexToLinearRgb(fallback.hex);
  return {
    key: `fallback:${fallback.hex}:${fallback.roughness}:${fallback.metallic}`,
    name: fallback.name,
    hexColor: fallback.hex,
    baseColorFactor: [r, g, b, 1],
    metallicFactor: fallback.metallic,
    roughnessFactor: fallback.roughness,
    doubleSided: false,
    alphaMode: "OPAQUE",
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

function appendElementGeometry(
  builder: MeshBuilder,
  model: ModelState,
  el: BimElement,
  detail: ExportDetail,
  radialSegments: number,
  creaseAngleDeg: number,
  warn: (msg: string) => void,
): AppendOutcome {
  const recordLevelId = "levelId" in el && typeof el.levelId === "string" ? el.levelId : undefined;
  // Authored walls and beams carry their floor on the line placement, not a
  // flat levelId. Their body profiles and beam end offsets are floor-relative.
  const lineLevelId = (el.kind === "wall" || el.kind === "beam") && el.placement?.kind === "line" ? el.placement.levelId : undefined;
  // A component (furniture on Level 2) stands on its point placement's level.
  const pointLevelId = el.kind === "component" && el.placement?.kind === "point" ? el.placement.levelId : undefined;
  const floorMm = levelElevation(model, recordLevelId ?? lineLevelId ?? pointLevelId);

  if (el.kind === "part_type") {
    appendPartTypeDefinition(builder, el, detail, radialSegments, creaseAngleDeg, warn);
    return "handled";
  }

  if (el.kind === "part" && el.planned !== undefined) {
    return "planned";
  }

  if (hasClassSolids()) {
    const byClass = classSolidsOf(el, { elements: model.elements, floorMm }, activeClassRegistry());
    if (byClass && byClass.length > 0) {
      appendClassSolidParts(builder, byClass, radialSegments, creaseAngleDeg);
      return "handled";
    }
  }

  const kindRow = kindRowOf(el.kind);
  const kindSolidFace = kindRow?.solid;
  if (kindSolidFace) {
    const shape = kindSolidFace(el, { elements: model.elements, floorMm });
    if (shape) appendKindSolidShape(builder, shape, radialSegments, creaseAngleDeg);
    return "handled";
  }

  switch (el.kind) {
    case "part":
      appendPartInstance(builder, model, el, detail, radialSegments, creaseAngleDeg, warn);
      return "handled";
    case "wall": {
      const d = sub(el.end, el.start);
      if (Math.hypot(d.x, d.y) < 1e-6) return "handled";
      const n = perp(unit(d));
      const half = el.thickness / 2;
      const height = el.height > 0 ? el.height : DEFAULT_WALL_HEIGHT_MM;
      const profile = wallBodyProfile(el);
      const blocks = hostSolidBlocks(model.elements, el, height, profile);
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
      if (el.outline.length < 3 || !(el.thickness > 0)) return "handled";
      const holes = el.placement?.kind === "area" && el.placement.holes ? el.placement.holes : [];
      const t = slabTop(el);
      const top = floorMm + t.topMm;
      appendPrism(builder, el.outline, holes, top - el.thickness, top, t.tilt, t.tilt);
      return "handled";
    }
    case "ceiling": {
      const c = asCeiling(el);
      if (!c || c.outline.length < 3) return "handled";
      const zBase = levelElevation(model, c.levelId) + c.heightMm;
      const slope = ceilingSlope(c);
      const tilt: Tilt | undefined = slope
        ? {
            at: ceilingReference(c),
            rise: {
              x: Math.cos((slope.directionDeg * Math.PI) / 180) * slope.pitch,
              y: Math.sin((slope.directionDeg * Math.PI) / 180) * slope.pitch,
            },
          }
        : undefined;
      appendPrism(builder, c.outline, c.holes ?? [], zBase, zBase + CEILING_THICKNESS_MM, tilt, tilt);
      return "handled";
    }
    case "column": {
      const hx = el.size.x / 2;
      const hy = el.size.y / 2;
      const c = el.position;
      const span = columnVerticalSpan(model.elements, el, floorMm, DEFAULT_WALL_HEIGHT_MM);
      const rad = el.placement?.kind === "point" && el.placement.rotationDeg ? (el.placement.rotationDeg * Math.PI) / 180 : 0;
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      const rot = (dx: number, dy: number): Vec2 => ({ x: c.x + dx * cos - dy * sin, y: c.y + dx * sin + dy * cos });
      appendPrism(builder, [rot(-hx, -hy), rot(hx, -hy), rot(hx, hy), rot(-hx, hy)], [], span.baseZMm, span.topZMm);
      return "handled";
    }
    case "beam": {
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
      const a = lift(el.start, z);
      const b = lift(el.end, z);
      const along = sub3(b, a);
      if (len3(along) < 1e-6) return "handled";
      const fromLibrary = [el.links.start, el.links.end].some((l) => {
        const f = l ? model.elements[l.elementId] : undefined;
        return f?.kind === "run_fitting" && f.family !== undefined;
      });
      const piece = fromLibrary ? straightPiece(model.elements, el) : null;
      if (piece && piece.lengthMm <= 0) return "handled";
      const s = piece ? lift(piece.start, z) : a;
      const e = piece ? lift(piece.end, z) : b;
      const rings = el.size.shape === "rect" || el.size.shape === "oval" || el.size.shape === "round" ? segmentRings(model.elements, el) : null;
      const end0 = rings ? { ...rings.start, center: s } : sizeRing(s, along, el.size);
      const end1 = rings ? { ...rings.end, center: e } : sizeRing(e, along, el.size);
      appendLoft(builder, end0, end1, radialSegments, true, true);
      return "handled";
    }
    case "run_fitting": {
      const z = levelElevation(model, el.levelId);
      const center = lift(el.position, z);
      let wrote = false;
      if (el.family !== undefined) {
        const body = fittingBody(model.elements, el);
        for (const tube of body.tubes) {
          const rings = tube.rings.map((r) => ({ ...r, center: lift(r.center, z) }));
          for (let i = 0; i + 1 < rings.length; i++) {
            const r0 = rings[i];
            const r1 = rings[i + 1];
            if (r0 && r1) {
              appendLoft(builder, r0, r1, radialSegments, i === 0, i + 2 === rings.length);
              wrote = true;
            }
          }
        }
      }
      if (!wrote) {
        for (const port of el.ports) {
          const p = lift(port.position, z);
          const along = sub3(center, p);
          if (len3(along) < 1) continue;
          appendLoft(builder, sizeRing(p, along, port.size), sizeRing(center, along, port.size), radialSegments, true, false);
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
      return "handled";
    }
    case "component": {
      // A furniture or casework height of its own, from its base; else 900 from the floor, as always.
      const height = storedComponentHeightMm(el) ?? 900;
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
      .filter((el) => !("deleted" in el && el.deleted) && el.kind !== "part_type" && elementLevelId(model, el) === scope.levelId)
      .sort((a, b) => a.id.localeCompare(b.id));
  }
  return elementValues(model.elements)
    .filter((el) => !("deleted" in el && el.deleted) && el.kind !== "part_type")
    .sort((a, b) => a.id.localeCompare(b.id));
}

/**
 * Extract a deterministic, high-detail 3D mesh scene for `scope` in `model`.
 * Every position is in millimetres (right-handed Z-up) with outward normals.
 */
export function extractExportScene(model: ModelState, scope: ExportScope, options: ExportMeshOptions = {}): CollectedExportMeshScene {
  const detail: ExportDetail = options.detail === "coarse" || options.detail === "medium" ? options.detail : "fine";
  const radialSegments = radialSegmentsFor(detail);
  const creaseAngleDeg = typeof options.creaseAngleDeg === "number" && Number.isFinite(options.creaseAngleDeg) ? options.creaseAngleDeg : 38;

  const warnings: string[] = [];
  const warn = (msg: string) => {
    warnings.push(msg);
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
  const selected = selectElementsForScope(model, scope, warn, (id) => exclude("missing", id));
  const materialMap = new Map<string, number>();
  const materials: ExportMaterial[] = [];

  const getMaterialIndex = (el: BimElement): number => {
    const mat = resolveMaterialForExport(model, el);
    const existing = materialMap.get(mat.key);
    if (existing !== undefined) return existing;
    const idx = materials.length;
    materialMap.set(mat.key, idx);
    materials.push({
      id: mat.key,
      name: mat.name,
      baseColorFactor: mat.baseColorFactor,
      hexColor: mat.hexColor,
      metallicFactor: mat.metallicFactor,
      roughnessFactor: mat.roughnessFactor,
      doubleSided: mat.doubleSided,
      alphaMode: mat.alphaMode,
    });
    return idx;
  };

  const nodes: ExportMeshNode[] = [];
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

  for (const el of selected) {
    const builder = new MeshBuilder();
    const outcome = appendElementGeometry(builder, model, el, detail, radialSegments, creaseAngleDeg, warn);
    const built = builder.build();
    if (!built) {
      if (outcome === "planned") {
        skippedPlanned += 1;
        exclude("planned", el.id);
      } else if (outcome === "no_provider") {
        skippedNoProvider += 1;
        noProviderKindSet.add(el.kind);
        exclude("no-provider", el.id);
      } else if (outcome === "handled") {
        skippedNoGeometry += 1;
        exclude("no-geometry", el.id);
      } else if (scope.kind === "elements") {
        // An element the caller explicitly named produced no 3D mesh.
        skippedNoGeometry += 1;
        exclude(outcome === "bare_opening" ? "void-only" : "non-physical", el.id);
      }
      continue;
    }
    included.add(el.id);
    if (el.kind === "part_type") typeDefinitions += 1;
    const materialIndex = getMaterialIndex(el);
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
      materialIndex,
      positions: built.positions,
      normals: built.normals,
      indices: built.indices,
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

  let finalNodes = nodes;
  let boundsMm: ExportMeshScene["boundsMm"] =
    nodes.length > 0 && Number.isFinite(minX)
      ? { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] }
      : null;

  let originMm: MeshSceneFacts["originMm"] = boundsMm ? [0, 0, 0] : null;
  if (shouldCenter && boundsMm) {
    const cx = (boundsMm.min[0] + boundsMm.max[0]) / 2;
    const cy = (boundsMm.min[1] + boundsMm.max[1]) / 2;
    const cz = boundsMm.min[2];
    originMm = [cx, cy, cz];
    finalNodes = nodes.map((node) => {
      const shifted = new Float32Array(node.positions.length);
      for (let i = 0; i < node.positions.length; i += 3) {
        shifted[i] = (node.positions[i] ?? 0) - cx;
        shifted[i + 1] = (node.positions[i + 1] ?? 0) - cy;
        shifted[i + 2] = (node.positions[i + 2] ?? 0) - cz;
      }
      return { ...node, positions: shifted };
    });
    boundsMm = {
      min: [boundsMm.min[0] - cx, boundsMm.min[1] - cy, 0],
      max: [boundsMm.max[0] - cx, boundsMm.max[1] - cy, boundsMm.max[2] - cz],
    };
  }

  let triangleCount = 0;
  let vertexCount = 0;
  for (const node of finalNodes) {
    triangleCount += node.indices.length / 3;
    vertexCount += node.positions.length / 3;
  }

  return {
    nodes: finalNodes,
    materials,
    warnings,
    skipped,
    boundsMm,
    triangleCount,
    vertexCount,
    centered: shouldCenter && boundsMm !== null,
    facts: {
      detail,
      centered: shouldCenter && boundsMm !== null,
      originMm,
      sourceFrame: nodes.length === 0 ? "empty" : typeDefinitions === 0 ? "model" : typeDefinitions === nodes.length ? "part-type-local" : "mixed",
      included: included.read(),
      excluded: [...excluded].sort(([a], [b]) => a.localeCompare(b)).map(([reason, sample]) => ({ reason, ...sample.read() })),
    },
  };
}
