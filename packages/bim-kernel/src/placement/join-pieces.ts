import { pointInPolygon } from "../drawing/polygon-clip";
import { tiltedZ, type Tilt } from "../geometry";
import { isConvexRing, signedPolygonArea, type PlanPoint } from "./area-pieces";
import type { PlanRings } from "./plan-rings";

/** Corners closer than this, mm, are one corner. */
const SAME_MM = 0.01;
/** The cost grows with corners times edges, so a body in more pieces than this keeps its pieces. */
const MAX_PIECES = 400;

/**
 * The inverse of `areaConvexPieces`: pieces that share edges and don't overlap, back as whole areas with their
 * holes. An edge two pieces share runs once each way and cancels; what is left is the boundary. An edge is first cut
 * at every corner that lies on it, because the pieces of a split area meet along parts of their edges. Outlines come
 * back counter-clockwise, holes clockwise, with no corners along a straight edge.
 *
 * Null when the pieces can't be read as whole areas: too many, one with no area, or a boundary that meets itself at a
 * corner. The caller then keeps the pieces.
 */
export function joinPlanPieces(pieces: readonly (readonly PlanPoint[])[]): PlanRings[] | null {
  if (pieces.length > MAX_PIECES) return null;
  const corners: PlanPoint[] = [];
  const grid = new Map<string, number[]>();
  // A corner is looked for in its own cell and the ones around it, so rounding at a cell's edge never splits it.
  const cornerOf = (p: PlanPoint): number => {
    const cx = Math.floor(p.x), cy = Math.floor(p.y);
    for (let x = cx - 1; x <= cx + 1; x++) for (let y = cy - 1; y <= cy + 1; y++) {
      for (const i of grid.get(`${x},${y}`) ?? []) {
        const q = corners[i];
        if (q && Math.hypot(q.x - p.x, q.y - p.y) <= SAME_MM) return i;
      }
    }
    const key = `${cx},${cy}`;
    const i = corners.push(p) - 1;
    grid.set(key, [...(grid.get(key) ?? []), i]);
    return i;
  };
  const rings: number[][] = [];
  for (const piece of pieces) {
    if (piece.some((p) => !Number.isFinite(p.x) || !Number.isFinite(p.y))) return null;
    const area = signedPolygonArea(piece);
    if (piece.length < 3 || area === 0) return null;
    const ring = (area < 0 ? [...piece].reverse() : piece).map(cornerOf);
    rings.push(ring.filter((c, i) => c !== ring[(i + 1) % ring.length]));
  }

  const edges = new Map<string, readonly [number, number]>();
  for (const ring of rings) {
    for (let i = 0; i < ring.length; i++) {
      const from = ring[i], to = ring[(i + 1) % ring.length];
      const a = from === undefined ? undefined : corners[from], b = to === undefined ? undefined : corners[to];
      if (from === undefined || to === undefined || !a || !b) return null;
      const dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy);
      const on: { readonly at: number; readonly corner: number }[] = [];
      corners.forEach((c, corner) => {
        const at = ((c.x - a.x) * dx + (c.y - a.y) * dy) / len;
        if (at > SAME_MM && at < len - SAME_MM && Math.abs((c.x - a.x) * dy - (c.y - a.y) * dx) / len <= SAME_MM) on.push({ at, corner });
      });
      let last = from;
      for (const next of [...on.sort((p, q) => p.at - q.at).map((c) => c.corner), to]) {
        // The same stretch run the other way is the neighbour's: neither is boundary.
        if (!edges.delete(`${next},${last}`)) {
          if (edges.has(`${last},${next}`)) return null;
          edges.set(`${last},${next}`, [last, next]);
        }
        last = next;
      }
    }
  }

  const after = new Map<number, number>();
  for (const [from, to] of edges.values()) {
    if (after.has(from)) return null;
    after.set(from, to);
  }
  const outlines: PlanPoint[][] = [];
  const holes: PlanPoint[][] = [];
  while (after.size > 0) {
    const [start] = after.keys();
    const loop: PlanPoint[] = [];
    for (let at = start; at !== undefined; ) {
      const next = after.get(at);
      const p = corners[at];
      if (next === undefined || !p) return null;
      after.delete(at);
      loop.push(p);
      at = next === start ? undefined : next;
    }
    const ring = withoutStraightCorners(loop);
    const area = signedPolygonArea(ring);
    if (ring.length < 3 || area === 0) return null;
    (area > 0 ? outlines : holes).push(ring);
  }
  // A hole is cut from the smallest outline round it (an island can stand in another area's hole).
  const bySize = outlines.map((outline) => ({ outline, holes: [] as PlanPoint[][] })).sort((a, b) => signedPolygonArea(a.outline) - signedPolygonArea(b.outline));
  for (const hole of holes) {
    const [p, q] = hole;
    if (!p || !q) return null;
    const host = bySize.find((r) => pointInPolygon({ x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 }, r.outline, 0) && -signedPolygonArea(hole) < signedPolygonArea(r.outline));
    if (!host) return null;
    host.holes.push(hole);
  }
  return bySize;
}

