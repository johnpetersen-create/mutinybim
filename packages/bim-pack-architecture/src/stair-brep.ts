import { convexHullCcw, pointSegmentDistanceMm, signedClosedTriangleMeshVolumeM3, withoutPointsOnEdges, type ImportIndexedMesh, type Vec2 } from "@permitzip/bim-kernel";

/**
 * Straight stair flights and flat landings read from closed triangulated meshes
 * (IFC faceted breps and closed face sets). Only horizontal upward-facing
 * surfaces are examined: vertical risers, sloped soffits, undersides and sloped
 * stringers are ignored, and narrow trim strips (nosings, riser caps, stringer
 * end-caps) below `TREAD_MIN_MM` are filtered out. A flight converts only when
 * its treads are plain rectangles climbing in one straight line at uniform
 * going, rise, depth and width; flat landings and turning, winder, curved or
 * irregular meshes return specific reasons so they stay linked honestly.
 */

const FLAT_MM = 1;
const HORIZONTAL_COS = 0.9995;
const TREAD_MIN_MM = 100;
const MIN_RISER_MM = 50;
const LANDING_MAX_HEIGHT_MM = 600;
const STEP_MM = 2;
const DRAWN_MM = 10;
const MAX_NOSING_MM = 60;
const RECT_AREA_MIN_RATIO = 0.97;
const RECT_AREA_MAX_RATIO = 1.01;
const SNAP_MM = 0.05;
const VERTEX_JOIN_MM = 0.1;
const T_JUNCTION_MM = 0.5;
const MAX_STAIR_MESH_TRIANGLES = 20_000;
const MAX_COMPONENT_TRIANGLES = 2_000;

export interface StairBrepTread {
  readonly outline: readonly Vec2[];
  readonly bottom: number;
  readonly top: number;
  readonly area: number;
  readonly centre: Vec2;
}

export type StairBrepReading =
  | { readonly kind: "treads"; readonly treads: readonly StairBrepTread[]; readonly zMin: number; readonly zMax: number }
  | { readonly kind: "landing"; readonly zMin: number; readonly zMax: number }
  | { readonly kind: "invalid"; readonly reason: string };

export interface StraightBrepFlight {
  readonly treads: readonly StairBrepTread[];
  readonly start: Vec2;
  readonly end: Vec2;
  readonly u: Vec2;
  readonly widthMm: number;
  readonly goingMm: number;
  readonly riseMm: number;
  readonly risers: number;
  readonly z0: number;
  readonly z1: number;
}

interface UpTri {
  readonly a: Vec2;
  readonly b: Vec2;
  readonly c: Vec2;
  readonly z: number;
  readonly area: number;
  readonly cx: number;
  readonly cy: number;
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
}

const dot2 = (a: Vec2, b: Vec2): number => a.x * b.x + a.y * b.y;
const minus2 = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x - b.x, y: a.y - b.y });

function key2(p: Vec2, step = SNAP_MM): string {
  return `${Math.round(p.x / step)},${Math.round(p.y / step)}`;
}

function narrowestWidth(points: readonly Vec2[]): number {
  const h = convexHullCcw(points);
  if (h.length < 3) return 0;
  let best = Infinity;
  for (let i = 0; i < h.length; i++) {
    const a = h[i] as Vec2;
    const b = h[(i + 1) % h.length] as Vec2;
    const l = Math.hypot(b.x - a.x, b.y - a.y);
    if (l < 1e-6) continue;
    const nx = -(b.y - a.y) / l;
    const ny = (b.x - a.x) / l;
    let lo = Infinity;
    let hi = -Infinity;
    for (const p of h) {
      const d = (p.x - a.x) * nx + (p.y - a.y) * ny;
      if (d < lo) lo = d;
      if (d > hi) hi = d;
    }
    best = Math.min(best, hi - lo);
  }
  return Number.isFinite(best) ? best : 0;
}

function trianglesTouch(t1: UpTri, t2: UpTri): boolean {
  if (t1.maxX + T_JUNCTION_MM < t2.minX || t2.maxX + T_JUNCTION_MM < t1.minX
    || t1.maxY + T_JUNCTION_MM < t2.minY || t2.maxY + T_JUNCTION_MM < t1.minY) return false;
  const e1: readonly (readonly [Vec2, Vec2])[] = [[t1.a, t1.b], [t1.b, t1.c], [t1.c, t1.a]];
  const e2: readonly (readonly [Vec2, Vec2])[] = [[t2.a, t2.b], [t2.b, t2.c], [t2.c, t2.a]];
  for (const p of [t1.a, t1.b, t1.c]) for (const [a, b] of e2) if (pointSegmentDistanceMm(p, a, b) <= T_JUNCTION_MM) return true;
  for (const p of [t2.a, t2.b, t2.c]) for (const [a, b] of e1) if (pointSegmentDistanceMm(p, a, b) <= T_JUNCTION_MM) return true;
  return false;
}

