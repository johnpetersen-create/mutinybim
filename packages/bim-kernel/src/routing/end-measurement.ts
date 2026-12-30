import { qty, type Quantity } from "@permitzip/bim-units";
import type { ModelState } from "../types";
import { dist3 } from "./geometry";
import type { RunPoint } from "./types";

/** An authored centreline end, not a cursor position or a mesh vertex. */
export interface RunEndAnchor {
  readonly elementId: string;
  readonly end: "start" | "end";
}

type Elements = ModelState["elements"];
type Unavailable = { readonly kind: "unavailable"; readonly reason: "missing_run" | "not_run" | "missing_level" | "missing_position" | "same_anchor" };

/** Resolve the stored level-relative end in model coordinates, without a zero-elevation fallback. */
export function resolveRunEndAnchor(elements: Elements, anchor: RunEndAnchor): Unavailable | { readonly kind: "point"; readonly worldMm: RunPoint } {
  const el = elements[anchor.elementId];
  if (!el) return { kind: "unavailable", reason: "missing_run" };
  if (el.kind !== "run_segment") return { kind: "unavailable", reason: "not_run" };
  const level = elements[el.levelId];
  if (level?.kind !== "level" || !Number.isFinite(level.elevationMm)) return { kind: "unavailable", reason: "missing_level" };
  const point = anchor.end === "start" ? el.start : anchor.end === "end" ? el.end : undefined;
  if (!point) return { kind: "unavailable", reason: "missing_position" };
  const { x, y } = point;
  const z = point.z + level.elevationMm;
  if (![x, y, z].every(Number.isFinite)) return { kind: "unavailable", reason: "missing_position" };
  return { kind: "point", worldMm: { x, y, z } };
}

export interface PointMeasurement {
  readonly distance: Quantity<"length">;
  readonly inPlan: Quantity<"length">;
  readonly elevationDifference: Quantity<"length">;
}

/** Unsigned lengths between model points in millimetres. Null when the separation is not finite. */
export function measurePoints(a: RunPoint, b: RunPoint): PointMeasurement | null {
  const distance = dist3(a, b);
  if (!Number.isFinite(distance)) return null;
  return {
    distance: qty("length", distance, "mm"),
    inPlan: qty("length", Math.hypot(a.x - b.x, a.y - b.y), "mm"),
    elevationDifference: qty("length", Math.abs(a.z - b.z), "mm"),
  };
}

export type RunEndMeasurement = Unavailable | (PointMeasurement & {
  readonly kind: "measured";
  /**
   * Angle between the directions from each chosen end into its own run, for two straight runs: 180 degrees across
   * a gap between two runs on one line. Not a fitting angle. Null when either run is flexible or has no length;
   * `noAngle` says which.
   */
  readonly angleIntoRuns: Quantity<"angle"> | null;
  readonly noAngle?: "flexible_run" | "zero_length";
});

/** Straight point-to-point distance, not routed length, body clearance or a new dimension. */
export function measureRunEnds(elements: Elements, first: RunEndAnchor, second: RunEndAnchor): RunEndMeasurement {
  const a = resolveRunEndAnchor(elements, first);
  if (a.kind === "unavailable") return a;
  const b = resolveRunEndAnchor(elements, second);
  if (b.kind === "unavailable") return b;
  if (first.elementId === second.elementId && first.end === second.end) return { kind: "unavailable", reason: "same_anchor" };
  const lengths = measurePoints(a.worldMm, b.worldMm);
  if (!lengths) return { kind: "unavailable", reason: "missing_position" };
  const u = directionIntoRun(elements, first, a.worldMm);
  const v = directionIntoRun(elements, second, b.worldMm);
  const angle = typeof u === "string" || typeof v === "string" ? null : Math.acos(Math.min(1, Math.max(-1, u.x * v.x + u.y * v.y + u.z * v.z)));
  const noAngle = typeof u === "string" ? u : typeof v === "string" ? v : undefined;
  return {
    kind: "measured",
    ...lengths,
    angleIntoRuns: angle === null ? null : qty("angle", (angle * 180) / Math.PI, "deg"),
    ...(noAngle ? { noAngle } : {}),
  };
}

/** Unit direction from the chosen end toward the run's other end, both resolved the same way. */
function directionIntoRun(elements: Elements, anchor: RunEndAnchor, from: RunPoint): RunPoint | "flexible_run" | "zero_length" {
  const run = elements[anchor.elementId];
  if (run?.kind === "run_segment" && run.flex) return "flexible_run";
  const other = resolveRunEndAnchor(elements, { elementId: anchor.elementId, end: anchor.end === "start" ? "end" : "start" });
  if (other.kind !== "point") return "zero_length";
  const d = { x: other.worldMm.x - from.x, y: other.worldMm.y - from.y, z: other.worldMm.z - from.z };
  const length = Math.hypot(d.x, d.y, d.z);
  return length > 1e-9 && Number.isFinite(length) ? { x: d.x / length, y: d.y / length, z: d.z / length } : "zero_length";
}