/** Convex areas joined with their neighbours wherever the two make one convex area, so a fill shows no seam between them. */
export function joinConvexPieces(pieces: readonly (readonly PlanPoint[])[]): (readonly PlanPoint[])[] {
  const out: (readonly PlanPoint[])[] = [];
  for (const piece of pieces) {
    let whole = piece;
    for (let i = 0; i < out.length; i++) {
      const neighbour = out[i];
      const joined = neighbour && joinPlanPieces([neighbour, whole]);
      const area = joined?.length === 1 ? joined[0] : undefined;
      if (!area || area.holes.length > 0 || !isConvexRing(area.outline)) continue;
      whole = area.outline;
      out.splice(i, 1);
      // The larger area can meet a neighbour the piece alone didn't.
      i = -1;
    }
    out.push(whole);
  }
  return out;
}

function withoutStraightCorners(ring: readonly PlanPoint[]): PlanPoint[] {
  return ring.filter((p, i) => {
    const a = ring[(i + ring.length - 1) % ring.length], b = ring[(i + 1) % ring.length];
    if (!a || !b) return true;
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    return len === 0 || Math.abs((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x)) / len > SAME_MM;
  });
}

/** An upright block between two planes: what a body divided round its openings is stored and checked as. */
export interface UprightBlock {
  readonly outline: readonly PlanPoint[];
  readonly z0: number;
  readonly z1: number;
  readonly tilt0?: Tilt;
  readonly tilt1?: Tilt;
}

/**
 * Blocks whose bottoms lie in one plane, and their tops in another, joined back into the plates they were split from
 * (a roof or deck round its openings), each with its holes. A group that doesn't join keeps its blocks, and so does a
 * block whose bottom and top slope differently: it is no plate.
 */
export function wholePlates<B extends UprightBlock>(blocks: readonly B[]): readonly (B & { readonly holes?: readonly (readonly PlanPoint[])[] })[] {
  const groups: { readonly of: B; readonly blocks: B[] }[] = [];
  const samePlane = (z: number, tilt: Tilt | undefined, y: number, other: Tilt | undefined, at: readonly PlanPoint[]) =>
    at.every((p) => Math.abs(tiltedZ(z, tilt, p) - tiltedZ(y, other, p)) < 1e-6);
  const isPlate = (b: B) => b.outline.every((p) => Math.abs(tiltedZ(b.z1, b.tilt1, p) - tiltedZ(b.z0, b.tilt0, p) - (b.z1 - b.z0)) < 1e-6);
  for (const b of blocks) {
    const group = isPlate(b) && groups.find(({ of }) => samePlane(of.z0, of.tilt0, b.z0, b.tilt0, b.outline) && samePlane(of.z1, of.tilt1, b.z1, b.tilt1, b.outline));
    if (group) group.blocks.push(b);
    else groups.push({ of: b, blocks: [b] });
  }
  return groups.flatMap((group): readonly (B & { readonly holes?: readonly (readonly PlanPoint[])[] })[] => {
    if (group.blocks.length < 2) return group.blocks;
    return joinPlanPieces(group.blocks.map((b) => b.outline))?.map(({ outline, holes }) => ({ ...group.of, outline, holes })) ?? group.blocks;
  });
}
