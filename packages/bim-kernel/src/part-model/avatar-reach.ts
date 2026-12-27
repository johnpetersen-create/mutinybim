import type { ParamValue } from "../types";
import type { PartTypeDefinition } from "../parts";
import type { AvatarHold, PartAvatar } from "./avatar";
import { dot, ownValue, solved } from "./avatar-cycle";
import type { partPoser } from "./engine";
import { must } from "./must";
import { apply } from "./resolve-2";
import type { ResolvedBody } from "./resolve";

type Point = readonly [x: number, y: number, z: number];

/** Something held, in the avatar's own frame, millimetres. */
export interface HeldPoint {
  readonly at: Point;
  /** Out of its face, toward whoever holds it. */
  readonly out: Point;
}
/** What each hand holds now. */
export type HeldPoints = Readonly<Partial<Record<AvatarHold["side"], HeldPoint>>>;

/** What a degree away from the pose the motions had is worth, against a millimetre from what is held. */
const STAY_NEAR = 0.15;
/** And what a degree in one step is worth, so it goes there without shaking. */
const GO_EASY = 0.5;
/** Which way the hand is turned counts less than where it is. */
const TURN_COUNTS = 0.4;
/** Near enough: nothing more to work out until something moves. */
const THERE_MM = 0.8;
/** Nor when another step would turn its joints less than this, as far as they go. */
const THERE_DEG = 0.02;
/** What is held moves less than this from one frame to the next where only rounding moved it. */
const SAME_MM = 0.3;
const SAME_TURN = 1e-3;
/** No joint turns further than this in one step, so a far reach goes there smoothly. */
const LARGEST_STEP = 14;
/** How fast it takes hold and lets go, per second. */
const EASE_RATE = 9;

interface Reach {
  readonly hold: AvatarHold;
  /** What is added to each of `hold.with`. */
  by: number[];
  /** 0 with nothing held, 1 holding. */
  weight: number;
}

/**
 * Takes an avatar's hands to what they hold, whatever its arms are made of:
 * the joints it says may move are turned until the point is there. A frame
 * costs one pose of the part when nothing moved, and one more for each joint
 * of an arm when something did. With nothing held it costs nothing.
 */
export class AvatarReach {
  private readonly reaches: readonly Reach[];
  private readonly limits: ReadonlyMap<string, readonly [min: number, max: number]>;
  private readonly own: ReadonlyMap<string, number>;
  private last: HeldPoints = {};
  /** The last step got every hand to what it holds. */
  private there = false;
  /** What the joints were turned from when they got as near as they can. */
  private nearest: { readonly from: ReadonlyMap<string, number>; readonly held: HeldPoints } | null = null;

  constructor(definition: PartTypeDefinition, avatar: PartAvatar, private readonly pose: NonNullable<ReturnType<typeof partPoser>>) {
    this.reaches = (avatar.holds ?? []).map((hold) => ({ hold, by: hold.with.map(() => 0), weight: 0 }));
    this.limits = new Map(definition.instanceParams.map((p) => [p.name, [p.min ?? -Infinity, p.max ?? Infinity]]));
    this.own = new Map(this.reaches.flatMap(({ hold }) => [...hold.with, ...Object.keys(hold.values ?? {})]).map((name) => [name, ownValue(definition, name)]));
  }

