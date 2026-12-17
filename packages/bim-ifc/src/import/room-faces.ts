import type { ImportPoint } from "@permitzip/bim-kernel";
import { closedMesh, type MeshFace } from "./mesh-faces";

/**
 * Why a room's faces (a faceted brep, a surface model or a face set) aren't one upright prism, in words a person can
 * check against the file: a sloped ceiling, a ceiling at more than one height, faces that don't close. A room here is
 * one floor outline, so such a room stays linked with this reason rather than as "a mesh". Every reason starts
 * "faces", so the room rule can tell it from the other readings.
 */

/** A face is flat when its normal is this close to straight up or down (about 0.1°)... */
const FLAT_COS = 0.999999;
/** ...and upright when this close to level. Between the two, it slopes. */
const UPRIGHT_SIN = 0.002;
/** Flat faces at one height to this, mm (as `meshPrismOf` reads a bottom and a top). */
const SAME_HEIGHT_MM = 0.5;

export const ROOM_SEPARATE_SOLIDS = "faces in more than one set, each its own solid";

/** Whether faces were read and close round a solid. */
export function closedFaces(faces: readonly MeshFace[] | string): boolean {
  return typeof faces !== "string" && closedMesh(faces);
}

/** A loop's unit normal (Newell's), or null for a loop with no area. */
function normal(loop: readonly ImportPoint[]): ImportPoint | null {
  const n = { x: 0, y: 0, z: 0 };
  loop.forEach((p, i) => {
    const q = loop[(i + 1) % loop.length] as ImportPoint;
    n.x += (p.y - q.y) * (p.z + q.z);
    n.y += (p.z - q.z) * (p.x + q.x);
    n.z += (p.x - q.x) * (p.y + q.y);
  });
  const l = Math.hypot(n.x, n.y, n.z);
  return l > 1e-9 ? { x: n.x / l, y: n.y / l, z: n.z / l } : null;
}

/**
 * Why `faces` aren't one upright prism: `fitted` is what the prism reader said (empty when it wasn't asked).
 * Checked in this order: unread faces, faces that don't close, a sloped face, flat faces at more than two heights.
 */
export function roomFacesWhy(faces: readonly MeshFace[] | string, fitted: string): string {
  if (typeof faces === "string") return `faces that couldn't be read as one solid (${faces})`;
  if (!closedMesh(faces)) return "faces that don't close round a solid";
  const heights: number[] = [];
  for (const face of faces) {
    const outer = face.loops[0];
    const n = outer ? normal(outer) : null;
    if (!outer || !n) continue;
    const up = Math.abs(n.z);
    if (up >= FLAT_COS) {
      const z = outer.reduce((sum, p) => sum + p.z, 0) / outer.length;
      if (!heights.some((h) => Math.abs(h - z) <= SAME_HEIGHT_MM)) heights.push(z);
    } else if (up > UPRIGHT_SIN) return "faces with a sloped ceiling, floor or side";
  }
  if (heights.length > 2) return "faces with a ceiling or floor at more than one height";
  return `faces that aren't one upright prism (${fitted || "not read as one"})`;
}