/**
 * Reconstruct the single outer boundary loop of a connected set of coplanar
 * CCW 2D triangles, splitting edges at interior T-junction vertices before
 * cancelling opposite directed interior edges. Returns null if the boundary has
 * holes or non-manifold junctions.
 */
function componentOutline(tris: readonly UpTri[]): Vec2[] | null {
  const vertexByKey = new Map<string, Vec2>();
  const rawEdges: [string, string][] = [];
  for (const t of tris) {
    const ka = key2(t.a);
    const kb = key2(t.b);
    const kc = key2(t.c);
    if (!vertexByKey.has(ka)) vertexByKey.set(ka, t.a);
    if (!vertexByKey.has(kb)) vertexByKey.set(kb, t.b);
    if (!vertexByKey.has(kc)) vertexByKey.set(kc, t.c);
    if (ka !== kb) rawEdges.push([ka, kb]);
    if (kb !== kc) rawEdges.push([kb, kc]);
    if (kc !== ka) rawEdges.push([kc, ka]);
  }
  const vertices = [...vertexByKey.entries()];
  // Split edges at any vertex lying strictly inside the segment (handles T-junction seams).
  const dirCount = new Map<string, number>();
  const pushEdge = (u: string, v: string): void => {
    if (u === v) return;
    const rev = `${v}>${u}`;
    const revCount = dirCount.get(rev) ?? 0;
    if (revCount > 0) {
      if (revCount === 1) dirCount.delete(rev);
      else dirCount.set(rev, revCount - 1);
    } else {
      const fwd = `${u}>${v}`;
      dirCount.set(fwd, (dirCount.get(fwd) ?? 0) + 1);
    }
  };
  for (const [uk, vk] of rawEdges) {
    const p = vertexByKey.get(uk) as Vec2;
    const q = vertexByKey.get(vk) as Vec2;
    const dx = q.x - p.x;
    const dy = q.y - p.y;
    const len = Math.hypot(dx, dy);
    if (len < SNAP_MM) continue;
    const splits: { readonly k: string; readonly t: number }[] = [];
    for (const [wk, w] of vertices) {
      if (wk === uk || wk === vk) continue;
      const proj = ((w.x - p.x) * dx + (w.y - p.y) * dy) / len;
      if (proj <= VERTEX_JOIN_MM || proj >= len - VERTEX_JOIN_MM) continue;
      const perp = Math.abs((w.x - p.x) * dy - (w.y - p.y) * dx) / len;
      if (perp <= VERTEX_JOIN_MM) splits.push({ k: wk, t: proj });
    }
    if (splits.length === 0) {
      pushEdge(uk, vk);
    } else {
      splits.sort((a, b) => a.t - b.t);
      let prev = uk;
      for (const s of splits) {
        pushEdge(prev, s.k);
        prev = s.k;
      }
      pushEdge(prev, vk);
    }
  }
  const next = new Map<string, string[]>();
  for (const [edge, count] of dirCount) {
    if (count !== 1) return null;
    const sep = edge.indexOf(">");
    const u = edge.slice(0, sep);
    const v = edge.slice(sep + 1);
    const list = next.get(u);
    if (list) list.push(v);
    else next.set(u, [v]);
  }
  if (next.size < 3) return null;
  for (const ends of next.values()) if (ends.length !== 1) return null;
  const visited = new Set<string>();
  const loops: Vec2[][] = [];
  for (const start of next.keys()) {
    if (visited.has(start)) continue;
    const loop: Vec2[] = [];
    let cur: string | undefined = start;
    while (cur !== undefined && !visited.has(cur)) {
      visited.add(cur);
      loop.push(vertexByKey.get(cur) as Vec2);
      cur = next.get(cur)?.[0];
    }
    if (cur !== start || loop.length < 3) return null;
    loops.push(loop);
  }
  // Reject surfaces with inner holes or multiple disjoint loops.
  if (loops.length !== 1) return null;
  const simplified = withoutPointsOnEdges(loops[0] as Vec2[]);
  return simplified.length >= 3 ? simplified : null;
}

