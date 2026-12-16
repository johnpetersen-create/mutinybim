import type { ImportGeometry, ImportPoint } from "./types";

// As in field-evidence, allow only the noise of transforming between frames (mm).
const EPS_MM = 1e-6;

// A corner is numbered x + 2y + 4z, each coordinate 0 at the near limit and 1 at the far limit.
// The six outward loops. A diagonal between two of these corners isn't an edge of the solid.
const SIDES = [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [1, 3, 7, 5], [3, 2, 6, 7], [2, 0, 4, 6]];

/** A full outward quad or a triangle following three consecutive corners of one side. */
function sideOf(loop: readonly number[]): { side: number; start: number | null } | null {
  for (const [side, corners] of SIDES.entries()) {
    for (const [i, first] of loop.entries()) {
      const start = corners.indexOf(first);
      if (start !== -1 && loop.every((_, j) => loop[(i + j) % loop.length] === corners[(start + j) % 4])) {
        return { side, start: loop.length === 3 ? start : null };
      }
    }
  }
  return null;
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
    if (!sideOf(near) && !sideOf([...near].reverse())) return false;
    // A translation of a whole face to the other four corners must be normal to it.
    const far = base.map((p) => corner({ x: p.x + along.x, y: p.y + along.y, z: p.z + along.z }));
    return !far.includes(-1) && new Set([...near, ...far]).size === 8;
  }

  // Each side occurs once, either as a quad or two complementary triangles sharing a diagonal.
  if (geometry.extrusions.length || evidence.faces.length < 6 || evidence.faces.length > 12) return false;
  const sides = new Map<number, number | null>();
  for (const face of evidence.faces) {
    if (face.length !== 3 && face.length !== 4) return false;
    const match = sideOf(face.map(corner));
    if (!match) return false;
    const seen = sides.get(match.side);
    if (seen === undefined) sides.set(match.side, match.start);
    else if (seen !== null && match.start === (seen + 2) % 4) sides.set(match.side, null);
    else return false;
  }
  return sides.size === 6 && [...sides.values()].every((start) => start === null);
}
