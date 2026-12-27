// SPDX-License-Identifier: Apache-2.0
import { hostState, linkedWallFrame, SEATED_TOLERANCE_MM, type BimElement, type LinkedWallHost, type ModelState, type WallFaceFrame } from "@permitzip/bim-kernel";
import { p3, pointsInBand, prismConvex, type Convex, type P3 } from "./geometry/convex";
import type { BodyRecord } from "./index-state";
import { FIT_SLACK_MM } from "./stud-space";
import type { LinkedModelIndex } from "./types";

/**
 * A part mounted on a face of a linked wall (`linked_wall_face`, what
 * `equipment.hostOnLinkedWall` writes), read against that wall.
 *
 * The link says where the wall is, not what is in it: it gives no layers, and
 * nobody here can cut a recess in it. So a recessed box is taken to belong in
 * its host for as long as it stays between the wall's faces, ends, base and
 * top. Past any of them it meets something else or nothing, and is a clash.
 *
 * The host is a snapshot of the face as it was when the part was mounted. The
 * wall is read where the link has it now: a part whose wall has moved, or that
 * was moved or turned off the face, is not mounted there.
 */

/** `inside`: on the face, and what is in the wall stays in it. `past`: on the face, but it leaves the wall. `off`: it names this wall, but isn't on its face. */
export type LinkedMount = "inside" | "past" | "off";

/** How far a mounted part can be turned from its face and still be on it, degrees. */
const TURNED_DEG = 1;
const EPS_MM = 0.1;

const dot = (p: P3, n: P3): number => p.x * n.x + p.y * n.y + p.z * n.z;

/** The linked wall's solid with a side on the mounting face, or null when the link has no such side there. */
function wallBehind(host: LinkedWallHost, frame: WallFaceFrame, wall: BodyRecord, depth: (p: P3) => number): Convex | null {
  const onFace = (solid: Convex) => Math.abs(Math.min(...solid.points.map(depth))) <= SEATED_TOLERANCE_MM;
  const [solid, more] = wall.pieces();
  if (!solid || more) return null;
  if (onFace(solid)) return solid;
  // Most links give bounds only, and the bounds of a wall at an angle have no
  // side on its face. The snapshot gives its rectangle. It still stands there
  // if that rectangle has the bounds the link gives now.
  const { min, max } = wall.box;
  const boundsOnly = solid.points.every((p) => (p.x === min.x || p.x === max.x) && (p.y === min.y || p.y === max.y));
  if (!boundsOnly || !host.wallAxis) return null;
  const { start, end } = host.wallAxis;
  const middle = depth(p3((start.x + end.x) / 2, (start.y + end.y) / 2, 0));
  if (!(middle > 0)) return null;
  const { x, y } = frame.normal;
  const at = (p: { readonly x: number; readonly y: number }, k: number) => ({ x: p.x + x * k, y: p.y + y * k });
  const outline = [at(start, middle), at(end, middle), at(end, -middle), at(start, -middle)];
  const xs = outline.map((p) => p.x), ys = outline.map((p) => p.y);
  const same = [Math.min(...xs) - min.x, Math.min(...ys) - min.y, Math.max(...xs) - max.x, Math.max(...ys) - max.y]
    .every((d) => Math.abs(d) <= SEATED_TOLERANCE_MM);
  return same ? prismConvex(outline, min.z, max.z) : null;
}

/** How a part stands to a linked wall, or null when this isn't the wall it is mounted on. */
export function linkedMountOf(model: ModelState, links: readonly LinkedModelIndex[], el: BimElement, pieces: readonly Convex[], wall: BodyRecord): LinkedMount | null {
  if (el.kind !== "part" || el.host?.kind !== "linked_wall_face" || wall.linkedKind !== "wall") return null;
  const { host } = el;
  const ref = wall.linked;
  if (!ref || ref.globalId !== host.globalId) return null;
  // The host names the link by its stable id, or by the version's model id where the link had none.
  if (!links.some((m) => m.modelId === ref.modelId && (m.linkId === host.linkedModelId || m.modelId === host.linkedModelId))) return null;

  const frame = linkedWallFrame({ ...host, faceOffsetMm: 0 });
  const { normal, position } = frame;
  const depth = (p: { readonly x: number; readonly y: number }): number => (position.x - p.x) * normal.x + (position.y - p.y) * normal.y;
  const turned = Math.abs(((((el.rotationDeg - frame.rotationDeg) % 360) + 540) % 360) - 180);
  if (hostState(model, el).status !== "seated" || Math.abs(depth(el.position)) > SEATED_TOLERANCE_MM || turned > TURNED_DEG) return "off";
  const solid = wallBehind(host, frame, wall, depth);
  if (!solid) return "off";

  const depths = solid.points.map(depth);
  const near = Math.min(...depths), half = (Math.max(...depths) - near) / 2;
  const ranges = solid.normals.map((n) => {
    const along = solid.points.map((p) => dot(p, n));
    return { n, lo: Math.min(...along) - EPS_MM, hi: Math.max(...along) + EPS_MM };
  });
  // What is in the wall stays in it when there is still some wall behind each of its corners.
  const stays = pieces.every((piece) => pointsInBand(piece, (p) => near + half - depth(p), half, EPS_MM).every((p) => {
    const back = Math.max(0, near - depth(p)) + FIT_SLACK_MM;
    const q = p3(p.x - normal.x * back, p.y - normal.y * back, p.z);
    return ranges.every(({ n, lo, hi }) => dot(q, n) >= lo && dot(q, n) <= hi);
  }));
  return stays ? "inside" : "past";
}