/**
 * Extract rising tread surfaces (or detect a single flat landing) from one or
 * more closed triangulated meshes in world millimetres.
 */
export function readStairMeshTreads(meshes: readonly ImportIndexedMesh[]): StairBrepReading {
  let totalTris = 0;
  for (const m of meshes) {
    if (m.positionsMm.length < 9 || m.positionsMm.length % 3 !== 0 || m.indices.length < 3 || m.indices.length % 3 !== 0) {
      return { kind: "invalid", reason: "its shape is an incomplete mesh" };
    }
    totalTris += m.indices.length / 3;
    if (totalTris > MAX_STAIR_MESH_TRIANGLES) {
      return { kind: "invalid", reason: "its mesh has too many faces to read steps from" };
    }
  }
  if (totalTris === 0) return { kind: "invalid", reason: "its shape is an incomplete mesh" };

  let zMin = Infinity;
  let zMax = -Infinity;
  const upTris: UpTri[] = [];

  for (const m of meshes) {
    const pos = m.positionsMm;
    const indices = m.indices;
    const vCount = pos.length / 3;
    for (let i = 0; i < indices.length; i++) {
      const idx = indices[i];
      if (idx === undefined || !Number.isInteger(idx) || idx < 0 || idx >= vCount) {
        return { kind: "invalid", reason: "its shape is an incomplete mesh" };
      }
      const x = pos[3 * idx];
      const y = pos[3 * idx + 1];
      const z = pos[3 * idx + 2];
      if (x === undefined || y === undefined || z === undefined || !Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
        return { kind: "invalid", reason: "its shape is an incomplete mesh" };
      }
      if (z < zMin) zMin = z;
      if (z > zMax) zMax = z;
    }
    if (m.closed === false) return { kind: "invalid", reason: "its shape is an open mesh" };
    const volume = signedClosedTriangleMeshVolumeM3(pos, indices, true);
    if (volume === undefined) return { kind: "invalid", reason: "its shape is an open mesh" };
    if (Math.abs(volume) < 1e-3 / 6e9) return { kind: "invalid", reason: "its shape has no solid volume" };
    const orient = volume < 0 ? -1 : 1;

    for (let t = 0; t < indices.length; t += 3) {
      const i0 = indices[t] as number;
      const i1 = indices[t + 1] as number;
      const i2 = indices[t + 2] as number;
      const ax = pos[3 * i0] as number, ay = pos[3 * i0 + 1] as number, az = pos[3 * i0 + 2] as number;
      const bx = pos[3 * i1] as number, by = pos[3 * i1 + 1] as number, bz = pos[3 * i1 + 2] as number;
      const cx = pos[3 * i2] as number, cy = pos[3 * i2 + 1] as number, cz = pos[3 * i2 + 2] as number;
      const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
      const e2x = cx - ax, e2y = cy - ay, e2z = cz - az;
      const nx = e1y * e2z - e1z * e2y;
      const ny = e1z * e2x - e1x * e2z;
      const nz = e1x * e2y - e1y * e2x;
      const len = Math.hypot(nx, ny, nz);
      if (len < 2e-3) continue;
      if ((orient * nz) / len < HORIZONTAL_COS) continue;
      if (Math.max(az, bz, cz) - Math.min(az, bz, cz) > FLAT_MM) continue;
      const a: Vec2 = { x: ax, y: ay };
      const b: Vec2 = orient < 0 ? { x: cx, y: cy } : { x: bx, y: by };
      const c: Vec2 = orient < 0 ? { x: bx, y: by } : { x: cx, y: cy };
      upTris.push({
        a,
        b,
        c,
        z: (az + bz + cz) / 3,
        area: len / 2,
        cx: (a.x + b.x + c.x) / 3,
        cy: (a.y + b.y + c.y) / 3,
        minX: Math.min(a.x, b.x, c.x),
        maxX: Math.max(a.x, b.x, c.x),
        minY: Math.min(a.y, b.y, c.y),
        maxY: Math.max(a.y, b.y, c.y),
      });
    }
  }

  if (upTris.length === 0) {
    return { kind: "invalid", reason: "it has no level treads to read (a ramp or curved surface)" };
  }

  upTris.sort((a, b) => a.z - b.z);
  const firstTri = upTris[0];
  if (!firstTri) return { kind: "invalid", reason: "it has no level treads to read (a ramp or curved surface)" };
  const layers: UpTri[][] = [];
  let layerMinZ = firstTri.z;
  let curLayer: UpTri[] = [];
  for (const tri of upTris) {
    if (curLayer.length > 0 && tri.z - layerMinZ > FLAT_MM) {
      layers.push(curLayer);
      curLayer = [];
      layerMinZ = tri.z;
    }
    curLayer.push(tri);
  }
  if (curLayer.length > 0) layers.push(curLayer);

  const surfaces: { outline: Vec2[] | null; bottom: number; top: number; area: number; centre: Vec2 }[] = [];

  for (const layer of layers) {
    if (layer.length > MAX_COMPONENT_TRIANGLES) {
      return { kind: "invalid", reason: "its mesh has too many faces on one level to read steps from" };
    }
    const n = layer.length;
    const parent = Array.from({ length: n }, (_, i) => i);
    const find = (i: number): number => {
      while (parent[i] !== i) {
        parent[i] = parent[parent[i] as number] as number;
        i = parent[i] as number;
      }
      return i;
    };
    const unite = (i: number, j: number): void => {
      const ri = find(i);
      const rj = find(j);
      if (ri !== rj) parent[ri] = rj;
    };
    const byVertex = new Map<string, number>();
    for (let i = 0; i < n; i++) {
      const tri = layer[i] as UpTri;
      for (const p of [tri.a, tri.b, tri.c]) {
        const k = key2(p, VERTEX_JOIN_MM);
        const first = byVertex.get(k);
        if (first !== undefined) unite(i, first);
        else byVertex.set(k, i);
      }
    }
    // Merge components that meet along a T-junction without sharing a vertex.
    let rootCount = 0;
    for (let i = 0; i < n; i++) if (find(i) === i) rootCount++;
    if (rootCount > 1) {
      for (let i = 0; i < n; i++) {
        const ti = layer[i] as UpTri;
        for (let j = i + 1; j < n; j++) {
          if (find(i) !== find(j) && trianglesTouch(ti, layer[j] as UpTri)) unite(i, j);
        }
      }
    }
    const groups = new Map<number, UpTri[]>();
    for (let i = 0; i < n; i++) {
      const root = find(i);
      const g = groups.get(root);
      if (g) g.push(layer[i] as UpTri);
      else groups.set(root, [layer[i] as UpTri]);
    }

    for (const comp of groups.values()) {
      const pts: Vec2[] = [];
      let area = 0;
      let cx = 0;
      let cy = 0;
      let zSum = 0;
      for (const tri of comp) {
        pts.push(tri.a, tri.b, tri.c);
        area += tri.area;
        cx += tri.cx * tri.area;
        cy += tri.cy * tri.area;
        zSum += tri.z * tri.area;
      }
      if (area <= 0 || narrowestWidth(pts) < TREAD_MIN_MM) continue;
      surfaces.push({
        outline: componentOutline(comp),
        bottom: zMin,
        top: zSum / area,
        area,
        centre: { x: cx / area, y: cy / area },
      });
    }
  }

  if (surfaces.length === 0) {
    return { kind: "invalid", reason: "it has no treads wide enough to read" };
  }

  surfaces.sort((a, b) => a.top - b.top);
  const height = zMax - zMin;
  const first = surfaces[0];
  const last = surfaces[surfaces.length - 1];
  if (!first || !last) return { kind: "invalid", reason: "it has no treads wide enough to read" };

  if (surfaces.length === 1) {
    return height <= LANDING_MAX_HEIGHT_MM
      ? { kind: "landing", zMin, zMax }
      : { kind: "invalid", reason: "it has fewer than two treads to read" };
  }

  // Stacked flat layers (same centre) or a landing with a shallow top rebate.
  const allStacked = surfaces.every((s) => Math.hypot(s.centre.x - first.centre.x, s.centre.y - first.centre.y) <= FLAT_MM);
  if (allStacked || last.top - first.top < MIN_RISER_MM) {
    return height <= LANDING_MAX_HEIGHT_MM
      ? { kind: "landing", zMin, zMax }
      : { kind: "invalid", reason: "its steps don't climb in one straight line" };
  }

  for (let i = 1; i < surfaces.length; i++) {
    const prev = surfaces[i - 1];
    const curr = surfaces[i];
    if (prev && curr && curr.top - prev.top < STEP_MM) {
      return { kind: "invalid", reason: "it has more than one tread at one height" };
    }
  }

  const treads: StairBrepTread[] = [];
  for (const s of surfaces) {
    if (!s.outline || s.outline.length < 3) {
      return { kind: "invalid", reason: "a tread isn't a plain rectangle (winders, a curve or notches)" };
    }
    treads.push({ outline: s.outline, bottom: s.bottom, top: s.top, area: s.area, centre: s.centre });
  }
  return { kind: "treads", treads, zMin, zMax };
}

