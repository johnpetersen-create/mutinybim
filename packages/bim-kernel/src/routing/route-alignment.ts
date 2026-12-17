import type { Vec2 } from "../types";
import { dot3, isVertical, RUN_POINT_UNITS_PER_MM } from "./geometry";
import type { RunPoint } from "./types";

/** Distance along a nonvertical host at a projected plan point, in stored precision. */
export function branchStation(start: Vec2, axis: Vec2, onTrunk: Vec2): number {
  const planAxis = Math.hypot(axis.x, axis.y);
  const along = ((onTrunk.x - start.x) * axis.x + (onTrunk.y - start.y) * axis.y) / (planAxis * planAxis);
  return Math.round(along * RUN_POINT_UNITS_PER_MM) / RUN_POINT_UNITS_PER_MM;
}

interface RouteEnd {
  readonly position: RunPoint;
  readonly outward: RunPoint;
}

/** Height inference and construction must agree about which joins need no horizontal leg. */
export function straightVerticalJoin(start: RouteEnd, end: RouteEnd, points: readonly (Vec2 & { elevationMm?: number })[], toleranceMm: number): boolean {
  const over = (p: Vec2) => Math.hypot(p.x - start.position.x, p.y - start.position.y) <= toleranceMm;
  return isVertical(start.outward) && isVertical(end.outward) && dot3(start.outward, end.outward) < -0.999 &&
    over(end.position) && points.every((p) => over(p) && p.elevationMm === undefined);
}
