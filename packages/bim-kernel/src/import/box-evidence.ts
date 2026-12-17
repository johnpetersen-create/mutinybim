import type { ImportGeometry, ImportPoint } from "./types";

// As in field-evidence, allow only the noise of transforming between frames (mm).
const EPS_MM = 1e-6;

// A corner is numbered x + 2y + 4z, each coordinate 0 at the near limit and 1 at the far limit.
// The six outward loops. A diagonal between two of these corners isn't an edge of the solid.
const SIDES = [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [1, 3, 7, 5], [3, 2, 6, 7], [2, 0, 4, 6]];

/** A cyclic rotation of one complete outward side. */
function wholeSide(loop: readonly number[]): boolean {
  return SIDES.some((corners) => {
    const start = corners.indexOf(loop[0]!);
    return start !== -1 && loop.every((v, j) => v === corners[(start + j) % 4]);
  });
}

/**
 * Compare all of one uncut solid with the upright box the part would actually store. A volume,
 * eight extrema, or an outer-bound outline alone cannot prove the faces between them.
 */
export function matchesPartBox(geometry: ImportGeometry, origin: ImportPoint, rotationDeg: number, size: ImportPoint): boolean {
  const evidence = geometry.boxEvidence;
  if (!evidence) return false;
  const angle = rotationDeg * Math.PI / 180;
  const c = Math.cos(angle), s = Math.sin(angle);
  function corner(p: ImportPoint): number {
    const x = p.x - origin.x, y = p.y - origin.y;
    const dx = c * x + s * y, dy = c * y - s * x, dz = p.z - origin.z;
    if (!(Math.abs(Math.abs(dx) - size.x / 2) <= EPS_MM && Math.abs(Math.abs(dy) - size.y / 2) <= EPS_MM
      && (Math.abs(dz) <= EPS_MM || Math.abs(dz - size.z) <= EPS_MM))) return -1;
    return (dx > 0 ? 1 : 0) + (dy > 0 ? 2 : 0) + (dz > size.z / 2 ? 4 : 0);
  }

  if (evidence === "extrusion") {
    const [solid] = geometry.extrusions;
    if (geometry.unread || geometry.extrusions.length !== 1 || !solid || solid.outerBound || solid.circle || solid.holes || solid.topCuts) return false;
    const { base, along } = solid;
    if (base.length !== 4 && base.length !== 5) return false;
    const near = base.map(corner);
    if (near.length === 5 && near.pop() !== near[0]) return false;
    if (!wholeSide(near) && !wholeSide([...near].reverse())) return false;
    // A translation of a whole face to the other four corners must be normal to it.
    const far = base.map((p) => corner({ x: p.x + along.x, y: p.y + along.y, z: p.z + along.z }));
    return !far.includes(-1) && new Set([...near, ...far]).size === 8;
  }

  // A side may have any number of triangles. Require outward faces on the
  // six boundary planes, paired half-edges and exactly one cover of each side.
  // A "closed" flag and a correct signed volume can both hide a missing face.
  if (geometry.extrusions.length || evidence.faces.length < 6) return false;
  const edges = new Map<string, Set<string>>();
  const area = [0, 0, 0, 0, 0, 0];
  const unit = (v: number, span: number) =>
    Math.abs(v) <= EPS_MM ? 0 : Math.abs(v - span) <= EPS_MM ? 1 : v / span;
  for (const face of evidence.faces) {
    if (face.length !== 3 && face.length !== 4) return false;
    const points = face.map((p) => {
      const x = p.x - origin.x, y = p.y - origin.y;
      return [unit(c * x + s * y + size.x / 2, size.x), unit(c * y - s * x + size.y / 2, size.y), unit(p.z - origin.z, size.z)];
    });
    if (points.some((p) => p.some((v) => !(v >= 0 && v <= 1)))) return false;
    const first = points[0]!;
    const axis = first.findIndex((v, i) => (v === 0 || v === 1) && points.every((p) => p[i] === v));
    if (axis < 0) return false;
    const side = first[axis]!;
    const u = (axis + 1) % 3, v = (axis + 2) % 3;
    for (let j = 2; j < points.length; j++) {
      const a = points[j - 1]!, b = points[j]!;
      const twice = (a[u]! - first[u]!) * (b[v]! - first[v]!) - (a[v]! - first[v]!) * (b[u]! - first[u]!);
      const outward = side ? twice : -twice;
      if (outward <= 0) return false;
      const index = axis * 2 + side;
      area[index] = area[index]! + outward / 2;
    }
    const keys = points.map((p) => p.join(","));
    for (const [i, from] of keys.entries()) {
      const to = keys[(i + 1) % keys.length]!;
      const neighbours = edges.get(from) ?? new Set<string>();
      if (neighbours.has(to)) return false;
      neighbours.add(to);
      edges.set(from, neighbours);
    }
  }
  for (const [from, targets] of edges) for (const to of targets) if (!edges.get(to)?.has(from)) return false;
  return area.every((a) => Math.abs(a - 1) <= 1e-9);
}