  /** Alter `values` so its hands are where these are, and pose it so. Null where a joint would pass its limit. */
  step(values: Record<string, ParamValue>, held: HeldPoints, seconds: number): readonly ResolvedBody[] | null {
    const busy = this.reaches.filter((r) => {
      const goal = held[r.hold.side] ? 1 : 0;
      r.weight += (goal - r.weight) * (1 - Math.exp(-EASE_RATE * Math.max(0, seconds)));
      if (Math.abs(goal - r.weight) < 1e-3) r.weight = goal;
      return r.weight > 0;
    });
    this.last = held;
    this.there = true;
    if (busy.length === 0) {
      this.nearest = null;
      return this.pose(values);
    }
    const from = new Map<string, number>();
    for (const { hold, weight } of busy) {
      for (const [name, value] of Object.entries(hold.values ?? {})) {
        const now = this.read(values, name);
        values[name] = now + (value - now) * weight;
      }
      for (const name of hold.with) from.set(name, this.read(values, name));
    }
    const put = (r: Reach, by: readonly number[], weight: number) => r.hold.with.forEach((name, k) => { values[name] = this.within(name, (from.get(name) ?? 0) + (by[k] ?? 0) * weight); });
    const reaching = busy.filter((r) => held[r.hold.side]);
    const hands = new Set(reaching.map((r) => r.hold.body));
    const misses = (only?: ReadonlySet<string>) => {
      const bodies = this.pose(values, only);
      return bodies && { bodies, off: reaching.map((r) => miss(bodies, r.hold, must(held[r.hold.side]))) };
    };
    for (const r of busy) put(r, r.by, 1);
    const now = reaching.length > 0 ? misses() : null;
    const same = this.nearest !== null && this.same(held, this.nearest.held) && [...from].every(([name, v]) => Math.abs(v - (this.nearest?.from.get(name) ?? Infinity)) < THERE_DEG);
    const settled = now?.off.every((m) => m && (same || Math.hypot(...m) < THERE_MM));
    this.there = settled ?? true;
    if (now && !settled) {
      const slopes = reaching.map((r) => r.hold.with.map((): readonly number[] | null => null));
      for (let k = 0; k < Math.max(...reaching.map((r) => r.by.length)); k++) {
        // One joint of each arm at a time: neither arm moves the other.
        for (const r of reaching) if (k < r.by.length) put(r, r.by.map((v, j) => (j === k ? v + this.nudge(r, k, from) : v)), 1);
        const moved = misses(hands);
        reaching.forEach((r, i) => {
          if (k >= r.by.length) return;
          const nudge = this.nudge(r, k, from);
          must(slopes[i])[k] = moved?.off[i]?.map((v, c) => (v - (must(now.off[i])[c] ?? 0)) / nudge) ?? null;
          put(r, r.by, 1);
        });
      }
      let still = true;
      reaching.forEach((r, i) => {
        const [off, slope] = [now.off[i], must(slopes[i])];
        if (!off) return;
        const n = slope.length;
        const step = solved(Array.from({ length: n }, (_, a) => [...Array.from({ length: n }, (_, b) => (a === b ? STAY_NEAR ** 2 + GO_EASY ** 2 : 0) + dot(slope[a], slope[b])), -dot(slope[a], off) - STAY_NEAR ** 2 * (r.by[a] ?? 0)]));
        const most = Math.max(1, ...step.map((v) => Math.abs(v) / LARGEST_STEP));
        // Kept to what the joints can do, so it lets go of a limit as soon as it can.
        const next = r.hold.with.map((name, k) => {
          const own = from.get(name) ?? 0;
          return this.within(name, own + (r.by[k] ?? 0) + (step[k] ?? 0) / most) - own;
        });
        still &&= next.every((v, k) => Math.abs(v - (r.by[k] ?? 0)) < THERE_DEG);
        r.by = next;
      });
      this.nearest = still ? { from, held } : null;
    }
    if (now && settled && busy.every((r) => r.weight === 1)) return now.bodies;
    for (const r of busy) put(r, r.by, r.weight);
    return this.pose(values);
  }

  /** Whether another step with this held, from the same values, would change nothing. */
  resting(held: HeldPoints): boolean {
    return this.reaches.every(({ hold: { side }, weight }) => weight === (held[side] ? 1 : 0) && (!held[side] || this.there)) && this.same(held, this.last);
  }

  /** Whether each hand holds the same thing in the same place. */
  private same(held: HeldPoints, was: HeldPoints): boolean {
    return this.reaches.every(({ hold: { side } }) => {
      const [now, last] = [held[side], was[side]];
      return now && last ? now.at.every((v, c) => Math.abs(v - (last.at[c] ?? 0)) < SAME_MM) && now.out.every((v, c) => Math.abs(v - (last.out[c] ?? 0)) < SAME_TURN) : !now && !last;
    });
  }

  private read(values: Readonly<Record<string, ParamValue>>, name: string): number {
    const value = values[name];
    return typeof value === "number" ? value : (this.own.get(name) ?? 0);
  }

  private within(name: string, value: number): number {
    const [min, max] = this.limits.get(name) ?? [-Infinity, Infinity];
    return Math.min(max, Math.max(min, value));
  }

  /** One degree, the way the joint still has room. */
  private nudge(r: Reach, k: number, from: ReadonlyMap<string, number>): 1 | -1 {
    const name = must(r.hold.with[k]);
    return (from.get(name) ?? 0) + (r.by[k] ?? 0) + 1 > (this.limits.get(name)?.[1] ?? Infinity) ? -1 : 1;
  }
}

/** How far a hand is from what it holds, and how far its back is from facing whoever holds it. */
function miss(bodies: readonly ResolvedBody[], { body, at, back }: AvatarHold, held: HeldPoint): number[] | null {
  const m = bodies.find((b) => b.id === body)?.transform;
  if (!m) return null;
  const [x, y, z] = apply(m, [at.x, at.y, at.z]);
  const out = [x - held.at[0], y - held.at[1], z - held.at[2]];
  if (!back) return out;
  const behind = apply(m, [back.x, back.y, back.z]);
  const long = Math.hypot(back.x - at.x, back.y - at.y, back.z - at.z);
  const goal = held.out;
  return [...out, ...[0, 1, 2].map((c) => TURN_COUNTS * ((behind[c] ?? 0) - ([x, y, z][c] ?? 0) - (goal[c] ?? 0) * long))];
}