/**
 * Validate that rising tread surfaces form one straight, regular stair flight
 * (uniform going, rise, depth, width, and plain rectangular treads), returning
 * its foot, top, direction, width, going, rise and riser count.
 */
export function straightFlightFromTreads(treads: readonly StairBrepTread[]): StraightBrepFlight | string {
  const first = treads[0];
  const last = treads[treads.length - 1];
  if (treads.length < 2 || !first || !last) return "it has fewer than two treads to read";
  const lo = first.centre;
  const hi = last.centre;
  const d = Math.hypot(hi.x - lo.x, hi.y - lo.y);
  if (d < FLAT_MM) return "its steps don't climb in plan";
  const u: Vec2 = { x: (hi.x - lo.x) / d, y: (hi.y - lo.y) / d };
  const n: Vec2 = { x: -u.y, y: u.x };
  const steps = treads.length - 1;
  const goingMm = d / steps;
  const riseMm = (last.top - first.top) / steps;
  if (goingMm < TREAD_MIN_MM) return "its treads are too narrow to form a stair run";
  if (riseMm < MIN_RISER_MM) return "its risers are too shallow to form a stair run";

  for (const [i, t] of treads.entries()) {
    const m = minus2(t.centre, lo);
    const off = t.top - first.top - i * riseMm;
    if (Math.abs(dot2(m, n)) > STEP_MM || Math.abs(dot2(m, u) - i * goingMm) > STEP_MM || Math.abs(off) > STEP_MM) {
      return "its steps don't climb in one straight line at one going and rise (turning, winders or a curve)";
    }
  }

  let c0 = Infinity;
  let c1 = -Infinity;
  for (const t of treads) {
    for (const q of t.outline) {
      const v = dot2(minus2(q, lo), n);
      if (v < c0) c0 = v;
      if (v > c1) c1 = v;
    }
  }

  let minDepth = Infinity;
  let maxDepth = -Infinity;
  for (const t of treads) {
    let a0 = Infinity, a1 = -Infinity;
    let tc0 = Infinity, tc1 = -Infinity;
    for (const q of t.outline) {
      const rel = minus2(q, lo);
      const a = dot2(rel, u);
      const c = dot2(rel, n);
      if (a < a0) a0 = a;
      if (a > a1) a1 = a;
      if (c < tc0) tc0 = c;
      if (c > tc1) tc1 = c;
    }
    if (tc0 - c0 > STEP_MM || c1 - tc1 > STEP_MM) {
      return "its treads aren't all the same width";
    }
    const depth = a1 - a0;
    const width = tc1 - tc0;
    const rectArea = depth * width;
    if (!(rectArea > 0) || t.area < rectArea * RECT_AREA_MIN_RATIO || t.area > rectArea * RECT_AREA_MAX_RATIO) {
      return "a tread isn't a plain rectangle (winders, a curve or notches)";
    }
    if (depth < goingMm - DRAWN_MM || depth > goingMm + MAX_NOSING_MM) {
      return "its tread depth doesn't match its step going";
    }
    if (depth < minDepth) minDepth = depth;
    if (depth > maxDepth) maxDepth = depth;
  }

  if (maxDepth - minDepth > DRAWN_MM) {
    return "its treads aren't all the same depth";
  }

  const risers = treads.length + 1;
  const sideOffset = (c0 + c1) / 2;
  const sx = n.x * sideOffset;
  const sy = n.y * sideOffset;
  const at = (k: number): Vec2 => ({ x: lo.x + sx + u.x * k, y: lo.y + sy + u.y * k });
  const z0 = first.top - riseMm;
  return {
    treads,
    start: at(-goingMm / 2),
    end: at(d + goingMm / 2),
    u,
    widthMm: c1 - c0,
    goingMm,
    riseMm,
    risers,
    z0,
    z1: z0 + risers * riseMm,
  };
}
