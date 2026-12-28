import { z } from "zod";
import type { RunPoint } from "../routing/types";

/** Places a walk names, on the walking surface: world millimetres, z up from project zero. */

const MAX_MM = 2_000_000;
const coord = z.number().finite().min(-MAX_MM).max(MAX_MM);
export const walkPointSchema = z.object({ x: coord, y: coord, z: coord }).strict();
/** What a person reads about a place, a role or a rule. Always drawn as text. */
export const walkLabelSchema = z.string().trim().min(1).max(64);
export const walkRadiusSchema = z.number().finite().min(200).max(5000);
/** How near a place counts as there, when it doesn't say. */
export const DEFAULT_WALK_RADIUS_MM = 800;

/** A large checkpoint can span a room in plan without reaching the storey above or below. */
export function walkCheckpointReached(checkpoint: RunPoint, foot: RunPoint, radiusMm: number, previous: RunPoint = foot): boolean {
  const height = Math.min(radiusMm, 500);
  const x = previous.x - checkpoint.x, y = previous.y - checkpoint.y, z = previous.z - checkpoint.z;
  const dx = foot.x - previous.x, dy = foot.y - previous.y, dz = foot.z - previous.z;
  // Clip the step to the checkpoint's vertical band, then find the closest plan point in it.
  let start = 0, end = 1;
  if (dz === 0) {
    if (Math.abs(z) > height) return false;
  } else {
    const a = (-height - z) / dz, b = (height - z) / dz;
    start = Math.max(start, Math.min(a, b));
    end = Math.min(end, Math.max(a, b));
    if (start > end) return false;
  }
  const length2 = dx * dx + dy * dy;
  const t = length2 === 0 ? start : Math.max(start, Math.min(end, -(x * dx + y * dy) / length2));
  return Math.hypot(x + t * dx, y + t * dy) <= radiusMm;
}

export function walkDistanceMm(a: RunPoint, b: RunPoint): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}
