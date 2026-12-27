import type { Mat4Tuple } from "@permitzip/bim-geometry";
import { z } from "zod";
import { behaviorReader, type PartBehaviorRow } from "./behaviors";

/**
 * Loads that forks pick up while people walk: which parts are loads, what a
 * truck's forks need to be under one, and where one now is. A load is picked
 * up by lifting, never by a button, and set down by lowering it. Like driving
 * (drive.ts), it never edits the model.
 */

export const partLoadSchema = z.looseObject({
  /** What it weighs, kilograms. Absent: nobody has said, so no truck refuses it for its weight. */
  massKg: z.number().positive().max(1_000_000).optional(),
});
export type PartLoad = z.infer<typeof partLoadSchema>;

export const LOAD_BEHAVIOR: PartBehaviorRow<PartLoad> = { kind: "load", label: "Forks can lift it", schema: partLoadSchema };
/** What a type says of itself as a load, null for one that isn't. */
export const forkLoadOf = behaviorReader(LOAD_BEHAVIOR);

/** The forks reach at least this share of the way through it, which is past its middle. */
export const FORKS_IN_SHARE = 2 / 3;
/** Its middle is no further than this to either side of the middle of the forks. */
export const FORKS_ASIDE_MM = 150;
/** The truck faces one of its sides to within this. */
export const FORKS_ASKEW_DEG = 5;
/** Forks lift, and a load is set down, no further from level than this. */
export const LOAD_LEVEL_DEG = 1;

/** Forks and a load as they first touch, seen from the truck: how far ahead and how far left, millimetres. */
export interface ForksAndLoad {
  readonly forks: readonly { readonly tipMm: number; readonly leftMm: number }[];
  readonly load: { readonly ahead: readonly [near: number, far: number]; readonly left: readonly [from: number, to: number] };
  /** How far the truck is from facing one of the load's sides. */
  readonly askewDeg: number;
  readonly tiltDeg: number;
  readonly massKg?: number | undefined;
  readonly capacityKg?: number | undefined;
}

/**
 * Why forks don't lift a load they come up under. `covered`: something stands
 * on it. `unread`: its shape can't be read exactly, so nothing could say what
 * it would run into.
 */
export type LiftRefusal = "unread" | "covered" | "heavy" | "tilted" | "askew" | "aside" | "short";

/** Whether forks here can lift it. Null when they can. */
export function liftRefusal({ forks, load: { ahead: [near, far], left: [from, to] }, askewDeg, tiltDeg, massKg, capacityKg }: ForksAndLoad): LiftRefusal | null {
  if (massKg !== undefined && capacityKg !== undefined && massKg > capacityKg) return "heavy";
  if (!(tiltDeg <= LOAD_LEVEL_DEG)) return "tilted";
  if (!(askewDeg <= FORKS_ASKEW_DEG)) return "askew";
  const middle = forks.reduce((sum, { leftMm }) => sum + leftMm, 0) / forks.length;
  if (!(Math.abs((from + to) / 2 - middle) <= FORKS_ASIDE_MM) || !forks.every(({ leftMm }) => leftMm > from && leftMm < to)) return "aside";
  return forks.every(({ tipMm }) => tipMm - near >= FORKS_IN_SHARE * (far - near)) ? null : "short";
}

/** Where a load is once forks have moved it. */
export interface LoadPlace {
  /** The truck whose forks it is on. Null: it was set down. */
  readonly on: string | null;
  /** On forks: from its own frame to the forks', both as drawn. Set down: to the building. Millimetres, z up. */
  readonly at: Mat4Tuple;
}

/** Forks have been told to be somewhere impossible beyond this. */
const FAR_MM = 1e8;
const SQUARE = 1e-3;

/** A place as it arrives from someone else: it turns and moves, and never stretches or mirrors. */
const rigidSchema = z.array(z.number().min(-FAR_MM).max(FAR_MM)).length(16).refine((m) => {
  const column = (c: number) => [m[4 * c] ?? 0, m[4 * c + 1] ?? 0, m[4 * c + 2] ?? 0] as const;
  const [x, y, w] = [column(0), column(1), column(2)];
  const dot = (a: readonly number[], b: readonly number[]) => a.reduce((sum, n, i) => sum + n * (b[i] ?? 0), 0);
  const across = [x[1] * y[2] - x[2] * y[1], x[2] * y[0] - x[0] * y[2], x[0] * y[1] - x[1] * y[0]];
  // The affine row stays exact even when a rotation is rounded for the wire.
  if (m[3] !== 0 || m[7] !== 0 || m[11] !== 0 || m[15] !== 1) return false;
  return [dot(x, x) - 1, dot(y, y) - 1, dot(w, w) - 1, dot(x, y), dot(x, w), dot(y, w), dot(across, w) - 1].every((n) => Math.abs(n) < SQUARE);
}, "a place that only turns and moves");

/** The most loads one message says something of. */
export const MAX_SAID_LOADS = 16;
export const saidLoadsSchema = z.array(z.object({
  id: z.string().min(1).max(200),
  /** It is on the forks of the truck that says so. Absent: set down. */
  on: z.literal(true).optional(),
  at: rigidSchema,
  /** When it was moved, by the clock of whoever moved it, and always later than any move of it they had heard of. Of two words about a load the later one stands, whichever arrives first. */
  when: z.number().int().nonnegative(),
})).max(MAX_SAID_LOADS);
export type SaidLoads = z.infer<typeof saidLoadsSchema>;
