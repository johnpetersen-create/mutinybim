// SPDX-License-Identifier: Apache-2.0
import { clipSegmentToPolygon, type Vec2 } from "@permitzip/bim-kernel";

/** Use the native polygon clipper, including notches between otherwise-inside vertices. */
export function containsOutline(boundary: readonly Vec2[], footprint: readonly Vec2[]): boolean {
  return footprint.every((point, i) => {
    const next = footprint[(i + 1) % footprint.length];
    if (!next) return false;
    const length = Math.hypot(next.x - point.x, next.y - point.y);
    const pieces = clipSegmentToPolygon(point, next, boundary);
    return pieces.length > 0 && length - pieces.reduce((sum, [a, b]) => sum + Math.hypot(b.x - a.x, b.y - a.y), 0) <= 0.001;
  });
}
